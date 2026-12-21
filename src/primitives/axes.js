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
import { VectorPath, isGradientDescriptor } from './vector-path.js';
import { TextNode, resolveFontFamily } from './text-node.js';
import { computeLinearEigenmodes } from './vector-field-2d.js';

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

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function parseColorRgba(color) {
  if (typeof color !== 'string') return null;
  const s = color.trim();
  if (s.toLowerCase() === 'transparent') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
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

function formatHexOrRgba({ r, g, b, a }) {
  const ri = Math.round(clamp(r, 0, 255));
  const gi = Math.round(clamp(g, 0, 255));
  const bi = Math.round(clamp(b, 0, 255));
  if (a >= 0.9999) {
    const h = (n) => n.toString(16).padStart(2, '0');
    return `#${h(ri)}${h(gi)}${h(bi)}`;
  }
  return `rgba(${ri}, ${gi}, ${bi}, ${Number(clamp(a, 0, 1).toFixed(4))})`;
}

function sampleColorStops(stops, u) {
  const t = clamp(u, 0, 1);
  if (stops.length === 1) return formatHexOrRgba(stops[0].rgba);
  if (t <= stops[0].offset) return formatHexOrRgba(stops[0].rgba);
  if (t >= stops[stops.length - 1].offset) return formatHexOrRgba(stops[stops.length - 1].rgba);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.offset && t <= b.offset) {
      const span = b.offset - a.offset;
      const localU = span > 1e-12 ? (t - a.offset) / span : 0;
      return formatHexOrRgba({
        r: lerp(a.rgba.r, b.rgba.r, localU),
        g: lerp(a.rgba.g, b.rgba.g, localU),
        b: lerp(a.rgba.b, b.rgba.b, localU),
        a: lerp(a.rgba.a, b.rgba.a, localU),
      });
    }
  }
  return formatHexOrRgba(stops[stops.length - 1].rgba);
}

function simpsonIntegral(fn, a, b, steps = 32) {
  const n = Math.max(2, steps % 2 === 0 ? steps : steps + 1);
  const h = (b - a) / n;
  let sum = 0;
  const fa = fn(a);
  const fb = fn(b);
  if (Number.isFinite(fa)) sum += fa;
  if (Number.isFinite(fb)) sum += fb;
  for (let i = 1; i < n; i++) {
    const x = a + i * h;
    const fx = fn(x);
    if (!Number.isFinite(fx)) continue;
    sum += (i % 2 === 1 ? 4 : 2) * fx;
  }
  return (h / 3) * sum;
}

export class RiemannGroup extends Group {
  constructor(opts = {}) {
    super({ idPrefix: 'riemann_rects', ...opts });
    this.totalArea = opts.totalArea ?? 0;
  }

  getRiemannSum() {
    return normZero(this.totalArea);
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new RiemannGroup({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      totalArea: this.totalArea,
      ...ctorOverrides,
    });
    return this._finalizeCopy(cloned, { deep, copyUpdaters, cloneSignals, id });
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
    curve._fn = fn;
    curve._xRange = [rxMin, rxMax];
    if (opts.attach !== false) {
      this.add(curve);
    }
    return curve;
  }

  _resolveGraphInput(graphOrFn, caller) {
    if (typeof graphOrFn === 'function') {
      return { fn: graphOrFn, defaultRange: null };
    }
    if (graphOrFn && typeof graphOrFn === 'object' && typeof graphOrFn._fn === 'function') {
      return {
        fn: graphOrFn._fn,
        defaultRange: Array.isArray(graphOrFn._xRange) && graphOrFn._xRange.length >= 2
          ? [graphOrFn._xRange[0], graphOrFn._xRange[1]]
          : null,
      };
    }
    throw new TypeError(`${caller} requires a plotted curve from Axes.plot() or a function fn(x)`);
  }

  /**
   * Build a sign-consistent closed area under a curve or between two crossing curves
   * with bisected crossing roots (zero bowtie artifacts) and exact `.getExactArea()`.
   */
  getArea(graphOrFn, opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Axes.getArea options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const primary = this._resolveGraphInput(graphOrFn, 'Axes.getArea');
    const [axMin, axMax] = this.xRange;
    const [yMin, yMax] = this.yRange;

    const rawXRange = safeOpts.xRange ?? primary.defaultRange ?? [axMin, axMax];
    if (!Array.isArray(rawXRange) || rawXRange.length < 2) {
      throw new RangeError('Axes.getArea xRange must be [xMin, xMax]');
    }
    const xMin = rawXRange[0];
    const xMax = rawXRange[1];
    if (typeof xMin !== 'number' || typeof xMax !== 'number' || !Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) {
      throw new RangeError(`Axes.getArea xRange invalid: [${xMin}, ${xMax}]`);
    }
    if (this.xScale === 'log' && xMin <= 0) {
      throw new RangeError(`Logarithmic Axes.getArea requires xMin > 0, got ${xMin}`);
    }

    const rawSamples = safeOpts.samples ?? 128;
    if (typeof rawSamples !== 'number' || !Number.isFinite(rawSamples) || Math.floor(rawSamples) < 2) {
      throw new RangeError(`Axes.getArea samples must be >= 2, got ${rawSamples}`);
    }
    const samples = Math.floor(rawSamples);

    let gFn;
    if (safeOpts.boundedGraph !== undefined && safeOpts.boundedGraph !== null) {
      gFn = this._resolveGraphInput(safeOpts.boundedGraph, 'Axes.getArea(boundedGraph)').fn;
    } else {
      const baseline = safeOpts.baseline ?? (this.yScale === 'log' ? yMin : clamp(0, yMin, yMax));
      if (typeof baseline !== 'number' || !Number.isFinite(baseline) || (this.yScale === 'log' && baseline <= 0)) {
        throw new RangeError(`Axes.getArea invalid baseline: ${baseline}`);
      }
      gFn = () => baseline;
    }

    let splitSignColors = null;
    if (safeOpts.splitSignColors !== undefined && safeOpts.splitSignColors !== null) {
      if (
        !Array.isArray(safeOpts.splitSignColors)
        || safeOpts.splitSignColors.length !== 2
        || typeof safeOpts.splitSignColors[0] !== 'string'
        || typeof safeOpts.splitSignColors[1] !== 'string'
        || !safeOpts.splitSignColors[0].trim()
        || !safeOpts.splitSignColors[1].trim()
      ) {
        throw new RangeError('Axes.getArea splitSignColors must be [posColor, negColor] of non-empty color strings');
      }
      splitSignColors = [safeOpts.splitSignColors[0], safeOpts.splitSignColors[1]];
    }

    const fFn = primary.fn;
    const shouldClip = safeOpts.clip ?? this.clipPlots;
    const rawFillOpacity = safeOpts.fillOpacity !== undefined
      ? safeOpts.fillOpacity
      : (safeOpts.opacity !== undefined && safeOpts.opacity !== null ? safeOpts.opacity : 0.35);
    if (typeof rawFillOpacity !== 'number' || !Number.isFinite(rawFillOpacity) || rawFillOpacity < 0 || rawFillOpacity > 1) {
      throw new RangeError(`Axes.getArea fillOpacity must be finite in [0, 1], got ${rawFillOpacity}`);
    }
    const fillOpacity = rawFillOpacity;
    const fillColor = safeOpts.color ?? safeOpts.fill ?? PALETTE.accentSlate;
    const stroke = safeOpts.stroke !== undefined ? safeOpts.stroke : null;
    const strokeWidth = safeOpts.strokeWidth ?? 0;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth < 0) {
      throw new RangeError(`Axes.getArea strokeWidth must be finite >= 0, got ${strokeWidth}`);
    }
    const asymptoteThreshold = safeOpts.asymptoteThreshold !== undefined && safeOpts.asymptoteThreshold !== null
      ? safeOpts.asymptoteThreshold
      : (yMax - yMin) * 4;
    if (typeof asymptoteThreshold !== 'number' || Number.isNaN(asymptoteThreshold) || asymptoteThreshold <= 0) {
      throw new RangeError(`Axes.getArea asymptoteThreshold must be > 0, got ${asymptoteThreshold}`);
    }

    const evalDiff = (x) => {
      const fv = fFn(x);
      const gv = gFn(x);
      if (!this._isValidY(fv) || !this._isValidY(gv)) return NaN;
      return fv - gv;
    };

    const bisectRoot = (lo, hi, dLo, dHi) => {
      let a = lo;
      let b = hi;
      let fa = dLo;
      const maxResidual = Math.max(1e-5, 0.5 * Math.min(Math.abs(dLo), Math.abs(dHi)));
      for (let iter = 0; iter < 36; iter++) {
        const mid = (a + b) * 0.5;
        const fm = evalDiff(mid);
        if (!Number.isFinite(fm)) return null;
        if (Math.abs(fm) <= 1e-13) {
          return mid;
        }
        if (Math.abs(b - a) <= 1e-13 * Math.max(1, Math.abs(a), Math.abs(b))) {
          return Math.abs(fm) <= maxResidual ? mid : null;
        }
        if ((fa > 0 && fm > 0) || (fa < 0 && fm < 0)) {
          a = mid;
          fa = fm;
        } else {
          b = mid;
        }
      }
      const xRoot = (a + b) * 0.5;
      const fRoot = evalDiff(xRoot);
      if (!Number.isFinite(fRoot) || Math.abs(fRoot) > maxResidual) {
        return null;
      }
      return xRoot;
    };

    // Sample grid and partition into sign-consistent sub-intervals via exact bisection
    const xs = new Array(samples + 1);
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      xs[i] = this.xScale === 'log'
        ? xMin * Math.pow(xMax / xMin, u)
        : xMin + u * (xMax - xMin);
    }

    const totalSpan = xMax - xMin;
    const xEps = 1e-12 * Math.max(1e-15, totalSpan);
    const intervals = []; // { sign: 1 | -1, xs: number[] }
    let current = null;
    const flushInterval = () => {
      if (current && current.xs.length >= 2) {
        intervals.push(current);
      }
      current = null;
    };

    for (let i = 0; i < samples; i++) {
      const x0 = xs[i];
      const x1 = xs[i + 1];
      const d0 = evalDiff(x0);
      const d1 = evalDiff(x1);
      if (!Number.isFinite(d0) || !Number.isFinite(d1) || Math.abs(d1 - d0) > asymptoteThreshold) {
        flushInterval();
        continue;
      }
      const xMid = this.xScale === 'log' ? Math.sqrt(x0 * x1) : (x0 + x1) * 0.5;
      const dMid = evalDiff(xMid);
      if (
        !Number.isFinite(dMid)
        || Math.abs(dMid - d0) > asymptoteThreshold
        || Math.abs(d1 - dMid) > asymptoteThreshold
      ) {
        flushInterval();
        continue;
      }

      if (Math.abs(d0) <= 1e-13 && Math.abs(d1) <= 1e-13) {
        flushInterval();
        continue;
      }

      if ((d0 > 0 && d1 < 0) || (d0 < 0 && d1 > 0)) {
        const xRoot = bisectRoot(x0, x1, d0, d1);
        if (xRoot === null) {
          flushInterval();
          continue;
        }
        const s0 = d0 > 0 ? 1 : -1;
        const s1 = -s0;
        if (!current || current.sign !== s0) {
          flushInterval();
          current = { sign: s0, xs: [x0] };
        }
        if (xRoot > current.xs[current.xs.length - 1] + xEps) {
          current.xs.push(xRoot);
        }
        flushInterval();
        current = { sign: s1, xs: [xRoot, x1] };
        continue;
      }

      const segSign = Math.abs(d0) > 1e-13 ? (d0 > 0 ? 1 : -1) : (d1 > 0 ? 1 : -1);
      if (!current || current.sign !== segSign) {
        flushInterval();
        current = { sign: segSign, xs: [x0, x1] };
      } else {
        current.xs.push(x1);
      }

      if (Math.abs(d1) <= 1e-13) {
        flushInterval();
      }
    }
    flushInterval();

    // Compute exact signed & unsigned integral across root-bounded intervals
    let signedArea = 0;
    let unsignedArea = 0;
    for (const iv of intervals) {
      const a = iv.xs[0];
      const b = iv.xs[iv.xs.length - 1];
      if (b <= a) continue;
      const frac = clamp((b - a) / totalSpan, 0, 1);
      const subSteps = Math.max(16, Math.ceil((samples * 2) * frac));
      const val = simpsonIntegral(evalDiff, a, b, subSteps);
      signedArea += val;
      unsignedArea += Math.abs(val);
    }
    const exactAreaResult = {
      signed: normZero(signedArea),
      unsigned: normZero(unsignedArea),
    };

    const buildSubpathsForIntervals = (list) => {
      const segments = [];
      const subpathBreaks = [];
      const closedSubpaths = [];

      for (const iv of list) {
        const polyPts = [];
        for (let k = 0; k < iv.xs.length; k++) {
          const x = iv.xs[k];
          let y = fFn(x);
          if (!this._isValidY(y)) continue;
          if (shouldClip) y = clamp(y, yMin, yMax);
          polyPts.push(this.c2p(x, y));
        }
        for (let k = iv.xs.length - 1; k >= 0; k--) {
          const x = iv.xs[k];
          let y = gFn(x);
          if (!this._isValidY(y)) continue;
          if (shouldClip) y = clamp(y, yMin, yMax);
          polyPts.push(this.c2p(x, y));
        }
        // Deduplicate consecutive identical points before emitting closed ring
        const cleanPts = [];
        for (const p of polyPts) {
          if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          if (cleanPts.length === 0 || Math.hypot(p.x - cleanPts[cleanPts.length - 1].x, p.y - cleanPts[cleanPts.length - 1].y) > 1e-7) {
            cleanPts.push(p);
          }
        }
        if (cleanPts.length > 1 && Math.hypot(cleanPts[0].x - cleanPts[cleanPts.length - 1].x, cleanPts[0].y - cleanPts[cleanPts.length - 1].y) <= 1e-7) {
          cleanPts.pop();
        }
        if (cleanPts.length < 3) continue;

        subpathBreaks.push(segments.length);
        closedSubpaths.push(true);
        for (let j = 0; j < cleanPts.length; j++) {
          segments.push(lineSeg(cleanPts[j], cleanPts[(j + 1) % cleanPts.length]));
        }
      }
      return { segments, subpathBreaks, closedSubpaths };
    };

    const attachAreaApi = (node) => {
      const origCopy = node.copy.bind(node);
      node.getExactArea = () => ({ signed: exactAreaResult.signed, unsigned: exactAreaResult.unsigned });
      node.copy = (copyOpts = {}) => {
        const safeCopyOpts = copyOpts && typeof copyOpts === 'object' ? copyOpts : {};
        const { deep, copyUpdaters, cloneSignals, id, ...overrides } = safeCopyOpts;
        const cloned = origCopy(safeCopyOpts);
        if (node instanceof Group) {
          for (const [k, v] of Object.entries(overrides)) {
            if (k === 'meta' && v && typeof v === 'object') {
              cloned.meta = { ...(cloned.meta || {}), ...v };
            } else {
              cloned[k] = v;
            }
          }
        }
        attachAreaApi(cloned);
        return cloned;
      };
      return node;
    };

    let resultNode;
    if (splitSignColors) {
      const posIntervals = intervals.filter((iv) => iv.sign > 0);
      const negIntervals = intervals.filter((iv) => iv.sign < 0);
      const grp = new Group({
        idPrefix: 'axes_area',
        meta: {
          signedArea: exactAreaResult.signed,
          unsignedArea: exactAreaResult.unsigned,
          subIntervalCount: intervals.length,
        },
      });
      if (posIntervals.length > 0) {
        const geom = buildSubpathsForIntervals(posIntervals);
        grp.add(new VectorPath({
          idPrefix: 'area_pos',
          fill: splitSignColors[0],
          fillOpacity,
          stroke,
          strokeWidth,
          segments: geom.segments,
          subpathBreaks: geom.subpathBreaks,
          closedSubpaths: geom.closedSubpaths,
          meta: { sign: 1, subIntervalCount: posIntervals.length },
        }));
      }
      if (negIntervals.length > 0) {
        const geom = buildSubpathsForIntervals(negIntervals);
        grp.add(new VectorPath({
          idPrefix: 'area_neg',
          fill: splitSignColors[1],
          fillOpacity,
          stroke,
          strokeWidth,
          segments: geom.segments,
          subpathBreaks: geom.subpathBreaks,
          closedSubpaths: geom.closedSubpaths,
          meta: { sign: -1, subIntervalCount: negIntervals.length },
        }));
      }
      resultNode = attachAreaApi(grp);
    } else {
      const geom = buildSubpathsForIntervals(intervals);
      const vp = new VectorPath({
        idPrefix: 'axes_area',
        fill: fillColor,
        fillOpacity,
        stroke,
        strokeWidth,
        segments: geom.segments,
        subpathBreaks: geom.subpathBreaks,
        closedSubpaths: geom.closedSubpaths,
        meta: {
          signedArea: exactAreaResult.signed,
          unsignedArea: exactAreaResult.unsigned,
          subIntervalCount: intervals.length,
        },
      });
      resultNode = attachAreaApi(vp);
    }

    if (safeOpts.attach !== false) {
      this.add(resultNode);
    }
    return resultNode;
  }

  /**
   * Build Manim-style Riemann rectangles (`RiemannGroup`) with `dx`, multi-stop color gradient,
   * optional `boundedGraph`, and `inputSampleType: 'left' | 'right' | 'center' | 'midpoint'`.
   */
  getRiemannRectangles(graphOrFn, opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('Axes.getRiemannRectangles options must be a plain object');
    }
    const safeOpts = opts ?? {};
    const primary = this._resolveGraphInput(graphOrFn, 'Axes.getRiemannRectangles');
    const [axMin, axMax] = this.xRange;
    const [yMin, yMax] = this.yRange;

    const rawXRange = safeOpts.xRange ?? primary.defaultRange ?? [axMin, axMax];
    if (!Array.isArray(rawXRange) || rawXRange.length < 2) {
      throw new RangeError('Axes.getRiemannRectangles xRange must be [xMin, xMax]');
    }
    const xMin = rawXRange[0];
    const xMax = rawXRange[1];
    if (typeof xMin !== 'number' || typeof xMax !== 'number' || !Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) {
      throw new RangeError(`Axes.getRiemannRectangles xRange invalid: [${xMin}, ${xMax}]`);
    }
    if (this.xScale === 'log' && xMin <= 0) {
      throw new RangeError(`Logarithmic Axes.getRiemannRectangles requires xMin > 0, got ${xMin}`);
    }

    const inputSampleType = safeOpts.inputSampleType ?? 'left';
    if (!['left', 'right', 'center', 'midpoint'].includes(inputSampleType)) {
      throw new RangeError(
        `Axes.getRiemannRectangles inputSampleType must be 'left', 'right', 'center', or 'midpoint', got "${inputSampleType}"`,
      );
    }

    const widthScaleFactor = safeOpts.widthScaleFactor ?? 1.0;
    if (typeof widthScaleFactor !== 'number' || !Number.isFinite(widthScaleFactor) || widthScaleFactor <= 0 || widthScaleFactor > 1) {
      throw new RangeError(`Axes.getRiemannRectangles widthScaleFactor must be finite in (0, 1], got ${widthScaleFactor}`);
    }

    let edges;
    if (safeOpts.dx !== undefined && safeOpts.dx !== null) {
      const dx = safeOpts.dx;
      if (typeof dx !== 'number' || !Number.isFinite(dx) || dx <= 0) {
        throw new RangeError(`Axes.getRiemannRectangles dx must be finite > 0, got ${dx}`);
      }
      const approxCount = Math.ceil((xMax - xMin) / dx);
      if (approxCount > 2000) {
        throw new RangeError(`Axes.getRiemannRectangles produces ${approxCount} bars (max 2000); increase dx`);
      }
      edges = [xMin];
      let cur = xMin;
      const stepEps = dx * 1e-9;
      while (cur < xMax - stepEps) {
        const next = Math.min(xMax, cur + dx);
        if (next - cur <= stepEps) break;
        edges.push(next);
        cur = next;
      }
    } else if (safeOpts.count !== undefined && safeOpts.count !== null) {
      const count = safeOpts.count;
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 2000) {
        throw new RangeError(`Axes.getRiemannRectangles count must be an integer in [1, 2000], got ${count}`);
      }
      const step = (xMax - xMin) / count;
      edges = [];
      for (let i = 0; i <= count; i++) {
        edges.push(i === count ? xMax : xMin + i * step);
      }
    } else {
      const dx = 0.25;
      const approxCount = Math.ceil((xMax - xMin) / dx);
      if (approxCount > 2000) {
        throw new RangeError(`Axes.getRiemannRectangles default dx=0.25 produces ${approxCount} bars (max 2000); specify dx or count`);
      }
      edges = [xMin];
      let cur = xMin;
      const stepEps = dx * 1e-9;
      while (cur < xMax - stepEps) {
        const next = Math.min(xMax, cur + dx);
        if (next - cur <= stepEps) break;
        edges.push(next);
        cur = next;
      }
    }

    const barCount = Math.max(0, edges.length - 1);

    let gFn;
    if (safeOpts.boundedGraph !== undefined && safeOpts.boundedGraph !== null) {
      gFn = this._resolveGraphInput(safeOpts.boundedGraph, 'Axes.getRiemannRectangles(boundedGraph)').fn;
    } else {
      const baseline = safeOpts.baseline ?? (this.yScale === 'log' ? yMin : 0);
      if (typeof baseline !== 'number' || !Number.isFinite(baseline) || (this.yScale === 'log' && baseline <= 0)) {
        throw new RangeError(`Axes.getRiemannRectangles invalid baseline: ${baseline}`);
      }
      gFn = () => baseline;
    }

    // Build color resolver (single color, multi-stop color array, or GradientDescriptor)
    let colorStops = null;
    const rawColors = safeOpts.colors;
    const rawColor = safeOpts.color;
    if (rawColors !== undefined && rawColors !== null) {
      if (isGradientDescriptor(rawColors)) {
        colorStops = rawColors.stops.map((st) => {
          const rgba = parseColorRgba(st.color);
          if (!rgba) throw new TypeError(`Axes.getRiemannRectangles invalid gradient stop color: ${JSON.stringify(st.color)}`);
          return { offset: st.offset, rgba };
        });
      } else if (Array.isArray(rawColors) && rawColors.length >= 1) {
        colorStops = rawColors.map((c, idx) => {
          const rgba = parseColorRgba(c);
          if (!rgba) throw new TypeError(`Axes.getRiemannRectangles colors[${idx}] is not a valid CSS hex/rgb color: ${JSON.stringify(c)}`);
          return {
            offset: rawColors.length === 1 ? 0 : idx / (rawColors.length - 1),
            rgba,
          };
        });
      } else {
        throw new TypeError('Axes.getRiemannRectangles colors must be a non-empty color array or GradientDescriptor');
      }
    } else if (isGradientDescriptor(rawColor)) {
      colorStops = rawColor.stops.map((st) => {
        const rgba = parseColorRgba(st.color);
        if (!rgba) throw new TypeError(`Axes.getRiemannRectangles invalid gradient stop color: ${JSON.stringify(st.color)}`);
        return { offset: st.offset, rgba };
      });
    }

    const fallbackColor = typeof rawColor === 'string' ? rawColor : PALETTE.accentSlate;
    const rawFillOpacity = safeOpts.fillOpacity ?? 0.65;
    if (typeof rawFillOpacity !== 'number' || !Number.isFinite(rawFillOpacity) || rawFillOpacity < 0 || rawFillOpacity > 1) {
      throw new RangeError(`Axes.getRiemannRectangles fillOpacity must be finite in [0, 1], got ${rawFillOpacity}`);
    }
    const fillOpacity = rawFillOpacity;
    const stroke = safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.bg;
    const strokeWidth = safeOpts.strokeWidth ?? 1.2;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth < 0) {
      throw new RangeError(`Axes.getRiemannRectangles strokeWidth must be finite >= 0, got ${strokeWidth}`);
    }
    const shouldClip = safeOpts.clip ?? this.clipPlots;
    const fFn = primary.fn;

    const group = new RiemannGroup({ idPrefix: 'riemann_rects' });
    let totalArea = 0;

    for (let i = 0; i < barCount; i++) {
      const x0 = edges[i];
      const x1 = edges[i + 1];
      const barDx = x1 - x0;
      const xSample = inputSampleType === 'right'
        ? x1
        : (inputSampleType === 'center' || inputSampleType === 'midpoint')
          ? (x0 + x1) * 0.5
          : x0;

      let yTop = fFn(xSample);
      let yBot = gFn(xSample);
      if (!this._isValidY(yBot)) yBot = this.yScale === 'log' ? yMin : 0;
      if (!this._isValidY(yTop)) yTop = yBot;

      totalArea += barDx * (yTop - yBot);

      const pLeft = this.c2p(x0, yBot);
      const pRight = this.c2p(x1, yBot);
      const yTopPlot = shouldClip ? clamp(yTop, yMin, yMax) : yTop;
      const yBotPlot = shouldClip ? clamp(yBot, yMin, yMax) : yBot;
      const pyTop = this.c2p(xSample, yTopPlot).y;
      const pyBot = this.c2p(xSample, yBotPlot).y;

      const fullW = Math.abs(pRight.x - pLeft.x);
      const rw = Math.max(0, fullW * widthScaleFactor);
      const cx = (pLeft.x + pRight.x) * 0.5;
      const rx = cx - rw * 0.5;
      const ry = Math.min(pyTop, pyBot);
      const rh = Math.abs(pyBot - pyTop);

      const u = barCount <= 1 ? 0 : i / (barCount - 1);
      const barFill = colorStops ? sampleColorStops(colorStops, u) : fallbackColor;

      const rect = VectorPath.rect(rx, ry, rw, rh, {
        stroke,
        fill: barFill,
        fillOpacity,
        strokeWidth,
      });
      group.add(rect);
    }

    group.totalArea = normZero(totalArea);
    if (safeOpts.attach !== false) {
      this.add(group);
    }
    return group;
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
    if (opts.attach !== false) {
      this.add(areaPath);
    }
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
    if (opts.attach !== false) {
      this.add(line);
    }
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
    if (opts.attach !== false) {
      this.add(group);
    }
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
    if (opts.attach !== false) {
      this.add(curve);
    }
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
    if (opts.attach !== false) {
      this.add(contour);
    }
    return contour;
  }

  /**
   * Compute multi-level iso-contours f(x, y) = c across `opts.levels` (array or positive count).
   * Uses Obsidian-compliant monochrome or 2-hue cool-to-warm (#60A5FA / #A1A1AA / #EAB308) scales.
   */
  plotContours(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Axes.plotContours requires a function fn(x, y)');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const [rxMin, rxMax] = safeOpts.xRange ?? [xMin, xMax];
    const [ryMin, ryMax] = safeOpts.yRange ?? [yMin, yMax];
    if (!Number.isFinite(rxMin) || !Number.isFinite(rxMax) || rxMax <= rxMin) {
      throw new RangeError(`Axes.plotContours xRange invalid: [${rxMin}, ${rxMax}]`);
    }
    if (!Number.isFinite(ryMin) || !Number.isFinite(ryMax) || ryMax <= ryMin) {
      throw new RangeError(`Axes.plotContours yRange invalid: [${ryMin}, ${ryMax}]`);
    }
    if (this.xScale === 'log' && rxMin <= 0) {
      throw new RangeError(`Logarithmic plotContours requires rxMin > 0, got ${rxMin}`);
    }
    if (this.yScale === 'log' && ryMin <= 0) {
      throw new RangeError(`Logarithmic plotContours requires ryMin > 0, got ${ryMin}`);
    }

    const safeFn = (x, y) => {
      try {
        return fn(x, y);
      } catch {
        return NaN;
      }
    };

    let levels;
    if (Array.isArray(safeOpts.levels)) {
      if (safeOpts.levels.length === 0) {
        throw new RangeError('Axes.plotContours levels array must not be empty');
      }
      levels = safeOpts.levels.map((v, idx) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw new RangeError(`Axes.plotContours levels[${idx}] must be finite, got ${v}`);
        }
        return Object.is(v, -0) ? 0 : v;
      });
    } else if (safeOpts.levels === undefined || typeof safeOpts.levels === 'number') {
      const count = safeOpts.levels ?? 7;
      if (!Number.isInteger(count) || count < 1) {
        throw new RangeError(`Axes.plotContours levels count must be an integer >= 1, got ${count}`);
      }
      const sCols = Math.max(8, Math.floor(safeOpts.cols ?? safeOpts.samples ?? 48));
      const sRows = Math.max(8, Math.floor(safeOpts.rows ?? safeOpts.samples ?? 32));
      let minVal = Infinity;
      let maxVal = -Infinity;
      for (let r = 0; r <= sRows; r++) {
        const v = r / sRows;
        const y = this.yScale === 'log' ? ryMin * Math.pow(ryMax / ryMin, v) : lerp(ryMin, ryMax, v);
        for (let c = 0; c <= sCols; c++) {
          const u = c / sCols;
          const x = this.xScale === 'log' ? rxMin * Math.pow(rxMax / rxMin, u) : lerp(rxMin, rxMax, u);
          const val = safeFn(x, y);
          if (typeof val === 'number' && Number.isFinite(val)) {
            if (val < minVal) minVal = val;
            if (val > maxVal) maxVal = val;
          }
        }
      }
      if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
        const emptyGroup = new Group({ idPrefix: 'contour_plot' });
        if (safeOpts.attach !== false) this.add(emptyGroup);
        return emptyGroup;
      }
      if (maxVal - minVal <= 1e-12) {
        levels = [Object.is(minVal, -0) ? 0 : minVal];
      } else {
        levels = [];
        for (let k = 0; k < count; k++) {
          const lv = lerp(minVal, maxVal, (k + 1) / (count + 1));
          levels.push(Object.is(lv, -0) ? 0 : lv);
        }
      }
    } else {
      throw new TypeError('Axes.plotContours levels must be an array of finite numbers or a positive integer count');
    }

    const colorScale = safeOpts.colorScale ?? 'monochrome';
    const explicitColors = Array.isArray(safeOpts.colors) && safeOpts.colors.length > 0 ? safeOpts.colors : null;
    if (!explicitColors && colorScale !== 'monochrome' && colorScale !== 'accent' && colorScale !== 'cool-warm') {
      throw new RangeError(`Axes.plotContours unknown colorScale "${colorScale}". Expected 'monochrome', 'accent', or 'cool-warm'`);
    }

    const resolveLevelColor = (idx, total) => {
      if (explicitColors) {
        return explicitColors[idx % explicitColors.length];
      }
      const u = total <= 1 ? 0.5 : idx / (total - 1);
      if (colorScale === 'monochrome') {
        // Pure monochrome ramp (#71717A -> #A1A1AA -> #F5F5F7) -> 0 chromatic hues & >= 3.0:1 WCAG over #060608
        const toHex = (r, g, b) => {
          const h = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
          return `#${h(r)}${h(g)}${h(b)}`;
        };
        if (u <= 0.5) {
          const t = u * 2;
          return toHex(lerp(0x71, 0xa1, t), lerp(0x71, 0xa1, t), lerp(0x7a, 0xaa, t));
        }
        const t = (u - 0.5) * 2;
        return toHex(lerp(0xa1, 0xf5, t), lerp(0xa1, 0xf5, t), lerp(0xaa, 0xf7, t));
      }
      // Obsidian 2-hue cool-to-warm: strictly #60A5FA (low) -> #A1A1AA (mid) -> #EAB308 (high)
      // Varies alpha only on the two canonical RGBs so VisualAuditor sees <= 2 distinct chromatic hexes.
      if (Math.abs(u - 0.5) < 0.08 && total >= 3) {
        return PALETTE.inkMuted;
      }
      if (u < 0.5) {
        const alpha = Number(lerp(0.95, 0.5, u * 2).toFixed(3));
        return `rgba(96, 165, 250, ${alpha})`;
      }
      const alpha = Number(lerp(0.5, 0.95, (u - 0.5) * 2).toFixed(3));
      return `rgba(234, 179, 8, ${alpha})`;
    };

    const group = new Group({ idPrefix: 'contour_plot' });
    const showLabels = Boolean(safeOpts.showLabels ?? false);
    const labelFormatter = typeof safeOpts.labelFormatter === 'function'
      ? safeOpts.labelFormatter
      : (v) => formatTickValue(v);

    for (let i = 0; i < levels.length; i++) {
      const level = levels[i];
      const strokeColor = resolveLevelColor(i, levels.length);
      const vp = this.plotImplicit((x, y) => safeFn(x, y) - level, {
        xRange: [rxMin, rxMax],
        yRange: [ryMin, ryMax],
        cols: safeOpts.cols ?? safeOpts.samples ?? 64,
        rows: safeOpts.rows ?? safeOpts.samples ?? 44,
        stroke: strokeColor,
        strokeWidth: safeOpts.strokeWidth ?? 2,
        lineDash: safeOpts.lineDash ?? [],
        attach: false,
      });
      vp.meta = { ...(vp.meta || {}), level };
      group.add(vp);

      if (showLabels && vp.segments.length > 0) {
        // Find the longest subpath and place a crisp label near its midpoint
        const breaks = vp.subpathBreaks.length > 0 ? vp.subpathBreaks : [0];
        let bestStart = 0;
        let bestLen = 0;
        for (let b = 0; b < breaks.length; b++) {
          const s0 = breaks[b];
          const s1 = b + 1 < breaks.length ? breaks[b + 1] : vp.segments.length;
          const len = s1 - s0;
          if (len > bestLen) {
            bestLen = len;
            bestStart = s0;
          }
        }
        const midIdx = bestStart + Math.floor(bestLen * 0.5);
        const seg = vp.segments[Math.min(midIdx, vp.segments.length - 1)];
        const midPt = seg[0];
        const tag = new TextNode({
          text: String(labelFormatter(level)).normalize('NFC'),
          x: midPt.x,
          y: midPt.y - 10,
          fontSize: safeOpts.labelFontSize ?? 14,
          fontFamily: TYPOGRAPHY.mono,
          color: safeOpts.labelColor ?? PALETTE.ink,
          align: 'center',
        });
        tag.meta = { ...(tag.meta || {}), level, contourLabel: true, isPlotLabel: true };
        group.add(tag);
      }
    }

    if (safeOpts.attach !== false) {
      this.add(group);
    }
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
    if (opts.attach !== false) {
      this.add(curve);
    }
    return curve;
  }

  /**
   * Plot a filled polar region bounded between `rInnerFn(theta)` (default `() => 0`)
   * and `rFn(theta)` over `thetaRange = [tMin, tMax]`.
   * Supports `{ attach: true }` (default) and `{ attach: false }`.
   */
  plotPolarArea(rFn, opts = {}) {
    if (typeof rFn !== 'function') {
      throw new TypeError('PolarPlane.plotPolarArea requires a function rFn(theta)');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const rInnerFn = safeOpts.rInnerFn ?? (() => 0);
    if (typeof rInnerFn !== 'function') {
      throw new TypeError('PolarPlane.plotPolarArea rInnerFn must be a function');
    }
    const thetaRange = safeOpts.thetaRange ?? [0, Math.PI * 2];
    if (!Array.isArray(thetaRange) || thetaRange.length < 2) {
      throw new RangeError('PolarPlane.plotPolarArea thetaRange must be [thetaMin, thetaMax]');
    }
    const [tMin, tMax] = thetaRange;
    if (typeof tMin !== 'number' || !Number.isFinite(tMin) || typeof tMax !== 'number' || !Number.isFinite(tMax) || tMax <= tMin) {
      throw new RangeError(`PolarPlane.plotPolarArea thetaRange invalid: [${tMin}, ${tMax}]`);
    }
    const rawSamples = safeOpts.samples ?? 180;
    if (typeof rawSamples !== 'number' || !Number.isFinite(rawSamples) || Math.floor(rawSamples) < 2) {
      throw new RangeError(`PolarPlane.plotPolarArea samples must be >= 2, got ${rawSamples}`);
    }
    const samples = Math.floor(rawSamples);
    const shouldClip = safeOpts.clip ?? this.clipPlots;

    const outerPts = [];
    const innerPtsFwd = [];
    for (let i = 0; i <= samples; i++) {
      const th = lerp(tMin, tMax, i / samples);
      let rIn;
      try {
        rIn = rInnerFn(th);
      } catch {
        rIn = NaN;
      }
      if (typeof rIn !== 'number' || !Number.isFinite(rIn)) rIn = 0;
      if (shouldClip) rIn = clamp(rIn, -this.rMax, this.rMax);

      let rOut;
      try {
        rOut = rFn(th);
      } catch {
        rOut = NaN;
      }
      if (typeof rOut !== 'number' || !Number.isFinite(rOut)) rOut = rIn;
      if (shouldClip) rOut = clamp(rOut, -this.rMax, this.rMax);

      outerPts.push(this.polarToPixel(rOut, th));
      innerPtsFwd.push(this.polarToPixel(rIn, th));
    }
    const innerPts = innerPtsFwd.reverse();

    const allInnerOrigin = innerPts.every((pt) => Math.hypot(pt.x, pt.y) < 1e-9);
    const outerClosed = outerPts.length >= 2 && Math.hypot(
      outerPts[0].x - outerPts[outerPts.length - 1].x,
      outerPts[0].y - outerPts[outerPts.length - 1].y,
    ) < 1e-3;
    const innerClosed = innerPts.length >= 2 && Math.hypot(
      innerPts[0].x - innerPts[innerPts.length - 1].x,
      innerPts[0].y - innerPts[innerPts.length - 1].y,
    ) < 1e-3;

    let areaPath;
    if (!allInnerOrigin && outerClosed && innerClosed) {
      const segments = [];
      for (let j = 0; j < outerPts.length - 1; j++) {
        segments.push(lineSeg(outerPts[j], outerPts[j + 1]));
      }
      const outerSegs = segments.length;
      for (let j = 0; j < innerPts.length - 1; j++) {
        segments.push(lineSeg(innerPts[j], innerPts[j + 1]));
      }
      areaPath = new VectorPath({
        segments,
        subpathBreaks: [0, outerSegs],
        closedSubpaths: [true, true],
        fill: safeOpts.fill ?? 'rgba(234, 179, 8, 0.25)',
        fillRule: safeOpts.fillRule ?? 'nonzero',
        fillOpacity: safeOpts.fillOpacity ?? 1,
        stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentAmber,
        strokeWidth: safeOpts.strokeWidth ?? 2,
        lineDash: safeOpts.lineDash ?? [],
      });
    } else {
      const pts = allInnerOrigin
        ? (outerClosed ? outerPts : [...outerPts, { x: 0, y: 0 }])
        : [...outerPts, ...innerPts];
      areaPath = VectorPath.fromPoints(pts, {
        closed: true,
        fill: safeOpts.fill ?? 'rgba(234, 179, 8, 0.25)',
        fillRule: safeOpts.fillRule ?? 'nonzero',
        fillOpacity: safeOpts.fillOpacity ?? 1,
        stroke: safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.accentAmber,
        strokeWidth: safeOpts.strokeWidth ?? 2,
        lineDash: safeOpts.lineDash ?? [],
      });
    }
    if (safeOpts.attach !== false) {
      this.add(areaPath);
    }
    return areaPath;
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

function normZero2(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function mul2x2(A, B) {
  return [
    normZero2(A[0] * B[0] + A[1] * B[2]),
    normZero2(A[0] * B[1] + A[1] * B[3]),
    normZero2(A[2] * B[0] + A[3] * B[2]),
    normZero2(A[2] * B[1] + A[3] * B[3]),
  ];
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
    flat[i] = normZero2(flat[i]);
  }
  return flat;
}

/**
 * Exact 2x2 polar decomposition M = R * S where R is orthogonal and S is symmetric positive definite.
 * Handles det > 0 (rotation R(theta) * SPD S, including 180-deg R(pi) = -I),
 * det < 0 (reflection-orthogonal Q * SPD S), and singular det ≈ 0 cleanly with zero NaNs.
 */
export function decomposePolar2x2(matrix) {
  const [a, b, c, d] = normalizeMatrix2x2(matrix);
  const det = normZero2(a * d - b * c);
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));

  if (scale === 0) {
    return {
      det: 0,
      orientation: 'singular',
      theta: 0,
      R: [1, 0, 0, 1],
      S: [a, b, c, d],
    };
  }

  const sa = a / scale;
  const sb = b / scale;
  const sc = c / scale;
  const sd = d / scale;
  const sDet = sa * sd - sb * sc;
  const sNormSq = sa * sa + sb * sb + sc * sc + sd * sd;
  const sDetTol = 1e-12 * sNormSq;

  if (Math.abs(sDet) <= sDetTol) {
    return {
      det,
      orientation: 'singular',
      theta: 0,
      R: [1, 0, 0, 1],
      S: [a, b, c, d],
    };
  }

  if (sDet > sDetTol) {
    const p = sa + sd;
    const q = sc - sb;
    let theta;
    if (Math.hypot(p, q) <= 1e-12 * Math.sqrt(sNormSq)) {
      theta = Math.PI;
    } else {
      theta = normZero2(Math.atan2(q, p));
    }
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const R = [normZero2(cosT), normZero2(-sinT), normZero2(sinT), normZero2(cosT)];
    const rT = [cosT, sinT, -sinT, cosT];
    const rawS = mul2x2(rT, [sa, sb, sc, sd]);
    const offDiag = normZero2((rawS[1] + rawS[2]) * 0.5 * scale);
    const S = [normZero2(rawS[0] * scale), offDiag, offDiag, normZero2(rawS[3] * scale)];
    return {
      det,
      orientation: 'positive',
      theta,
      R,
      S,
    };
  }

  // sDet < -sDetTol: J * M has det > 0 where J = diag(1, -1), so M = (J * R_pos) * S
  const jm = [a, b, -c, -d];
  const pos = decomposePolar2x2(jm);
  const Q = [pos.R[0], pos.R[1], normZero2(-pos.R[2]), normZero2(-pos.R[3])];
  return {
    det,
    orientation: 'negative',
    theta: pos.theta,
    R: Q,
    S: pos.S,
  };
}

function spdPower2x2(S, p) {
  const s00 = S[0];
  const s01 = (S[1] + S[2]) * 0.5;
  const s11 = S[3];
  const halfTr = (s00 + s11) * 0.5;
  const halfDiff = (s00 - s11) * 0.5;
  const r = Math.hypot(halfDiff, s01);
  const lamMax = halfTr + r;
  if (!Number.isFinite(lamMax) || lamMax <= 0) {
    return null;
  }
  const eigFloor = Math.min(1e-12, Math.max(Number.MIN_VALUE, lamMax * 1e-12));
  const lam1 = Math.max(eigFloor, lamMax);
  const lam2 = Math.max(eigFloor, halfTr - r);
  const mu1 = Math.pow(lam1, p);
  const mu2 = Math.pow(lam2, p);
  if (!Number.isFinite(mu1) || !Number.isFinite(mu2)) {
    return null;
  }
  const phi = r > 0 ? 0.5 * Math.atan2(s01, halfDiff) : 0;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const c2 = c * c;
  const s2 = s * s;
  const cs = c * s;
  const off = normZero2((mu1 - mu2) * cs);
  return [
    normZero2(mu1 * c2 + mu2 * s2),
    off,
    off,
    normZero2(mu1 * s2 + mu2 * c2),
  ];
}

/**
 * Interpolate 2x2 matrix `fromMatrix -> toMatrix` at `progress` using `'linear'` or `'polar'` mode.
 * In `'polar'` mode, when `fromMatrix` is invertible and `det(to * from^-1) > 0`,
 * interpolates R(p*theta) * S^p * from via closed-form 2x2 SPD power, preserving det > 0 even
 * under overshoot easing (`p < 0` or `p > 1`) while matching exact endpoints M(0) = from, M(1) = to.
 */
export function interpolateMatrix2x2(fromMatrix, toMatrix, progress, mode = 'linear') {
  const f = normalizeMatrix2x2(fromMatrix);
  const t = normalizeMatrix2x2(toMatrix);
  if (typeof progress !== 'number' || !Number.isFinite(progress)) {
    throw new RangeError(`interpolateMatrix2x2 progress must be finite, got ${progress}`);
  }
  if (mode !== 'linear' && mode !== 'polar') {
    throw new RangeError(`interpolateMatrix2x2 unknown mode "${mode}". Expected 'linear' or 'polar'`);
  }

  const linearRes = () => [
    normZero2(lerp(f[0], t[0], progress)),
    normZero2(lerp(f[1], t[1], progress)),
    normZero2(lerp(f[2], t[2], progress)),
    normZero2(lerp(f[3], t[3], progress)),
  ];

  if (mode === 'linear') {
    return linearRes();
  }

  const fScale = Math.max(Math.abs(f[0]), Math.abs(f[1]), Math.abs(f[2]), Math.abs(f[3]));
  if (fScale === 0) {
    return linearRes();
  }
  const sf = [f[0] / fScale, f[1] / fScale, f[2] / fScale, f[3] / fScale];
  const sDetFrom = sf[0] * sf[3] - sf[1] * sf[2];
  const sNormSqFrom = sf[0] * sf[0] + sf[1] * sf[1] + sf[2] * sf[2] + sf[3] * sf[3];
  if (Math.abs(sDetFrom) <= 1e-12 * sNormSqFrom) {
    return linearRes();
  }
  const invSf = [sf[3] / sDetFrom, -sf[1] / sDetFrom, -sf[2] / sDetFrom, sf[0] / sDetFrom];
  const rawDelta = mul2x2(t, invSf);
  const delta = [
    normZero2(rawDelta[0] / fScale),
    normZero2(rawDelta[1] / fScale),
    normZero2(rawDelta[2] / fScale),
    normZero2(rawDelta[3] / fScale),
  ];
  if (!delta.every(Number.isFinite)) {
    return linearRes();
  }
  const dScale = Math.max(Math.abs(delta[0]), Math.abs(delta[1]), Math.abs(delta[2]), Math.abs(delta[3]));
  if (dScale === 0) {
    return linearRes();
  }
  const sd = [delta[0] / dScale, delta[1] / dScale, delta[2] / dScale, delta[3] / dScale];
  const sDetDelta = sd[0] * sd[3] - sd[1] * sd[2];
  const sNormSqDelta = sd[0] * sd[0] + sd[1] * sd[1] + sd[2] * sd[2] + sd[3] * sd[3];
  if (sDetDelta <= 1e-12 * sNormSqDelta) {
    return linearRes();
  }

  const { theta, S } = decomposePolar2x2(delta);
  const ang = progress * theta;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  const Rp = [cosA, -sinA, sinA, cosA];
  const Sp = spdPower2x2(S, progress);
  if (!Sp) {
    return linearRes();
  }
  const res = mul2x2(mul2x2(Rp, Sp), f);
  return res.every(Number.isFinite) ? res : linearRes();
}

function normalizeCustomVector(v, idx) {
  if (!v || typeof v !== 'object') {
    throw new TypeError(`LinearTransformGrid vector[${idx}] must be an object { x, y, color?, label? }`);
  }
  if (typeof v.x !== 'number' || !Number.isFinite(v.x) || typeof v.y !== 'number' || !Number.isFinite(v.y)) {
    throw new RangeError(`LinearTransformGrid vector[${idx}] coordinates must be finite, got (${v.x}, ${v.y})`);
  }
  return {
    x: normZero2(v.x),
    y: normZero2(v.y),
    color: v.color ?? PALETTE.ink,
    label: v.label != null ? String(v.label).normalize('NFC') : null,
  };
}

function normalizeCustomRegion(r, idx) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.points) || r.points.length < 2) {
    throw new TypeError(`LinearTransformGrid region[${idx}] must have points array with length >= 2`);
  }
  const points = r.points.map((pt, pIdx) => {
    const px = Array.isArray(pt) ? pt[0] : pt?.x;
    const py = Array.isArray(pt) ? pt[1] : pt?.y;
    if (typeof px !== 'number' || !Number.isFinite(px) || typeof py !== 'number' || !Number.isFinite(py)) {
      throw new RangeError(`LinearTransformGrid region[${idx}].points[${pIdx}] must be finite`);
    }
    return [normZero2(px), normZero2(py)];
  });
  return {
    points,
    fill: r.fill ?? null,
    stroke: r.stroke ?? PALETTE.ink,
    strokeWidth: r.strokeWidth ?? 2,
    closed: Boolean(r.closed ?? true),
  };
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

    const allowSingular = Boolean(safeOpts.allowSingular ?? false);

    let matrices = null;
    let matrix;
    if (safeOpts.matrices != null) {
      if (!Array.isArray(safeOpts.matrices) || safeOpts.matrices.length === 0) {
        throw new RangeError('LinearTransformGrid matrices must be a non-empty array of 2x2 matrices');
      }
      matrices = safeOpts.matrices.map((m) => normalizeMatrix2x2(m));
      if (!allowSingular) {
        let acc = [1, 0, 0, 1];
        for (let i = 0; i < matrices.length; i++) {
          const d = matrices[i][0] * matrices[i][3] - matrices[i][1] * matrices[i][2];
          if (Math.abs(d) < 1e-9) {
            throw new RangeError(`LinearTransformGrid matrices[${i}] is singular (det=${d})`);
          }
          acc = mul2x2(matrices[i], acc);
          const accDet = acc[0] * acc[3] - acc[1] * acc[2];
          if (Math.abs(accDet) < 1e-9) {
            throw new RangeError(`LinearTransformGrid composed product through matrices[${i}] is singular (det=${accDet})`);
          }
        }
      }
      matrix = matrices[matrices.length - 1];
    } else {
      matrix = normalizeMatrix2x2(safeOpts.matrix ?? [1, 0, 0, 1]);
      const det = matrix[0] * matrix[3] - matrix[1] * matrix[2];
      if (!allowSingular && Math.abs(det) < 1e-9) {
        throw new RangeError(`LinearTransformGrid matrix is singular (det=${det})`);
      }
    }

    const interpolation = safeOpts.interpolation ?? 'linear';
    if (interpolation !== 'linear' && interpolation !== 'polar') {
      throw new RangeError(`LinearTransformGrid unknown interpolation "${interpolation}". Expected 'linear' or 'polar'`);
    }

    const progress = safeOpts.progress ?? 1;
    if (typeof progress !== 'number' || !Number.isFinite(progress)) {
      throw new RangeError(`LinearTransformGrid progress must be finite, got ${progress}`);
    }

    const vectors = Array.isArray(safeOpts.vectors)
      ? safeOpts.vectors.map((v, i) => normalizeCustomVector(v, i))
      : [];
    const regions = Array.isArray(safeOpts.regions)
      ? safeOpts.regions.map((r, i) => normalizeCustomRegion(r, i))
      : [];

    super({ idPrefix: 'linear_transform_grid', ...safeOpts });

    this.width = width;
    this.height = height;
    this.xRange = xRange;
    this.yRange = yRange;
    this.matrix = matrix;
    this.matrices = matrices;
    this.interpolation = interpolation;
    this.allowSingular = allowSingular;
    this.progress = progress;

    this.showBackgroundGrid = Boolean(safeOpts.showBackgroundGrid ?? true);
    this.showAxes = Boolean(safeOpts.showAxes ?? true);
    this.showBasisVectors = Boolean(safeOpts.showBasisVectors ?? true);
    this.showBasisLabels = Boolean(safeOpts.showBasisLabels ?? true);
    this.clipGrid = Boolean(safeOpts.clipGrid ?? true);

    this.showEigenvectors = Boolean(safeOpts.showEigenvectors ?? false);
    this.showEigenlines = Boolean(safeOpts.showEigenlines ?? safeOpts.showEigenvectors ?? false);
    this.eigenColor = safeOpts.eigenColor ?? PALETTE.ink;
    this.eigenLineColor = safeOpts.eigenLineColor ?? 'rgba(161, 161, 170, 0.55)';

    this.showDeterminantArea = Boolean(safeOpts.showDeterminantArea ?? false);
    this.showDeterminantLabel = Boolean(safeOpts.showDeterminantLabel ?? false);
    this.detPositiveFill = safeOpts.detPositiveFill ?? 'rgba(234, 179, 8, 0.20)';
    this.detPositiveStroke = safeOpts.detPositiveStroke ?? PALETTE.accentAmber;
    this.detNegativeFill = safeOpts.detNegativeFill ?? 'rgba(96, 165, 250, 0.20)';
    this.detNegativeStroke = safeOpts.detNegativeStroke ?? PALETTE.accentSlate;

    this.vectors = vectors;
    this.regions = regions;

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

  getComposedMatrix(stageCount = (Array.isArray(this.matrices) ? this.matrices.length : 1)) {
    if (!Array.isArray(this.matrices) || this.matrices.length === 0) {
      return stageCount <= 0 ? [1, 0, 0, 1] : normalizeMatrix2x2(this.matrix);
    }
    const k = clamp(Math.floor(stageCount), 0, this.matrices.length);
    let acc = [1, 0, 0, 1];
    for (let i = 0; i < k; i++) {
      acc = mul2x2(normalizeMatrix2x2(this.matrices[i]), acc);
    }
    return acc;
  }

  getActiveMatrix(progress = this.progress) {
    const mode = this.interpolation === 'polar' ? 'polar' : 'linear';
    if (Array.isArray(this.matrices) && this.matrices.length > 0) {
      const n = this.matrices.length;
      const p = Number.isFinite(progress) ? clamp(progress, 0, 1) : 1;
      if (p <= 0) return [1, 0, 0, 1];
      if (p >= 1) return this.getComposedMatrix(n);
      const scaled = p * n;
      const stageIdx = Math.min(n - 1, Math.floor(scaled));
      const localP = scaled - stageIdx;
      const fromM = this.getComposedMatrix(stageIdx);
      const toM = this.getComposedMatrix(stageIdx + 1);
      return interpolateMatrix2x2(fromM, toM, localP, mode);
    }
    const m = normalizeMatrix2x2(this.matrix);
    const p = Number.isFinite(progress) ? progress : 1;
    return interpolateMatrix2x2([1, 0, 0, 1], m, p, mode);
  }

  getDeterminant(progress = this.progress) {
    const [a, b, c, d] = this.getActiveMatrix(progress);
    return normZero2(a * d - b * c);
  }

  /**
   * Compute eigenmodes of the target transform matrix (or final composed product when `matrices`
   * is provided). Eigenvectors are evaluated on this target eigenbasis and mapped smoothly by the
   * active matrix as `progress` animates from `0 -> 1`.
   */
  getEigenmodes() {
    const target = Array.isArray(this.matrices) && this.matrices.length > 0
      ? this.getComposedMatrix(this.matrices.length)
      : normalizeMatrix2x2(this.matrix);
    return computeLinearEigenmodes(target);
  }

  addVector(v) {
    this.vectors.push(normalizeCustomVector(v, this.vectors.length));
    return this;
  }

  addRegion(r) {
    this.regions.push(normalizeCustomRegion(r, this.regions.length));
    return this;
  }

  transformMathPoint(x, y, progress = this.progress) {
    const [a, b, c, d] = this.getActiveMatrix(progress);
    return {
      x: normZero2(a * x + b * y),
      y: normZero2(c * x + d * y),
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
    const baseAlpha = ctx.globalAlpha ?? 1;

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

    const origin = this.c2p(0, 0);

    // 3b. Custom deformed regions (e.g. unit circle / polygons)
    if (Array.isArray(this.regions) && this.regions.length > 0) {
      for (const reg of this.regions) {
        if (!reg || !Array.isArray(reg.points) || reg.points.length < 2) continue;
        ctx.beginPath();
        for (let i = 0; i < reg.points.length; i++) {
          const tm = this.transformMathPoint(reg.points[i][0], reg.points[i][1]);
          const pt = this.c2p(tm.x, tm.y);
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        if (reg.closed) ctx.closePath();
        if (reg.fill) {
          ctx.fillStyle = reg.fill;
          ctx.fill();
        }
        if (reg.stroke && (reg.strokeWidth ?? 2) > 0) {
          ctx.strokeStyle = reg.stroke;
          ctx.lineWidth = reg.strokeWidth ?? 2;
          ctx.stroke();
        }
      }
    }

    // 3c. Determinant unit-square parallelogram (amber det >= 0, slate + clipped hatch det < 0) & optional label
    if (this.showDeterminantArea || this.showDeterminantLabel) {
      const p00 = origin;
      const m10 = this.transformMathPoint(1, 0);
      const m11 = this.transformMathPoint(1, 1);
      const m01 = this.transformMathPoint(0, 1);
      const p10 = this.c2p(m10.x, m10.y);
      const p11 = this.c2p(m11.x, m11.y);
      const p01 = this.c2p(m01.x, m01.y);
      const det = this.getDeterminant();

      if (this.showDeterminantArea) {
        const isPos = det >= 0;

        ctx.beginPath();
        ctx.moveTo(p00.x, p00.y);
        ctx.lineTo(p10.x, p10.y);
        ctx.lineTo(p11.x, p11.y);
        ctx.lineTo(p01.x, p01.y);
        ctx.closePath();

        ctx.fillStyle = isPos ? this.detPositiveFill : this.detNegativeFill;
        ctx.fill();

        // Orientation-reversal diagonal hatch lines clipped inside parallelogram (strictly 2-hue Obsidian)
        if (!isPos) {
          ctx.save();
          ctx.clip();
          let minX = Math.min(p00.x, p10.x, p11.x, p01.x);
          let maxX = Math.max(p00.x, p10.x, p11.x, p01.x);
          let minY = Math.min(p00.y, p10.y, p11.y, p01.y);
          let maxY = Math.max(p00.y, p10.y, p11.y, p01.y);
          if (this.clipGrid) {
            minX = Math.max(minX, -halfW);
            maxX = Math.min(maxX, halfW);
            minY = Math.max(minY, -halfH);
            maxY = Math.min(maxY, halfH);
          }
          const boxW = maxX - minX;
          const boxH = maxY - minY;
          const span = boxW + boxH;
          const step = Math.max(12, span / 200);
          if (Number.isFinite(span) && span > 0 && Number.isFinite(step) && step > 0 && boxW > 0 && boxH > 0) {
            ctx.strokeStyle = this.detNegativeStroke;
            ctx.lineWidth = 1;
            ctx.globalAlpha = baseAlpha * 0.45;
            ctx.beginPath();
            for (let d = 0; d <= span; d += step) {
              ctx.moveTo(minX + d, minY);
              ctx.lineTo(minX + d - boxH, minY + boxH);
            }
            ctx.stroke();
          }
          ctx.restore();
        }

        ctx.globalAlpha = baseAlpha;
        ctx.strokeStyle = isPos ? this.detPositiveStroke : this.detNegativeStroke;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(p00.x, p00.y);
        ctx.lineTo(p10.x, p10.y);
        ctx.lineTo(p11.x, p11.y);
        ctx.lineTo(p01.x, p01.y);
        ctx.closePath();
        ctx.stroke();
      }

      if (this.showDeterminantLabel && typeof ctx.fillText === 'function') {
        let cx = (p00.x + p10.x + p11.x + p01.x) * 0.25;
        let cy = (p00.y + p10.y + p11.y + p01.y) * 0.25;
        if (Math.abs(det) < 0.08) {
          // Offset degenerate/near-degenerate label cleanly off collapsed basis span
          const sx = p11.x - p00.x;
          const sy = p11.y - p00.y;
          const slen = Math.hypot(sx, sy);
          if (slen > 1e-3) {
            let nx = -sy / slen;
            let ny = sx / slen;
            if (ny > 0) {
              nx = -nx;
              ny = -ny;
            }
            cx += nx * 24;
            cy += ny * 24;
          } else {
            cy -= 24;
          }
        }
        const detClean = Math.abs(det) < 1e-9 ? 0 : det;
        const detStr = `det = ${detClean.toFixed(2)}`.normalize('NFC');
        this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.sans);
        ctx.font = `600 ${Math.max(14, Math.round(this.fontSize * 0.88))}px ${TYPOGRAPHY.mono}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = PALETTE.inkPure;
        ctx.fillText(detStr, cx, cy);
      }
    }

    const drawArrow = (endPx, color, label, lineWidth = 3, labelPad = 18, perpShift = 0) => {
      const dx = endPx.x - origin.x;
      const dy = endPx.y - origin.y;
      const len = Math.hypot(dx, dy);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lineWidth;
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

      if (label && typeof ctx.fillText === 'function') {
        this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.sans);
        ctx.font = `600 ${this.fontSize}px ${this.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const ux = len > 1e-6 ? dx / len : 1;
        const uy = len > 1e-6 ? dy / len : -1;
        const ox = ux * labelPad - uy * perpShift;
        const oy = uy * labelPad + ux * perpShift;
        ctx.fillText(String(label).normalize('NFC'), endPx.x + ox, endPx.y + oy);
      }
    };

    // 3d. Monochrome eigenlines & eigenvector arrows (keeps accent budget <= 2!)
    if (this.showEigenlines || this.showEigenvectors) {
      const modes = this.getEigenmodes();
      if (modes && Array.isArray(modes.eigenvectors) && modes.eigenvectors.length > 0) {
        const reach = Math.hypot(xMax - xMin, yMax - yMin) * 1.5;
        for (let i = 0; i < modes.eigenvectors.length; i++) {
          const ev = modes.eigenvectors[i];
          if (this.showEigenlines) {
            const pNeg = this.c2p(-ev.x * reach, -ev.y * reach);
            const pPos = this.c2p(ev.x * reach, ev.y * reach);
            ctx.save();
            ctx.strokeStyle = this.eigenLineColor;
            ctx.lineWidth = 1.4;
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([7, 5]);
            ctx.beginPath();
            ctx.moveTo(pNeg.x, pNeg.y);
            ctx.lineTo(pPos.x, pPos.y);
            ctx.stroke();
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
            ctx.restore();
          }
          if (this.showEigenvectors) {
            const tv = this.transformMathPoint(ev.x, ev.y);
            const evPx = this.c2p(tv.x, tv.y);
            const pVal = Number.isFinite(this.progress) ? this.progress : 1;
            const showLamLabel = this.showBasisLabels && pVal >= 0.35;
            const lamAlpha = showLamLabel ? clamp((pVal - 0.35) / 0.3, 0, 1) : 0;
            drawArrow(evPx, this.eigenColor, null, 2.4, 34, i === 0 ? 16 : -16);
            if (showLamLabel && lamAlpha > 0.001 && typeof ctx.fillText === 'function') {
              const lamStr = `λ${i + 1}=${Number(ev.lambda.toFixed(2))}`.normalize('NFC');
              const dx = evPx.x - origin.x;
              const dy = evPx.y - origin.y;
              const len = Math.hypot(dx, dy);
              const ux = len > 1e-6 ? dx / len : 1;
              const uy = len > 1e-6 ? dy / len : -1;
              const perpShift = i === 0 ? 16 : -16;
              const ox = ux * 34 - uy * perpShift;
              const oy = uy * 34 + ux * perpShift;
              ctx.save();
              ctx.globalAlpha = baseAlpha * lamAlpha;
              this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.sans);
              ctx.font = `600 ${this.fontSize}px ${this.fontFamily}`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = this.eigenColor;
              ctx.fillText(lamStr, evPx.x + ox, evPx.y + oy);
              ctx.restore();
            }
          }
        }
      }
    }

    // 4. Basis vectors i-hat and j-hat
    if (this.showBasisVectors) {
      const iMath = this.transformMathPoint(1, 0);
      const jMath = this.transformMathPoint(0, 1);
      const iPx = this.c2p(iMath.x, iMath.y);
      const jPx = this.c2p(jMath.x, jMath.y);

      drawArrow(iPx, this.basisIColor, this.showBasisLabels ? 'î' : null, 3);
      drawArrow(jPx, this.basisJColor, this.showBasisLabels ? 'ĵ' : null, 3);
    }

    // 5. Custom deformed vectors
    if (Array.isArray(this.vectors) && this.vectors.length > 0) {
      for (const v of this.vectors) {
        const tv = this.transformMathPoint(v.x, v.y);
        const vPx = this.c2p(tv.x, tv.y);
        drawArrow(vPx, v.color ?? PALETTE.ink, v.label, 2.5);
      }
    }

    ctx.restore();
  }
}

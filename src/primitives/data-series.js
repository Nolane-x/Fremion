/**
 * Financial & Economic DataSeries Primitive (Wave 3 Thin Composition)
 * Composes Wave 1 Axes, Table, MathExpr, and VectorPath for:
 * - Monochrome & surgical-accent Candlestick & OHLC charts
 * - Yield curves (normal vs. inverted + comparison morph)
 * - Supply / Demand equilibrium shifts with analytical intersection & drop-lines
 * - Compounding growth curves vs. linear baseline divergence
 *
 * Strictly integer-frame deterministic, browser-safe, NFC-normalized, Obsidian Editorial palette.
 */

import { Node, normalizeClipRect } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { Axes } from './axes.js';
import { Table } from './table.js';
import { MathExpr } from './math-expr.js';
import { VectorPath } from './vector-path.js';
import { normalizeNfc, resolveFontFamily } from './text-node.js';

export const DATA_SERIES_MODES = Object.freeze([
  'candlestick',
  'ohlc',
  'yield-curve',
  'supply-demand',
  'compounding',
]);

const VALID_TABLE_POSITIONS = new Set(['right', 'bottom']);
const VALID_FORMULA_POSITIONS = new Set(['top', 'top-left', 'top-right', 'bottom']);
const EPS = 1e-9;

function normZero(v) {
  return v === 0 ? 0 : v;
}

function toFiniteNumber(val, name) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
    throw new RangeError(`${name} must be a finite number, got ${String(val)}`);
  }
  const num = Number(val);
  if (!Number.isFinite(num)) {
    throw new RangeError(`${name} must be a finite number, got ${String(val)}`);
  }
  return num;
}

function lineSeg(a, b) {
  return [
    { x: a.x, y: a.y },
    { x: lerp(a.x, b.x, 1 / 3), y: lerp(a.y, b.y, 1 / 3) },
    { x: lerp(a.x, b.x, 2 / 3), y: lerp(a.y, b.y, 2 / 3) },
    { x: b.x, y: b.y },
  ];
}

function catmullRomSegments(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return [];
  const segs = [];
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const pPrev = i > 0 ? pts[i - 1] : pts[0];
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const pNext = i + 2 < n ? pts[i + 2] : pts[n - 1];
    const c1 = {
      x: p0.x + (p1.x - pPrev.x) / 6,
      y: p0.y + (p1.y - pPrev.y) / 6,
    };
    const c2 = {
      x: p1.x - (pNext.x - p0.x) / 6,
      y: p1.y - (pNext.y - p0.y) / 6,
    };
    segs.push([
      { x: p0.x, y: p0.y },
      c1,
      c2,
      { x: p1.x, y: p1.y },
    ]);
  }
  return segs;
}

/**
 * Validate and summarize an array of OHLC / candlestick records.
 */
export function computeOhlcStats(candles) {
  if (!Array.isArray(candles)) {
    throw new TypeError(`computeOhlcStats expects an array of candles, got ${typeof candles}`);
  }
  if (candles.length === 0) {
    return {
      count: 0,
      minLow: null,
      maxHigh: null,
      startOpen: null,
      endClose: null,
      totalReturnPct: 0,
    };
  }

  let minLow = Infinity;
  let maxHigh = -Infinity;
  let startOpen = 0;
  let endClose = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      throw new TypeError(`Candle at index ${i} must be an object`);
    }
    const open = toFiniteNumber(c.open, `candles[${i}].open`);
    const high = toFiniteNumber(c.high, `candles[${i}].high`);
    const low = toFiniteNumber(c.low, `candles[${i}].low`);
    const close = toFiniteNumber(c.close, `candles[${i}].close`);

    if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) {
      throw new RangeError(
        `Invalid OHLC invariant at candles[${i}]: open=${open}, high=${high}, low=${low}, close=${close}`
      );
    }

    if (low < minLow) minLow = low;
    if (high > maxHigh) maxHigh = high;
    if (i === 0) startOpen = open;
    if (i === candles.length - 1) endClose = close;
  }

  const totalReturnPct = startOpen !== 0 ? ((endClose - startOpen) / startOpen) * 100 : 0;
  return {
    count: candles.length,
    minLow,
    maxHigh,
    startOpen,
    endClose,
    totalReturnPct,
  };
}

function parseLinearSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const rawA = spec.a !== undefined ? spec.a : spec.intercept;
  const rawB = spec.b !== undefined ? spec.b : spec.slope;
  if (rawA === undefined || rawB === undefined) return null;
  const a = toFiniteNumber(rawA, 'linearSpec.a');
  const b = toFiniteNumber(rawB, 'linearSpec.b');
  return { a, b };
}

function parsePointArraySpec(arr, name = 'points') {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (Array.isArray(item)) {
      if (item.length < 2) {
        throw new TypeError(`${name}[${i}] point array must have [q, p]`);
      }
      out.push({
        q: toFiniteNumber(item[0], `${name}[${i}][0]`),
        p: toFiniteNumber(item[1], `${name}[${i}][1]`),
      });
    } else if (item && typeof item === 'object') {
      const qRaw = item.q !== undefined ? item.q : item.x;
      const pRaw = item.p !== undefined ? item.p : item.y;
      out.push({
        q: toFiniteNumber(qRaw, `${name}[${i}].q`),
        p: toFiniteNumber(pRaw, `${name}[${i}].p`),
      });
    } else {
      throw new TypeError(`${name}[${i}] must be a { q, p } / { x, y } object or [q, p] tuple`);
    }
  }
  return out;
}

function validateSupplyDemandSpec(spec, name) {
  if (spec == null) {
    throw new TypeError(`${name} curve specification is required`);
  }
  if (typeof spec === 'function') return { kind: 'fn', fn: spec };
  if (Array.isArray(spec)) {
    return { kind: 'points', points: parsePointArraySpec(spec, name) };
  }
  if (typeof spec === 'object') {
    const lin = parseLinearSpec(spec);
    if (!lin) {
      throw new TypeError(`${name} linear object must define { a, b } or { intercept, slope }`);
    }
    return { kind: 'linear', ...lin };
  }
  throw new TypeError(`${name} must be a linear object { a, b }, point array, or function`);
}

function evalSupplyDemandSpec(parsed, q) {
  if (parsed.kind === 'linear') {
    return parsed.a + parsed.b * q;
  }
  if (parsed.kind === 'fn') {
    return parsed.fn(q);
  }
  const pts = parsed.points;
  if (pts.length === 0) return NaN;
  if (pts.length === 1) return pts[0].p;
  if (q <= pts[0].q) {
    const dq = pts[1].q - pts[0].q;
    if (Math.abs(dq) <= EPS) return pts[0].p;
    return pts[0].p + ((pts[1].p - pts[0].p) / dq) * (q - pts[0].q);
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if ((q >= a.q && q <= b.q) || (q <= a.q && q >= b.q)) {
      const dq = b.q - a.q;
      if (Math.abs(dq) <= EPS) return a.p;
      return lerp(a.p, b.p, (q - a.q) / dq);
    }
  }
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  const dq = last.q - prev.q;
  if (Math.abs(dq) <= EPS) return last.p;
  return prev.p + ((last.p - prev.p) / dq) * (q - prev.q);
}

function interpolateParsedSpec(specA, specB, u) {
  if (!specB || u <= 0) return specA;
  if (u >= 1) return specB;
  if (specA.kind === 'linear' && specB.kind === 'linear') {
    return {
      kind: 'linear',
      a: lerp(specA.a, specB.a, u),
      b: lerp(specA.b, specB.b, u),
    };
  }
  if (specA.kind === 'points' && specB.kind === 'points' && specA.points.length === specB.points.length) {
    return {
      kind: 'points',
      points: specA.points.map((ptA, idx) => ({
        q: lerp(ptA.q, specB.points[idx].q, u),
        p: lerp(ptA.p, specB.points[idx].p, u),
      })),
    };
  }
  return {
    kind: 'fn',
    fn: (q) => lerp(evalSupplyDemandSpec(specA, q), evalSupplyDemandSpec(specB, q), u),
  };
}

function specToSegments(parsed, qRange, samples = 160) {
  if (parsed.kind === 'points') {
    const pts = parsed.points;
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      segs.push([pts[i], pts[i + 1]]);
    }
    return segs;
  }
  const [qMin, qMax] = qRange;
  if (parsed.kind === 'linear') {
    return [[
      { q: qMin, p: parsed.a + parsed.b * qMin },
      { q: qMax, p: parsed.a + parsed.b * qMax },
    ]];
  }
  const segs = [];
  const n = Math.max(8, samples);
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const q = qMin + (i / n) * (qMax - qMin);
    const p = parsed.fn(q);
    if (Number.isFinite(p)) {
      const curr = { q, p };
      if (prev) segs.push([prev, curr]);
      prev = curr;
    } else {
      prev = null;
    }
  }
  return segs;
}

function intersectSegments(a0, a1, b0, b1) {
  const dxA = a1.q - a0.q;
  const dyA = a1.p - a0.p;
  const dxB = b1.q - b0.q;
  const dyB = b1.p - b0.p;
  const denom = dxA * dyB - dyA * dxB;
  if (Math.abs(denom) <= EPS) return null;

  const dq = b0.q - a0.q;
  const dp = b0.p - a0.p;
  const t = (dq * dyB - dp * dxB) / denom;
  const u = (dq * dyA - dp * dxA) / denom;
  if (t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS) {
    const tc = clamp(t, 0, 1);
    return {
      q: normZero(a0.q + tc * dxA),
      p: normZero(a0.p + tc * dyA),
    };
  }
  return null;
}

/**
 * Solve equilibrium intersection { q, p } between supply and demand curves.
 * Supports linear `{ a, b }`, `{ intercept, slope }`, point arrays, or functions.
 */
export function solveSupplyDemandEquilibrium(supply, demand, opts = {}) {
  const parsedS = validateSupplyDemandSpec(supply, 'supply');
  const parsedD = validateSupplyDemandSpec(demand, 'demand');

  if (parsedS.kind === 'linear' && parsedD.kind === 'linear') {
    const denom = parsedS.b - parsedD.b;
    if (Math.abs(denom) <= EPS) return null;
    const q = (parsedD.a - parsedS.a) / denom;
    const p = parsedS.a + parsedS.b * q;
    return { q: normZero(q), p: normZero(p) };
  }

  let qMin = opts.xRange ? opts.xRange[0] : Infinity;
  let qMax = opts.xRange ? opts.xRange[1] : -Infinity;
  const collectQ = (pts) => {
    for (const pt of pts) {
      if (pt.q < qMin) qMin = pt.q;
      if (pt.q > qMax) qMax = pt.q;
    }
  };
  if (!opts.xRange) {
    if (parsedS.kind === 'points') collectQ(parsedS.points);
    if (parsedD.kind === 'points') collectQ(parsedD.points);
    if (!Number.isFinite(qMin) || !Number.isFinite(qMax) || qMax <= qMin) {
      qMin = 0;
      qMax = 100;
    }
  }

  const segsS = specToSegments(parsedS, [qMin, qMax], opts.samples ?? 160);
  const segsD = specToSegments(parsedD, [qMin, qMax], opts.samples ?? 160);
  if (segsS.length === 0 || segsD.length === 0) return null;

  for (const [sa0, sa1] of segsS) {
    for (const [sb0, sb1] of segsD) {
      const hit = intersectSegments(sa0, sa1, sb0, sb1);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Evaluate discrete or continuous compounding growth:
 * A(t) = P * exp(r*t) when compoundingsPerPeriod === Infinity,
 * else P * (1 + r/n)^(n*t).
 */
export function evaluateCompounding(principal, rate, t, compoundingsPerPeriod = Infinity) {
  const p = toFiniteNumber(principal, 'principal');
  if (p < 0) {
    throw new RangeError(`principal must be >= 0, got ${p}`);
  }
  const r = toFiniteNumber(rate, 'rate');
  const time = toFiniteNumber(t, 't');

  if (compoundingsPerPeriod === Infinity) {
    return p * Math.exp(r * time);
  }
  const n = toFiniteNumber(compoundingsPerPeriod, 'compoundingsPerPeriod');
  if (n <= 0) {
    throw new RangeError(`compoundingsPerPeriod must be > 0 or Infinity, got ${n}`);
  }
  if (1 + r / n <= 0) {
    throw new RangeError(`1 + rate / compoundingsPerPeriod must be > 0, got ${1 + r / n}`);
  }
  return p * Math.pow(1 + r / n, n * time);
}

function normalizeYieldPoints(arr, name) {
  if (!Array.isArray(arr)) {
    throw new TypeError(`${name} must be an array of yield points`);
  }
  const out = arr.map((item, i) => {
    if (Array.isArray(item)) {
      if (item.length < 2) {
        throw new TypeError(`${name}[${i}] tuple must have [maturity, yield]`);
      }
      return {
        x: toFiniteNumber(item[0], `${name}[${i}][0]`),
        y: toFiniteNumber(item[1], `${name}[${i}][1]`),
        label: undefined,
      };
    }
    if (item && typeof item === 'object') {
      const xRaw = item.x !== undefined ? item.x : item.maturity;
      const yRaw = item.y !== undefined ? item.y : item.yield;
      return {
        x: toFiniteNumber(xRaw, `${name}[${i}].x`),
        y: toFiniteNumber(yRaw, `${name}[${i}].y`),
        label: item.label != null ? normalizeNfc(item.label) : undefined,
      };
    }
    throw new TypeError(`${name}[${i}] must be a { x, y } / { maturity, yield } object or tuple`);
  });
  out.sort((a, b) => a.x - b.x);
  return out;
}

function samplePiecewiseY(pts, x) {
  if (!pts || pts.length === 0) return 0;
  if (pts.length === 1 || x <= pts[0].x) return pts[0].y;
  for (let i = 0; i < pts.length - 1; i++) {
    if (x <= pts[i + 1].x) {
      const dx = pts[i + 1].x - pts[i].x;
      if (Math.abs(dx) <= EPS) return pts[i + 1].y;
      return lerp(pts[i].y, pts[i + 1].y, (x - pts[i].x) / dx);
    }
  }
  return pts[pts.length - 1].y;
}

function padRange(minVal, maxVal, isLog = false, fallback = [0, 100]) {
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return isLog ? [Math.max(1e-3, fallback[0] || 1), Math.max(10, fallback[1])] : [...fallback];
  }
  if (isLog) {
    const safeMin = Math.max(minVal, 1e-6);
    const safeMax = Math.max(maxVal, safeMin * 1.25);
    return [safeMin * 0.9, safeMax * 1.1];
  }
  const span = maxVal - minVal;
  if (span <= 1e-9) {
    const pad = Math.max(1, Math.abs(minVal) * 0.1);
    return [minVal - pad, maxVal + pad];
  }
  const pad = span * 0.1;
  return [minVal - pad, maxVal + pad];
}

export class DataSeries extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'data_series', ...opts });

    const mode = opts.mode ?? 'candlestick';
    if (!DATA_SERIES_MODES.includes(mode)) {
      throw new RangeError(`Unknown DataSeries mode: '${String(mode)}'`);
    }
    this.mode = mode;

    // Color ramp & surgical accents (Obsidian Editorial)
    this.bullColor = opts.bullColor ?? PALETTE.inkPure;
    this.bearColor = opts.bearColor ?? PALETTE.accentCoral;
    this.wickColor = opts.wickColor ?? PALETTE.inkMuted;
    this.curveColor = opts.curveColor ?? PALETTE.inkPure;
    this.secondaryColor = opts.secondaryColor ?? PALETTE.accentAmber;
    this.negativeColor = opts.negativeColor ?? PALETTE.accentCoral;
    this.accentColor = opts.accentColor ?? PALETTE.accentAmber;

    // Animatable state properties (captured by Node.captureInitialState)
    const sw = Number(opts.strokeWidth ?? 2.5);
    if (!Number.isFinite(sw) || sw <= 0) {
      throw new RangeError(`DataSeries strokeWidth must be > 0, got ${opts.strokeWidth}`);
    }
    this.strokeWidth = sw;
    this.drawProgress = clamp(Number(opts.drawProgress ?? 1), 0, 1);
    this.shiftProgress = clamp(Number(opts.shiftProgress ?? 0), 0, 1);
    this.highlightIndex = opts.highlightIndex ?? -1;

    const xScale = opts.xScale ?? 'linear';
    const yScale = opts.yScale ?? 'linear';
    const width = opts.width ?? 960;
    const height = opts.height ?? 520;
    const xLabel = opts.xLabel != null ? normalizeNfc(opts.xLabel) : '';
    const yLabel = opts.yLabel != null ? normalizeNfc(opts.yLabel) : '';

    // Validate & normalize mode payload, deriving default ranges when omitted
    const { normalizedData, autoXRange, autoYRange } = this._prepareModePayload(opts, xScale, yScale);
    this.data = normalizedData;

    const xRange = opts.xRange ? [...opts.xRange] : autoXRange;
    const yRange = opts.yRange ? [...opts.yRange] : autoYRange;

    // 1. Composed Axes child
    this.axes = new Axes({
      width,
      height,
      xRange,
      yRange,
      xScale,
      yScale,
      xLabel,
      yLabel,
      showGrid: opts.showGrid ?? true,
      tickFormatter: opts.tickFormatter ?? null,
      clipPlots: opts.clipPlots ?? true,
      fontFamily: opts.fontFamily ? resolveFontFamily(opts.fontFamily) : undefined,
      labelFontFamily: opts.labelFontFamily ? resolveFontFamily(opts.labelFontFamily) : undefined,
      fontSize: opts.fontSize,
      axisColor: opts.axisColor,
      gridColor: opts.gridColor,
    });
    this.add(this.axes);

    // 2. Optional Table child
    this.table = null;
    this._tablePosition = 'right';
    this._tableGap = 40;
    if (opts.table != null) {
      if (typeof opts.table !== 'object' || Array.isArray(opts.table)) {
        throw new TypeError('DataSeries opts.table must be an options object');
      }
      const tablePos = opts.table.position ?? 'right';
      if (!VALID_TABLE_POSITIONS.has(tablePos)) {
        throw new RangeError(`DataSeries table.position must be 'right' or 'bottom', got '${tablePos}'`);
      }
      const tableGap = Number(opts.table.gap ?? 40);
      if (!Number.isFinite(tableGap) || tableGap < 0) {
        throw new RangeError(`DataSeries table.gap must be >= 0, got ${opts.table.gap}`);
      }
      this._tablePosition = tablePos;
      this._tableGap = tableGap;
      const { position: _tp, gap: _tg, ...tableOpts } = opts.table;
      this.table = new Table(tableOpts);
      this.add(this.table);
    }

    // 3. Optional MathExpr formula child
    this.formula = null;
    this._formulaPosition = 'top';
    this._formulaGap = 20;
    this._formulaInsideAxes = false;
    this._formulaExplicitX = undefined;
    this._formulaExplicitY = undefined;
    this._lastFormulaDims = null;

    if (opts.formula != null) {
      if (typeof opts.formula !== 'object' || Array.isArray(opts.formula)) {
        throw new TypeError('DataSeries opts.formula must be an options object');
      }
      const formulaPos = opts.formula.position ?? 'top';
      if (!VALID_FORMULA_POSITIONS.has(formulaPos)) {
        throw new RangeError(
          `DataSeries formula.position must be 'top', 'top-left', 'top-right', or 'bottom', got '${formulaPos}'`
        );
      }
      const insideAxes = Boolean(opts.formula.insideAxes ?? false);
      const rawGap = Number(opts.formula.gap ?? 20);
      if (!Number.isFinite(rawGap) || rawGap < 0) {
        throw new RangeError(`DataSeries formula.gap must be >= 0, got ${opts.formula.gap}`);
      }
      this._formulaPosition = formulaPos;
      this._formulaInsideAxes = insideAxes;
      this._formulaGap = insideAxes ? rawGap : Math.max(16, rawGap);
      this._formulaExplicitX = opts.formula.x;
      this._formulaExplicitY = opts.formula.y;

      const {
        position: _fp,
        gap: _fg,
        insideAxes: _fi,
        ...formulaOpts
      } = opts.formula;
      this.formula = new MathExpr({
        fontSize: 30,
        color: PALETTE.inkPure,
        ...formulaOpts,
        meta: {
          ...(opts.formula.meta || {}),
          ...(insideAxes ? { allowOverlap: true } : {}),
        },
      });
      this.add(this.formula);
    }

    this._layoutChildren();
  }

  _prepareModePayload(opts, xScale, yScale) {
    const mode = this.mode;

    if (mode === 'candlestick' || mode === 'ohlc') {
      const raw = opts.data ?? [];
      if (!Array.isArray(raw)) {
        throw new TypeError(`DataSeries mode '${mode}' requires an array of candles`);
      }
      const stats = computeOhlcStats(raw);
      const candles = raw.map((c) => ({
        ...c,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        x: c.x != null ? toFiniteNumber(c.x, 'candle.x') : undefined,
        label: c.label != null ? normalizeNfc(c.label) : undefined,
        highlight: Boolean(c.highlight),
      }));

      let autoXRange;
      if (candles.length > 0 && candles.every((c) => c.x !== undefined)) {
        let minX = Infinity;
        let maxX = -Infinity;
        for (const c of candles) {
          if (c.x < minX) minX = c.x;
          if (c.x > maxX) maxX = c.x;
        }
        autoXRange = padRange(minX, maxX, xScale === 'log', [1, candles.length + 1]);
      } else {
        autoXRange = xScale === 'log' ? [1, Math.max(2, candles.length + 1)] : [0, Math.max(1, candles.length)];
      }

      const autoYRange = stats.count === 0
        ? (yScale === 'log' ? [1, 100] : [0, 100])
        : padRange(stats.minLow, stats.maxHigh, yScale === 'log', [0, 100]);

      return { normalizedData: candles, autoXRange, autoYRange };
    }

    if (mode === 'yield-curve') {
      const raw = opts.data ?? { points: [] };
      if (raw == null || typeof raw !== 'object') {
        throw new TypeError("DataSeries mode 'yield-curve' requires { points, comparePoints? }");
      }
      const rawPoints = Array.isArray(raw) ? raw : (raw.points ?? []);
      const points = normalizeYieldPoints(rawPoints, 'data.points');
      const comparePoints = raw.comparePoints != null
        ? normalizeYieldPoints(raw.comparePoints, 'data.comparePoints')
        : null;

      const allPts = comparePoints ? [...points, ...comparePoints] : points;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const pt of allPts) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }

      const autoXRange = allPts.length === 0
        ? (xScale === 'log' ? [0.25, 30] : [0, 30])
        : (xScale === 'log' ? [Math.max(1e-3, minX), Math.max(minX * 1.2, maxX)] : [minX, maxX > minX ? maxX : minX + 1]);
      const autoYRange = allPts.length === 0
        ? (yScale === 'log' ? [0.5, 6] : [0, 6])
        : padRange(minY, maxY, yScale === 'log', [0, 6]);

      return {
        normalizedData: { points, comparePoints },
        autoXRange,
        autoYRange,
      };
    }

    if (mode === 'supply-demand') {
      const raw = opts.data;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new TypeError("DataSeries mode 'supply-demand' requires an object { supply, demand, ... }");
      }
      const supply = validateSupplyDemandSpec(raw.supply, 'data.supply');
      const demand = validateSupplyDemandSpec(raw.demand, 'data.demand');
      const shiftedSupply = raw.shiftedSupply != null
        ? validateSupplyDemandSpec(raw.shiftedSupply, 'data.shiftedSupply')
        : null;
      const shiftedDemand = raw.shiftedDemand != null
        ? validateSupplyDemandSpec(raw.shiftedDemand, 'data.shiftedDemand')
        : null;

      let qMin = Infinity;
      let qMax = -Infinity;
      for (const s of [supply, demand, shiftedSupply, shiftedDemand]) {
        if (s && s.kind === 'points') {
          for (const pt of s.points) {
            if (pt.q < qMin) qMin = pt.q;
            if (pt.q > qMax) qMax = pt.q;
          }
        }
      }
      if (!Number.isFinite(qMin) || !Number.isFinite(qMax) || qMax <= qMin) {
        qMin = xScale === 'log' ? 1 : 0;
        qMax = 100;
      }
      const autoXRange = opts.xRange ? [...opts.xRange] : [qMin, qMax];

      let minP = Infinity;
      let maxP = -Infinity;
      const [rx0, rx1] = autoXRange;
      for (const spec of [supply, demand, shiftedSupply, shiftedDemand]) {
        if (!spec) continue;
        for (let i = 0; i <= 24; i++) {
          const q = rx0 + (i / 24) * (rx1 - rx0);
          const p = evalSupplyDemandSpec(spec, q);
          if (Number.isFinite(p)) {
            if (p < minP) minP = p;
            if (p > maxP) maxP = p;
          }
        }
      }
      const eq0 = solveSupplyDemandEquilibrium(raw.supply, raw.demand, { xRange: autoXRange });
      if (eq0 && Number.isFinite(eq0.p)) {
        minP = Math.min(minP, eq0.p);
        maxP = Math.max(maxP, eq0.p);
      }
      const autoYRange = padRange(minP, maxP, yScale === 'log', [0, 100]);

      return {
        normalizedData: {
          supplyRaw: raw.supply,
          demandRaw: raw.demand,
          shiftedSupplyRaw: raw.shiftedSupply ?? null,
          shiftedDemandRaw: raw.shiftedDemand ?? null,
          supply,
          demand,
          shiftedSupply,
          shiftedDemand,
          supplyLabel: normalizeNfc(raw.supplyLabel ?? 'S'),
          demandLabel: normalizeNfc(raw.demandLabel ?? 'D'),
          shiftedSupplyLabel: normalizeNfc(raw.shiftedSupplyLabel ?? "S'"),
          shiftedDemandLabel: normalizeNfc(raw.shiftedDemandLabel ?? "D'"),
          showEquilibrium: raw.showEquilibrium !== false,
          showSurplus: Boolean(raw.showSurplus ?? false),
        },
        autoXRange,
        autoYRange,
      };
    }

    // mode === 'compounding'
    const raw = opts.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError("DataSeries mode 'compounding' requires an object { principal, rate, years, ... }");
    }
    const principal = toFiniteNumber(raw.principal ?? 1000, 'data.principal');
    if (principal < 0) {
      throw new RangeError(`data.principal must be >= 0, got ${principal}`);
    }
    const rate = toFiniteNumber(raw.rate ?? 0.08, 'data.rate');
    const years = toFiniteNumber(raw.years ?? 20, 'data.years');
    if (years <= 0) {
      throw new RangeError(`data.years must be > 0, got ${years}`);
    }
    const compoundingsPerPeriod = raw.compoundingsPerPeriod ?? Infinity;
    const compareRate = raw.compareRate != null ? toFiniteNumber(raw.compareRate, 'data.compareRate') : null;
    const showLinearBaseline = raw.showLinearBaseline !== false;

    // Eager validation via evaluateCompounding (throws RangeError if compoundingsPerPeriod <= 0 etc.)
    const endVal = evaluateCompounding(principal, rate, years, compoundingsPerPeriod);
    const compareEnd = compareRate != null ? evaluateCompounding(principal, compareRate, years, compoundingsPerPeriod) : endVal;
    const linearEnd = principal * (1 + rate * years);

    const autoXRange = xScale === 'log' ? [1, Math.max(2, years)] : [0, years];
    const minVal = Math.min(principal, endVal, compareEnd, showLinearBaseline ? linearEnd : principal);
    const maxVal = Math.max(principal, endVal, compareEnd, showLinearBaseline ? linearEnd : principal);
    const autoYRange = yScale === 'log'
      ? [Math.max(1e-6, minVal * 0.9), Math.max(minVal * 1.2, maxVal * 1.1)]
      : [Math.min(0, minVal * 0.9), Math.max(1, maxVal * 1.1)];

    return {
      normalizedData: {
        principal,
        rate,
        years,
        compoundingsPerPeriod,
        compareRate,
        showLinearBaseline,
      },
      autoXRange,
      autoYRange,
    };
  }

  _layoutChildren() {
    const axLb = this.axes.getLocalBounds();

    if (this.table && this._tablePosition === 'right') {
      const tb = this.table.getLocalBounds();
      this.axes.x = normZero(-(tb.width + this._tableGap) * 0.5);
      this.axes.y = 0;
    } else {
      this.axes.x = 0;
      this.axes.y = 0;
    }

    const axesLeft = this.axes.x + axLb.x;
    const axesRight = axesLeft + axLb.width;
    const axesTop = this.axes.y + axLb.y;
    const axesBottom = axesTop + axLb.height;

    if (this.table) {
      const tb = this.table.getLocalBounds();
      if (this._tablePosition === 'right') {
        this.table.x = normZero(axesRight + this._tableGap + tb.width * 0.5);
        this.table.y = normZero(this.axes.y);
      } else {
        this.table.x = normZero(this.axes.x);
        this.table.y = normZero(axesBottom + this._tableGap + tb.height * 0.5);
      }
    }

    if (this.formula) {
      const fb = this.formula.getLocalBounds();
      if (this._formulaInsideAxes) {
        if (this._formulaExplicitX !== undefined || this._formulaExplicitY !== undefined) {
          this.formula.x = normZero(this.axes.x + (this._formulaExplicitX ?? 0));
          this.formula.y = normZero(this.axes.y + (this._formulaExplicitY ?? 0));
        } else if (this._formulaPosition === 'top-left') {
          this.formula.x = normZero(axesLeft + 24 + fb.width * 0.5);
          this.formula.y = normZero(axesTop + 20 + fb.height * 0.5);
        } else if (this._formulaPosition === 'top-right') {
          this.formula.x = normZero(axesRight - 24 - fb.width * 0.5);
          this.formula.y = normZero(axesTop + 20 + fb.height * 0.5);
        } else if (this._formulaPosition === 'bottom') {
          this.formula.x = normZero(this.axes.x);
          this.formula.y = normZero(axesBottom - 20 - fb.height * 0.5);
        } else {
          this.formula.x = normZero(this.axes.x);
          this.formula.y = normZero(axesTop + 20 + fb.height * 0.5);
        }
      } else {
        if (this._formulaPosition === 'top') {
          this.formula.x = normZero(this.axes.x);
          this.formula.y = normZero(axesTop - this._formulaGap - fb.height * 0.5);
        } else if (this._formulaPosition === 'top-left') {
          this.formula.x = normZero(axesLeft + fb.width * 0.5);
          this.formula.y = normZero(axesTop - this._formulaGap - fb.height * 0.5);
        } else if (this._formulaPosition === 'top-right') {
          this.formula.x = normZero(axesRight - fb.width * 0.5);
          this.formula.y = normZero(axesTop - this._formulaGap - fb.height * 0.5);
        } else {
          // 'bottom' position: stack below table when table is also at 'bottom' (M1 Verification Caveat)
          if (this.table && this._tablePosition === 'bottom') {
            const tb = this.table.getLocalBounds();
            const tableBottom = this.table.y + tb.y + tb.height;
            this.formula.x = normZero(this.axes.x);
            this.formula.y = normZero(tableBottom + this._formulaGap + fb.height * 0.5);
          } else {
            this.formula.x = normZero(this.axes.x);
            this.formula.y = normZero(axesBottom + this._formulaGap + fb.height * 0.5);
            if (this.table && this._tablePosition === 'right') {
              const tb = this.table.getLocalBounds();
              const tableLeft = this.table.x + tb.x;
              const tableTop = this.table.y + tb.y;
              const tableBottom = tableTop + tb.height;
              const fLeft = this.formula.x + fb.x;
              const fRight = fLeft + fb.width;
              const fTop = this.formula.y + fb.y;
              const fBottom = fTop + fb.height;
              if (fRight > tableLeft && fTop < tableBottom && fBottom > tableTop) {
                this.formula.y = normZero(tableBottom + this._formulaGap + fb.height * 0.5);
              }
            }
          }
        }
      }
      this._lastFormulaDims = { w: fb.width, h: fb.height };
    }
  }

  _syncFormulaLayoutIfResized() {
    if (!this.formula) return;
    const fb = this.formula.getLocalBounds();
    if (
      !this._lastFormulaDims
      || Math.abs(fb.width - this._lastFormulaDims.w) > 0.5
      || Math.abs(fb.height - this._lastFormulaDims.h) > 0.5
    ) {
      this._layoutChildren();
    }
  }

  c2p(x, y) {
    const p = this.axes.c2p(x, y);
    return {
      x: normZero(this.axes.x + p.x),
      y: normZero(this.axes.y + p.y),
    };
  }

  p2c(px, py) {
    return this.axes.p2c(px - this.axes.x, py - this.axes.y);
  }

  getEquilibrium(shiftProgress = this.shiftProgress) {
    if (this.mode !== 'supply-demand') return null;
    const u = clamp(Number(shiftProgress ?? 0), 0, 1);
    const curS = interpolateParsedSpec(this.data.supply, this.data.shiftedSupply, u);
    const curD = interpolateParsedSpec(this.data.demand, this.data.shiftedDemand, u);
    const sInput = curS.kind === 'linear' ? { a: curS.a, b: curS.b } : (curS.kind === 'points' ? curS.points : curS.fn);
    const dInput = curD.kind === 'linear' ? { a: curD.a, b: curD.b } : (curD.kind === 'points' ? curD.points : curD.fn);
    const eq = solveSupplyDemandEquilibrium(sInput, dInput, { xRange: this.axes.xRange });
    if (!eq) return null;
    const pxpy = this.c2p(eq.q, eq.p);
    return {
      q: eq.q,
      p: eq.p,
      px: pxpy.x,
      py: pxpy.y,
    };
  }

  getCandleBounds(index) {
    if (this.mode !== 'candlestick' && this.mode !== 'ohlc') return null;
    if (!Number.isInteger(index) || index < 0 || index >= this.data.length) return null;

    const candle = this.data[index];
    const n = this.data.length;
    const wSlot = this.axes.width / Math.max(n, 1);
    const wBody = clamp(0.56 * wSlot, 4, 28);

    const cx = candle.x != null
      ? this.c2p(candle.x, candle.close).x
      : this.axes.x - this.axes.width * 0.5 + (index + 0.5) * wSlot;

    const openY = this.c2p(0, candle.open).y;
    const closeY = this.c2p(0, candle.close).y;
    const highY = this.c2p(0, candle.high).y;
    const lowY = this.c2p(0, candle.low).y;
    const top = Math.min(highY, lowY);
    const bottom = Math.max(highY, lowY);

    return {
      x: normZero(cx - wBody * 0.5),
      y: normZero(top),
      width: normZero(wBody),
      height: normZero(bottom - top),
      openY: normZero(openY),
      closeY: normZero(closeY),
      highY: normZero(highY),
      lowY: normZero(lowY),
      bullish: candle.close >= candle.open,
    };
  }

  getLocalBounds() {
    this._syncFormulaLayoutIfResized();
    const parts = [this.axes];
    if (this.table) parts.push(this.table);
    if (this.formula) parts.push(this.formula);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const child of parts) {
      if (!child || typeof child.getLocalBounds !== 'function') continue;
      const b = child.getLocalBounds();
      if (!b || (b.width <= 0 && b.height <= 0)) continue;
      const x0 = child.x + b.x;
      const y0 = child.y + b.y;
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
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  attachSfxCues(timeline, opts = {}) {
    if (!timeline || typeof timeline.sfx !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError('DataSeries.attachSfxCues requires a valid Timeline instance');
    }
    const ease = opts.ease ?? 'power3.inOut';
    resolveEasing(ease); // Throws Error on unknown easing preset

    const at = Number.isFinite(Number(opts.at)) ? Number(opts.at) : (timeline.cursor ?? 0);
    const duration = Math.max(0.05, Number(opts.duration ?? 1.2));
    const volume = clamp(Number(opts.volume ?? opts.gain ?? 0.15), 0, 1);
    const sfxPitchStep = Number.isFinite(Number(opts.sfxPitchStep)) ? Number(opts.sfxPitchStep) : 0.03;
    const animate = opts.animate !== false;

    if (this.mode === 'candlestick' || this.mode === 'ohlc') {
      if (animate) {
        timeline.to(this, { drawProgress: 1 }, { at, duration, ease, from: opts.from });
      }
      const count = Math.min(this.data.length, opts.maxTicks ?? 24);
      for (let i = 0; i < count; i++) {
        const cueTime = at + (count > 1 ? (i / count) * duration : 0);
        timeline.sfx(
          {
            preset: 'tick',
            pitch: 1.0 + i * sfxPitchStep,
            volume: volume * 0.65,
            label: `${this.id}_tick_${i}`,
          },
          cueTime
        );
      }
      if (this.highlightIndex >= 0 && this.highlightIndex < this.data.length) {
        const hlTime = at + ((this.highlightIndex + 0.5) / Math.max(1, this.data.length)) * duration;
        timeline.sfx({ preset: 'chime', pitch: 1.0, volume, label: `${this.id}_highlight` }, hlTime);
      }
    } else if (this.mode === 'supply-demand') {
      const hasShift = Boolean(this.data.shiftedSupply || this.data.shiftedDemand);
      const shouldShift = opts.shift !== undefined ? Boolean(opts.shift) : hasShift;
      if (animate) {
        if (shouldShift) {
          timeline.to(this, { shiftProgress: 1 }, { at, duration, ease, from: opts.from });
        } else {
          timeline.to(this, { drawProgress: 1 }, { at, duration, ease, from: opts.from });
        }
      }
      timeline.sfx({ preset: 'whoosh', pitch: 1.0, volume: volume * 0.75, label: `${this.id}_shift` }, at);
      timeline.sfx({ preset: 'chime', pitch: 1.0, volume, label: `${this.id}_eq` }, at + duration * 0.85);
    } else {
      if (animate) {
        timeline.to(this, { drawProgress: 1 }, { at, duration, ease, from: opts.from });
      }
      timeline.sfx({ preset: 'whoosh', pitch: 1.0, volume: volume * 0.7, label: `${this.id}_sweep` }, at);
      timeline.sfx({ preset: 'chime', pitch: 1.0, volume, label: `${this.id}_milestone` }, at + duration * 0.9);
    }

    return timeline;
  }

  /**
   * Render child Axes behind the DataSeries geometry, then remaining children (Table, MathExpr) above.
   */
  render(ctx, t, stage) {
    if (!this.visible || this.opacity <= 0.001) return;
    const activeFilter = typeof stage?._activeNodeFilter === 'function' ? stage._activeNodeFilter : null;
    if (activeFilter && !activeFilter(this)) return;
    this._syncFormulaLayoutIfResized();

    ctx.save();
    ctx.globalAlpha *= clamp(this.opacity, 0, 1);

    ctx.translate(this.x, this.y);
    if (this.rotation !== 0) ctx.rotate(this.rotation);
    if (this.scaleX !== 1 || this.scaleY !== 1) ctx.scale(this.scaleX, this.scaleY);

    if (this.clipRect) {
      const cr = normalizeClipRect(this.clipRect);
      ctx.beginPath();
      ctx.rect(cr.x, cr.y, cr.width, cr.height);
      ctx.clip();
    }

    if (this.axes && this.axes.parent === this) {
      this.axes.render(ctx, t, stage);
    }

    ctx.save();
    if (this.blendMode && this.blendMode !== 'source-over') {
      ctx.globalCompositeOperation = this.blendMode;
    }
    if (this.glowColor && this.glowBlur > 0) {
      ctx.shadowColor = this.glowColor;
      ctx.shadowBlur = this.glowBlur;
    }
    this.draw(ctx, t, stage);
    ctx.restore();

    if (this.children.length > 0) {
      const others = this.children
        .filter((c) => c !== this.axes)
        .sort((a, b) => a.zIndex - b.zIndex);
      for (const child of others) {
        child.render(ctx, t, stage);
      }
    }

    ctx.restore();
  }

  draw(ctx) {
    const p = clamp(Number(this.drawProgress ?? 1), 0, 1);
    if (p <= 0) return;

    const plotLeft = this.axes.x - this.axes.width * 0.5;
    const plotTop = this.axes.y - this.axes.height * 0.5;

    ctx.save();
    if (this.axes.clipPlots && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(plotLeft, plotTop, this.axes.width, this.axes.height);
      ctx.clip();
    }

    if (this.mode === 'candlestick' || this.mode === 'ohlc') {
      this._drawCandles(ctx, p);
    } else if (this.mode === 'yield-curve') {
      this._drawYieldCurve(ctx, p);
    } else if (this.mode === 'supply-demand') {
      this._drawSupplyDemand(ctx, p);
    } else if (this.mode === 'compounding') {
      this._drawCompounding(ctx, p);
    }

    ctx.restore();
  }

  _drawCandles(ctx, drawP) {
    const n = this.data.length;
    if (n === 0) return;
    const hlIdx = Number.isInteger(this.highlightIndex) ? this.highlightIndex : -1;
    const baseAlpha = ctx.globalAlpha ?? 1;

    for (let i = 0; i < n; i++) {
      const reveal = clamp(drawP * n - i, 0, 1);
      if (reveal <= 0.001) continue;

      const candle = this.data[i];
      const b = this.getCandleBounds(i);
      const cx = b.x + b.width * 0.5;
      const wBody = b.width;
      const wTick = 0.5 * wBody;
      const isHighlighted = i === hlIdx || candle.highlight;

      const hY = lerp(b.openY, b.highY, reveal);
      const lY = lerp(b.openY, b.lowY, reveal);
      const cY = lerp(b.openY, b.closeY, reveal);

      ctx.save();
      ctx.globalAlpha = baseAlpha * reveal;

      if (this.mode === 'candlestick') {
        const wickCol = isHighlighted ? this.accentColor : this.wickColor;
        ctx.strokeStyle = wickCol;
        ctx.lineWidth = Math.max(1, this.strokeWidth * 0.65);
        ctx.beginPath();
        ctx.moveTo(cx, hY);
        ctx.lineTo(cx, lY);
        ctx.stroke();

        const bodyTop = Math.min(b.openY, cY);
        const bodyH = Math.max(1.5, Math.abs(cY - b.openY));
        if (b.bullish) {
          ctx.fillStyle = PALETTE.bg;
          if (typeof ctx.fillRect === 'function') {
            ctx.fillRect(b.x, bodyTop, wBody, bodyH);
          }
          ctx.strokeStyle = isHighlighted ? this.accentColor : this.bullColor;
          ctx.lineWidth = isHighlighted ? Math.max(2, this.strokeWidth) : Math.max(1.5, this.strokeWidth * 0.8);
          if (typeof ctx.strokeRect === 'function') {
            ctx.strokeRect(b.x, bodyTop, wBody, bodyH);
          }
        } else {
          ctx.fillStyle = isHighlighted ? this.accentColor : this.bearColor;
          if (typeof ctx.fillRect === 'function') {
            ctx.fillRect(b.x, bodyTop, wBody, bodyH);
          }
        }
      } else {
        const strokeCol = isHighlighted ? this.accentColor : (b.bullish ? this.bullColor : this.bearColor);
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = isHighlighted ? Math.max(2.5, this.strokeWidth * 1.2) : this.strokeWidth;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx, hY);
        ctx.lineTo(cx, lY);
        ctx.moveTo(cx - wTick, b.openY);
        ctx.lineTo(cx, b.openY);
        ctx.moveTo(cx, cY);
        ctx.lineTo(cx + wTick, cY);
        ctx.stroke();
      }

      if (isHighlighted && typeof ctx.arc === 'function') {
        ctx.beginPath();
        ctx.arc(cx, cY, 5, 0, Math.PI * 2);
        ctx.strokeStyle = this.accentColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  _drawYieldCurve(ctx, drawP) {
    const { points, comparePoints } = this.data;
    if (!points || points.length === 0) return;

    const u = clamp(Number(this.shiftProgress ?? 0), 0, 1);

    // Optional reference curve when morphing toward comparePoints
    if (comparePoints && comparePoints.length >= 2 && u > 0.01) {
      const basePx = points.map((pt) => this.c2p(pt.x, pt.y));
      const basePath = new VectorPath({
        segments: catmullRomSegments(basePx),
        stroke: PALETTE.inkDim,
        strokeWidth: Math.max(1.5, this.strokeWidth * 0.7),
        lineDash: [6, 5],
      }).subcurve(0, drawP);
      basePath.draw(ctx);
    }

    const activePts = points.map((pt, idx) => {
      if (!comparePoints || comparePoints.length === 0 || u <= 0) {
        return { x: pt.x, y: pt.y };
      }
      let y1;
      if (comparePoints.length === points.length && Math.abs(comparePoints[idx].x - pt.x) < 1e-6) {
        y1 = comparePoints[idx].y;
      } else {
        y1 = samplePiecewiseY(comparePoints, pt.x);
      }
      return { x: pt.x, y: lerp(pt.y, y1, u) };
    });

    const isInverted = activePts.length >= 2 && activePts[activePts.length - 1].y < activePts[0].y;
    const strokeCol = isInverted
      ? this.negativeColor
      : (comparePoints && u > 0.01 ? this.secondaryColor : this.curveColor);

    const pxPts = activePts.map((pt) => this.c2p(pt.x, pt.y));
    if (pxPts.length >= 2) {
      const vp = new VectorPath({
        segments: catmullRomSegments(pxPts),
        stroke: strokeCol,
        strokeWidth: this.strokeWidth,
      }).subcurve(0, drawP);
      vp.draw(ctx);
    }

    const hlIdx = Number.isInteger(this.highlightIndex) ? this.highlightIndex : -1;
    const n = pxPts.length;
    for (let i = 0; i < n; i++) {
      const threshold = n > 1 ? i / (n - 1) : 0;
      if (drawP + EPS < threshold) continue;
      const pt = pxPts[i];
      const isHl = i === hlIdx;
      ctx.save();
      ctx.beginPath();
      if (typeof ctx.arc === 'function') {
        ctx.arc(pt.x, pt.y, isHl ? 5.5 : 3.5, 0, Math.PI * 2);
      } else {
        ctx.rect(pt.x - 3, pt.y - 3, 6, 6);
      }
      ctx.fillStyle = isHl ? this.accentColor : strokeCol;
      ctx.fill();
      if (isHl) {
        ctx.strokeStyle = PALETTE.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _buildAxisSampledPath(fn, xMin, xMax, opts = {}) {
    const samples = opts.samples ?? 120;
    const [yMin, yMax] = this.axes.yRange;
    const pts = [];
    for (let i = 0; i <= samples; i++) {
      const x = xMin + (i / samples) * (xMax - xMin);
      const y = fn(x);
      if (Number.isFinite(y) && (this.axes.yScale !== 'log' || y > 0)) {
        const clampedY = this.axes.clipPlots ? clamp(y, yMin, yMax) : y;
        pts.push(this.c2p(x, clampedY));
      }
    }
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      segs.push(lineSeg(pts[i], pts[i + 1]));
    }
    return new VectorPath({
      segments: segs,
      stroke: opts.stroke ?? PALETTE.inkPure,
      strokeWidth: opts.strokeWidth ?? this.strokeWidth,
      lineDash: opts.lineDash ?? [],
    });
  }

  _drawSupplyDemand(ctx, drawP) {
    const u = clamp(Number(this.shiftProgress ?? 0), 0, 1);
    const [xMin, xMax] = this.axes.xRange;
    const [yMin, yMax] = this.axes.yRange;
    const {
      supply,
      demand,
      shiftedSupply,
      shiftedDemand,
      supplyLabel,
      demandLabel,
      shiftedSupplyLabel,
      shiftedDemandLabel,
      showEquilibrium,
      showSurplus,
    } = this.data;

    // 1. Optional baseline dashed curves when shifted
    if (shiftedSupply && u > 0.01) {
      const baseS = this._buildAxisSampledPath((q) => evalSupplyDemandSpec(supply, q), xMin, xMax, {
        stroke: PALETTE.inkDim,
        strokeWidth: Math.max(1.5, this.strokeWidth * 0.7),
        lineDash: [6, 5],
      }).subcurve(0, drawP);
      baseS.draw(ctx);
    }
    if (shiftedDemand && u > 0.01) {
      const baseD = this._buildAxisSampledPath((q) => evalSupplyDemandSpec(demand, q), xMin, xMax, {
        stroke: PALETTE.inkDim,
        strokeWidth: Math.max(1.5, this.strokeWidth * 0.7),
        lineDash: [6, 5],
      }).subcurve(0, drawP);
      baseD.draw(ctx);
    }

    // 2. Active interpolated supply & demand curves
    const curS = interpolateParsedSpec(supply, shiftedSupply, u);
    const curD = interpolateParsedSpec(demand, shiftedDemand, u);
    const eq = this.getEquilibrium(u);

    // Optional consumer/producer surplus highlight
    if (showSurplus && eq && eq.q > xMin && drawP >= 0.4) {
      const steps = 48;
      const qEnd = Math.min(xMax, eq.q);
      const qStart = Math.max(xMin, Math.min(xMin, eq.q));
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const q = qStart + (i / steps) * (qEnd - qStart);
        const p = clamp(evalSupplyDemandSpec(curD, q), yMin, yMax);
        const pt = this.c2p(q, p);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      for (let i = steps; i >= 0; i--) {
        const q = qStart + (i / steps) * (qEnd - qStart);
        const p = clamp(evalSupplyDemandSpec(curS, q), yMin, yMax);
        const pt = this.c2p(q, p);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      ctx.fillStyle = PALETTE.accentAmber;
      ctx.globalAlpha = (ctx.globalAlpha ?? 1) * 0.08 * clamp((drawP - 0.4) / 0.6, 0, 1);
      ctx.fill();
      ctx.restore();
    }

    const sColor = shiftedSupply && u > 0.01 ? this.secondaryColor : this.curveColor;
    const dColor = shiftedDemand && u > 0.01 ? this.secondaryColor : PALETTE.inkMuted;

    this._buildAxisSampledPath((q) => evalSupplyDemandSpec(curS, q), xMin, xMax, {
      stroke: sColor,
      strokeWidth: this.strokeWidth,
    }).subcurve(0, drawP).draw(ctx);

    this._buildAxisSampledPath((q) => evalSupplyDemandSpec(curD, q), xMin, xMax, {
      stroke: dColor,
      strokeWidth: this.strokeWidth,
    }).subcurve(0, drawP).draw(ctx);

    // 3. Equilibrium marker + dashed drop-lines
    if (showEquilibrium && eq && drawP >= 0.5) {
      const eqReveal = clamp((drawP - 0.5) * 2, 0, 1);
      const xAxisPy = this.c2p(xMin, this.axes.yScale === 'log' ? yMin : clamp(0, yMin, yMax)).y;
      const yAxisPx = this.c2p(this.axes.xScale === 'log' ? xMin : clamp(0, xMin, xMax), yMin).x;

      ctx.save();
      ctx.globalAlpha = (ctx.globalAlpha ?? 1) * eqReveal;
      ctx.strokeStyle = PALETTE.inkMuted;
      ctx.lineWidth = 1.25;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(eq.px, eq.py);
      ctx.lineTo(eq.px, xAxisPy);
      ctx.moveTo(eq.px, eq.py);
      ctx.lineTo(yAxisPx, eq.py);
      ctx.stroke();
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);

      ctx.beginPath();
      if (typeof ctx.arc === 'function') {
        ctx.arc(eq.px, eq.py, 5.5, 0, Math.PI * 2);
      } else {
        ctx.rect(eq.px - 5, eq.py - 5, 10, 10);
      }
      ctx.fillStyle = this.secondaryColor;
      ctx.fill();
      ctx.strokeStyle = PALETTE.bg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Curve endpoint labels
    if (typeof ctx.fillText === 'function' && drawP >= 0.7) {
      const qLabel = xMin + 0.92 * (xMax - xMin);
      const sLabelText = shiftedSupply && u > 0.5 ? shiftedSupplyLabel : supplyLabel;
      const dLabelText = shiftedDemand && u > 0.5 ? shiftedDemandLabel : demandLabel;
      const sPt = this.c2p(qLabel, clamp(evalSupplyDemandSpec(curS, qLabel), yMin, yMax));
      const dPt = this.c2p(qLabel, clamp(evalSupplyDemandSpec(curD, qLabel), yMin, yMax));

      ctx.save();
      ctx.font = `600 ${Math.max(14, Math.round(this.axes.fontSize * 0.95))}px ${this.axes.labelFontFamily}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = sColor;
      ctx.fillText(sLabelText, sPt.x, sPt.y - 8);
      ctx.textBaseline = 'top';
      ctx.fillStyle = dColor;
      ctx.fillText(dLabelText, dPt.x, dPt.y + 8);
      ctx.restore();
    }
  }

  _drawCompounding(ctx, drawP) {
    const [xMin, xMax] = this.axes.xRange;
    const [yMin, yMax] = this.axes.yRange;
    const {
      principal,
      rate,
      compoundingsPerPeriod,
      compareRate,
      showLinearBaseline,
    } = this.data;

    // 1. Optional linear baseline + divergence shading
    if (showLinearBaseline) {
      const xEnd = lerp(xMin, xMax, drawP);
      if (xEnd > xMin + EPS) {
        const steps = 64;
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const tx = xMin + (i / steps) * (xEnd - xMin);
          const ay = clamp(evaluateCompounding(principal, rate, tx, compoundingsPerPeriod), yMin, yMax);
          const pt = this.c2p(tx, ay);
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        for (let i = steps; i >= 0; i--) {
          const tx = xMin + (i / steps) * (xEnd - xMin);
          const ly = clamp(principal * (1 + rate * tx), yMin, yMax);
          const pt = this.c2p(tx, ly);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.fillStyle = this.secondaryColor;
        ctx.globalAlpha = (ctx.globalAlpha ?? 1) * 0.1;
        ctx.fill();
        ctx.restore();
      }

      this._buildAxisSampledPath((tx) => principal * (1 + rate * tx), xMin, xMax, {
        stroke: PALETTE.inkMuted,
        strokeWidth: Math.max(1.5, this.strokeWidth * 0.75),
        lineDash: [6, 5],
      }).subcurve(0, drawP).draw(ctx);
    }

    // 2. Optional comparison compounding rate curve
    if (compareRate != null) {
      this._buildAxisSampledPath(
        (tx) => evaluateCompounding(principal, compareRate, tx, compoundingsPerPeriod),
        xMin,
        xMax,
        {
          stroke: this.curveColor,
          strokeWidth: Math.max(1.75, this.strokeWidth * 0.85),
        }
      ).subcurve(0, drawP).draw(ctx);
    }

    // 3. Primary compounding curve (highlighted in secondaryColor #EAB308)
    const primaryColor = (showLinearBaseline || compareRate != null) ? this.secondaryColor : this.curveColor;
    this._buildAxisSampledPath(
      (tx) => evaluateCompounding(principal, rate, tx, compoundingsPerPeriod),
      xMin,
      xMax,
      {
        stroke: primaryColor,
        strokeWidth: this.strokeWidth,
      }
    ).subcurve(0, drawP).draw(ctx);

    // 4. Active tip marker
    if (drawP > 0.02) {
      const tipT = lerp(xMin, xMax, drawP);
      const tipY = evaluateCompounding(principal, rate, tipT, compoundingsPerPeriod);
      if (Number.isFinite(tipY)) {
        const pt = this.c2p(tipT, clamp(tipY, yMin, yMax));
        ctx.save();
        ctx.beginPath();
        if (typeof ctx.arc === 'function') {
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
        } else {
          ctx.rect(pt.x - 4, pt.y - 4, 8, 8);
        }
        ctx.fillStyle = primaryColor;
        ctx.fill();
        ctx.restore();
      }
    }
  }
}

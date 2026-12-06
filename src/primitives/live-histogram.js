/**
 * Reactive Statistical Chart Primitives Synchronized to SimTrace / AgentSim2D
 * - `LiveHistogram`: Fixed-domain dynamic binning with mean/median markers & Obsidian bars
 * - `KdePlot`: Gaussian Kernel Density Estimate with Silverman bandwidth & degenerate-variance guard
 * - `StackedAreaSeries`: Multi-series cumulative bands synchronized to simulation frame cursor
 *
 * Constitutional invariants:
 * - 100% browser-safe Pure JS ESM (zero node:*, render/*, studio/*, Math.random, Date.now).
 * - Strictly integer-frame deterministic (`frame = Math.round(t * fps)`), zero dt drift on arbitrary seeks.
 * - `this.isTimeDependent = true` on all three classes.
 * - Obsidian Editorial palette (#060608 base, monochrome hierarchy, <= 2 chromatic accents).
 * - All user-facing labels/ticks normalized via `.normalize('NFC')`.
 */

import { Node, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { resolveFontFamily } from './text-node.js';

const SQRT_TWO_PI = Math.sqrt(Math.PI * 2);
const DEFAULT_SERIES_COLORS = Object.freeze([
  PALETTE.ink,
  PALETTE.accentAmber,
  PALETTE.accentSlate,
  PALETTE.inkMuted,
  PALETTE.inkDim,
]);

function normZero(v) {
  return v === 0 ? 0 : v;
}

function normalizeNfc(str) {
  return String(str ?? '').normalize('NFC');
}

function formatTickNumber(v) {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) < 1e-10) return '0';
  const rounded = Number(v.toPrecision(4));
  return String(Object.is(rounded, -0) ? 0 : rounded).normalize('NFC');
}

function extractFiniteSamples(values) {
  if (!values || typeof values.length !== 'number') return [];
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const v = Number(values[i]);
    if (Number.isFinite(v)) {
      out.push(v);
    }
  }
  return out;
}

function parseMinMaxRange(opts, defaultMin = 0, defaultMax = 1) {
  let minVal = opts.minVal;
  let maxVal = opts.maxVal;
  if (Array.isArray(opts.xRange) && opts.xRange.length >= 2) {
    if (minVal === undefined) minVal = opts.xRange[0];
    if (maxVal === undefined) maxVal = opts.xRange[1];
  }
  minVal = minVal ?? defaultMin;
  maxVal = maxVal ?? defaultMax;
  if (typeof minVal !== 'number' || typeof maxVal !== 'number' || !Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal >= maxVal) {
    throw new RangeError(`Requires finite minVal < maxVal, got [${minVal}, ${maxVal}]`);
  }
  return [minVal, maxVal];
}

function isDirectSimTrace(source) {
  return Boolean(
    source
    && typeof source === 'object'
    && !Array.isArray(source)
    && typeof source.sampleAtFrame === 'function'
    && Number.isInteger(source.frameCount),
  );
}

function isUnbakedSimSource(source) {
  return Boolean(
    source
    && typeof source === 'object'
    && source.trace === null
    && ('trace' in source)
    && typeof source.bake === 'function',
  );
}

function resolveSourceFps(node) {
  return node.source?.trace?.fps ?? node.source?.fps ?? null;
}

function resolveChartFps(node, stage) {
  if (node._explicitFps) return node.fps;
  return resolveSourceFps(node) ?? stage?.fps ?? node.fps ?? LAYOUT.fps;
}

function resolveChartDuration(node, effFps) {
  if (node._explicitDuration && Number.isInteger(node.durationInFrames) && node.durationInFrames >= 1) {
    return node.durationInFrames;
  }
  const sourceFrames = node.source?.trace?.frameCount ?? node.source?.frameCount ?? node.source?.durationInFrames ?? null;
  if (Number.isInteger(sourceFrames) && sourceFrames >= 1) {
    const sourceFps = resolveSourceFps(node);
    if (node._explicitFps && sourceFps && Math.abs(sourceFps - effFps) > 1e-6) {
      return Math.max(1, Math.round((sourceFrames / sourceFps) * effFps));
    }
    return sourceFrames;
  }
  return Number.isInteger(node.durationInFrames) && node.durationInFrames >= 1
    ? node.durationInFrames
    : null;
}

function resolveChartFrame(node, t, stage) {
  const effFps = resolveChartFps(node, stage);
  const safeT = typeof t === 'number' && Number.isFinite(t) ? Math.max(0, t) : 0;
  let frame = Math.max(0, Math.round(safeT * effFps));
  const maxFrames = resolveChartDuration(node, effFps);
  if (Number.isInteger(maxFrames) && maxFrames >= 1) {
    frame = Math.min(frame, maxFrames - 1);
  }
  return { frame, fps: effFps, time: frame / effFps, durationInFrames: maxFrames };
}

function validateDataBinding(opts, requiredMethod) {
  if (opts.dataFn !== undefined && opts.dataFn !== null && typeof opts.dataFn !== 'function') {
    throw new TypeError('dataFn must be a function(frame, t)');
  }
  if (opts.source !== undefined && opts.source !== null) {
    if (typeof opts.source !== 'object' || Array.isArray(opts.source)) {
      throw new TypeError('source must be a simulation or trace object');
    }
    const hasMethod = typeof opts.source[requiredMethod] === 'function';
    const hasValidTrace = Boolean(opts.source.trace && typeof opts.source.trace.sampleAtFrame === 'function');
    const directTrace = isDirectSimTrace(opts.source);
    const unbakedSim = isUnbakedSimSource(opts.source);
    if (!hasMethod && !hasValidTrace && !directTrace && !unbakedSim) {
      throw new TypeError(`source must expose ${requiredMethod}() or .trace`);
    }
  }
}

function defineNormalizedTextProps(node, o) {
  for (const prop of ['title', 'xLabel', 'yLabel']) {
    const priv = `_${prop}`;
    node[priv] = o[prop] != null ? normalizeNfc(o[prop]) : '';
    Object.defineProperty(node, prop, {
      enumerable: true,
      configurable: true,
      get() {
        return this[priv];
      },
      set(val) {
        this[priv] = val != null ? normalizeNfc(val) : '';
      },
    });
  }
}

/**
 * Pure deterministic fixed-domain histogram binning helper.
 */
export function computeHistogramBins(values, opts = {}) {
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('computeHistogramBins opts must be an object');
  }
  const o = opts ?? {};
  const bins = o.bins ?? 16;
  if (typeof bins !== 'number' || !Number.isInteger(bins) || bins < 2 || bins > 128) {
    throw new RangeError(`LiveHistogram bins must be an integer in [2, 128], got ${bins}`);
  }
  const [minVal, maxVal] = parseMinMaxRange(o, 0, 1);
  const clampOutOfRange = Boolean(o.clampOutOfRange ?? false);
  const normalize = Boolean(o.normalize ?? false);

  const finite = extractFiniteSamples(values);
  const counts = new Float64Array(bins);
  const edges = new Float64Array(bins + 1);
  const span = maxVal - minVal;
  const binWidth = span / bins;

  for (let b = 0; b <= bins; b++) {
    edges[b] = b === bins ? maxVal : minVal + b * binWidth;
  }

  let binnedTotal = 0;
  let sum = 0;
  const inRangeValues = [];

  for (let i = 0; i < finite.length; i++) {
    const v = finite[i];
    if (v < minVal || v > maxVal) {
      if (!clampOutOfRange) continue;
      const idx = v < minVal ? 0 : bins - 1;
      counts[idx] += 1;
      binnedTotal += 1;
      sum += v;
      inRangeValues.push(v);
    } else {
      const idx = v === maxVal
        ? bins - 1
        : clamp(Math.floor(((v - minVal) / span) * bins), 0, bins - 1);
      counts[idx] += 1;
      binnedTotal += 1;
      sum += v;
      inRangeValues.push(v);
    }
  }

  const heights = new Float64Array(bins);
  let maxCount = 0;
  let maxHeight = 0;
  for (let b = 0; b < bins; b++) {
    if (counts[b] > maxCount) maxCount = counts[b];
    const h = normalize && binnedTotal > 0 ? counts[b] / binnedTotal : counts[b];
    heights[b] = h;
    if (h > maxHeight) maxHeight = h;
  }

  let mean = 0;
  let median = 0;
  if (inRangeValues.length > 0) {
    mean = sum / inRangeValues.length;
    const sorted = inRangeValues.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    median = sorted.length % 2 === 1
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) * 0.5;
  }

  return {
    bins,
    counts: Array.from(counts),
    heights: Array.from(heights),
    edges: Array.from(edges),
    binWidth,
    minVal,
    maxVal,
    total: binnedTotal,
    sampleCount: finite.length,
    mean,
    median,
    maxCount,
    maxHeight,
  };
}

/**
 * Silverman's rule-of-thumb bandwidth with safe positive lower-bound fallback
 * for zero-variance or single-sample degenerate inputs.
 *   h = max(minBandwidth, 1.06 * sigma * n^(-1/5))
 */
export function computeSilvermanBandwidth(values, opts = {}) {
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('computeSilvermanBandwidth opts must be an object');
  }
  const o = opts ?? {};
  const minBandwidth = o.minBandwidth ?? 1e-4;
  if (typeof minBandwidth !== 'number' || !Number.isFinite(minBandwidth) || minBandwidth <= 0) {
    throw new RangeError(`minBandwidth must be a finite number > 0, got ${minBandwidth}`);
  }

  const finite = extractFiniteSamples(values);
  const n = finite.length;
  if (n === 0) {
    return { bandwidth: minBandwidth, sigma: 0, mean: 0, n: 0, fallbackUsed: true };
  }

  let sum = 0;
  for (let i = 0; i < n; i++) sum += finite[i];
  const mean = sum / n;

  if (n === 1) {
    return { bandwidth: minBandwidth, sigma: 0, mean, n: 1, fallbackUsed: true };
  }

  let sqSum = 0;
  for (let i = 0; i < n; i++) {
    const d = finite[i] - mean;
    sqSum += d * d;
  }
  const sigma = Math.sqrt(sqSum / (n - 1));
  const rawH = 1.06 * sigma * Math.pow(n, -0.2);

  if (!Number.isFinite(rawH) || rawH <= minBandwidth) {
    return {
      bandwidth: minBandwidth,
      sigma: Number.isFinite(sigma) ? sigma : 0,
      mean,
      n,
      fallbackUsed: true,
    };
  }

  return {
    bandwidth: rawH,
    sigma,
    mean,
    n,
    fallbackUsed: false,
  };
}

/**
 * Pure Gaussian Kernel Density Estimation over `samples` grid points in [minVal, maxVal].
 */
export function evaluateKde(values, opts = {}) {
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('evaluateKde opts must be an object');
  }
  const o = opts ?? {};
  const samples = o.samples ?? 64;
  if (typeof samples !== 'number' || !Number.isInteger(samples) || samples < 16) {
    throw new RangeError(`KdePlot samples must be an integer >= 16, got ${samples}`);
  }
  const [minVal, maxVal] = parseMinMaxRange(o, 0, 1);
  const minBandwidth = o.minBandwidth ?? 1e-4;
  if (typeof minBandwidth !== 'number' || !Number.isFinite(minBandwidth) || minBandwidth <= 0) {
    throw new RangeError(`KdePlot minBandwidth must be > 0, got ${minBandwidth}`);
  }

  let explicitBandwidth = null;
  if (o.bandwidth !== undefined && o.bandwidth !== null) {
    if (typeof o.bandwidth !== 'number' || !Number.isFinite(o.bandwidth) || o.bandwidth <= 0) {
      throw new RangeError(`KdePlot bandwidth must be a finite number > 0, got ${o.bandwidth}`);
    }
    explicitBandwidth = o.bandwidth;
  }

  const finite = extractFiniteSamples(values);
  const silverman = computeSilvermanBandwidth(finite, { minBandwidth });
  const bandwidth = explicitBandwidth ?? silverman.bandwidth;
  const fallbackUsed = explicitBandwidth === null && silverman.fallbackUsed;

  const xs = new Array(samples);
  const densities = new Array(samples);
  const n = finite.length;
  let maxDensity = 0;

  for (let k = 0; k < samples; k++) {
    const x = lerp(minVal, maxVal, k / (samples - 1));
    xs[k] = x;
    if (n === 0) {
      densities[k] = 0;
      continue;
    }
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const z = (x - finite[i]) / bandwidth;
      acc += Math.exp(-0.5 * z * z);
    }
    const d = acc / (n * bandwidth * SQRT_TWO_PI);
    densities[k] = d;
    if (d > maxDensity) maxDensity = d;
  }

  return {
    xs,
    densities,
    bandwidth,
    sigma: silverman.sigma,
    mean: silverman.mean,
    n,
    fallbackUsed,
    minVal,
    maxVal,
    maxDensity,
  };
}

function readValuesFromSource(source, dataFn, staticValues, frame, t, valueChannel = 'value') {
  if (typeof dataFn === 'function') {
    return dataFn(frame, t) ?? [];
  }
  if (source) {
    if (isUnbakedSimSource(source)) {
      return staticValues ?? [];
    }
    const sourceFps = source.trace?.fps ?? source.fps ?? null;
    const sourceFrame = (sourceFps && Number.isFinite(t)) ? Math.max(0, Math.round(t * sourceFps)) : frame;
    const traceObj = isDirectSimTrace(source)
      ? source
      : (source.trace && typeof source.trace.sampleAtFrame === 'function' ? source.trace : null);
    if (traceObj && (valueChannel !== 'value' || typeof source.getAgentValuesAtFrame !== 'function')) {
      const readout = traceObj.sampleAtFrame(sourceFrame, { view: true });
      const chIdx = traceObj.getChannelIndex(valueChannel);
      const out = new Float32Array(traceObj.entityCount);
      for (let i = 0; i < traceObj.entityCount; i++) {
        out[i] = readout.values[i * traceObj.stride + chIdx];
      }
      return out;
    }
    if (typeof source.getAgentValuesAtFrame === 'function') {
      return valueChannel !== 'value'
        ? source.getAgentValuesAtFrame(sourceFrame, valueChannel)
        : source.getAgentValuesAtFrame(sourceFrame);
    }
    if (traceObj) {
      const readout = traceObj.sampleAtFrame(sourceFrame, { view: true });
      const chIdx = traceObj.getChannelIndex(valueChannel);
      const out = new Float32Array(traceObj.entityCount);
      for (let i = 0; i < traceObj.entityCount; i++) {
        out[i] = readout.values[i * traceObj.stride + chIdx];
      }
      return out;
    }
  }
  return staticValues ?? [];
}

function drawChartFrame(ctx, chart, opts = {}) {
  const {
    padLeft = 56,
    padRight = 24,
    padTop = 36,
    padBottom = 42,
    yTicks = 4,
    xMin = 0,
    xMax = 1,
    yMax = 1,
    yFormatter = formatTickNumber,
    xFormatter = formatTickNumber,
  } = opts;

  const halfW = chart.width * 0.5;
  const halfH = chart.height * 0.5;
  const plotX = -halfW + padLeft;
  const plotY = -halfH + padTop;
  const plotW = Math.max(20, chart.width - padLeft - padRight);
  const plotH = Math.max(20, chart.height - padTop - padBottom);

  if (chart.bgColor) {
    ctx.fillStyle = chart.bgColor;
    ctx.fillRect(-halfW, -halfH, chart.width, chart.height);
  }
  if (chart.showBorder) {
    ctx.strokeStyle = chart.borderColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(-halfW, -halfH, chart.width, chart.height);
  }

  // Horizontal gridlines + Y ticks
  if (chart.showGrid) {
    ctx.strokeStyle = chart.gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i <= yTicks; i++) {
      const py = plotY + plotH - (i / yTicks) * plotH;
      ctx.moveTo(plotX, py);
      ctx.lineTo(plotX + plotW, py);
    }
    ctx.stroke();
  }

  // Axes L-frame
  ctx.strokeStyle = chart.axisColor;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(plotX, plotY);
  ctx.lineTo(plotX, plotY + plotH);
  ctx.lineTo(plotX + plotW, plotY + plotH);
  ctx.stroke();

  if (typeof ctx.fillText === 'function') {
    ctx.font = `400 ${chart.fontSize}px ${chart.fontFamily}`;
    ctx.fillStyle = chart.labelColor;

    if (chart.showTicks) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= yTicks; i++) {
        const val = (i / yTicks) * yMax;
        const py = plotY + plotH - (i / yTicks) * plotH;
        ctx.fillText(normalizeNfc(yFormatter(val)), plotX - 8, py);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const xTickCount = 4;
      for (let i = 0; i <= xTickCount; i++) {
        const val = lerp(xMin, xMax, i / xTickCount);
        const px = plotX + (i / xTickCount) * plotW;
        ctx.fillText(normalizeNfc(xFormatter(val)), px, plotY + plotH + 6);
      }
    }

    if (chart.title) {
      chart.title = normalizeNfc(chart.title);
      ctx.font = `600 ${Math.round(chart.fontSize * 1.1)}px ${chart.labelFontFamily}`;
      ctx.fillStyle = PALETTE.ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(chart.title, plotX, -halfH + 10);
    }

    if (chart.xLabel) {
      chart.xLabel = normalizeNfc(chart.xLabel);
      ctx.font = `500 ${chart.fontSize}px ${chart.labelFontFamily}`;
      ctx.fillStyle = chart.labelColor;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(chart.xLabel, plotX + plotW, halfH - 4);
    }

    if (chart.yLabel) {
      chart.yLabel = normalizeNfc(chart.yLabel);
      ctx.font = `500 ${chart.fontSize}px ${chart.labelFontFamily}`;
      ctx.fillStyle = chart.labelColor;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(chart.yLabel, plotX + plotW, -halfH + 10);
    }
  }

  return { plotX, plotY, plotW, plotH };
}

export class LiveHistogram extends Node {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('LiveHistogram constructor requires an options object');
    }
    const o = opts ?? {};
    super({ idPrefix: 'live_histogram', isTimeDependent: true, ...o });
    this.isTimeDependent = o.isTimeDependent !== undefined ? Boolean(o.isTimeDependent) : true;

    const width = o.width ?? 520;
    const height = o.height ?? 320;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`LiveHistogram width must be > 0, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`LiveHistogram height must be > 0, got ${height}`);
    }
    this.width = width;
    this.height = height;

    const bins = o.bins ?? 16;
    if (typeof bins !== 'number' || !Number.isInteger(bins) || bins < 2 || bins > 128) {
      throw new RangeError(`LiveHistogram bins must be an integer in [2, 128], got ${bins}`);
    }
    this.bins = bins;

    const [minVal, maxVal] = parseMinMaxRange(o, 0, 1);
    this.minVal = minVal;
    this.maxVal = maxVal;

    const fps = o.fps ?? o.source?.trace?.fps ?? o.source?.fps ?? LAYOUT.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`LiveHistogram fps must be > 0, got ${fps}`);
    }
    this.fps = fps;
    this._explicitFps = o.fps !== undefined && o.fps !== null;

    if (o.durationInFrames !== undefined && o.durationInFrames !== null) {
      if (typeof o.durationInFrames !== 'number' || !Number.isInteger(o.durationInFrames) || o.durationInFrames < 1) {
        throw new RangeError(`LiveHistogram durationInFrames must be an integer >= 1, got ${o.durationInFrames}`);
      }
      this.durationInFrames = o.durationInFrames;
      this._explicitDuration = true;
    } else {
      this.durationInFrames = null;
      this._explicitDuration = false;
    }

    if (o.yMax !== undefined && o.yMax !== null) {
      if (typeof o.yMax !== 'number' || !Number.isFinite(o.yMax) || o.yMax <= 0) {
        throw new RangeError(`LiveHistogram yMax must be > 0, got ${o.yMax}`);
      }
      this.yMax = o.yMax;
    } else {
      this.yMax = null;
    }

    validateDataBinding(o, 'getAgentValuesAtFrame');
    this._source = o.source ?? null;
    this.dataFn = o.dataFn ?? null;
    this.values = o.values ?? null;
    this.valueChannel = o.valueChannel ?? 'value';
    this.clampOutOfRange = Boolean(o.clampOutOfRange ?? false);
    this.normalize = Boolean(o.normalize ?? false);
    const barGap = o.barGap ?? 3;
    if (typeof barGap !== 'number' || !Number.isFinite(barGap) || barGap < 0) {
      throw new RangeError(`LiveHistogram barGap must be a finite number >= 0, got ${barGap}`);
    }
    this.barGap = barGap;

    this.showGrid = Boolean(o.showGrid ?? true);
    this.showBorder = Boolean(o.showBorder ?? true);
    this.showTicks = Boolean(o.showTicks ?? true);
    this.showMean = Boolean(o.showMean ?? true);
    this.showMedian = Boolean(o.showMedian ?? false);
    this.highlightPeak = Boolean(o.highlightPeak ?? true);

    this.bgColor = o.bgColor ?? PALETTE.bgElevated;
    this.borderColor = o.borderColor ?? PALETTE.inkFaint;
    this.gridColor = o.gridColor ?? 'rgba(39, 39, 42, 0.55)';
    this.axisColor = o.axisColor ?? PALETTE.inkMuted;
    this.labelColor = o.labelColor ?? PALETTE.inkMuted;
    this.barColor = o.barColor ?? PALETTE.ink;
    this.highlightColor = o.highlightColor ?? PALETTE.accentAmber;
    this.meanColor = o.meanColor ?? PALETTE.accentAmber;
    this.medianColor = o.medianColor ?? PALETTE.accentSlate;

    defineNormalizedTextProps(this, o);
    this.fontFamily = resolveFontFamily(o.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.labelFontFamily = resolveFontFamily(o.labelFontFamily ?? 'sans', TYPOGRAPHY.sans);
    const fontSize = o.fontSize ?? 12;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`LiveHistogram fontSize must be > 0, got ${fontSize}`);
    }
    this.fontSize = fontSize;
  }

  get source() {
    return this._source;
  }

  set source(v) {
    validateDataBinding({ source: v ?? null }, 'getAgentValuesAtFrame');
    this._source = v ?? null;
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  evaluateAtFrame(frame = 0, fpsOverride = null) {
    const f = Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : 0;
    const effFps = fpsOverride ?? resolveChartFps(this, null);
    const t = f / effFps;
    const raw = readValuesFromSource(this._source, this.dataFn, this.values, f, t, this.valueChannel);
    const result = computeHistogramBins(raw, {
      bins: this.bins,
      minVal: this.minVal,
      maxVal: this.maxVal,
      clampOutOfRange: this.clampOutOfRange,
      normalize: this.normalize,
    });
    return { frame: f, time: t, ...result };
  }

  getBinsAtFrame(frame = 0) {
    return this.evaluateAtFrame(frame);
  }

  getAuditSubBounds(frame = 0) {
    const data = this.evaluateAtFrame(frame);
    const padLeft = 56;
    const padRight = 24;
    const padTop = 36;
    const padBottom = 42;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const plotX = -halfW + padLeft;
    const plotY = -halfH + padTop;
    const plotW = Math.max(20, this.width - padLeft - padRight);
    const plotH = Math.max(20, this.height - padTop - padBottom);
    const yCeil = this.yMax ?? (data.maxHeight > 0 ? (this.normalize ? data.maxHeight : Math.max(1, data.maxHeight)) : 1);
    const slotW = plotW / this.bins;
    const bw = Math.max(1, slotW - this.barGap);
    const m = this.getWorldMatrix();

    const boxes = [];
    for (let b = 0; b < this.bins; b++) {
      const hRatio = clamp(data.heights[b] / yCeil, 0, 1);
      const bh = hRatio * plotH;
      if (bh <= 0.25) continue;
      const bx = plotX + b * slotW + (slotW - bw) * 0.5;
      const by = plotY + plotH - bh;
      const p1 = transformPoint(m, bx, by);
      const p2 = transformPoint(m, bx + bw, by);
      const p3 = transformPoint(m, bx + bw, by + bh);
      const p4 = transformPoint(m, bx, by + bh);
      const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
      const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
      const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
      boxes.push({
        id: `${this.id}_bin_${b}`,
        bin: b,
        count: data.counts[b],
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(1, maxX - minX)),
        height: normZero(Math.max(1, maxY - minY)),
      });
    }
    return boxes;
  }

  draw(ctx, t = 0, stage = null) {
    const { frame, fps } = resolveChartFrame(this, t, stage);
    const data = this.evaluateAtFrame(frame, fps);
    const yCeil = this.yMax ?? (data.maxHeight > 0 ? (this.normalize ? data.maxHeight : Math.max(1, data.maxHeight)) : 1);

    ctx.save();
    const { plotX, plotY, plotW, plotH } = drawChartFrame(ctx, this, {
      xMin: this.minVal,
      xMax: this.maxVal,
      yMax: yCeil,
    });

    const slotW = plotW / this.bins;
    const bw = Math.max(1, slotW - this.barGap);
    let peakBin = -1;
    let peakVal = 0;
    for (let b = 0; b < this.bins; b++) {
      if (data.heights[b] > peakVal) {
        peakVal = data.heights[b];
        peakBin = b;
      }
    }

    for (let b = 0; b < this.bins; b++) {
      const hRatio = clamp(data.heights[b] / yCeil, 0, 1);
      const bh = hRatio * plotH;
      if (bh <= 0.25) continue;
      const bx = plotX + b * slotW + (slotW - bw) * 0.5;
      const by = plotY + plotH - bh;
      ctx.fillStyle = (this.highlightPeak && b === peakBin) ? this.highlightColor : this.barColor;
      ctx.fillRect(bx, by, bw, bh);
    }

    const span = this.maxVal - this.minVal;
    if (this.showMean && data.total > 0) {
      const u = clamp((data.mean - this.minVal) / span, 0, 1);
      const mx = plotX + u * plotW;
      ctx.strokeStyle = this.meanColor;
      ctx.lineWidth = 1.5;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(mx, plotY);
      ctx.lineTo(mx, plotY + plotH);
      ctx.stroke();
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
    }

    if (this.showMedian && data.total > 0) {
      const u = clamp((data.median - this.minVal) / span, 0, 1);
      const mdx = plotX + u * plotW;
      ctx.strokeStyle = this.medianColor;
      ctx.lineWidth = 1.5;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(mdx, plotY);
      ctx.lineTo(mdx, plotY + plotH);
      ctx.stroke();
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
    }

    ctx.restore();
  }
}

export class KdePlot extends Node {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('KdePlot constructor requires an options object');
    }
    const o = opts ?? {};
    super({ idPrefix: 'kde_plot', isTimeDependent: true, ...o });
    this.isTimeDependent = o.isTimeDependent !== undefined ? Boolean(o.isTimeDependent) : true;

    const width = o.width ?? 520;
    const height = o.height ?? 320;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`KdePlot width must be > 0, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`KdePlot height must be > 0, got ${height}`);
    }
    this.width = width;
    this.height = height;

    const samples = o.samples ?? 64;
    if (typeof samples !== 'number' || !Number.isInteger(samples) || samples < 16) {
      throw new RangeError(`KdePlot samples must be an integer >= 16, got ${samples}`);
    }
    this.samples = samples;

    const [minVal, maxVal] = parseMinMaxRange(o, 0, 1);
    this.minVal = minVal;
    this.maxVal = maxVal;

    const minBandwidth = o.minBandwidth ?? 1e-4;
    if (typeof minBandwidth !== 'number' || !Number.isFinite(minBandwidth) || minBandwidth <= 0) {
      throw new RangeError(`KdePlot minBandwidth must be > 0, got ${minBandwidth}`);
    }
    this.minBandwidth = minBandwidth;

    if (o.bandwidth !== undefined && o.bandwidth !== null) {
      if (typeof o.bandwidth !== 'number' || !Number.isFinite(o.bandwidth) || o.bandwidth <= 0) {
        throw new RangeError(`KdePlot bandwidth must be a finite number > 0, got ${o.bandwidth}`);
      }
      this.bandwidth = o.bandwidth;
    } else {
      this.bandwidth = null;
    }

    const fps = o.fps ?? o.source?.trace?.fps ?? o.source?.fps ?? LAYOUT.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`KdePlot fps must be > 0, got ${fps}`);
    }
    this.fps = fps;
    this._explicitFps = o.fps !== undefined && o.fps !== null;

    if (o.durationInFrames !== undefined && o.durationInFrames !== null) {
      if (typeof o.durationInFrames !== 'number' || !Number.isInteger(o.durationInFrames) || o.durationInFrames < 1) {
        throw new RangeError(`KdePlot durationInFrames must be an integer >= 1, got ${o.durationInFrames}`);
      }
      this.durationInFrames = o.durationInFrames;
      this._explicitDuration = true;
    } else {
      this.durationInFrames = null;
      this._explicitDuration = false;
    }

    if (o.yMax !== undefined && o.yMax !== null) {
      if (typeof o.yMax !== 'number' || !Number.isFinite(o.yMax) || o.yMax <= 0) {
        throw new RangeError(`KdePlot yMax must be > 0, got ${o.yMax}`);
      }
      this.yMax = o.yMax;
    } else {
      this.yMax = null;
    }

    const rawFillOpacity = o.fillOpacity ?? 0.22;
    if (typeof rawFillOpacity !== 'number' || !Number.isFinite(rawFillOpacity) || rawFillOpacity < 0) {
      throw new RangeError(`KdePlot fillOpacity must be >= 0, got ${rawFillOpacity}`);
    }
    // ADR-016 §4.2: subtle translucent fill (<= 0.25 alpha)
    this.fillOpacity = Math.min(0.25, rawFillOpacity);

    validateDataBinding(o, 'getAgentValuesAtFrame');
    this._source = o.source ?? null;
    this.dataFn = o.dataFn ?? null;
    this.values = o.values ?? null;
    this.valueChannel = o.valueChannel ?? 'value';

    this.showGrid = Boolean(o.showGrid ?? true);
    this.showBorder = Boolean(o.showBorder ?? true);
    this.showTicks = Boolean(o.showTicks ?? true);
    this.showMean = Boolean(o.showMean ?? true);
    this.showRug = Boolean(o.showRug ?? false);
    const strokeWidth = o.strokeWidth ?? 2.25;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth <= 0) {
      throw new RangeError(`KdePlot strokeWidth must be > 0, got ${strokeWidth}`);
    }
    this.strokeWidth = Math.max(0.5, strokeWidth);

    this.bgColor = o.bgColor ?? PALETTE.bgElevated;
    this.borderColor = o.borderColor ?? PALETTE.inkFaint;
    this.gridColor = o.gridColor ?? 'rgba(39, 39, 42, 0.55)';
    this.axisColor = o.axisColor ?? PALETTE.inkMuted;
    this.labelColor = o.labelColor ?? PALETTE.inkMuted;
    this.curveColor = o.curveColor ?? PALETTE.accentSlate;
    this.fillColor = o.fillColor ?? PALETTE.accentSlate;
    this.meanColor = o.meanColor ?? PALETTE.accentAmber;

    defineNormalizedTextProps(this, o);
    this.fontFamily = resolveFontFamily(o.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.labelFontFamily = resolveFontFamily(o.labelFontFamily ?? 'sans', TYPOGRAPHY.sans);
    const fontSize = o.fontSize ?? 12;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`KdePlot fontSize must be > 0, got ${fontSize}`);
    }
    this.fontSize = fontSize;
  }

  get source() {
    return this._source;
  }

  set source(v) {
    validateDataBinding({ source: v ?? null }, 'getAgentValuesAtFrame');
    this._source = v ?? null;
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  _evaluateWithRaw(frame = 0, fpsOverride = null) {
    const f = Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : 0;
    const effFps = fpsOverride ?? resolveChartFps(this, null);
    const t = f / effFps;
    const raw = readValuesFromSource(this._source, this.dataFn, this.values, f, t, this.valueChannel);
    const kde = evaluateKde(raw, {
      samples: this.samples,
      minVal: this.minVal,
      maxVal: this.maxVal,
      bandwidth: this.bandwidth,
      minBandwidth: this.minBandwidth,
    });
    return { data: { frame: f, time: t, ...kde }, raw };
  }

  evaluateAtFrame(frame = 0, fpsOverride = null) {
    return this._evaluateWithRaw(frame, fpsOverride).data;
  }

  getCurveAtFrame(frame = 0) {
    return this.evaluateAtFrame(frame);
  }

  getAuditSubBounds(frame = 0) {
    const data = this.evaluateAtFrame(frame);
    const padLeft = 56;
    const padRight = 24;
    const padTop = 36;
    const padBottom = 42;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const plotX = -halfW + padLeft;
    const plotY = -halfH + padTop;
    const plotW = Math.max(20, this.width - padLeft - padRight);
    const plotH = Math.max(20, this.height - padTop - padBottom);
    const m = this.getWorldMatrix();

    const p1 = transformPoint(m, plotX, plotY);
    const p2 = transformPoint(m, plotX + plotW, plotY);
    const p3 = transformPoint(m, plotX + plotW, plotY + plotH);
    const p4 = transformPoint(m, plotX, plotY + plotH);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

    return [
      {
        id: `${this.id}_curve`,
        bandwidth: data.bandwidth,
        maxDensity: data.maxDensity,
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(1, maxX - minX)),
        height: normZero(Math.max(1, maxY - minY)),
      },
    ];
  }

  draw(ctx, t = 0, stage = null) {
    const { frame, fps } = resolveChartFrame(this, t, stage);
    const { data, raw } = this._evaluateWithRaw(frame, fps);
    const yCeil = this.yMax ?? (data.maxDensity > 0 ? Math.max(1e-6, data.maxDensity * 1.1) : 1);

    ctx.save();
    const { plotX, plotY, plotW, plotH } = drawChartFrame(ctx, this, {
      xMin: this.minVal,
      xMax: this.maxVal,
      yMax: yCeil,
    });

    if (data.n > 0 && data.xs.length >= 2) {
      const span = this.maxVal - this.minVal;
      const pts = data.xs.map((xv, i) => {
        const u = clamp((xv - this.minVal) / span, 0, 1);
        const v = clamp(data.densities[i] / yCeil, 0, 1);
        return {
          x: plotX + u * plotW,
          y: plotY + plotH - v * plotH,
        };
      });

      if (this.fillOpacity > 0.001) {
        ctx.save();
        ctx.globalAlpha *= this.fillOpacity;
        ctx.fillStyle = this.fillColor;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, plotY + plotH);
        for (let i = 0; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.lineTo(pts[pts.length - 1].x, plotY + plotH);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      ctx.strokeStyle = this.curveColor;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();

      if (this.showMean) {
        const u = clamp((data.mean - this.minVal) / span, 0, 1);
        const mx = plotX + u * plotW;
        ctx.strokeStyle = this.meanColor;
        ctx.lineWidth = 1.5;
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(mx, plotY);
        ctx.lineTo(mx, plotY + plotH);
        ctx.stroke();
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
      }

      if (this.showRug) {
        const rawRug = extractFiniteSamples(raw);
        let hasTick = false;
        for (let i = 0; i < rawRug.length; i++) {
          const rv = rawRug[i];
          if (rv < this.minVal || rv > this.maxVal) continue;
          if (!hasTick) {
            ctx.strokeStyle = this.curveColor;
            ctx.lineWidth = 1;
            ctx.beginPath();
            hasTick = true;
          }
          const rx = plotX + clamp((rv - this.minVal) / span, 0, 1) * plotW;
          ctx.moveTo(rx, plotY + plotH);
          ctx.lineTo(rx, plotY + plotH - 6);
        }
        if (hasTick) {
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }
}

export class StackedAreaSeries extends Node {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StackedAreaSeries constructor requires an options object');
    }
    const o = opts ?? {};
    super({ idPrefix: 'stacked_area', isTimeDependent: true, ...o });
    this.isTimeDependent = o.isTimeDependent !== undefined ? Boolean(o.isTimeDependent) : true;

    const width = o.width ?? 520;
    const height = o.height ?? 320;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`StackedAreaSeries width must be > 0, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`StackedAreaSeries height must be > 0, got ${height}`);
    }
    this.width = width;
    this.height = height;

    const fps = o.fps ?? o.source?.trace?.fps ?? o.source?.fps ?? LAYOUT.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
      throw new RangeError(`StackedAreaSeries fps must be > 0, got ${fps}`);
    }
    this.fps = fps;
    this._explicitFps = o.fps !== undefined && o.fps !== null;

    const rawDuration = o.durationInFrames
      ?? o.source?.trace?.frameCount
      ?? o.source?.frameCount
      ?? o.source?.durationInFrames
      ?? (Array.isArray(o.series) && o.series.length > 0 ? o.series.length : 300);
    if (typeof rawDuration !== 'number' || !Number.isInteger(rawDuration) || rawDuration < 1) {
      throw new RangeError(`StackedAreaSeries durationInFrames must be an integer >= 1, got ${rawDuration}`);
    }
    this.durationInFrames = rawDuration;
    this._explicitDuration = o.durationInFrames !== undefined && o.durationInFrames !== null;

    if (o.series !== undefined && o.series !== null && !Array.isArray(o.series)) {
      throw new TypeError('StackedAreaSeries series must be an array');
    }
    validateDataBinding(o, 'getStateCountsAtFrame');
    this._source = o.source ?? null;
    this.dataFn = o.dataFn ?? null;
    this.series = Array.isArray(o.series) ? o.series : null;
    this.normalize = Boolean(o.normalize ?? true);

    const rawLabels = o.labels ?? o.seriesLabels ?? o.source?.stateLabels ?? [];
    if (rawLabels !== undefined && rawLabels !== null && !Array.isArray(rawLabels)) {
      throw new TypeError('StackedAreaSeries labels must be an array');
    }
    this._labels = Object.freeze(Array.isArray(rawLabels) ? rawLabels.map((l) => normalizeNfc(l)) : []);
    Object.defineProperty(this, 'labels', {
      enumerable: true,
      configurable: true,
      get() {
        return this._labels;
      },
      set(val) {
        if (!Array.isArray(val)) {
          throw new TypeError('StackedAreaSeries labels must be an array');
        }
        this._labels = Object.freeze(val.map((l) => normalizeNfc(l)));
      },
    });

    const normalizeColors = (raw) => {
      if (raw !== undefined && raw !== null && !Array.isArray(raw)) {
        throw new TypeError('StackedAreaSeries colors must be an array');
      }
      return Object.freeze(
        Array.isArray(raw) && raw.length > 0
          ? raw.map((c) => (typeof c === 'string' ? normalizeNfc(c) : c))
          : [...DEFAULT_SERIES_COLORS],
      );
    };
    this._colors = normalizeColors(o.colors);
    Object.defineProperty(this, 'colors', {
      enumerable: true,
      configurable: true,
      get() {
        return this._colors;
      },
      set(val) {
        this._colors = normalizeColors(val);
      },
    });

    this.showGrid = Boolean(o.showGrid ?? true);
    this.showBorder = Boolean(o.showBorder ?? true);
    this.showTicks = Boolean(o.showTicks ?? true);
    this.showPlayhead = Boolean(o.showPlayhead ?? true);
    this.showLegend = Boolean(o.showLegend ?? true);
    const rawAreaOpacity = o.areaOpacity ?? 0.72;
    if (typeof rawAreaOpacity !== 'number' || !Number.isFinite(rawAreaOpacity) || rawAreaOpacity < 0) {
      throw new RangeError(`StackedAreaSeries areaOpacity must be a finite number >= 0, got ${rawAreaOpacity}`);
    }
    this.areaOpacity = clamp(rawAreaOpacity, 0.05, 1);

    this.bgColor = o.bgColor ?? PALETTE.bgElevated;
    this.borderColor = o.borderColor ?? PALETTE.inkFaint;
    this.gridColor = o.gridColor ?? 'rgba(39, 39, 42, 0.55)';
    this.axisColor = o.axisColor ?? PALETTE.inkMuted;
    this.labelColor = o.labelColor ?? PALETTE.inkMuted;
    this.playheadColor = o.playheadColor ?? PALETTE.inkPure;

    defineNormalizedTextProps(this, o);
    this.fontFamily = resolveFontFamily(o.fontFamily ?? 'mono', TYPOGRAPHY.mono);
    this.labelFontFamily = resolveFontFamily(o.labelFontFamily ?? 'sans', TYPOGRAPHY.sans);
    const fontSize = o.fontSize ?? 12;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`StackedAreaSeries fontSize must be > 0, got ${fontSize}`);
    }
    this.fontSize = fontSize;
  }

  get source() {
    return this._source;
  }

  set source(v) {
    validateDataBinding({ source: v ?? null }, 'getStateCountsAtFrame');
    this._source = v ?? null;
  }

  getLocalBounds() {
    return {
      x: normZero(-this.width * 0.5),
      y: normZero(-this.height * 0.5),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  _readFrameCounts(f, fpsOverride = null) {
    const effFps = fpsOverride ?? resolveChartFps(this, null);
    const t = f / effFps;
    let raw = null;
    if (typeof this.dataFn === 'function') {
      raw = this.dataFn(f, t);
    } else if (isUnbakedSimSource(this._source)) {
      return [];
    } else if (this._source && typeof this._source.getStateCountsAtFrame === 'function') {
      const sourceFps = this._source.trace?.fps ?? this._source.fps ?? null;
      const sourceFrame = (sourceFps && Number.isFinite(t)) ? Math.max(0, Math.round(t * sourceFps)) : f;
      raw = this._source.getStateCountsAtFrame(sourceFrame);
    } else if (this._source && (isDirectSimTrace(this._source) || (this._source.trace && typeof this._source.trace.sampleAtFrame === 'function'))) {
      const tr = isDirectSimTrace(this._source) ? this._source : this._source.trace;
      const sourceFrame = (tr.fps && Number.isFinite(t)) ? Math.max(0, Math.round(t * tr.fps)) : f;
      const readout = tr.sampleAtFrame(sourceFrame, { view: true });
      if (readout.metaValues && tr.metaStride >= 1) {
        let maxSt = Math.max(0, this.labels.length - 1);
        for (let i = 0; i < tr.entityCount; i++) {
          const st = readout.metaValues[i * tr.metaStride];
          if (st > maxSt) maxSt = st;
        }
        const counts = new Array(maxSt + 1).fill(0);
        for (let i = 0; i < tr.entityCount; i++) {
          const st = readout.metaValues[i * tr.metaStride];
          if (st >= 0) counts[st]++;
        }
        return counts;
      }
    } else if (this.series && this.series.length > 0) {
      raw = this.series[clamp(f, 0, this.series.length - 1)];
    }

    if (Array.isArray(raw)) {
      return raw.map((v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0));
    }
    if (raw && typeof raw === 'object') {
      const arr = Array.isArray(raw.counts)
        ? raw.counts
        : Array.isArray(raw.ratios)
          ? raw.ratios
          : Array.isArray(raw.values)
            ? raw.values
            : [];
      return arr.map((v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0));
    }
    return [];
  }

  evaluateAtFrame(frame = 0, opts = {}) {
    const effFps = opts.fpsOverride ?? resolveChartFps(this, null);
    const effDuration = opts.durationOverride ?? resolveChartDuration(this, effFps) ?? this.durationInFrames;
    const fCursor = clamp(
      Number.isFinite(frame) ? Math.round(frame) : 0,
      0,
      effDuration - 1,
    );
    const maxSamples = Math.max(2, Math.floor(opts.maxSamples ?? 180));
    const step = fCursor > maxSamples ? Math.ceil(fCursor / maxSamples) : 1;

    const sampleFrames = [];
    for (let f = 0; f <= fCursor; f += step) {
      sampleFrames.push(f);
    }
    if (sampleFrames[sampleFrames.length - 1] !== fCursor) {
      sampleFrames.push(fCursor);
    }

    const rawSeries = sampleFrames.map((f) => this._readFrameCounts(f, effFps));
    const seriesCount = rawSeries.reduce((acc, row) => Math.max(acc, row.length), this.labels.length);

    const cumulativeBands = Array.from({ length: seriesCount }, () => new Array(sampleFrames.length));
    const totals = new Array(sampleFrames.length).fill(0);
    let maxTotal = 0;

    for (let i = 0; i < sampleFrames.length; i++) {
      const row = rawSeries[i];
      let tot = 0;
      for (let s = 0; s < seriesCount; s++) {
        tot += row[s] ?? 0;
      }
      totals[i] = tot;
      if (tot > maxTotal) maxTotal = tot;

      let acc = 0;
      for (let s = 0; s < seriesCount; s++) {
        const rawVal = row[s] ?? 0;
        const val = this.normalize ? (tot > 0 ? rawVal / tot : 0) : rawVal;
        const y0 = acc;
        acc += val;
        cumulativeBands[s][i] = { frame: sampleFrames[i], y0, y1: acc, value: val };
      }
    }

    const lastRow = rawSeries[rawSeries.length - 1] ?? [];
    const lastTot = totals[totals.length - 1] ?? 0;
    const currentCounts = new Array(seriesCount);
    const currentRatios = new Array(seriesCount);
    for (let s = 0; s < seriesCount; s++) {
      const v = lastRow[s] ?? 0;
      currentCounts[s] = v;
      currentRatios[s] = lastTot > 0 ? v / lastTot : 0;
    }

    const labels = new Array(seriesCount);
    for (let s = 0; s < seriesCount; s++) {
      labels[s] = normalizeNfc(this.labels[s] ?? `Series ${s + 1}`);
    }

    return {
      frame: fCursor,
      time: fCursor / effFps,
      cursorRatio: effDuration > 1 ? fCursor / (effDuration - 1) : 1,
      durationInFrames: effDuration,
      sampleFrames,
      seriesCount,
      labels,
      cumulativeBands,
      totals,
      maxTotal: this.normalize ? 1 : Math.max(1, maxTotal),
      currentCounts,
      currentRatios,
    };
  }

  getAuditSubBounds(frame = 0) {
    const data = this.evaluateAtFrame(frame);
    const padLeft = 56;
    const padRight = 24;
    const padTop = 36;
    const padBottom = 42;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const plotX = -halfW + padLeft;
    const plotY = -halfH + padTop;
    const plotW = Math.max(20, this.width - padLeft - padRight);
    const plotH = Math.max(20, this.height - padTop - padBottom);
    const m = this.getWorldMatrix();

    const p1 = transformPoint(m, plotX, plotY);
    const p2 = transformPoint(m, plotX + plotW * data.cursorRatio, plotY);
    const p3 = transformPoint(m, plotX + plotW * data.cursorRatio, plotY + plotH);
    const p4 = transformPoint(m, plotX, plotY + plotH);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

    return [
      {
        id: `${this.id}_area`,
        frame: data.frame,
        seriesCount: data.seriesCount,
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(1, maxX - minX)),
        height: normZero(Math.max(1, maxY - minY)),
      },
    ];
  }

  draw(ctx, t = 0, stage = null) {
    const { frame, fps, durationInFrames } = resolveChartFrame(this, t, stage);
    const effDuration = durationInFrames ?? this.durationInFrames;
    const data = this.evaluateAtFrame(frame, { fpsOverride: fps, durationOverride: effDuration });
    const maxSec = (effDuration - 1) / fps;

    ctx.save();
    const { plotX, plotY, plotW, plotH } = drawChartFrame(ctx, this, {
      xMin: 0,
      xMax: Math.max(1 / fps, maxSec),
      yMax: data.maxTotal,
      yFormatter: this.normalize ? (v) => `${Math.round(v * 100)}%` : formatTickNumber,
      xFormatter: (v) => `${formatTickNumber(v)}s`,
    });

    const denomFrames = Math.max(1, effDuration - 1);
    const yCeil = Math.max(1e-6, data.maxTotal);

    if (data.seriesCount > 0 && data.sampleFrames.length >= 1) {
      for (let s = 0; s < data.seriesCount; s++) {
        const band = data.cumulativeBands[s];
        const color = this.colors[s % this.colors.length] ?? PALETTE.ink;

        ctx.save();
        ctx.globalAlpha *= this.areaOpacity;
        ctx.fillStyle = color;
        ctx.beginPath();

        if (band.length === 1) {
          const x0 = plotX;
          const x1 = plotX + Math.max(2, plotW * (1 / denomFrames));
          const yTop = plotY + plotH - clamp(band[0].y1 / yCeil, 0, 1) * plotH;
          const yBot = plotY + plotH - clamp(band[0].y0 / yCeil, 0, 1) * plotH;
          ctx.rect(x0, yTop, x1 - x0, Math.max(0, yBot - yTop));
        } else {
          for (let i = 0; i < band.length; i++) {
            const px = plotX + (band[i].frame / denomFrames) * plotW;
            const pyTop = plotY + plotH - clamp(band[i].y1 / yCeil, 0, 1) * plotH;
            if (i === 0) ctx.moveTo(px, pyTop);
            else ctx.lineTo(px, pyTop);
          }
          for (let i = band.length - 1; i >= 0; i--) {
            const px = plotX + (band[i].frame / denomFrames) * plotW;
            const pyBot = plotY + plotH - clamp(band[i].y0 / yCeil, 0, 1) * plotH;
            ctx.lineTo(px, pyBot);
          }
          ctx.closePath();
        }
        ctx.fill();
        ctx.restore();
      }
    }

    if (this.showPlayhead) {
      const px = plotX + data.cursorRatio * plotW;
      ctx.strokeStyle = this.playheadColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, plotY);
      ctx.lineTo(px, plotY + plotH);
      ctx.stroke();
    }

    if (this.showLegend && data.labels.length > 0 && typeof ctx.fillText === 'function') {
      ctx.font = `500 ${Math.max(10, this.fontSize - 1)}px ${this.labelFontFamily}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let lx = plotX + 8;
      const ly = plotY + 12;
      for (let s = 0; s < data.labels.length; s++) {
        const color = this.colors[s % this.colors.length] ?? PALETTE.ink;
        ctx.fillStyle = color;
        ctx.fillRect(lx, ly - 4, 8, 8);
        ctx.fillStyle = PALETTE.ink;
        const lbl = data.labels[s];
        ctx.fillText(lbl, lx + 12, ly);
        lx += 24 + lbl.length * 7;
        if (lx > plotX + plotW - 40) break;
      }
    }

    ctx.restore();
  }
}

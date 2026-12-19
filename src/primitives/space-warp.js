/**
 * Space-Warp & Trajectory Tracing Primitives: TracedPath, GridWarp, applyPointwiseFunction
 * - 100% browser-safe pure ESM (zero static node:* imports)
 * - Fixed-step canonical time sampling [startTime, t] for 100% seek invariance
 * - Non-finite / singular point guards break subpaths cleanly instead of emitting NaN
 */

import { Node, deepClone } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';

function extractXY(pt) {
  if (pt == null) return null;
  if (Array.isArray(pt)) {
    const x = pt[0];
    const y = pt[1];
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  if (typeof pt === 'object') {
    const x = pt.x;
    const y = pt.y;
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  return null;
}

/**
 * Pure helper warping 2D points (x, y) smoothly toward fn(x, y, alpha)
 * (`lerp(p, fn(p), alpha)`). Non-finite or null outputs emit `null` subpath breaks.
 */
export function applyPointwiseFunction(points, fn, alpha = 1) {
  if (!Array.isArray(points)) {
    throw new TypeError('applyPointwiseFunction requires an array of points');
  }
  if (typeof fn !== 'function') {
    throw new TypeError('applyPointwiseFunction requires a mapping function fn(x, y, alpha)');
  }
  if (typeof alpha !== 'number' || !Number.isFinite(alpha)) {
    throw new RangeError(`applyPointwiseFunction alpha must be finite, got ${alpha}`);
  }

  const out = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const base = extractXY(points[i]);
    if (!base) {
      out[i] = null;
      continue;
    }
    const mapped = extractXY(fn(base.x, base.y, alpha));
    if (!mapped) {
      out[i] = null;
      continue;
    }
    const wx = lerp(base.x, mapped.x, alpha);
    const wy = lerp(base.y, mapped.y, alpha);
    out[i] = Number.isFinite(wx) && Number.isFinite(wy) ? { x: wx, y: wy } : null;
  }
  return out;
}

function snapshotTimelineState(timeline) {
  const saved = [];
  const signalSaved = [];
  const redrawSaved = [];
  const seen = new Set();
  const saveObj = (obj) => {
    if (!obj || typeof obj !== 'object' || seen.has(obj)) return;
    seen.add(obj);
    if (typeof obj.peek === 'function' && Object.hasOwn(obj, '_value')) {
      const sv = obj._value;
      signalSaved.push([obj, typeof sv === 'object' && sv !== null ? deepClone(sv) : sv]);
    }
    if (typeof obj._captureRedrawSnapshot === 'function') {
      redrawSaved.push([obj, obj._captureRedrawSnapshot()]);
    }
    const props = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('_') || k === 'parent' || k === 'children' || k === 'meta' || typeof v === 'function') continue;
      if (k === 'value' && obj._valueSignal != null) continue;
      const c = deepClone(v);
      if (c !== undefined || v === undefined) props[k] = c;
    }
    saved.push([obj, props]);
    if (Array.isArray(obj.children)) {
      for (const child of obj.children) saveObj(child);
    }
  };
  for (const r of timeline._rootNodes || []) saveObj(r);
  for (const c of timeline._cameras || []) saveObj(c);
  for (const t of timeline._targets || []) saveObj(t);
  return { saved, signalSaved, redrawSaved };
}

function restoreTimelineState(snapshot) {
  for (const [obj, val] of snapshot.signalSaved) {
    obj._value = typeof val === 'object' && val !== null ? deepClone(val) : val;
  }
  for (const [obj, redrawSnap] of snapshot.redrawSaved) {
    if (typeof obj._restoreRedrawSnapshot === 'function') {
      obj._restoreRedrawSnapshot(redrawSnap);
    }
  }
  for (const [obj, props] of snapshot.saved) {
    for (const [k, v] of Object.entries(props)) {
      obj[k] = typeof v === 'object' && v !== null ? deepClone(v) : v;
    }
  }
}

export class TracedPath extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const samplePointFn = safeOpts.samplePointFn ?? safeOpts.fn ?? safeOpts.traceFn ?? null;
    const target = safeOpts.target ?? safeOpts.targetNode ?? null;

    if (samplePointFn !== null && typeof samplePointFn !== 'function') {
      throw new TypeError('TracedPath samplePointFn must be a function');
    }
    if (!samplePointFn && !target) {
      throw new TypeError('TracedPath requires either samplePointFn or target');
    }

    const startTime = safeOpts.startTime ?? 0;
    if (typeof startTime !== 'number' || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`TracedPath startTime must be a finite number >= 0, got ${startTime}`);
    }

    const sampleFps = safeOpts.sampleFps ?? 60;
    if (typeof sampleFps !== 'number' || !Number.isFinite(sampleFps) || sampleFps <= 0) {
      throw new RangeError(`TracedPath sampleFps must be a positive finite number, got ${sampleFps}`);
    }

    const rawMaxPoints = safeOpts.maxPoints ?? safeOpts.samples ?? 360;
    if (typeof rawMaxPoints !== 'number' || !Number.isFinite(rawMaxPoints) || rawMaxPoints < 2) {
      throw new RangeError(`TracedPath maxPoints/samples must be >= 2, got ${rawMaxPoints}`);
    }

    const tailDuration = safeOpts.tailDuration ?? null;
    if (tailDuration !== null && (typeof tailDuration !== 'number' || !Number.isFinite(tailDuration) || tailDuration <= 0)) {
      throw new RangeError(`TracedPath tailDuration must be null or > 0, got ${tailDuration}`);
    }

    const strokeWidth = safeOpts.strokeWidth ?? 3;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth < 0) {
      throw new RangeError(`TracedPath strokeWidth must be >= 0, got ${strokeWidth}`);
    }

    super({
      idPrefix: 'traced_path',
      ...safeOpts,
      isTimeDependent: safeOpts.isTimeDependent ?? true,
    });

    this.samplePointFn = samplePointFn;
    this.target = target;
    this.timeline = safeOpts.timeline ?? null;
    this.useWorldPosition = Boolean(safeOpts.useWorldPosition ?? true);

    this.startTime = startTime;
    this.sampleFps = sampleFps;
    this.maxPoints = Math.floor(rawMaxPoints);
    this.tailDuration = tailDuration;
    this.fadeTail = Boolean(safeOpts.fadeTail ?? true);
    this.taper = Boolean(safeOpts.taper ?? false);
    this.minWidthRatio = clamp(Number(safeOpts.minWidthRatio ?? 0.15) || 0.15, 0.01, 1);
    this.jumpThreshold = safeOpts.jumpThreshold ?? Infinity;

    this.stroke = safeOpts.stroke ?? PALETTE.accentSlate;
    this.strokeWidth = strokeWidth;
    this.lineCap = safeOpts.lineCap ?? 'round';
    this.lineJoin = safeOpts.lineJoin ?? 'round';

    this._lastTime = safeOpts.initialTime ?? this.startTime;
    this._sampling = false;
  }

  _buildTimestamps(tEval) {
    if (!Number.isFinite(tEval) || tEval < this.startTime) {
      return [];
    }
    const dt = 1 / this.sampleFps;
    const windowStart = this.tailDuration != null
      ? Math.max(this.startTime, tEval - this.tailDuration)
      : this.startTime;

    const times = [];
    const kStart = Math.max(0, Math.ceil((windowStart - this.startTime - 1e-9) / dt));
    const kMaxApprox = Math.floor((tEval - this.startTime) / dt);
    const kMin = Math.max(kStart, kMaxApprox - this.maxPoints - 2);
    if (kMin === kStart) {
      const firstGridT = this.startTime + kStart * dt;
      if (windowStart < firstGridT - 1e-9) {
        times.push(windowStart);
      }
    }

    for (let k = kMin; ; k++) {
      const tk = this.startTime + k * dt;
      if (tk >= tEval - 1e-9) break;
      times.push(tk);
    }

    if (times.length === 0 || Math.abs(times[times.length - 1] - tEval) > 1e-9) {
      times.push(tEval);
    }

    if (times.length > this.maxPoints) {
      return times.slice(times.length - this.maxPoints);
    }
    return times;
  }

  sampleAt(t = this._lastTime) {
    const tEval = Number.isFinite(t) ? t : this._lastTime;
    const times = this._buildTimestamps(tEval);
    if (times.length === 0) return [];

    const pts = new Array(times.length);

    if (this.samplePointFn) {
      for (let i = 0; i < times.length; i++) {
        pts[i] = extractXY(this.samplePointFn(times[i]));
      }
    } else if (this.target && this.timeline && typeof this.timeline._evaluateOpsAt === 'function') {
      if (this._sampling) return [];
      this._sampling = true;
      let saved = null;
      try {
        if (!this.timeline._baked && typeof this.timeline.bake === 'function') {
          this.timeline.bake();
        }
        saved = snapshotTimelineState(this.timeline);
        for (let i = 0; i < times.length; i++) {
          this.timeline._evaluateOpsAt(times[i]);
          const pos = this.useWorldPosition && typeof this.target.getWorldPosition === 'function'
            ? this.target.getWorldPosition()
            : { x: this.target.x, y: this.target.y };
          pts[i] = extractXY(pos);
        }
      } finally {
        if (saved) restoreTimelineState(saved);
        this._sampling = false;
      }
    } else if (this.target) {
      const pos = this.useWorldPosition && typeof this.target.getWorldPosition === 'function'
        ? this.target.getWorldPosition()
        : { x: this.target.x, y: this.target.y };
      const valid = extractXY(pos);
      for (let i = 0; i < times.length; i++) {
        pts[i] = valid ? { x: valid.x, y: valid.y } : null;
      }
    }

    if (Number.isFinite(this.jumpThreshold) && this.jumpThreshold > 0) {
      const broken = [];
      let prev = null;
      for (const p of pts) {
        if (!p) {
          broken.push(null);
          prev = null;
          continue;
        }
        if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) > this.jumpThreshold) {
          broken.push(null);
        }
        broken.push(p);
        prev = p;
      }
      return broken;
    }

    return pts;
  }

  getPoints(t = this._lastTime) {
    return this.sampleAt(t);
  }

  getLocalBounds({ t = this._lastTime, includeStroke = false } = {}) {
    const pts = this.sampleAt(t);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const p of pts) {
      if (!p) continue;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    const pad = includeStroke && this.stroke ? this.strokeWidth * 0.5 : 0;
    return {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(0, maxX - minX) + pad * 2,
      height: Math.max(0, maxY - minY) + pad * 2,
    };
  }

  draw(ctx, t) {
    if (typeof t === 'number' && Number.isFinite(t)) {
      this._lastTime = t;
    }
    if (!this.stroke || this.strokeWidth <= 0) return;

    const pts = this.sampleAt(this._lastTime);
    const total = pts.length;
    if (total < 2) return;

    ctx.save();
    ctx.strokeStyle = this.stroke;
    ctx.lineCap = this.lineCap;
    ctx.lineJoin = this.lineJoin;

    if (!this.fadeTail && !this.taper) {
      ctx.lineWidth = this.strokeWidth;
      ctx.beginPath();
      let drawing = false;
      for (let i = 0; i < total; i++) {
        const p = pts[i];
        if (!p) {
          drawing = false;
          continue;
        }
        if (!drawing) {
          ctx.moveTo(p.x, p.y);
          drawing = true;
        } else {
          ctx.lineTo(p.x, p.y);
        }
      }
      ctx.stroke();
      ctx.restore();
      return;
    }

    const baseAlpha = ctx.globalAlpha;
    const denom = Math.max(1, total - 1);
    for (let i = 0; i < total - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!a || !b) continue;
      const u = (i + 1) / denom;
      ctx.globalAlpha = this.fadeTail ? baseAlpha * clamp(u, 0.05, 1) : baseAlpha;
      ctx.lineWidth = this.taper
        ? lerp(this.strokeWidth * this.minWidthRatio, this.strokeWidth, u)
        : this.strokeWidth;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new TracedPath({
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
      isTimeDependent: this.isTimeDependent,
      samplePointFn: this.samplePointFn,
      target: this.target,
      timeline: this.timeline,
      useWorldPosition: this.useWorldPosition,
      startTime: this.startTime,
      sampleFps: this.sampleFps,
      maxPoints: this.maxPoints,
      tailDuration: this.tailDuration,
      fadeTail: this.fadeTail,
      taper: this.taper,
      minWidthRatio: this.minWidthRatio,
      jumpThreshold: this.jumpThreshold,
      stroke: this.stroke && typeof this.stroke === 'object' ? deepClone(this.stroke) : this.stroke,
      strokeWidth: this.strokeWidth,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      initialTime: this._lastTime,
    });
    return this._finalizeCopy(cloned, safeOpts);
  }
}

export class GridWarp extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};

    const width = safeOpts.width ?? 800;
    const height = safeOpts.height ?? 600;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`GridWarp width must be a positive finite number, got ${width}`);
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`GridWarp height must be a positive finite number, got ${height}`);
    }

    const xRange = safeOpts.xRange ? [...safeOpts.xRange] : [-4, 4];
    const yRange = safeOpts.yRange ? [...safeOpts.yRange] : [-3, 3];
    if (!Array.isArray(xRange) || xRange.length < 2 || !Number.isFinite(xRange[0]) || !Number.isFinite(xRange[1]) || xRange[1] <= xRange[0]) {
      throw new RangeError(`GridWarp xRange invalid: [${xRange?.[0]}, ${xRange?.[1]}]`);
    }
    if (!Array.isArray(yRange) || yRange.length < 2 || !Number.isFinite(yRange[0]) || !Number.isFinite(yRange[1]) || yRange[1] <= yRange[0]) {
      throw new RangeError(`GridWarp yRange invalid: [${yRange?.[0]}, ${yRange?.[1]}]`);
    }

    const cols = safeOpts.cols ?? 8;
    const rows = safeOpts.rows ?? 6;
    if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 1) {
      throw new RangeError(`GridWarp cols must be an integer >= 1, got ${cols}`);
    }
    if (typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1) {
      throw new RangeError(`GridWarp rows must be an integer >= 1, got ${rows}`);
    }

    const subdivisions = safeOpts.subdivisions ?? safeOpts.samples ?? 16;
    if (typeof subdivisions !== 'number' || !Number.isFinite(subdivisions) || Math.floor(subdivisions) < 2) {
      throw new RangeError(`GridWarp subdivisions/samples must be >= 2, got ${subdivisions}`);
    }

    const warpFn = safeOpts.warpFn ?? ((x, y) => ({ x, y }));
    if (typeof warpFn !== 'function') {
      throw new TypeError('GridWarp warpFn must be a function');
    }

    const progress = safeOpts.progress ?? 1;
    if (typeof progress !== 'number' || !Number.isFinite(progress)) {
      throw new RangeError(`GridWarp progress must be finite, got ${progress}`);
    }

    super({
      idPrefix: 'grid_warp',
      ...safeOpts,
    });

    this.width = width;
    this.height = height;
    this.xRange = xRange;
    this.yRange = yRange;
    this.cols = cols;
    this.rows = rows;
    this.subdivisions = Math.floor(subdivisions);
    this.warpFn = warpFn;
    this.progress = progress;

    this.gridColor = safeOpts.gridColor ?? PALETTE.inkFaint;
    this.accentColor = safeOpts.accentColor ?? PALETTE.accentSlate;
    this.strokeWidth = safeOpts.strokeWidth ?? 1.5;
    this.accentWidth = safeOpts.accentWidth ?? 2.25;
    this.showAxes = Boolean(safeOpts.showAxes ?? true);
  }

  c2p(x, y) {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const nx = (x - xMin) / (xMax - xMin);
    const ny = (y - yMin) / (yMax - yMin);
    return {
      x: (nx - 0.5) * this.width,
      y: (0.5 - ny) * this.height,
    };
  }

  getWarpedPolylines() {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const lines = [];

    // Vertical grid lines (constant x)
    for (let c = 0; c <= this.cols; c++) {
      const mx = lerp(xMin, xMax, c / this.cols);
      const rawPts = new Array(this.subdivisions + 1);
      for (let s = 0; s <= this.subdivisions; s++) {
        rawPts[s] = { x: mx, y: lerp(yMin, yMax, s / this.subdivisions) };
      }
      const warpedMath = applyPointwiseFunction(rawPts, this.warpFn, this.progress);
      const pixelPts = warpedMath.map((p) => (p ? this.c2p(p.x, p.y) : null));
      lines.push({
        isAxis: this.showAxes && Math.abs(mx) < 1e-9,
        points: pixelPts,
      });
    }

    // Horizontal grid lines (constant y)
    for (let r = 0; r <= this.rows; r++) {
      const my = lerp(yMin, yMax, r / this.rows);
      const rawPts = new Array(this.subdivisions + 1);
      for (let s = 0; s <= this.subdivisions; s++) {
        rawPts[s] = { x: lerp(xMin, xMax, s / this.subdivisions), y: my };
      }
      const warpedMath = applyPointwiseFunction(rawPts, this.warpFn, this.progress);
      const pixelPts = warpedMath.map((p) => (p ? this.c2p(p.x, p.y) : null));
      lines.push({
        isAxis: this.showAxes && Math.abs(my) < 1e-9,
        points: pixelPts,
      });
    }

    return lines;
  }

  getLocalBounds() {
    const lines = this.getWarpedPolylines();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const line of lines) {
      for (const p of line.points) {
        if (!p) continue;
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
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

  draw(ctx) {
    const lines = this.getWarpedPolylines();
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawPass = (isAxisPass) => {
      ctx.strokeStyle = isAxisPass ? this.accentColor : this.gridColor;
      ctx.lineWidth = isAxisPass ? this.accentWidth : this.strokeWidth;
      ctx.beginPath();
      let hasSegs = false;
      for (const line of lines) {
        if (line.isAxis !== isAxisPass) continue;
        let drawing = false;
        for (const p of line.points) {
          if (!p) {
            drawing = false;
            continue;
          }
          if (!drawing) {
            ctx.moveTo(p.x, p.y);
            drawing = true;
          } else {
            ctx.lineTo(p.x, p.y);
            hasSegs = true;
          }
        }
      }
      if (hasSegs) ctx.stroke();
    };

    drawPass(false);
    drawPass(true);
    ctx.restore();
  }
}

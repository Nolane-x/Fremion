/**
 * Wave 3 Technology & Computer Science Primitive: SystemArchitecture
 * - Modes: 'architecture' (packet-flow graphs), 'fsm' (finite-state machines + teardrop self-loops),
 *   'tape' (JetBrains Mono memory/Turing tape with continuous head kinematics), 'big-o' (Axes complexity curves)
 * - Pure-JS cubic Bézier math (buildConnectorCubic, evaluatePacketPulse via cubicPointAt/splitCubicAt/cubicBounds)
 *   with zero DOM path measurement calls
 * - Deterministic integer-frame evaluation, NFC Unicode normalization, bundled offline font stacks, Obsidian palette
 */

import { Node, normalizeClipRect } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, resolveEasing } from '../core/easing.js';
import {
  cubicPointAt,
  cubicTangentAt,
  splitCubicAt,
  cubicBounds,
} from './vector-path.js';
import { Axes } from './axes.js';
import { normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';
import { resolveFoleyPreset } from '../audio/foley.js';

export const SYSTEM_ARCH_MODES = Object.freeze([
  'architecture',
  'fsm',
  'tape',
  'big-o',
]);

export const BIG_O_FUNCTIONS = Object.freeze({
  'O(1)': () => 1,
  'O(log n)': (n) => (n > 0 ? Math.log2(n) : NaN),
  'O(n)': (n) => n,
  'O(n log n)': (n) => (n > 0 ? n * Math.log2(n) : NaN),
  'O(n^2)': (n) => n * n,
  'O(2^n)': (n) => {
    if (Number.isNaN(n)) return NaN;
    return n <= 1023 ? Math.pow(2, n) : Infinity;
  },
  'O(n!)': (n) => {
    if (Number.isNaN(n) || n < 0 || n === -Infinity) return NaN;
    if (n > 170) return Infinity;
    const k = Math.floor(n);
    let prod = 1;
    for (let i = 2; i <= k; i++) {
      prod *= i;
    }
    return prod;
  },
});

const DEFAULT_CURVE_COLORS = Object.freeze([
  PALETTE.inkDim,
  PALETTE.inkMuted,
  PALETTE.ink,
  PALETTE.inkPure,
  PALETTE.accentSlate,
  PALETTE.accentAmber,
  PALETTE.accentSlate,
]);

function normZero(v) {
  return v === 0 ? 0 : v;
}

function isPointObj(p) {
  return Boolean(p && typeof p === 'object' && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)));
}

function getExitDistance(node, ux, uy) {
  if (node.shape === 'circle' || (node.radius != null && node.width == null && node.height == null)) {
    return Math.max(0, Number(node.radius ?? 44));
  }
  if (node.width != null || node.height != null) {
    const hw = Math.max(0, Number(node.width ?? 164)) * 0.5;
    const hh = Math.max(0, Number(node.height ?? 64)) * 0.5;
    return Math.min(
      hw / Math.max(1e-9, Math.abs(ux)),
      hh / Math.max(1e-9, Math.abs(uy)),
    );
  }
  return 0;
}

/**
 * Build a cubic Bézier connector [P0, C1, C2, P1] between two node specs/points.
 * Supports circle/rect/pill perimeter ray-exit anchoring, quadratic sagitta curvature,
 * and teardrop self-loops when from === to.
 */
export function buildConnectorCubic(fromPt, toPt, opts = {}) {
  if (!fromPt || typeof fromPt !== 'object' || !toPt || typeof toPt !== 'object') {
    throw new TypeError('buildConnectorCubic requires fromPt and toPt objects');
  }
  const ax = Number(fromPt.x ?? 0);
  const ay = Number(fromPt.y ?? 0);
  const bx = Number(toPt.x ?? 0);
  const by = Number(toPt.y ?? 0);
  if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) {
    throw new RangeError('buildConnectorCubic coordinates must be finite');
  }

  const dx = bx - ax;
  const dy = by - ay;
  const L = Math.hypot(dx, dy);
  const isSelfLoop = opts.isSelfLoop === true
    || (fromPt.id != null && toPt.id != null && fromPt.id === toPt.id)
    || L < 1e-6;

  if (isSelfLoop) {
    let R;
    if (fromPt.shape === 'circle') {
      R = Number(fromPt.radius ?? opts.nodeRadius ?? 44);
    } else if (fromPt.width != null || fromPt.height != null) {
      R = Math.max(Number(fromPt.width ?? 164), Number(fromPt.height ?? 64)) * 0.5;
    } else {
      R = Number(opts.nodeRadius ?? fromPt.radius ?? 44);
    }
    if (!Number.isFinite(R) || R < 0) {
      throw new RangeError(`Invalid self-loop node radius: ${R}`);
    }
    const alpha = Number(opts.selfLoopAngle ?? -Math.PI / 2);
    const rLoop = Number(opts.loopRadius ?? 40);
    const dCtrl = R + 2.2 * rLoop;
    return [
      { x: ax + R * Math.cos(alpha - 0.42), y: ay + R * Math.sin(alpha - 0.42) },
      { x: ax + dCtrl * Math.cos(alpha - 0.55), y: ay + dCtrl * Math.sin(alpha - 0.55) },
      { x: ax + dCtrl * Math.cos(alpha + 0.55), y: ay + dCtrl * Math.sin(alpha + 0.55) },
      { x: ax + R * Math.cos(alpha + 0.42), y: ay + R * Math.sin(alpha + 0.42) },
    ];
  }

  const ux = dx / L;
  const uy = dy / L;
  const nx = -uy;
  const ny = ux;

  let dA = getExitDistance(fromPt, ux, uy);
  let dB = getExitDistance(toPt, ux, uy);
  if (dA + dB > L - 2 && L > 2) {
    const s = (L - 2) / (dA + dB);
    dA *= s;
    dB *= s;
  }

  const p0 = { x: ax + dA * ux, y: ay + dA * uy };
  const p1 = { x: bx - dB * ux, y: by - dB * uy };
  const kappa = Number(opts.curvature ?? 0);
  const mid = {
    x: (p0.x + p1.x) * 0.5 + 2 * kappa * nx,
    y: (p0.y + p1.y) * 0.5 + 2 * kappa * ny,
  };
  const c1 = {
    x: p0.x + (2 / 3) * (mid.x - p0.x),
    y: p0.y + (2 / 3) * (mid.y - p0.y),
  };
  const c2 = {
    x: p1.x + (2 / 3) * (mid.x - p1.x),
    y: p1.y + (2 / 3) * (mid.y - p1.y),
  };
  return [p0, c1, c2, p1];
}

/**
 * Evaluate a packet pulse position, tangent, and luminous cubic trail segment
 * purely via cubicPointAt / cubicTangentAt / splitCubicAt.
 * Returns null when the packet is outside its active time window.
 */
export function evaluatePacketPulse(seg, progressOrTime, opts = {}) {
  if (!Array.isArray(seg) || seg.length !== 4 || !seg.every(isPointObj)) {
    throw new TypeError('evaluatePacketPulse requires a 4-point cubic segment');
  }

  const packet = (opts && opts.packet && typeof opts.packet === 'object')
    ? opts.packet
    : (opts && typeof opts === 'object' ? opts : {});

  let u;
  if (packet.progress != null) {
    const p = Number(packet.progress);
    if (!Number.isFinite(p)) {
      throw new RangeError(`evaluatePacketPulse progress must be finite, got ${packet.progress}`);
    }
    u = clamp(p, 0, 1);
  } else if (
    packet.tStart !== undefined
    || packet.duration !== undefined
    || packet.repeat !== undefined
    || packet.period !== undefined
  ) {
    const t = Number(progressOrTime);
    if (!Number.isFinite(t)) {
      throw new RangeError(`evaluatePacketPulse time must be finite, got ${progressOrTime}`);
    }
    const tStart = Number(packet.tStart ?? 0);
    const duration = Number(packet.duration ?? 1.2);
    const period = Number(packet.period ?? 1.6);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new RangeError(`evaluatePacketPulse duration must be > 0, got ${duration}`);
    }
    if (packet.repeat && (!Number.isFinite(period) || period <= 0)) {
      throw new RangeError(`evaluatePacketPulse period must be > 0, got ${period}`);
    }
    if (t < tStart) return null;

    if (packet.repeat) {
      const phase = ((t - tStart) % period) / duration;
      if (phase > 1) return null;
      u = clamp(phase, 0, 1);
    } else {
      const raw = (t - tStart) / duration;
      if (raw < 0 || raw > 1) return null;
      u = clamp(raw, 0, 1);
    }
  } else {
    const p = Number(progressOrTime);
    if (!Number.isFinite(p)) {
      throw new RangeError(`evaluatePacketPulse progress must be finite, got ${progressOrTime}`);
    }
    u = clamp(p, 0, 1);
  }

  const point = cubicPointAt(seg, u);
  const tangent = cubicTangentAt(seg, u);
  const trailLength = clamp(Number(packet.trailLength ?? 0.16), 0, 1);
  const trailStart = Math.max(0, u - trailLength);

  let trailSeg = null;
  if (u > 1e-9 && trailLength > 1e-9) {
    if (trailStart <= 1e-9) {
      trailSeg = splitCubicAt(seg, u)[0];
    } else {
      const [left] = splitCubicAt(seg, u);
      trailSeg = splitCubicAt(left, trailStart / u)[1];
    }
  }

  return {
    u,
    active: true,
    point,
    tangent,
    trailStart,
    trailEnd: u,
    trailSeg,
  };
}

function drawRoundedRectPath(ctx, x, y, w, h, rIn) {
  const r = clamp(rIn, 0, Math.min(w, h) * 0.5);
  const k = 0.5522847498307936;
  const ox = r * k;
  const oy = r * k;
  const x1 = x + w;
  const y1 = y + h;

  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x1 - r, y);
  if (r > 0) ctx.bezierCurveTo(x1 - r + ox, y, x1, y + r - oy, x1, y + r);
  ctx.lineTo(x1, y1 - r);
  if (r > 0) ctx.bezierCurveTo(x1, y1 - r + oy, x1 - r + ox, y1, x1 - r, y1);
  ctx.lineTo(x + r, y1);
  if (r > 0) ctx.bezierCurveTo(x + r - ox, y1, x, y1 - r + oy, x, y1 - r);
  ctx.lineTo(x, y + r);
  if (r > 0) ctx.bezierCurveTo(x, y + r - oy, x + r - ox, y, x + r, y);
  ctx.closePath();
}

function drawCirclePath(ctx, cx, cy, r) {
  ctx.beginPath();
  if (typeof ctx.arc === 'function') {
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    return;
  }
  const k = 0.5522847498307936 * r;
  ctx.moveTo(cx + r, cy);
  ctx.bezierCurveTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r);
  ctx.bezierCurveTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy);
  ctx.bezierCurveTo(cx - r, cy - k, cx - k, cy - r, cx, cy - r);
  ctx.bezierCurveTo(cx + k, cy - r, cx + r, cy - k, cx + r, cy);
  ctx.closePath();
}

function drawTriangleArrowhead(ctx, tipX, tipY, dirX, dirY, len = 11, halfWidth = 5, fillStyle = PALETTE.inkMuted) {
  const bx = tipX - len * dirX;
  const by = tipY - len * dirY;
  const nx = -dirY;
  const ny = dirX;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(bx + halfWidth * nx, by + halfWidth * ny);
  ctx.lineTo(bx - halfWidth * nx, by - halfWidth * ny);
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.fill();
  ctx.restore();
}

function formatTapeAddress(addrVal, format) {
  const n = Math.trunc(addrVal);
  if (format === 'dec') return String(n);
  const absHex = Math.abs(n).toString(16).toUpperCase().padStart(2, '0');
  return n < 0 ? `-0x${absHex}` : `0x${absHex}`;
}

export class SystemArchitecture extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'sys_arch', ...opts });

    this.mode = opts.mode ?? 'architecture';
    if (!SYSTEM_ARCH_MODES.includes(this.mode)) {
      throw new RangeError(`Unknown SystemArchitecture mode: ${this.mode}`);
    }

    this.stroke = opts.stroke ?? PALETTE.inkMuted;
    this.nodeFill = opts.nodeFill ?? PALETTE.bgElevated;
    this.textColor = opts.textColor ?? PALETTE.inkPure;
    this.edgeColor = opts.edgeColor ?? PALETTE.inkMuted;
    this.activeColor = opts.activeColor ?? PALETTE.accentAmber;
    this.pulseColor = opts.pulseColor ?? PALETTE.accentAmber;
    this.secondaryColor = opts.secondaryColor ?? PALETTE.accentSlate;
    this.headColor = opts.headColor ?? PALETTE.accentAmber;

    this.strokeWidth = Number(opts.strokeWidth ?? 2);
    this.edgeWidth = Number(opts.edgeWidth ?? 2);

    const defaultFontKey = this.mode === 'tape' ? 'mono' : 'sans';
    this.fontFamily = resolveFontFamily(opts.fontFamily ?? defaultFontKey);
    this.fontSize = Number(opts.fontSize ?? (this.mode === 'tape' ? 26 : 18));
    this.sublabelFontSize = Number(opts.sublabelFontSize ?? Math.max(12, Math.round(this.fontSize * 0.72)));
    this.edgeLabelFontSize = Number(opts.edgeLabelFontSize ?? Math.max(12, Math.round(this.fontSize * 0.78)));

    this.activeNodeId = opts.activeNodeId != null ? String(opts.activeNodeId) : null;
    this.activeEdgeId = opts.activeEdgeId != null ? String(opts.activeEdgeId) : null;
    this.drawProgress = clamp(Number(opts.drawProgress ?? 1), 0, 1);

    this.nodes = [];
    this.edges = [];
    this.packets = [];

    this.cells = [];
    this.cellWidth = 68;
    this.cellHeight = 68;
    this.showAddresses = true;
    this.addressStart = 0;
    this.addressFormat = 'hex';
    this.headIndex = 0;
    this.headState = 'q0';
    this.headPosition = 'top';

    this.width = 920;
    this.height = 500;
    this.xRange = [1, 16, 3];
    this.yRange = [0, 100, 20];
    this.xLabel = 'n';
    this.yLabel = 'T(n)';
    this.highlightCurve = null;
    this.axes = null;
    this._bigOCurves = [];

    if (this.mode === 'architecture' || this.mode === 'fsm') {
      this._initGraphMode(opts);
    } else if (this.mode === 'tape') {
      this._initTapeMode(opts);
    } else if (this.mode === 'big-o') {
      this._initBigOMode(opts);
    }
  }

  _initGraphMode(opts) {
    const defaultShape = this.mode === 'fsm' ? 'circle' : 'rect';
    if (opts.nodes != null && !Array.isArray(opts.nodes)) {
      throw new TypeError('SystemArchitecture nodes must be an array');
    }
    const rawNodes = opts.nodes ?? [];
    const nodeMap = new Map();

    this.nodes = rawNodes.map((n, i) => {
      if (!n || typeof n !== 'object') {
        throw new TypeError(`SystemArchitecture node at index ${i} must be an object`);
      }
      const id = String(n.id ?? `node_${i}`);
      const shape = n.shape ?? defaultShape;
      if (shape !== 'rect' && shape !== 'circle' && shape !== 'pill') {
        throw new RangeError(`Unknown node shape: ${shape}`);
      }
      const x = Number(n.x ?? 0);
      const y = Number(n.y ?? 0);
      const width = Number(n.width ?? 164);
      const height = Number(n.height ?? 64);
      const radius = Number(n.radius ?? 44);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new RangeError(`Node '${id}' coordinates must be finite`);
      }
      if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0 || !Number.isFinite(radius) || radius <= 0) {
        throw new RangeError(`Node '${id}' dimensions must be positive`);
      }
      const normalized = {
        id,
        label: n.label != null ? normalizeNfc(n.label) : normalizeNfc(id),
        sublabel: n.sublabel != null ? normalizeNfc(n.sublabel) : '',
        x,
        y,
        width,
        height,
        radius,
        shape,
        initial: Boolean(n.initial ?? false),
        accepting: Boolean(n.accepting ?? false),
        active: Boolean(n.active ?? false),
        color: n.color ?? null,
        fill: n.fill ?? null,
        textColor: n.textColor ?? null,
      };
      nodeMap.set(id, normalized);
      return normalized;
    });

    const rawEdges = opts.edges ?? opts.transitions ?? [];
    if (!Array.isArray(rawEdges)) {
      throw new TypeError('SystemArchitecture edges/transitions must be an array');
    }
    const edgeMap = new Map();

    this.edges = rawEdges.map((e, i) => {
      if (!e || typeof e !== 'object') {
        throw new TypeError(`SystemArchitecture edge at index ${i} must be an object`);
      }
      const from = String(e.from ?? '');
      const to = String(e.to ?? '');
      if (!nodeMap.has(from)) {
        throw new Error(`Edge references non-existent 'from' node: ${from}`);
      }
      if (!nodeMap.has(to)) {
        throw new Error(`Edge references non-existent 'to' node: ${to}`);
      }
      const id = String(e.id ?? `edge_${i}`);
      const normalized = {
        id,
        from,
        to,
        label: e.label != null ? normalizeNfc(e.label) : '',
        curvature: Number(e.curvature ?? 0),
        selfLoopAngle: Number(e.selfLoopAngle ?? -Math.PI / 2),
        loopRadius: Number(e.loopRadius ?? 40),
        dashed: Boolean(e.dashed ?? false),
        active: Boolean(e.active ?? false),
        drawProgress: e.drawProgress != null ? clamp(Number(e.drawProgress), 0, 1) : null,
        arrow: e.arrow !== false,
        color: e.color ?? null,
      };
      edgeMap.set(id, normalized);
      return normalized;
    });

    const rawPackets = opts.packets ?? [];
    if (!Array.isArray(rawPackets)) {
      throw new TypeError('SystemArchitecture packets must be an array');
    }
    this.packets = rawPackets.map((p, i) => {
      if (!p || typeof p !== 'object') {
        throw new TypeError(`SystemArchitecture packet at index ${i} must be an object`);
      }
      const edgeId = String(p.edgeId ?? '');
      if (!edgeMap.has(edgeId)) {
        throw new Error(`Packet references non-existent edgeId: ${edgeId}`);
      }
      const duration = Number(p.duration ?? 1.2);
      const period = Number(p.period ?? 1.6);
      const repeat = Boolean(p.repeat ?? false);
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new RangeError(`Packet duration must be > 0, got ${duration}`);
      }
      if ((repeat || p.period != null) && (!Number.isFinite(period) || period <= 0)) {
        throw new RangeError(`Packet period must be > 0, got ${period}`);
      }
      return {
        id: String(p.id ?? `packet_${i}`),
        edgeId,
        progress: p.progress != null ? Number(p.progress) : null,
        tStart: Number(p.tStart ?? 0),
        duration,
        repeat,
        period,
        trailLength: clamp(Number(p.trailLength ?? 0.16), 0, 1),
        radius: Math.max(1, Number(p.radius ?? 5)),
        color: p.color ?? null,
      };
    });
  }

  _initTapeMode(opts) {
    const rawCells = opts.cells ?? ['_', '1', '0', '1', '_'];
    if (!Array.isArray(rawCells)) {
      throw new TypeError('SystemArchitecture tape cells must be an array');
    }
    this.cells = rawCells.map((c) => normalizeNfc(c));
    this.cellWidth = Number(opts.cellWidth ?? 68);
    this.cellHeight = Number(opts.cellHeight ?? 68);
    if (!Number.isFinite(this.cellWidth) || this.cellWidth <= 0 || !Number.isFinite(this.cellHeight) || this.cellHeight <= 0) {
      throw new RangeError(`Tape cellWidth and cellHeight must be positive, got ${this.cellWidth}x${this.cellHeight}`);
    }

    this.showAddresses = Boolean(opts.showAddresses ?? true);
    this.addressStart = Number(opts.addressStart ?? 0);
    if (opts.addressFormat != null && opts.addressFormat !== 'hex' && opts.addressFormat !== 'dec') {
      throw new RangeError(`Unknown addressFormat: ${opts.addressFormat}`);
    }
    this.addressFormat = opts.addressFormat === 'dec' ? 'dec' : 'hex';
    this.headIndex = Number(opts.headIndex ?? 0);
    this.headState = normalizeNfc(opts.headState ?? 'q0');
    if (opts.headPosition != null && opts.headPosition !== 'top' && opts.headPosition !== 'bottom') {
      throw new RangeError(`Unknown headPosition: ${opts.headPosition}`);
    }
    this.headPosition = opts.headPosition === 'bottom' ? 'bottom' : 'top';
  }

  _initBigOMode(opts) {
    this.width = Number(opts.width ?? 920);
    this.height = Number(opts.height ?? 500);
    if (!Number.isFinite(this.width) || this.width <= 0 || !Number.isFinite(this.height) || this.height <= 0) {
      throw new RangeError(`SystemArchitecture dimensions must be positive, got ${this.width}x${this.height}`);
    }

    this.xRange = opts.xRange ? [...opts.xRange] : [1, 16, 3];
    this.yRange = opts.yRange ? [...opts.yRange] : [0, 100, 20];
    this.xLabel = normalizeNfc(opts.xLabel ?? 'n');
    this.yLabel = normalizeNfc(opts.yLabel ?? 'T(n)');
    this.highlightCurve = opts.highlightCurve != null ? normalizeNfc(opts.highlightCurve) : null;

    this.axes = new Axes({
      width: this.width,
      height: this.height,
      xRange: this.xRange,
      yRange: this.yRange,
      xScale: opts.xScale ?? 'linear',
      yScale: opts.yScale ?? 'linear',
      xLabel: this.xLabel,
      yLabel: this.yLabel,
      showGrid: opts.showGrid ?? true,
      tickFormatter: opts.tickFormatter ?? null,
      fontFamily: opts.axesFontFamily ?? 'mono',
      labelFontFamily: opts.labelFontFamily ?? 'sans',
      fontSize: opts.axesFontSize ?? 16,
      clipPlots: true,
    });
    this.add(this.axes);

    const rawCurves = opts.curves ?? ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)', 'O(n^2)'];
    if (!Array.isArray(rawCurves)) {
      throw new TypeError('SystemArchitecture big-o curves must be an array');
    }

    const [yMin, yMax] = this.axes.yRange;
    const ySpan = yMax - yMin;
    const overflowHigh = yMax + Math.max(1, ySpan * 0.5);
    const overflowLow = yMin - Math.max(1, ySpan * 0.5);
    const samples = Math.max(8, Math.floor(opts.samples ?? 320));

    this._bigOCurves = rawCurves.map((entry, idx) => {
      let label;
      let fn;
      let explicitColor = null;
      let strokeWidth = 2.25;

      if (typeof entry === 'string') {
        if (!Object.prototype.hasOwnProperty.call(BIG_O_FUNCTIONS, entry)) {
          throw new Error(`Unknown Big-O curve key: ${entry}`);
        }
        label = normalizeNfc(entry);
        fn = BIG_O_FUNCTIONS[entry];
      } else if (entry && typeof entry === 'object') {
        if (typeof entry.fn !== 'function') {
          throw new TypeError(`Custom Big-O curve at index ${idx} requires a function fn`);
        }
        label = normalizeNfc(entry.label ?? `curve_${idx}`);
        fn = entry.fn;
        explicitColor = entry.color ?? null;
        if (entry.strokeWidth != null) strokeWidth = Number(entry.strokeWidth);
      } else {
        throw new TypeError('Big-O curves must be BIG_O_FUNCTIONS keys or { label, fn } objects');
      }

      const color = explicitColor ?? DEFAULT_CURVE_COLORS[idx % DEFAULT_CURVE_COLORS.length];
      const safeFn = (n) => {
        const val = fn(n);
        if (Number.isNaN(val)) return NaN;
        if (val === Infinity || val > yMax * 4) return overflowHigh;
        if (val === -Infinity || val < yMin - Math.max(1, ySpan * 4)) return overflowLow;
        return val;
      };

      // Build clipped asymptote-safe VectorPath via Axes, then detach so axes.children stays clean
      const path = this.axes.plot(safeFn, {
        samples,
        clip: true,
        asymptoteThreshold: Infinity,
        stroke: color,
        strokeWidth,
      });
      this.axes.remove(path);

      return {
        label,
        fn,
        safeFn,
        path,
        color,
        strokeWidth,
      };
    });
  }

  getNodeById(id) {
    if (id == null) return null;
    const key = String(id);
    return this.nodes.find((n) => n.id === key) ?? null;
  }

  getEdgeSegment(edgeId) {
    if (edgeId == null) return null;
    const key = String(edgeId);
    const edge = this.edges.find((e) => e.id === key);
    if (!edge) return null;
    const fromNode = this.getNodeById(edge.from);
    const toNode = this.getNodeById(edge.to);
    if (!fromNode || !toNode) return null;
    return buildConnectorCubic(fromNode, toNode, {
      curvature: edge.curvature,
      selfLoopAngle: edge.selfLoopAngle,
      loopRadius: edge.loopRadius,
      isSelfLoop: edge.from === edge.to,
    });
  }

  getTapeCellPosition(index) {
    if (this.mode !== 'tape' || this.cells.length === 0) return null;
    const idx = Number(index);
    if (!Number.isFinite(idx) || idx < 0 || idx >= this.cells.length) return null;
    const cx = (idx - (this.cells.length - 1) * 0.5) * this.cellWidth;
    const cy = 0;
    return {
      x: normZero(cx - this.cellWidth * 0.5),
      y: normZero(-this.cellHeight * 0.5),
      width: normZero(this.cellWidth),
      height: normZero(this.cellHeight),
      cx: normZero(cx),
      cy: normZero(cy),
    };
  }

  _getEdgeLabelAnchor(edge, seg) {
    const mid = cubicPointAt(seg, 0.5);
    if (edge.from === edge.to) {
      const a = edge.selfLoopAngle ?? -Math.PI / 2;
      return {
        x: mid.x + Math.cos(a) * 14,
        y: mid.y + Math.sin(a) * 14,
      };
    }
    const tan = cubicTangentAt(seg, 0.5);
    const mag = Math.hypot(tan.x, tan.y);
    if (mag <= 1e-6) return mid;
    const nx = -tan.y / mag;
    const ny = tan.x / mag;
    const sign = edge.curvature < 0 ? -1 : 1;
    return {
      x: mid.x + nx * 14 * sign,
      y: mid.y + ny * 14 * sign,
    };
  }

  getLocalBounds() {
    if (this.mode === 'big-o') {
      const lb = this.axes.getLocalBounds();
      return {
        x: normZero(lb.x),
        y: normZero(lb.y),
        width: normZero(lb.width),
        height: normZero(lb.height),
      };
    }

    if (this.mode === 'tape') {
      if (this.cells.length === 0) {
        return { x: 0, y: 0, width: 0, height: 0 };
      }
      const totalW = this.cells.length * this.cellWidth;
      const headX = (this.headIndex - (this.cells.length - 1) * 0.5) * this.cellWidth;
      const stateLen = segmentGraphemes(this.headState).length;
      const badgeHalfW = Math.max(28, (stateLen * 14 * 0.6) * 0.5 + 10);
      const minX = Math.min(-totalW * 0.5, headX - badgeHalfW);
      const maxX = Math.max(totalW * 0.5, headX + badgeHalfW);
      const minY = -this.cellHeight * 0.5 - (this.headPosition === 'top' ? 44 : (this.showAddresses ? 24 : 0));
      const maxY = this.cellHeight * 0.5 + (this.headPosition === 'bottom' ? 44 : (this.showAddresses ? 24 : 0));
      return {
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(0, maxX - minX)),
        height: normZero(Math.max(0, maxY - minY)),
      };
    }

    // 'architecture' or 'fsm'
    if (this.nodes.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const node of this.nodes) {
      const rx = node.shape === 'circle' ? node.radius : node.width * 0.5;
      const ry = node.shape === 'circle' ? node.radius : node.height * 0.5;
      const left = node.x - rx - (node.initial ? 34 : 0);
      const right = node.x + rx;
      const top = node.y - ry;
      const bottom = node.y + ry;
      if (left < minX) minX = left;
      if (right > maxX) maxX = right;
      if (top < minY) minY = top;
      if (bottom > maxY) maxY = bottom;
    }

    for (const edge of this.edges) {
      const seg = this.getEdgeSegment(edge.id);
      if (!seg) continue;
      const cb = cubicBounds(seg);
      if (cb.minX < minX) minX = cb.minX;
      if (cb.maxX > maxX) maxX = cb.maxX;
      if (cb.minY < minY) minY = cb.minY;
      if (cb.maxY > maxY) maxY = cb.maxY;

      if (edge.label) {
        const anchor = this._getEdgeLabelAnchor(edge, seg);
        const lw = segmentGraphemes(edge.label).length * this.edgeLabelFontSize * 0.6;
        const lh = this.edgeLabelFontSize * 1.2;
        if (anchor.x - lw * 0.5 < minX) minX = anchor.x - lw * 0.5;
        if (anchor.x + lw * 0.5 > maxX) maxX = anchor.x + lw * 0.5;
        if (anchor.y - lh * 0.5 < minY) minY = anchor.y - lh * 0.5;
        if (anchor.y + lh * 0.5 > maxY) maxY = anchor.y + lh * 0.5;
      }
    }

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  attachSfxCues(timeline, opts = {}) {
    if (!timeline || typeof timeline.sfx !== 'function') {
      throw new TypeError('attachSfxCues requires a Timeline instance');
    }
    const easeName = opts.ease ?? 'power3.inOut';
    resolveEasing(easeName);

    let explicitPreset = null;
    if (opts.sfx != null) {
      explicitPreset = resolveFoleyPreset(opts.sfx);
      if (!explicitPreset) {
        throw new Error(`Unknown foley preset: ${opts.sfx}`);
      }
    }

    const baseTime = Math.max(0, Number(opts.at ?? timeline.cursor ?? 0));
    const pitchStep = Number(opts.sfxPitchStep ?? 0.03);
    const gain = Number(opts.gain ?? opts.volume ?? 0.15);

    if (this.mode === 'tape') {
      const steps = Math.max(1, Math.floor(opts.steps ?? Math.max(1, this.cells.length - 1)));
      const stepDuration = Math.max(0.05, Number(opts.stepDuration ?? 0.35));
      for (let i = 0; i < steps; i++) {
        timeline.sfx({ id: explicitPreset ?? 'tick', pitch: 1 + i * pitchStep, gain }, baseTime + i * stepDuration);
      }
      if (opts.animate === true && this.cells.length > 0) {
        const targetIdx = clamp(opts.targetHeadIndex ?? steps, 0, Math.max(0, this.cells.length - 1));
        timeline.to(this, { headIndex: targetIdx }, { at: baseTime, duration: steps * stepDuration, ease: easeName });
      }
    } else if (this.mode === 'architecture' || this.mode === 'fsm') {
      if (this.packets.length > 0) {
        for (const pkt of this.packets) {
          timeline.sfx({ id: explicitPreset ?? 'whoosh', gain }, Math.max(0, baseTime + pkt.tStart));
          timeline.sfx({ id: 'click', gain: gain * 0.85 }, Math.max(0, baseTime + pkt.tStart + pkt.duration));
        }
      } else {
        const count = Math.max(1, Math.min(8, this.edges.length || 1));
        const dur = Math.max(0.1, Number(opts.duration ?? 0.9));
        const defaultCue = this.mode === 'fsm' ? 'click' : 'whoosh';
        for (let i = 0; i < count; i++) {
          timeline.sfx({ id: explicitPreset ?? defaultCue, pitch: 1 + i * pitchStep, gain }, baseTime + (i * dur) / count);
        }
        if (opts.animate === true) {
          timeline.to(this, { drawProgress: 1 }, { at: baseTime, duration: dur, ease: easeName });
        }
      }
    } else if (this.mode === 'big-o') {
      const dur = Math.max(0.1, Number(opts.duration ?? 1.0));
      timeline.sfx({ id: explicitPreset ?? 'whoosh', gain }, baseTime);
      timeline.sfx({ id: 'chime', gain: gain * 0.75 }, baseTime + dur);
      if (opts.animate === true) {
        timeline.to(this, { drawProgress: 1 }, { at: baseTime, duration: dur, ease: easeName });
      }
    }

    return timeline;
  }

  render(ctx, t, stage) {
    if (this.mode !== 'big-o' || !this.axes) {
      return super.render(ctx, t, stage);
    }
    if (!this.visible || this.opacity <= 0.001) return;
    const activeFilter = typeof stage?._activeNodeFilter === 'function' ? stage._activeNodeFilter : null;
    if (activeFilter && !activeFilter(this)) return;

    ctx.save();
    ctx.globalAlpha *= Math.max(0, Math.min(1, this.opacity));
    ctx.translate(this.x, this.y);
    if (this.rotation !== 0) ctx.rotate(this.rotation);
    if (this.scaleX !== 1 || this.scaleY !== 1) ctx.scale(this.scaleX, this.scaleY);

    if (this.clipRect) {
      const cr = normalizeClipRect(this.clipRect);
      ctx.beginPath();
      ctx.rect(cr.x, cr.y, cr.width, cr.height);
      ctx.clip();
    }

    // Render Axes behind curves
    this.axes.render(ctx, t, stage);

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

    if (this.children.length > 1) {
      const others = this.children
        .filter((c) => c !== this.axes)
        .sort((a, b) => a.zIndex - b.zIndex);
      for (const child of others) {
        child.render(ctx, t, stage);
      }
    }

    ctx.restore();
  }

  draw(ctx, t = 0, _stage = null) {
    if (this.mode === 'big-o') {
      this._drawBigO(ctx);
    } else if (this.mode === 'tape') {
      this._drawTape(ctx);
    } else {
      this._drawGraph(ctx, t);
    }
  }

  _drawGraph(ctx, t) {
    const evalTime = Number.isFinite(Number(t)) ? Number(t) : 0;

    // 1. Draw connectors / FSM transitions
    for (const edge of this.edges) {
      const seg = this.getEdgeSegment(edge.id);
      if (!seg) continue;

      const prog = clamp(edge.drawProgress ?? this.drawProgress, 0, 1);
      if (prog <= 1e-9) continue;

      const isActive = edge.active || (this.activeEdgeId != null && this.activeEdgeId === edge.id);
      const strokeColor = edge.color ?? (isActive ? this.activeColor : this.edgeColor);
      const lw = isActive ? this.edgeWidth * 1.45 : this.edgeWidth;
      const [p0, c1, c2, p1] = prog >= 1 - 1e-9 ? seg : splitCubicAt(seg, prog)[0];

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p1.x, p1.y);
      if (edge.dashed && typeof ctx.setLineDash === 'function') {
        ctx.setLineDash([7, 5]);
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lw;
      ctx.stroke();
      ctx.restore();

      if (edge.arrow && prog > 0.05) {
        const tan = cubicTangentAt(seg, prog);
        const mag = Math.hypot(tan.x, tan.y);
        if (mag > 1e-6) {
          drawTriangleArrowhead(ctx, p1.x, p1.y, tan.x / mag, tan.y / mag, 11, 5, strokeColor);
        }
      }

      if (edge.label && prog > 0.5) {
        const anchor = this._getEdgeLabelAnchor(edge, seg);
        ctx.save();
        ctx.font = `500 ${this.edgeLabelFontSize}px ${this.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isActive ? strokeColor : PALETTE.inkMuted;
        ctx.fillText(edge.label, anchor.x, anchor.y);
        ctx.restore();
      }
    }

    // 2. Draw nodes / FSM states
    for (const node of this.nodes) {
      const isActive = node.active || (this.activeNodeId != null && this.activeNodeId === node.id);
      const borderColor = node.color ?? (isActive ? this.activeColor : this.stroke);
      const fillColor = node.fill ?? this.nodeFill;
      const lw = isActive ? this.strokeWidth * 1.35 : this.strokeWidth;

      ctx.save();
      if (node.shape === 'circle') {
        drawCirclePath(ctx, node.x, node.y, node.radius);
        ctx.fillStyle = fillColor;
        ctx.fill();
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = lw;
        ctx.stroke();

        if (node.accepting && node.radius > 8) {
          drawCirclePath(ctx, node.x, node.y, node.radius - 6);
          ctx.strokeStyle = borderColor;
          ctx.lineWidth = Math.max(1, lw * 0.8);
          ctx.stroke();
        }
      } else {
        const cr = node.shape === 'pill' ? Math.min(node.width, node.height) * 0.5 : 8;
        drawRoundedRectPath(ctx, node.x - node.width * 0.5, node.y - node.height * 0.5, node.width, node.height, cr);
        ctx.fillStyle = fillColor;
        ctx.fill();
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = lw;
        ctx.stroke();

        if (node.accepting && node.width > 16 && node.height > 16) {
          drawRoundedRectPath(
            ctx,
            node.x - node.width * 0.5 + 5,
            node.y - node.height * 0.5 + 5,
            node.width - 10,
            node.height - 10,
            Math.max(2, cr - 3),
          );
          ctx.strokeStyle = borderColor;
          ctx.lineWidth = Math.max(1, lw * 0.8);
          ctx.stroke();
        }
      }

      if (node.initial) {
        const rx = node.shape === 'circle' ? node.radius : node.width * 0.5;
        const tipX = node.x - rx;
        const startX = tipX - 34;
        ctx.beginPath();
        ctx.moveTo(startX, node.y);
        ctx.lineTo(tipX, node.y);
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = lw;
        ctx.stroke();
        drawTriangleArrowhead(ctx, tipX, node.y, 1, 0, 10, 4.5, borderColor);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = node.textColor ?? this.textColor;
      ctx.font = `500 ${this.fontSize}px ${this.fontFamily}`;
      const labelY = node.sublabel ? node.y - this.sublabelFontSize * 0.55 : node.y;
      if (node.label) {
        ctx.fillText(node.label, node.x, labelY);
      }
      if (node.sublabel) {
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `400 ${this.sublabelFontSize}px ${this.fontFamily}`;
        ctx.fillText(node.sublabel, node.x, node.y + this.fontSize * 0.58);
      }
      ctx.restore();
    }

    // 3. Draw packet-flow pulses
    for (const pkt of this.packets) {
      const seg = this.getEdgeSegment(pkt.edgeId);
      if (!seg) continue;
      const res = evaluatePacketPulse(seg, evalTime, pkt);
      if (!res || !res.active) continue;

      const pColor = pkt.color ?? this.pulseColor;
      if (res.trailSeg) {
        const [tp0, tc1, tc2, tp1] = res.trailSeg;
        ctx.save();
        ctx.globalAlpha *= 0.55;
        ctx.beginPath();
        ctx.moveTo(tp0.x, tp0.y);
        ctx.bezierCurveTo(tc1.x, tc1.y, tc2.x, tc2.y, tp1.x, tp1.y);
        ctx.strokeStyle = pColor;
        ctx.lineWidth = Math.max(2, pkt.radius * 0.7);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha *= 0.25;
      drawCirclePath(ctx, res.point.x, res.point.y, pkt.radius * 1.7);
      ctx.fillStyle = pColor;
      ctx.fill();
      ctx.restore();

      ctx.save();
      drawCirclePath(ctx, res.point.x, res.point.y, pkt.radius);
      ctx.fillStyle = pColor;
      ctx.fill();
      ctx.restore();
    }
  }

  _drawTape(ctx) {
    if (this.cells.length === 0) return;

    const n = this.cells.length;
    const halfH = this.cellHeight * 0.5;
    const nearestIdx = clamp(Math.round(this.headIndex), 0, n - 1);
    const hasActiveCell = this.headIndex >= -0.5 && this.headIndex <= n - 0.5;

    for (let i = 0; i < n; i++) {
      const cx = (i - (n - 1) * 0.5) * this.cellWidth;
      const cellX = cx - this.cellWidth * 0.5;
      const cellY = -halfH;
      const isHeadCell = hasActiveCell && i === nearestIdx;

      ctx.save();
      ctx.fillStyle = this.nodeFill;
      ctx.fillRect(cellX, cellY, this.cellWidth, this.cellHeight);

      ctx.strokeStyle = isHeadCell ? this.headColor : this.stroke;
      ctx.lineWidth = isHeadCell ? 2.5 : 1.5;
      ctx.strokeRect(cellX, cellY, this.cellWidth, this.cellHeight);

      ctx.font = `500 ${this.fontSize}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isHeadCell ? this.headColor : this.textColor;
      ctx.fillText(this.cells[i], cx, 0);

      if (this.showAddresses) {
        const addrStr = formatTapeAddress(this.addressStart + i, this.addressFormat);
        const addrY = this.headPosition === 'bottom' ? -halfH - 14 : halfH + 16;
        const addrSize = Math.max(11, Math.round(this.fontSize * 0.5));
        ctx.font = `400 ${addrSize}px ${TYPOGRAPHY.mono}`;
        ctx.fillStyle = PALETTE.inkDim;
        ctx.fillText(addrStr, cx, addrY);
      }
      ctx.restore();
    }

    // Deterministic read/write head pointer & state badge
    const headX = (this.headIndex - (n - 1) * 0.5) * this.cellWidth;
    const isTop = this.headPosition === 'top';
    const tipY = isTop ? -halfH - 6 : halfH + 6;
    const baseY = isTop ? -halfH - 18 : halfH + 18;
    const badgeCy = isTop ? -halfH - 31 : halfH + 31;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(headX, tipY);
    ctx.lineTo(headX - 7, baseY);
    ctx.lineTo(headX + 7, baseY);
    ctx.closePath();
    ctx.fillStyle = this.headColor;
    ctx.fill();

    const stateStr = this.headState || 'q0';
    const badgeFontSize = Math.max(12, Math.round(this.fontSize * 0.54));
    const badgeW = Math.max(44, segmentGraphemes(stateStr).length * badgeFontSize * 0.62 + 16);
    const badgeH = 24;
    drawRoundedRectPath(ctx, headX - badgeW * 0.5, badgeCy - badgeH * 0.5, badgeW, badgeH, 6);
    ctx.fillStyle = this.nodeFill;
    ctx.fill();
    ctx.strokeStyle = this.headColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.font = `400 ${badgeFontSize}px ${TYPOGRAPHY.mono}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = this.headColor;
    ctx.fillText(stateStr, headX, badgeCy);
    ctx.restore();
  }

  _drawBigO(ctx) {
    const prog = clamp(this.drawProgress, 0, 1);
    if (prog <= 1e-9 || this._bigOCurves.length === 0) return;

    const ordered = [];
    for (const c of this._bigOCurves) {
      const isHi = this.highlightCurve != null && c.label === this.highlightCurve;
      if (!isHi) ordered.push({ c, isHi: false });
    }
    for (const c of this._bigOCurves) {
      const isHi = this.highlightCurve != null && c.label === this.highlightCurve;
      if (isHi) ordered.push({ c, isHi: true });
    }

    const halfW = this.axes.width * 0.5;
    const halfH = this.axes.height * 0.5;

    for (const { c, isHi } of ordered) {
      const stroke = isHi ? this.activeColor : c.color;
      const strokeWidth = isHi ? Math.max(3, c.strokeWidth * 1.4) : c.strokeWidth;
      c.path.drawProgress = prog;
      c.path.stroke = stroke;
      c.path.strokeWidth = strokeWidth;

      ctx.save();
      if (this.highlightCurve != null && !isHi) {
        ctx.globalAlpha *= 0.48;
      }
      c.path.draw(ctx);

      if (prog > 0.25 && c.label) {
        const geom = c.path._getActiveGeometry();
        if (geom.segments.length > 0) {
          const lastPt = geom.segments[geom.segments.length - 1][3];
          const lx = clamp(lastPt.x - 10, -halfW + 40, halfW - 10);
          const ly = clamp(lastPt.y - 12, -halfH + 14, halfH - 14);
          ctx.font = `500 ${Math.max(12, Math.round(this.fontSize * 0.78))}px ${TYPOGRAPHY.mono}`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = stroke;
          ctx.fillText(c.label, lx, ly);
        }
      }
      ctx.restore();
    }
  }
}

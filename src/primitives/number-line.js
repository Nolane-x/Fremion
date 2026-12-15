/**
 * NumberLine & UnitInterval Primitives (ADR-034 / W8-M4)
 * - Arbitrary-angle 1D mathematical axis (`linear` | `log`) with exact `n2p` / `p2n`
 * - Elongated ticks, exclusions/inclusions, custom formatters, and NFC labels
 * - `{ attach: true | false }` `addMarker()` and `highlightInterval()` helpers for AlwaysRedraw
 * - `UnitInterval` specialized `[0, 1]` probability/parameter interval
 */

import { Node, Group } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { VectorPath } from './vector-path.js';
import { TextNode, resolveFontFamily } from './text-node.js';

const VALID_SCALES = new Set(['linear', 'log']);
const VALID_DIRECTIONS = new Set(['below', 'above', 'left', 'right']);
const MAX_TICKS = 200;

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function defaultLinearStep(min, max) {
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

function computeLineTicks(min, max, step, scale, logBase) {
  const ticks = [];
  if (scale === 'log') {
    const lnBase = Math.log(logBase);
    const eMin = Math.ceil(Math.log(min) / lnBase - 1e-9);
    const eMax = Math.floor(Math.log(max) / lnBase + 1e-9);
    const count = eMax - eMin + 1;
    if (!Number.isFinite(count) || count <= 0) return ticks;
    const stride = count > MAX_TICKS ? Math.ceil(count / MAX_TICKS) : 1;
    for (let k = 0; k < MAX_TICKS; k++) {
      const e = eMin + k * stride;
      if (e > eMax) break;
      const val = Math.pow(logBase, e);
      if (Number.isFinite(val) && val >= min * (1 - 1e-9) && val <= max * (1 + 1e-9)) {
        ticks.push(normZero(Number(val.toPrecision(10))));
      }
    }
    return ticks;
  }

  const s = step !== undefined && step !== null ? step : defaultLinearStep(min, max);
  const span = max - min;
  const approxCount = span / s;
  if (!Number.isFinite(approxCount) || approxCount > MAX_TICKS) {
    const effStep = span / (MAX_TICKS - 1);
    for (let k = 0; k < MAX_TICKS; k++) {
      const v = k === MAX_TICKS - 1 ? max : Number((min + k * effStep).toPrecision(10));
      ticks.push(normZero(v));
    }
    return ticks;
  }

  const startIdx = Math.ceil((min - 1e-9 * s) / s);
  const endIdx = Math.floor((max + 1e-9 * s) / s);
  const total = endIdx - startIdx + 1;
  if (!Number.isFinite(total) || total <= 0) return ticks;
  const limit = Math.min(MAX_TICKS, total);
  for (let k = 0; k < limit; k++) {
    const v = Number(((startIdx + k) * s).toPrecision(12));
    if (v >= min - 1e-9 * s && v <= max + 1e-9 * s) {
      ticks.push(normZero(v));
    }
  }
  return ticks;
}

function dirToUnitVector(dir) {
  if (dir === 'above') return { x: 0, y: -1 };
  if (dir === 'left') return { x: -1, y: 0 };
  if (dir === 'right') return { x: 1, y: 0 };
  return { x: 0, y: 1 };
}

function matchesAnyNumber(val, list, eps = 1e-6) {
  if (!Array.isArray(list) || list.length === 0) return false;
  for (let i = 0; i < list.length; i++) {
    const target = list[i];
    if (typeof target === 'number' && Number.isFinite(target) && Math.abs(val - target) <= eps) {
      return true;
    }
  }
  return false;
}

export class NumberLine extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('NumberLine options must be a plain object');
    }
    const safeOpts = opts ?? {};

    if (safeOpts.xRange !== undefined && !Array.isArray(safeOpts.xRange)) {
      throw new TypeError('NumberLine xRange must be [min, max, step?]');
    }
    const xRange = safeOpts.xRange !== undefined ? [...safeOpts.xRange] : [-5, 5, 1];
    if (xRange.length < 2) {
      throw new TypeError('NumberLine xRange must be [min, max, step?]');
    }
    const [xMin, xMax, xStep] = xRange;
    if (
      typeof xMin !== 'number'
      || !Number.isFinite(xMin)
      || typeof xMax !== 'number'
      || !Number.isFinite(xMax)
      || xMax <= xMin
      || !Number.isFinite(xMax - xMin)
    ) {
      throw new RangeError(`NumberLine xRange must satisfy finite min < max with finite span, got [${xMin}, ${xMax}]`);
    }
    if (xStep !== undefined && xStep !== null) {
      if (typeof xStep !== 'number' || !Number.isFinite(xStep) || xStep <= 0) {
        throw new RangeError(`NumberLine xRange step must be a positive finite number, got ${xStep}`);
      }
    }

    const scale = safeOpts.scale ?? 'linear';
    if (!VALID_SCALES.has(scale)) {
      throw new RangeError(`NumberLine scale must be 'linear' or 'log', got "${scale}"`);
    }
    const logBase = safeOpts.logBase ?? 10;
    if (typeof logBase !== 'number' || !Number.isFinite(logBase) || logBase <= 1) {
      throw new RangeError(`NumberLine logBase must be a finite number > 1, got ${logBase}`);
    }
    if (scale === 'log' && xMin <= 0) {
      throw new RangeError(`NumberLine log scale requires xMin > 0, got ${xMin}`);
    }

    const length = safeOpts.length ?? 760;
    if (typeof length !== 'number' || !Number.isFinite(length) || length <= 0) {
      throw new RangeError(`NumberLine length must be a positive finite number, got ${length}`);
    }

    const angle = safeOpts.angle ?? 0;
    if (typeof angle !== 'number' || !Number.isFinite(angle)) {
      throw new RangeError(`NumberLine angle must be a finite number (radians), got ${angle}`);
    }

    const longerTickMultiple = safeOpts.longerTickMultiple ?? 1.6;
    if (typeof longerTickMultiple !== 'number' || !Number.isFinite(longerTickMultiple) || longerTickMultiple <= 0) {
      throw new RangeError(`NumberLine longerTickMultiple must be positive finite, got ${longerTickMultiple}`);
    }

    const tickSize = safeOpts.tickSize ?? 12;
    if (typeof tickSize !== 'number' || !Number.isFinite(tickSize) || tickSize < 0) {
      throw new RangeError(`NumberLine tickSize must be finite >= 0, got ${tickSize}`);
    }

    const decimalPlaces = safeOpts.decimalPlaces !== undefined ? safeOpts.decimalPlaces : 0;
    if (decimalPlaces !== null && (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 12)) {
      throw new RangeError(`NumberLine decimalPlaces must be null or integer in [0, 12], got ${decimalPlaces}`);
    }

    if (safeOpts.tickFormatter !== undefined && safeOpts.tickFormatter !== null && typeof safeOpts.tickFormatter !== 'function') {
      throw new TypeError(`NumberLine tickFormatter must be a function or null, got ${typeof safeOpts.tickFormatter}`);
    }

    const labelDirection = safeOpts.labelDirection ?? 'below';
    if (!VALID_DIRECTIONS.has(labelDirection)) {
      throw new RangeError(`NumberLine labelDirection must be 'below' | 'above' | 'left' | 'right', got "${labelDirection}"`);
    }

    const fontSize = safeOpts.fontSize ?? 18;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`NumberLine fontSize must be positive finite, got ${fontSize}`);
    }

    const strokeWidth = safeOpts.strokeWidth ?? 2;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth <= 0) {
      throw new RangeError(`NumberLine strokeWidth must be positive finite, got ${strokeWidth}`);
    }

    if (safeOpts.numbersToExclude !== undefined && !Array.isArray(safeOpts.numbersToExclude)) {
      throw new TypeError('NumberLine numbersToExclude must be an array');
    }
    const numbersToExclude = safeOpts.numbersToExclude !== undefined ? [...safeOpts.numbersToExclude] : [];
    if (safeOpts.numbersToInclude !== undefined && safeOpts.numbersToInclude !== null && !Array.isArray(safeOpts.numbersToInclude)) {
      throw new TypeError('NumberLine numbersToInclude must be an array or null');
    }
    const numbersToInclude = safeOpts.numbersToInclude !== undefined && safeOpts.numbersToInclude !== null
      ? [...safeOpts.numbersToInclude]
      : null;
    if (numbersToInclude !== null) {
      for (const n of numbersToInclude) {
        if (typeof n !== 'number' || !Number.isFinite(n)) {
          throw new RangeError(`NumberLine numbersToInclude must contain finite numbers, got ${n}`);
        }
      }
    }
    if (safeOpts.numbersWithElongatedTicks !== undefined && !Array.isArray(safeOpts.numbersWithElongatedTicks)) {
      throw new TypeError('NumberLine numbersWithElongatedTicks must be an array');
    }
    const numbersWithElongatedTicks = safeOpts.numbersWithElongatedTicks !== undefined
      ? [...safeOpts.numbersWithElongatedTicks]
      : [0];

    const { scale: _axisScaleOpt, ...nodeOpts } = safeOpts;
    super({ idPrefix: 'number_line', ...nodeOpts });

    this.xRange = xRange;
    this.length = length;
    this.angle = angle;
    this.axisScale = scale;
    this.logBase = logBase;

    this.includeTicks = Boolean(safeOpts.includeTicks ?? true);
    this.includeNumbers = Boolean(safeOpts.includeNumbers ?? true);
    this.includeTip = Boolean(safeOpts.includeTip ?? true);

    this.numbersToExclude = numbersToExclude;
    this.numbersToInclude = numbersToInclude;
    this.numbersWithElongatedTicks = numbersWithElongatedTicks;
    this.longerTickMultiple = longerTickMultiple;
    this.tickSize = tickSize;
    this.decimalPlaces = decimalPlaces;
    this.tickFormatter = safeOpts.tickFormatter ?? null;
    this.labelDirection = labelDirection;
    this.labelBuff = safeOpts.labelBuff ?? 10;

    this.color = safeOpts.color ?? PALETTE.inkMuted;
    this.tickColor = safeOpts.tickColor ?? this.color;
    this.labelColor = safeOpts.labelColor ?? PALETTE.ink;
    this.strokeWidth = strokeWidth;
    this.tipLength = safeOpts.tipLength ?? 12;
    this.tipWidth = safeOpts.tipWidth ?? 8;
    this.fontSize = fontSize;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.mono);
  }

  _numberEps() {
    const [xMin, xMax] = this.xRange;
    return Math.max(1e-12, Math.abs(xMax - xMin) * 1e-7);
  }

  _resolveLabelOffsetDir(labelDir) {
    const dv = dirToUnitVector(labelDir);
    const nx = -Math.sin(this.angle);
    const ny = Math.cos(this.angle);
    const dotN = nx * dv.x + ny * dv.y;
    if (Math.abs(dotN) >= 0.25) {
      return dv;
    }
    const sign = (labelDir === 'above' || labelDir === 'left') ? -1 : 1;
    return { x: normZero(nx * sign), y: normZero(ny * sign) };
  }

  getTicks() {
    const [xMin, xMax, xStep] = this.xRange;
    return computeLineTicks(xMin, xMax, xStep, this.axisScale, this.logBase);
  }

  _getLabelValues() {
    const [xMin, xMax] = this.xRange;
    const eps = this._numberEps();
    const base = this.numbersToInclude !== null
      ? this.numbersToInclude.filter((v) => v >= xMin - eps && v <= xMax + eps && (this.axisScale !== 'log' || v > 0))
      : this.getTicks();
    return base.filter((v) => !matchesAnyNumber(v, this.numbersToExclude, eps));
  }

  formatNumber(val) {
    if (this.tickFormatter) {
      return String(this.tickFormatter(val)).normalize('NFC');
    }
    const zeroFloor = this.axisScale === 'log' ? 0 : Math.abs(this.xRange[1] - this.xRange[0]) * 1e-10;
    const clean = Math.abs(val) < zeroFloor ? 0 : val;
    if (this.decimalPlaces !== null) {
      const str = clean.toFixed(this.decimalPlaces);
      return (str === '-0' || /^-0\.0+$/.test(str) ? str.slice(1) : str).normalize('NFC');
    }
    const rounded = Number(clean.toPrecision(6));
    return String(normZero(rounded)).normalize('NFC');
  }

  n2p(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new RangeError(`NumberLine.n2p requires a finite number, got ${val}`);
    }
    const [xMin, xMax] = this.xRange;
    let u;
    if (this.axisScale === 'log') {
      if (val <= 0) {
        throw new RangeError(`NumberLine.n2p log scale requires val > 0, got ${val}`);
      }
      u = (Math.log(val) - Math.log(xMin)) / (Math.log(xMax) - Math.log(xMin));
    } else {
      u = (val - xMin) / (xMax - xMin);
    }
    const s = (u - 0.5) * this.length;
    return {
      x: normZero(s * Math.cos(this.angle)),
      y: normZero(s * Math.sin(this.angle)),
    };
  }

  numberToPoint(val) {
    return this.n2p(val);
  }

  p2n(px, py) {
    let x = px;
    let y = py;
    if (typeof px === 'object' && px !== null && py === undefined) {
      x = Array.isArray(px) ? px[0] : px.x;
      y = Array.isArray(px) ? px[1] : px.y;
    }
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
      throw new RangeError(`NumberLine.p2n requires finite coordinates, got (${x}, ${y})`);
    }
    const s = x * Math.cos(this.angle) + y * Math.sin(this.angle);
    const u = s / this.length + 0.5;
    const [xMin, xMax] = this.xRange;
    if (this.axisScale === 'log') {
      const lnMin = Math.log(xMin);
      const lnMax = Math.log(xMax);
      return normZero(Math.exp(lnMin + u * (lnMax - lnMin)));
    }
    return normZero(xMin + u * (xMax - xMin));
  }

  pointToNumber(px, py) {
    return this.p2n(px, py);
  }

  _labelMetrics(val) {
    const p = this.n2p(val);
    const text = this.formatNumber(val);
    const elongated = matchesAnyNumber(val, this.numbersWithElongatedTicks, this._numberEps());
    const halfTick = this.includeTicks ? this.tickSize * 0.5 * (elongated ? this.longerTickMultiple : 1) : 0;
    const ov = this._resolveLabelOffsetDir(this.labelDirection);
    const nx = -Math.sin(this.angle);
    const ny = Math.cos(this.angle);
    const tickProj = Math.abs(nx * ov.x + ny * ov.y) * halfTick;
    const textW = Math.max(this.fontSize * 0.65, text.length * this.fontSize * 0.62);
    const textH = this.fontSize * 1.1;

    const halfExtent = Math.abs(ov.x) * (textW * 0.5) + Math.abs(ov.y) * (textH * 0.5);
    const dist = tickProj + this.labelBuff + halfExtent;
    const lx = p.x + ov.x * dist;
    const ly = p.y + ov.y * dist;
    const textAlign = 'center';
    const textBaseline = 'middle';

    return {
      text,
      x: normZero(lx),
      y: normZero(ly),
      width: textW,
      height: textH,
      textAlign,
      textBaseline,
    };
  }

  getLocalBounds() {
    const cos = Math.cos(this.angle);
    const sin = Math.sin(this.angle);
    const nx = -sin;
    const ny = cos;
    const halfL = this.length * 0.5;
    const tipExt = this.includeTip ? this.tipLength : 0;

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

    const padStroke = this.strokeWidth * 0.5;
    const x0 = -halfL * cos;
    const y0 = -halfL * sin;
    const x1 = (halfL + tipExt) * cos;
    const y1 = (halfL + tipExt) * sin;
    expand(x0 - padStroke, y0 - padStroke);
    expand(x0 + padStroke, y0 + padStroke);
    expand(x1 - padStroke, y1 - padStroke);
    expand(x1 + padStroke, y1 + padStroke);

    if (this.includeTip) {
      const bx = halfL * cos;
      const by = halfL * sin;
      const hw = this.tipWidth * 0.5;
      expand(bx + nx * hw, by + ny * hw);
      expand(bx - nx * hw, by - ny * hw);
    }

    if (this.includeTicks && this.tickSize > 0) {
      const ticks = this.getTicks();
      const eps = this._numberEps();
      for (const val of ticks) {
        const p = this.n2p(val);
        const mult = matchesAnyNumber(val, this.numbersWithElongatedTicks, eps) ? this.longerTickMultiple : 1;
        const ht = this.tickSize * 0.5 * mult;
        expand(p.x + nx * ht, p.y + ny * ht);
        expand(p.x - nx * ht, p.y - ny * ht);
      }
    }

    if (this.includeNumbers) {
      const vals = this._getLabelValues();
      for (const val of vals) {
        const m = this._labelMetrics(val);
        expand(m.x - m.width * 0.5, m.y - m.height * 0.5);
        expand(m.x + m.width * 0.5, m.y + m.height * 0.5);
      }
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

  /**
   * Add a dot marker (optionally with an NFC label) at value `val` on this NumberLine.
   * Honors `{ attach: true }` default and `{ attach: false }` for `AlwaysRedraw`.
   */
  addMarker(val, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const p = this.n2p(val);
    const radius = safeOpts.radius ?? 6.5;
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`NumberLine.addMarker radius must be positive finite, got ${radius}`);
    }
    const color = safeOpts.color ?? PALETTE.accentAmber;
    const hollow = Boolean(safeOpts.hollow ?? false);

    const dot = VectorPath.circle(p.x, p.y, radius, {
      id: safeOpts.label == null ? safeOpts.id : undefined,
      fill: hollow ? (safeOpts.hollowFill ?? PALETTE.bg) : (safeOpts.fill ?? color),
      fillOpacity: safeOpts.fillOpacity ?? 1,
      stroke: hollow ? color : (safeOpts.stroke ?? PALETTE.bg),
      strokeWidth: safeOpts.strokeWidth ?? (hollow ? 2.5 : 1.5),
      meta: { value: val, ...(safeOpts.meta || {}) },
    });

    let result = dot;
    if (safeOpts.label !== undefined && safeOpts.label !== null && String(safeOpts.label).length > 0) {
      const labelDir = safeOpts.labelDirection ?? (this.labelDirection === 'above' ? 'below' : 'above');
      if (!VALID_DIRECTIONS.has(labelDir)) {
        throw new RangeError(`NumberLine.addMarker labelDirection invalid: "${labelDir}"`);
      }
      const dv = this._resolveLabelOffsetDir(labelDir);
      const fontSize = safeOpts.fontSize ?? 16;
      const buff = safeOpts.labelBuff ?? 14;
      const textStr = String(safeOpts.label).normalize('NFC');
      const estW = Math.max(fontSize * 0.65, textStr.length * fontSize * 0.58);
      const halfExtent = Math.abs(dv.x) * (estW * 0.5) + Math.abs(dv.y) * (fontSize * 0.55);
      const dist = radius + buff + halfExtent;
      const lx = p.x + dv.x * dist;
      const ly = p.y + dv.y * dist;

      const lbl = new TextNode({
        text: textStr,
        x: normZero(lx),
        y: normZero(ly),
        fontSize,
        fontFamily: safeOpts.fontFamily ?? TYPOGRAPHY.sans,
        color: safeOpts.labelColor ?? PALETTE.inkPure,
        align: 'center',
        baseline: 'middle',
        meta: { isPlotLabel: true, value: val },
      });
      const grp = new Group({
        id: safeOpts.id,
        idPrefix: 'nl_marker',
        meta: { value: val, ...(safeOpts.meta || {}) },
      });
      grp.add(dot, lbl);
      result = grp;
    }

    if (safeOpts.attach !== false) {
      this.add(result);
    }
    return result;
  }

  /**
   * Highlight a scalar interval [a, b] with optional openStart / openEnd hollow endpoint rings.
   * Honors `{ attach: true }` default and `{ attach: false }` for `AlwaysRedraw`.
   */
  highlightInterval(a, b, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const pA = this.n2p(a);
    const pB = this.n2p(b);
    const color = safeOpts.color ?? PALETTE.accentAmber;
    const strokeWidth = safeOpts.strokeWidth ?? 5;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth <= 0) {
      throw new RangeError(`NumberLine.highlightInterval strokeWidth must be positive finite, got ${strokeWidth}`);
    }
    const openStart = Boolean(safeOpts.openStart ?? false);
    const openEnd = Boolean(safeOpts.openEnd ?? false);
    const endpointRadius = safeOpts.endpointRadius ?? 6.5;
    if (typeof endpointRadius !== 'number' || !Number.isFinite(endpointRadius) || endpointRadius < 0) {
      throw new RangeError(`NumberLine.highlightInterval endpointRadius must be finite >= 0, got ${endpointRadius}`);
    }
    const showEndpoints = safeOpts.showEndpoints !== false;

    const grp = new Group({
      id: safeOpts.id,
      idPrefix: 'nl_interval',
      meta: { a, b, openStart, openEnd, ...(safeOpts.meta || {}) },
    });

    const seg = VectorPath.line(pA, pB, {
      stroke: color,
      strokeWidth,
      lineCap: 'round',
    });
    grp.add(seg);

    if (showEndpoints && endpointRadius > 0) {
      const makeEnd = (pt, isOpen) => VectorPath.circle(pt.x, pt.y, endpointRadius, {
        fill: isOpen ? (safeOpts.endpointFill ?? PALETTE.bg) : color,
        fillOpacity: 1,
        stroke: isOpen ? color : (safeOpts.closedStroke ?? PALETTE.bg),
        strokeWidth: isOpen ? 2.5 : 1.5,
      });
      grp.add(makeEnd(pA, openStart), makeEnd(pB, openEnd));
    }

    if (safeOpts.attach !== false) {
      this.add(grp);
    }
    return grp;
  }

  draw(ctx) {
    if (!ctx) return;
    const cos = Math.cos(this.angle);
    const sin = Math.sin(this.angle);
    const nx = -sin;
    const ny = cos;
    const halfL = this.length * 0.5;

    ctx.save();
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const sx = -halfL * cos;
    const sy = -halfL * sin;
    const ex = halfL * cos;
    const ey = halfL * sin;

    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    if (this.includeTip) {
      const tipX = (halfL + this.tipLength) * cos;
      const tipY = (halfL + this.tipLength) * sin;
      const hw = this.tipWidth * 0.5;
      ctx.fillStyle = this.color;
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(ex + nx * hw, ey + ny * hw);
      ctx.lineTo(ex - nx * hw, ey - ny * hw);
      ctx.closePath();
      ctx.fill();
    }

    if (this.includeTicks && this.tickSize > 0) {
      const ticks = this.getTicks();
      const eps = this._numberEps();
      ctx.strokeStyle = this.tickColor;
      ctx.lineWidth = Math.max(1.2, this.strokeWidth * 0.8);
      ctx.beginPath();
      for (const val of ticks) {
        const p = this.n2p(val);
        const mult = matchesAnyNumber(val, this.numbersWithElongatedTicks, eps) ? this.longerTickMultiple : 1;
        const ht = this.tickSize * 0.5 * mult;
        ctx.moveTo(p.x - nx * ht, p.y - ny * ht);
        ctx.lineTo(p.x + nx * ht, p.y + ny * ht);
      }
      ctx.stroke();
    }

    if (this.includeNumbers) {
      const vals = this._getLabelValues();
      ctx.fillStyle = this.labelColor;
      ctx.font = `500 ${this.fontSize}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const val of vals) {
        const m = this._labelMetrics(val);
        ctx.fillText(m.text, m.x, m.y);
      }
    }

    ctx.restore();
  }
}

export class UnitInterval extends NumberLine {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({
      idPrefix: 'unit_interval',
      xRange: [0, 1, 0.2],
      length: 600,
      decimalPlaces: 1,
      numbersWithElongatedTicks: [0, 0.5, 1],
      includeTip: false,
      ...safeOpts,
    });
  }
}

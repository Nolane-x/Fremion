/**
 * ComplexPlane & Complex Arithmetic / Conformal Map Primitives (ADR-032 / W8-M2)
 * - 100% browser-safe pure ESM, integer-frame deterministic
 * - Finite-validated complex arithmetic (`normalizeComplex`, `complexAdd`..`complexConj`, `COMPLEX_MAPS`)
 * - Pole-safe conformal grid warping with automatic discontinuity splitting (zero NaN spikes)
 * - Seek-invariant `animateComplexMap(timeline, fnOrPreset, opts)` preserving initial map function
 * - Plot helpers (`plotComplexCurve`, `plotComplexPoints`, `drawComplexVector`) supporting `{ attach: false }`
 */

import { Group } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { Axes } from './axes.js';
import { VectorPath } from './vector-path.js';
import { TextNode, resolveFontFamily } from './text-node.js';

const EPS = 1e-12;

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function lineSeg(a, b) {
  return [
    { x: a.x, y: a.y },
    { x: lerp(a.x, b.x, 1 / 3), y: lerp(a.y, b.y, 1 / 3) },
    { x: lerp(a.x, b.x, 2 / 3), y: lerp(a.y, b.y, 2 / 3) },
    { x: b.x, y: b.y },
  ];
}

function formatNumberClean(v, precision = 2, eps = 1e-9) {
  if (!Number.isFinite(v) || Math.abs(v) < eps) return '0';
  const fixed = v.toFixed(precision);
  const stripped = precision > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
  if (stripped === '-0' || stripped === '') return '0';
  return stripped;
}

function formatTickNumber(v) {
  if (Math.abs(v) < 1e-10) return '0';
  const rounded = Number(v.toPrecision(6));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function generateLinearTicks(min, max, step) {
  const span = max - min;
  let s = step;
  if (!Number.isFinite(s) || s <= 0) {
    const rough = span / 8;
    const pow10 = Math.pow(10, Math.floor(Math.log10(rough)));
    const rel = rough / pow10;
    const nice = rel <= 1.5 ? 1 : rel <= 3.5 ? 2 : rel <= 7.5 ? 5 : 10;
    s = nice * pow10;
  }
  const startIdx = Math.ceil((min - 1e-9 * s) / s);
  const endIdx = Math.floor((max + 1e-9 * s) / s);
  const ticks = [];
  const stride = endIdx - startIdx > 200 ? Math.ceil((endIdx - startIdx) / 200) : 1;
  for (let i = startIdx; i <= endIdx; i += stride) {
    const v = Number((i * s).toFixed(10));
    ticks.push(Object.is(v, -0) ? 0 : v);
  }
  return ticks;
}

const REAL_NUM_SRC = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const UNSIGNED_NUM_SRC = '(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const PURE_REAL_RE = new RegExp(`^${REAL_NUM_SRC}$`);
const PURE_IMAG_RE = new RegExp(`^([+-]?)(${UNSIGNED_NUM_SRC})?[ij]$`);
const FULL_COMPLEX_RE = new RegExp(`^(${REAL_NUM_SRC})\\s*([+-])\\s*(${UNSIGNED_NUM_SRC})?[ij]$`);

/**
 * Normalize a complex value from `{ re, im }`, `[re, im]`, finite number `r`, or string `'a+bi'`.
 * Throws `TypeError` on unsupported type or `RangeError` on non-finite / malformed string values.
 */
export function normalizeComplex(z) {
  if (typeof z === 'number') {
    if (!Number.isFinite(z)) {
      throw new RangeError(`normalizeComplex requires finite number, got ${z}`);
    }
    return { re: normZero(z), im: 0 };
  }

  if (Array.isArray(z)) {
    if (z.length !== 2) {
      throw new RangeError(`normalizeComplex array must have length === 2, got ${z.length}`);
    }
    const re = z[0];
    const im = z[1];
    if (typeof re !== 'number' || typeof im !== 'number') {
      throw new TypeError(`normalizeComplex array elements must be numbers, got [${typeof re}, ${typeof im}]`);
    }
    if (!Number.isFinite(re) || !Number.isFinite(im)) {
      throw new RangeError(`normalizeComplex requires finite [re, im], got [${re}, ${im}]`);
    }
    return { re: normZero(re), im: normZero(im) };
  }

  if (typeof z === 'string') {
    const s = z.trim().replace(/\u2212/g, '-');
    if (!s) {
      throw new RangeError('normalizeComplex cannot parse empty string');
    }

    const realMatch = s.match(PURE_REAL_RE);
    if (realMatch) {
      const re = Number(s);
      if (!Number.isFinite(re)) {
        throw new RangeError(`normalizeComplex parsed non-finite real value from "${z}"`);
      }
      return { re: normZero(re), im: 0 };
    }

    const imagMatch = s.match(PURE_IMAG_RE);
    if (imagMatch) {
      const sign = imagMatch[1] === '-' ? -1 : 1;
      const mag = imagMatch[2] !== undefined ? Number(imagMatch[2]) : 1;
      const im = sign * mag;
      if (!Number.isFinite(im)) {
        throw new RangeError(`normalizeComplex parsed non-finite imaginary value from "${z}"`);
      }
      return { re: 0, im: normZero(im) };
    }

    const fullMatch = s.match(FULL_COMPLEX_RE);
    if (fullMatch) {
      const re = Number(fullMatch[1]);
      const sign = fullMatch[2] === '-' ? -1 : 1;
      const mag = fullMatch[3] !== undefined ? Number(fullMatch[3]) : 1;
      const im = sign * mag;
      if (!Number.isFinite(re) || !Number.isFinite(im)) {
        throw new RangeError(`normalizeComplex parsed non-finite complex value from "${z}"`);
      }
      return { re: normZero(re), im: normZero(im) };
    }

    throw new RangeError(`normalizeComplex invalid complex string: "${z}"`);
  }

  if (z && typeof z === 'object') {
    if (!('re' in z) || !('im' in z)) {
      throw new TypeError('normalizeComplex object must have numeric { re, im } properties');
    }
    const re = z.re;
    const im = z.im;
    if (typeof re !== 'number' || typeof im !== 'number') {
      throw new TypeError(`normalizeComplex { re, im } must be numbers, got { re: ${typeof re}, im: ${typeof im} }`);
    }
    if (!Number.isFinite(re) || !Number.isFinite(im)) {
      throw new RangeError(`normalizeComplex requires finite { re, im }, got { re: ${re}, im: ${im} }`);
    }
    return { re: normZero(re), im: normZero(im) };
  }

  throw new TypeError(`normalizeComplex expected { re, im }, [re, im], number, or string; got ${z === null ? 'null' : typeof z}`);
}

function tryExtractRawComplex(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { re: normZero(raw), im: 0 } : null;
  }
  if (typeof raw === 'string') {
    try {
      return normalizeComplex(raw);
    } catch {
      return null;
    }
  }
  if (Array.isArray(raw) && raw.length === 2) {
    const re = raw[0];
    const im = raw[1];
    if (typeof re === 'number' && typeof im === 'number' && Number.isFinite(re) && Number.isFinite(im)) {
      return { re: normZero(re), im: normZero(im) };
    }
    return null;
  }
  if (typeof raw === 'object') {
    const re = 're' in raw ? raw.re : raw.x;
    const im = 'im' in raw ? raw.im : raw.y;
    if (typeof re === 'number' && typeof im === 'number' && Number.isFinite(re) && Number.isFinite(im)) {
      return { re: normZero(re), im: normZero(im) };
    }
    return null;
  }
  return null;
}

export function complexAdd(a, b) {
  const za = normalizeComplex(a);
  const zb = normalizeComplex(b);
  const re = za.re + zb.re;
  const im = za.im + zb.im;
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new RangeError('complexAdd produced non-finite result');
  }
  return {
    re: normZero(re),
    im: normZero(im),
  };
}

export function complexSub(a, b) {
  const za = normalizeComplex(a);
  const zb = normalizeComplex(b);
  const re = za.re - zb.re;
  const im = za.im - zb.im;
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new RangeError('complexSub produced non-finite result');
  }
  return {
    re: normZero(re),
    im: normZero(im),
  };
}

export function complexMul(a, b) {
  const za = normalizeComplex(a);
  const zb = normalizeComplex(b);
  const re = za.re * zb.re - za.im * zb.im;
  const im = za.re * zb.im + za.im * zb.re;
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new RangeError('complexMul produced non-finite result');
  }
  return {
    re: normZero(re),
    im: normZero(im),
  };
}

export function complexDiv(a, b) {
  const za = normalizeComplex(a);
  const zb = normalizeComplex(b);
  if (zb.re === 0 && zb.im === 0) {
    throw new RangeError('complexDiv division by zero');
  }
  // Overflow-safe Smith scaling
  let re;
  let im;
  if (Math.abs(zb.re) >= Math.abs(zb.im)) {
    const r = zb.im / zb.re;
    const denom = zb.re + zb.im * r;
    re = (za.re + za.im * r) / denom;
    im = (za.im - za.re * r) / denom;
  } else {
    const r = zb.re / zb.im;
    const denom = zb.im + zb.re * r;
    re = (za.re * r + za.im) / denom;
    im = (za.im * r - za.re) / denom;
  }
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new RangeError('complexDiv produced non-finite result');
  }
  return { re: normZero(re), im: normZero(im) };
}

export function complexAbs(z) {
  const c = normalizeComplex(z);
  const mag = Math.hypot(c.re, c.im);
  if (!Number.isFinite(mag)) {
    throw new RangeError('complexAbs produced non-finite result');
  }
  return normZero(mag);
}

export function complexArg(z) {
  const c = normalizeComplex(z);
  return normZero(Math.atan2(c.im, c.re));
}

export function complexConj(z) {
  const c = normalizeComplex(z);
  return { re: normZero(c.re), im: normZero(-c.im) };
}

export function complexExp(z) {
  const c = normalizeComplex(z);
  const er = Math.exp(c.re);
  const re = er * Math.cos(c.im);
  const im = er * Math.sin(c.im);
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new RangeError(`complexExp overflowed for z = (${c.re}, ${c.im})`);
  }
  return {
    re: normZero(re),
    im: normZero(im),
  };
}

export function complexLog(z) {
  const c = normalizeComplex(z);
  const maxAbs = Math.max(Math.abs(c.re), Math.abs(c.im));
  if (maxAbs === 0) {
    throw new RangeError('complexLog is undefined at z = 0');
  }
  const sr = c.re / maxAbs;
  const si = c.im / maxAbs;
  return {
    re: normZero(Math.log(maxAbs) + Math.log(Math.hypot(sr, si))),
    im: normZero(Math.atan2(c.im, c.re)),
  };
}

export function complexSin(z) {
  const c = normalizeComplex(z);
  const re = Math.sin(c.re) * Math.cosh(c.im);
  const im = Math.cos(c.re) * Math.sinh(c.im);
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new RangeError(`complexSin overflowed for z = (${c.re}, ${c.im})`);
  }
  return {
    re: normZero(re),
    im: normZero(im),
  };
}

export function complexCos(z) {
  const c = normalizeComplex(z);
  const re = Math.cos(c.re) * Math.cosh(c.im);
  const im = -Math.sin(c.re) * Math.sinh(c.im);
  if (!Number.isFinite(re) || !Number.isFinite(im)) {
    throw new RangeError(`complexCos overflowed for z = (${c.re}, ${c.im})`);
  }
  return {
    re: normZero(re),
    im: normZero(im),
  };
}

export function complexPow(z, n) {
  const base = normalizeComplex(z);
  if (typeof n === 'number') {
    if (!Number.isFinite(n)) {
      throw new RangeError(`complexPow exponent must be finite, got ${n}`);
    }
    if (Number.isInteger(n)) {
      if (n === 0) return { re: 1, im: 0 };
      if (base.re === 0 && base.im === 0) {
        if (n > 0) return { re: 0, im: 0 };
        throw new RangeError(`complexPow(0, ${n}) is undefined for negative exponent`);
      }
      let exp = Math.abs(n);
      let acc = { re: 1, im: 0 };
      let cur = { re: base.re, im: base.im };
      while (exp > 0) {
        if (exp % 2 === 1) acc = complexMul(acc, cur);
        exp = Math.floor(exp / 2);
        if (exp > 0) cur = complexMul(cur, cur);
      }
      return n < 0 ? complexDiv({ re: 1, im: 0 }, acc) : acc;
    }
    if (base.re === 0 && base.im === 0) {
      if (n > 0) return { re: 0, im: 0 };
      throw new RangeError(`complexPow(0, ${n}) is undefined for non-positive exponent`);
    }
    return complexExp(complexMul({ re: n, im: 0 }, complexLog(base)));
  }

  const w = normalizeComplex(n);
  if (base.re === 0 && base.im === 0) {
    if (w.re === 0 && w.im === 0) return { re: 1, im: 0 };
    if (w.re > 0 && w.im === 0) return { re: 0, im: 0 };
    throw new RangeError('complexPow(0, w) is undefined for non-positive or complex exponent');
  }
  return complexExp(complexMul(w, complexLog(base)));
}

/**
 * Format a complex number cleanly (NFC normalized, `-0 -> 0`).
 * Examples: `2 + 3i`, `-i`, `0`, `1.5 - 0.5i`, `-4`.
 */
export function formatComplexLabel(z, opts = {}) {
  const c = normalizeComplex(z);
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const precision = safeOpts.precision ?? 2;
  if (typeof precision !== 'number' || !Number.isInteger(precision) || precision < 0) {
    throw new RangeError(`formatComplexLabel precision must be an integer >= 0, got ${precision}`);
  }
  const sym = String(safeOpts.imaginarySymbol ?? 'i').normalize('NFC');
  const eps = safeOpts.eps ?? 1e-9;

  const reZero = Math.abs(c.re) < eps;
  const imZero = Math.abs(c.im) < eps;
  if (reZero && imZero) return '0';

  const reStr = formatNumberClean(c.re, precision, eps);
  const imAbs = Math.abs(c.im);
  const imAbsStr = formatNumberClean(imAbs, precision, eps);
  const imUnit = imAbsStr === '1' ? sym : `${imAbsStr}${sym}`;

  if (imZero || imAbsStr === '0') {
    return reStr.normalize('NFC');
  }
  if (reZero || reStr === '0') {
    return (c.im < 0 ? `-${imUnit}` : imUnit).normalize('NFC');
  }
  const op = c.im < 0 ? ' - ' : ' + ';
  return `${reStr}${op}${imUnit}`.normalize('NFC');
}

/**
 * Preset conformal / complex map functions and parametric builders.
 * Singularities return `{ re: NaN, im: NaN }` cleanly for pole-safe grid splitting.
 */
export const COMPLEX_MAPS = Object.freeze({
  square(z) {
    const c = normalizeComplex(z);
    const re = c.re * c.re - c.im * c.im;
    const im = 2 * c.re * c.im;
    if (!Number.isFinite(re) || !Number.isFinite(im)) {
      return { re: NaN, im: NaN };
    }
    return {
      re: normZero(re),
      im: normZero(im),
    };
  },
  cube(z) {
    try {
      return complexPow(z, 3);
    } catch {
      return { re: NaN, im: NaN };
    }
  },
  exp(z) {
    try {
      return complexExp(z);
    } catch {
      return { re: NaN, im: NaN };
    }
  },
  reciprocal(z) {
    const c = normalizeComplex(z);
    const d = c.re * c.re + c.im * c.im;
    if (d < 1e-24) return { re: NaN, im: NaN };
    return { re: normZero(c.re / d), im: normZero(-c.im / d) };
  },
  joukowsky(z) {
    const c = normalizeComplex(z);
    const d = c.re * c.re + c.im * c.im;
    if (d < 1e-24) return { re: NaN, im: NaN };
    return {
      re: normZero(c.re + c.re / d),
      im: normZero(c.im - c.im / d),
    };
  },
  mobius(a, b, c, d) {
    const ca = normalizeComplex(a);
    const cb = normalizeComplex(b);
    const cc = normalizeComplex(c);
    const cd = normalizeComplex(d);
    const maxCoeff = Math.max(
      Math.abs(ca.re), Math.abs(ca.im),
      Math.abs(cb.re), Math.abs(cb.im),
      Math.abs(cc.re), Math.abs(cc.im),
      Math.abs(cd.re), Math.abs(cd.im),
    );
    if (maxCoeff === 0) {
      throw new RangeError('COMPLEX_MAPS.mobius requires non-degenerate ad - bc != 0');
    }
    const sa = { re: normZero(ca.re / maxCoeff), im: normZero(ca.im / maxCoeff) };
    const sb = { re: normZero(cb.re / maxCoeff), im: normZero(cb.im / maxCoeff) };
    const sc = { re: normZero(cc.re / maxCoeff), im: normZero(cc.im / maxCoeff) };
    const sd = { re: normZero(cd.re / maxCoeff), im: normZero(cd.im / maxCoeff) };
    const det = complexSub(complexMul(sa, sd), complexMul(sb, sc));
    if (Math.hypot(det.re, det.im) < 1e-12) {
      throw new RangeError('COMPLEX_MAPS.mobius requires non-degenerate ad - bc != 0');
    }
    const fn = function mobiusMap(z) {
      try {
        const w = normalizeComplex(z);
        const num = complexAdd(complexMul(sa, w), sb);
        const den = complexAdd(complexMul(sc, w), sd);
        if (Math.hypot(den.re, den.im) < 1e-12) {
          return { re: NaN, im: NaN };
        }
        return complexDiv(num, den);
      } catch {
        return { re: NaN, im: NaN };
      }
    };
    fn._mobiusParams = Object.freeze({
      a: Object.freeze({ re: ca.re, im: ca.im }),
      b: Object.freeze({ re: cb.re, im: cb.im }),
      c: Object.freeze({ re: cc.re, im: cc.im }),
      d: Object.freeze({ re: cd.re, im: cd.im }),
    });
    return fn;
  },
});

const PRESET_MAP_NAMES = new Set(['square', 'cube', 'exp', 'reciprocal', 'joukowsky']);

function resolveComplexMapFn(fnOrPreset, contextName = 'ComplexPlane') {
  if (fnOrPreset === null || fnOrPreset === undefined) return null;
  if (typeof fnOrPreset === 'function') return fnOrPreset;
  if (typeof fnOrPreset === 'string') {
    if (PRESET_MAP_NAMES.has(fnOrPreset)) {
      return COMPLEX_MAPS[fnOrPreset];
    }
    throw new RangeError(
      `${contextName} unknown complexMapFn preset "${fnOrPreset}". Expected one of: ${[...PRESET_MAP_NAMES].join(', ')} or a function`,
    );
  }
  throw new TypeError(`${contextName} complexMapFn must be a function, preset name, or null`);
}

function clipSegmentToRect(a, b, xMin, xMax, yMin, yMax) {
  const dx = b.re - a.re;
  const dy = b.im - a.im;
  let t0 = 0;
  let t1 = 1;
  const checks = [
    [-dx, a.re - xMin],
    [dx, xMax - a.re],
    [-dy, a.im - yMin],
    [dy, yMax - a.im],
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
    a: { re: clamp(a.re + t0 * dx, xMin, xMax), im: clamp(a.im + t0 * dy, yMin, yMax) },
    b: { re: clamp(a.re + t1 * dx, xMin, xMax), im: clamp(a.im + t1 * dy, yMin, yMax) },
  };
}

export class ComplexPlane extends Axes {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const imaginarySymbol = String(safeOpts.imaginarySymbol ?? 'i').normalize('NFC');

    const userTickFormatter = typeof safeOpts.tickFormatter === 'function' ? safeOpts.tickFormatter : null;
    const defaultTickFormatter = (val, axis) => {
      if (axis === 'y') {
        if (Math.abs(val) < 1e-10) return '0';
        if (Math.abs(val - 1) < 1e-10) return imaginarySymbol;
        if (Math.abs(val + 1) < 1e-10) return `-${imaginarySymbol}`;
        return `${formatTickNumber(val)}${imaginarySymbol}`.normalize('NFC');
      }
      return formatTickNumber(val).normalize('NFC');
    };

    super({
      idPrefix: 'complex_plane',
      xRange: [-4, 4, 1],
      yRange: [-3, 3, 1],
      showGrid: true,
      minorGridLines: 1,
      xLabel: 'Re',
      yLabel: 'Im',
      ...safeOpts,
      tickFormatter: userTickFormatter ?? defaultTickFormatter,
    });

    if (this.xScale !== 'linear' || this.yScale !== 'linear') {
      throw new RangeError(
        `ComplexPlane requires linear Re/Im axes, got xScale="${this.xScale}", yScale="${this.yScale}"`,
      );
    }

    this.imaginarySymbol = imaginarySymbol;
    this.showPolarGrid = Boolean(safeOpts.showPolarGrid ?? false);

    const polarRadiusStep = safeOpts.polarRadiusStep ?? 1;
    if (typeof polarRadiusStep !== 'number' || !Number.isFinite(polarRadiusStep) || polarRadiusStep <= 0) {
      throw new RangeError(`ComplexPlane polarRadiusStep must be finite > 0, got ${polarRadiusStep}`);
    }
    this.polarRadiusStep = polarRadiusStep;

    const polarAngleStepDeg = safeOpts.polarAngleStepDeg ?? 45;
    if (typeof polarAngleStepDeg !== 'number' || !Number.isFinite(polarAngleStepDeg) || polarAngleStepDeg <= 0 || polarAngleStepDeg > 180) {
      throw new RangeError(`ComplexPlane polarAngleStepDeg must be in (0, 180], got ${polarAngleStepDeg}`);
    }
    this.polarAngleStepDeg = polarAngleStepDeg;
    this.polarGridColor = safeOpts.polarGridColor ?? 'rgba(82, 82, 91, 0.35)';

    this.complexMapFn = resolveComplexMapFn(safeOpts.complexMapFn ?? null, 'ComplexPlane');

    const mapProgress = safeOpts.mapProgress ?? 0;
    if (typeof mapProgress !== 'number' || !Number.isFinite(mapProgress)) {
      throw new RangeError(`ComplexPlane mapProgress must be finite, got ${mapProgress}`);
    }
    this.mapProgress = mapProgress;

    this.showBackgroundGrid = Boolean(safeOpts.showBackgroundGrid ?? true);
    this.transformedGridColor = safeOpts.transformedGridColor ?? 'rgba(96, 165, 250, 0.45)';
    this.transformedImagGridColor = safeOpts.transformedImagGridColor ?? null;

    const gridSubdivisions = safeOpts.gridSubdivisions ?? 48;
    if (typeof gridSubdivisions !== 'number' || !Number.isInteger(gridSubdivisions) || gridSubdivisions < 4) {
      throw new RangeError(`ComplexPlane gridSubdivisions must be an integer >= 4, got ${gridSubdivisions}`);
    }
    this.gridSubdivisions = gridSubdivisions;

    const poleThreshold = safeOpts.poleThreshold ?? null;
    if (poleThreshold !== null && (typeof poleThreshold !== 'number' || !Number.isFinite(poleThreshold) || poleThreshold <= 0)) {
      throw new RangeError(`ComplexPlane poleThreshold must be null or finite > 0, got ${poleThreshold}`);
    }
    this.poleThreshold = poleThreshold;

    const maxMappedRadius = safeOpts.maxMappedRadius ?? null;
    if (maxMappedRadius !== null && (typeof maxMappedRadius !== 'number' || !Number.isFinite(maxMappedRadius) || maxMappedRadius <= 0)) {
      throw new RangeError(`ComplexPlane maxMappedRadius must be null or finite > 0, got ${maxMappedRadius}`);
    }
    this.maxMappedRadius = maxMappedRadius;

    this._initialComplexMapFn = this.complexMapFn;
  }

  saveState(opts = {}) {
    this._savedComplexMapFn = this.complexMapFn;
    return super.saveState(opts);
  }

  restoreState(opts = {}) {
    const res = super.restoreState(opts);
    this.complexMapFn = this._savedComplexMapFn;
    return res;
  }

  captureInitialState() {
    this._initialComplexMapFn = this.complexMapFn;
    return super.captureInitialState();
  }

  resetToInitialState() {
    this.complexMapFn = this._initialComplexMapFn;
    super.resetToInitialState();
  }

  _getSpanHypot() {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    return Math.hypot(xMax - xMin, yMax - yMin);
  }

  _getPoleThreshold() {
    return this.poleThreshold ?? this._getSpanHypot() * 1.5;
  }

  _getMaxMappedRadius() {
    return this.maxMappedRadius ?? this._getSpanHypot() * 6;
  }

  _resolveActiveMapFn() {
    if (typeof this.complexMapFn === 'string') {
      return resolveComplexMapFn(this.complexMapFn, 'ComplexPlane');
    }
    return typeof this.complexMapFn === 'function' ? this.complexMapFn : null;
  }

  n2p(z) {
    const c = normalizeComplex(z);
    return this.c2p(c.re, c.im);
  }

  numberToPoint(z) {
    return this.n2p(z);
  }

  p2n(px, py) {
    if (typeof px !== 'number' || !Number.isFinite(px) || typeof py !== 'number' || !Number.isFinite(py)) {
      throw new RangeError(`ComplexPlane.p2n requires finite (px, py), got (${px}, ${py})`);
    }
    const pt = this.p2c(px, py);
    return { re: normZero(pt.x), im: normZero(pt.y) };
  }

  pointToNumber(px, py) {
    return this.p2n(px, py);
  }

  /**
   * Map a complex number `z` under active `complexMapFn` blended by `progress` (`0..1`).
   * Returns `null` if mapped output is non-finite or exceeds `maxMappedRadius` (pole safety).
   */
  mapComplexPoint(z, progress = this.mapProgress) {
    const c = normalizeComplex(z);
    const p = Number.isFinite(progress) ? progress : 0;
    const fn = this._resolveActiveMapFn();
    if (!fn || Math.abs(p) <= EPS) {
      return { re: c.re, im: c.im };
    }
    let raw;
    try {
      raw = fn(c);
    } catch {
      return null;
    }
    const w = tryExtractRawComplex(raw);
    if (!w) return null;
    const maxR = this._getMaxMappedRadius();
    if (Math.hypot(w.re, w.im) > maxR) return null;
    const re = lerp(c.re, w.re, p);
    const im = lerp(c.im, w.im, p);
    if (!Number.isFinite(re) || !Number.isFinite(im)) return null;
    return { re: normZero(re), im: normZero(im) };
  }

  _samplePoleSafeBranches(sampleZAtU, steps, progress, applyMap = true, shouldClip = false, metaOut = null) {
    const poleThreshold = this._getPoleThreshold();
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;

    const evalAt = (u) => {
      const z = sampleZAtU(u);
      if (!z) return null;
      if (!applyMap) return z;
      return this.mapComplexPoint(z, progress);
    };

    const mapped = new Array(steps + 1);
    for (let i = 0; i <= steps; i++) {
      mapped[i] = evalAt(i / steps);
    }

    const branches = [];
    let current = [];
    let wasSplit = false;
    const flush = () => {
      if (current.length >= 2) branches.push(current);
      current = [];
    };

    for (let i = 0; i < steps; i++) {
      const w0 = mapped[i];
      const w1 = mapped[i + 1];
      if (!w0 || !w1) {
        wasSplit = true;
        flush();
        continue;
      }
      const dist = Math.hypot(w1.re - w0.re, w1.im - w0.im);
      if (dist > poleThreshold) {
        wasSplit = true;
        flush();
        continue;
      }
      if (applyMap && dist > poleThreshold * 0.4) {
        const wMid = evalAt((i + 0.5) / steps);
        if (!wMid) {
          wasSplit = true;
          flush();
          continue;
        }
        const d0 = Math.hypot(wMid.re - w0.re, wMid.im - w0.im);
        const d1 = Math.hypot(w1.re - wMid.re, w1.im - wMid.im);
        if (d0 > poleThreshold || d1 > poleThreshold || d0 + d1 > dist * 2.5) {
          wasSplit = true;
          flush();
          continue;
        }
      }

      if (!shouldClip) {
        if (current.length === 0) current.push(this.c2p(w0.re, w0.im));
        current.push(this.c2p(w1.re, w1.im));
      } else {
        const clipped = clipSegmentToRect(w0, w1, xMin, xMax, yMin, yMax);
        if (!clipped) {
          wasSplit = true;
          flush();
          continue;
        }
        if (clipped.t0 > 1e-9) {
          wasSplit = true;
          flush();
        }
        if (current.length === 0) current.push(this.c2p(clipped.a.re, clipped.a.im));
        current.push(this.c2p(clipped.b.re, clipped.b.im));
        if (clipped.t1 < 1 - 1e-9) {
          wasSplit = true;
          flush();
        }
      }
    }
    flush();
    if (metaOut && typeof metaOut === 'object') {
      metaOut.wasSplit = wasSplit || branches.length > 1;
    }
    return branches;
  }

  /**
   * Schedule a seek-invariant complex map transition on `timeline`.
   */
  animateComplexMap(timeline, fnOrPreset, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('ComplexPlane.animateComplexMap requires a valid Timeline instance');
    }
    const resolvedFn = resolveComplexMapFn(fnOrPreset, 'ComplexPlane.animateComplexMap');
    if (!resolvedFn) {
      throw new TypeError('ComplexPlane.animateComplexMap requires a function or COMPLEX_MAPS preset name');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const from = safeOpts.from ?? 0;
    const to = safeOpts.to ?? 1;
    if (typeof from !== 'number' || !Number.isFinite(from) || typeof to !== 'number' || !Number.isFinite(to)) {
      throw new RangeError(`ComplexPlane.animateComplexMap from/to must be finite, got [${from}, ${to}]`);
    }
    const duration = safeOpts.duration ?? 1.5;
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
      throw new RangeError(`ComplexPlane.animateComplexMap duration must be finite > 0, got ${duration}`);
    }
    const start = safeOpts.at !== undefined ? safeOpts.at : timeline.cursor;
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
      throw new RangeError(`ComplexPlane.animateComplexMap at must be finite >= 0, got ${start}`);
    }
    const ease = safeOpts.ease ?? 'power3.inOut';
    const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;
    const sfx = safeOpts.sfx !== undefined ? safeOpts.sfx : 'whoosh';

    if (typeof timeline.registerTarget === 'function') {
      timeline.registerTarget(this);
    }

    timeline.action(
      (p) => {
        this.complexMapFn = resolvedFn;
        this.mapProgress = normZero(lerp(from, to, p));
      },
      {
        target: this,
        at: start,
        duration,
        ease,
        persist: true,
        advance: shouldAdvance,
        sfx: sfx || undefined,
        label: safeOpts.label ?? `complex_map_${this.id}`,
      },
    );
    return timeline;
  }

  /**
   * Sample `tFn(t) -> z` over `tRange`, applying active `complexMapFn` if `applyMap !== false`.
   * Pole-safe discontinuity splitting. Supports `{ attach: true }` (default) and `{ attach: false }`.
   */
  plotComplexCurve(tFn, opts = {}) {
    if (typeof tFn !== 'function') {
      throw new TypeError('ComplexPlane.plotComplexCurve requires a function tFn(t)');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const tRange = safeOpts.tRange ?? [0, 1];
    if (!Array.isArray(tRange) || tRange.length < 2) {
      throw new RangeError('ComplexPlane.plotComplexCurve tRange must be [tMin, tMax]');
    }
    const [tMin, tMax] = tRange;
    if (typeof tMin !== 'number' || !Number.isFinite(tMin) || typeof tMax !== 'number' || !Number.isFinite(tMax) || tMax <= tMin) {
      throw new RangeError(`ComplexPlane.plotComplexCurve tRange invalid: [${tMin}, ${tMax}]`);
    }
    const rawSamples = safeOpts.samples ?? 180;
    if (typeof rawSamples !== 'number' || !Number.isFinite(rawSamples) || Math.floor(rawSamples) < 2) {
      throw new RangeError(`ComplexPlane.plotComplexCurve samples must be >= 2, got ${rawSamples}`);
    }
    const samples = Math.floor(rawSamples);
    const applyMap = safeOpts.applyMap !== false;
    const progress = safeOpts.mapProgress ?? this.mapProgress;
    const shouldClip = safeOpts.clip ?? this.clipPlots;

    const branchMeta = { wasSplit: false };
    const branches = this._samplePoleSafeBranches(
      (u) => {
        let raw;
        try {
          raw = tFn(lerp(tMin, tMax, u));
        } catch {
          return null;
        }
        return tryExtractRawComplex(raw);
      },
      samples,
      progress,
      applyMap,
      shouldClip,
      branchMeta,
    );

    const segments = [];
    const subpathBreaks = [];
    const closedSubpaths = [];
    for (const branch of branches) {
      subpathBreaks.push(segments.length);
      const first = branch[0];
      const last = branch[branch.length - 1];
      const endpointsMeet = branch.length >= 2
        && Math.hypot(first.x - last.x, first.y - last.y) < 1e-2;
      const isBranchClosed = Boolean(safeOpts.closed)
        && (!branchMeta.wasSplit || endpointsMeet);
      closedSubpaths.push(isBranchClosed);
      for (let j = 0; j < branch.length - 1; j++) {
        segments.push(lineSeg(branch[j], branch[j + 1]));
      }
    }

    const curve = new VectorPath({
      ...safeOpts,
      stroke: safeOpts.stroke ?? PALETTE.accentAmber,
      fill: safeOpts.fill ?? null,
      strokeWidth: safeOpts.strokeWidth ?? 2.5,
      lineDash: safeOpts.lineDash ?? [],
      segments,
      subpathBreaks,
      closedSubpaths,
    });
    if (safeOpts.attach !== false) {
      this.add(curve);
    }
    return curve;
  }

  /**
   * Plot complex points `zs` as crisp dots (plus optional formatted labels).
   * Supports `{ attach: true }` (default) and `{ attach: false }`.
   */
  plotComplexPoints(zs, opts = {}) {
    if (!Array.isArray(zs)) {
      throw new TypeError('ComplexPlane.plotComplexPoints requires an array of complex numbers');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const radius = safeOpts.radius ?? 5;
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`ComplexPlane.plotComplexPoints radius must be finite > 0, got ${radius}`);
    }
    const applyMap = safeOpts.applyMap !== false;
    const progress = safeOpts.mapProgress ?? this.mapProgress;
    const fill = safeOpts.fill ?? PALETTE.accentAmber;
    const stroke = safeOpts.stroke !== undefined ? safeOpts.stroke : PALETTE.bg;
    const strokeWidth = safeOpts.strokeWidth ?? 1.5;
    const showLabels = Boolean(safeOpts.showLabels ?? false);
    const shouldClip = safeOpts.clip ?? this.clipPlots;
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;

    const group = new Group({ idPrefix: 'complex_points' });
    for (let i = 0; i < zs.length; i++) {
      const c = normalizeComplex(zs[i]);
      const mapped = applyMap ? this.mapComplexPoint(c, progress) : c;
      if (!mapped) continue;
      if (shouldClip && (mapped.re < xMin || mapped.re > xMax || mapped.im < yMin || mapped.im > yMax)) {
        continue;
      }
      const pt = this.c2p(mapped.re, mapped.im);
      const dot = VectorPath.circle(pt.x, pt.y, radius, {
        fill,
        stroke,
        strokeWidth,
      });
      group.add(dot);

      if (showLabels) {
        const lbl = new TextNode({
          text: formatComplexLabel(mapped, {
            precision: safeOpts.precision ?? 2,
            imaginarySymbol: this.imaginarySymbol,
          }),
          x: pt.x + radius + 12,
          y: pt.y - radius - 10,
          fontSize: safeOpts.labelFontSize ?? 16,
          fontFamily: TYPOGRAPHY.mono,
          color: safeOpts.labelColor ?? PALETTE.ink,
          align: 'left',
          meta: { isPlotLabel: true },
        });
        group.add(lbl);
      }
    }

    if (safeOpts.attach !== false) {
      this.add(group);
    }
    return group;
  }

  /**
   * Draw a phasor arrow from the origin to `z` (mapped if `applyMap !== false`),
   * with optional polar angle arc and complex label.
   * Supports `{ attach: true }` (default) and `{ attach: false }`.
   */
  drawComplexVector(z, opts = {}) {
    const c = normalizeComplex(z);
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const applyMap = safeOpts.applyMap !== false;
    const progress = safeOpts.mapProgress ?? this.mapProgress;
    const mapped = applyMap ? this.mapComplexPoint(c, progress) : c;

    const group = new Group({ idPrefix: 'complex_vector' });
    if (!mapped) {
      if (safeOpts.attach !== false) this.add(group);
      return group;
    }

    const shouldClip = safeOpts.clip ?? this.clipPlots;
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;

    let startMath = { re: 0, im: 0 };
    let endMath = mapped;
    let originClipped = false;
    let tipClipped = false;

    if (shouldClip) {
      if (Math.hypot(mapped.re, mapped.im) < 1e-12) {
        if (0 < xMin || 0 > xMax || 0 < yMin || 0 > yMax) {
          if (safeOpts.attach !== false) this.add(group);
          return group;
        }
      } else {
        const clipped = clipSegmentToRect(startMath, endMath, xMin, xMax, yMin, yMax);
        if (!clipped) {
          if (safeOpts.attach !== false) this.add(group);
          return group;
        }
        startMath = clipped.a;
        endMath = clipped.b;
        originClipped = clipped.t0 > 1e-9;
        tipClipped = clipped.t1 < 1 - 1e-9;
      }
    }

    const origin = this.c2p(startMath.re, startMath.im);
    const tip = this.c2p(endMath.re, endMath.im);
    const color = safeOpts.color ?? PALETTE.accentAmber;
    const strokeWidth = safeOpts.strokeWidth ?? 2.8;

    const dx = tip.x - origin.x;
    const dy = tip.y - origin.y;
    const len = Math.hypot(dx, dy);

    // Optional polar angle arc from +Re axis to phasor (aligned to exact pixel-space shaft angle)
    if (safeOpts.showAngleArc && !originClipped && len > 8) {
      const pixelArg = Math.atan2(-(tip.y - origin.y), tip.x - origin.x);
      const arcR = Math.min(safeOpts.angleArcRadius ?? 34, len * 0.45);
      const arcSamples = 24;
      const arcPts = [];
      for (let i = 0; i <= arcSamples; i++) {
        const th = lerp(0, pixelArg, i / arcSamples);
        arcPts.push({
          x: origin.x + arcR * Math.cos(th),
          y: origin.y - arcR * Math.sin(th),
        });
      }
      const arcPath = VectorPath.fromPoints(arcPts, {
        closed: false,
        stroke: safeOpts.angleArcColor ?? PALETTE.accentSlate,
        strokeWidth: safeOpts.angleArcWidth ?? 1.8,
        fill: null,
      });
      group.add(arcPath);
    }

    // Shaft
    const headLen = (!tipClipped && len > 4) ? Math.min(13, len * 0.35) : 0;
    const ux = len > 1e-6 ? dx / len : 1;
    const uy = len > 1e-6 ? dy / len : 0;
    const shaftEnd = (!tipClipped && len > headLen)
      ? { x: tip.x - ux * headLen * 0.75, y: tip.y - uy * headLen * 0.75 }
      : tip;
    const shaft = VectorPath.line(origin, shaftEnd, {
      stroke: color,
      strokeWidth,
      lineCap: 'round',
    });
    group.add(shaft);

    // Arrowhead triangle
    if (headLen > 2) {
      const halfW = headLen * 0.45;
      const head = VectorPath.fromPoints(
        [
          tip,
          { x: tip.x - ux * headLen - uy * halfW, y: tip.y - uy * headLen + ux * halfW },
          { x: tip.x - ux * headLen + uy * halfW, y: tip.y - uy * headLen - ux * halfW },
        ],
        {
          closed: true,
          fill: color,
          stroke: color,
          strokeWidth: 1,
        },
      );
      group.add(head);
    }

    // Optional label
    const labelStr = safeOpts.label != null
      ? String(safeOpts.label).normalize('NFC')
      : (safeOpts.showLabel ? formatComplexLabel(mapped, { precision: safeOpts.precision ?? 2, imaginarySymbol: this.imaginarySymbol }) : null);
    if (labelStr && !tipClipped) {
      const offset = safeOpts.labelOffset ?? 22;
      const lbl = new TextNode({
        text: labelStr,
        x: tip.x + ux * offset + (ux >= 0 ? 6 : -6),
        y: tip.y + uy * offset,
        fontSize: safeOpts.labelFontSize ?? 18,
        fontFamily: TYPOGRAPHY.mono,
        color: safeOpts.labelColor ?? color,
        align: ux >= 0 ? 'left' : 'right',
        meta: { isPlotLabel: true },
      });
      group.add(lbl);
    }

    if (safeOpts.attach !== false) {
      this.add(group);
    }
    return group;
  }

  _drawPolarOverlay(ctx) {
    if (!this.showPolarGrid) return;
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const maxR = Math.hypot(Math.max(Math.abs(xMin), Math.abs(xMax)), Math.max(Math.abs(yMin), Math.abs(yMax)));
    const origin = this.c2p(0, 0);
    const pxPerX = this.width / (xMax - xMin);
    const pxPerY = this.height / (yMax - yMin);
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.rect(-halfW, -halfH, this.width, this.height);
    ctx.clip();

    ctx.strokeStyle = this.polarGridColor;
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);

    // Concentric polar circles (ellipses in pixel space if aspect != 1), capped at 200 rings
    const step = maxR / this.polarRadiusStep > 200 ? maxR / 200 : this.polarRadiusStep;
    for (let r = step; r <= maxR + 1e-9; r += step) {
      ctx.beginPath();
      const segs = 72;
      for (let i = 0; i <= segs; i++) {
        const th = (i / segs) * Math.PI * 2;
        const px = origin.x + r * Math.cos(th) * pxPerX;
        const py = origin.y - r * Math.sin(th) * pxPerY;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // Polar spokes
    ctx.beginPath();
    for (let deg = 0; deg < 360 - 1e-9; deg += this.polarAngleStepDeg) {
      const th = (deg * Math.PI) / 180;
      ctx.moveTo(origin.x, origin.y);
      ctx.lineTo(origin.x + maxR * Math.cos(th) * pxPerX, origin.y - maxR * Math.sin(th) * pxPerY);
    }
    ctx.stroke();

    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
    ctx.restore();
  }

  _drawWarpedGrid(ctx) {
    const fn = this._resolveActiveMapFn();
    const p = Number.isFinite(this.mapProgress) ? this.mapProgress : 0;
    if (!fn || Math.abs(p) <= EPS) return;

    const [xMin, xMax, xStepOpt] = this.xRange;
    const [yMin, yMax, yStepOpt] = this.yRange;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;

    const xTicks = generateLinearTicks(xMin, xMax, xStepOpt);
    const yTicks = generateLinearTicks(yMin, yMax, yStepOpt);
    const steps = this.gridSubdivisions;

    ctx.save();
    if (this.clipPlots) {
      ctx.beginPath();
      ctx.rect(-halfW, -halfH, this.width, this.height);
      ctx.clip();
    }

    const strokeBranches = (branches, strokeColor) => {
      if (branches.length === 0) return;
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (const branch of branches) {
        for (let i = 0; i < branch.length; i++) {
          const pt = branch[i];
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
      }
      ctx.stroke();
    };

    const vColor = this.transformedGridColor;
    const hColor = this.transformedImagGridColor ?? this.transformedGridColor;

    // Vertical lines Re(z) = xv
    for (const xv of xTicks) {
      const branches = this._samplePoleSafeBranches(
        (u) => ({ re: xv, im: lerp(yMin, yMax, u) }),
        steps,
        p,
        true,
        false,
      );
      strokeBranches(branches, vColor);
    }

    // Horizontal lines Im(z) = yv
    for (const yv of yTicks) {
      const branches = this._samplePoleSafeBranches(
        (u) => ({ re: lerp(xMin, xMax, u), im: yv }),
        steps,
        p,
        true,
        false,
      );
      strokeBranches(branches, hColor);
    }

    ctx.restore();
  }

  draw(ctx) {
    const hasActiveWarp = this._resolveActiveMapFn() != null && Math.abs(this.mapProgress ?? 0) > EPS;
    const prevShowGrid = this.showGrid;
    if (hasActiveWarp) {
      this.showGrid = this.showBackgroundGrid;
    }

    // Draw base axes & static grid
    super.draw(ctx);

    if (hasActiveWarp) {
      this.showGrid = prevShowGrid;
    }

    // Optional polar reference overlay
    this._drawPolarOverlay(ctx);

    // Live conformal warped grid overlay
    if (hasActiveWarp) {
      this._drawWarpedGrid(ctx);
    }
  }
}

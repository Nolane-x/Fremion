/**
 * VectorField2D — Deterministic RK4 Streamlines, Magnitude-Scaled Arrows & Scalar Backdrops
 * - Pure integer-frame evaluation (timeEval ?? t) with zero dt accumulators or unseeded randomness
 * - 4th-order Runge-Kutta streamline integration with Liang-Barsky domain clipping,
 *   stagnation guard, and clean pole/singularity termination (zero NaN spikes)
 * - Discrete scalar operator backdrops (magnitude, divergence, curl, potential) in Obsidian
 *   #060608 monochrome (#060608..#27272A) or capped (<= 0.45) #60A5FA / #EAB308 wash
 * - Supports both browser offscreen canvas drawImage and Node mock ctx.fillRect
 */

import { Node, deepClone } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { VectorPath } from './vector-path.js';

const VALID_DIRECTIONS = new Set(['both', 'forward', 'backward']);
const VALID_SEED_LAYOUTS = new Set(['grid', 'jittered']);
const VALID_BACKDROP_MODES = new Set(['none', 'potential', 'curl', 'divergence', 'magnitude']);
const MAX_BACKDROP_OPACITY = 0.45;
const EPS = 1e-12;

function normZero(v) {
  return v === 0 ? 0 : v;
}

function parseColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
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

function toHexColor(r, g, b) {
  const h = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function formatRgba(r, g, b, a) {
  const ri = Math.round(clamp(r, 0, 255));
  const gi = Math.round(clamp(g, 0, 255));
  const bi = Math.round(clamp(b, 0, 255));
  const alpha = clamp(a, 0, 1);
  if (alpha >= 0.9999) return toHexColor(ri, gi, bi);
  return `rgba(${ri}, ${gi}, ${bi}, ${Number(alpha.toFixed(4))})`;
}

function lerpColor(cA, cB, alpha) {
  const t = clamp(alpha, 0, 1);
  if (!cA && !cB) return PALETTE.ink;
  if (!cA) return cB;
  if (!cB) return cA;
  const pA = parseColor(cA);
  const pB = parseColor(cB);
  if (pA && pB) {
    return formatRgba(
      lerp(pA.r, pB.r, t),
      lerp(pA.g, pB.g, t),
      lerp(pA.b, pB.b, t),
      lerp(pA.a, pB.a, t),
    );
  }
  return t >= 0.5 ? cB : cA;
}

function normalizeVecOutput(raw) {
  if (Array.isArray(raw)) {
    return { vx: Number(raw[0]), vy: Number(raw[1]) };
  }
  if (raw && typeof raw === 'object') {
    return { vx: Number(raw.vx), vy: Number(raw.vy) };
  }
  return { vx: NaN, vy: NaN };
}

function normalizeRange(range, name) {
  if (!Array.isArray(range) || range.length < 2) {
    throw new RangeError(`VectorField2D ${name} must be [min, max]`);
  }
  const min = Number(range[0]);
  const max = Number(range[1]);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    throw new RangeError(`VectorField2D ${name} requires finite min < max, got [${range[0]}, ${range[1]}]`);
  }
  return [min, max];
}

function normalizePoint(p) {
  if (Array.isArray(p)) {
    return { x: Number(p[0]), y: Number(p[1]) };
  }
  if (p && typeof p === 'object') {
    return { x: Number(p.x), y: Number(p.y) };
  }
  return { x: NaN, y: NaN };
}

function normalizeSingularities(list, defaultRadius) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || typeof s !== 'object') {
      throw new TypeError(`VectorField2D singularity at index ${i} must be an object { x, y, radius? }`);
    }
    const sx = Number(s.x);
    const sy = Number(s.y);
    const sr = s.radius !== undefined ? Number(s.radius) : defaultRadius;
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
      throw new RangeError(`VectorField2D singularity at index ${i} has non-finite coordinates`);
    }
    if (!Number.isFinite(sr) || sr < 0) {
      throw new RangeError(`VectorField2D singularity radius must be >= 0, got ${sr}`);
    }
    out.push({ x: sx, y: sy, radius: sr });
  }
  return out;
}

/**
 * Liang-Barsky exit clip for segment (x0, y0) -> (x1, y1) starting inside [xMin, xMax] x [yMin, yMax].
 */
function clipExitToDomain(x0, y0, x1, y1, xMin, xMax, yMin, yMax) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - xMin, xMax - x0, y0 - yMin, yMax - y0];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) <= 1e-15) {
      if (q[i] < -1e-12) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  const exitT = clamp(t1, 0, 1);
  return {
    x: clamp(x0 + exitT * dx, xMin, xMax),
    y: clamp(y0 + exitT * dy, yMin, yMax),
  };
}

function clipSegmentToDomain(x0, y0, x1, y1, xMin, xMax, yMin, yMax) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - xMin, xMax - x0, y0 - yMin, yMax - y0];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) <= 1e-15) {
      if (q[i] < -1e-12) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  if (t0 > t1) return null;
  return {
    x0: clamp(x0 + t0 * dx, xMin, xMax),
    y0: clamp(y0 + t0 * dy, yMin, yMax),
    x1: clamp(x0 + t1 * dx, xMin, xMax),
    y1: clamp(y0 + t1 * dy, yMin, yMax),
  };
}

function normalizeJacobianMatrix(matrix) {
  if (!Array.isArray(matrix)) {
    throw new TypeError('computeLinearEigenmodes requires a 2x2 array [[a, b], [c, d]] or [a, b, c, d]');
  }
  let a;
  let b;
  let c;
  let d;
  if (matrix.length === 2 && Array.isArray(matrix[0]) && Array.isArray(matrix[1])) {
    if (matrix[0].length < 2 || matrix[1].length < 2) {
      throw new RangeError('computeLinearEigenmodes 2x2 matrix rows must each have 2 finite numbers');
    }
    a = matrix[0][0];
    b = matrix[0][1];
    c = matrix[1][0];
    d = matrix[1][1];
  } else if (matrix.length === 4 && !Array.isArray(matrix[0])) {
    [a, b, c, d] = matrix;
  } else {
    throw new RangeError('computeLinearEigenmodes matrix must be [[a, b], [c, d]] or [a, b, c, d]');
  }

  if (
    typeof a !== 'number' || !Number.isFinite(a)
    || typeof b !== 'number' || !Number.isFinite(b)
    || typeof c !== 'number' || !Number.isFinite(c)
    || typeof d !== 'number' || !Number.isFinite(d)
  ) {
    throw new RangeError('computeLinearEigenmodes matrix entries must be finite numbers');
  }

  return [
    [normZero(a), normZero(b)],
    [normZero(c), normZero(d)],
  ];
}

function classifyEigenStability(lambdaRe) {
  if (lambdaRe > 1e-9) return 'unstable';
  if (lambdaRe < -1e-9) return 'stable';
  return 'neutral';
}

function extractNullspaceVector(a, b, c, d, lambda, fallback = { x: 1, y: 0 }, minTol = 1e-12) {
  const c1x = b;
  const c1y = lambda - a;
  const c2x = lambda - d;
  const c2y = c;
  const n1 = Math.hypot(c1x, c1y);
  const n2 = Math.hypot(c2x, c2y);
  const vx = n1 >= n2 ? c1x : c2x;
  const vy = n1 >= n2 ? c1y : c2y;
  const len = Math.max(n1, n2);
  if (!Number.isFinite(len) || len < minTol) {
    return { x: fallback.x, y: fallback.y };
  }
  return { x: normZero(vx / len), y: normZero(vy / len) };
}

/**
 * Closed-form 2x2 linear eigenmode / eigenvector analyzer.
 * Handles real distinct, repeated/defective, complex conjugate, and zero matrices with zero NaNs.
 */
export function computeLinearEigenmodes(matrix) {
  const [[a, b], [c, d]] = normalizeJacobianMatrix(matrix);
  const trace = normZero(a + d);
  const determinant = normZero(a * d - b * c);
  const discriminant = normZero((a - d) * (a - d) + 4 * b * c);

  if (Math.abs(a) + Math.abs(b) + Math.abs(c) + Math.abs(d) < 1e-12) {
    return {
      kind: 'zero',
      trace: 0,
      determinant: 0,
      discriminant: 0,
      eigenvalues: [0, 0],
      eigenvectors: [
        { x: 1, y: 0, lambda: 0, stability: 'neutral' },
        { x: 0, y: 1, lambda: 0, stability: 'neutral' },
      ],
    };
  }

  const normSq = a * a + b * b + c * c + d * d;
  const discTol = normSq > 0 ? 1e-12 * normSq : 0;
  const vecTol = normSq > 0 ? Math.max(1e-24, 1e-12 * Math.sqrt(normSq)) : 1e-24;

  if (discriminant < -discTol) {
    const re = normZero(trace * 0.5);
    const im = normZero(Math.sqrt(-discriminant) * 0.5);
    return {
      kind: 'complex',
      trace,
      determinant,
      discriminant,
      eigenvalues: [
        { re, im },
        { re, im: normZero(-im) },
      ],
      eigenvectors: [],
    };
  }

  if (Math.abs(discriminant) <= discTol) {
    const lambda = normZero(trace * 0.5);
    const col0x = a - lambda;
    const col0y = c;
    const col1x = b;
    const col1y = d - lambda;
    const n0 = Math.hypot(col0x, col0y);
    const n1 = Math.hypot(col1x, col1y);
    let vx = 1;
    let vy = 0;
    if (Math.max(n0, n1) >= vecTol) {
      if (n0 >= n1) {
        vx = normZero(col0x / n0);
        vy = normZero(col0y / n0);
      } else {
        vx = normZero(col1x / n1);
        vy = normZero(col1y / n1);
      }
    }
    return {
      kind: 'repeated',
      trace,
      determinant,
      discriminant,
      eigenvalues: [lambda, lambda],
      eigenvectors: [
        { x: vx, y: vy, lambda, stability: classifyEigenStability(lambda) },
      ],
    };
  }

  const sqrtD = Math.sqrt(discriminant);
  const rootBig = trace >= 0 ? 0.5 * (trace + sqrtD) : 0.5 * (trace - sqrtD);
  const rootSmall = Math.abs(rootBig) > vecTol
    ? determinant / rootBig
    : 0.5 * (trace >= 0 ? trace - sqrtD : trace + sqrtD);
  const l1 = normZero(Math.max(rootBig, rootSmall));
  const l2 = normZero(Math.min(rootBig, rootSmall));

  const v1 = extractNullspaceVector(a, b, c, d, l1, { x: 1, y: 0 }, vecTol);
  const v2 = extractNullspaceVector(a, b, c, d, l2, { x: 0, y: 1 }, vecTol);

  return {
    kind: 'real',
    trace,
    determinant,
    discriminant,
    eigenvalues: [l1, l2],
    eigenvectors: [
      { x: v1.x, y: v1.y, lambda: l1, stability: classifyEigenStability(l1) },
      { x: v2.x, y: v2.y, lambda: l2, stability: classifyEigenStability(l2) },
    ],
  };
}

/**
 * Deterministic 4th-order Runge-Kutta (RK4) streamline integrator with
 * Liang-Barsky domain clipping, stagnation detection, and singularity safety.
 */
export function integrateStreamlineRK4(fn, startX, startY, opts = {}) {
  if (typeof fn !== 'function') {
    throw new TypeError('integrateStreamlineRK4 requires a function fn(x, y, t)');
  }

  const stepSize = opts.stepSize ?? 0.06;
  if (!Number.isFinite(stepSize) || stepSize <= 0) {
    throw new RangeError(`integrateStreamlineRK4 stepSize must be finite > 0, got ${stepSize}`);
  }

  const maxStepsRaw = opts.maxSteps ?? 140;
  if (!Number.isFinite(maxStepsRaw) || maxStepsRaw < 1) {
    throw new RangeError(`integrateStreamlineRK4 maxSteps must be >= 1, got ${maxStepsRaw}`);
  }
  const maxSteps = Math.floor(maxStepsRaw);

  const direction = opts.direction ?? 'both';
  if (!VALID_DIRECTIONS.has(direction)) {
    throw new RangeError(`integrateStreamlineRK4 unknown direction: ${String(direction)}`);
  }

  const x0 = Number(startX);
  const y0 = Number(startY);
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) {
    return [];
  }

  const t = Number.isFinite(opts.t) ? Number(opts.t) : 0;
  const normalizeSteps = opts.normalizeSteps !== undefined ? Boolean(opts.normalizeSteps) : true;
  const minMagnitude = opts.minMagnitude ?? 1e-5;
  const maxMagnitude = opts.maxMagnitude ?? 1e5;
  const singularityRadius = opts.singularityRadius ?? 0;

  if (!Number.isFinite(minMagnitude) || minMagnitude < 0) {
    throw new RangeError(`integrateStreamlineRK4 minMagnitude must be finite >= 0, got ${minMagnitude}`);
  }
  if (!Number.isFinite(maxMagnitude) || maxMagnitude <= 0) {
    throw new RangeError(`integrateStreamlineRK4 maxMagnitude must be finite > 0, got ${maxMagnitude}`);
  }
  if (!Number.isFinite(singularityRadius) || singularityRadius < 0) {
    throw new RangeError(`integrateStreamlineRK4 singularityRadius must be finite >= 0, got ${singularityRadius}`);
  }

  const hasDomain = opts.xRange != null && opts.yRange != null;
  let xMin = -Infinity;
  let xMax = Infinity;
  let yMin = -Infinity;
  let yMax = Infinity;
  if (hasDomain) {
    [xMin, xMax] = normalizeRange(opts.xRange, 'xRange');
    [yMin, yMax] = normalizeRange(opts.yRange, 'yRange');
  }

  const singularities = Array.isArray(opts.singularities)
    ? normalizeSingularities(opts.singularities, singularityRadius)
    : [];

  const inDomain = (x, y) => (
    !hasDomain || (x >= xMin && x <= xMax && y >= yMin && y <= yMax)
  );

  const inSingularity = (x, y) => {
    for (let i = 0; i < singularities.length; i++) {
      const s = singularities[i];
      const rad = s.radius ?? singularityRadius;
      if (rad > 0 && Math.hypot(x - s.x, y - s.y) < rad) {
        return true;
      }
    }
    return false;
  };

  const evalSample = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false };
    if (inSingularity(x, y)) return { ok: false };
    const { vx, vy } = normalizeVecOutput(fn(x, y, t));
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) return { ok: false };
    const mag = Math.hypot(vx, vy);
    if (!Number.isFinite(mag) || mag < minMagnitude || mag > maxMagnitude) {
      return { ok: false };
    }
    return {
      ok: true,
      dx: normalizeSteps ? vx / mag : vx,
      dy: normalizeSteps ? vy / mag : vy,
      mag,
    };
  };

  if (!inDomain(x0, y0)) return [];
  const seedSample = evalSample(x0, y0);
  if (!seedSample.ok) return [];

  const traceDirection = (sign) => {
    const pts = [{ x: x0, y: y0, mag: seedSample.mag }];
    let cx = x0;
    let cy = y0;
    const s = sign * stepSize;

    for (let n = 0; n < maxSteps; n++) {
      const k1 = evalSample(cx, cy);
      if (!k1.ok) break;

      const k2 = evalSample(cx + 0.5 * s * k1.dx, cy + 0.5 * s * k1.dy);
      if (!k2.ok) break;

      const k3 = evalSample(cx + 0.5 * s * k2.dx, cy + 0.5 * s * k2.dy);
      if (!k3.ok) break;

      const k4 = evalSample(cx + s * k3.dx, cy + s * k3.dy);
      if (!k4.ok) break;

      const nx = cx + (s / 6) * (k1.dx + 2 * k2.dx + 2 * k3.dx + k4.dx);
      const ny = cy + (s / 6) * (k1.dy + 2 * k2.dy + 2 * k3.dy + k4.dy);

      if (!Number.isFinite(nx) || !Number.isFinite(ny)) break;

      if (hasDomain && !inDomain(nx, ny)) {
        const clipped = clipExitToDomain(cx, cy, nx, ny, xMin, xMax, yMin, yMax);
        if (clipped && Math.hypot(clipped.x - cx, clipped.y - cy) > 1e-9 && !inSingularity(clipped.x, clipped.y)) {
          const cs = evalSample(clipped.x, clipped.y);
          pts.push({
            x: clipped.x,
            y: clipped.y,
            mag: cs.ok ? cs.mag : k1.mag,
          });
        }
        break;
      }

      const nextSample = evalSample(nx, ny);
      if (!nextSample.ok) break;

      if (Math.hypot(nx - cx, ny - cy) < EPS) break;
      if (pts.length >= 2) {
        const prev2 = pts[pts.length - 2];
        const twoStepPathLen = Math.hypot(nx - cx, ny - cy) + Math.hypot(cx - prev2.x, cy - prev2.y);
        if (Math.hypot(nx - prev2.x, ny - prev2.y) < 0.25 * twoStepPathLen) {
          break;
        }
      }

      pts.push({ x: nx, y: ny, mag: nextSample.mag });
      cx = nx;
      cy = ny;
    }

    return pts;
  };

  if (direction === 'forward') {
    return traceDirection(1);
  }
  if (direction === 'backward') {
    return traceDirection(-1);
  }

  const fwd = traceDirection(1);
  const bwd = traceDirection(-1);
  if (bwd.length <= 1) return fwd;
  if (fwd.length <= 1) return bwd.slice().reverse();
  return bwd.slice(1).reverse().concat(fwd);
}

/**
 * Evaluate discrete scalar differential/field operators at (x, y, t):
 * - 'none': 0
 * - 'magnitude': hypot(Fx, Fy)
 * - 'divergence': dFx/dx + dFy/dy (central finite difference)
 * - 'curl': dFy/dx - dFx/dy (central finite difference, 2D scalar vorticity)
 * - 'potential': potentialFn(x, y, t)
 */
export function sampleScalarOperator(
  fn,
  x,
  y,
  t = 0,
  mode = 'magnitude',
  fdEps = 1e-3,
  potentialFn = null,
  domainSpan = 1,
) {
  if (!VALID_BACKDROP_MODES.has(mode)) {
    throw new RangeError(`sampleScalarOperator unknown mode: ${String(mode)}`);
  }
  if (mode === 'none') return 0;

  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  const evalT = Number.isFinite(t) ? t : 0;

  if (mode === 'potential') {
    if (typeof potentialFn !== 'function') {
      throw new RangeError('sampleScalarOperator mode "potential" requires a potentialFn(x, y, t)');
    }
    const val = Number(potentialFn(x, y, evalT));
    return Number.isFinite(val) ? val : 0;
  }

  if (typeof fn !== 'function') {
    throw new TypeError('sampleScalarOperator requires a function fn(x, y, t)');
  }

  const sampleVec = (px, py) => {
    const { vx, vy } = normalizeVecOutput(fn(px, py, evalT));
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) return null;
    return { vx, vy };
  };

  if (mode === 'magnitude') {
    const v = sampleVec(x, y);
    if (!v) return 0;
    const m = Math.hypot(v.vx, v.vy);
    return Number.isFinite(m) ? m : 0;
  }

  const eps = Number.isFinite(fdEps) && fdEps > 0 ? fdEps : 1e-3;
  const span = Number.isFinite(domainSpan) && domainSpan > 0 ? domainSpan : 1;
  const delta = eps * Math.max(1e-4, span);

  const xp = sampleVec(x + delta, y);
  const xm = sampleVec(x - delta, y);
  const yp = sampleVec(x, y + delta);
  const ym = sampleVec(x, y - delta);
  if (!xp || !xm || !yp || !ym) return 0;

  const inv2d = 1 / (2 * delta);
  if (mode === 'divergence') {
    const dFxdx = (xp.vx - xm.vx) * inv2d;
    const dFydy = (yp.vy - ym.vy) * inv2d;
    const div = dFxdx + dFydy;
    return Number.isFinite(div) ? div : 0;
  }

  // mode === 'curl'
  const dFydx = (xp.vy - xm.vy) * inv2d;
  const dFxdy = (yp.vx - ym.vx) * inv2d;
  const curl = dFydx - dFxdy;
  return Number.isFinite(curl) ? curl : 0;
}

export class VectorField2D extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'vector_field', ...opts });

    if (typeof opts.fn !== 'function') {
      throw new TypeError('VectorField2D requires a function opts.fn(x, y, t)');
    }
    this.fn = opts.fn;
    this.potentialFn = opts.potentialFn ?? null;

    const width = opts.width ?? 840;
    const height = opts.height ?? 520;
    if (!Number.isFinite(width) || width <= 0) {
      throw new RangeError(`VectorField2D width must be finite > 0, got ${width}`);
    }
    if (!Number.isFinite(height) || height <= 0) {
      throw new RangeError(`VectorField2D height must be finite > 0, got ${height}`);
    }
    this.width = Number(width);
    this.height = Number(height);

    this.xRange = normalizeRange(opts.xRange ?? [-4, 4], 'xRange');
    this.yRange = normalizeRange(opts.yRange ?? [-2.5, 2.5], 'yRange');

    this.seed = opts.seed !== undefined && opts.seed !== null ? (Number(opts.seed) >>> 0) : 1337;

    // Arrow grid config
    this.showArrows = Boolean(opts.showArrows ?? true);
    const cols = opts.cols ?? 17;
    const rows = opts.rows ?? 11;
    if (!Number.isFinite(cols) || cols < 1) {
      throw new RangeError(`VectorField2D cols must be >= 1, got ${cols}`);
    }
    if (!Number.isFinite(rows) || rows < 1) {
      throw new RangeError(`VectorField2D rows must be >= 1, got ${rows}`);
    }
    this.cols = Math.floor(cols);
    this.rows = Math.floor(rows);

    const arrowScale = opts.arrowScale ?? 28;
    if (!Number.isFinite(arrowScale) || arrowScale <= 0) {
      throw new RangeError(`VectorField2D arrowScale must be > 0, got ${arrowScale}`);
    }
    this.arrowScale = Number(arrowScale);

    if (opts.maxMagnitudeRef !== undefined && opts.maxMagnitudeRef !== null) {
      if (!Number.isFinite(opts.maxMagnitudeRef) || opts.maxMagnitudeRef <= 0) {
        throw new RangeError(`VectorField2D maxMagnitudeRef must be > 0, got ${opts.maxMagnitudeRef}`);
      }
      this.maxMagnitudeRef = Number(opts.maxMagnitudeRef);
    } else {
      this.maxMagnitudeRef = null;
    }

    this.minArrowLength = Number.isFinite(opts.minArrowLength) ? Number(opts.minArrowLength) : 6;
    this.maxArrowLength = Number.isFinite(opts.maxArrowLength) ? Number(opts.maxArrowLength) : 34;
    this.headSize = Number.isFinite(opts.headSize) ? Number(opts.headSize) : 7;
    this.arrowColor = opts.arrowColor ?? PALETTE.ink;
    this.arrowWeakColor = opts.arrowWeakColor ?? PALETTE.inkDim;
    this.arrowStrongColor = opts.arrowStrongColor ?? null;
    this.arrowStrokeWidth = Number.isFinite(opts.arrowStrokeWidth) ? Number(opts.arrowStrokeWidth) : 1.6;

    // Streamline RK4 config
    this.showStreamlines = Boolean(opts.showStreamlines ?? true);
    if (opts.streamSeeds !== undefined && opts.streamSeeds !== null && !Array.isArray(opts.streamSeeds)) {
      throw new TypeError('VectorField2D streamSeeds must be an array or null');
    }
    if (Array.isArray(opts.streamSeeds)) {
      this.streamSeeds = opts.streamSeeds.map((entry, idx) => {
        const pt = normalizePoint(entry);
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
          throw new RangeError(`VectorField2D streamSeeds[${idx}] has non-finite coordinates`);
        }
        return pt;
      });
    } else {
      this.streamSeeds = null;
    }

    const streamGridCols = opts.streamGridCols ?? 9;
    const streamGridRows = opts.streamGridRows ?? 7;
    if (!Number.isFinite(streamGridCols) || streamGridCols < 1) {
      throw new RangeError(`VectorField2D streamGridCols must be >= 1, got ${streamGridCols}`);
    }
    if (!Number.isFinite(streamGridRows) || streamGridRows < 1) {
      throw new RangeError(`VectorField2D streamGridRows must be >= 1, got ${streamGridRows}`);
    }
    this.streamGridCols = Math.floor(streamGridCols);
    this.streamGridRows = Math.floor(streamGridRows);

    this.seedLayout = opts.seedLayout ?? 'grid';
    if (!VALID_SEED_LAYOUTS.has(this.seedLayout)) {
      throw new RangeError(`VectorField2D unknown seedLayout: ${String(this.seedLayout)}`);
    }

    const stepSize = opts.stepSize ?? 0.06;
    if (!Number.isFinite(stepSize) || stepSize <= 0) {
      throw new RangeError(`VectorField2D stepSize must be finite > 0, got ${stepSize}`);
    }
    this.stepSize = Number(stepSize);

    const maxSteps = opts.maxSteps ?? 140;
    if (!Number.isFinite(maxSteps) || maxSteps < 1) {
      throw new RangeError(`VectorField2D maxSteps must be >= 1, got ${maxSteps}`);
    }
    this.maxSteps = Math.floor(maxSteps);

    this.direction = opts.direction ?? 'both';
    if (!VALID_DIRECTIONS.has(this.direction)) {
      throw new RangeError(`VectorField2D unknown direction: ${String(this.direction)}`);
    }

    this.normalizeSteps = Boolean(opts.normalizeSteps ?? true);
    this.minMagnitude = Number.isFinite(opts.minMagnitude) ? Math.max(0, Number(opts.minMagnitude)) : 1e-5;
    this.maxMagnitude = Number.isFinite(opts.maxMagnitude) && opts.maxMagnitude > 0 ? Number(opts.maxMagnitude) : 1e5;
    this.singularityRadius = Number.isFinite(opts.singularityRadius) ? Math.max(0, Number(opts.singularityRadius)) : 0;

    if (opts.singularities !== undefined && opts.singularities !== null && !Array.isArray(opts.singularities)) {
      throw new TypeError('VectorField2D singularities must be an array');
    }
    this.singularities = normalizeSingularities(opts.singularities ?? [], this.singularityRadius);

    this.streamColor = opts.streamColor ?? PALETTE.accentSlate;
    this.streamStrokeWidth = Number.isFinite(opts.streamStrokeWidth) ? Number(opts.streamStrokeWidth) : 1.8;
    this.streamProgress = clamp(opts.streamProgress ?? 1, 0, 1);
    this.streamPhase = Number.isFinite(opts.streamPhase) ? Number(opts.streamPhase) : 0;
    this.streamDash = Array.isArray(opts.streamDash) ? opts.streamDash.map(Number) : [];

    // Scalar backdrop config
    this.backdropMode = opts.backdropMode ?? 'none';
    if (!VALID_BACKDROP_MODES.has(this.backdropMode)) {
      throw new RangeError(`VectorField2D unknown backdropMode: ${String(this.backdropMode)}`);
    }
    if (this.backdropMode === 'potential' && typeof this.potentialFn !== 'function') {
      throw new RangeError('VectorField2D backdropMode "potential" requires opts.potentialFn');
    }

    const res = opts.backdropResolution ?? [64, 40];
    if (!Array.isArray(res) || res.length < 2 || !Number.isFinite(res[0]) || !Number.isFinite(res[1]) || res[0] < 1 || res[1] < 1) {
      throw new RangeError('VectorField2D backdropResolution must be [cols >= 1, rows >= 1]');
    }
    this.backdropResolution = [Math.floor(res[0]), Math.floor(res[1])];

    this.backdropOpacity = clamp(opts.backdropOpacity ?? 0.26, 0, MAX_BACKDROP_OPACITY);
    this.backdropScale = (opts.backdropScale !== undefined && opts.backdropScale !== null && Number.isFinite(opts.backdropScale) && opts.backdropScale > 0)
      ? Number(opts.backdropScale)
      : null;
    this.monochromeBackdrop = Boolean(opts.monochromeBackdrop ?? false);
    this.positiveColor = opts.positiveColor ?? PALETTE.accentAmber;
    this.negativeColor = opts.negativeColor ?? PALETTE.accentSlate;
    this.fdEps = Number.isFinite(opts.fdEps) && opts.fdEps > 0 ? Number(opts.fdEps) : 1e-3;
    this.timeEval = (opts.timeEval !== undefined && opts.timeEval !== null && Number.isFinite(opts.timeEval))
      ? Number(opts.timeEval)
      : null;

    // Frame config
    this.clipToDomain = Boolean(opts.clipToDomain ?? true);
    this.showBorder = Boolean(opts.showBorder ?? true);
    this.borderColor = opts.borderColor ?? PALETTE.inkFaint;

    // W5-M3 Track 3B: Line Integral Convolution (LIC) texture backdrop
    this.showLic = Boolean(opts.showLic ?? false);
    const licRes = opts.licResolution ?? [128, 80];
    if (
      !Array.isArray(licRes)
      || licRes.length < 2
      || !Number.isInteger(licRes[0])
      || !Number.isInteger(licRes[1])
      || licRes[0] < 8
      || licRes[1] < 8
    ) {
      throw new RangeError('VectorField2D licResolution must be [cols >= 8, rows >= 8] integers');
    }
    this.licResolution = [licRes[0], licRes[1]];

    const licKernelLength = opts.licKernelLength ?? 15;
    if (!Number.isInteger(licKernelLength) || licKernelLength < 3) {
      throw new RangeError(`VectorField2D licKernelLength must be an integer >= 3, got ${licKernelLength}`);
    }
    this.licKernelLength = licKernelLength;

    if (opts.licStepSize !== undefined && opts.licStepSize !== null) {
      if (typeof opts.licStepSize !== 'number' || !Number.isFinite(opts.licStepSize) || opts.licStepSize <= 0) {
        throw new RangeError(`VectorField2D licStepSize must be finite > 0, got ${opts.licStepSize}`);
      }
      this.licStepSize = Number(opts.licStepSize);
    } else {
      this.licStepSize = null;
    }

    const licContrast = opts.licContrast ?? 0.35;
    if (typeof licContrast !== 'number' || !Number.isFinite(licContrast) || licContrast < 0 || licContrast > 1) {
      throw new RangeError(`VectorField2D licContrast must be finite in [0, 1], got ${licContrast}`);
    }
    this.licContrast = licContrast;

    const licOpacity = opts.licOpacity ?? 0.24;
    if (typeof licOpacity !== 'number' || !Number.isFinite(licOpacity) || licOpacity < 0 || licOpacity > MAX_BACKDROP_OPACITY) {
      throw new RangeError(`VectorField2D licOpacity must be finite in [0, ${MAX_BACKDROP_OPACITY}], got ${licOpacity}`);
    }
    this.licOpacity = licOpacity;

    if (opts.licSeed !== undefined && opts.licSeed !== null) {
      if (typeof opts.licSeed !== 'number' || !Number.isFinite(opts.licSeed)) {
        throw new RangeError(`VectorField2D licSeed must be a finite number, got ${opts.licSeed}`);
      }
      this.licSeed = Number(opts.licSeed) >>> 0;
    } else {
      this.licSeed = deriveSeed(this.seed, 'vector-field-lic');
    }

    // W5-M3 Track 3B: Advected particle ribbons (seek-invariant)
    this.showParticleRibbons = Boolean(opts.showParticleRibbons ?? false);
    if (this.showParticleRibbons) {
      this.isTimeDependent = true;
    }

    const particleCount = opts.particleCount ?? 48;
    if (!Number.isInteger(particleCount) || particleCount < 1 || particleCount > 500) {
      throw new RangeError(`VectorField2D particleCount must be an integer in [1, 500], got ${particleCount}`);
    }
    this.particleCount = particleCount;

    const ribbonLength = opts.ribbonLength ?? 10;
    if (!Number.isInteger(ribbonLength) || ribbonLength < 2 || ribbonLength > 32) {
      throw new RangeError(`VectorField2D ribbonLength must be an integer in [2, 32], got ${ribbonLength}`);
    }
    this.ribbonLength = ribbonLength;

    const particleSpeed = opts.particleSpeed ?? 1.0;
    if (typeof particleSpeed !== 'number' || !Number.isFinite(particleSpeed) || particleSpeed <= 0) {
      throw new RangeError(`VectorField2D particleSpeed must be finite > 0, got ${particleSpeed}`);
    }
    this.particleSpeed = particleSpeed;

    const particleLifetime = opts.particleLifetime ?? 2.5;
    if (typeof particleLifetime !== 'number' || !Number.isFinite(particleLifetime) || particleLifetime <= 0) {
      throw new RangeError(`VectorField2D particleLifetime must be finite > 0, got ${particleLifetime}`);
    }
    this.particleLifetime = particleLifetime;

    this.particleColor = opts.particleColor ?? PALETTE.ink;

    const particleStrokeWidth = opts.particleStrokeWidth ?? 1.6;
    if (typeof particleStrokeWidth !== 'number' || !Number.isFinite(particleStrokeWidth) || particleStrokeWidth < 0) {
      throw new RangeError(`VectorField2D particleStrokeWidth must be finite >= 0, got ${particleStrokeWidth}`);
    }
    this.particleStrokeWidth = particleStrokeWidth;

    const particleOpacity = opts.particleOpacity ?? 0.78;
    if (typeof particleOpacity !== 'number' || !Number.isFinite(particleOpacity) || particleOpacity < 0 || particleOpacity > 1) {
      throw new RangeError(`VectorField2D particleOpacity must be finite in [0, 1], got ${particleOpacity}`);
    }
    this.particleOpacity = particleOpacity;

    if (opts.particleSeed !== undefined && opts.particleSeed !== null) {
      if (typeof opts.particleSeed !== 'number' || !Number.isFinite(opts.particleSeed)) {
        throw new RangeError(`VectorField2D particleSeed must be a finite number, got ${opts.particleSeed}`);
      }
      this.particleSeed = Number(opts.particleSeed) >>> 0;
    } else {
      this.particleSeed = deriveSeed(this.seed, 'vector-field-particles');
    }

    // W5-M3 Track 3B: Linear eigenmode / eigenvector overlays
    this.showEigenmodes = Boolean(opts.showEigenmodes ?? (opts.jacobianMatrix != null));
    this.jacobianMatrix = (opts.jacobianMatrix !== undefined && opts.jacobianMatrix !== null)
      ? normalizeJacobianMatrix(opts.jacobianMatrix)
      : null;

    if (opts.eigenOrigin !== undefined && opts.eigenOrigin !== null) {
      const rawX = Array.isArray(opts.eigenOrigin) ? opts.eigenOrigin[0] : opts.eigenOrigin?.x;
      const rawY = Array.isArray(opts.eigenOrigin) ? opts.eigenOrigin[1] : opts.eigenOrigin?.y;
      if (typeof rawX !== 'number' || !Number.isFinite(rawX) || typeof rawY !== 'number' || !Number.isFinite(rawY)) {
        throw new RangeError('VectorField2D eigenOrigin must have finite [x, y] or { x, y } coordinates');
      }
      this.eigenOrigin = [normZero(rawX), normZero(rawY)];
    } else {
      this.eigenOrigin = [0, 0];
    }

    this.eigenPosColor = opts.eigenPosColor ?? PALETTE.accentAmber;
    this.eigenNegColor = opts.eigenNegColor ?? PALETTE.accentSlate;
    this.eigenNeutralColor = opts.eigenNeutralColor ?? PALETTE.inkMuted;

    const eigenStrokeWidth = opts.eigenStrokeWidth ?? 2.2;
    if (typeof eigenStrokeWidth !== 'number' || !Number.isFinite(eigenStrokeWidth) || eigenStrokeWidth < 0) {
      throw new RangeError(`VectorField2D eigenStrokeWidth must be finite >= 0, got ${eigenStrokeWidth}`);
    }
    this.eigenStrokeWidth = eigenStrokeWidth;
    this.showEigenLabels = Boolean(opts.showEigenLabels ?? true);

    // Internal _-prefixed caches (skipped by Node.captureInitialState)
    this._streamCache = null;
    this._streamCacheKey = '';
    this._streamFnRef = null;
    this._backdropCache = null;
    this._backdropCacheKey = '';
    this._backdropFnRef = null;
    this._backdropPotRef = null;
    this._backdropCanvas = null;
    this._licCache = null;
    this._licCacheKey = '';
    this._licFnRef = null;
    this._licCanvas = null;
    this._particleCache = null;
    this._particleCacheKey = '';
    this._particleFnRef = null;
  }

  /**
   * Convert mathematical domain coordinates (x, y) to local center-origin pixel coords (px, py).
   */
  c2p(x, y) {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const px = -this.width * 0.5 + ((x - xMin) / (xMax - xMin)) * this.width;
    const py = this.height * 0.5 - ((y - yMin) / (yMax - yMin)) * this.height;
    return { x: normZero(px), y: normZero(py) };
  }

  /**
   * Convert local center-origin pixel coords (px, py) to mathematical domain coordinates (x, y).
   */
  p2c(px, py) {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const x = xMin + ((px + this.width * 0.5) / this.width) * (xMax - xMin);
    const y = yMin + ((this.height * 0.5 - py) / this.height) * (yMax - yMin);
    return { x: normZero(x), y: normZero(y) };
  }

  _insideSingularity(x, y) {
    if (!Array.isArray(this.singularities)) return false;
    for (let i = 0; i < this.singularities.length; i++) {
      const s = this.singularities[i];
      const rad = s.radius ?? this.singularityRadius;
      if (rad > 0 && Math.hypot(x - s.x, y - s.y) < rad) {
        return true;
      }
    }
    return false;
  }

  /**
   * Evaluate vector field fn(x, y, t) with finiteness, magnitude-cutoff, and singularity guards.
   */
  sampleVector(x, y, t = 0) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { vx: 0, vy: 0, magnitude: 0, valid: false };
    }
    const evalT = Number.isFinite(t) ? t : 0;
    const { vx, vy } = normalizeVecOutput(this.fn(x, y, evalT));
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) {
      return { vx: 0, vy: 0, magnitude: 0, valid: false };
    }
    const mag = Math.hypot(vx, vy);
    const valid = Number.isFinite(mag)
      && mag >= this.minMagnitude
      && mag <= this.maxMagnitude
      && !this._insideSingularity(x, y);
    return {
      vx: normZero(vx),
      vy: normZero(vy),
      magnitude: Number.isFinite(mag) ? mag : 0,
      valid,
    };
  }

  /**
   * Evaluate discrete scalar operator (magnitude | divergence | curl | potential | none) at (x, y, t).
   */
  sampleScalar(x, y, t = 0, mode = this.backdropMode) {
    const span = Math.min(this.xRange[1] - this.xRange[0], this.yRange[1] - this.yRange[0]);
    return sampleScalarOperator(this.fn, x, y, t, mode, this.fdEps, this.potentialFn, span);
  }

  _resolveEvalTime(t) {
    if (this.timeEval !== null && this.timeEval !== undefined && Number.isFinite(this.timeEval)) {
      return Number(this.timeEval);
    }
    return Number.isFinite(t) ? Number(t) : 0;
  }

  _generateStreamSeeds() {
    if (Array.isArray(this.streamSeeds)) {
      return this.streamSeeds.map((s) => normalizePoint(s)).filter((s) => Number.isFinite(s.x) && Number.isFinite(s.y));
    }
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const cols = Math.max(1, Math.floor(this.streamGridCols));
    const rows = Math.max(1, Math.floor(this.streamGridRows));
    const dx = (xMax - xMin) / cols;
    const dy = (yMax - yMin) / rows;
    const prng = this.seedLayout === 'jittered'
      ? createPrng(deriveSeed(this.seed, 'vector-field-seeds'))
      : null;

    const seeds = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = xMin + (c + 0.5) * dx;
        const cy = yMin + (r + 0.5) * dy;
        if (prng) {
          const sx = clamp(cx + prng.float(-0.38 * dx, 0.38 * dx), xMin, xMax);
          const sy = clamp(cy + prng.float(-0.38 * dy, 0.38 * dy), yMin, yMax);
          seeds.push({ x: sx, y: sy });
        } else {
          seeds.push({ x: cx, y: cy });
        }
      }
    }
    return seeds;
  }

  _buildStreamCacheKey(evalT) {
    const seedSpec = Array.isArray(this.streamSeeds)
      ? JSON.stringify(this.streamSeeds)
      : `${this.seedLayout}:${this.streamGridCols}x${this.streamGridRows}:${this.seed}`;
    const singSpec = JSON.stringify(this.singularities ?? []);
    return [
      evalT,
      this.width,
      this.height,
      this.xRange[0],
      this.xRange[1],
      this.yRange[0],
      this.yRange[1],
      this.stepSize,
      this.maxSteps,
      this.direction,
      this.normalizeSteps ? 1 : 0,
      this.minMagnitude,
      this.maxMagnitude,
      this.singularityRadius,
      seedSpec,
      singSpec,
    ].join('|');
  }

  _ensureStreamCache(evalT) {
    const key = this._buildStreamCacheKey(evalT);
    if (this._streamCache && this._streamCacheKey === key && this._streamFnRef === this.fn) {
      return this._streamCache;
    }

    const seeds = this._generateStreamSeeds();
    const entries = [];
    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      const pts = integrateStreamlineRK4(this.fn, seed.x, seed.y, {
        t: evalT,
        xRange: this.xRange,
        yRange: this.yRange,
        stepSize: this.stepSize,
        maxSteps: this.maxSteps,
        direction: this.direction,
        normalizeSteps: this.normalizeSteps,
        minMagnitude: this.minMagnitude,
        maxMagnitude: this.maxMagnitude,
        singularityRadius: this.singularityRadius,
        singularities: this.singularities,
      });
      if (pts.length < 2) continue;

      const mapped = pts.map((p) => {
        const pc = this.c2p(p.x, p.y);
        return { x: p.x, y: p.y, px: pc.x, py: pc.y, mag: p.mag };
      });
      const path = VectorPath.fromPoints(
        mapped.map((p) => ({ x: p.px, y: p.py })),
        {
          stroke: this.streamColor,
          strokeWidth: this.streamStrokeWidth,
          lineCap: 'round',
          lineJoin: 'round',
        },
      );
      entries.push({ points: mapped, path });
    }

    this._streamCache = entries;
    this._streamCacheKey = key;
    this._streamFnRef = this.fn;
    return entries;
  }

  /**
   * Compute & cache deterministic RK4 streamlines at field time t.
   */
  computeStreamlines(t = undefined) {
    const evalT = t !== undefined ? (Number.isFinite(t) ? Number(t) : 0) : this._resolveEvalTime(0);
    return this._ensureStreamCache(evalT).map((entry) => entry.points);
  }

  _buildBackdropCacheKey(evalT) {
    const effOpacity = clamp(this.backdropOpacity ?? 0.26, 0, MAX_BACKDROP_OPACITY);
    return [
      evalT,
      this.backdropMode,
      this.width,
      this.height,
      this.xRange[0],
      this.xRange[1],
      this.yRange[0],
      this.yRange[1],
      this.backdropResolution[0],
      this.backdropResolution[1],
      effOpacity,
      this.backdropScale ?? 'auto',
      this.monochromeBackdrop ? 1 : 0,
      this.positiveColor,
      this.negativeColor,
      this.fdEps,
    ].join('|');
  }

  _ensureBackdropCache(evalT) {
    if (this.backdropMode === 'none') {
      this._backdropCache = null;
      this._backdropCacheKey = '';
      return null;
    }
    if (this.backdropMode === 'potential' && typeof this.potentialFn !== 'function') {
      throw new RangeError('VectorField2D backdropMode "potential" requires opts.potentialFn');
    }

    const key = this._buildBackdropCacheKey(evalT);
    if (
      this._backdropCache
      && this._backdropCacheKey === key
      && this._backdropFnRef === this.fn
      && this._backdropPotRef === this.potentialFn
    ) {
      return this._backdropCache;
    }

    const bCols = Math.max(1, Math.floor(this.backdropResolution[0]));
    const bRows = Math.max(1, Math.floor(this.backdropResolution[1]));
    const cellW = this.width / bCols;
    const cellH = this.height / bRows;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const effOpacity = clamp(this.backdropOpacity ?? 0.26, 0, MAX_BACKDROP_OPACITY);

    const scalars = new Float64Array(bCols * bRows);
    const absSorted = [];

    for (let r = 0; r < bRows; r++) {
      const pyCenter = -halfH + (r + 0.5) * cellH;
      for (let c = 0; c < bCols; c++) {
        const pxCenter = -halfW + (c + 0.5) * cellW;
        const dom = this.p2c(pxCenter, pyCenter);
        const s = this.sampleScalar(dom.x, dom.y, evalT, this.backdropMode);
        const val = Number.isFinite(s) ? s : 0;
        scalars[r * bCols + c] = val;
        absSorted.push(Math.abs(val));
      }
    }

    let scale = this.backdropScale;
    if (scale == null || !Number.isFinite(scale) || scale <= 0) {
      absSorted.sort((a, b) => a - b);
      const maxAbs = absSorted.length > 0 ? absSorted[absSorted.length - 1] : 0;
      const p90 = absSorted.length > 0
        ? absSorted[Math.min(absSorted.length - 1, Math.floor(0.9 * (absSorted.length - 1)))]
        : 0;
      scale = Math.max(1e-6, p90 > 1e-9 ? p90 : maxAbs);
    }

    const posRgb = parseColor(this.positiveColor) ?? parseColor(PALETTE.accentAmber);
    const negRgb = parseColor(this.negativeColor) ?? parseColor(PALETTE.accentSlate);
    const bgRgb = parseColor(PALETTE.bg);
    const monoHiRgb = parseColor(PALETTE.inkFaint);

    const cells = [];
    for (let r = 0; r < bRows; r++) {
      const py = -halfH + r * cellH;
      for (let c = 0; c < bCols; c++) {
        const px = -halfW + c * cellW;
        const s = scalars[r * bCols + c];
        const u = Math.tanh(s / scale);

        if (this.monochromeBackdrop) {
          const w = clamp(Math.abs(u), 0, 1) * (effOpacity / MAX_BACKDROP_OPACITY);
          if (w <= 0.005) continue;
          const color = toHexColor(
            lerp(bgRgb.r, monoHiRgb.r, w),
            lerp(bgRgb.g, monoHiRgb.g, w),
            lerp(bgRgb.b, monoHiRgb.b, w),
          );
          cells.push({ c, r, px: normZero(px), py: normZero(py), w: cellW, h: cellH, color });
        } else {
          const alpha = clamp(Math.abs(u) * effOpacity, 0, MAX_BACKDROP_OPACITY);
          if (alpha <= 0.002) continue;
          const rgb = u >= 0 ? posRgb : negRgb;
          const color = formatRgba(rgb.r, rgb.g, rgb.b, alpha * (rgb.a ?? 1));
          cells.push({ c, r, px: normZero(px), py: normZero(py), w: cellW, h: cellH, color });
        }
      }
    }

    // Update browser offscreen canvas if DOM canvas is available
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      if (!this._backdropCanvas) {
        this._backdropCanvas = document.createElement('canvas');
      }
      this._backdropCanvas.width = bCols;
      this._backdropCanvas.height = bRows;
      const bctx = this._backdropCanvas.getContext?.('2d');
      if (bctx) {
        bctx.clearRect(0, 0, bCols, bRows);
        for (let i = 0; i < cells.length; i++) {
          const cell = cells[i];
          bctx.fillStyle = cell.color;
          bctx.fillRect(cell.c, cell.r, 1, 1);
        }
      }
    }

    this._backdropCache = { bCols, bRows, cells };
    this._backdropCacheKey = key;
    this._backdropFnRef = this.fn;
    this._backdropPotRef = this.potentialFn;
    return this._backdropCache;
  }

  _computeArrowRecords(evalT) {
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const cols = Math.max(1, Math.floor(this.cols));
    const rows = Math.max(1, Math.floor(this.rows));
    const sx = this.width / (xMax - xMin);
    const sy = this.height / (yMax - yMin);
    const mRef = (this.maxMagnitudeRef !== null && this.maxMagnitudeRef !== undefined)
      ? this.maxMagnitudeRef
      : (28 / Math.max(1e-6, this.arrowScale));

    const arrows = [];
    for (let r = 0; r < rows; r++) {
      const y = yMin + ((r + 0.5) / rows) * (yMax - yMin);
      for (let c = 0; c < cols; c++) {
        const x = xMin + ((c + 0.5) / cols) * (xMax - xMin);
        const sample = this.sampleVector(x, y, evalT);
        if (!sample.valid) continue;

        const u = Math.tanh(sample.magnitude / Math.max(1e-9, mRef));
        const lenPx = lerp(this.minArrowLength, this.maxArrowLength, u);
        if (!Number.isFinite(lenPx) || lenPx <= 0.5) continue;

        const thetaPx = Math.atan2(-sample.vy * sy, sample.vx * sx);
        const ux = Math.cos(thetaPx);
        const uy = Math.sin(thetaPx);
        const center = this.c2p(x, y);
        const half = lenPx * 0.5;
        const tailX = center.x - ux * half;
        const tailY = center.y - uy * half;
        const tipX = center.x + ux * half;
        const tipY = center.y + uy * half;
        const hLen = Math.min(this.headSize, lenPx * 0.48);
        const wingAngle = (26 * Math.PI) / 180;
        const w1X = tipX - hLen * Math.cos(thetaPx - wingAngle);
        const w1Y = tipY - hLen * Math.sin(thetaPx - wingAngle);
        const w2X = tipX - hLen * Math.cos(thetaPx + wingAngle);
        const w2Y = tipY - hLen * Math.sin(thetaPx + wingAngle);

        let color = lerpColor(this.arrowWeakColor, this.arrowColor, u);
        if (this.arrowStrongColor && u > 0.65) {
          color = lerpColor(color, this.arrowStrongColor, (u - 0.65) / 0.35);
        }

        arrows.push({ tailX, tailY, tipX, tipY, w1X, w1Y, w2X, w2Y, color });
      }
    }
    return arrows;
  }

  _buildLicCacheKey(evalT) {
    const effOpacity = clamp(this.licOpacity ?? 0.24, 0, MAX_BACKDROP_OPACITY);
    return [
      evalT,
      this.width,
      this.height,
      this.xRange[0],
      this.xRange[1],
      this.yRange[0],
      this.yRange[1],
      this.licResolution[0],
      this.licResolution[1],
      this.licKernelLength,
      this.licStepSize ?? 'auto',
      this.licContrast,
      effOpacity,
      this.licSeed,
      this.minMagnitude,
      this.maxMagnitude,
      this.singularityRadius,
      JSON.stringify(this.singularities ?? []),
    ].join('|');
  }

  _ensureLicCache(evalT) {
    const key = this._buildLicCacheKey(evalT);
    if (this._licCache && this._licCacheKey === key && this._licFnRef === this.fn) {
      return this._licCache;
    }

    const cols = Math.max(8, Math.floor(this.licResolution[0]));
    const rows = Math.max(8, Math.floor(this.licResolution[1]));
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const dxCell = (xMax - xMin) / cols;
    const dyCell = (yMax - yMin) / rows;
    const cellW = this.width / cols;
    const cellH = this.height / rows;
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const step = (this.licStepSize !== null && Number.isFinite(this.licStepSize) && this.licStepSize > 0)
      ? this.licStepSize
      : 0.75 * Math.min(dxCell, dyCell);
    const halfK = Math.max(1, Math.floor(this.licKernelLength / 2));
    const effContrast = clamp(this.licContrast ?? 0.35, 0, 1);
    const effOpacity = clamp(this.licOpacity ?? 0.24, 0, MAX_BACKDROP_OPACITY);

    const prng = createPrng(this.licSeed);
    const noise = new Float32Array(cols * rows);
    for (let i = 0; i < noise.length; i++) {
      noise[i] = prng.next();
    }

    const sampleNoise = (x, y) => {
      const gc = clamp(((x - xMin) / (xMax - xMin)) * cols - 0.5, 0, cols - 1);
      const gr = clamp(((yMax - y) / (yMax - yMin)) * rows - 0.5, 0, rows - 1);
      const c0 = Math.floor(gc);
      const r0 = Math.floor(gr);
      const c1 = Math.min(cols - 1, c0 + 1);
      const r1 = Math.min(rows - 1, r0 + 1);
      const fc = gc - c0;
      const fr = gr - r0;
      const n00 = noise[r0 * cols + c0];
      const n10 = noise[r0 * cols + c1];
      const n01 = noise[r1 * cols + c0];
      const n11 = noise[r1 * cols + c1];
      return lerp(lerp(n00, n10, fc), lerp(n01, n11, fc), fr);
    };

    const bgRgb = parseColor(PALETTE.bg);
    const hiRgb = parseColor(PALETTE.inkDim);
    const intensities = new Float32Array(cols * rows);
    const cells = [];

    for (let r = 0; r < rows; r++) {
      const y0 = yMax - (r + 0.5) * dyCell;
      const py = -halfH + r * cellH;
      for (let c = 0; c < cols; c++) {
        const x0 = xMin + (c + 0.5) * dxCell;
        const px = -halfW + c * cellW;
        let acc = noise[r * cols + c];
        let wSum = 1.0;

        for (const sign of [1, -1]) {
          let cx = x0;
          let cy = y0;
          for (let k = 1; k <= halfK; k++) {
            const s1 = this.sampleVector(cx, cy, evalT);
            if (!s1.valid || s1.magnitude < 1e-12) break;
            const ux1 = s1.vx / s1.magnitude;
            const uy1 = s1.vy / s1.magnitude;
            const mx = cx + 0.5 * sign * step * ux1;
            const my = cy + 0.5 * sign * step * uy1;
            const s2 = this.sampleVector(mx, my, evalT);
            if (!s2.valid || s2.magnitude < 1e-12) break;
            const ux = s2.vx / s2.magnitude;
            const uy = s2.vy / s2.magnitude;
            const nx = cx + sign * step * ux;
            const ny = cy + sign * step * uy;
            if (!Number.isFinite(nx) || !Number.isFinite(ny)) break;
            if (nx < xMin || nx > xMax || ny < yMin || ny > yMax) break;
            if (this._insideSingularity(nx, ny)) break;
            const sNext = this.sampleVector(nx, ny, evalT);
            if (!sNext.valid) break;
            const wk = 0.5 * (1 + Math.cos((Math.PI * k) / (halfK + 1)));
            acc += wk * sampleNoise(nx, ny);
            wSum += wk;
            cx = nx;
            cy = ny;
          }
        }

        const raw = wSum > 0 ? acc / wSum : noise[r * cols + c];
        const stretched = clamp(0.5 + (raw - 0.5) * (1 + effContrast * 4), 0, 1);
        intensities[r * cols + c] = stretched;

        if (effOpacity > 0.002) {
          const color = formatRgba(
            lerp(bgRgb.r, hiRgb.r, stretched),
            lerp(bgRgb.g, hiRgb.g, stretched),
            lerp(bgRgb.b, hiRgb.b, stretched),
            effOpacity,
          );
          cells.push({ c, r, px: normZero(px), py: normZero(py), w: cellW, h: cellH, color });
        }
      }
    }

    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      if (!this._licCanvas) {
        this._licCanvas = document.createElement('canvas');
      }
      this._licCanvas.width = cols;
      this._licCanvas.height = rows;
      const lctx = this._licCanvas.getContext?.('2d');
      if (lctx) {
        lctx.clearRect(0, 0, cols, rows);
        for (let i = 0; i < cells.length; i++) {
          const cell = cells[i];
          lctx.fillStyle = cell.color;
          lctx.fillRect(cell.c, cell.r, 1, 1);
        }
      }
    }

    this._licCache = { cols, rows, intensities, cells };
    this._licCacheKey = key;
    this._licFnRef = this.fn;
    return this._licCache;
  }

  _buildParticleCacheKey(evalT) {
    return [
      evalT,
      this.width,
      this.height,
      this.xRange[0],
      this.xRange[1],
      this.yRange[0],
      this.yRange[1],
      this.particleCount,
      this.particleSeed,
      this.stepSize,
      this.maxSteps,
      this.normalizeSteps ? 1 : 0,
      this.minMagnitude,
      this.maxMagnitude,
      this.singularityRadius,
      JSON.stringify(this.singularities ?? []),
    ].join('|');
  }

  _ensureParticleCache(evalT) {
    const key = this._buildParticleCacheKey(evalT);
    if (this._particleCache && this._particleCacheKey === key && this._particleFnRef === this.fn) {
      return this._particleCache;
    }

    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const prng = createPrng(this.particleSeed);
    const trajectories = [];
    const trajMaxSteps = Math.max(this.maxSteps, 60);

    for (let i = 0; i < this.particleCount; i++) {
      const x0 = prng.float(xMin, xMax);
      const y0 = prng.float(yMin, yMax);
      const phase = prng.next();
      const pts = integrateStreamlineRK4(this.fn, x0, y0, {
        t: evalT,
        xRange: this.xRange,
        yRange: this.yRange,
        stepSize: this.stepSize,
        maxSteps: trajMaxSteps,
        direction: 'forward',
        normalizeSteps: this.normalizeSteps,
        minMagnitude: this.minMagnitude,
        maxMagnitude: this.maxMagnitude,
        singularityRadius: this.singularityRadius,
        singularities: this.singularities,
      });
      if (pts.length < 2) continue;

      const mapped = new Array(pts.length);
      const cumDist = new Float64Array(pts.length);
      let totalDist = 0;
      for (let k = 0; k < pts.length; k++) {
        const pc = this.c2p(pts[k].x, pts[k].y);
        mapped[k] = { x: pts[k].x, y: pts[k].y, px: pc.x, py: pc.y };
        if (k > 0) {
          totalDist += Math.hypot(pc.x - mapped[k - 1].px, pc.y - mapped[k - 1].py);
        }
        cumDist[k] = totalDist;
      }
      if (totalDist < 1e-6) continue;

      const uTable = new Float64Array(pts.length);
      for (let k = 0; k < pts.length; k++) {
        uTable[k] = cumDist[k] / totalDist;
      }
      trajectories.push({ phase, points: mapped, uTable, totalDist });
    }

    this._particleCache = trajectories;
    this._particleCacheKey = key;
    this._particleFnRef = this.fn;
    return trajectories;
  }

  _sampleTrajectoryAtU(traj, uTarget) {
    const u = clamp(uTarget, 0, 1);
    const uTable = traj.uTable;
    const pts = traj.points;
    let lo = 0;
    let hi = uTable.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (uTable[mid] <= u) lo = mid;
      else hi = mid;
    }
    const u0 = uTable[lo];
    const u1 = uTable[hi];
    const alpha = (u1 - u0) > 1e-12 ? clamp((u - u0) / (u1 - u0), 0, 1) : 0;
    return {
      px: normZero(lerp(pts[lo].px, pts[hi].px, alpha)),
      py: normZero(lerp(pts[lo].py, pts[hi].py, alpha)),
    };
  }

  _computeParticleRibbons(evalT) {
    const trajectories = this._ensureParticleCache(evalT);
    const ribbons = [];
    const baseOpacity = clamp(this.particleOpacity ?? 0.78, 0, 1);
    if (baseOpacity <= 0.002) return ribbons;

    const tailSpan = clamp(this.ribbonLength * 0.025, 0.05, 0.75);
    const segCount = Math.max(2, this.ribbonLength);

    for (let i = 0; i < trajectories.length; i++) {
      const traj = trajectories[i];
      const rawPhase = traj.phase + (evalT * this.particleSpeed) / Math.max(1e-6, this.particleLifetime);
      const uHead = rawPhase - Math.floor(rawPhase);
      if (uHead <= 1e-4) continue;

      const uTail = Math.max(0, uHead - tailSpan);
      if (uHead - uTail <= 1e-4) continue;

      const fadeIn = uHead < 0.08 ? uHead / 0.08 : 1;
      const fadeOut = uHead > 0.85 ? (1 - uHead) / 0.15 : 1;
      const envAlpha = baseOpacity * fadeIn * fadeOut;
      if (envAlpha <= 0.002) continue;

      const samples = new Array(segCount);
      for (let k = 0; k < segCount; k++) {
        const uk = lerp(uTail, uHead, k / (segCount - 1));
        samples[k] = this._sampleTrajectoryAtU(traj, uk);
      }
      ribbons.push({
        samples,
        head: samples[samples.length - 1],
        envAlpha,
      });
    }
    return ribbons;
  }

  /**
   * Compute 2x2 linear eigenmodes from explicit jacobianMatrix or central-finite-difference
   * Jacobian of this.fn(x, y, evalT) around this.eigenOrigin.
   */
  computeEigenmodes(t = undefined) {
    const evalT = t !== undefined ? (Number.isFinite(t) ? Number(t) : 0) : this._resolveEvalTime(0);
    if (this.jacobianMatrix != null) {
      return computeLinearEigenmodes(this.jacobianMatrix);
    }

    const ox = this.eigenOrigin[0];
    const oy = this.eigenOrigin[1];
    const span = Math.min(this.xRange[1] - this.xRange[0], this.yRange[1] - this.yRange[0]);
    const eps = Number.isFinite(this.fdEps) && this.fdEps > 0 ? this.fdEps : 1e-3;
    const delta = eps * Math.max(1e-4, span);
    const inv2d = 1 / (2 * delta);

    const xp = normalizeVecOutput(this.fn(ox + delta, oy, evalT));
    const xm = normalizeVecOutput(this.fn(ox - delta, oy, evalT));
    const yp = normalizeVecOutput(this.fn(ox, oy + delta, evalT));
    const ym = normalizeVecOutput(this.fn(ox, oy - delta, evalT));

    if (
      !Number.isFinite(xp.vx) || !Number.isFinite(xp.vy)
      || !Number.isFinite(xm.vx) || !Number.isFinite(xm.vy)
      || !Number.isFinite(yp.vx) || !Number.isFinite(yp.vy)
      || !Number.isFinite(ym.vx) || !Number.isFinite(ym.vy)
    ) {
      return computeLinearEigenmodes([[0, 0], [0, 0]]);
    }

    const a = (xp.vx - xm.vx) * inv2d;
    const b = (yp.vx - ym.vx) * inv2d;
    const c = (xp.vy - xm.vy) * inv2d;
    const d = (yp.vy - ym.vy) * inv2d;

    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) {
      return computeLinearEigenmodes([[0, 0], [0, 0]]);
    }

    return computeLinearEigenmodes([[a, b], [c, d]]);
  }

  _computeEigenOverlayRecords(evalT) {
    const analysis = this.computeEigenmodes(evalT);
    const [xMin, xMax] = this.xRange;
    const [yMin, yMax] = this.yRange;
    const ox = this.eigenOrigin[0];
    const oy = this.eigenOrigin[1];
    const cxDom = (xMin + xMax) * 0.5;
    const cyDom = (yMin + yMax) * 0.5;
    const far = 4 * Math.hypot(xMax - xMin, yMax - yMin) + 2 * Math.hypot(ox - cxDom, oy - cyDom);
    const originPx = this.c2p(ox, oy);
    const originInDomain = ox >= xMin - 1e-9 && ox <= xMax + 1e-9 && oy >= yMin - 1e-9 && oy <= yMax + 1e-9;

    const lines = [];
    for (let i = 0; i < analysis.eigenvectors.length; i++) {
      const ev = analysis.eigenvectors[i];
      const clipped = clipSegmentToDomain(
        ox - ev.x * far,
        oy - ev.y * far,
        ox + ev.x * far,
        oy + ev.y * far,
        xMin,
        xMax,
        yMin,
        yMax,
      );
      if (!clipped) continue;
      const p0 = this.c2p(clipped.x0, clipped.y0);
      const p1 = this.c2p(clipped.x1, clipped.y1);
      if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1) continue;

      let color = this.eigenNeutralColor;
      if (ev.stability === 'unstable') color = this.eigenPosColor;
      else if (ev.stability === 'stable') color = this.eigenNegColor;

      // Subscript digit 1 or 2 normalized to NFC
      const label = `\u03BB${i + 1} = ${Number(ev.lambda.toFixed(2))}`.normalize('NFC');
      const anchorStart = originInDomain ? originPx : p0;
      const estW = Math.max(24, label.length * 8.5);
      const padX = Math.min(this.width * 0.45, Math.max(36, estW * 0.5 + 8));
      const padY = Math.min(this.height * 0.45, 18);
      const lp = {
        x: clamp(lerp(anchorStart.x, p1.x, 0.72), -this.width * 0.5 + padX, this.width * 0.5 - padX),
        y: clamp(lerp(anchorStart.y, p1.y, 0.72) - 14, -this.height * 0.5 + padY, this.height * 0.5 - padY),
      };

      lines.push({
        index: i,
        ev,
        p0,
        p1,
        originPx,
        originInDomain,
        color,
        label,
        labelPos: lp,
      });
    }

    return { analysis, originPx, originInDomain, lines };
  }

  getAuditSubBounds(frame = 0) {
    const m = this.getWorldMatrix();
    const toWorldBox = (lx, ly, lw, lh) => {
      const p1 = { x: m[0] * lx + m[2] * ly + m[4], y: m[1] * lx + m[3] * ly + m[5] };
      const p2 = { x: m[0] * (lx + lw) + m[2] * ly + m[4], y: m[1] * (lx + lw) + m[3] * ly + m[5] };
      const p3 = { x: m[0] * (lx + lw) + m[2] * (ly + lh) + m[4], y: m[1] * (lx + lw) + m[3] * (ly + lh) + m[5] };
      const p4 = { x: m[0] * lx + m[2] * (ly + lh) + m[4], y: m[1] * lx + m[3] * (ly + lh) + m[5] };
      const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
      const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
      const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
      return {
        x: normZero(minX),
        y: normZero(minY),
        width: normZero(Math.max(0, maxX - minX)),
        height: normZero(Math.max(0, maxY - minY)),
      };
    };

    const subs = [
      {
        id: `${this.id}_domain`,
        kind: 'domain',
        ...toWorldBox(-this.width * 0.5, -this.height * 0.5, this.width, this.height),
      },
    ];

    const effFps = (Number.isFinite(this._stage?.fps) && this._stage.fps > 0)
      ? this._stage.fps
      : ((Number.isFinite(this.fps) && this.fps > 0) ? this.fps : LAYOUT.fps);
    const evalT = this._resolveEvalTime(Number.isFinite(frame) ? frame / effFps : 0);
    if (this.showEigenmodes && this.showEigenLabels) {
      const eig = this._computeEigenOverlayRecords(evalT);
      for (const line of eig.lines) {
        const estW = Math.max(24, line.label.length * 8.5);
        const estH = 16;
        subs.push({
          id: `${this.id}_eigen_${line.index}`,
          kind: 'eigen-label',
          label: line.label,
          ...toWorldBox(line.labelPos.x - estW * 0.5, line.labelPos.y - estH * 0.5, estW, estH),
        });
      }
    }

    return subs;
  }

  /**
   * Schedule deterministic streamline reveal/phase animation with motion-coupled SFX.
   */
  animateStreamlines(timeline, opts = {}) {
    if (!timeline || typeof timeline.to !== 'function') {
      throw new TypeError('VectorField2D.animateStreamlines requires a Timeline instance');
    }
    const ease = opts.ease ?? 'power3.inOut';
    resolveEasing(ease);

    const hasExplicitStart = opts.start !== undefined || opts.at !== undefined;
    const start = opts.start ?? opts.at ?? timeline.cursor ?? 0;
    const duration = opts.duration ?? 1.4;
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new RangeError(`VectorField2D.animateStreamlines duration must be > 0, got ${duration}`);
    }

    const fromProgress = clamp(opts.fromProgress ?? 0, 0, 1);
    const toProgress = clamp(opts.toProgress ?? 1, 0, 1);
    const phaseShift = Number.isFinite(opts.phaseShift) ? Number(opts.phaseShift) : 0;
    const sfx = opts.sfx !== undefined ? opts.sfx : 'whoosh';

    const hasPriorStreamTween = timeline.tweens.some(
      (tw) => tw.target === this && tw.props && 'streamProgress' in tw.props,
    );
    if (!hasPriorStreamTween) {
      this.streamProgress = fromProgress;
    }

    timeline.registerTarget(this);

    const props = { streamProgress: toProgress };
    const from = { streamProgress: fromProgress };
    if (phaseShift !== 0) {
      from.streamPhase = this.streamPhase;
      props.streamPhase = this.streamPhase + phaseShift;
    }

    timeline.to(this, props, {
      at: start,
      from,
      duration,
      ease,
      sfx,
      label: opts.label ?? `${this.id}_streamlines`,
      advance: opts.advance !== undefined ? opts.advance : !hasExplicitStart,
    });

    return timeline;
  }

  getLocalBounds() {
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    if (this.clipToDomain) {
      return {
        x: normZero(-halfW),
        y: normZero(-halfH),
        width: normZero(this.width),
        height: normZero(this.height),
      };
    }

    let minX = -halfW;
    let minY = -halfH;
    let maxX = halfW;
    let maxY = halfH;
    const evalT = this._resolveEvalTime(0);

    if (this.showArrows) {
      const arrows = this._computeArrowRecords(evalT);
      const pad = Math.max(0, this.arrowStrokeWidth * 0.5);
      for (let i = 0; i < arrows.length; i++) {
        const a = arrows[i];
        minX = Math.min(minX, a.tailX - pad, a.tipX - pad, a.w1X - pad, a.w2X - pad);
        minY = Math.min(minY, a.tailY - pad, a.tipY - pad, a.w1Y - pad, a.w2Y - pad);
        maxX = Math.max(maxX, a.tailX + pad, a.tipX + pad, a.w1X + pad, a.w2X + pad);
        maxY = Math.max(maxY, a.tailY + pad, a.tipY + pad, a.w1Y + pad, a.w2Y + pad);
      }
    }

    const prog = clamp(this.streamProgress ?? 1, 0, 1);
    if (this.showStreamlines && prog > 1e-6) {
      const entries = this._ensureStreamCache(evalT);
      for (let i = 0; i < entries.length; i++) {
        const basePath = entries[i].path;
        basePath.stroke = this.streamColor;
        basePath.strokeWidth = this.streamStrokeWidth;
        const activePath = prog >= 1 - 1e-6
          ? basePath
          : basePath.subcurve(0, prog, { byArcLength: true });
        if (activePath.segments.length === 0) continue;
        const b = activePath.getLocalBounds({ includeStroke: true });
        if (b.width === 0 && b.height === 0) continue;
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
    }

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  draw(ctx, t = 0) {
    const evalT = this._resolveEvalTime(t);
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;

    ctx.save();
    if (this.clipToDomain) {
      ctx.beginPath();
      ctx.rect(-halfW, -halfH, this.width, this.height);
      ctx.clip();
    }

    // 1. Optional Scalar Field Backdrop
    if (this.backdropMode !== 'none') {
      const backdrop = this._ensureBackdropCache(evalT);
      if (backdrop) {
        if (this._backdropCanvas && typeof ctx.drawImage === 'function') {
          ctx.drawImage(this._backdropCanvas, -halfW, -halfH, this.width, this.height);
        } else {
          for (let i = 0; i < backdrop.cells.length; i++) {
            const cell = backdrop.cells[i];
            ctx.fillStyle = cell.color;
            ctx.fillRect(cell.px, cell.py, cell.w, cell.h);
          }
        }
      }
    }

    // 2. Deterministic Line Integral Convolution (LIC) Texture Backdrop
    if (this.showLic) {
      const lic = this._ensureLicCache(evalT);
      if (lic) {
        if (this._licCanvas && typeof ctx.drawImage === 'function') {
          ctx.drawImage(this._licCanvas, -halfW, -halfH, this.width, this.height);
        } else {
          for (let i = 0; i < lic.cells.length; i++) {
            const cell = lic.cells[i];
            ctx.fillStyle = cell.color;
            ctx.fillRect(cell.px, cell.py, cell.w, cell.h);
          }
        }
      }
    }

    // 3. Linear Eigenmode / Eigenvector Overlays
    if (this.showEigenmodes && this.eigenStrokeWidth > 0) {
      const eig = this._computeEigenOverlayRecords(evalT);
      ctx.save();
      ctx.lineWidth = this.eigenStrokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 0; i < eig.lines.length; i++) {
        const line = eig.lines[i];
        ctx.strokeStyle = line.color;
        ctx.fillStyle = line.color;
        ctx.beginPath();
        ctx.moveTo(line.p0.x, line.p0.y);
        ctx.lineTo(line.p1.x, line.p1.y);
        ctx.stroke();

        // Directional stability arrows along each half-ray from eigenOrigin
        if (line.ev.stability !== 'neutral' && line.originInDomain) {
          const outward = line.ev.stability === 'unstable' ? 1 : -1;
          const headLen = Math.max(7, this.eigenStrokeWidth * 4);
          const wingAngle = (26 * Math.PI) / 180;
          for (const endpoint of [line.p0, line.p1]) {
            const rdx = endpoint.x - line.originPx.x;
            const rdy = endpoint.y - line.originPx.y;
            const rLen = Math.hypot(rdx, rdy);
            if (rLen < headLen * 2) continue;
            const ux = rdx / rLen;
            const uy = rdy / rLen;
            const ax = lerp(line.originPx.x, endpoint.x, 0.55);
            const ay = lerp(line.originPx.y, endpoint.y, 0.55);
            const theta = Math.atan2(outward * uy, outward * ux);
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax - headLen * Math.cos(theta - wingAngle), ay - headLen * Math.sin(theta - wingAngle));
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax - headLen * Math.cos(theta + wingAngle), ay - headLen * Math.sin(theta + wingAngle));
            ctx.stroke();
          }
        }

        if (this.showEigenLabels && typeof ctx.fillText === 'function') {
          ctx.font = '600 13px "Be Vietnam Pro", "Inter", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = line.color;
          ctx.fillText(line.label, line.labelPos.x, line.labelPos.y);
        }
      }

      if (eig.originInDomain && (eig.lines.length > 0 || eig.analysis.kind === 'complex')) {
        ctx.fillStyle = eig.analysis.kind === 'complex' ? this.eigenNeutralColor : PALETTE.inkPure;
        ctx.beginPath();
        if (typeof ctx.arc === 'function') {
          ctx.arc(eig.originPx.x, eig.originPx.y, Math.max(3, this.eigenStrokeWidth * 1.5), 0, Math.PI * 2);
        } else {
          ctx.rect(eig.originPx.x - 3, eig.originPx.y - 3, 6, 6);
        }
        ctx.fill();
      }
      ctx.restore();
    }

    // 4. Deterministic RK4 Streamlines
    const prog = clamp(this.streamProgress ?? 1, 0, 1);
    if (this.showStreamlines && prog > 1e-6 && this.streamStrokeWidth > 0) {
      const entries = this._ensureStreamCache(evalT);
      const dash = Array.isArray(this.streamDash) ? this.streamDash : [];
      const dashOffset = normZero(-(Number.isFinite(this.streamPhase) ? this.streamPhase : 0));
      for (let i = 0; i < entries.length; i++) {
        const basePath = entries[i].path;
        const activePath = prog >= 1 - 1e-6
          ? basePath
          : basePath.subcurve(0, prog, { byArcLength: true });
        if (!activePath.segments || activePath.segments.length === 0) continue;
        activePath.stroke = this.streamColor;
        activePath.strokeWidth = this.streamStrokeWidth;
        activePath.lineDash = dash;
        activePath.lineDashOffset = dashOffset;
        activePath.draw(ctx);
      }
    }

    // 5. Advected Particle Ribbons (Seek-Invariant)
    if (this.showParticleRibbons && this.particleStrokeWidth > 0) {
      const ribbons = this._computeParticleRibbons(evalT);
      const pRgb = parseColor(this.particleColor) ?? parseColor(PALETTE.ink);
      if (ribbons.length > 0) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = this.particleStrokeWidth;
        for (let i = 0; i < ribbons.length; i++) {
          const rib = ribbons[i];
          const segs = rib.samples.length - 1;
          for (let k = 0; k < segs; k++) {
            const frac = (k + 1) / segs;
            const alpha = clamp(frac * frac * rib.envAlpha, 0, 1);
            if (alpha <= 0.002) continue;
            ctx.strokeStyle = formatRgba(pRgb.r, pRgb.g, pRgb.b, alpha * (pRgb.a ?? 1));
            ctx.beginPath();
            ctx.moveTo(rib.samples[k].px, rib.samples[k].py);
            ctx.lineTo(rib.samples[k + 1].px, rib.samples[k + 1].py);
            ctx.stroke();
          }
          ctx.fillStyle = formatRgba(pRgb.r, pRgb.g, pRgb.b, rib.envAlpha * (pRgb.a ?? 1));
          const hr = 1.1 * this.particleStrokeWidth;
          ctx.beginPath();
          if (typeof ctx.arc === 'function') {
            ctx.arc(rib.head.px, rib.head.py, hr, 0, Math.PI * 2);
          } else {
            ctx.rect(rib.head.px - hr, rib.head.py - hr, 2 * hr, 2 * hr);
          }
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // 6. Magnitude-Scaled Vector Arrows
    if (this.showArrows && this.arrowStrokeWidth > 0) {
      const arrows = this._computeArrowRecords(evalT);
      ctx.lineWidth = this.arrowStrokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 0; i < arrows.length; i++) {
        const a = arrows[i];
        ctx.strokeStyle = a.color;
        ctx.beginPath();
        ctx.moveTo(a.tailX, a.tailY);
        ctx.lineTo(a.tipX, a.tipY);
        ctx.moveTo(a.w1X, a.w1Y);
        ctx.lineTo(a.tipX, a.tipY);
        ctx.lineTo(a.w2X, a.w2Y);
        ctx.stroke();
      }
    }

    ctx.restore();

    // 7. Optional Domain Border Frame
    if (this.showBorder) {
      ctx.save();
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(-halfW, -halfH, this.width, this.height);
      ctx.stroke();
      ctx.restore();
    }
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new VectorField2D({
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
      fn: this.fn,
      potentialFn: this.potentialFn,
      width: this.width,
      height: this.height,
      xRange: [...this.xRange],
      yRange: [...this.yRange],
      seed: this.seed,
      showArrows: this.showArrows,
      cols: this.cols,
      rows: this.rows,
      arrowScale: this.arrowScale,
      maxMagnitudeRef: this.maxMagnitudeRef,
      minArrowLength: this.minArrowLength,
      maxArrowLength: this.maxArrowLength,
      headSize: this.headSize,
      arrowColor: this.arrowColor,
      arrowWeakColor: this.arrowWeakColor,
      arrowStrongColor: this.arrowStrongColor,
      arrowStrokeWidth: this.arrowStrokeWidth,
      showStreamlines: this.showStreamlines,
      streamSeeds: this.streamSeeds ? deepClone(this.streamSeeds) : null,
      streamGridCols: this.streamGridCols,
      streamGridRows: this.streamGridRows,
      seedLayout: this.seedLayout,
      stepSize: this.stepSize,
      maxSteps: this.maxSteps,
      direction: this.direction,
      normalizeSteps: this.normalizeSteps,
      minMagnitude: this.minMagnitude,
      maxMagnitude: this.maxMagnitude,
      singularityRadius: this.singularityRadius,
      singularities: deepClone(this.singularities),
      streamColor: this.streamColor,
      streamStrokeWidth: this.streamStrokeWidth,
      streamProgress: this.streamProgress,
      streamPhase: this.streamPhase,
      streamDash: [...this.streamDash],
      backdropMode: this.backdropMode,
      backdropResolution: [...this.backdropResolution],
      backdropOpacity: this.backdropOpacity,
      backdropScale: this.backdropScale,
      monochromeBackdrop: this.monochromeBackdrop,
      positiveColor: this.positiveColor,
      negativeColor: this.negativeColor,
      fdEps: this.fdEps,
      timeEval: this.timeEval,
      clipToDomain: this.clipToDomain,
      showBorder: this.showBorder,
      borderColor: this.borderColor,
      showLic: this.showLic,
      licResolution: [...this.licResolution],
      licKernelLength: this.licKernelLength,
      licStepSize: this.licStepSize,
      licContrast: this.licContrast,
      licOpacity: this.licOpacity,
      licSeed: this.licSeed,
      showParticleRibbons: this.showParticleRibbons,
      particleCount: this.particleCount,
      ribbonLength: this.ribbonLength,
      particleSpeed: this.particleSpeed,
      particleLifetime: this.particleLifetime,
      particleColor: this.particleColor,
      particleStrokeWidth: this.particleStrokeWidth,
      particleOpacity: this.particleOpacity,
      particleSeed: this.particleSeed,
      showEigenmodes: this.showEigenmodes,
      jacobianMatrix: this.jacobianMatrix ? deepClone(this.jacobianMatrix) : null,
      eigenOrigin: [...this.eigenOrigin],
      eigenPosColor: this.eigenPosColor,
      eigenNegColor: this.eigenNegColor,
      eigenNeutralColor: this.eigenNeutralColor,
      eigenStrokeWidth: this.eigenStrokeWidth,
      showEigenLabels: this.showEigenLabels,
    });
    return this._finalizeCopy(cloned, safeOpts);
  }
}

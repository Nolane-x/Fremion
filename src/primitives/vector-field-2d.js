/**
 * VectorField2D — Deterministic RK4 Streamlines, Magnitude-Scaled Arrows & Scalar Backdrops
 * - Pure integer-frame evaluation (timeEval ?? t) with zero dt accumulators or unseeded randomness
 * - 4th-order Runge-Kutta streamline integration with Liang-Barsky domain clipping,
 *   stagnation guard, and clean pole/singularity termination (zero NaN spikes)
 * - Discrete scalar operator backdrops (magnitude, divergence, curl, potential) in Obsidian
 *   #060608 monochrome (#060608..#27272A) or capped (<= 0.45) #60A5FA / #EAB308 wash
 * - Supports both browser offscreen canvas drawImage and Node mock ctx.fillRect
 */

import { Node } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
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

    // Internal _-prefixed caches (skipped by Node.captureInitialState)
    this._streamCache = null;
    this._streamCacheKey = '';
    this._streamFnRef = null;
    this._backdropCache = null;
    this._backdropCacheKey = '';
    this._backdropFnRef = null;
    this._backdropPotRef = null;
    this._backdropCanvas = null;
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

    // 2. Magnitude-Scaled Vector Arrows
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

    // 3. Deterministic RK4 Streamlines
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

    ctx.restore();

    // 4. Optional Domain Border Frame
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
}

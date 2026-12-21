/**
 * Analytical Probability Distributions & Statistical Plot Primitives (ADR-041 / W9-M5)
 * - High-precision special math: `logGamma`, `erf`, `erfc`, `regularizedIncompleteGamma`, `regularizedIncompleteBeta`
 * - 8 exact distributions (`DISTRIBUTION_NAMES` + `createDistribution`):
 *   Normal, Student's t, Chi-Square, Exponential, Beta, Uniform, Binomial, Poisson
 * - `DistributionPlot` (continuous PDF/CDF + discrete PMF/CDF + tail/interval shading + markers)
 * - `computeBoxStats` + `BoxPlot` (Tukey 5-number summary, notches, mean diamond, outliers, vertical/horizontal)
 * - `ViolinPlot` (symmetric Gaussian KDE reusing `computeSilvermanBandwidth`/`evaluateKde` from `live-histogram.js`)
 *
 * Constitutional invariants:
 * - 100% browser-safe Pure JS ESM (deterministic, zero external or Node-only imports).
 * - NFC-normalized Vietnamese/Unicode strings via `normalizeNfc`.
 * - Obsidian Editorial palette & VisualAuditor compatibility.
 */

import { Group, deepClone } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { Axes } from './axes.js';
import { VectorPath } from './vector-path.js';
import { TextNode, normalizeNfc, resolveFontFamily } from './text-node.js';
import { computeSilvermanBandwidth, evaluateKde } from './live-histogram.js';

const SQRT_TWO_PI = Math.sqrt(2 * Math.PI);
const LN_SQRT_TWO_PI = 0.5 * Math.log(2 * Math.PI);

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function assertFiniteNumber(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return val;
}

function assertPositiveFinite(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    throw new RangeError(`${label} must be a positive finite number, got ${val}`);
  }
  return val;
}

function assertProbability(p, label) {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
    throw new RangeError(`${label} must be a finite probability in [0, 1], got ${p}`);
  }
  return p;
}

function assertUnitInterval(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
    throw new RangeError(`${label} must be a finite number in [0, 1], got ${val}`);
  }
  return val;
}

function assertNonNegativeFinite(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new RangeError(`${label} must be a finite number >= 0, got ${val}`);
  }
  return val;
}

function validateRange2(range, label) {
  if (!Array.isArray(range) || range.length < 2) {
    throw new RangeError(`${label} must be [min, max], got ${range}`);
  }
  const lo = range[0];
  const hi = range[1];
  if (typeof lo !== 'number' || typeof hi !== 'number' || !Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
    throw new RangeError(`${label} invalid: [${lo}, ${hi}]`);
  }
  return [...range];
}

function sanitizeRevealProgress(val) {
  const n = val === null || val === undefined || val === '' ? NaN : Number(val);
  return Number.isFinite(n) ? clamp(n, 0, 1) : 1;
}

function defineRevealProgressProp(node, initialValue) {
  node._revealProgress = sanitizeRevealProgress(initialValue);
  Object.defineProperty(node, 'revealProgress', {
    enumerable: true,
    configurable: true,
    get() {
      return this._revealProgress;
    },
    set(val) {
      this._revealProgress = sanitizeRevealProgress(val);
      this._syncReveal();
    },
  });
}

function formatAxisTick(v) {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) < 1e-10) return '0';
  const rounded = Number(v.toPrecision(4));
  return String(Object.is(rounded, -0) ? 0 : rounded).normalize('NFC');
}

// ============================================================================
// 1. Special Mathematical Functions (< 1e-12 accuracy)
// ============================================================================

// Lanczos g = 7, n = 9 coefficients (Godfrey / Boost)
const LANCZOS_G = 7;
const LANCZOS_COEFFS = [
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

/**
 * Natural logarithm of the Gamma function ln(Gamma(z)) for z > 0 (Lanczos, < 1e-12).
 */
export function logGamma(z) {
  assertPositiveFinite(z, 'logGamma(z)');
  if (z < 0.5) {
    // Reflection formula: Gamma(z) * Gamma(1 - z) = pi / sin(pi * z)
    return normZero(Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z));
  }
  const zm1 = z - 1;
  let x = LANCZOS_COEFFS[0];
  for (let i = 1; i < LANCZOS_COEFFS.length; i++) {
    x += LANCZOS_COEFFS[i] / (zm1 + i);
  }
  const t = zm1 + LANCZOS_G + 0.5;
  return normZero(LN_SQRT_TWO_PI + (zm1 + 0.5) * Math.log(t) - t + Math.log(x));
}

// Cody (1969) rational Chebyshev approximation for erf(x) and erfc(x) (< 1e-14 everywhere)
const ERF_A = [
  3.16112374387056560e00,
  1.13864154151050156e02,
  3.77485237685302021e02,
  3.20937758913846947e03,
  1.85777706184603153e-1,
];
const ERF_B = [
  2.36012909523441209e01,
  2.44024637934444173e02,
  1.28261652607737228e03,
  2.84423683343917062e03,
];
const ERF_C = [
  5.64188496988670089e-1,
  8.88314979438837594e00,
  6.61191906371416295e01,
  2.98635138197400131e02,
  8.81952221241769090e02,
  1.71204761263407058e03,
  2.05107837782607147e03,
  1.23033935479799725e03,
  2.15311535474403846e-8,
];
const ERF_D = [
  1.57449261107098347e01,
  1.17693950891312499e02,
  5.37181101862009858e02,
  1.62138957456669019e03,
  3.29079923573345963e03,
  4.36261909014324716e03,
  3.43936767414372164e03,
  1.23033935480374942e03,
];
const ERF_P = [
  3.05326634961232344e-1,
  3.60344899949804439e-1,
  1.25781726111229246e-1,
  1.60837851487422766e-2,
  6.58749161529837803e-4,
  1.63153871373020978e-2,
];
const ERF_Q = [
  2.56852019228982242e00,
  1.87295284992346047e00,
  5.27905102951428412e-1,
  6.05183413124413191e-2,
  2.33520497626869185e-3,
];
const INV_SQRT_PI = 1 / Math.sqrt(Math.PI);

function evalCodyErfc(x) {
  const y = Math.abs(x);
  if (y <= 0.46875) {
    const ysq = y * y;
    let xnum = ERF_A[4] * ysq;
    let xden = ysq;
    for (let i = 0; i < 3; i++) {
      xnum = (xnum + ERF_A[i]) * ysq;
      xden = (xden + ERF_B[i]) * ysq;
    }
    const erfAbs = (y * (xnum + ERF_A[3])) / (xden + ERF_B[3]);
    return x >= 0 ? 1 - erfAbs : 1 + erfAbs;
  }
  let res;
  if (y <= 4.0) {
    let xnum = ERF_C[8] * y;
    let xden = y;
    for (let i = 0; i < 7; i++) {
      xnum = (xnum + ERF_C[i]) * y;
      xden = (xden + ERF_D[i]) * y;
    }
    res = (xnum + ERF_C[7]) / (xden + ERF_D[7]);
    const ysq = Math.trunc(y * 16) / 16;
    const del = (y - ysq) * (y + ysq);
    res = Math.exp(-ysq * ysq) * Math.exp(-del) * res;
  } else {
    if (y >= 26.543) {
      res = 0;
    } else {
      const ysq = 1 / (y * y);
      let xnum = ERF_P[5] * ysq;
      let xden = ysq;
      for (let i = 0; i < 4; i++) {
        xnum = (xnum + ERF_P[i]) * ysq;
        xden = (xden + ERF_Q[i]) * ysq;
      }
      res = (ysq * (xnum + ERF_P[4])) / (xden + ERF_Q[4]);
      res = (INV_SQRT_PI - res) / y;
      const yTrunc = Math.trunc(y * 16) / 16;
      const del = (y - yTrunc) * (y + yTrunc);
      res = Math.exp(-yTrunc * yTrunc) * Math.exp(-del) * res;
    }
  }
  return x >= 0 ? res : 2 - res;
}

/**
 * Gauss error function erf(x) (Cody rational Chebyshev, < 1e-14).
 */
export function erf(x) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`erf(x) requires a numeric input, got ${x}`);
  }
  if (x === Infinity) return 1;
  if (x === -Infinity) return -1;
  const y = Math.abs(x);
  if (y <= 0.46875) {
    const ysq = y * y;
    let xnum = ERF_A[4] * ysq;
    let xden = ysq;
    for (let i = 0; i < 3; i++) {
      xnum = (xnum + ERF_A[i]) * ysq;
      xden = (xden + ERF_B[i]) * ysq;
    }
    const res = (x * (xnum + ERF_A[3])) / (xden + ERF_B[3]);
    return normZero(res);
  }
  const c = evalCodyErfc(y);
  return normZero(x >= 0 ? 1 - c : c - 1);
}

/**
 * Complementary error function erfc(x) = 1 - erf(x) (Cody rational Chebyshev, < 1e-14).
 */
export function erfc(x) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`erfc(x) requires a numeric input, got ${x}`);
  }
  if (x === Infinity) return 0;
  if (x === -Infinity) return 2;
  return normZero(evalCodyErfc(x));
}

function evalIncompleteGammaPair(a, x, wantUpper = false) {
  if (x === 0) return wantUpper ? 1 : 0;
  if (x === Infinity) return wantUpper ? 0 : 1;

  const lgA = logGamma(a);
  const EPS = 1e-14;
  const FPMIN = 1e-300;
  const MAX_ITER = Math.min(50000, Math.max(500, Math.ceil(25 * Math.sqrt(a) + 200)));

  if (x < a + 1) {
    let ap = a;
    let term = 1 / a;
    let sum = term;
    for (let n = 1; n <= MAX_ITER; n++) {
      ap += 1;
      term *= x / ap;
      sum += term;
      if (Math.abs(term) <= Math.abs(sum) * EPS) break;
    }
    const p = clamp(sum * Math.exp(-x + a * Math.log(x) - lgA), 0, 1);
    return normZero(wantUpper ? clamp(1 - p, 0, 1) : p);
  }

  // Modified Lentz continued fraction for upper Q(a, x) = 1 - P(a, x)
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / (Math.abs(b) < FPMIN ? FPMIN : b);
  let h = d;
  for (let i = 1; i <= MAX_ITER; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) <= EPS) break;
  }
  const q = clamp(Math.exp(-x + a * Math.log(x) - lgA) * h, 0, 1);
  return normZero(wantUpper ? q : clamp(1 - q, 0, 1));
}

/**
 * Lower regularized incomplete gamma function P(a, x) = gamma(a, x) / Gamma(a)
 * for a > 0, x >= 0 using series (x < a + 1) and modified Lentz CF (x >= a + 1).
 */
export function regularizedIncompleteGamma(a, x) {
  assertPositiveFinite(a, 'regularizedIncompleteGamma(a)');
  if (typeof x !== 'number' || Number.isNaN(x) || x < 0) {
    throw new RangeError(`regularizedIncompleteGamma(x) must be >= 0, got ${x}`);
  }
  return evalIncompleteGammaPair(a, x, false);
}

function betaContinuedFraction(x, a, b) {
  const MAX_ITER = Math.min(50000, Math.max(400, Math.ceil(16 * Math.sqrt(a + b) + 200)));
  const EPS = 1e-14;
  const FPMIN = 1e-300;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_ITER; m++) {
    const m2 = 2 * m;
    // Even step
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;

    // Odd step
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) <= EPS) break;
  }
  return h;
}

/**
 * Regularized incomplete beta function I_x(a, b) for x in [0, 1], a > 0, b > 0.
 */
export function regularizedIncompleteBeta(x, a, b) {
  assertPositiveFinite(a, 'regularizedIncompleteBeta(a)');
  assertPositiveFinite(b, 'regularizedIncompleteBeta(b)');
  assertProbability(x, 'regularizedIncompleteBeta(x)');

  if (x === 0) return 0;
  if (x === 1) return 1;

  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b)
    + a * Math.log(x) + b * Math.log1p(-x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return normZero(clamp((bt * betaContinuedFraction(x, a, b)) / a, 0, 1));
  }
  return normZero(clamp(1 - (bt * betaContinuedFraction(1 - x, b, a)) / b, 0, 1));
}

// ============================================================================
// 2. Continuous & Discrete Analytical Probability Distributions
// ============================================================================

// --- Normal (Gaussian) ---

export function normalPdf(x, mu = 0, sigma = 1) {
  assertFiniteNumber(x, 'normalPdf(x)');
  assertFiniteNumber(mu, 'normalPdf(mu)');
  assertPositiveFinite(sigma, 'normalPdf(sigma)');
  const z = (x - mu) / sigma;
  return normZero(Math.exp(-0.5 * z * z) / (sigma * SQRT_TWO_PI));
}

export function normalCdf(x, mu = 0, sigma = 1) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`normalCdf(x) must be numeric, got ${x}`);
  }
  assertFiniteNumber(mu, 'normalCdf(mu)');
  assertPositiveFinite(sigma, 'normalCdf(sigma)');
  if (x === -Infinity) return 0;
  if (x === Infinity) return 1;
  return normZero(clamp(0.5 * erfc(-(x - mu) / (sigma * Math.SQRT2)), 0, 1));
}

// Peter John Acklam's inverse normal CDF rational approximation + 1 Halley refinement (< 1e-14)
const ACKLAM_A = [
  -3.969683028665376e01,
  2.209460984245205e02,
  -2.759285104469687e02,
  1.383577518672690e02,
  -3.066479806614716e01,
  2.506628277459239e00,
];
const ACKLAM_B = [
  -5.447609879822406e01,
  1.615858368580409e02,
  -1.556989798598866e02,
  6.680131188771972e01,
  -1.328068155288572e01,
];
const ACKLAM_C = [
  -7.784894002430293e-03,
  -3.223964580411365e-01,
  -2.400758277161838e00,
  -2.549732539343734e00,
  4.374664141464968e00,
  2.938163982698783e00,
];
const ACKLAM_D = [
  7.784695709041462e-03,
  3.224671290700398e-01,
  2.445134137142996e00,
  3.754408661907416e00,
];

export function normalQuantile(p, mu = 0, sigma = 1) {
  assertProbability(p, 'normalQuantile(p)');
  assertFiniteNumber(mu, 'normalQuantile(mu)');
  assertPositiveFinite(sigma, 'normalQuantile(sigma)');
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  if (p === 0.5) return normZero(mu);

  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let z;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    z = (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5])
      / ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
  } else if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    z = ((((((ACKLAM_A[0] * r + ACKLAM_A[1]) * r + ACKLAM_A[2]) * r + ACKLAM_A[3]) * r + ACKLAM_A[4]) * r + ACKLAM_A[5]) * q)
      / (((((ACKLAM_B[0] * r + ACKLAM_B[1]) * r + ACKLAM_B[2]) * r + ACKLAM_B[3]) * r + ACKLAM_B[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log1p(-p));
    z = -(((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5])
      / ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
  }

  // One Halley refinement step for full IEEE-754 accuracy
  const err = 0.5 * erfc(-z / Math.SQRT2) - p;
  const pdf = Math.exp(-0.5 * z * z) / SQRT_TWO_PI;
  if (pdf > 1e-300) {
    const u = err / pdf;
    z -= u / (1 + 0.5 * z * u);
  }

  return normZero(mu + sigma * z);
}

// Log-space bracketed Newton-bisection solver for strictly positive continuous quantiles x = exp(u).
// Handles 300+ orders of magnitude (e.g. U-shaped Beta, small-df Chi-Square/Student-t) without underflow stalls.
function solvePositiveLogQuantile(cdfFn, pdfFn, targetP, logGuess, logLoBound = -708, logHiBound = 708) {
  let lo = logLoBound;
  let hi = logHiBound;
  let u = clamp(Number.isFinite(logGuess) ? logGuess : 0, lo + 1e-6, hi - 1e-6);

  // Tighten initial bracket around u if guess is already close
  let fLo = cdfFn(Math.exp(lo)) - targetP;
  if (fLo >= 0) return normZero(Math.exp(lo));
  let fHi = cdfFn(Math.exp(hi)) - targetP;
  if (fHi <= 0) return normZero(Math.exp(hi));

  const fTol = Math.max(1e-300, 1e-14 * Math.min(targetP, 1 - targetP, 1));
  for (let iter = 0; iter < 120; iter++) {
    const x = Math.exp(u);
    const f = cdfFn(x) - targetP;
    if (Math.abs(f) <= fTol) break;
    if (f < 0) lo = u;
    else hi = u;
    if (Math.abs(hi - lo) <= 1e-14 * Math.max(1, Math.abs(u))) break;

    const pdf = pdfFn(x);
    const dfDu = x * pdf;
    let next;
    if (Number.isFinite(dfDu) && dfDu > 1e-300) {
      next = u - f / dfDu;
      if (!(next > lo && next < hi)) {
        next = 0.5 * (lo + hi);
      }
    } else {
      next = 0.5 * (lo + hi);
    }
    if (Math.abs(next - u) <= 1e-14 * Math.max(1, Math.abs(u))) {
      u = next;
      break;
    }
    u = next;
  }
  return normZero(Math.exp(u));
}

// --- Student's t ---

export function studentTPdf(x, df) {
  assertFiniteNumber(x, 'studentTPdf(x)');
  assertPositiveFinite(df, 'studentTPdf(df)');
  const logCoeff = logGamma((df + 1) * 0.5) - logGamma(df * 0.5) - 0.5 * Math.log(df * Math.PI);
  return normZero(Math.exp(logCoeff - ((df + 1) * 0.5) * Math.log1p((x * x) / df)));
}

export function studentTCdf(x, df) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`studentTCdf(x) must be numeric, got ${x}`);
  }
  assertPositiveFinite(df, 'studentTCdf(df)');
  if (x === -Infinity) return 0;
  if (x === Infinity) return 1;
  if (x === 0) return 0.5;
  const u = df / (df + x * x);
  const ib = regularizedIncompleteBeta(u, df * 0.5, 0.5);
  return normZero(clamp(x > 0 ? 1 - 0.5 * ib : 0.5 * ib, 0, 1));
}

export function studentTQuantile(p, df) {
  assertProbability(p, 'studentTQuantile(p)');
  assertPositiveFinite(df, 'studentTQuantile(df)');
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  if (p === 0.5) return 0;
  if (df === 1) {
    return normZero(Math.tan(Math.PI * (p - 0.5)));
  }
  if (df === 2) {
    const a = 2 * p - 1;
    return normZero((Math.SQRT2 * a) / (2 * Math.sqrt(p * (1 - p))));
  }
  // Symmetry: solve for upper half p > 0.5 in log-space and reflect if p < 0.5
  const sign = p < 0.5 ? -1 : 1;
  const pHi = p < 0.5 ? 1 - p : p;
  const z = normalQuantile(pHi, 0, 1);
  // Cornish-Fisher approximation as initial guess (or Pareto tail for very small df)
  let logGuess;
  if (df < 1) {
    const tail = Math.max(1e-300, 1 - pHi);
    logGuess = clamp(Math.log(Math.sqrt(df)) - Math.log(2 * tail) / df, -50, 230);
  } else {
    const g1 = (z * z * z + z) / (4 * df);
    const g2 = (5 * Math.pow(z, 5) + 16 * z * z * z + 3 * z) / (96 * df * df);
    const guess = Math.max(1e-6, z + g1 + g2);
    logGuess = Math.log(guess);
  }
  let logHi = Math.max(4, logGuess + 4);
  while (studentTCdf(Math.exp(logHi), df) < pHi && logHi < 350) logHi = Math.min(350, logHi * 2);
  const root = solvePositiveLogQuantile(
    (v) => studentTCdf(v, df),
    (v) => studentTPdf(v, df),
    pHi,
    logGuess,
    -50,
    logHi,
  );
  return normZero(sign * root);
}

// --- Chi-Square ---

export function chiSquarePdf(x, df) {
  assertFiniteNumber(x, 'chiSquarePdf(x)');
  assertPositiveFinite(df, 'chiSquarePdf(df)');
  if (x < 0) return 0;
  const k = df * 0.5;
  if (x === 0) {
    if (df < 2) return Infinity;
    if (df === 2) return 0.5;
    return 0;
  }
  return normZero(Math.exp((k - 1) * Math.log(x) - x * 0.5 - k * Math.LN2 - logGamma(k)));
}

export function chiSquareCdf(x, df) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`chiSquareCdf(x) must be numeric, got ${x}`);
  }
  assertPositiveFinite(df, 'chiSquareCdf(df)');
  if (x <= 0) return 0;
  if (x === Infinity) return 1;
  return normZero(regularizedIncompleteGamma(df * 0.5, x * 0.5));
}

export function chiSquareQuantile(p, df) {
  assertProbability(p, 'chiSquareQuantile(p)');
  assertPositiveFinite(df, 'chiSquareQuantile(df)');
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  if (df === 2) {
    return normZero(-2 * Math.log1p(-p));
  }
  // Wilson-Hilferty initial guess, falling back to small-x power-law asymptotic in log-space
  const z = normalQuantile(p, 0, 1);
  const a = 2 / (9 * df);
  const wh = 1 - a + z * Math.sqrt(a);
  const k = df * 0.5;
  let logGuess;
  if (wh > 0 && df >= 1) {
    logGuess = Math.log(df * wh * wh * wh);
  } else {
    logGuess = Math.LN2 + (Math.log(p) + logGamma(k + 1)) / k;
  }
  logGuess = clamp(logGuess, -700, 300);
  let logHi = Math.max(logGuess + 4, Math.log(df + 16));
  while (chiSquareCdf(Math.exp(logHi), df) < p && logHi < 350) logHi = Math.min(350, logHi * 2);
  let logLo = Math.min(logGuess - 4, -40);
  while (chiSquareCdf(Math.exp(logLo), df) > p && logLo > -708) logLo = Math.max(-708, logLo * 2);
  return solvePositiveLogQuantile(
    (v) => chiSquareCdf(v, df),
    (v) => chiSquarePdf(v, df),
    p,
    logGuess,
    logLo,
    logHi,
  );
}

// --- Exponential ---

export function exponentialPdf(x, lambda = 1) {
  assertFiniteNumber(x, 'exponentialPdf(x)');
  assertPositiveFinite(lambda, 'exponentialPdf(lambda)');
  if (x < 0) return 0;
  return normZero(lambda * Math.exp(-lambda * x));
}

export function exponentialCdf(x, lambda = 1) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`exponentialCdf(x) must be numeric, got ${x}`);
  }
  assertPositiveFinite(lambda, 'exponentialCdf(lambda)');
  if (x <= 0) return 0;
  if (x === Infinity) return 1;
  return normZero(clamp(-Math.expm1(-lambda * x), 0, 1));
}

export function exponentialQuantile(p, lambda = 1) {
  assertProbability(p, 'exponentialQuantile(p)');
  assertPositiveFinite(lambda, 'exponentialQuantile(lambda)');
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  return normZero(-Math.log1p(-p) / lambda);
}

// --- Beta ---

export function betaPdf(x, alpha, beta) {
  assertFiniteNumber(x, 'betaPdf(x)');
  assertPositiveFinite(alpha, 'betaPdf(alpha)');
  assertPositiveFinite(beta, 'betaPdf(beta)');
  if (x < 0 || x > 1) return 0;
  if (x === 0) {
    if (alpha < 1) return Infinity;
    if (alpha === 1) return normZero(beta);
    return 0;
  }
  if (x === 1) {
    if (beta < 1) return Infinity;
    if (beta === 1) return normZero(alpha);
    return 0;
  }
  const logVal = (alpha - 1) * Math.log(x)
    + (beta - 1) * Math.log1p(-x)
    + logGamma(alpha + beta) - logGamma(alpha) - logGamma(beta);
  return normZero(Math.exp(logVal));
}

export function betaCdf(x, alpha, beta) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`betaCdf(x) must be numeric, got ${x}`);
  }
  assertPositiveFinite(alpha, 'betaCdf(alpha)');
  assertPositiveFinite(beta, 'betaCdf(beta)');
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return normZero(regularizedIncompleteBeta(x, alpha, beta));
}

export function betaQuantile(p, alpha, beta) {
  assertProbability(p, 'betaQuantile(p)');
  assertPositiveFinite(alpha, 'betaQuantile(alpha)');
  assertPositiveFinite(beta, 'betaQuantile(beta)');
  if (p === 0) return 0;
  if (p === 1) return 1;
  if (alpha === 1 && beta === 1) return normZero(p);
  if (alpha === 1) return normZero(-Math.expm1(Math.log1p(-p) / beta));
  if (beta === 1) return normZero(Math.pow(p, 1 / alpha));

  if (p > 0.5) {
    return normZero(1 - betaQuantile(1 - p, beta, alpha));
  }

  let logGuess;
  if (alpha < 1 || p < 0.01) {
    const logBetaFn = logGamma(alpha) + logGamma(beta) - logGamma(alpha + beta);
    logGuess = (Math.log(p * alpha) + logBetaFn) / alpha;
  } else {
    logGuess = Math.log(clamp(alpha / (alpha + beta), 1e-6, 1 - 1e-6));
  }
  logGuess = clamp(logGuess, -700, -1e-9);
  return solvePositiveLogQuantile(
    (v) => betaCdf(v, alpha, beta),
    (v) => betaPdf(v, alpha, beta),
    p,
    logGuess,
    -708,
    0,
  );
}

// --- Uniform ---

export function uniformPdf(x, a = 0, b = 1) {
  assertFiniteNumber(x, 'uniformPdf(x)');
  assertFiniteNumber(a, 'uniformPdf(a)');
  assertFiniteNumber(b, 'uniformPdf(b)');
  if (b <= a) {
    throw new RangeError(`uniformPdf requires a < b, got [${a}, ${b}]`);
  }
  return (x >= a && x <= b) ? normZero(1 / (b - a)) : 0;
}

export function uniformCdf(x, a = 0, b = 1) {
  if (typeof x !== 'number' || Number.isNaN(x)) {
    throw new RangeError(`uniformCdf(x) must be numeric, got ${x}`);
  }
  assertFiniteNumber(a, 'uniformCdf(a)');
  assertFiniteNumber(b, 'uniformCdf(b)');
  if (b <= a) {
    throw new RangeError(`uniformCdf requires a < b, got [${a}, ${b}]`);
  }
  if (x <= a) return 0;
  if (x >= b) return 1;
  return normZero((x - a) / (b - a));
}

export function uniformQuantile(p, a = 0, b = 1) {
  assertProbability(p, 'uniformQuantile(p)');
  assertFiniteNumber(a, 'uniformQuantile(a)');
  assertFiniteNumber(b, 'uniformQuantile(b)');
  if (b <= a) {
    throw new RangeError(`uniformQuantile requires a < b, got [${a}, ${b}]`);
  }
  return normZero(a + p * (b - a));
}

// --- Binomial (Discrete, log-gamma safe for large n) ---

function validateBinomialParams(n, p, caller) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError(`${caller} n must be an integer >= 0, got ${n}`);
  }
  assertProbability(p, `${caller}(p)`);
}

export function binomialPmf(k, n, p) {
  validateBinomialParams(n, p, 'binomialPmf');
  assertFiniteNumber(k, 'binomialPmf(k)');
  if (!Number.isInteger(k) || k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  const logProb = logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1)
    + k * Math.log(p) + (n - k) * Math.log1p(-p);
  return normZero(Math.exp(logProb));
}

export function binomialCdf(k, n, p) {
  validateBinomialParams(n, p, 'binomialCdf');
  if (typeof k !== 'number' || Number.isNaN(k)) {
    throw new RangeError(`binomialCdf(k) must be numeric, got ${k}`);
  }
  if (k === -Infinity) return 0;
  if (k === Infinity) return 1;
  const fk = Math.floor(k);
  if (fk < 0) return 0;
  if (fk >= n) return 1;
  if (p === 0) return 1;
  if (p === 1) return 0;
  // Exact identity: P(X <= fk) = I_{1 - p}(n - fk, fk + 1)
  return normZero(regularizedIncompleteBeta(1 - p, n - fk, fk + 1));
}

export function binomialQuantile(q, n, p) {
  validateBinomialParams(n, p, 'binomialQuantile');
  assertProbability(q, 'binomialQuantile(q)');
  if (p === 0) return 0;
  if (p === 1) return q === 0 ? 0 : n;
  if (q === 0) return 0;
  if (q === 1) return n;

  let lo = 0;
  let hi = n;
  const tol = Math.min(1e-14, q * 1e-12);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) * 0.5);
    if (binomialCdf(mid, n, p) >= q - tol) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

// --- Poisson (Discrete, log-gamma & incomplete-gamma safe for large lambda) ---

export function poissonPmf(k, lambda) {
  assertPositiveFinite(lambda, 'poissonPmf(lambda)');
  assertFiniteNumber(k, 'poissonPmf(k)');
  if (!Number.isInteger(k) || k < 0) return 0;
  return normZero(Math.exp(k * Math.log(lambda) - lambda - logGamma(k + 1)));
}

export function poissonCdf(k, lambda) {
  assertPositiveFinite(lambda, 'poissonCdf(lambda)');
  if (typeof k !== 'number' || Number.isNaN(k)) {
    throw new RangeError(`poissonCdf(k) must be numeric, got ${k}`);
  }
  if (k === -Infinity) return 0;
  if (k === Infinity) return 1;
  const fk = Math.floor(k);
  if (fk < 0) return 0;
  // Exact identity: P(X <= fk) = Q(fk + 1, lambda) evaluated directly without 1 - (1 - q) cancellation
  return evalIncompleteGammaPair(fk + 1, lambda, true);
}

export function poissonQuantile(q, lambda) {
  assertPositiveFinite(lambda, 'poissonQuantile(lambda)');
  assertProbability(q, 'poissonQuantile(q)');
  if (q === 0) return 0;
  if (q === 1) return Infinity;

  let hi = Math.max(1, Math.ceil(lambda + 4 * Math.sqrt(lambda)));
  const tol = Math.min(1e-14, q * 1e-12);
  while (poissonCdf(hi, lambda) < q - tol && hi < 1e9) {
    hi *= 2;
  }
  let lo = 0;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) * 0.5);
    if (poissonCdf(mid, lambda) >= q - tol) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

// ============================================================================
// 3. Distribution Registry & Factory
// ============================================================================

export const DISTRIBUTION_NAMES = Object.freeze([
  'normal',
  'studentT',
  'chiSquare',
  'exponential',
  'beta',
  'uniform',
  'binomial',
  'poisson',
]);

export function createDistribution(name, params = {}) {
  if (typeof name !== 'string' || !DISTRIBUTION_NAMES.includes(name)) {
    throw new RangeError(
      `createDistribution unknown distribution "${name}"; expected one of: ${DISTRIBUTION_NAMES.join(', ')}`,
    );
  }
  if (params !== undefined && params !== null && (typeof params !== 'object' || Array.isArray(params))) {
    throw new TypeError('createDistribution params must be a plain object');
  }
  const p = params ?? {};

  if (name === 'normal') {
    const mu = p.mu ?? p.mean ?? 0;
    const sigma = p.sigma ?? p.stdDev ?? 1;
    assertFiniteNumber(mu, 'normal.mu');
    assertPositiveFinite(sigma, 'normal.sigma');
    return Object.freeze({
      name: 'normal',
      type: 'continuous',
      params: Object.freeze({ mu, sigma }),
      pdf: (x) => normalPdf(x, mu, sigma),
      pmf: null,
      cdf: (x) => normalCdf(x, mu, sigma),
      quantile: (q) => normalQuantile(q, mu, sigma),
      mean: normZero(mu),
      variance: normZero(sigma * sigma),
      stdDev: normZero(sigma),
      support: Object.freeze([-Infinity, Infinity]),
    });
  }

  if (name === 'studentT') {
    const df = p.df ?? p.nu;
    assertPositiveFinite(df, 'studentT.df');
    const mean = df > 1 ? 0 : NaN;
    const variance = df > 2 ? df / (df - 2) : (df > 1 ? Infinity : NaN);
    return Object.freeze({
      name: 'studentT',
      type: 'continuous',
      params: Object.freeze({ df }),
      pdf: (x) => studentTPdf(x, df),
      pmf: null,
      cdf: (x) => studentTCdf(x, df),
      quantile: (q) => studentTQuantile(q, df),
      mean,
      variance,
      stdDev: Number.isFinite(variance) ? Math.sqrt(variance) : variance,
      support: Object.freeze([-Infinity, Infinity]),
    });
  }

  if (name === 'chiSquare') {
    const df = p.df ?? p.k;
    assertPositiveFinite(df, 'chiSquare.df');
    const variance = 2 * df;
    return Object.freeze({
      name: 'chiSquare',
      type: 'continuous',
      params: Object.freeze({ df }),
      pdf: (x) => chiSquarePdf(x, df),
      pmf: null,
      cdf: (x) => chiSquareCdf(x, df),
      quantile: (q) => chiSquareQuantile(q, df),
      mean: normZero(df),
      variance: normZero(variance),
      stdDev: normZero(Math.sqrt(variance)),
      support: Object.freeze([0, Infinity]),
    });
  }

  if (name === 'exponential') {
    const lambda = p.lambda ?? p.rate ?? 1;
    assertPositiveFinite(lambda, 'exponential.lambda');
    const mean = 1 / lambda;
    const variance = mean * mean;
    return Object.freeze({
      name: 'exponential',
      type: 'continuous',
      params: Object.freeze({ lambda }),
      pdf: (x) => exponentialPdf(x, lambda),
      pmf: null,
      cdf: (x) => exponentialCdf(x, lambda),
      quantile: (q) => exponentialQuantile(q, lambda),
      mean: normZero(mean),
      variance: normZero(variance),
      stdDev: normZero(mean),
      support: Object.freeze([0, Infinity]),
    });
  }

  if (name === 'beta') {
    const alpha = p.alpha ?? p.a;
    const beta = p.beta ?? p.b;
    assertPositiveFinite(alpha, 'beta.alpha');
    assertPositiveFinite(beta, 'beta.beta');
    const ab = alpha + beta;
    const mean = alpha / ab;
    const variance = (alpha * beta) / (ab * ab * (ab + 1));
    return Object.freeze({
      name: 'beta',
      type: 'continuous',
      params: Object.freeze({ alpha, beta }),
      pdf: (x) => betaPdf(x, alpha, beta),
      pmf: null,
      cdf: (x) => betaCdf(x, alpha, beta),
      quantile: (q) => betaQuantile(q, alpha, beta),
      mean: normZero(mean),
      variance: normZero(variance),
      stdDev: normZero(Math.sqrt(variance)),
      support: Object.freeze([0, 1]),
    });
  }

  if (name === 'uniform') {
    const a = p.a ?? p.min ?? 0;
    const b = p.b ?? p.max ?? 1;
    assertFiniteNumber(a, 'uniform.a');
    assertFiniteNumber(b, 'uniform.b');
    if (b <= a) {
      throw new RangeError(`uniform requires a < b, got [${a}, ${b}]`);
    }
    const mean = 0.5 * (a + b);
    const variance = ((b - a) * (b - a)) / 12;
    return Object.freeze({
      name: 'uniform',
      type: 'continuous',
      params: Object.freeze({ a, b }),
      pdf: (x) => uniformPdf(x, a, b),
      pmf: null,
      cdf: (x) => uniformCdf(x, a, b),
      quantile: (q) => uniformQuantile(q, a, b),
      mean: normZero(mean),
      variance: normZero(variance),
      stdDev: normZero(Math.sqrt(variance)),
      support: Object.freeze([a, b]),
    });
  }

  if (name === 'binomial') {
    const n = p.n;
    const prob = p.p;
    validateBinomialParams(n, prob, 'binomial');
    const mean = n * prob;
    const variance = n * prob * (1 - prob);
    return Object.freeze({
      name: 'binomial',
      type: 'discrete',
      params: Object.freeze({ n, p: prob }),
      pdf: null,
      pmf: (k) => binomialPmf(k, n, prob),
      cdf: (k) => binomialCdf(k, n, prob),
      quantile: (q) => binomialQuantile(q, n, prob),
      mean: normZero(mean),
      variance: normZero(variance),
      stdDev: normZero(Math.sqrt(variance)),
      support: Object.freeze([0, n]),
    });
  }

  // poisson
  const lambda = p.lambda ?? p.rate;
  assertPositiveFinite(lambda, 'poisson.lambda');
  return Object.freeze({
    name: 'poisson',
    type: 'discrete',
    params: Object.freeze({ lambda }),
    pdf: null,
    pmf: (k) => poissonPmf(k, lambda),
    cdf: (k) => poissonCdf(k, lambda),
    quantile: (q) => poissonQuantile(q, lambda),
    mean: normZero(lambda),
    variance: normZero(lambda),
    stdDev: normZero(Math.sqrt(lambda)),
    support: Object.freeze([0, Infinity]),
  });
}

function defaultRangeForDistribution(dist, mode) {
  const { name, params } = dist;
  let xMin;
  let xMax;
  if (name === 'normal') {
    xMin = params.mu - 4 * params.sigma;
    xMax = params.mu + 4 * params.sigma;
  } else if (name === 'studentT') {
    xMin = -5;
    xMax = 5;
  } else if (name === 'chiSquare') {
    xMin = 0;
    xMax = Math.max(8, Math.ceil(params.df + 4 * Math.sqrt(2 * params.df)));
  } else if (name === 'exponential') {
    xMin = 0;
    xMax = Math.max(1, 5 / params.lambda);
  } else if (name === 'beta') {
    xMin = 0;
    xMax = 1;
  } else if (name === 'uniform') {
    const pad = 0.25 * (params.b - params.a);
    xMin = params.a - pad;
    xMax = params.b + pad;
  } else if (name === 'binomial') {
    xMin = -0.5;
    xMax = params.n + 0.5;
  } else {
    // poisson
    xMin = -0.5;
    xMax = Math.max(10, Math.ceil(params.lambda + 4 * Math.sqrt(params.lambda))) + 0.5;
  }

  if (mode === 'cdf') {
    return { xRange: [xMin, xMax], yRange: [0, 1.1] };
  }

  let peak = 0;
  if (dist.type === 'discrete') {
    const kLo = Math.max(0, Math.ceil(xMin));
    const kHi = Math.floor(xMax);
    for (let k = kLo; k <= kHi; k++) {
      const v = dist.pmf(k);
      if (Number.isFinite(v) && v > peak) peak = v;
    }
  } else {
    const samples = 160;
    for (let i = 1; i < samples; i++) {
      const x = lerp(xMin, xMax, i / samples);
      const v = dist.pdf(x);
      if (Number.isFinite(v) && v > peak) peak = v;
    }
  }
  const yMax = peak > 0 ? Number((peak * 1.18).toPrecision(3)) : 1;
  return { xRange: [xMin, xMax], yRange: [0, yMax] };
}

// ============================================================================
// 4. DistributionPlot (extends Group)
// ============================================================================

function buildDiscreteCdfStepPoints(axes, dist, xFrom, xTo, axYMin, axYMax, maxSteps = 5000) {
  const pts = [];
  const pushPoint = (x, y) => {
    const yc = clamp(y, axYMin, axYMax);
    const p = axes.c2p(x, yc);
    if (pts.length === 0 || Math.hypot(p.x - pts[pts.length - 1].x, p.y - pts[pts.length - 1].y) > 1e-9) {
      pts.push(p);
    }
  };
  let curY = dist.cdf(xFrom);
  pushPoint(xFrom, curY);

  const firstJump = Math.floor(xFrom) + 1;
  const lastJump = Math.floor(xTo);
  const jumpCount = lastJump >= firstJump ? (lastJump - firstJump + 1) : 0;

  if (jumpCount > 0 && jumpCount <= maxSteps) {
    for (let k = firstJump; k <= lastJump; k++) {
      const nextY = dist.cdf(k);
      if (Math.abs(nextY - curY) > 1e-15) {
        pushPoint(k, curY);
        pushPoint(k, nextY);
        curY = nextY;
      }
    }
  } else if (jumpCount > maxSteps) {
    const step = Math.max(1, Math.ceil(jumpCount / maxSteps));
    for (let k = firstJump; k <= lastJump; k += step) {
      const nextY = dist.cdf(k);
      if (Math.abs(nextY - curY) > 1e-15) {
        pushPoint(k, curY);
        pushPoint(k, nextY);
        curY = nextY;
      }
    }
    if (lastJump >= firstJump) {
      const endY = dist.cdf(lastJump);
      if (Math.abs(endY - curY) > 1e-15) {
        pushPoint(lastJump, curY);
        pushPoint(lastJump, endY);
        curY = endY;
      }
    }
  }
  pushPoint(xTo, curY);
  return pts;
}

export class DistributionPlot extends Group {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('DistributionPlot options must be a plain object');
    }
    const o = opts ?? {};

    let dist;
    if (typeof o.distribution === 'string') {
      dist = createDistribution(o.distribution, o.params ?? {});
    } else if (
      o.distribution
      && typeof o.distribution === 'object'
      && typeof o.distribution.name === 'string'
      && typeof o.distribution.cdf === 'function'
    ) {
      dist = o.distribution;
    } else {
      throw new TypeError('DistributionPlot requires a distribution name or createDistribution() object');
    }

    const defaultMode = dist.type === 'discrete' ? 'pmf' : 'pdf';
    const mode = o.mode ?? defaultMode;
    if (mode !== 'pdf' && mode !== 'pmf' && mode !== 'cdf') {
      throw new RangeError(`DistributionPlot mode must be 'pdf', 'pmf', or 'cdf', got "${mode}"`);
    }
    if (dist.type === 'discrete' && mode === 'pdf') {
      throw new RangeError(`DistributionPlot discrete distribution "${dist.name}" does not support mode 'pdf'; use 'pmf' or 'cdf'`);
    }
    if (dist.type === 'continuous' && mode === 'pmf') {
      throw new RangeError(`DistributionPlot continuous distribution "${dist.name}" does not support mode 'pmf'; use 'pdf' or 'cdf'`);
    }

    if (o.axes !== undefined && o.axes !== null && !(o.axes instanceof Axes)) {
      throw new TypeError(`DistributionPlot axes must be an Axes instance, got ${typeof o.axes}`);
    }
    const externalAxes = o.axes ?? null;

    const width = o.width ?? 560;
    const height = o.height ?? 320;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`DistributionPlot dimensions must be positive finite, got ${width}x${height}`);
    }

    const samples = Math.floor(o.samples ?? 200);
    if (!Number.isFinite(samples) || samples < 8) {
      throw new RangeError(`DistributionPlot samples must be >= 8, got ${o.samples}`);
    }

    const strokeWidth = assertNonNegativeFinite(o.strokeWidth ?? 2.5, 'DistributionPlot strokeWidth');
    const defaultFillOpacity = (dist.type === 'discrete' && mode === 'pmf') ? 0.45 : 0.2;
    const fillOpacity = o.fillOpacity !== undefined && o.fillOpacity !== null
      ? assertUnitInterval(o.fillOpacity, 'DistributionPlot fillOpacity')
      : defaultFillOpacity;

    const defaults = defaultRangeForDistribution(dist, mode);
    const xRange = (o.xRange !== undefined && o.xRange !== null)
      ? validateRange2(o.xRange, 'DistributionPlot xRange')
      : (externalAxes ? [...externalAxes.xRange] : defaults.xRange);
    const yRange = (o.yRange !== undefined && o.yRange !== null)
      ? validateRange2(o.yRange, 'DistributionPlot yRange')
      : (externalAxes ? [...externalAxes.yRange] : defaults.yRange);

    if (o.shadedRegions !== undefined && o.shadedRegions !== null && !Array.isArray(o.shadedRegions)) {
      throw new TypeError('DistributionPlot shadedRegions must be an array of plain objects');
    }
    const shadedRegions = Array.isArray(o.shadedRegions)
      ? o.shadedRegions.map((r, idx) => {
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          throw new TypeError(`DistributionPlot shadedRegions[${idx}] must be a plain object`);
        }
        if (r.opacity !== undefined && r.opacity !== null) {
          assertUnitInterval(r.opacity, `DistributionPlot shadedRegions[${idx}].opacity`);
        }
        return { ...r };
      })
      : [];

    if (o.markers !== undefined && o.markers !== null && !Array.isArray(o.markers)) {
      throw new TypeError('DistributionPlot markers must be an array');
    }

    super({ idPrefix: 'dist_plot', ...o });

    this.distribution = dist;
    this.mode = mode;
    this.width = width;
    this.height = height;
    this.xRange = xRange;
    this.yRange = yRange;
    this.color = o.color ?? PALETTE.accentSlate;
    this.fillOpacity = fillOpacity;
    this.strokeWidth = strokeWidth;
    this.samples = samples;
    this.barWidthRatio = clamp(o.barWidthRatio ?? 0.58, 0.1, 0.95);
    this.shadedRegions = shadedRegions;
    this.markers = Array.isArray(o.markers) ? o.markers.map((m) => ({ ...m })) : [];
    this.title = o.title != null ? normalizeNfc(o.title) : '';
    this.xLabel = o.xLabel != null ? normalizeNfc(o.xLabel) : '';
    this.yLabel = o.yLabel != null ? normalizeNfc(o.yLabel) : '';
    this.fontSize = o.fontSize ?? 15;
    this.fontFamily = resolveFontFamily(o.fontFamily, TYPOGRAPHY.sans);
    this.showGrid = Boolean(o.showGrid ?? true);
    this.showTicks = Boolean(o.showTicks ?? true);
    this.showTickLabels = Boolean(o.showTickLabels ?? true);
    this.showArrows = Boolean(o.showArrows ?? false);

    this._externalAxes = externalAxes;
    this._curveNode = null;
    this._barNodes = [];
    this._shadedNodes = [];
    this._markerNodes = [];
    this._labelNodes = [];
    this._titleNode = null;

    defineRevealProgressProp(this, o.revealProgress ?? 1);

    this._buildPlot();
    this._syncReveal();
  }

  getRegionProbability(region) {
    if (!region || typeof region !== 'object') {
      throw new TypeError('DistributionPlot.getRegionProbability requires a region object { from, to }');
    }
    const from = region.from ?? -Infinity;
    const to = region.to ?? Infinity;
    if (typeof from !== 'number' || typeof to !== 'number' || Number.isNaN(from) || Number.isNaN(to) || from > to) {
      throw new RangeError(`DistributionPlot shaded region invalid bounds: [${from}, ${to}]`);
    }
    if (this.distribution.type === 'discrete') {
      const kHi = to === Infinity ? Infinity : Math.floor(to);
      const kLo = from === -Infinity ? -Infinity : Math.ceil(from);
      if (kLo > kHi) return 0;
      const upper = kHi === Infinity ? 1 : this.distribution.cdf(kHi);
      const lower = kLo === -Infinity ? 0 : this.distribution.cdf(kLo - 1);
      return normZero(clamp(upper - lower, 0, 1));
    }
    const upper = to === Infinity ? 1 : this.distribution.cdf(to);
    const lower = from === -Infinity ? 0 : this.distribution.cdf(from);
    return normZero(clamp(upper - lower, 0, 1));
  }

  _evalY(x) {
    if (this.mode === 'cdf') return this.distribution.cdf(x);
    if (this.distribution.type === 'discrete') return this.distribution.pmf(x);
    return this.distribution.pdf(x);
  }

  _buildPlot() {
    this._barNodes = [];
    this._shadedNodes = [];
    this._markerNodes = [];
    this._labelNodes = [];

    const axes = this._externalAxes ?? new Axes({
      idPrefix: 'dist_axes',
      width: this.width,
      height: this.height,
      xRange: this.xRange,
      yRange: this.yRange,
      showGrid: this.showGrid,
      showTicks: this.showTicks,
      showTickLabels: this.showTickLabels,
      showArrows: this.showArrows,
      xLabel: this.xLabel,
      yLabel: this.yLabel,
      fontSize: this.fontSize,
    });
    this.axes = axes;
    if (!this._externalAxes) {
      this.add(axes);
    }

    const [axXMin, axXMax] = this.xRange;
    const [axYMin, axYMax] = this.yRange;

    // 1. Shaded regions (drawn behind main curve/bars)
    for (let i = 0; i < this.shadedRegions.length; i++) {
      const reg = this.shadedRegions[i];
      const prob = this.getRegionProbability(reg); // validates [from, to]
      const regColor = reg.color ?? PALETTE.accentAmber;
      const isDiscretePmf = this.distribution.type === 'discrete' && this.mode === 'pmf';
      const hasExplicitRegOpacity = reg.opacity !== undefined && reg.opacity !== null;
      const regOpacity = hasExplicitRegOpacity
        ? assertUnitInterval(reg.opacity, `DistributionPlot shadedRegions[${i}].opacity`)
        : (isDiscretePmf ? 0.55 : 0.35);
      const drawFrom = clamp(reg.from ?? axXMin, axXMin, axXMax);
      const drawTo = clamp(reg.to ?? axXMax, axXMin, axXMax);

      if (isDiscretePmf) {
        // Discrete shaded bars — supports single-integer regions like { from: 5, to: 5 }
        const kLo = Math.max(0, Math.ceil(reg.from ?? axXMin));
        const kHi = Math.min(Math.floor(axXMax), Math.floor(reg.to ?? axXMax));
        if (kHi >= kLo) {
          for (let k = kLo; k <= kHi; k++) {
            const pVal = this.distribution.pmf(k);
            if (!(pVal > 0)) continue;
            const p0 = axes.c2p(k - this.barWidthRatio * 0.5, 0);
            const p1 = axes.c2p(k + this.barWidthRatio * 0.5, clamp(pVal, axYMin, axYMax));
            const rect = VectorPath.rect(
              Math.min(p0.x, p1.x),
              Math.min(p0.y, p1.y),
              Math.abs(p1.x - p0.x),
              Math.abs(p1.y - p0.y),
              {
                fill: regColor,
                fillOpacity: regOpacity,
                stroke: regColor,
                strokeWidth: 1.5,
                meta: { k, probability: pVal, regionIndex: i },
              },
            );
            axes.add(rect);
            this._shadedNodes.push({ node: rect, baseOpacity: 1 });
          }

          if (reg.label != null && String(reg.label).trim().length > 0) {
            const midX = 0.5 * (kLo + kHi);
            const midY = this._evalY(Math.round(midX));
            const lblY = Number.isFinite(midY) ? clamp(midY * 0.55 + axYMax * 0.14, axYMin, axYMax * 0.9) : axYMax * 0.35;
            const pos = axes.c2p(midX, lblY);
            const lbl = new TextNode({
              idPrefix: 'dist_region_lbl',
              text: normalizeNfc(reg.label),
              x: pos.x,
              y: pos.y,
              fontSize: Math.max(13, this.fontSize - 1),
              fontWeight: 600,
              color: regColor,
              fontFamily: this.fontFamily,
              meta: { isPlotLabel: true },
            });
            axes.add(lbl);
            this._labelNodes.push(lbl);
          }
        }
      } else if (drawTo > drawFrom + 1e-12) {
        let area;
        if (this.distribution.type === 'discrete' && this.mode === 'cdf') {
          const baseVal = Math.max(0, axYMin);
          const stepPts = buildDiscreteCdfStepPoints(axes, this.distribution, drawFrom, drawTo, axYMin, axYMax);
          const polyPts = [
            axes.c2p(drawFrom, baseVal),
            ...stepPts,
            axes.c2p(drawTo, baseVal),
          ];
          area = VectorPath.fromPoints(polyPts, {
            closed: true,
            fill: regColor,
            fillOpacity: regOpacity,
            stroke: null,
            strokeWidth: 0,
            meta: { probability: prob, regionIndex: i },
          });
        } else {
          area = axes.getArea((x) => this._evalY(x), {
            xRange: [drawFrom, drawTo],
            baseline: Math.max(0, axYMin),
            color: regColor,
            fillOpacity: regOpacity,
            samples: Math.max(32, Math.floor(this.samples * 0.5)),
            attach: false,
          });
          area.meta = { ...(area.meta || {}), probability: prob, regionIndex: i };
        }
        axes.add(area);
        this._shadedNodes.push({ node: area, baseOpacity: 1 });

        if (reg.label != null && String(reg.label).trim().length > 0) {
          const midX = 0.5 * (drawFrom + drawTo);
          const midY = this._evalY(this.distribution.type === 'discrete' ? Math.round(midX) : midX);
          const lblY = Number.isFinite(midY) ? clamp(midY * 0.55 + axYMax * 0.14, axYMin, axYMax * 0.9) : axYMax * 0.35;
          const pos = axes.c2p(midX, lblY);
          const lbl = new TextNode({
            idPrefix: 'dist_region_lbl',
            text: normalizeNfc(reg.label),
            x: pos.x,
            y: pos.y,
            fontSize: Math.max(13, this.fontSize - 1),
            fontWeight: 600,
            color: regColor,
            fontFamily: this.fontFamily,
            meta: { isPlotLabel: true },
          });
          axes.add(lbl);
          this._labelNodes.push(lbl);
        }
      }
    }

    // 2. Main curve (continuous or discrete CDF) or PMF bars (discrete PMF)
    if (this.distribution.type === 'discrete' && this.mode === 'pmf') {
      const kLo = Math.max(0, Math.ceil(axXMin));
      const kHi = Math.floor(axXMax);
      const shadedKs = new Set();
      for (const reg of this.shadedRegions) {
        const sLo = Math.max(0, Math.ceil(reg.from ?? axXMin));
        const sHi = Math.min(kHi, Math.floor(reg.to ?? axXMax));
        for (let k = sLo; k <= sHi; k++) shadedKs.add(k);
      }
      for (let k = kLo; k <= kHi; k++) {
        if (shadedKs.has(k)) continue;
        const pVal = this.distribution.pmf(k);
        if (!(pVal > 1e-12)) continue;
        const p0 = axes.c2p(k - this.barWidthRatio * 0.5, 0);
        const p1 = axes.c2p(k + this.barWidthRatio * 0.5, clamp(pVal, axYMin, axYMax));
        const rect = VectorPath.rect(
          Math.min(p0.x, p1.x),
          Math.min(p0.y, p1.y),
          Math.abs(p1.x - p0.x),
          Math.abs(p1.y - p0.y),
          {
            fill: this.color,
            fillOpacity: this.fillOpacity,
            stroke: this.color,
            strokeWidth: Math.min(this.strokeWidth, 1.5),
            meta: { k, pmf: pVal },
          },
        );
        axes.add(rect);
        this._barNodes.push(rect);
      }
    } else if (this.distribution.type === 'discrete' && this.mode === 'cdf') {
      const stepPts = buildDiscreteCdfStepPoints(axes, this.distribution, axXMin, axXMax, axYMin, axYMax);
      if (this.fillOpacity > 0.001 && this.shadedRegions.length === 0 && stepPts.length >= 2) {
        const baseVal = Math.max(0, axYMin);
        const under = VectorPath.fromPoints([
          axes.c2p(axXMin, baseVal),
          ...stepPts,
          axes.c2p(axXMax, baseVal),
        ], {
          closed: true,
          fill: this.color,
          fillOpacity: this.fillOpacity,
          stroke: null,
          strokeWidth: 0,
        });
        axes.add(under);
        this._shadedNodes.push({ node: under, baseOpacity: 1 });
      }
      const curve = VectorPath.fromPoints(stepPts, {
        closed: false,
        stroke: this.color,
        strokeWidth: this.strokeWidth,
        fill: null,
      });
      curve._fn = (x) => this._evalY(x);
      curve._xRange = [axXMin, axXMax];
      axes.add(curve);
      this._curveNode = curve;
    } else {
      // Optional soft fill under main curve when fillOpacity > 0
      if (this.fillOpacity > 0.001 && this.shadedRegions.length === 0) {
        const under = axes.getArea((x) => this._evalY(x), {
          xRange: [axXMin, axXMax],
          baseline: Math.max(0, axYMin),
          color: this.color,
          fillOpacity: this.fillOpacity,
          samples: this.samples,
          attach: false,
        });
        axes.add(under);
        this._shadedNodes.push({ node: under, baseOpacity: 1 });
      }
      const curve = axes.plot((x) => this._evalY(x), {
        xRange: [axXMin, axXMax],
        samples: this.samples,
        stroke: this.color,
        strokeWidth: this.strokeWidth,
        attach: false,
      });
      axes.add(curve);
      this._curveNode = curve;
    }

    // 3. Reference markers
    for (const m of this.markers) {
      if (!m || typeof m.x !== 'number' || !Number.isFinite(m.x)) {
        throw new RangeError('DistributionPlot marker requires a finite numeric x');
      }
      const mColor = m.color ?? PALETTE.ink;
      const yTopVal = this._evalY(this.distribution.type === 'discrete' ? Math.round(m.x) : m.x);
      const yVal = Number.isFinite(yTopVal) && yTopVal > axYMin ? clamp(yTopVal, axYMin, axYMax) : axYMax * 0.85;
      const pBot = axes.c2p(m.x, Math.max(0, axYMin));
      const pTop = axes.c2p(m.x, yVal);
      const line = VectorPath.line(pBot, pTop, {
        stroke: mColor,
        strokeWidth: 1.6,
        lineDash: m.dashed === false ? [] : [5, 4],
      });
      axes.add(line);
      this._markerNodes.push(line);

      if (m.label != null && String(m.label).trim().length > 0) {
        const overlapsCenterYAxis = Math.abs(m.x) < 1e-6 && axXMin < 0 && axXMax > 0 && axes.showTickLabels;
        const lbl = new TextNode({
          idPrefix: 'dist_marker_lbl',
          text: normalizeNfc(m.label),
          x: pTop.x + (overlapsCenterYAxis ? 28 : 0),
          y: pTop.y - 16,
          fontSize: Math.max(13, this.fontSize - 1),
          fontWeight: 600,
          color: mColor,
          fontFamily: this.fontFamily,
          meta: { isPlotLabel: true },
        });
        axes.add(lbl);
        this._labelNodes.push(lbl);
      }
    }

    // 4. Optional title above axes
    if (this.title.length > 0 && !this._externalAxes) {
      const titleNode = new TextNode({
        idPrefix: 'dist_title',
        text: this.title,
        x: 0,
        y: -this.height * 0.5 - 28,
        fontSize: Math.round(this.fontSize * 1.15),
        fontWeight: 600,
        color: PALETTE.inkPure,
        fontFamily: this.fontFamily,
      });
      this.add(titleNode);
      this._titleNode = titleNode;
    }
  }

  _syncReveal() {
    const p = clamp(Number.isFinite(this._revealProgress) ? this._revealProgress : 1, 0, 1);
    if (this._curveNode) {
      this._curveNode.drawProgress = p;
    }
    if (Array.isArray(this._barNodes)) {
      for (let i = 0; i < this._barNodes.length; i++) {
        const bar = this._barNodes[i];
        const threshold = this._barNodes.length <= 1 ? 0 : (i / this._barNodes.length) * 0.6;
        bar.opacity = clamp((p - threshold) / Math.max(0.2, 1 - threshold), 0, 1);
      }
    }
    const shadeAlpha = clamp((p - 0.15) / 0.85, 0, 1);
    if (Array.isArray(this._shadedNodes)) {
      for (const entry of this._shadedNodes) {
        entry.node.opacity = entry.baseOpacity * shadeAlpha;
      }
    }
    if (Array.isArray(this._markerNodes)) {
      for (const m of this._markerNodes) {
        m.opacity = shadeAlpha;
      }
    }
    if (Array.isArray(this._labelNodes)) {
      for (const lbl of this._labelNodes) {
        lbl.opacity = shadeAlpha;
      }
    }
  }

  render(ctx, t, stage) {
    this._syncReveal();
    super.render(ctx, t, stage);
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new DistributionPlot({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      distribution: this.distribution,
      mode: this.mode,
      width: this.width,
      height: this.height,
      xRange: [...this.xRange],
      yRange: [...this.yRange],
      color: this.color,
      fillOpacity: this.fillOpacity,
      strokeWidth: this.strokeWidth,
      samples: this.samples,
      barWidthRatio: this.barWidthRatio,
      shadedRegions: this.shadedRegions.map((r) => deepClone(r)),
      markers: this.markers.map((m) => deepClone(m)),
      title: this.title,
      xLabel: this.xLabel,
      yLabel: this.yLabel,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      showGrid: this.showGrid,
      showTicks: this.showTicks,
      showTickLabels: this.showTickLabels,
      showArrows: this.showArrows,
      revealProgress: this.revealProgress,
      ...ctorOverrides,
    });
    const builtChildren = cloned.children.slice();
    this._finalizeCopy(cloned, { deep: false, copyUpdaters, cloneSignals, id });
    cloned.children = builtChildren;
    return cloned;
  }
}

// ============================================================================
// 5. Tukey Box Statistics & BoxPlot (extends Group)
// ============================================================================

function sortedQuantile(sorted, p) {
  const n = sorted.length;
  if (n === 1) return sorted[0];
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return lerp(sorted[lo], sorted[hi], idx - lo);
}

/**
 * Compute exact Tukey five-number summary, IQR, mean, whiskers (1.5*IQR), outliers, and notch CI.
 */
export function computeBoxStats(values) {
  if (!values || typeof values.length !== 'number' || typeof values === 'string') {
    throw new TypeError('computeBoxStats requires a non-empty numeric array');
  }
  const n = values.length;
  if (n === 0) {
    throw new RangeError('computeBoxStats requires at least 1 numeric value');
  }
  const arr = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new RangeError(`computeBoxStats values[${i}] must be a finite number, got ${v}`);
    }
    arr[i] = v;
    sum += v;
  }
  arr.sort((a, b) => a - b);

  const min = arr[0];
  const max = arr[n - 1];
  const q1 = sortedQuantile(arr, 0.25);
  const median = sortedQuantile(arr, 0.5);
  const q3 = sortedQuantile(arr, 0.75);
  const iqr = q3 - q1;
  const mean = sum / n;

  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;

  let whiskerLow = q1;
  for (let i = 0; i < n; i++) {
    if (arr[i] >= lowFence) {
      whiskerLow = arr[i];
      break;
    }
  }
  let whiskerHigh = q3;
  for (let i = n - 1; i >= 0; i--) {
    if (arr[i] <= highFence) {
      whiskerHigh = arr[i];
      break;
    }
  }

  const outliers = [];
  for (let i = 0; i < n; i++) {
    if (arr[i] < lowFence || arr[i] > highFence) {
      outliers.push(normZero(arr[i]));
    }
  }

  const halfNotch = (1.57 * iqr) / Math.sqrt(n);
  const notchLow = median - halfNotch;
  const notchHigh = median + halfNotch;

  return {
    n,
    min: normZero(min),
    q1: normZero(q1),
    median: normZero(median),
    q3: normZero(q3),
    max: normZero(max),
    iqr: normZero(iqr),
    mean: normZero(mean),
    whiskerLow: normZero(whiskerLow),
    whiskerHigh: normZero(whiskerHigh),
    outliers,
    notchLow: normZero(notchLow),
    notchHigh: normZero(notchHigh),
  };
}

function normalizeSeriesInput(opts, caller) {
  let raw;
  if (Array.isArray(opts.series) && opts.series.length > 0) {
    raw = opts.series;
  } else if (opts.values && typeof opts.values.length === 'number') {
    raw = [{ label: opts.label ?? '', values: opts.values, color: opts.color }];
  } else {
    throw new RangeError(`${caller} requires a non-empty "series" array (or "values" array)`);
  }
  const defaultColor = opts.color ?? PALETTE.accentSlate;
  return raw.map((s, idx) => {
    if (!s || typeof s !== 'object') {
      throw new TypeError(`${caller} series[${idx}] must be an object { label, values, color? }`);
    }
    const stats = computeBoxStats(s.values);
    return {
      label: s.label != null ? normalizeNfc(s.label) : '',
      values: Array.from(s.values),
      color: s.color ?? defaultColor,
      stats,
    };
  });
}

function buildAxisFrame(group, opts) {
  const {
    width,
    height,
    orientation,
    vMin,
    vMax,
    showGrid,
    fontSize,
    fontFamily,
    title,
    axisLabel,
  } = opts;
  const padLeft = orientation === 'vertical' ? 58 : 88;
  const padRight = 24;
  const padTop = title ? 36 : 18;
  const padBottom = orientation === 'vertical' ? 42 : 44;

  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const plotX = -halfW + padLeft;
  const plotY = -halfH + padTop;
  const plotW = Math.max(40, width - padLeft - padRight);
  const plotH = Math.max(40, height - padTop - padBottom);

  const vSpan = vMax > vMin ? vMax - vMin : 1;
  const valToCoord = (v) => {
    const u = (v - vMin) / vSpan;
    return orientation === 'vertical'
      ? plotY + plotH - u * plotH
      : plotX + u * plotW;
  };

  // Axis frame lines
  const framePts = orientation === 'vertical'
    ? [{ x: plotX, y: plotY }, { x: plotX, y: plotY + plotH }, { x: plotX + plotW, y: plotY + plotH }]
    : [{ x: plotX, y: plotY }, { x: plotX, y: plotY + plotH }, { x: plotX + plotW, y: plotY + plotH }];
  const axisPath = VectorPath.fromPoints(framePts, {
    closed: false,
    stroke: PALETTE.inkMuted,
    strokeWidth: 1.5,
  });
  group.add(axisPath);

  // Value ticks & gridlines
  const tickCount = 4;
  for (let i = 0; i <= tickCount; i++) {
    const u = i / tickCount;
    const val = lerp(vMin, vMax, u);
    const coord = valToCoord(val);
    if (showGrid && i > 0) {
      const gridLine = orientation === 'vertical'
        ? VectorPath.line({ x: plotX, y: coord }, { x: plotX + plotW, y: coord }, { stroke: PALETTE.inkFaint, strokeWidth: 1 })
        : VectorPath.line({ x: coord, y: plotY }, { x: coord, y: plotY + plotH }, { stroke: PALETTE.inkFaint, strokeWidth: 1 });
      group.add(gridLine);
    }
    const tickLbl = new TextNode({
      idPrefix: 'stat_tick',
      text: formatAxisTick(val),
      x: orientation === 'vertical' ? plotX - 28 : coord,
      y: orientation === 'vertical' ? coord : plotY + plotH + 20,
      fontSize: Math.max(12, fontSize - 2),
      color: PALETTE.inkMuted,
      fontFamily: TYPOGRAPHY.mono,
      meta: { isPlotLabel: true },
    });
    group.add(tickLbl);
  }

  if (title) {
    group.add(new TextNode({
      idPrefix: 'stat_title',
      text: title,
      x: 0,
      y: -halfH + 12,
      fontSize: Math.round(fontSize * 1.12),
      fontWeight: 600,
      color: PALETTE.inkPure,
      fontFamily,
    }));
  }

  if (axisLabel) {
    group.add(new TextNode({
      idPrefix: 'stat_axis_lbl',
      text: axisLabel,
      x: orientation === 'vertical' ? plotX + plotW - 10 : plotX + plotW * 0.5,
      y: orientation === 'vertical' ? plotY - 12 : halfH - 8,
      fontSize: Math.max(12, fontSize - 1),
      color: PALETTE.inkMuted,
      fontFamily,
      meta: { isPlotLabel: true },
    }));
  }

  return { plotX, plotY, plotW, plotH, valToCoord };
}

export class BoxPlot extends Group {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('BoxPlot options must be a plain object');
    }
    const o = opts ?? {};
    const orientation = o.orientation ?? 'vertical';
    if (orientation !== 'vertical' && orientation !== 'horizontal') {
      throw new RangeError(`BoxPlot orientation must be 'vertical' or 'horizontal', got "${orientation}"`);
    }
    const width = o.width ?? 520;
    const height = o.height ?? 320;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`BoxPlot dimensions must be positive finite, got ${width}x${height}`);
    }
    const boxFillOpacity = assertUnitInterval(o.boxFillOpacity ?? 0.25, 'BoxPlot boxFillOpacity');
    const strokeWidth = assertNonNegativeFinite(o.strokeWidth ?? 2, 'BoxPlot strokeWidth');
    const valueRange = (o.valueRange !== undefined && o.valueRange !== null)
      ? validateRange2(o.valueRange, 'BoxPlot valueRange')
      : null;

    const parsedSeries = normalizeSeriesInput(o, 'BoxPlot');

    super({ idPrefix: 'box_plot', ...o });

    this.series = parsedSeries.map(({ label, values, color }) => ({ label, values, color }));
    this.stats = parsedSeries.map((s) => s.stats);
    this.orientation = orientation;
    this.width = width;
    this.height = height;
    this.notched = Boolean(o.notched ?? false);
    this.showMean = Boolean(o.showMean ?? false);
    this.showOutliers = Boolean(o.showOutliers ?? true);
    this.showGrid = Boolean(o.showGrid ?? true);
    this.showLabels = Boolean(o.showLabels ?? true);
    this.color = o.color ?? PALETTE.accentSlate;
    this.medianColor = o.medianColor ?? PALETTE.accentAmber;
    this.whiskerColor = o.whiskerColor ?? PALETTE.inkMuted;
    this.boxFillOpacity = boxFillOpacity;
    this.strokeWidth = strokeWidth;
    this.title = o.title != null ? normalizeNfc(o.title) : '';
    this.axisLabel = o.axisLabel != null ? normalizeNfc(o.axisLabel) : '';
    this.fontSize = o.fontSize ?? 15;
    this.fontFamily = resolveFontFamily(o.fontFamily, TYPOGRAPHY.sans);
    this.valueRange = valueRange;

    this._animNodes = [];
    defineRevealProgressProp(this, o.revealProgress ?? 1);
    this._buildPlot();
    this._syncReveal();
  }

  getSeriesStats(index = 0) {
    if (!Number.isInteger(index) || index < 0 || index >= this.stats.length) {
      throw new RangeError(`BoxPlot.getSeriesStats index out of bounds: ${index}`);
    }
    return { ...this.stats[index], outliers: [...this.stats[index].outliers] };
  }

  _buildPlot() {
    this._animNodes = [];

    let dataMin = Infinity;
    let dataMax = -Infinity;
    for (const st of this.stats) {
      if (st.min < dataMin) dataMin = st.min;
      if (st.max > dataMax) dataMax = st.max;
    }
    let vMin;
    let vMax;
    if (this.valueRange) {
      [vMin, vMax] = this.valueRange;
      if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax <= vMin) {
        throw new RangeError(`BoxPlot valueRange invalid: [${vMin}, ${vMax}]`);
      }
    } else {
      const span = dataMax > dataMin ? dataMax - dataMin : 1;
      vMin = dataMin - span * 0.1;
      vMax = dataMax + span * 0.1;
    }

    const { plotX, plotY, plotW, plotH, valToCoord } = buildAxisFrame(this, {
      width: this.width,
      height: this.height,
      orientation: this.orientation,
      vMin,
      vMax,
      showGrid: this.showGrid,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      title: this.title,
      axisLabel: this.axisLabel,
    });

    const count = this.series.length;
    const catSpan = this.orientation === 'vertical' ? plotW : plotH;
    const slot = catSpan / count;
    const boxHalf = Math.min(38, slot * 0.26);
    const capHalf = boxHalf * 0.52;

    const pt = (catCoord, valCoord) => (
      this.orientation === 'vertical'
        ? { x: catCoord, y: valCoord }
        : { x: valCoord, y: catCoord }
    );

    for (let i = 0; i < count; i++) {
      const ser = this.series[i];
      const st = this.stats[i];
      const cCenter = (this.orientation === 'vertical' ? plotX : plotY) + (i + 0.5) * slot;

      const cWLow = valToCoord(st.whiskerLow);
      const cQ1 = valToCoord(st.q1);
      const cMed = valToCoord(st.median);
      const cQ3 = valToCoord(st.q3);
      const cWHigh = valToCoord(st.whiskerHigh);

      // Whisker stems & caps
      const wLowLine = VectorPath.line(pt(cCenter, cWLow), pt(cCenter, cQ1), {
        stroke: this.whiskerColor,
        strokeWidth: 1.8,
      });
      const wHighLine = VectorPath.line(pt(cCenter, cQ3), pt(cCenter, cWHigh), {
        stroke: this.whiskerColor,
        strokeWidth: 1.8,
      });
      const capLow = VectorPath.line(pt(cCenter - capHalf, cWLow), pt(cCenter + capHalf, cWLow), {
        stroke: this.whiskerColor,
        strokeWidth: 1.8,
      });
      const capHigh = VectorPath.line(pt(cCenter - capHalf, cWHigh), pt(cCenter + capHalf, cWHigh), {
        stroke: this.whiskerColor,
        strokeWidth: 1.8,
      });
      this.add(wLowLine, wHighLine, capLow, capHigh);
      this._animNodes.push(wLowLine, wHighLine, capLow, capHigh);

      // Box polygon (standard rectangle or Tukey notched polygon)
      let boxPts;
      let medHalf = boxHalf;
      if (this.notched && st.iqr > 1e-12) {
        const nLoVal = clamp(st.notchLow, st.q1, st.q3);
        const nHiVal = clamp(st.notchHigh, st.q1, st.q3);
        const cNLo = valToCoord(nLoVal);
        const cNHi = valToCoord(nHiVal);
        const notchHalf = boxHalf * 0.58;
        medHalf = notchHalf;
        boxPts = [
          pt(cCenter - boxHalf, cQ1),
          pt(cCenter + boxHalf, cQ1),
          pt(cCenter + boxHalf, cNLo),
          pt(cCenter + notchHalf, cMed),
          pt(cCenter + boxHalf, cNHi),
          pt(cCenter + boxHalf, cQ3),
          pt(cCenter - boxHalf, cQ3),
          pt(cCenter - boxHalf, cNHi),
          pt(cCenter - notchHalf, cMed),
          pt(cCenter - boxHalf, cNLo),
        ];
      } else {
        boxPts = [
          pt(cCenter - boxHalf, cQ1),
          pt(cCenter + boxHalf, cQ1),
          pt(cCenter + boxHalf, cQ3),
          pt(cCenter - boxHalf, cQ3),
        ];
      }

      const boxPath = VectorPath.fromPoints(boxPts, {
        closed: true,
        fill: ser.color,
        fillOpacity: this.boxFillOpacity,
        stroke: ser.color,
        strokeWidth: this.strokeWidth,
      });
      this.add(boxPath);
      this._animNodes.push(boxPath);

      // Median line
      const medLine = VectorPath.line(pt(cCenter - medHalf, cMed), pt(cCenter + medHalf, cMed), {
        stroke: this.medianColor,
        strokeWidth: 2.8,
      });
      this.add(medLine);
      this._animNodes.push(medLine);

      // Optional Mean diamond
      if (this.showMean) {
        const cMean = valToCoord(st.mean);
        const d = 5.5;
        const meanDiamond = VectorPath.fromPoints([
          pt(cCenter, cMean - d),
          pt(cCenter + d, cMean),
          pt(cCenter, cMean + d),
          pt(cCenter - d, cMean),
        ], {
          closed: true,
          fill: PALETTE.inkPure,
          fillOpacity: 0.95,
          stroke: PALETTE.bg,
          strokeWidth: 1,
        });
        this.add(meanDiamond);
        this._animNodes.push(meanDiamond);
      }

      // Optional Outliers
      if (this.showOutliers && st.outliers.length > 0) {
        for (const outVal of st.outliers) {
          const pOut = pt(cCenter, valToCoord(outVal));
          const dot = VectorPath.circle(4, {
            x: pOut.x,
            y: pOut.y,
            fill: this.medianColor,
            fillOpacity: 0.9,
            stroke: PALETTE.bg,
            strokeWidth: 1,
          });
          this.add(dot);
          this._animNodes.push(dot);
        }
      }

      // Category label
      if (this.showLabels && ser.label) {
        const lbl = new TextNode({
          idPrefix: 'box_lbl',
          text: ser.label,
          x: this.orientation === 'vertical' ? cCenter : plotX - 44,
          y: this.orientation === 'vertical' ? plotY + plotH + 22 : cCenter,
          fontSize: Math.max(13, this.fontSize - 1),
          fontWeight: 500,
          color: PALETTE.ink,
          fontFamily: this.fontFamily,
          meta: { isPlotLabel: true },
        });
        this.add(lbl);
      }
    }
  }

  _syncReveal() {
    const p = clamp(Number.isFinite(this._revealProgress) ? this._revealProgress : 1, 0, 1);
    if (Array.isArray(this._animNodes)) {
      for (const node of this._animNodes) {
        node.opacity = p;
      }
    }
  }

  render(ctx, t, stage) {
    this._syncReveal();
    super.render(ctx, t, stage);
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new BoxPlot({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      series: this.series.map((s) => ({ label: s.label, values: [...s.values], color: s.color })),
      orientation: this.orientation,
      width: this.width,
      height: this.height,
      notched: this.notched,
      showMean: this.showMean,
      showOutliers: this.showOutliers,
      showGrid: this.showGrid,
      showLabels: this.showLabels,
      color: this.color,
      medianColor: this.medianColor,
      whiskerColor: this.whiskerColor,
      boxFillOpacity: this.boxFillOpacity,
      strokeWidth: this.strokeWidth,
      title: this.title,
      axisLabel: this.axisLabel,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      valueRange: this.valueRange ? [...this.valueRange] : null,
      revealProgress: this.revealProgress,
      ...ctorOverrides,
    });
    const builtChildren = cloned.children.slice();
    this._finalizeCopy(cloned, { deep: false, copyUpdaters, cloneSignals, id });
    cloned.children = builtChildren;
    return cloned;
  }
}

// ============================================================================
// 6. ViolinPlot (extends Group, reusing live-histogram.js KDE)
// ============================================================================

export class ViolinPlot extends Group {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('ViolinPlot options must be a plain object');
    }
    const o = opts ?? {};
    const orientation = o.orientation ?? 'vertical';
    if (orientation !== 'vertical' && orientation !== 'horizontal') {
      throw new RangeError(`ViolinPlot orientation must be 'vertical' or 'horizontal', got "${orientation}"`);
    }
    const width = o.width ?? 520;
    const height = o.height ?? 320;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`ViolinPlot dimensions must be positive finite, got ${width}x${height}`);
    }
    const samples = Math.floor(o.samples ?? 64);
    if (!Number.isFinite(samples) || samples < 16) {
      throw new RangeError(`ViolinPlot samples must be an integer >= 16, got ${o.samples}`);
    }
    if (o.bandwidth !== undefined && o.bandwidth !== null) {
      assertPositiveFinite(o.bandwidth, 'ViolinPlot.bandwidth');
    }
    const fillOpacity = assertUnitInterval(o.fillOpacity ?? 0.35, 'ViolinPlot fillOpacity');
    const strokeWidth = assertNonNegativeFinite(o.strokeWidth ?? 2, 'ViolinPlot strokeWidth');
    const valueRange = (o.valueRange !== undefined && o.valueRange !== null)
      ? validateRange2(o.valueRange, 'ViolinPlot valueRange')
      : null;

    const parsedSeries = normalizeSeriesInput(o, 'ViolinPlot');

    super({ idPrefix: 'violin_plot', ...o });

    this.series = parsedSeries.map(({ label, values, color }) => ({ label, values, color }));
    this.stats = parsedSeries.map((s) => s.stats);
    this.orientation = orientation;
    this.width = width;
    this.height = height;
    this.bandwidth = o.bandwidth ?? null;
    this.samples = samples;
    this.showBox = Boolean(o.showBox ?? true);
    this.showMedian = Boolean(o.showMedian ?? true);
    this.showGrid = Boolean(o.showGrid ?? true);
    this.showLabels = Boolean(o.showLabels ?? true);
    this.fillOpacity = fillOpacity;
    this.strokeWidth = strokeWidth;
    this.color = o.color ?? PALETTE.accentSlate;
    this.medianColor = o.medianColor ?? PALETTE.accentAmber;
    this.title = o.title != null ? normalizeNfc(o.title) : '';
    this.axisLabel = o.axisLabel != null ? normalizeNfc(o.axisLabel) : '';
    this.fontSize = o.fontSize ?? 15;
    this.fontFamily = resolveFontFamily(o.fontFamily, TYPOGRAPHY.sans);
    this.valueRange = valueRange;

    this.kdes = [];
    this._animNodes = [];
    defineRevealProgressProp(this, o.revealProgress ?? 1);
    this._buildPlot();
    this._syncReveal();
  }

  getSeriesKde(index = 0) {
    if (!Number.isInteger(index) || index < 0 || index >= this.kdes.length) {
      throw new RangeError(`ViolinPlot.getSeriesKde index out of bounds: ${index}`);
    }
    return {
      ...this.kdes[index],
      xs: [...this.kdes[index].xs],
      densities: [...this.kdes[index].densities],
    };
  }

  _buildPlot() {
    this._animNodes = [];
    this.kdes = [];

    let dataMin = Infinity;
    let dataMax = -Infinity;
    for (let i = 0; i < this.series.length; i++) {
      const st = this.stats[i];
      if (st.min < dataMin) dataMin = st.min;
      if (st.max > dataMax) dataMax = st.max;
    }

    const dataSpan = dataMax > dataMin ? dataMax - dataMin : 0;
    const scaledMinBw = dataSpan > 0 ? dataSpan * 1e-4 : 1e-4;

    let maxBw = 0;
    for (let i = 0; i < this.series.length; i++) {
      const bwInfo = this.bandwidth !== null
        ? { bandwidth: this.bandwidth }
        : computeSilvermanBandwidth(this.series[i].values, { minBandwidth: scaledMinBw });
      if (bwInfo.bandwidth > maxBw) maxBw = bwInfo.bandwidth;
    }

    let vMin;
    let vMax;
    if (this.valueRange) {
      [vMin, vMax] = this.valueRange;
      if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax <= vMin) {
        throw new RangeError(`ViolinPlot valueRange invalid: [${vMin}, ${vMax}]`);
      }
    } else {
      const pad = Math.max(maxBw * 2.2, (dataSpan > 0 ? dataSpan : 1) * 0.14);
      vMin = dataMin - pad;
      vMax = dataMax + pad;
    }

    const { plotX, plotY, plotW, plotH, valToCoord } = buildAxisFrame(this, {
      width: this.width,
      height: this.height,
      orientation: this.orientation,
      vMin,
      vMax,
      showGrid: this.showGrid,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      title: this.title,
      axisLabel: this.axisLabel,
    });

    const count = this.series.length;
    const catSpan = this.orientation === 'vertical' ? plotW : plotH;
    const slot = catSpan / count;
    const maxHalfW = Math.min(48, slot * 0.36);

    const pt = (catCoord, valCoord) => (
      this.orientation === 'vertical'
        ? { x: catCoord, y: valCoord }
        : { x: valCoord, y: catCoord }
    );

    const fallbackMinBw = dataSpan > 0 ? scaledMinBw : Math.max(1e-4, (vMax - vMin) * 0.04);

    for (let i = 0; i < count; i++) {
      const ser = this.series[i];
      const st = this.stats[i];
      const kde = evaluateKde(ser.values, {
        minVal: vMin,
        maxVal: vMax,
        samples: this.samples,
        bandwidth: this.bandwidth,
        minBandwidth: this.bandwidth === null ? fallbackMinBw : Math.min(1e-4, this.bandwidth),
      });
      this.kdes.push(kde);

      const cCenter = (this.orientation === 'vertical' ? plotX : plotY) + (i + 0.5) * slot;
      const peak = kde.maxDensity > 1e-12 ? kde.maxDensity : 1;

      // Symmetric mirrored violin contour
      const rightSide = [];
      const leftSide = [];
      for (let s = 0; s < kde.xs.length; s++) {
        const cVal = valToCoord(kde.xs[s]);
        const halfOffset = (kde.densities[s] / peak) * maxHalfW;
        rightSide.push(pt(cCenter + halfOffset, cVal));
        leftSide.push(pt(cCenter - halfOffset, cVal));
      }
      leftSide.reverse();
      const violinPts = [...rightSide, ...leftSide];

      const violinBody = VectorPath.fromPoints(violinPts, {
        closed: true,
        fill: ser.color,
        fillOpacity: this.fillOpacity,
        stroke: ser.color,
        strokeWidth: this.strokeWidth,
      });
      this.add(violinBody);
      this._animNodes.push(violinBody);

      // Optional embedded mini box-and-whisker spine
      if (this.showBox) {
        const cWLow = valToCoord(st.whiskerLow);
        const cQ1 = valToCoord(st.q1);
        const cQ3 = valToCoord(st.q3);
        const cWHigh = valToCoord(st.whiskerHigh);
        const spine = VectorPath.line(pt(cCenter, cWLow), pt(cCenter, cWHigh), {
          stroke: PALETTE.inkMuted,
          strokeWidth: 1.5,
        });
        const miniHalf = Math.min(7, maxHalfW * 0.2);
        const iqrBox = VectorPath.fromPoints([
          pt(cCenter - miniHalf, cQ1),
          pt(cCenter + miniHalf, cQ1),
          pt(cCenter + miniHalf, cQ3),
          pt(cCenter - miniHalf, cQ3),
        ], {
          closed: true,
          fill: PALETTE.inkPure,
          fillOpacity: 0.78,
          stroke: PALETTE.bg,
          strokeWidth: 1,
        });
        this.add(spine, iqrBox);
        this._animNodes.push(spine, iqrBox);
      }

      // Optional median dot
      if (this.showMedian) {
        const pMed = pt(cCenter, valToCoord(st.median));
        const medDot = VectorPath.circle(4.5, {
          x: pMed.x,
          y: pMed.y,
          fill: this.medianColor,
          fillOpacity: 1,
          stroke: PALETTE.bg,
          strokeWidth: 1.2,
        });
        this.add(medDot);
        this._animNodes.push(medDot);
      }

      if (this.showLabels && ser.label) {
        this.add(new TextNode({
          idPrefix: 'violin_lbl',
          text: ser.label,
          x: this.orientation === 'vertical' ? cCenter : plotX - 44,
          y: this.orientation === 'vertical' ? plotY + plotH + 22 : cCenter,
          fontSize: Math.max(13, this.fontSize - 1),
          fontWeight: 500,
          color: PALETTE.ink,
          fontFamily: this.fontFamily,
          meta: { isPlotLabel: true },
        }));
      }
    }
  }

  _syncReveal() {
    const p = clamp(Number.isFinite(this._revealProgress) ? this._revealProgress : 1, 0, 1);
    if (Array.isArray(this._animNodes)) {
      for (const node of this._animNodes) {
        node.opacity = p;
      }
    }
  }

  render(ctx, t, stage) {
    this._syncReveal();
    super.render(ctx, t, stage);
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new ViolinPlot({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      series: this.series.map((s) => ({ label: s.label, values: [...s.values], color: s.color })),
      orientation: this.orientation,
      width: this.width,
      height: this.height,
      bandwidth: this.bandwidth,
      samples: this.samples,
      showBox: this.showBox,
      showMedian: this.showMedian,
      showGrid: this.showGrid,
      showLabels: this.showLabels,
      fillOpacity: this.fillOpacity,
      strokeWidth: this.strokeWidth,
      color: this.color,
      medianColor: this.medianColor,
      title: this.title,
      axisLabel: this.axisLabel,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      valueRange: this.valueRange ? [...this.valueRange] : null,
      revealProgress: this.revealProgress,
      ...ctorOverrides,
    });
    const builtChildren = cloned.children.slice();
    this._finalizeCopy(cloned, { deep: false, copyUpdaters, cloneSignals, id });
    cloned.children = builtChildren;
    return cloned;
  }
}

/**
 * Expressive Easing, Remotion-Accurate Interpolation & Analytical 3-Regime Spring Physics
 */

export const clamp = (v, min = 0, max = 1) => (v < min ? min : v > max ? max : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : clamp((v - a) / (b - a), 0, 1));
export const remap = (inMin, inMax, outMin, outMax, v) => lerp(outMin, outMax, invLerp(inMin, inMax, v));

/**
 * Analytic cubic-bezier solver with Newton-Raphson + 26-iteration bisection fallback.
 * Guarantees |B_x(t) - x| < 1e-7 across [0, 1] including extreme inflection curves.
 */
export function cubicBezier(x1, y1, x2, y2) {
  if (
    !Number.isFinite(x1) || !Number.isFinite(y1) ||
    !Number.isFinite(x2) || !Number.isFinite(y2) ||
    x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1
  ) {
    throw new RangeError(`cubicBezier control points invalid: (${x1}, ${y1}, ${x2}, ${y2})`);
  }

  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t) => ((ay * t + by) * t + cy) * t;
  const sampleDX = (t) => (3 * ax * t + 2 * bx) * t + cx;

  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;

    let lo = 0;
    let hi = 1;
    let t = x;

    // Up to 8 Newton-Raphson iterations
    for (let i = 0; i < 8; i++) {
      const err = sampleX(t) - x;
      if (err < 0) lo = t;
      else hi = t;
      if (Math.abs(err) < 1e-7) {
        return sampleY(t);
      }
      const dx = sampleDX(t);
      if (Math.abs(dx) < 1e-6) break;
      const next = t - err / dx;
      if (next <= lo || next >= hi) break;
      t = next;
    }

    // 26-iteration bracketed binary bisection fallback (2^-26 ~= 1.49e-8 < 1e-7)
    for (let i = 0; i < 26; i++) {
      const mid = 0.5 * (lo + hi);
      const err = sampleX(mid) - x;
      if (Math.abs(err) < 1e-7) {
        t = mid;
        break;
      }
      if (err < 0) lo = mid;
      else hi = mid;
      t = mid;
    }

    return sampleY(t);
  };
}

function buildSpringEvaluator(config = {}) {
  const mass = config.mass ?? 1;
  const stiffness = config.stiffness ?? 100;
  const damping = config.damping ?? 10;

  if (!Number.isFinite(mass) || mass <= 0) {
    throw new RangeError(`spring mass must be > 0, got ${mass}`);
  }
  if (!Number.isFinite(stiffness) || stiffness <= 0) {
    throw new RangeError(`spring stiffness must be > 0, got ${stiffness}`);
  }
  if (!Number.isFinite(damping) || damping <= 0) {
    throw new RangeError(`spring damping must be > 0, got ${damping}`);
  }

  const omega0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const isCritical = Math.abs(zeta - 1) < 1e-7;
  const omegaD = !isCritical && zeta < 1 ? omega0 * Math.sqrt(1 - zeta * zeta) : 0;
  const sOver = !isCritical && zeta > 1 ? Math.sqrt(zeta * zeta - 1) : 0;
  const g1 = omega0 * (zeta + sOver);
  const g2 = omega0 * (zeta - sOver);

  return (t) => {
    if (t <= 0) return 0;
    if (isCritical) {
      return 1 - Math.exp(-omega0 * t) * (1 + omega0 * t);
    }
    if (zeta < 1) {
      const decay = Math.exp(-zeta * omega0 * t);
      return 1 - decay * (Math.cos(omegaD * t) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * t));
    }
    // Overdamped (zeta > 1)
    return 1 - (g1 * Math.exp(-g2 * t) - g2 * Math.exp(-g1 * t)) / (g1 - g2);
  };
}

function computeSpringSettlingTime(evalUnit, durationRestThreshold, minHorizonSec, maxSettleSec = 10) {
  const dt = 1 / 240;
  const steps = Math.round(maxSettleSec / dt);
  for (let i = steps; i >= 0; i--) {
    const t = i * dt;
    if (Math.abs(evalUnit(t) - 1) > durationRestThreshold) {
      return Math.max(minHorizonSec, Math.min(maxSettleSec, t + dt));
    }
  }
  return Math.max(minHorizonSec, dt);
}

function normalizeSpringProgress(evalUnit, tEff, tRest, endVal) {
  if (Math.abs(endVal - 1) <= 0.2) {
    return endVal !== 0 ? evalUnit(tEff) / endVal : 1;
  }
  // When tRest hits maxSettleSec before settling, smoothstep additive closure
  // reaches 1.0 cleanly at tRest without 1/endVal amplification or sign inversion.
  const s = tRest > 0 ? clamp(tEff / tRest, 0, 1) : 1;
  const smooth = s * s * (3 - 2 * s);
  return evalUnit(tEff) + smooth * (1 - endVal);
}

/**
 * Remotion-accurate analytical 3-regime spring evaluator.
 * Order of operations: duration stretch -> reverse -> delay -> overshootClamping.
 */
export function spring(params = {}) {
  if (!params || typeof params !== 'object' || params.frame === undefined || params.frame === null || !Number.isFinite(params.frame)) {
    throw new TypeError(`spring({ frame, ... }) requires a finite frame number, got ${params?.frame}`);
  }

  const {
    frame,
    fps = 60,
    from = 0,
    to = 1,
    config = {},
    durationInFrames,
    delay = 0,
    reverse = false,
    durationRestThreshold = 0.005,
  } = params;

  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`spring fps must be > 0, got ${fps}`);
  }
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    throw new RangeError(`spring from/to must be finite, got (${from}, ${to})`);
  }
  if (!Number.isFinite(delay)) {
    throw new RangeError(`spring delay must be finite, got ${delay}`);
  }
  if (!Number.isFinite(durationRestThreshold) || durationRestThreshold <= 0 || durationRestThreshold >= 1) {
    throw new RangeError(`spring durationRestThreshold must be in (0, 1), got ${durationRestThreshold}`);
  }
  if (durationInFrames !== undefined && durationInFrames !== null) {
    if (!Number.isFinite(durationInFrames) || durationInFrames < 1) {
      throw new RangeError(`spring durationInFrames must be >= 1, got ${durationInFrames}`);
    }
  }

  const evalUnit = buildSpringEvaluator(config);
  const tRest = computeSpringSettlingTime(evalUnit, durationRestThreshold, 1 / fps, 10);

  // Step 1: Delay guard
  const localFrame = frame - delay;
  if (localFrame <= 0) {
    return reverse ? to : from;
  }

  // Step 2: Duration stretch & reverse normalization
  let progress;
  if (durationInFrames !== undefined && durationInFrames !== null) {
    const u = clamp(localFrame / durationInFrames, 0, 1);
    const tEff = (reverse ? 1 - u : u) * tRest;
    const endVal = evalUnit(tRest);
    progress = normalizeSpringProgress(evalUnit, tEff, tRest, endVal);
  } else if (reverse) {
    const u = clamp((localFrame / fps) / tRest, 0, 1);
    const tEff = (1 - u) * tRest;
    const endVal = evalUnit(tRest);
    progress = normalizeSpringProgress(evalUnit, tEff, tRest, endVal);
  } else {
    progress = evalUnit(localFrame / fps);
  }

  // Step 3: Overshoot clamping
  if (config.overshootClamping === true) {
    progress = clamp(progress, 0, 1);
  }

  return from + (to - from) * progress;
}

/**
 * Normalized [0, 1] -> [0, 1] analytical spring easing factory for Timeline / EASINGS.
 */
export function springEasing(config = {}) {
  const evalUnit = buildSpringEvaluator({
    mass: config.mass ?? 1,
    stiffness: config.stiffness ?? 260,
    damping: config.damping ?? 22,
  });
  const tRest = computeSpringSettlingTime(evalUnit, config.durationRestThreshold ?? 0.005, 1 / 60, 10);
  const endVal = evalUnit(tRest);
  const clampOvershoot = config.overshootClamping === true;

  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let progress = normalizeSpringProgress(evalUnit, t * tRest, tRest, endVal);
    if (clampOvershoot) progress = clamp(progress, 0, 1);
    return progress;
  };
}

const VALID_EXTRAPOLATIONS = new Set(['extend', 'clamp', 'identity', 'wrap']);

/**
 * Remotion-style multi-segment piecewise interpolation with 4 extrapolation modes.
 * Default extrapolation mode is 'clamp' per Fremion ARCHITECTURE.md.
 */
export function interpolate(input, inputRange, outputRange, opts = {}) {
  if (!Number.isFinite(input)) {
    throw new TypeError(`interpolate input must be a finite number, got ${input}`);
  }
  if (!Array.isArray(inputRange) || !Array.isArray(outputRange)) {
    throw new TypeError('interpolate inputRange and outputRange must be arrays');
  }
  if (inputRange.length !== outputRange.length) {
    throw new RangeError(`interpolate range lengths mismatch (${inputRange.length} vs ${outputRange.length})`);
  }
  if (inputRange.length < 2) {
    throw new RangeError(`interpolate requires at least 2 points, got ${inputRange.length}`);
  }
  for (let i = 0; i < inputRange.length; i++) {
    if (!Number.isFinite(inputRange[i]) || !Number.isFinite(outputRange[i])) {
      throw new RangeError(`interpolate ranges must contain finite numbers`);
    }
    if (i > 0 && inputRange[i] < inputRange[i - 1]) {
      throw new RangeError(`interpolate inputRange must be monotonically non-decreasing (index ${i}: ${inputRange[i]} < ${inputRange[i - 1]})`);
    }
  }

  const extrapolateLeft = opts.extrapolateLeft ?? 'clamp';
  const extrapolateRight = opts.extrapolateRight ?? 'clamp';
  if (!VALID_EXTRAPOLATIONS.has(extrapolateLeft)) {
    throw new RangeError(`Invalid extrapolateLeft mode: ${extrapolateLeft}`);
  }
  if (!VALID_EXTRAPOLATIONS.has(extrapolateRight)) {
    throw new RangeError(`Invalid extrapolateRight mode: ${extrapolateRight}`);
  }

  const easeFn = resolveEasing(opts.easing ?? ((t) => t));
  const last = inputRange.length - 1;
  const xMin = inputRange[0];
  const xMax = inputRange[last];

  let v = input;
  if (v < xMin) {
    if (extrapolateLeft === 'identity') return v;
    if (extrapolateLeft === 'clamp') return outputRange[0];
    if (extrapolateLeft === 'wrap') {
      const span = xMax - xMin;
      if (span === 0) return outputRange[last];
      v = ((((v - xMin) % span) + span) % span) + xMin;
    } else {
      // 'extend' on segment 0
      const x0 = inputRange[0];
      const x1 = inputRange[1];
      const u = x1 === x0 ? 0 : (v - x0) / (x1 - x0);
      return lerp(outputRange[0], outputRange[1], easeFn(u));
    }
  } else if (v > xMax) {
    if (extrapolateRight === 'identity') return v;
    if (extrapolateRight === 'clamp') return outputRange[last];
    if (extrapolateRight === 'wrap') {
      const span = xMax - xMin;
      if (span === 0) return outputRange[last];
      v = ((((v - xMin) % span) + span) % span) + xMin;
    } else {
      // 'extend' on last segment
      const x0 = inputRange[last - 1];
      const x1 = inputRange[last];
      const u = x1 === x0 ? 1 : (v - x0) / (x1 - x0);
      return lerp(outputRange[last - 1], outputRange[last], easeFn(u));
    }
  }

  // Locate segment inside [xMin, xMax]
  let seg = last - 1;
  for (let i = 0; i < last; i++) {
    if (v <= inputRange[i + 1]) {
      seg = i;
      break;
    }
  }

  const x0 = inputRange[seg];
  const x1 = inputRange[seg + 1];
  if (x1 === x0) return outputRange[seg + 1];
  const u = (v - x0) / (x1 - x0);
  return lerp(outputRange[seg], outputRange[seg + 1], easeFn(u));
}

export const EASINGS = {
  linear: (t) => t,

  // Power2 (Quad)
  'power2.in': (t) => t * t,
  'power2.out': (t) => 1 - (1 - t) * (1 - t),
  'power2.inOut': (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),

  // Power3 (Cubic) — Median-Lab's signature workhorse curve
  'power3.in': (t) => t * t * t,
  'power3.out': (t) => 1 - Math.pow(1 - t, 3),
  'power3.inOut': (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),

  // Power4 (Quart) — punchy reveals
  'power4.in': (t) => t * t * t * t,
  'power4.out': (t) => 1 - Math.pow(1 - t, 4),
  'power4.inOut': (t) => (t < 0.5 ? 8 * Math.pow(t, 4) : 1 - Math.pow(-2 * t + 2, 4) / 2),

  // Expo — razor-sharp Median camera moves & math snaps
  'expo.in': (t) => (t === 0 ? 0 : Math.pow(2, 10 * t - 10)),
  'expo.out': (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  'expo.inOut': (t) => {
    if (t === 0 || t === 1) return t;
    return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
  },

  // Sine — subtle organic drift
  'sine.inOut': (t) => -(Math.cos(Math.PI * t) - 1) / 2,

  // Back — kinetic anticipation / overshoot (Alan Becker feel)
  'back.out': (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
  'back.in': (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return c3 * t * t * t - c1 * t * t;
  },
  'back.inOut': (t) => {
    const c1 = 1.70158;
    const c2 = c1 * 1.525;
    return t < 0.5
      ? (Math.pow(2 * t, 2) * ((c2 + 1) * 2 * t - c2)) / 2
      : (Math.pow(2 * t - 2, 2) * ((c2 + 1) * (t * 2 - 2) + c2) + 2) / 2;
  },

  // Elastic — energetic bounce for physical collisions
  'elastic.out': (t) => {
    if (t === 0 || t === 1) return t;
    const c4 = (2 * Math.PI) / 3;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
  },

  // Named studio presets
  smooth: cubicBezier(0.42, 0, 0.2, 1),
  snappy: cubicBezier(0.16, 1, 0.3, 1),
  dramatic: cubicBezier(0.76, 0, 0.24, 1),
  spring: springEasing({ stiffness: 280, damping: 20 }),
  springGentle: springEasing({ stiffness: 180, damping: 24 }),
  springSnappy: springEasing({ stiffness: 420, damping: 22 }),
};

export function resolveEasing(ease) {
  if (typeof ease === 'function') return ease;
  if (typeof ease === 'string' && Object.hasOwn(EASINGS, ease)) return EASINGS[ease];
  throw new Error(`Unknown easing preset: ${String(ease)}`);
}

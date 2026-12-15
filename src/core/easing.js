/**
 * Expressive Easing, Remotion-Accurate Interpolation & Analytical 3-Regime Spring Physics
 */

export const clamp = (v, min = 0, max = 1) => (v < min ? min : v > max ? max : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : clamp((v - a) / (b - a), 0, 1));
export const remap = (inMin, inMax, outMin, outMax, v) => lerp(outMin, outMax, invLerp(inMin, inMax, v));

function attachEaseSpec(fn, spec) {
  Object.defineProperty(fn, '_easeSpec', {
    value: Object.freeze(spec),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return fn;
}

function createCubicBezier(x1, y1, x2, y2, specOverride = null) {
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

  const fn = (x) => {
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

  return attachEaseSpec(fn, specOverride ?? { kind: 'cubicBezier', x1, y1, x2, y2 });
}

/**
 * Analytic cubic-bezier solver with Newton-Raphson + 26-iteration bisection fallback.
 * Guarantees |B_x(t) - x| < 1e-7 across [0, 1] including extreme inflection curves.
 */
export function cubicBezier(x1, y1, x2, y2) {
  return createCubicBezier(x1, y1, x2, y2);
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

function createSpringEasing(config = {}, specOverride = null) {
  if (config !== undefined && config !== null && typeof config !== 'object') {
    throw new TypeError(`springEasing config must be an object, got ${typeof config}`);
  }
  const cfg = config ?? {};
  const mass = cfg.mass ?? 1;
  const stiffness = cfg.stiffness ?? 260;
  const damping = cfg.damping ?? 22;
  const durationRestThreshold = cfg.durationRestThreshold ?? 0.005;
  const overshootClamping = cfg.overshootClamping === true;

  if (!Number.isFinite(durationRestThreshold) || durationRestThreshold <= 0 || durationRestThreshold >= 1) {
    throw new RangeError(`springEasing durationRestThreshold must be in (0, 1), got ${durationRestThreshold}`);
  }

  const evalUnit = buildSpringEvaluator({ mass, stiffness, damping });
  const tRest = computeSpringSettlingTime(evalUnit, durationRestThreshold, 1 / 60, 10);
  const endVal = evalUnit(tRest);

  const fn = (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let progress = normalizeSpringProgress(evalUnit, t * tRest, tRest, endVal);
    if (overshootClamping) progress = clamp(progress, 0, 1);
    return progress;
  };

  return attachEaseSpec(
    fn,
    specOverride ?? {
      kind: 'spring',
      mass,
      stiffness,
      damping,
      overshootClamping,
      durationRestThreshold,
    }
  );
}

/**
 * Normalized [0, 1] -> [0, 1] analytical spring easing factory for Timeline / EASINGS.
 */
export function springEasing(config = {}) {
  return createSpringEasing(config);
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
  linear: attachEaseSpec((t) => t, { kind: 'preset', name: 'linear' }),

  // Power2 (Quad)
  'power2.in': attachEaseSpec((t) => t * t, { kind: 'preset', name: 'power2.in' }),
  'power2.out': attachEaseSpec((t) => 1 - (1 - t) * (1 - t), { kind: 'preset', name: 'power2.out' }),
  'power2.inOut': attachEaseSpec(
    (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
    { kind: 'preset', name: 'power2.inOut' }
  ),

  // Power3 (Cubic) — Median-Lab's signature workhorse curve
  'power3.in': attachEaseSpec((t) => t * t * t, { kind: 'preset', name: 'power3.in' }),
  'power3.out': attachEaseSpec((t) => 1 - Math.pow(1 - t, 3), { kind: 'preset', name: 'power3.out' }),
  'power3.inOut': attachEaseSpec(
    (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    { kind: 'preset', name: 'power3.inOut' }
  ),

  // Power4 (Quart) — punchy reveals
  'power4.in': attachEaseSpec((t) => t * t * t * t, { kind: 'preset', name: 'power4.in' }),
  'power4.out': attachEaseSpec((t) => 1 - Math.pow(1 - t, 4), { kind: 'preset', name: 'power4.out' }),
  'power4.inOut': attachEaseSpec(
    (t) => (t < 0.5 ? 8 * Math.pow(t, 4) : 1 - Math.pow(-2 * t + 2, 4) / 2),
    { kind: 'preset', name: 'power4.inOut' }
  ),

  // Expo — razor-sharp Median camera moves & math snaps
  'expo.in': attachEaseSpec(
    (t) => (t === 0 ? 0 : Math.pow(2, 10 * t - 10)),
    { kind: 'preset', name: 'expo.in' }
  ),
  'expo.out': attachEaseSpec(
    (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
    { kind: 'preset', name: 'expo.out' }
  ),
  'expo.inOut': attachEaseSpec((t) => {
    if (t === 0 || t === 1) return t;
    return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
  }, { kind: 'preset', name: 'expo.inOut' }),

  // Sine — subtle organic drift
  'sine.inOut': attachEaseSpec(
    (t) => -(Math.cos(Math.PI * t) - 1) / 2,
    { kind: 'preset', name: 'sine.inOut' }
  ),

  // Back — kinetic anticipation / overshoot (Alan Becker feel)
  'back.out': attachEaseSpec((t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }, { kind: 'preset', name: 'back.out' }),
  'back.in': attachEaseSpec((t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return c3 * t * t * t - c1 * t * t;
  }, { kind: 'preset', name: 'back.in' }),
  'back.inOut': attachEaseSpec((t) => {
    const c1 = 1.70158;
    const c2 = c1 * 1.525;
    return t < 0.5
      ? (Math.pow(2 * t, 2) * ((c2 + 1) * 2 * t - c2)) / 2
      : (Math.pow(2 * t - 2, 2) * ((c2 + 1) * (t * 2 - 2) + c2) + 2) / 2;
  }, { kind: 'preset', name: 'back.inOut' }),

  // Elastic — energetic bounce for physical collisions
  'elastic.out': attachEaseSpec((t) => {
    if (t === 0 || t === 1) return t;
    const c4 = (2 * Math.PI) / 3;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
  }, { kind: 'preset', name: 'elastic.out' }),

  // Named studio presets
  smooth: createCubicBezier(0.42, 0, 0.2, 1, {
    kind: 'preset',
    name: 'smooth',
    x1: 0.42,
    y1: 0,
    x2: 0.2,
    y2: 1,
  }),
  snappy: createCubicBezier(0.16, 1, 0.3, 1, {
    kind: 'preset',
    name: 'snappy',
    x1: 0.16,
    y1: 1,
    x2: 0.3,
    y2: 1,
  }),
  dramatic: createCubicBezier(0.76, 0, 0.24, 1, {
    kind: 'preset',
    name: 'dramatic',
    x1: 0.76,
    y1: 0,
    x2: 0.24,
    y2: 1,
  }),
  spring: createSpringEasing(
    { stiffness: 280, damping: 20 },
    {
      kind: 'preset',
      name: 'spring',
      mass: 1,
      stiffness: 280,
      damping: 20,
      overshootClamping: false,
      durationRestThreshold: 0.005,
    }
  ),
  springGentle: createSpringEasing(
    { stiffness: 180, damping: 24 },
    {
      kind: 'preset',
      name: 'springGentle',
      mass: 1,
      stiffness: 180,
      damping: 24,
      overshootClamping: false,
      durationRestThreshold: 0.005,
    }
  ),
  springSnappy: createSpringEasing(
    { stiffness: 420, damping: 22 },
    {
      kind: 'preset',
      name: 'springSnappy',
      mass: 1,
      stiffness: 420,
      damping: 22,
      overshootClamping: false,
      durationRestThreshold: 0.005,
    }
  ),
};

// --- Manim Rate Functions (W8-M1) ---

function assertFiniteRateParam(val, fnName, argName) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${fnName} "${argName}" must be a finite number, got ${val}`);
  }
  return val;
}

function manimSmooth(t, inflection = 10) {
  const x = clamp(t, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const err = 1 / (1 + Math.exp(inflection * 0.5));
  const raw = 1 / (1 + Math.exp(-inflection * (x - 0.5)));
  return clamp((raw - err) / (1 - 2 * err), 0, 1);
}

export function thereAndBack(t, inflection = 10) {
  assertFiniteRateParam(t, 'thereAndBack', 't');
  assertFiniteRateParam(inflection, 'thereAndBack', 'inflection');
  if (inflection <= 0) {
    throw new RangeError(`thereAndBack "inflection" must be > 0, got ${inflection}`);
  }
  const x = clamp(t, 0, 1);
  const u = x < 0.5 ? 2 * x : 2 * (1 - x);
  return manimSmooth(u, inflection);
}

export function thereAndBackWithPause(t, pauseRatio = 1 / 3) {
  assertFiniteRateParam(t, 'thereAndBackWithPause', 't');
  assertFiniteRateParam(pauseRatio, 'thereAndBackWithPause', 'pauseRatio');
  if (pauseRatio < 0 || pauseRatio >= 1) {
    throw new RangeError(`thereAndBackWithPause "pauseRatio" must be in [0, 1), got ${pauseRatio}`);
  }
  const x = clamp(t, 0, 1);
  const a = 2 / (1 - pauseRatio);
  if (x < 0.5 - pauseRatio * 0.5) {
    return manimSmooth(a * x);
  }
  if (x <= 0.5 + pauseRatio * 0.5) {
    return 1;
  }
  return manimSmooth(a * (1 - x));
}

export function rushInto(t, inflection = 10) {
  assertFiniteRateParam(t, 'rushInto', 't');
  assertFiniteRateParam(inflection, 'rushInto', 'inflection');
  if (inflection <= 0) {
    throw new RangeError(`rushInto "inflection" must be > 0, got ${inflection}`);
  }
  const x = clamp(t, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return 2 * manimSmooth(x * 0.5, inflection);
}

export function rushFrom(t, inflection = 10) {
  assertFiniteRateParam(t, 'rushFrom', 't');
  assertFiniteRateParam(inflection, 'rushFrom', 'inflection');
  if (inflection <= 0) {
    throw new RangeError(`rushFrom "inflection" must be > 0, got ${inflection}`);
  }
  const x = clamp(t, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return 2 * manimSmooth(0.5 + x * 0.5, inflection) - 1;
}

export function runningStart(t, pullFactor = -0.5) {
  assertFiniteRateParam(t, 'runningStart', 't');
  assertFiniteRateParam(pullFactor, 'runningStart', 'pullFactor');
  const x = clamp(t, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const mt = 1 - x;
  const x2 = x * x;
  const x3 = x2 * x;
  const x4 = x2 * x2;
  const x5 = x4 * x;
  const x6 = x3 * x3;
  const mt2 = mt * mt;
  const mt3 = mt2 * mt;
  const mt4 = mt2 * mt2;
  // Degree-6 Bernstein polynomial with Manim control points [0, 0, pullFactor, pullFactor, 1, 1, 1]
  return (
    15 * x2 * mt4 * pullFactor
    + 20 * x3 * mt3 * pullFactor
    + 15 * x4 * mt2
    + 6 * x5 * mt
    + x6
  );
}

export function doubleSmooth(t) {
  assertFiniteRateParam(t, 'doubleSmooth', 't');
  const x = clamp(t, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x < 0.5) {
    return 0.5 * manimSmooth(2 * x);
  }
  return 0.5 * (1 + manimSmooth(2 * x - 1));
}

export function wiggleRate(t, wiggles = 2) {
  assertFiniteRateParam(t, 'wiggleRate', 't');
  assertFiniteRateParam(wiggles, 'wiggleRate', 'wiggles');
  if (wiggles <= 0) {
    throw new RangeError(`wiggleRate "wiggles" must be > 0, got ${wiggles}`);
  }
  const x = clamp(t, 0, 1);
  if (x <= 0 || x >= 1) return 0;
  return thereAndBack(x) * Math.sin(wiggles * Math.PI * x);
}

export function lingering(t) {
  assertFiniteRateParam(t, 'lingering', 't');
  const x = clamp(t, 0, 1);
  return x < 0.8 ? x / 0.8 : 1;
}

export function notQuiteThere(tOrFn, proportion = 0.7) {
  assertFiniteRateParam(proportion, 'notQuiteThere', 'proportion');
  if (typeof tOrFn === 'function') {
    const inner = tOrFn;
    const wrapped = (t) => {
      assertFiniteRateParam(t, 'notQuiteThere', 't');
      return proportion * inner(clamp(t, 0, 1));
    };
    return attachEaseSpec(wrapped, {
      kind: 'notQuiteThere',
      proportion,
      inner: describeEasing(inner),
    });
  }
  assertFiniteRateParam(tOrFn, 'notQuiteThere', 't');
  return proportion * manimSmooth(clamp(tOrFn, 0, 1));
}

export function squishRateFunc(fn, alphaStart = 0, alphaEnd = 1) {
  if (typeof fn !== 'function' && typeof fn !== 'string' && !(fn && typeof fn === 'object' && !Array.isArray(fn))) {
    throw new TypeError(`squishRateFunc requires a rate function or easing preset, got ${fn === null ? 'null' : typeof fn}`);
  }
  const resolved = typeof fn === 'function' ? fn : resolveEasing(fn);
  if (typeof alphaStart !== 'number' || !Number.isFinite(alphaStart)) {
    throw new RangeError(`squishRateFunc alphaStart must be a finite number, got ${alphaStart}`);
  }
  if (typeof alphaEnd !== 'number' || !Number.isFinite(alphaEnd)) {
    throw new RangeError(`squishRateFunc alphaEnd must be a finite number, got ${alphaEnd}`);
  }
  if (alphaStart < 0 || alphaEnd > 1 || alphaStart >= alphaEnd) {
    throw new RangeError(`squishRateFunc requires 0 <= alphaStart < alphaEnd <= 1, got [${alphaStart}, ${alphaEnd}]`);
  }

  const span = alphaEnd - alphaStart;
  const squished = (t) => {
    assertFiniteRateParam(t, 'squishRateFunc', 't');
    if (t <= alphaStart) return resolved(0);
    if (t >= alphaEnd) return resolved(1);
    return resolved((t - alphaStart) / span);
  };

  return attachEaseSpec(squished, {
    kind: 'squish',
    alphaStart,
    alphaEnd,
    inner: describeEasing(resolved),
  });
}

for (const [name, fn] of [
  ['thereAndBack', thereAndBack],
  ['thereAndBackWithPause', thereAndBackWithPause],
  ['rushInto', rushInto],
  ['rushFrom', rushFrom],
  ['runningStart', runningStart],
  ['doubleSmooth', doubleSmooth],
  ['wiggleRate', wiggleRate],
  ['lingering', lingering],
  ['notQuiteThere', notQuiteThere],
]) {
  attachEaseSpec(fn, { kind: 'preset', name });
  EASINGS[name] = fn;
}

const STRICT_NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const CUBIC_BEZIER_RE = /^cubic-?[bB]ezier\(([^,]*),([^,]*),([^,]*),([^)]*)\)$/;
const SPRING_EASE_RE = /^spring\(([^,]*),([^,)]*)(?:,([^)]*))?\)$/;

function parseStrictNumeric(capture, rawExpr) {
  const trimmed = typeof capture === 'string' ? capture.trim() : '';
  if (!STRICT_NUMERIC_RE.test(trimmed)) {
    throw new RangeError(`Invalid numeric parameter "${capture}" in easing "${rawExpr}"`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    throw new RangeError(`Non-finite numeric parameter "${capture}" in easing "${rawExpr}"`);
  }
  return num;
}

export function resolveEasing(ease) {
  if (typeof ease === 'function') return ease;
  if (typeof ease === 'string') {
    if (Object.hasOwn(EASINGS, ease)) return EASINGS[ease];
    const trimmed = ease.trim();
    const cbMatch = trimmed.match(CUBIC_BEZIER_RE);
    if (cbMatch) {
      const x1 = parseStrictNumeric(cbMatch[1], ease);
      const y1 = parseStrictNumeric(cbMatch[2], ease);
      const x2 = parseStrictNumeric(cbMatch[3], ease);
      const y2 = parseStrictNumeric(cbMatch[4], ease);
      return cubicBezier(x1, y1, x2, y2);
    }
    const spMatch = trimmed.match(SPRING_EASE_RE);
    if (spMatch) {
      const stiffness = parseStrictNumeric(spMatch[1], ease);
      const damping = parseStrictNumeric(spMatch[2], ease);
      const mass = spMatch[3] !== undefined ? parseStrictNumeric(spMatch[3], ease) : 1;
      return springEasing({ stiffness, damping, mass });
    }
    throw new Error(`Unknown easing preset: ${String(ease)}`);
  }
  if (ease && typeof ease === 'object' && !Array.isArray(ease)) {
    const kind = ease.kind ?? ease.type;
    if (kind === 'cubicBezier') {
      if (
        !Number.isFinite(ease.x1) || !Number.isFinite(ease.y1) ||
        !Number.isFinite(ease.x2) || !Number.isFinite(ease.y2)
      ) {
        throw new RangeError('cubicBezier descriptor requires finite numeric x1, y1, x2, y2');
      }
      return cubicBezier(ease.x1, ease.y1, ease.x2, ease.y2);
    }
    if (kind === 'spring') {
      return springEasing(ease);
    }
    if (kind === 'preset' && typeof ease.name === 'string') {
      if (Object.hasOwn(EASINGS, ease.name)) return EASINGS[ease.name];
      throw new Error(`Unknown easing preset: ${ease.name}`);
    }
    throw new TypeError(`Invalid easing descriptor object: ${JSON.stringify(ease)}`);
  }
  throw new Error(`Unknown easing preset: ${String(ease)}`);
}

export function describeEasing(easeOrFn, rawInput = null) {
  const fn = typeof easeOrFn === 'function' ? easeOrFn : resolveEasing(easeOrFn);
  const raw = rawInput ?? (typeof easeOrFn === 'string' ? easeOrFn : null);
  const spec = fn._easeSpec;
  if (spec) {
    if (spec.kind === 'preset') {
      return { ...spec };
    }
    if (spec.kind === 'cubicBezier') {
      const name = typeof raw === 'string' && raw.length > 0
        ? raw
        : `cubic-bezier(${spec.x1}, ${spec.y1}, ${spec.x2}, ${spec.y2})`;
      return {
        kind: 'cubicBezier',
        name,
        x1: spec.x1,
        y1: spec.y1,
        x2: spec.x2,
        y2: spec.y2,
      };
    }
    if (spec.kind === 'spring') {
      const name = typeof raw === 'string' && raw.length > 0
        ? raw
        : `spring(${spec.stiffness}, ${spec.damping}, ${spec.mass})`;
      return {
        kind: 'spring',
        name,
        mass: spec.mass,
        stiffness: spec.stiffness,
        damping: spec.damping,
        overshootClamping: spec.overshootClamping,
        durationRestThreshold: spec.durationRestThreshold,
      };
    }
    if (spec.kind === 'squish') {
      const innerName = spec.inner?.name ?? 'custom';
      const name = typeof raw === 'string' && raw.length > 0
        ? raw
        : `squish(${innerName}, ${spec.alphaStart}, ${spec.alphaEnd})`;
      return {
        kind: 'squish',
        name,
        alphaStart: spec.alphaStart,
        alphaEnd: spec.alphaEnd,
        inner: spec.inner ? { ...spec.inner } : null,
      };
    }
    if (spec.kind === 'notQuiteThere') {
      const innerName = spec.inner?.name ?? 'smooth';
      const name = typeof raw === 'string' && raw.length > 0
        ? raw
        : `notQuiteThere(${innerName}, ${spec.proportion})`;
      return {
        kind: 'notQuiteThere',
        name,
        proportion: spec.proportion,
        inner: spec.inner ? { ...spec.inner } : null,
      };
    }
  }
  const name = typeof raw === 'string' && raw.length > 0 ? raw : (fn.name || 'custom');
  return { kind: 'custom', name };
}

function isPlainNumericObj(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function splineValueKind(val, label) {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw new RangeError(`${label} must be finite, got ${val}`);
    }
    return 'number';
  }
  if (isPlainNumericObj(val)) {
    const keys = Object.keys(val);
    if (keys.length === 0) {
      throw new RangeError(`${label} object must have at least one numeric key`);
    }
    for (const k of keys) {
      if (typeof val[k] !== 'number' || !Number.isFinite(val[k])) {
        throw new RangeError(`${label}.${k} must be a finite number, got ${val[k]}`);
      }
    }
    return 'object';
  }
  throw new TypeError(`${label} must be a finite number or plain numeric object`);
}

function cloneSplinePoint(pt, keys = null) {
  if (typeof pt === 'number') return pt;
  const out = {};
  const ks = keys ?? Object.keys(pt);
  for (const k of ks) out[k] = pt[k];
  return out;
}

function splineDist(a, b, keys) {
  if (typeof a === 'number') return Math.abs(b - a);
  let sumSq = 0;
  for (const k of keys) {
    const d = (b[k] ?? 0) - (a[k] ?? 0);
    sumSq += d * d;
  }
  return Math.sqrt(sumSq);
}

function splineAddScaled(a, b, wa, wb, keys) {
  if (typeof a === 'number') return wa * a + wb * b;
  const out = {};
  for (const k of keys) {
    out[k] = wa * (a[k] ?? 0) + wb * (b[k] ?? 0);
  }
  return out;
}

function splineReflectPhantom(anchor, neighbor, keys) {
  if (typeof anchor === 'number') return 2 * anchor - neighbor;
  const out = {};
  for (const k of keys) {
    out[k] = 2 * (anchor[k] ?? 0) - (neighbor[k] ?? 0);
  }
  return out;
}

/**
 * Evaluate a Cubic Hermite spline segment on u in [0, 1]:
 *   H(u) = (2u^3 - 3u^2 + 1) p0 + (u^3 - 2u^2 + u) m0 + (-2u^3 + 3u^2) p1 + (u^3 - u^2) m1
 * Supports finite scalar numbers and plain numeric objects (e.g. { x, y } or pose dicts).
 */
export function evaluateCubicHermite(p0, m0, p1, m1, u, opts = {}) {
  if (typeof u !== 'number' || !Number.isFinite(u)) {
    throw new RangeError(`evaluateCubicHermite u must be a finite number, got ${u}`);
  }
  if (opts !== undefined && !isPlainNumericObj(opts)) {
    throw new TypeError('evaluateCubicHermite opts must be a plain object');
  }
  const kind = splineValueKind(p0, 'evaluateCubicHermite p0');
  if (splineValueKind(m0, 'evaluateCubicHermite m0') !== kind) {
    throw new TypeError('evaluateCubicHermite p0 and m0 must have matching scalar/object types');
  }
  if (splineValueKind(p1, 'evaluateCubicHermite p1') !== kind) {
    throw new TypeError('evaluateCubicHermite p0 and p1 must have matching scalar/object types');
  }
  if (splineValueKind(m1, 'evaluateCubicHermite m1') !== kind) {
    throw new TypeError('evaluateCubicHermite p0 and m1 must have matching scalar/object types');
  }

  const doClamp = (opts ?? {}).clamp !== false;
  const t = doClamp ? clamp(u, 0, 1) : u;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  if (kind === 'number') {
    return h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
  }

  const keys = Object.keys(p0);
  const keySet = new Set(keys);
  for (const [argName, obj] of [['m0', m0], ['p1', p1], ['m1', m1]]) {
    const objKeys = Object.keys(obj);
    if (objKeys.length !== keys.length) {
      throw new RangeError(
        `evaluateCubicHermite ${argName} keys must match p0 keys (${keys.join(', ')})`,
      );
    }
    for (const k of objKeys) {
      if (!keySet.has(k)) {
        throw new RangeError(
          `evaluateCubicHermite ${argName} has mismatched key "${k}" (expected ${keys.join(', ')})`,
        );
      }
    }
  }

  const out = {};
  for (const k of keys) {
    out[k] = (
      h00 * p0[k]
      + h10 * m0[k]
      + h01 * p1[k]
      + h11 * m1[k]
    );
  }
  return out;
}

function evalBarryGoldmanSegment(p0, p1, p2, p3, s, alpha, eps, keys) {
  const rawD1 = splineDist(p1, p2, keys);
  if (rawD1 < 1e-12) {
    return cloneSplinePoint(p1, keys);
  }
  const rawD0 = splineDist(p0, p1, keys);
  const rawD2 = splineDist(p2, p3, keys);

  const d0 = alpha === 0 ? 1 : Math.max(eps, Math.pow(rawD0, alpha));
  const d1 = alpha === 0 ? 1 : Math.max(eps, Math.pow(rawD1, alpha));
  const d2 = alpha === 0 ? 1 : Math.max(eps, Math.pow(rawD2, alpha));

  const t0 = 0;
  const t1 = t0 + d0;
  const t2 = t1 + d1;
  const t3 = t2 + d2;
  const t = t1 + s * d1;

  const a1 = splineAddScaled(p0, p1, (t1 - t) / d0, (t - t0) / d0, keys);
  const a2 = splineAddScaled(p1, p2, (t2 - t) / d1, (t - t1) / d1, keys);
  const a3 = splineAddScaled(p2, p3, (t3 - t) / d2, (t - t2) / d2, keys);

  const d02 = t2 - t0;
  const d13 = t3 - t1;
  const b1 = splineAddScaled(a1, a2, (t2 - t) / d02, (t - t0) / d02, keys);
  const b2 = splineAddScaled(a2, a3, (t3 - t) / d13, (t - t1) / d13, keys);

  return splineAddScaled(b1, b2, (t2 - t) / d1, (t - t1) / d1, keys);
}

/**
 * Evaluate a Centripetal (default alpha = 0.5) Catmull-Rom spline over `points` at `u` in [0, 1].
 * Zero cusps/self-intersections on uneven chord lengths and safe on duplicate points.
 */
export function evaluateCatmullRom(points, u, opts = {}) {
  if (!Array.isArray(points)) {
    throw new TypeError('evaluateCatmullRom points must be an Array');
  }
  if (points.length < 2) {
    throw new RangeError(`evaluateCatmullRom requires at least 2 points, got ${points.length}`);
  }
  if (typeof u !== 'number' || !Number.isFinite(u)) {
    throw new RangeError(`evaluateCatmullRom u must be a finite number, got ${u}`);
  }
  if (opts !== undefined && !isPlainNumericObj(opts)) {
    throw new TypeError('evaluateCatmullRom opts must be a plain object');
  }
  const safeOpts = opts ?? {};
  const alpha = safeOpts.alpha ?? 0.5;
  if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    throw new RangeError(`evaluateCatmullRom alpha must be finite in [0, 1], got ${alpha}`);
  }
  const eps = safeOpts.eps ?? 1e-6;
  if (typeof eps !== 'number' || !Number.isFinite(eps) || eps <= 0) {
    throw new RangeError(`evaluateCatmullRom eps must be positive finite, got ${eps}`);
  }
  const closed = Boolean(safeOpts.closed ?? false);
  const parameterize = safeOpts.parameterize ?? 'uniform';
  if (parameterize !== 'uniform' && parameterize !== 'knot') {
    throw new RangeError(`evaluateCatmullRom parameterize must be 'uniform' or 'knot', got "${parameterize}"`);
  }

  const kind = splineValueKind(points[0], 'evaluateCatmullRom points[0]');
  const keys = kind === 'object' ? Object.keys(points[0]) : null;
  const keySet = keys ? new Set(keys) : null;
  for (let i = 1; i < points.length; i++) {
    if (splineValueKind(points[i], `evaluateCatmullRom points[${i}]`) !== kind) {
      throw new TypeError(`evaluateCatmullRom points[${i}] type mismatch`);
    }
    if (kind === 'object') {
      const ptKeys = Object.keys(points[i]);
      if (ptKeys.length !== keys.length) {
        throw new RangeError(
          `evaluateCatmullRom points[${i}] keys must match points[0] keys (${keys.join(', ')})`,
        );
      }
      for (const k of ptKeys) {
        if (!keySet.has(k)) {
          throw new RangeError(
            `evaluateCatmullRom points[${i}] has mismatched key "${k}" (expected ${keys.join(', ')})`,
          );
        }
      }
    }
  }

  const n = points.length;
  const segCount = closed ? n : n - 1;
  const uClamped = clamp(u, 0, 1);

  const getPt = (idx) => {
    if (closed) {
      return points[((idx % n) + n) % n];
    }
    if (idx < 0) return splineReflectPhantom(points[0], points[1], keys);
    if (idx >= n) return splineReflectPhantom(points[n - 1], points[n - 2], keys);
    return points[idx];
  };

  let seg = 0;
  let localU = 0;
  if (parameterize === 'knot') {
    const cumT = new Array(segCount + 1);
    cumT[0] = 0;
    for (let i = 0; i < segCount; i++) {
      const dRaw = splineDist(getPt(i), getPt(i + 1), keys);
      const dt = alpha === 0 ? 1 : Math.max(eps, Math.pow(dRaw, alpha));
      cumT[i + 1] = cumT[i] + dt;
    }
    const totalT = cumT[segCount];
    if (totalT <= 1e-12) {
      return cloneSplinePoint(points[0], keys);
    }
    const targetT = uClamped * totalT;
    seg = segCount - 1;
    for (let i = 0; i < segCount; i++) {
      if (targetT <= cumT[i + 1]) {
        seg = i;
        break;
      }
    }
    const span = cumT[seg + 1] - cumT[seg];
    localU = span > 1e-12 ? clamp((targetT - cumT[seg]) / span, 0, 1) : 0;
  } else {
    const scaled = uClamped * segCount;
    seg = Math.min(segCount - 1, Math.floor(scaled));
    localU = clamp(scaled - seg, 0, 1);
  }

  return evalBarryGoldmanSegment(
    getPt(seg - 1),
    getPt(seg),
    getPt(seg + 1),
    getPt(seg + 2),
    localU,
    alpha,
    eps,
    keys,
  );
}

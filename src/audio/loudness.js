/**
 * ITU-R BS.1770-4 Integrated Loudness (-14 LUFS) & 4x Oversampled True-Peak (-1.0 dBTP) Mastering
 * Pure-JS deterministic IEEE-754 DSP — zero node:* imports, browser-safe.
 */

import { clamp } from '../core/easing.js';

export const DEFAULT_TARGET_LUFS = -14.0;
export const DEFAULT_TRUE_PEAK_DB = -1.0;

export const K_WEIGHTING_48K = Object.freeze({
  stage1: Object.freeze({
    b0: 1.53512485958697,
    b1: -2.69169618940638,
    b2: 1.19839281085285,
    a0: 1.0,
    a1: -1.69065929318241,
    a2: 0.73248077421585,
  }),
  stage2: Object.freeze({
    b0: 1.0,
    b1: -2.0,
    b2: 1.0,
    a0: 1.0,
    a1: -1.99004745483398,
    a2: 0.99007225036621,
  }),
});

// 48-tap 4x polyphase Kaiser-windowed sinc interpolator (4 phases x 12 taps, beta = 6.5)
const INTERP_TAPS = 12;
const INTERP_CENTER = 5;
const KAISER_BETA = 6.5;
const POLYPHASE_TAPS = [];

function besselI0(x) {
  let sum = 1.0;
  let term = 1.0;
  const halfX = 0.5 * x;
  for (let k = 1; k <= 20; k++) {
    const ratio = halfX / k;
    term *= ratio * ratio;
    sum += term;
  }
  return sum;
}

{
  const invI0Beta = 1.0 / besselI0(KAISER_BETA);
  const halfWidth = INTERP_TAPS * 0.5;
  for (let p = 0; p < 4; p++) {
    const coeffs = new Float64Array(INTERP_TAPS);
    if (p === 0) {
      coeffs[INTERP_CENTER] = 1.0;
    } else {
      let sum = 0.0;
      const frac = p * 0.25;
      for (let m = 0; m < INTERP_TAPS; m++) {
        const d = (INTERP_CENTER - m) + frac;
        const sinc = d === 0 ? 1.0 : Math.sin(Math.PI * d) / (Math.PI * d);
        const u = d / halfWidth;
        const rad = Math.max(0, 1.0 - u * u);
        const win = besselI0(KAISER_BETA * Math.sqrt(rad)) * invI0Beta;
        const v = sinc * win;
        coeffs[m] = v;
        sum += v;
      }
      for (let m = 0; m < INTERP_TAPS; m++) {
        coeffs[m] /= sum;
      }
    }
    POLYPHASE_TAPS.push(coeffs);
  }
}

function normalizeAudioInput(input, opts = {}) {
  const defaultSr = opts.sampleRate ?? 48000;
  if (input instanceof Float32Array) {
    return {
      left: input,
      right: null,
      channels: 1,
      len: input.length,
      sampleRate: defaultSr,
    };
  }
  if (!input || typeof input !== 'object') {
    throw new TypeError('Expected audio buffer { left, right } or Float32Array');
  }

  const sampleRate = input.sampleRate ?? defaultSr;
  if (input.left && input.right && input.channels !== 1) {
    const len = Math.min(input.left.length, input.right.length);
    return {
      left: input.left,
      right: input.right,
      channels: 2,
      len,
      sampleRate,
    };
  }
  if (input.left || input.mono) {
    const mono = input.left ?? input.mono;
    return {
      left: mono,
      right: null,
      channels: 1,
      len: mono.length,
      sampleRate,
    };
  }
  throw new TypeError('Expected audio buffer with { left, right }, { mono }, or Float32Array');
}

/**
 * Compute ITU-R BS.1770-4 Stage 1 (pre-filter high-shelf) & Stage 2 (RLB high-pass)
 * biquad coefficients for the requested sample rate.
 */
export function computeKWeightingCoeffs(sampleRate = 48000) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`computeKWeightingCoeffs requires positive sampleRate, got ${sampleRate}`);
  }
  if (sampleRate === 48000) {
    return K_WEIGHTING_48K;
  }

  // Stage 1: High-shelf pre-filter
  const f1 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q1 = 0.7071752369554196;
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const K1 = Math.tan((Math.PI * f1) / sampleRate);
  const a0_1 = 1 + K1 / Q1 + K1 * K1;
  const stage1 = Object.freeze({
    b0: (Vh + (Vb * K1) / Q1 + K1 * K1) / a0_1,
    b1: (2 * (K1 * K1 - Vh)) / a0_1,
    b2: (Vh - (Vb * K1) / Q1 + K1 * K1) / a0_1,
    a0: 1.0,
    a1: (2 * (K1 * K1 - 1)) / a0_1,
    a2: (1 - K1 / Q1 + K1 * K1) / a0_1,
  });

  // Stage 2: RLB High-pass filter
  const f2 = 38.13547087602444;
  const Q2 = 0.5003270373238773;
  const K2 = Math.tan((Math.PI * f2) / sampleRate);
  const a0_2 = 1 + K2 / Q2 + K2 * K2;
  const stage2 = Object.freeze({
    b0: 1.0,
    b1: -2.0,
    b2: 1.0,
    a0: 1.0,
    a1: (2 * (K2 * K2 - 1)) / a0_2,
    a2: (1 - K2 / Q2 + K2 * K2) / a0_2,
  });

  return Object.freeze({ stage1, stage2 });
}

function isConstantChannel(src, len) {
  if (len < 2) return false;
  const first = Number.isFinite(src[0]) ? src[0] : 0;
  for (let i = 1; i < len; i++) {
    const v = Number.isFinite(src[i]) ? src[i] : 0;
    if (v !== first) return false;
  }
  return true;
}

function kWeightChannel(src, len, coeffs, outArr) {
  if (len === 0) return outArr;
  // Pure DC signals have zero steady-state energy after the 38 Hz RLB high-pass filter.
  if (isConstantChannel(src, len)) {
    outArr.fill(0);
    return outArr;
  }

  const s1 = coeffs.stage1;
  const s2 = coeffs.stage2;
  let z1_1 = 0.0;
  let z2_1 = 0.0;
  let z1_2 = 0.0;
  let z2_2 = 0.0;

  for (let i = 0; i < len; i++) {
    const raw = src[i];
    const x = Number.isFinite(raw) ? raw : 0.0;

    // Stage 1 (DF2T)
    const y1 = s1.b0 * x + z1_1;
    z1_1 = s1.b1 * x - s1.a1 * y1 + z2_1;
    z2_1 = s1.b2 * x - s1.a2 * y1;

    // Stage 2 (DF2T)
    const y2 = s2.b0 * y1 + z1_2;
    z1_2 = s2.b1 * y1 - s2.a1 * y2 + z2_2;
    z2_2 = s2.b2 * y1 - s2.a2 * y2;

    outArr[i] = y2;
  }
  return outArr;
}

/**
 * Apply ITU-R BS.1770-4 2-stage K-weighting filter to mono or stereo buffers.
 */
export function applyKWeighting(input, opts = {}) {
  const { left, right, channels, len, sampleRate } = normalizeAudioInput(input, opts);
  const coeffs = computeKWeightingCoeffs(sampleRate);

  const outL = new Float32Array(len);
  kWeightChannel(left, len, coeffs, outL);

  if (channels === 1) {
    return {
      left: outL,
      right: new Float32Array(outL),
      sampleRate,
      channels: 1,
    };
  }

  const outR = new Float32Array(len);
  kWeightChannel(right, len, coeffs, outR);
  return {
    left: outL,
    right: outR,
    sampleRate,
    channels: 2,
  };
}

function evalPolyphaseMaxAbs(buf, len, n) {
  let peak = 0.0;
  if (n >= INTERP_CENTER && n + (INTERP_TAPS - 1 - INTERP_CENTER) < len) {
    const base = n - INTERP_CENTER;
    const s0 = buf[n];
    const a0 = s0 < 0 ? -s0 : s0;
    if (a0 > peak) peak = a0;

    for (let p = 1; p < 4; p++) {
      const t = POLYPHASE_TAPS[p];
      const acc =
        t[0] * buf[base] +
        t[1] * buf[base + 1] +
        t[2] * buf[base + 2] +
        t[3] * buf[base + 3] +
        t[4] * buf[base + 4] +
        t[5] * buf[base + 5] +
        t[6] * buf[base + 6] +
        t[7] * buf[base + 7] +
        t[8] * buf[base + 8] +
        t[9] * buf[base + 9] +
        t[10] * buf[base + 10] +
        t[11] * buf[base + 11];
      const absAcc = acc < 0 ? -acc : acc;
      if (absAcc > peak) peak = absAcc;
    }
    return peak;
  }

  const raw = buf[n];
  const s0 = Number.isFinite(raw) ? raw : 0.0;
  const a0 = s0 < 0 ? -s0 : s0;
  if (a0 > peak) peak = a0;

  for (let p = 1; p < 4; p++) {
    const t = POLYPHASE_TAPS[p];
    let acc = 0.0;
    for (let m = 0; m < INTERP_TAPS; m++) {
      const idx = n + m - INTERP_CENTER;
      if (idx >= 0 && idx < len) {
        const v = buf[idx];
        acc += t[m] * (Number.isFinite(v) ? v : 0.0);
      }
    }
    const absAcc = acc < 0 ? -acc : acc;
    if (absAcc > peak) peak = absAcc;
  }
  return peak;
}

function sanitizeChannel(src, len) {
  const clean = new Float64Array(len);
  let samplePeak = 0.0;
  for (let i = 0; i < len; i++) {
    const v = src[i];
    if (Number.isFinite(v)) {
      clean[i] = v;
      const a = v < 0 ? -v : v;
      if (a > samplePeak) samplePeak = a;
    }
  }
  return { clean, samplePeak };
}

/**
 * Measure 4x oversampled inter-sample true peak (dBTP) and 1x sample peak (dBFS).
 */
export function measureTruePeak(stereo, opts = {}) {
  const { left, right, channels, len, sampleRate } = normalizeAudioInput(stereo, opts);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`measureTruePeak requires positive sampleRate, got ${sampleRate}`);
  }

  if (len === 0) {
    return {
      truePeak: 0,
      truePeakDbtp: -Infinity,
      samplePeak: 0,
      samplePeakDbfs: -Infinity,
      sampleRate,
    };
  }

  const { clean: cleanL, samplePeak: spL } = sanitizeChannel(left, len);
  let samplePeak = spL;
  let truePeak = 0.0;
  for (let n = 0; n < len; n++) {
    const p = evalPolyphaseMaxAbs(cleanL, len, n);
    if (p > truePeak) truePeak = p;
  }

  if (channels === 2 && right) {
    const { clean: cleanR, samplePeak: spR } = sanitizeChannel(right, len);
    if (spR > samplePeak) samplePeak = spR;
    for (let n = 0; n < len; n++) {
      const p = evalPolyphaseMaxAbs(cleanR, len, n);
      if (p > truePeak) truePeak = p;
    }
  }

  return {
    truePeak,
    truePeakDbtp: truePeak > 0 ? 20 * Math.log10(truePeak) : -Infinity,
    samplePeak,
    samplePeakDbfs: samplePeak > 0 ? 20 * Math.log10(samplePeak) : -Infinity,
    sampleRate,
  };
}

/**
 * Measure ITU-R BS.1770-4 gated integrated loudness (LUFS), ungated LUFS,
 * momentary max LUFS, sample peak, and 4x true peak.
 */
export function measureLoudnessLufs(stereo, opts = {}) {
  const { left, right, channels, len, sampleRate } = normalizeAudioInput(stereo, opts);
  const coeffs = computeKWeightingCoeffs(sampleRate);

  if (len === 0) {
    return {
      integratedLufs: -Infinity,
      ungatedLufs: -Infinity,
      momentaryMaxLufs: -Infinity,
      samplePeak: 0,
      samplePeakDbfs: -Infinity,
      truePeak: 0,
      truePeakDbtp: -Infinity,
      blockCount: 0,
      gatedBlockCount: 0,
      sampleRate,
    };
  }

  const kwL = new Float64Array(len);
  kWeightChannel(left, len, coeffs, kwL);
  const kwR = channels === 2 && right ? kWeightChannel(right, len, coeffs, new Float64Array(len)) : null;

  const blockSamples = Math.max(1, Math.round(0.4 * sampleRate));
  const hopSamples = Math.max(1, Math.round(0.1 * sampleRate));

  const blockStarts = [];
  if (len < blockSamples) {
    blockStarts.push(0);
  } else {
    for (let k = 0; k + blockSamples <= len; k += hopSamples) {
      blockStarts.push(k);
    }
  }

  const blockCount = blockStarts.length;
  const blockLen = len < blockSamples ? len : blockSamples;
  const blockMeanSq = new Float64Array(blockCount);
  const blockLufs = new Float64Array(blockCount);

  let ungatedSum = 0.0;
  let momentaryMaxLufs = -Infinity;

  for (let b = 0; b < blockCount; b++) {
    const start = blockStarts[b];
    const end = start + blockLen;
    let sumSq = 0.0;
    if (kwR) {
      for (let i = start; i < end; i++) {
        const l = kwL[i];
        const r = kwR[i];
        sumSq += l * l + r * r;
      }
    } else {
      for (let i = start; i < end; i++) {
        const l = kwL[i];
        sumSq += l * l;
      }
    }
    const z = sumSq / blockLen;
    blockMeanSq[b] = z;
    ungatedSum += z;
    const lk = z > 0 ? -0.691 + 10 * Math.log10(z) : -Infinity;
    blockLufs[b] = lk;
    if (lk > momentaryMaxLufs) momentaryMaxLufs = lk;
  }

  const ungatedAvg = ungatedSum / blockCount;
  const ungatedLufs = ungatedAvg > 0 ? -0.691 + 10 * Math.log10(ungatedAvg) : -Infinity;

  // Stage 1: Absolute gate (-70.0 LKFS)
  let absSum = 0.0;
  let absCount = 0;
  for (let b = 0; b < blockCount; b++) {
    if (blockLufs[b] > -70.0) {
      absSum += blockMeanSq[b];
      absCount++;
    }
  }

  let integratedLufs = -Infinity;
  let gatedBlockCount = 0;

  if (absCount > 0) {
    const absMean = absSum / absCount;
    const gammaR = (-0.691 + 10 * Math.log10(absMean)) - 10.0;

    // Stage 2: Relative gate (L_a - 10.0 LU)
    let relSum = 0.0;
    let relCount = 0;
    for (let b = 0; b < blockCount; b++) {
      if (blockLufs[b] > -70.0 && blockLufs[b] > gammaR) {
        relSum += blockMeanSq[b];
        relCount++;
      }
    }
    if (relCount > 0) {
      const relMean = relSum / relCount;
      integratedLufs = -0.691 + 10 * Math.log10(relMean);
      gatedBlockCount = relCount;
    }
  }

  const peakInfo = measureTruePeak(stereo, opts);

  return {
    integratedLufs,
    ungatedLufs,
    momentaryMaxLufs,
    samplePeak: peakInfo.samplePeak,
    samplePeakDbfs: peakInfo.samplePeakDbfs,
    truePeak: peakInfo.truePeak,
    truePeakDbtp: peakInfo.truePeakDbtp,
    blockCount,
    gatedBlockCount,
    sampleRate,
  };
}

/**
 * Coupled stereo lookahead 4x true-peak limiter with smooth soft-knee compression
 * and two-pass localized verify-and-trim safeguard.
 */
export function applyTruePeakLimiter(stereo, opts = {}) {
  const { left, right, channels, len, sampleRate } = normalizeAudioInput(stereo, opts);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`applyTruePeakLimiter requires positive sampleRate, got ${sampleRate}`);
  }

  const truePeakDb = opts.truePeakDb ?? DEFAULT_TRUE_PEAK_DB;
  if (!Number.isFinite(truePeakDb) || truePeakDb > 0 || truePeakDb < -30) {
    throw new RangeError(`truePeakDb must be in [-30, 0], got ${truePeakDb}`);
  }

  const kneeDb = opts.kneeDb ?? 1.5;
  if (!Number.isFinite(kneeDb) || kneeDb < 0) {
    throw new RangeError(`kneeDb must be >= 0, got ${kneeDb}`);
  }

  const lookaheadSec = opts.lookaheadSec ?? 0.002;
  const attackSec = opts.attackSec ?? 0.0008;
  const releaseSec = opts.releaseSec ?? 0.05;
  const inPlace = Boolean(opts.inPlace);

  const outL = inPlace ? left : new Float32Array(len);
  const outR =
    channels === 2
      ? inPlace && right
        ? right
        : new Float32Array(len)
      : new Float32Array(len);

  if (len === 0) {
    return { left: outL, right: outR, sampleRate, channels: 2 };
  }

  const cleanL = sanitizeChannel(left, len).clean;
  const cleanR = channels === 2 && right ? sanitizeChannel(right, len).clean : cleanL;

  const ceiling = Math.pow(10, truePeakDb / 20);
  const threshold = kneeDb === 0 ? ceiling * 0.999 : ceiling * Math.pow(10, -kneeDb / 20);
  const headroom = Math.max(1e-9, ceiling - threshold);
  const softCap = ceiling * 0.999;

  // 1. 4x true-peak envelope + instantaneous desired gain
  const gReq = new Float64Array(len);
  for (let n = 0; n < len; n++) {
    const pL = evalPolyphaseMaxAbs(cleanL, len, n);
    const pR = channels === 2 ? evalPolyphaseMaxAbs(cleanR, len, n) : pL;
    const env = pL > pR ? pL : pR;
    if (env <= threshold) {
      gReq[n] = 1.0;
    } else {
      const eComp = Math.min(softCap, threshold + headroom * Math.tanh((env - threshold) / headroom));
      gReq[n] = eComp / env;
    }
  }

  // 2. O(N) backward lookahead minimum-hold
  const lookaheadSamples = Math.max(1, Math.round(lookaheadSec * sampleRate) + 6);
  const gLa = new Float64Array(len);
  const deque = new Int32Array(len);
  let head = 0;
  let tail = 0;

  for (let n = len - 1; n >= 0; n--) {
    const maxIdx = n + lookaheadSamples;
    while (head < tail && deque[head] > maxIdx) {
      head++;
    }
    const val = gReq[n];
    while (head < tail && gReq[deque[tail - 1]] >= val) {
      tail--;
    }
    deque[tail++] = n;
    gLa[n] = gReq[deque[head]];
  }

  // 3. Backward attack smoothing bounded <= gLa[n]
  const aAtt = attackSec > 0 ? Math.exp(-1 / (attackSec * sampleRate)) : 0;
  const gAtt = new Float64Array(len);
  gAtt[len - 1] = gLa[len - 1];
  for (let n = len - 2; n >= 0; n--) {
    const target = gLa[n];
    const smoothed = target + (gAtt[n + 1] - target) * aAtt;
    gAtt[n] = smoothed < target ? smoothed : target;
  }

  // 4. Forward exponential release smoothing + coupled stereo apply
  const aRel = releaseSec > 0 ? Math.exp(-1 / (releaseSec * sampleRate)) : 0;
  let gPrev = gAtt[0];
  for (let n = 0; n < len; n++) {
    const target = gAtt[n];
    const g = target < gPrev ? target : target + (gPrev - target) * aRel;
    gPrev = g;
    outL[n] = cleanL[n] * g;
    outR[n] = cleanR[n] * g;
  }

  // 5. Two-pass localized verify-and-trim safeguard
  for (let pass = 0; pass < 2; pass++) {
    const bufL = sanitizeChannel(outL, len).clean;
    const bufR = channels === 2 ? sanitizeChannel(outR, len).clean : bufL;
    let maxPeak = 0.0;
    const trim = new Float64Array(len);
    trim.fill(1.0);
    let needsTrim = false;

    for (let n = 0; n < len; n++) {
      const pL = evalPolyphaseMaxAbs(bufL, len, n);
      const pR = channels === 2 ? evalPolyphaseMaxAbs(bufR, len, n) : pL;
      const p = pL > pR ? pL : pR;
      if (p > maxPeak) maxPeak = p;
      if (p > ceiling) {
        needsTrim = true;
        const factor = (ceiling * 0.999) / p;
        const lo = Math.max(0, n - INTERP_CENTER);
        const hi = Math.min(len - 1, n + (INTERP_TAPS - 1 - INTERP_CENTER));
        for (let m = lo; m <= hi; m++) {
          if (factor < trim[m]) trim[m] = factor;
        }
      }
    }

    if (!needsTrim && maxPeak <= ceiling) {
      break;
    }
    for (let n = 0; n < len; n++) {
      outL[n] = bufL[n] * trim[n];
      outR[n] = bufR[n] * trim[n];
    }
  }

  // Final scalar safeguard in case Float32 rounding left a sub-LSB overshoot
  const finalCheck = measureTruePeak(
    channels === 2 ? { left: outL, right: outR, sampleRate } : { mono: outL, sampleRate, channels: 1 }
  );
  if (finalCheck.truePeak > ceiling) {
    const scalar = (ceiling * 0.9999) / finalCheck.truePeak;
    for (let n = 0; n < len; n++) {
      outL[n] *= scalar;
      outR[n] *= scalar;
    }
  }

  return {
    left: outL,
    right: outR,
    sampleRate,
    channels: channels === 2 ? 2 : 1,
  };
}

/**
 * Broadcast loudness mastering pipeline: measures ITU-R BS.1770-4 integrated LUFS,
 * applies clamped linear gain toward targetLufs (guarded against silent/DC buffers),
 * and runs 4x true-peak limiting to <= truePeakDb.
 */
export function masterAudioBuffer(stereo, opts = {}) {
  const { left, right, channels, len, sampleRate } = normalizeAudioInput(stereo, opts);

  const targetLufs = opts.targetLufs ?? DEFAULT_TARGET_LUFS;
  if (!Number.isFinite(targetLufs) || targetLufs > 0 || targetLufs <= -70) {
    throw new RangeError(`targetLufs must be in (-70, 0], got ${targetLufs}`);
  }

  const truePeakDb = opts.truePeakDb ?? DEFAULT_TRUE_PEAK_DB;
  if (!Number.isFinite(truePeakDb) || truePeakDb > 0 || truePeakDb < -30) {
    throw new RangeError(`truePeakDb must be in [-30, 0], got ${truePeakDb}`);
  }

  const maxGainDb = opts.maxGainDb ?? 24.0;
  if (!Number.isFinite(maxGainDb) || maxGainDb < 0) {
    throw new RangeError(`maxGainDb must be >= 0, got ${maxGainDb}`);
  }

  const minLufsGate = opts.minLufsGate ?? -70.0;
  const inPlace = Boolean(opts.inPlace);

  const before = measureLoudnessLufs(
    channels === 2
      ? { left, right, sampleRate }
      : { mono: left, sampleRate, channels: 1 }
  );

  const outL = inPlace ? left : new Float32Array(len);
  const outR =
    channels === 2
      ? inPlace && right
        ? right
        : new Float32Array(len)
      : new Float32Array(len);

  let appliedGainDb = 0;
  if (Number.isFinite(before.integratedLufs) && before.integratedLufs > minLufsGate) {
    appliedGainDb = clamp(targetLufs - before.integratedLufs, -60, maxGainDb);
  }
  const linearGain = appliedGainDb === 0 ? 1.0 : Math.pow(10, appliedGainDb / 20);

  for (let i = 0; i < len; i++) {
    const l = left[i];
    const r = channels === 2 && right ? right[i] : l;
    outL[i] = (Number.isFinite(l) ? l : 0) * linearGain;
    outR[i] = (Number.isFinite(r) ? r : 0) * linearGain;
  }

  applyTruePeakLimiter(
    channels === 2
      ? { left: outL, right: outR, sampleRate }
      : { mono: outL, sampleRate, channels: 1 },
    { truePeakDb, inPlace: true }
  );

  if (channels === 1) {
    outR.set(outL);
  }

  const after = measureLoudnessLufs(
    channels === 2
      ? { left: outL, right: outR, sampleRate }
      : { mono: outL, sampleRate, channels: 1 }
  );

  return {
    left: outL,
    right: outR,
    sampleRate,
    channels: channels === 2 ? 2 : 1,
    appliedGainDb,
    before,
    after,
  };
}

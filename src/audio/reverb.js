/**
 * Deterministic Room Reverb Impulse Response Generator & UPOLS FFT Convolution
 * Shared identically between Node OfflineMixer and Browser Studio WebAudioPlayer.
 * Zero node:* imports, zero unseeded randomness, zero module-global mutable state.
 */

import { createPrng, deriveSeed } from '../core/prng.js';
import { clamp } from '../core/easing.js';

export const REVERB_PRESETS = Object.freeze(['none', 'studio', 'room', 'hall', 'plate']);

export const REVERB_PRESET_CONFIGS = Object.freeze({
  none: Object.freeze({
    durationSec: 0,
    decay: 1,
    preDelaySec: 0,
    dampingHz: 20000,
    earlyReflections: 0,
    stereoWidth: 0,
    defaultWet: 0,
  }),
  studio: Object.freeze({
    durationSec: 0.28,
    decay: 3.8,
    preDelaySec: 0.008,
    dampingHz: 6500,
    earlyReflections: 6,
    stereoWidth: 0.45,
    defaultWet: 0.14,
  }),
  room: Object.freeze({
    durationSec: 0.55,
    decay: 3.0,
    preDelaySec: 0.014,
    dampingHz: 5200,
    earlyReflections: 8,
    stereoWidth: 0.65,
    defaultWet: 0.18,
  }),
  hall: Object.freeze({
    durationSec: 1.25,
    decay: 2.2,
    preDelaySec: 0.024,
    dampingHz: 4200,
    earlyReflections: 12,
    stereoWidth: 0.85,
    defaultWet: 0.24,
  }),
  plate: Object.freeze({
    durationSec: 0.85,
    decay: 2.8,
    preDelaySec: 0.004,
    dampingHz: 7800,
    earlyReflections: 4,
    stereoWidth: 0.75,
    defaultWet: 0.20,
  }),
});

const TARGET_IR_RMS_ENERGY = 0.35;
const BLOCK_SIZE = 2048;
const FFT_SIZE = 4096;
const HALF_FFT = FFT_SIZE >> 1;
const INV_FFT_SIZE = 1 / FFT_SIZE;

// Precomputed immutable radix-2 FFT lookup tables (N = 4096)
const BIT_REV = new Uint16Array(FFT_SIZE);
const COS_TABLE = new Float64Array(HALF_FFT);
const SIN_TABLE = new Float64Array(HALF_FFT);

{
  const logN = 12; // log2(4096)
  for (let i = 0; i < FFT_SIZE; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < logN; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    BIT_REV[i] = rev;
  }
  for (let k = 0; k < HALF_FFT; k++) {
    const angle = (2 * Math.PI * k) / FFT_SIZE;
    COS_TABLE[k] = Math.cos(angle);
    SIN_TABLE[k] = Math.sin(angle);
  }
}

function fftInPlace(re, im, inverse = false) {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = BIT_REV[i];
    if (i < j) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }

  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let k = 0; k < half; k++) {
        const twIdx = k * step;
        const wr = COS_TABLE[twIdx];
        const wi = inverse ? SIN_TABLE[twIdx] : -SIN_TABLE[twIdx];
        const i0 = start + k;
        const i1 = i0 + half;
        const tr = re[i1] * wr - im[i1] * wi;
        const ti = re[i1] * wi + im[i1] * wr;
        re[i1] = re[i0] - tr;
        im[i1] = im[i0] - ti;
        re[i0] += tr;
        im[i0] += ti;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] *= INV_FFT_SIZE;
      im[i] *= INV_FFT_SIZE;
    }
  }
}

/**
 * Generate a deterministic stereo room impulse response using Mulberry32 PRNG,
 * early reflections, 1-pole LP air damping, cosine attack/tail ramps, and L2 normalization.
 */
export function generateImpulseResponse(opts = {}) {
  const preset = opts.preset ?? 'room';
  if (typeof preset !== 'string' || !REVERB_PRESETS.includes(preset)) {
    throw new RangeError(`Unknown reverb preset: ${preset}`);
  }

  const rawSampleRate = opts.sampleRate ?? 48000;
  if (!Number.isFinite(rawSampleRate) || rawSampleRate <= 0) {
    throw new RangeError(`Invalid sampleRate: ${rawSampleRate}`);
  }
  const sampleRate = Math.round(clamp(rawSampleRate, 8000, 192000));

  const cfg = REVERB_PRESET_CONFIGS[preset];
  const durationSec = opts.durationSec !== undefined ? opts.durationSec : cfg.durationSec;
  if (!Number.isFinite(durationSec) || durationSec < 0 || durationSec > 10) {
    throw new RangeError(`Invalid durationSec: ${durationSec}`);
  }

  const decay = opts.decay !== undefined ? opts.decay : cfg.decay;
  if (!Number.isFinite(decay) || decay <= 0) {
    throw new RangeError(`Invalid decay: ${decay}`);
  }

  const preDelaySec = opts.preDelaySec !== undefined ? opts.preDelaySec : cfg.preDelaySec;
  if (!Number.isFinite(preDelaySec) || preDelaySec < 0) {
    throw new RangeError(`Invalid preDelaySec: ${preDelaySec}`);
  }

  const dampingHz = opts.dampingHz !== undefined ? opts.dampingHz : cfg.dampingHz;
  if (!Number.isFinite(dampingHz) || dampingHz <= 0) {
    throw new RangeError(`Invalid dampingHz: ${dampingHz}`);
  }

  const earlyReflections =
    opts.earlyReflections !== undefined ? opts.earlyReflections : cfg.earlyReflections;
  if (!Number.isFinite(earlyReflections) || earlyReflections < 0) {
    throw new RangeError(`Invalid earlyReflections: ${earlyReflections}`);
  }

  const stereoWidth =
    opts.stereoWidth !== undefined ? clamp(opts.stereoWidth, 0, 1) : cfg.stereoWidth;
  if (!Number.isFinite(stereoWidth)) {
    throw new RangeError(`Invalid stereoWidth: ${opts.stereoWidth}`);
  }

  const seed = opts.seed !== undefined ? (Number(opts.seed) >>> 0) : 1;

  if (preset === 'none' || durationSec === 0) {
    return {
      left: new Float32Array(1),
      right: new Float32Array(1),
      sampleRate,
      channels: 2,
      preset,
      durationSec: 0,
      decay,
      seed,
    };
  }

  const prng = createPrng(deriveSeed(seed, `reverb_ir_${preset}`));
  const totalSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const preDelaySamples = Math.min(totalSamples - 1, Math.round(preDelaySec * sampleRate));

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  // Late diffusion tail
  const tailLen = Math.max(1, totalSamples - preDelaySamples);
  const attackSamples = Math.min(
    Math.round(0.002 * sampleRate),
    Math.floor(tailLen * 0.25)
  );
  const releaseSamples = Math.min(
    Math.round(0.015 * sampleRate),
    Math.max(1, Math.floor(tailLen * 0.5))
  );

  const dampCutoff = Math.min(dampingHz, 0.45 * sampleRate);
  const dampCoeff = Math.exp((-2 * Math.PI * dampCutoff) / sampleRate);
  let lpL = 0;
  let lpR = 0;

  const tailDenom = Math.max(1, tailLen - 1);
  for (let i = preDelaySamples; i < totalSamples; i++) {
    const k = i - preDelaySamples;
    const u = k / tailDenom;
    let env = Math.exp(-decay * u);

    if (attackSamples > 1 && k < attackSamples) {
      env *= 0.5 * (1 - Math.cos((Math.PI * k) / attackSamples));
    }
    const distFromEnd = tailLen - 1 - k;
    if (distFromEnd < releaseSamples) {
      env *=
        releaseSamples <= 1
          ? 0
          : 0.5 * (1 - Math.cos((Math.PI * distFromEnd) / releaseSamples));
    }

    const m = prng.gaussian(0, 1);
    const s = prng.gaussian(0, 1);
    const rawL = m + stereoWidth * s;
    const rawR = m - stereoWidth * s;

    lpL = (1 - dampCoeff) * rawL + dampCoeff * lpL;
    lpR = (1 - dampCoeff) * rawR + dampCoeff * lpR;

    left[i] = lpL * env || 0;
    right[i] = lpR * env || 0;
  }
  left[totalSamples - 1] = 0;
  right[totalSamples - 1] = 0;

  // Early reflections
  const erCount = Math.round(earlyReflections);
  if (erCount > 0 && totalSamples > 2) {
    const erMin = Math.max(1, Math.floor(preDelaySamples * 0.4));
    const erMax = Math.min(totalSamples - 2, Math.round(0.06 * sampleRate));
    if (erMax >= erMin) {
      for (let k = 0; k < erCount; k++) {
        const frac = (k + prng.float(0.15, 0.85)) / erCount;
        const tapIdx = clamp(Math.round(erMin + frac * (erMax - erMin)), 1, totalSamples - 2);
        const tapGain = 0.55 * (1 - k / (erCount + 1));
        const panJitter = prng.float(-stereoWidth, stereoWidth);
        const polarity = prng.bool(0.5) ? 1 : -1;
        left[tapIdx] += polarity * tapGain * (1 - 0.5 * panJitter);
        right[tapIdx] += polarity * tapGain * (1 + 0.5 * panJitter);
      }
    }
  }

  // L2 energy normalization (guarded for degenerate/silent short IRs)
  let sumSq = 0;
  for (let i = 0; i < totalSamples; i++) {
    const l = left[i];
    const r = right[i];
    sumSq += l * l + r * r;
  }
  const E = Math.sqrt(0.5 * sumSq);
  if (E > 1e-12) {
    const scale = TARGET_IR_RMS_ENERGY / E;
    for (let i = 0; i < totalSamples; i++) {
      left[i] = left[i] * scale || 0;
      right[i] = right[i] * scale || 0;
    }
  }

  return {
    left,
    right,
    sampleRate,
    channels: 2,
    preset,
    durationSec,
    decay,
    seed,
  };
}

function convolveChannelUpols(dry, ir, outLen) {
  const out = new Float32Array(outLen);
  const dryLen = dry.length;
  const irLen = ir.length;
  if (dryLen === 0 || irLen === 0 || outLen === 0) {
    return out;
  }

  const numPartitions = Math.ceil(irLen / BLOCK_SIZE);
  const hpRe = new Array(numPartitions);
  const hpIm = new Array(numPartitions);

  for (let p = 0; p < numPartitions; p++) {
    const re = new Float64Array(FFT_SIZE);
    const im = new Float64Array(FFT_SIZE);
    const start = p * BLOCK_SIZE;
    const end = Math.min(irLen, start + BLOCK_SIZE);
    for (let i = start; i < end; i++) {
      const v = ir[i];
      re[i - start] = Number.isFinite(v) ? v : 0;
    }
    fftInPlace(re, im, false);
    hpRe[p] = re;
    hpIm[p] = im;
  }

  // Circular Frequency-Domain Delay Line (FDL)
  const fdlRe = new Array(numPartitions);
  const fdlIm = new Array(numPartitions);
  for (let p = 0; p < numPartitions; p++) {
    fdlRe[p] = new Float64Array(FFT_SIZE);
    fdlIm[p] = new Float64Array(FFT_SIZE);
  }

  const accRe = new Float64Array(FFT_SIZE);
  const accIm = new Float64Array(FFT_SIZE);
  const numInputBlocks = Math.ceil(dryLen / BLOCK_SIZE);
  const totalOutBlocks = Math.ceil(outLen / BLOCK_SIZE);

  let head = 0;
  for (let blk = 0; blk < totalOutBlocks; blk++) {
    head = (head + 1) % numPartitions;
    const curRe = fdlRe[head];
    const curIm = fdlIm[head];

    if (blk < numInputBlocks) {
      curRe.fill(0);
      curIm.fill(0);
      const start = blk * BLOCK_SIZE;
      const end = Math.min(dryLen, start + BLOCK_SIZE);
      for (let i = start; i < end; i++) {
        const v = dry[i];
        curRe[i - start] = Number.isFinite(v) ? v : 0;
      }
      fftInPlace(curRe, curIm, false);
    } else {
      curRe.fill(0);
      curIm.fill(0);
    }

    accRe.fill(0);
    accIm.fill(0);

    const activePartitions = Math.min(numPartitions, blk + 1);
    for (let p = 0; p < activePartitions; p++) {
      const srcBlk = blk - p;
      if (srcBlk >= numInputBlocks) continue;
      const slot = (head - p + numPartitions) % numPartitions;
      const xRe = fdlRe[slot];
      const xIm = fdlIm[slot];
      const hRe = hpRe[p];
      const hIm = hpIm[p];

      // Real-signal conjugate symmetry allows evaluating bins 0..N/2 and mirroring
      for (let w = 0; w <= HALF_FFT; w++) {
        const xr = xRe[w];
        const xi = xIm[w];
        const hr = hRe[w];
        const hi = hIm[w];
        accRe[w] += xr * hr - xi * hi;
        accIm[w] += xr * hi + xi * hr;
      }
    }

    for (let w = 1; w < HALF_FFT; w++) {
      accRe[FFT_SIZE - w] = accRe[w];
      accIm[FFT_SIZE - w] = -accIm[w];
    }

    fftInPlace(accRe, accIm, true);

    const outStart = blk * BLOCK_SIZE;
    const copyLen = Math.min(FFT_SIZE, outLen - outStart);
    for (let i = 0; i < copyLen; i++) {
      out[outStart + i] += accRe[i];
    }
  }

  return out;
}

/**
 * Convolve a stereo dry buffer with a stereo impulse response using pure-JS
 * Uniformly Partitioned Overlap-Add (UPOLS, B=2048, N_fft=4096) radix-2 FFT.
 */
export function convolveStereo(inputStereo, irStereo, opts = {}) {
  if (!inputStereo || !inputStereo.left) {
    throw new TypeError('convolveStereo requires inputStereo with { left, right }');
  }
  if (!irStereo || !irStereo.left) {
    throw new TypeError('convolveStereo requires irStereo with { left, right }');
  }

  const dryL = inputStereo.left;
  const dryR = inputStereo.right ?? inputStereo.left;
  const dryLen = Math.min(dryL.length, dryR.length);

  const irL = irStereo.left;
  const irR = irStereo.right ?? irStereo.left;
  const irLen = Math.min(irL.length, irR.length);

  const sampleRate = inputStereo.sampleRate ?? irStereo.sampleRate ?? 48000;
  const preserveTail = Boolean(opts.preserveTail);
  const outLen =
    dryLen === 0 || irLen === 0
      ? 0
      : preserveTail
        ? dryLen + irLen - 1
        : dryLen;

  if (outLen === 0 || (irLen === 1 && irL[0] === 0 && irR[0] === 0)) {
    return {
      left: new Float32Array(outLen),
      right: new Float32Array(outLen),
      sampleRate,
      channels: 2,
    };
  }

  const subDryL = dryL.length === dryLen ? dryL : dryL.subarray(0, dryLen);
  const subDryR = dryR.length === dryLen ? dryR : dryR.subarray(0, dryLen);
  const subIrL = irL.length === irLen ? irL : irL.subarray(0, irLen);
  const subIrR = irR.length === irLen ? irR : irR.subarray(0, irLen);

  return {
    left: convolveChannelUpols(subDryL, subIrL, outLen),
    right: convolveChannelUpols(subDryR, subIrR, outLen),
    sampleRate,
    channels: 2,
  };
}

/**
 * Apply deterministic convolution reverb (dry/wet parallel mix) to a stereo buffer.
 */
export function applyConvolutionReverb(buffer, opts = {}) {
  if (!buffer || !buffer.left) {
    throw new TypeError('applyConvolutionReverb requires a stereo buffer with { left, right }');
  }

  const preset = opts.preset ?? opts.ir?.preset ?? 'room';
  if (typeof preset !== 'string' || !REVERB_PRESETS.includes(preset)) {
    throw new RangeError(`Unknown reverb preset: ${preset}`);
  }

  const cfg = REVERB_PRESET_CONFIGS[preset];
  const sampleRate = opts.sampleRate ?? buffer.sampleRate ?? 48000;
  const wet = opts.wet !== undefined ? opts.wet : cfg.defaultWet;
  const dry = opts.dry !== undefined ? opts.dry : 1.0;

  if (!Number.isFinite(wet) || wet < 0) {
    throw new RangeError(`Invalid reverb wet gain: ${wet}`);
  }
  if (!Number.isFinite(dry) || dry < 0) {
    throw new RangeError(`Invalid reverb dry gain: ${dry}`);
  }

  const ir =
    opts.ir ??
    generateImpulseResponse({
      preset,
      sampleRate,
      durationSec: opts.durationSec,
      decay: opts.decay,
      preDelaySec: opts.preDelaySec,
      dampingHz: opts.dampingHz,
      earlyReflections: opts.earlyReflections,
      stereoWidth: opts.stereoWidth,
      seed: opts.seed,
    });

  const inL = buffer.left;
  const inR = buffer.right ?? buffer.left;
  const inLen = Math.min(inL.length, inR.length);
  const preserveTail = Boolean(opts.preserveTail);

  if (ir.durationSec === 0 || wet === 0) {
    const outL = new Float32Array(inLen);
    const outR = new Float32Array(inLen);
    for (let i = 0; i < inLen; i++) {
      const l = inL[i];
      const r = inR[i];
      outL[i] = (Number.isFinite(l) ? l : 0) * dry;
      outR[i] = (Number.isFinite(r) ? r : 0) * dry;
    }
    return {
      left: outL,
      right: outR,
      sampleRate: ir.sampleRate,
      channels: 2,
      ir,
    };
  }

  const wetBuf = convolveStereo({ left: inL, right: inR, sampleRate: ir.sampleRate }, ir, {
    preserveTail,
  });
  const outLen = wetBuf.left.length;
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);

  for (let i = 0; i < outLen; i++) {
    const dl = i < inLen && Number.isFinite(inL[i]) ? inL[i] : 0;
    const dr = i < inLen && Number.isFinite(inR[i]) ? inR[i] : 0;
    outL[i] = dl * dry + wetBuf.left[i] * wet;
    outR[i] = dr * dry + wetBuf.right[i] * wet;
  }

  return {
    left: outL,
    right: outR,
    sampleRate: ir.sampleRate,
    channels: 2,
    ir,
  };
}

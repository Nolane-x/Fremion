/**
 * Deterministic Procedural Ambient Soundscape Synthesizer (48kHz Stereo Pure-JS DSP)
 * Shared identically between Node OfflineMixer and Browser Studio WebAudioPlayer.
 * Zero node:* imports, zero unseeded randomness, zero module-global mutable counters.
 */

import { createPrng, deriveSeed } from '../core/prng.js';
import { clamp } from '../core/easing.js';

export const AMBIENT_SCORE_PRESETS = Object.freeze([
  'obsidian-drone',
  'documentary-pulse',
  'kinetic-tension',
  'minimal-clarity',
]);

export const AMBIENT_SCORE_SCALES = Object.freeze([
  'minor-pentatonic',
  'dorian',
  'natural-minor',
  'lydian',
  'major-pentatonic',
]);

const SCALE_SEMITONES = Object.freeze({
  'minor-pentatonic': Object.freeze([0, 3, 5, 7, 10, 12, 15, 17, 19]),
  dorian: Object.freeze([0, 2, 3, 5, 7, 9, 10, 12, 14]),
  'natural-minor': Object.freeze([0, 2, 3, 5, 7, 8, 10, 12, 14]),
  lydian: Object.freeze([0, 2, 4, 6, 7, 9, 11, 12, 14]),
  'major-pentatonic': Object.freeze([0, 2, 4, 7, 9, 12, 14, 16, 19]),
});

export const AMBIENT_SCORE_PRESET_CONFIGS = Object.freeze({
  'obsidian-drone': Object.freeze({
    rootHz: 65.41,
    scale: 'minor-pentatonic',
    bpm: 64,
    droneGain: 0.48,
    noiseGain: 0.08,
    pulseGain: 0.14,
    riserGain: 0.25,
    baseTension: 0.35,
    eighthGrid: false,
  }),
  'documentary-pulse': Object.freeze({
    rootHz: 73.42,
    scale: 'dorian',
    bpm: 84,
    droneGain: 0.42,
    noiseGain: 0.06,
    pulseGain: 0.28,
    riserGain: 0.24,
    baseTension: 0.45,
    eighthGrid: true,
  }),
  'kinetic-tension': Object.freeze({
    rootHz: 55.0,
    scale: 'natural-minor',
    bpm: 108,
    droneGain: 0.44,
    noiseGain: 0.14,
    pulseGain: 0.26,
    riserGain: 0.36,
    baseTension: 0.62,
    eighthGrid: true,
  }),
  'minimal-clarity': Object.freeze({
    rootHz: 82.41,
    scale: 'lydian',
    bpm: 72,
    droneGain: 0.36,
    noiseGain: 0.05,
    pulseGain: 0.22,
    riserGain: 0.18,
    baseTension: 0.24,
    eighthGrid: false,
  }),
});

function assertFiniteRange(val, name, min, max) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
    throw new RangeError(`AmbientScore ${name} must be a finite number in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function normalizeTensionCurve(rawCurve) {
  if (rawCurve === undefined || rawCurve === null) return null;
  if (!Array.isArray(rawCurve)) {
    throw new TypeError('AmbientScore tensionCurve must be an array of { time, tension }');
  }
  const normalized = rawCurve.map((pt, idx) => {
    if (!pt || typeof pt !== 'object') {
      throw new TypeError(`AmbientScore tensionCurve[${idx}] must be an object`);
    }
    const time = Number(pt.time);
    const tension = Number(pt.tension);
    if (!Number.isFinite(time) || time < 0) {
      throw new RangeError(`AmbientScore tensionCurve[${idx}].time must be >= 0, got ${pt.time}`);
    }
    if (!Number.isFinite(tension) || tension < 0 || tension > 1) {
      throw new RangeError(`AmbientScore tensionCurve[${idx}].tension must be in [0, 1], got ${pt.tension}`);
    }
    return Object.freeze({ time, tension });
  });
  normalized.sort((a, b) => a.time - b.time);
  return Object.freeze(normalized);
}

function normalizeSwells(rawSwells) {
  if (rawSwells === undefined || rawSwells === null) return Object.freeze([]);
  if (!Array.isArray(rawSwells)) {
    throw new TypeError('AmbientScore swells must be an array of { time, duration?, intensity? }');
  }
  const normalized = rawSwells.map((sw, idx) => {
    if (!sw || typeof sw !== 'object') {
      throw new TypeError(`AmbientScore swells[${idx}] must be an object`);
    }
    const time = Number(sw.time);
    if (!Number.isFinite(time) || time < 0) {
      throw new RangeError(`AmbientScore swells[${idx}].time must be >= 0, got ${sw.time}`);
    }
    const duration = sw.duration !== undefined && sw.duration !== null ? Number(sw.duration) : 2.5;
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new RangeError(`AmbientScore swells[${idx}].duration must be > 0, got ${sw.duration}`);
    }
    const intensity = sw.intensity !== undefined && sw.intensity !== null ? Number(sw.intensity) : 0.75;
    if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
      throw new RangeError(`AmbientScore swells[${idx}].intensity must be in [0, 1], got ${sw.intensity}`);
    }
    return Object.freeze({ time, duration, intensity });
  });
  normalized.sort((a, b) => a.time - b.time);
  return Object.freeze(normalized);
}

/**
 * Validate and normalize an AmbientScore recipe object (or preset string).
 */
export function validateAmbientScoreRecipe(recipe = {}, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const requireDuration = safeOpts.requireDuration !== false;

  let raw;
  if (typeof recipe === 'string') {
    raw = { preset: recipe.trim() };
  } else if (recipe instanceof AmbientScore) {
    raw = recipe.recipe;
  } else if (recipe && typeof recipe === 'object' && !Array.isArray(recipe)) {
    raw = recipe;
  } else {
    throw new TypeError('AmbientScore recipe must be an object or preset string');
  }

  const presetRaw = raw.preset ?? 'obsidian-drone';
  if (typeof presetRaw !== 'string') {
    throw new TypeError(`AmbientScore preset must be a string, got ${typeof presetRaw}`);
  }
  const preset = presetRaw.trim();
  if (!AMBIENT_SCORE_PRESETS.includes(preset)) {
    throw new RangeError(
      `Unknown AmbientScore preset "${preset}". Expected one of: ${AMBIENT_SCORE_PRESETS.join(', ')}`
    );
  }

  const cfg = AMBIENT_SCORE_PRESET_CONFIGS[preset];

  let durationSec = null;
  if (raw.durationSec !== undefined && raw.durationSec !== null) {
    const d = Number(raw.durationSec);
    if (!Number.isFinite(d) || d <= 0) {
      throw new RangeError(`AmbientScore durationSec must be > 0, got ${raw.durationSec}`);
    }
    durationSec = d;
  } else if (requireDuration) {
    throw new RangeError('AmbientScore recipe requires positive finite durationSec');
  }

  const sampleRateRaw = raw.sampleRate ?? 48000;
  if (typeof sampleRateRaw !== 'number' || !Number.isInteger(sampleRateRaw) || sampleRateRaw <= 0) {
    throw new RangeError(`AmbientScore sampleRate must be a positive integer, got ${sampleRateRaw}`);
  }
  const sampleRate = sampleRateRaw;

  const seedRaw = raw.seed ?? 1337;
  if (typeof seedRaw !== 'number' || !Number.isFinite(seedRaw)) {
    throw new TypeError(`AmbientScore seed must be a finite number, got ${seedRaw}`);
  }
  const seed = (seedRaw >>> 0);

  const rootHz = assertFiniteRange(raw.rootHz ?? cfg.rootHz, 'rootHz', 32, 440);

  const scaleRaw = raw.scale ?? cfg.scale;
  if (typeof scaleRaw !== 'string') {
    throw new TypeError(`AmbientScore scale must be a string, got ${typeof scaleRaw}`);
  }
  const scale = scaleRaw.trim();
  if (!AMBIENT_SCORE_SCALES.includes(scale)) {
    throw new RangeError(
      `Unknown AmbientScore scale "${scale}". Expected one of: ${AMBIENT_SCORE_SCALES.join(', ')}`
    );
  }

  const bpm = assertFiniteRange(raw.bpm ?? cfg.bpm, 'bpm', 40, 180);
  const droneGain = assertFiniteRange(raw.droneGain ?? cfg.droneGain, 'droneGain', 0, 1);
  const noiseGain = assertFiniteRange(raw.noiseGain ?? cfg.noiseGain, 'noiseGain', 0, 1);
  const pulseGain = assertFiniteRange(raw.pulseGain ?? cfg.pulseGain, 'pulseGain', 0, 1);
  const riserGain = assertFiniteRange(raw.riserGain ?? cfg.riserGain, 'riserGain', 0, 1);

  const tensionCurve = normalizeTensionCurve(raw.tensionCurve);
  const swells = normalizeSwells(raw.swells);

  const out = {
    preset,
    durationSec,
    sampleRate,
    seed,
    rootHz,
    scale,
    bpm,
    droneGain,
    noiseGain,
    pulseGain,
    riserGain,
    tensionCurve,
    swells,
  };
  if (raw.title !== undefined && raw.title !== null) {
    out.title = String(raw.title).normalize('NFC');
  }
  if (raw.label !== undefined && raw.label !== null) {
    out.label = String(raw.label).normalize('NFC');
  }
  return Object.freeze(out);
}

/**
 * 2x-oversampled Chamberlin State-Variable Filter returning { low, band } for DSP stability.
 */
function createSvfFilter() {
  let low = 0;
  let band = 0;
  return (x, cutoffHz, q, sampleRate) => {
    const maxFc = 0.42 * sampleRate;
    const fc = clamp(cutoffHz, 20, maxFc);
    const invQ = 1 / Math.max(0.5, q);
    const subSr = sampleRate * 2;
    const f = 2 * Math.sin((Math.PI * fc) / subSr);
    for (let s = 0; s < 2; s++) {
      const high = x - low - invQ * band;
      band += f * high;
      low += f * band;
    }
    return { low, band };
  };
}

function evaluateTensionAt(tSec, tensionCurve, defaultTension) {
  if (!tensionCurve || tensionCurve.length === 0) {
    return defaultTension;
  }
  if (tSec <= tensionCurve[0].time) {
    return tensionCurve[0].tension;
  }
  const lastIdx = tensionCurve.length - 1;
  if (tSec >= tensionCurve[lastIdx].time) {
    return tensionCurve[lastIdx].tension;
  }
  for (let i = 0; i < lastIdx; i++) {
    const a = tensionCurve[i];
    const b = tensionCurve[i + 1];
    if (tSec >= a.time && tSec <= b.time) {
      const span = b.time - a.time;
      if (span <= 1e-9) return b.tension;
      const u = (tSec - a.time) / span;
      return clamp(a.tension + (b.tension - a.tension) * u, 0, 1);
    }
  }
  return defaultTension;
}

/**
 * Synthesize deterministic 48kHz stereo PCM Float32Arrays from a declarative AmbientScore recipe.
 */
export function generateAmbientScoreSamples(recipeInput) {
  const recipe = validateAmbientScoreRecipe(recipeInput, { requireDuration: true });
  const sr = recipe.sampleRate;
  const totalSamples = Math.max(1, Math.round(recipe.durationSec * sr));
  const exactDurationSec = totalSamples / sr;

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const cfg = AMBIENT_SCORE_PRESET_CONFIGS[recipe.preset];
  const prng = createPrng(deriveSeed(recipe.seed, `ambient:${recipe.preset}:${recipe.scale}`));

  const twoPi = Math.PI * 2;
  const f0 = recipe.rootHz;
  const detuneHz = 0.35;

  // Deterministic initial oscillator phases and slow LFO parameters
  let phF0L = prng.float(0, twoPi);
  let phF0R = prng.float(0, twoPi);
  let phFifthL = prng.float(0, twoPi);
  let phFifthR = prng.float(0, twoPi);
  let phOct = prng.float(0, twoPi);
  let phSub = prng.float(0, twoPi);

  const lfoFreq1 = prng.float(0.08, 0.14);
  const lfoFreq2 = prng.float(0.11, 0.17);
  const lfoPhase1 = prng.float(0, twoPi);
  const lfoPhase2 = prng.float(0, twoPi);

  const dPhF0L = (twoPi * Math.min(0.42 * sr, Math.max(20, f0 - detuneHz))) / sr;
  const dPhF0R = (twoPi * Math.min(0.42 * sr, f0 + detuneHz)) / sr;
  const dPhFifthL = (twoPi * Math.min(0.42 * sr, f0 * 1.5 - detuneHz * 0.5)) / sr;
  const dPhFifthR = (twoPi * Math.min(0.42 * sr, f0 * 1.5 + detuneHz * 0.5)) / sr;
  const dPhOct = (twoPi * Math.min(0.42 * sr, f0 * 2.0)) / sr;
  const dPhSub = (twoPi * Math.min(0.42 * sr, Math.max(20, f0 * 0.5))) / sr;
  const dLfo1 = (twoPi * lfoFreq1) / sr;
  const dLfo2 = (twoPi * lfoFreq2) / sr;

  let lfo1 = lfoPhase1;
  let lfo2 = lfoPhase2;

  const svfNoiseL = createSvfFilter();
  const svfNoiseR = createSvfFilter();

  const droneGain = recipe.droneGain;
  const noiseGain = recipe.noiseGain;
  const tensionCurve = recipe.tensionCurve;
  const defaultTension = cfg.baseTension;

  // 1. Drone harmonics + 2. Tension-modulated filtered noise bed
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sr;
    const tension = evaluateTensionAt(t, tensionCurve, defaultTension);

    const mod1 = 0.78 + 0.22 * Math.sin(lfo1);
    const mod2 = 0.78 + 0.22 * Math.sin(lfo2);
    const bright = 0.55 + 0.45 * tension;

    const dL =
      Math.sin(phF0L) * 0.52 * mod1
      + Math.sin(phFifthL) * 0.26 * bright * mod2
      + Math.sin(phOct) * 0.16 * bright
      + Math.sin(phSub) * 0.18;

    const dR =
      Math.sin(phF0R) * 0.52 * mod2
      + Math.sin(phFifthR) * 0.26 * bright * mod1
      + Math.sin(phOct + 0.35) * 0.16 * bright
      + Math.sin(phSub + 0.2) * 0.18;

    const noiseCutoff = 280 + 1120 * tension;
    const wnL = prng.next() * 2 - 1;
    const wnR = prng.next() * 2 - 1;
    const nL = svfNoiseL(wnL, noiseCutoff, 0.85, sr).low;
    const nR = svfNoiseR(wnR, noiseCutoff, 0.85, sr).low;

    left[i] = dL * droneGain + nL * noiseGain;
    right[i] = dR * droneGain + nR * noiseGain;

    phF0L = (phF0L + dPhF0L) % twoPi;
    phF0R = (phF0R + dPhF0R) % twoPi;
    phFifthL = (phFifthL + dPhFifthL) % twoPi;
    phFifthR = (phFifthR + dPhFifthR) % twoPi;
    phOct = (phOct + dPhOct) % twoPi;
    phSub = (phSub + dPhSub) % twoPi;
    lfo1 = (lfo1 + dLfo1) % twoPi;
    lfo2 = (lfo2 + dLfo2) % twoPi;
  }

  // 3. Subtle Pulse Arpeggio along selected scale
  if (recipe.pulseGain > 0) {
    const scaleIntervals = SCALE_SEMITONES[recipe.scale];
    const stepSec = cfg.eighthGrid ? 30 / recipe.bpm : 60 / recipe.bpm;
    const stepCount = Math.ceil(exactDurationSec / stepSec);
    const baseArpPattern = [0, 2, 4, 2, 1, 3, 4, 5];

    for (let step = 0; step < stepCount; step++) {
      const noteStartSec = step * stepSec;
      const startSample = Math.round(noteStartSec * sr);
      if (startSample >= totalSamples) break;

      const tension = evaluateTensionAt(noteStartSec, tensionCurve, defaultTension);
      // Skip sparse steps when tension is low in minimal/obsidian presets
      if (!cfg.eighthGrid && step % 2 === 1 && prng.next() > 0.35 + 0.55 * tension) {
        continue;
      }

      const patternIdx = baseArpPattern[step % baseArpPattern.length];
      const degreeIdx = (patternIdx + (prng.next() < 0.22 ? 1 : 0)) % scaleIntervals.length;
      const semitone = scaleIntervals[degreeIdx];
      const octaveMult = tension > 0.65 && step % 4 === 3 ? 4 : 2;
      const noteHz = Math.min(0.42 * sr, f0 * octaveMult * Math.pow(2, semitone / 12));

      const noteDurSec = Math.min(stepSec * 1.35, 0.48);
      const noteLen = Math.max(1, Math.round(noteDurSec * sr));
      const endSample = Math.min(totalSamples, startSample + noteLen);

      const pan = (step % 2 === 0 ? -0.28 : 0.28) * prng.float(0.6, 1.0);
      const panAngle = ((pan + 1) * Math.PI) * 0.25;
      const panL = Math.cos(panAngle);
      const panR = Math.sin(panAngle);

      const amp = recipe.pulseGain * (0.45 + 0.55 * tension) * prng.float(0.82, 1.0);
      const dPh1 = (twoPi * noteHz) / sr;
      const dPh2 = (twoPi * Math.min(0.42 * sr, noteHz * 2)) / sr;
      let ph1 = prng.float(0, 0.4);
      let ph2 = prng.float(0, 0.4);

      for (let i = startSample; i < endSample; i++) {
        const localIdx = i - startSample;
        const u = noteLen > 1 ? localIdx / (noteLen - 1) : 0;
        const env = Math.sin(Math.PI * u);
        const bellEnv = env * env;
        const sig = (Math.sin(ph1) * 0.8 + Math.sin(ph2) * 0.2 * (1 - u)) * bellEnv * amp;
        left[i] += sig * panL;
        right[i] += sig * panR;
        ph1 += dPh1;
        ph2 += dPh2;
      }
    }
  }

  // 4. Beat-aligned Tension Risers / Swells
  if (recipe.riserGain > 0 && recipe.swells.length > 0) {
    const tailSec = 0.25;
    for (const sw of recipe.swells) {
      const riseStartSec = sw.time - sw.duration;
      const releaseEndSec = sw.time + tailSec;
      const startSample = Math.max(0, Math.round(riseStartSec * sr));
      const peakSample = Math.round(sw.time * sr);
      const endSample = Math.min(totalSamples, Math.round(releaseEndSec * sr));
      if (endSample <= startSample) continue;

      const svfRiseL = createSvfFilter();
      const svfRiseR = createSvfFilter();
      let phShimmer1 = prng.float(0, twoPi);
      let phShimmer2 = prng.float(0, twoPi);
      const amp = recipe.riserGain * sw.intensity;

      for (let i = startSample; i < endSample; i++) {
        const t = i / sr;
        let env;
        let uRise;
        if (i <= peakSample) {
          uRise = clamp((t - riseStartSec) / sw.duration, 0, 1);
          const microIn = uRise < 0.05 ? Math.sin((Math.PI * 0.5 * uRise) / 0.05) : 1.0;
          env = Math.exp(3.4 * (uRise - 1)) * microIn;
        } else {
          uRise = 1.0;
          const uTail = clamp((t - sw.time) / tailSec, 0, 1);
          env = 0.5 * (1 + Math.cos(Math.PI * uTail));
        }

        const fc = 220 + 2200 * (uRise * uRise);
        const wnL = prng.next() * 2 - 1;
        const wnR = prng.next() * 2 - 1;
        const bandL = svfRiseL(wnL, fc, 1.9, sr).band;
        const bandR = svfRiseR(wnR, fc, 1.9, sr).band;

        const shimmerFreq = Math.min(0.42 * sr, f0 * (2.0 + 1.0 * uRise));
        const fifthFreq = Math.min(0.42 * sr, f0 * 3.0);
        phShimmer1 += (twoPi * shimmerFreq) / sr;
        phShimmer2 += (twoPi * fifthFreq) / sr;
        const shim = (Math.sin(phShimmer1) * 0.35 + Math.sin(phShimmer2) * 0.22);

        left[i] += (bandL * 0.55 + shim) * env * amp;
        right[i] += (bandR * 0.55 + shim) * env * amp;
      }
    }
  }

  // 5. Clickless 30ms cosine boundary envelope + soft tanh saturation guard
  const fadeSamples = Math.min(Math.floor(totalSamples * 0.4), Math.max(1, Math.round(0.03 * sr)));
  for (let i = 0; i < fadeSamples; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
    left[i] *= w;
    right[i] *= w;
  }
  for (let i = 0; i < fadeSamples; i++) {
    const idx = totalSamples - 1 - i;
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
    left[idx] *= w;
    right[idx] *= w;
  }

  for (let i = 0; i < totalSamples; i++) {
    const l = left[i];
    const r = right[i];
    left[i] = Number.isFinite(l) ? Math.tanh(l * 0.95) : 0;
    right[i] = Number.isFinite(r) ? Math.tanh(r * 0.95) : 0;
  }

  return {
    left,
    right,
    sampleRate: sr,
    durationSec: exactDurationSec,
    recipe,
  };
}

/**
 * Declarative Procedural Ambient Score encapsulating recipe validation, caching, and Timeline track export.
 */
export class AmbientScore {
  constructor(recipeOrPreset = {}) {
    this.recipe = validateAmbientScoreRecipe(recipeOrPreset, { requireDuration: false });
    this._cache = new Map();
  }

  synthesize(opts = {}) {
    const extra = opts && typeof opts === 'object' ? opts : {};
    const merged = validateAmbientScoreRecipe({ ...this.recipe, ...extra }, { requireDuration: true });
    const cacheKey = JSON.stringify(merged);
    if (this._cache.has(cacheKey)) {
      return this._cache.get(cacheKey);
    }
    const pcm = generateAmbientScoreSamples(merged);
    this._cache.set(cacheKey, pcm);
    return pcm;
  }

  toTrackSpec(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const mergedRecipe = validateAmbientScoreRecipe(
      { ...this.recipe, ...(safeOpts.recipe || {}), ...(safeOpts.durationSec != null ? { durationSec: safeOpts.durationSec } : {}), ...(safeOpts.seed != null ? { seed: safeOpts.seed } : {}) },
      { requireDuration: false }
    );
    const time = safeOpts.time ?? safeOpts.start ?? 0;
    return {
      preset: mergedRecipe.preset,
      recipe: mergedRecipe,
      time,
      start: time,
      end: safeOpts.end ?? null,
      durationSec: mergedRecipe.durationSec,
      volume: safeOpts.volume ?? safeOpts.gain ?? 0.16,
      duckTo: safeOpts.duckTo ?? 0.28,
      fadeIn: safeOpts.fadeIn ?? 1.5,
      fadeOut: safeOpts.fadeOut ?? 2.0,
      reverb: safeOpts.reverb ?? 0,
      loop: Boolean(safeOpts.loop ?? false),
      seed: mergedRecipe.seed,
    };
  }
}

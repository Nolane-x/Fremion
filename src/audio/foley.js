/**
 * Deterministic Procedural Foley Synthesizer (48kHz Stereo Pure-JS DSP)
 * Shared identically between Node OfflineMixer and Browser Studio WebAudioPlayer.
 * Zero node:* imports, zero unseeded randomness, zero module-global mutable counters.
 */

import { createPrng, deriveSeed } from '../core/prng.js';
import { clamp } from '../core/easing.js';

export const FOLEY_PRESETS = Object.freeze([
  'whoosh',
  'impact',
  'subDrop',
  'tick',
  'click',
  'pen',
  'chime',
]);

export const FOLEY_ALIASES = Object.freeze({
  chalk: 'pen',
  reveal: 'chime',
  subdrop: 'subDrop',
  sub_drop: 'subDrop',
});

export const FOLEY_DEFAULT_DURATIONS = Object.freeze({
  whoosh: 0.36,
  impact: 0.42,
  subDrop: 0.85,
  tick: 0.045,
  click: 0.035,
  pen: 0.22,
  chime: 0.75,
});

const CANONICAL_LOWER = new Map(
  FOLEY_PRESETS.map((p) => [p.toLowerCase(), p])
);

export function resolveFoleyPreset(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (CANONICAL_LOWER.has(trimmed.toLowerCase())) {
    return CANONICAL_LOWER.get(trimmed.toLowerCase());
  }
  const alias = FOLEY_ALIASES[trimmed.toLowerCase()];
  return alias ?? null;
}

export function isFoleyPreset(name) {
  return resolveFoleyPreset(name) !== null;
}

/**
 * 2-pole Chamberlin State-Variable Filter (SVF) returning bandpass output.
 * Stable for f < sampleRate / 6 (caller clamps cutoff <= 0.42 * sampleRate,
 * and we run 2x oversampled step internally when cutoff > 0.22 * sr).
 */
function createSvfBandpass() {
  let low = 0;
  let band = 0;
  return (x, cutoffHz, q, sampleRate) => {
    const maxFc = 0.42 * sampleRate;
    const fc = clamp(cutoffHz, 20, maxFc);
    const invQ = 1 / Math.max(0.5, q);
    // 2x internal oversampling guarantees SVF stability up to 0.42 * sampleRate
    const subSr = sampleRate * 2;
    const f = 2 * Math.sin((Math.PI * fc) / subSr);
    for (let s = 0; s < 2; s++) {
      const high = x - low - invQ * band;
      band += f * high;
      low += f * band;
    }
    return band;
  };
}

function applyEdgeEnvelope(mono, attackSec, releaseSec, sampleRate) {
  const n = mono.length;
  if (n === 0) return;
  const att = Math.min(Math.floor(n * 0.4), Math.max(1, Math.round(attackSec * sampleRate)));
  const rel = Math.min(Math.floor(n * 0.5), Math.max(1, Math.round(releaseSec * sampleRate)));

  for (let i = 0; i < att; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / att));
    mono[i] *= w;
  }
  for (let i = 0; i < rel; i++) {
    const idx = n - 1 - i;
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / rel));
    mono[idx] *= w;
  }
}

function normalizePeak(mono, targetPeak = 0.92) {
  let peak = 0;
  for (let i = 0; i < mono.length; i++) {
    const a = Math.abs(mono[i]);
    if (a > peak) peak = a;
  }
  if (peak > 1e-9) {
    const scale = targetPeak / peak;
    for (let i = 0; i < mono.length; i++) {
      mono[i] *= scale;
    }
  }
}

function synthWhoosh(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  let phase = 0;
  const dur = n / sr;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = n > 1 ? i / (n - 1) : 0;
    const env = Math.pow(u, 0.7) * Math.pow(1 - u, 1.6);
    const noise = prng.next() * 2 - 1;
    const sweep = Math.pow(Math.sin(Math.PI * u), 1.4);
    const fc = (260 + 1800 * sweep) * pitch;
    const filtered = svf(noise, fc, 1.8, sr);

    const airFreq = Math.min(0.45 * sr, (90 + 90 * u) * pitch);
    phase += (2 * Math.PI * airFreq) / sr;
    const airBody = Math.sin(phase) * 0.15;

    mono[i] = (filtered * 0.85 + airBody) * env;
  }

  applyEdgeEnvelope(mono, Math.min(0.006, dur * 0.1), Math.min(0.03, dur * 0.25), sr);
  normalizePeak(mono, 0.9);
  return mono;
}

function synthImpact(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  let subPhase = 0;
  let punchPhase = 0;
  const dur = n / sr;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const subFreq = Math.min(0.45 * sr, (52 + 165 * Math.exp(-t / 0.022)) * pitch);
    subPhase += (2 * Math.PI * subFreq) / sr;
    const sub = Math.sin(subPhase) * Math.exp(-t / 0.095);

    const punchFreq = Math.min(0.45 * sr, 240 * pitch);
    punchPhase += (2 * Math.PI * punchFreq) / sr;
    const punch = Math.sin(punchPhase) * Math.exp(-t / 0.025) * 0.28;

    const noise = prng.next() * 2 - 1;
    const snap = svf(noise, 1400 * pitch, 2.0, sr) * Math.exp(-t / 0.008) * 0.65;

    mono[i] = Math.tanh((sub + punch + snap) * 1.15);
  }

  applyEdgeEnvelope(mono, 0.001, Math.min(0.025, dur * 0.2), sr);
  normalizePeak(mono, 0.94);
  return mono;
}

function synthSubDrop(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  let phase1 = 0;
  let phase2 = 0;
  const dur = n / sr;
  const detune = 1 + prng.float(-0.002, 0.002);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f1 = Math.min(0.45 * sr, (34 + 101 * Math.exp(-t / 0.16)) * pitch * detune);
    phase1 += (2 * Math.PI * f1) / sr;
    const f2 = Math.min(0.45 * sr, f1 * 2);
    phase2 += (2 * Math.PI * f2) / sr;

    const env = Math.exp(-t / 0.32);
    const body = Math.sin(phase1) * env + Math.sin(phase2) * 0.15 * Math.exp(-t / 0.18);
    mono[i] = body;
  }

  applyEdgeEnvelope(mono, 0.005, Math.min(0.04, dur * 0.15), sr);
  normalizePeak(mono, 0.92);
  return mono;
}

function synthTick(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const f1 = Math.min(0.45 * sr, 2200 * pitch * (1 + prng.float(-0.015, 0.015)));
  const f2 = Math.min(0.45 * sr, 4750 * pitch * (1 + prng.float(-0.015, 0.015)));
  const ph1Off = prng.float(0, 0.25);
  const ph2Off = prng.float(0, 0.25);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const modal =
      (Math.sin(2 * Math.PI * f1 * t + ph1Off) * 0.65 +
        Math.sin(2 * Math.PI * f2 * t + ph2Off) * 0.35) *
      Math.exp(-t / 0.0055);
    const impulse = (prng.next() * 2 - 1) * Math.exp(-t / 0.0018) * 0.25;
    mono[i] = modal + impulse;
  }

  applyEdgeEnvelope(mono, 0.0005, Math.min(0.008, dur * 0.25), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthClick(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  let phase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const freq = Math.min(0.45 * sr, (950 + 1800 * Math.exp(-t / 0.0025)) * pitch);
    phase += (2 * Math.PI * freq) / sr;
    const pop = Math.sin(phase) * Math.exp(-t / 0.005);
    const snap = (prng.next() * 2 - 1) * Math.exp(-t / 0.0012) * 0.22;
    mono[i] = pop + snap;
  }

  applyEdgeEnvelope(mono, 0.0004, Math.min(0.006, dur * 0.25), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthPen(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  const fMod1 = 38 + prng.float(0, 8);
  const fMod2 = 54 + prng.float(0, 8);
  const ph1 = prng.float(0, Math.PI * 2);
  const ph2 = prng.float(0, Math.PI * 2);
  let lpFriction = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = n > 1 ? i / (n - 1) : 0;
    const noise = prng.next() * 2 - 1;
    const grit = svf(noise, 2400 * pitch, 3.5, sr);

    lpFriction = lpFriction * 0.96 + (prng.next() * 2 - 1) * 0.04;
    const mod =
      0.55 +
      0.25 * Math.sin(2 * Math.PI * fMod1 * t + ph1) +
      0.2 * Math.sin(2 * Math.PI * fMod2 * t + ph2) +
      lpFriction * 1.4;
    const strokeEnv = Math.sin(Math.PI * u) ** 0.6;
    const nibTap =
      Math.sin(2 * Math.PI * Math.min(0.45 * sr, 780 * pitch) * t) *
      Math.exp(-t / 0.014) *
      0.16;

    mono[i] = grit * Math.max(0.1, mod) * strokeEnv + nibTap;
  }

  applyEdgeEnvelope(mono, 0.002, Math.min(0.02, dur * 0.2), sr);
  normalizePeak(mono, 0.86);
  return mono;
}

function synthChime(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const baseFreq = 587.33 * pitch; // D5
  const ratios = [1, 2, 2.76, 4.07];
  const amps = [0.55, 0.25, 0.14, 0.06];
  const decays = [0.28, 0.18, 0.11, 0.07];
  const freqs = ratios.map((r) => baseFreq * r * (1 + prng.float(-0.003, 0.003)));
  const phases = ratios.map(() => prng.float(0, 0.08));

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let sum = 0;
    for (let k = 0; k < ratios.length; k++) {
      if (freqs[k] < 0.46 * sr) {
        sum += Math.sin(2 * Math.PI * freqs[k] * t + phases[k]) * amps[k] * Math.exp(-t / decays[k]);
      }
    }
    mono[i] = sum;
  }

  applyEdgeEnvelope(mono, 0.003, Math.min(0.035, dur * 0.2), sr);
  normalizePeak(mono, 0.9);
  return mono;
}

const SYNTH_MAP = {
  whoosh: synthWhoosh,
  impact: synthImpact,
  subDrop: synthSubDrop,
  tick: synthTick,
  click: synthClick,
  pen: synthPen,
  chime: synthChime,
};

function parseFoleyArgs(presetOrOpts, maybeParams, maybeSampleRate) {
  if (presetOrOpts && typeof presetOrOpts === 'object' && !Array.isArray(presetOrOpts)) {
    return {
      rawPreset: presetOrOpts.preset ?? presetOrOpts.id,
      sampleRate: presetOrOpts.sampleRate ?? 48000,
      pitch: presetOrOpts.pitch ?? 1.0,
      volume: presetOrOpts.volume ?? presetOrOpts.gain ?? 0.75,
      pan: presetOrOpts.pan ?? 0,
      seed: presetOrOpts.seed ?? 1,
      duration: presetOrOpts.duration,
    };
  }
  const params = maybeParams && typeof maybeParams === 'object' ? maybeParams : {};
  return {
    rawPreset: presetOrOpts,
    sampleRate: params.sampleRate ?? maybeSampleRate ?? 48000,
    pitch: params.pitch ?? 1.0,
    volume: params.volume ?? params.gain ?? 0.75,
    pan: params.pan ?? 0,
    seed: params.seed ?? 1,
    duration: params.duration,
  };
}

/**
 * Generate deterministic stereo Procedural Foley PCM samples.
 * Supports both:
 *   generateFoleySamples({ preset, sampleRate, pitch, volume, pan, seed, duration })
 *   generateFoleySamples(preset, params, sampleRate)
 */
export function generateFoleySamples(presetOrOpts, maybeParams = {}, maybeSampleRate = 48000) {
  const args = parseFoleyArgs(presetOrOpts, maybeParams, maybeSampleRate);
  const preset = resolveFoleyPreset(args.rawPreset);
  if (!preset) {
    throw new RangeError(`Unknown foley preset: ${String(args.rawPreset)}`);
  }

  if (!Number.isFinite(args.sampleRate) || args.sampleRate <= 0) {
    throw new RangeError(`generateFoleySamples requires positive sampleRate, got ${args.sampleRate}`);
  }
  const sampleRate = clamp(Math.round(args.sampleRate), 8000, 192000);
  const pitch = clamp(Number.isFinite(args.pitch) ? args.pitch : 1.0, 0.25, 4.0);
  const volume = clamp(Number.isFinite(args.volume) ? args.volume : 0.75, 0, 2.0);
  const pan = clamp(Number.isFinite(args.pan) ? args.pan : 0, -1, 1);
  const seed = Number.isFinite(Number(args.seed)) ? (Number(args.seed) >>> 0) : 1;

  let durationSec;
  if (args.duration !== undefined && args.duration !== null) {
    if (!Number.isFinite(args.duration) || args.duration <= 0) {
      throw new RangeError(`generateFoleySamples duration must be > 0, got ${args.duration}`);
    }
    durationSec = clamp(args.duration, 0.005, 30);
  } else {
    durationSec = FOLEY_DEFAULT_DURATIONS[preset];
  }

  const totalSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const actualDurationSec = totalSamples / sampleRate;
  const prng = createPrng(deriveSeed(seed, preset));
  const mono = SYNTH_MAP[preset](totalSamples, sampleRate, pitch, prng);

  // Equal-power stereo panning with exact hard-L / hard-R isolation
  const theta = (pan + 1) * (Math.PI * 0.25);
  const gainL = pan <= -1 ? 1 : pan >= 1 ? 0 : Math.cos(theta);
  const gainR = pan <= -1 ? 0 : pan >= 1 ? 1 : Math.sin(theta);

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  for (let i = 0; i < totalSamples; i++) {
    const s = mono[i] * volume;
    left[i] = gainL === 0 ? 0 : clamp(s * gainL, -1, 1) + 0;
    right[i] = gainR === 0 ? 0 : clamp(s * gainR, -1, 1) + 0;
  }

  return {
    left,
    right,
    sampleRate,
    channels: 2,
    preset,
    durationSec: actualDurationSec,
  };
}

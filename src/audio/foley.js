/**
 * Deterministic Procedural Foley Synthesizer (48kHz Stereo Pure-JS DSP)
 * Shared identically between Node OfflineMixer and Browser Studio WebAudioPlayer.
 * Zero node:* imports, zero unseeded randomness, zero module-global mutable counters.
 */

import { createPrng, deriveSeed } from '../core/prng.js';
import { clamp } from '../core/easing.js';

export const FOLEY_CORE_PRESETS = Object.freeze([
  'whoosh',
  'impact',
  'subDrop',
  'tick',
  'click',
  'pen',
  'chime',
]);

export const FOLEY_PRESETS = Object.freeze([
  // 7 Core (indices 0..6 preserved)
  'whoosh',
  'impact',
  'subDrop',
  'tick',
  'click',
  'pen',
  'chime',
  // Motion & Cinema (4 new)
  'whooshSharp',
  'boom',
  'riser',
  'sweepDown',
  // Tactile Writing, Paper & Ink (5 new)
  'penSweep',
  'chalkStroke',
  'chalkErase',
  'paperRustle',
  'highlighter',
  // Mechanical & Optical (4 new)
  'shutterSnap',
  'relay',
  'latch',
  'typewriter',
  // UI, Data & Editorial (4 new)
  'uiConfirm',
  'uiError',
  'pop',
  'spark',
  // Glitch, Telemetry & Stingers (4 new)
  'glitch',
  'staticPop',
  'ping',
  'tensionPulse',
]);

export const FOLEY_CATEGORIES = Object.freeze({
  motion: Object.freeze(['whoosh', 'whooshSharp', 'impact', 'subDrop', 'boom', 'riser', 'sweepDown']),
  tactile: Object.freeze(['pen', 'penSweep', 'chalkStroke', 'chalkErase', 'paperRustle', 'highlighter']),
  mechanical: Object.freeze(['tick', 'click', 'shutterSnap', 'relay', 'latch', 'typewriter']),
  ui: Object.freeze(['chime', 'uiConfirm', 'uiError', 'pop', 'spark']),
  telemetry: Object.freeze(['glitch', 'staticPop', 'ping', 'tensionPulse']),
});

export const FOLEY_ALIASES = Object.freeze({
  chalk: 'pen',
  reveal: 'chime',
  subdrop: 'subDrop',
  sub_drop: 'subDrop',
  whoosh_sharp: 'whooshSharp',
  sweep_down: 'sweepDown',
  sub_boom: 'boom',
  pen_sweep: 'penSweep',
  chalk_stroke: 'chalkStroke',
  chalk_erase: 'chalkErase',
  paper_rustle: 'paperRustle',
  paper: 'paperRustle',
  shutter_snap: 'shutterSnap',
  shutter: 'shutterSnap',
  ui_confirm: 'uiConfirm',
  confirm: 'uiConfirm',
  ui_error: 'uiError',
  error: 'uiError',
  static_pop: 'staticPop',
  static: 'staticPop',
  tension_pulse: 'tensionPulse',
});

export const FOLEY_DEFAULT_DURATIONS = Object.freeze({
  whoosh: 0.36,
  impact: 0.42,
  subDrop: 0.85,
  tick: 0.045,
  click: 0.035,
  pen: 0.22,
  chime: 0.75,
  whooshSharp: 0.22,
  boom: 1.15,
  riser: 1.40,
  sweepDown: 0.48,
  penSweep: 0.38,
  chalkStroke: 0.28,
  chalkErase: 0.45,
  paperRustle: 0.34,
  highlighter: 0.32,
  shutterSnap: 0.095,
  relay: 0.065,
  latch: 0.110,
  typewriter: 0.080,
  uiConfirm: 0.24,
  uiError: 0.28,
  pop: 0.055,
  spark: 0.18,
  glitch: 0.16,
  staticPop: 0.075,
  ping: 0.55,
  tensionPulse: 0.60,
});

const CANONICAL_LOWER = new Map(
  FOLEY_PRESETS.map((p) => [p.toLowerCase(), p])
);

export function resolveFoleyPreset(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (CANONICAL_LOWER.has(lower)) {
    return CANONICAL_LOWER.get(lower);
  }
  return Object.hasOwn(FOLEY_ALIASES, lower) ? FOLEY_ALIASES[lower] : null;
}

export function isFoleyPreset(name) {
  return resolveFoleyPreset(name) !== null;
}

/**
 * List canonical Foley presets, optionally filtered by category.
 */
export function listFoleyPresets(category = null) {
  if (category == null) {
    return FOLEY_PRESETS.slice();
  }
  if (typeof category !== 'string') {
    throw new RangeError(`Unknown foley category: ${String(category)}`);
  }
  const key = category.trim().toLowerCase();
  if (!Object.hasOwn(FOLEY_CATEGORIES, key)) {
    throw new RangeError(`Unknown foley category: ${String(category)}`);
  }
  return FOLEY_CATEGORIES[key].slice();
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

function synthWhooshSharp(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  let phase = prng.float(0, 0.3);
  const detune = 1 + prng.float(-0.015, 0.015);

  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0;
    const env = Math.pow(u, 0.45) * Math.pow(1 - u, 2.2);
    const noise = prng.next() * 2 - 1;
    const fc = (450 + 2950 * Math.pow(Math.sin(Math.PI * u), 0.9)) * pitch * detune;
    const filtered = svf(noise, fc, 2.8, sr);

    const bodyFreq = Math.min(0.45 * sr, 180 * pitch * detune);
    phase += (2 * Math.PI * bodyFreq) / sr;
    const body = Math.sin(phase) * 0.22;

    mono[i] = (filtered * 0.9 + body) * env;
  }

  applyEdgeEnvelope(mono, Math.min(0.004, dur * 0.1), Math.min(0.02, dur * 0.25), sr);
  normalizePeak(mono, 0.9);
  return mono;
}

function synthBoom(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.005, 0.005);
  let phase = prng.float(0, 0.15);
  let lpRumble = 0;
  const fcLp = Math.min(0.45 * sr, 180 * pitch);
  const aLp = Math.exp((-2 * Math.PI * fcLp) / sr);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = Math.min(0.45 * sr, (28 + 38 * Math.exp(-t / 0.11)) * pitch * detune);
    phase += (2 * Math.PI * f) / sr;
    const sub = Math.sin(phase) * Math.exp(-t / 0.48);

    const noise = prng.next() * 2 - 1;
    lpRumble = (1 - aLp) * noise + aLp * lpRumble;
    const rumble = lpRumble * Math.exp(-t / 0.36) * 0.55;

    mono[i] = Math.tanh(1.3 * (sub + rumble));
  }

  applyEdgeEnvelope(mono, Math.min(0.004, dur * 0.1), Math.min(0.05, dur * 0.15), sr);
  normalizePeak(mono, 0.93);
  return mono;
}

function synthRiser(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  const detune = 1 + prng.float(-0.004, 0.004);
  let p1 = prng.float(0, 0.5);
  let p2 = prng.float(0, 0.5);

  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0;
    const riseEnv = Math.pow(u, 1.6);
    const trem = 0.65 + 0.35 * Math.sin(2 * Math.PI * (4 * u + 7 * u * u) * dur);

    const noise = prng.next() * 2 - 1;
    const fc = (180 + 3620 * Math.pow(u, 2.2)) * pitch;
    const air = svf(noise, fc, 2.4, sr);

    const fBase = (110 + 330 * u) * pitch * detune;
    const f1 = Math.min(0.45 * sr, fBase);
    const f2 = Math.min(0.45 * sr, fBase * 1.008);
    p1 += (2 * Math.PI * f1) / sr;
    p2 += (2 * Math.PI * f2) / sr;
    const osc = (Math.sin(p1) + Math.sin(p2)) * 0.22;

    mono[i] = (air * 0.78 + osc) * riseEnv * trem;
  }

  applyEdgeEnvelope(mono, Math.min(0.015, dur * 0.1), Math.min(0.025, dur * 0.15), sr);
  normalizePeak(mono, 0.9);
  return mono;
}

function synthSweepDown(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  const detune = 1 + prng.float(-0.008, 0.008);
  let phase = prng.float(0, 0.2);

  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0;
    const decay = Math.exp(-u * 3);
    const fc = (160 + 3040 * decay) * pitch * detune;
    const noise = prng.next() * 2 - 1;
    const air = svf(noise, fc, 2.0, sr);

    const glideF = Math.min(0.45 * sr, (55 + 165 * decay) * pitch * detune);
    phase += (2 * Math.PI * glideF) / sr;
    const sub = Math.sin(phase) * 0.42;

    const env = Math.pow(1 - u, 0.75);
    mono[i] = (air * 0.7 + sub) * env;
  }

  applyEdgeEnvelope(mono, Math.min(0.004, dur * 0.1), Math.min(0.03, dur * 0.2), sr);
  normalizePeak(mono, 0.9);
  return mono;
}

function synthPenSweep(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  const fMod = 28 + prng.float(0, 10);
  const phMod = prng.float(0, Math.PI * 2);
  let lp = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = n > 1 ? i / (n - 1) : 0;
    const noise = prng.next() * 2 - 1;
    const fc = (1600 + 1200 * u) * pitch;
    const felt = svf(noise, fc, 1.9, sr);
    lp = 0.94 * lp + 0.06 * (prng.next() * 2 - 1);
    const mod = 0.72 + 0.28 * Math.sin(2 * Math.PI * fMod * t + phMod);
    const env = Math.pow(Math.sin(Math.PI * u), 0.75);
    mono[i] = (felt * 0.8 + lp * 1.1) * mod * env;
  }

  applyEdgeEnvelope(mono, Math.min(0.003, dur * 0.1), Math.min(0.025, dur * 0.2), sr);
  normalizePeak(mono, 0.86);
  return mono;
}

function synthChalkStroke(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf1 = createSvfBandpass();
  const svf2 = createSvfBandpass();
  const dur = n / sr;
  const fStutter = prng.float(65, 95);
  const ph = prng.float(0, Math.PI * 2);
  const fTap = Math.min(0.45 * sr, 420 * pitch);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = n > 1 ? i / (n - 1) : 0;
    const n1 = prng.next() * 2 - 1;
    const n2 = prng.next() * 2 - 1;
    const m1 = svf1(n1, 3100 * pitch, 4.5, sr);
    const m2 = svf2(n2, 5400 * pitch, 5.0, sr);
    const gate = 0.35 + 0.65 * Math.max(0, Math.sin(2 * Math.PI * fStutter * t + ph));
    const strokeEnv = Math.pow(Math.sin(Math.PI * u), 0.5);
    const slateTap = Math.sin(2 * Math.PI * fTap * t) * Math.exp(-t / 0.012) * 0.22;
    mono[i] = (m1 * 0.65 + m2 * 0.45) * gate * strokeEnv + slateTap;
  }

  applyEdgeEnvelope(mono, Math.min(0.002, dur * 0.1), Math.min(0.02, dur * 0.2), sr);
  normalizePeak(mono, 0.86);
  return mono;
}

function synthChalkErase(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svfLow = createSvfBandpass();
  const svfHigh = createSvfBandpass();
  const dur = n / sr;
  const ph = prng.float(0, 0.35);

  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0;
    const noise = prng.next() * 2 - 1;
    const lowBrush = svfLow(noise, 950 * pitch, 1.1, sr);
    const highBrush = svfHigh(noise, 2600 * pitch, 1.4, sr);
    const passEnv = 0.08 + 0.92 * Math.pow(Math.sin(2 * Math.PI * u + ph * 0.05), 2);
    mono[i] = (lowBrush * 0.6 + highBrush * 0.55) * passEnv;
  }

  applyEdgeEnvelope(mono, Math.min(0.006, dur * 0.1), Math.min(0.03, dur * 0.2), sr);
  normalizePeak(mono, 0.86);
  return mono;
}

function synthPaperRustle(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf1 = createSvfBandpass();
  const svf2 = createSvfBandpass();
  const dur = n / sr;
  let lp = 0;
  let lpBurst = 0.3;

  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0;
    const noise = prng.next() * 2 - 1;
    lp = lp * 0.84 + noise * 0.16;
    const hp = noise - lp;
    const b1 = svf1(hp, 2200 * pitch, 1.8, sr);
    const b2 = svf2(hp, 4800 * pitch, 2.2, sr);

    const impulse = prng.next() < 0.04 ? prng.float(0.35, 1.0) : 0;
    lpBurst = lpBurst * 0.985 + impulse * 0.08;
    const env = Math.pow(Math.sin(Math.PI * u), 0.5) * (0.25 + clamp(lpBurst, 0, 1.5));
    mono[i] = (b1 * 0.6 + b2 * 0.5) * env;
  }

  applyEdgeEnvelope(mono, Math.min(0.004, dur * 0.1), Math.min(0.025, dur * 0.2), sr);
  normalizePeak(mono, 0.86);
  return mono;
}

function synthHighlighter(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  const fSqueak = Math.min(0.45 * sr, 2950 * pitch * (1 + prng.float(-0.015, 0.015)));
  const ph = prng.float(0, Math.PI * 2);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = n > 1 ? i / (n - 1) : 0;
    const noise = prng.next() * 2 - 1;
    const mid = svf(noise, 1250 * pitch, 2.4, sr);
    const squeak = Math.sin(2 * Math.PI * fSqueak * t + ph) * 0.08;
    const arch = Math.pow(Math.sin(Math.PI * u), 0.8);
    mono[i] = (mid * 0.9 + squeak) * arch;
  }

  applyEdgeEnvelope(mono, Math.min(0.004, dur * 0.1), Math.min(0.025, dur * 0.2), sr);
  normalizePeak(mono, 0.86);
  return mono;
}

function synthShutterSnap(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf1 = createSvfBandpass();
  const svf2 = createSvfBandpass();
  const dur = n / sr;
  const t1 = 0.028;
  const fRing1 = Math.min(0.45 * sr, 1450 * pitch * (1 + prng.float(-0.015, 0.015)));
  const fBody2 = Math.min(0.45 * sr, 920 * pitch * (1 + prng.float(-0.015, 0.015)));

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const noise = prng.next() * 2 - 1;
    const c1Noise = svf1(noise, 2800 * pitch, 2.2, sr) * Math.exp(-t / 0.0045);
    const c1Ring = Math.sin(2 * Math.PI * fRing1 * t) * Math.exp(-t / 0.008) * 0.4;
    let c2 = 0;
    if (t >= t1) {
      const dt = t - t1;
      const c2Noise = svf2(noise, 2100 * pitch, 2.0, sr) * Math.exp(-dt / 0.004);
      const c2Body = Math.sin(2 * Math.PI * fBody2 * dt) * Math.exp(-dt / 0.009) * 0.45;
      c2 = (c2Noise + c2Body) * 0.72;
    }
    mono[i] = c1Noise + c1Ring + c2;
  }

  applyEdgeEnvelope(mono, 0.0005, Math.min(0.012, dur * 0.25), sr);
  normalizePeak(mono, 0.9);
  return mono;
}

function synthRelay(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.012, 0.012);
  let coilPhase = 0;
  const fContact = Math.min(0.45 * sr, 3800 * pitch * detune);
  const tBounce = 0.012;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const fCoil = Math.min(0.45 * sr, (320 + 580 * Math.exp(-t / 0.004)) * pitch * detune);
    coilPhase += (2 * Math.PI * fCoil) / sr;
    const coil = t < 0.015 ? Math.sin(coilPhase) * Math.exp(-t / 0.006) * 0.7 : 0;
    const ping = Math.sin(2 * Math.PI * fContact * t) * Math.exp(-t / 0.007) * 0.5;
    const bounce = t >= tBounce
      ? (Math.sin(2 * Math.PI * Math.min(0.45 * sr, 2900 * pitch) * (t - tBounce)) * 0.4 +
          (prng.next() * 2 - 1) * 0.25) *
        Math.exp(-(t - tBounce) / 0.0045)
      : 0;
    mono[i] = coil + ping + bounce;
  }

  applyEdgeEnvelope(mono, 0.0004, Math.min(0.008, dur * 0.25), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthLatch(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.01, 0.01);
  const fThud = Math.min(0.45 * sr, 190 * pitch * detune);
  const fPawl1 = Math.min(0.45 * sr, 2600 * pitch * detune);
  const fPawl2 = Math.min(0.45 * sr, 5100 * pitch * detune);
  const tPawl = 0.022;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const thud = Math.sin(2 * Math.PI * fThud * t) * Math.exp(-t / 0.014) * 0.75;
    const clickNoise = (prng.next() * 2 - 1) * Math.exp(-t / 0.002) * 0.22;
    let pawl = 0;
    if (t >= tPawl) {
      const dt = t - tPawl;
      pawl = (Math.sin(2 * Math.PI * fPawl1 * dt) * 0.55 + Math.sin(2 * Math.PI * fPawl2 * dt) * 0.35) *
        Math.exp(-dt / 0.009);
    }
    mono[i] = thud + clickNoise + pawl;
  }

  applyEdgeEnvelope(mono, 0.0005, Math.min(0.012, dur * 0.25), sr);
  normalizePeak(mono, 0.89);
  return mono;
}

function synthTypewriter(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.012, 0.012);
  const fPlaten = Math.min(0.45 * sr, 480 * pitch * detune);
  const fBar = Math.min(0.45 * sr, 3200 * pitch * detune);
  const fSpring = Math.min(0.45 * sr, 2400 * pitch * detune);
  const tSpring = 0.032;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const platen = Math.sin(2 * Math.PI * fPlaten * t) * Math.exp(-t / 0.01) * 0.65;
    const bar = Math.sin(2 * Math.PI * fBar * t) * Math.exp(-t / 0.008) * 0.55;
    const strike = (prng.next() * 2 - 1) * Math.exp(-t / 0.0022) * 0.35;
    const spring = t >= tSpring
      ? Math.sin(2 * Math.PI * fSpring * (t - tSpring)) * Math.exp(-(t - tSpring) / 0.006) * 0.38
      : 0;
    mono[i] = platen + bar + strike + spring;
  }

  applyEdgeEnvelope(mono, 0.0004, Math.min(0.01, dur * 0.25), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthUiConfirm(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.002, 0.002);
  const ph1 = prng.float(0, 0.06);
  const ph2 = prng.float(0, 0.06);
  const f1 = Math.min(0.45 * sr, 523.25 * pitch * detune);
  const f1Over = Math.min(0.45 * sr, f1 * 2);
  const f2 = Math.min(0.45 * sr, 783.99 * pitch * detune);
  const f2Over = Math.min(0.45 * sr, f2 * 2);
  const tSecond = 0.065;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const n1 = (Math.sin(2 * Math.PI * f1 * t + ph1) + Math.sin(2 * Math.PI * f1Over * t) * 0.14) *
      Math.exp(-t / 0.075) * 0.72;
    let n2 = 0;
    if (t >= tSecond) {
      const dt = t - tSecond;
      n2 = (Math.sin(2 * Math.PI * f2 * dt + ph2) + Math.sin(2 * Math.PI * f2Over * dt) * 0.14) *
        Math.exp(-dt / 0.095);
    }
    mono[i] = n1 + n2;
  }

  applyEdgeEnvelope(mono, 0.002, Math.min(0.025, dur * 0.2), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthUiError(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.003, 0.003);
  const ph1 = prng.float(0, 0.08);
  const ph2 = prng.float(0, 0.08);
  const f1 = Math.min(0.45 * sr, 330 * pitch * detune);
  const f2 = Math.min(0.45 * sr, 233.08 * pitch * detune);
  const tSecond = 0.075;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const tap1 = Math.sin(2 * Math.PI * f1 * t + ph1) * Math.exp(-t / 0.055) * 0.85;
    const tap2 = t >= tSecond
      ? Math.sin(2 * Math.PI * f2 * (t - tSecond) + ph2) * Math.exp(-(t - tSecond) / 0.055)
      : 0;
    mono[i] = tap1 + tap2;
  }

  applyEdgeEnvelope(mono, 0.002, Math.min(0.025, dur * 0.2), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthPop(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.01, 0.01);
  let phase = prng.float(0, 0.08);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = Math.min(0.45 * sr, (280 + 400 * (1 - Math.exp(-t / 0.006))) * pitch * detune);
    phase += (2 * Math.PI * f) / sr;
    const body = Math.sin(phase) * Math.exp(-t / 0.011);
    const puff = (prng.next() * 2 - 1) * Math.exp(-t / 0.0025) * 0.14;
    mono[i] = body + puff;
  }

  applyEdgeEnvelope(mono, 0.0005, Math.min(0.008, dur * 0.25), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthSpark(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  const fCarrier = Math.min(0.45 * sr, 1760 * pitch * (1 + prng.float(-0.006, 0.006)));
  const fMod = Math.min(0.45 * sr, 880 * pitch);
  const ph = prng.float(0, 0.2);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = n > 1 ? i / (n - 1) : 0;
    const noise = prng.next() * 2 - 1;
    const hfSweep = svf(noise, (4200 - 2800 * u) * pitch, 2.5, sr) * Math.exp(-t / 0.035) * 0.6;
    const fm = Math.sin(
      2 * Math.PI * fCarrier * t + ph + 1.4 * Math.sin(2 * Math.PI * fMod * t) * Math.exp(-t / 0.02)
    ) * Math.exp(-t / 0.05) * 0.65;
    mono[i] = hfSweep + fm;
  }

  applyEdgeEnvelope(mono, Math.min(0.001, dur * 0.1), Math.min(0.02, dur * 0.2), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthGlitch(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const fRing = Math.min(0.45 * sr, 1200 * pitch);
  let holdLeft = 0;
  let heldVal = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = n > 1 ? i / (n - 1) : 0;
    if (holdLeft <= 0) {
      holdLeft = prng.int(8, 48);
      heldVal = prng.float(-1, 1);
    }
    holdLeft--;
    const ring = Math.sin(2 * Math.PI * fRing * t);
    const burstEnv = (1 - 0.55 * u) * (0.4 + 0.6 * Math.abs(Math.sin(2 * Math.PI * 24 * t)));
    mono[i] = Math.tanh(1.6 * (heldVal * 0.65 + heldVal * ring * 0.55) * burstEnv);
  }

  applyEdgeEnvelope(mono, Math.min(0.001, dur * 0.1), Math.min(0.015, dur * 0.2), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthStaticPop(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const svf = createSvfBandpass();
  const dur = n / sr;
  const fThump = Math.min(0.45 * sr, 180 * pitch * (1 + prng.float(-0.01, 0.01)));
  const forcedIdx = Math.min(n - 2, Math.max(1, prng.int(2, Math.max(2, Math.floor(n * 0.4)))));

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let imp = prng.next() < 0.018 ? prng.float(-1, 1) : 0;
    if (i === forcedIdx && imp === 0) imp = 0.85;
    const filtered = svf(imp, 3200 * pitch, 1.8, sr);
    const thump = Math.sin(2 * Math.PI * fThump * t) * Math.exp(-t / 0.009) * 0.24;
    mono[i] = filtered + thump;
  }

  applyEdgeEnvelope(mono, 0.0005, Math.min(0.01, dur * 0.25), sr);
  normalizePeak(mono, 0.88);
  return mono;
}

function synthPing(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.002, 0.002);
  const ph1 = prng.float(0, 0.08);
  const ph2 = prng.float(0, 0.08);
  const f1 = Math.min(0.45 * sr, 1320 * pitch * detune);
  const f2 = Math.min(0.45 * sr, 2640 * pitch * detune);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = Math.exp(-t / 0.16);
    mono[i] =
      (Math.sin(2 * Math.PI * f1 * t + ph1) + Math.sin(2 * Math.PI * f2 * t + ph2) * 0.12) * env;
  }

  applyEdgeEnvelope(mono, 0.002, Math.min(0.03, dur * 0.2), sr);
  normalizePeak(mono, 0.9);
  return mono;
}

function synthTensionPulse(n, sr, pitch, prng) {
  const mono = new Float32Array(n);
  const dur = n / sr;
  const detune = 1 + prng.float(-0.004, 0.004);
  const ph = prng.float(0, 0.08);
  const f1 = Math.min(0.45 * sr, 68 * pitch * detune);
  const f2 = Math.min(0.45 * sr, 136 * pitch * detune);
  const tSecond = 0.18;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const beat1 =
      (Math.sin(2 * Math.PI * f1 * t + ph) + Math.sin(2 * Math.PI * f2 * t) * 0.22) *
      Math.exp(-t / 0.075);
    let beat2 = 0;
    if (t >= tSecond) {
      const dt = t - tSecond;
      beat2 =
        (Math.sin(2 * Math.PI * f1 * dt + ph) + Math.sin(2 * Math.PI * f2 * dt) * 0.22) *
        Math.exp(-dt / 0.075) *
        0.68;
    }
    mono[i] = beat1 + beat2;
  }

  applyEdgeEnvelope(mono, Math.min(0.003, dur * 0.1), Math.min(0.035, dur * 0.2), sr);
  normalizePeak(mono, 0.92);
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
  whooshSharp: synthWhooshSharp,
  boom: synthBoom,
  riser: synthRiser,
  sweepDown: synthSweepDown,
  penSweep: synthPenSweep,
  chalkStroke: synthChalkStroke,
  chalkErase: synthChalkErase,
  paperRustle: synthPaperRustle,
  highlighter: synthHighlighter,
  shutterSnap: synthShutterSnap,
  relay: synthRelay,
  latch: synthLatch,
  typewriter: synthTypewriter,
  uiConfirm: synthUiConfirm,
  uiError: synthUiError,
  pop: synthPop,
  spark: synthSpark,
  glitch: synthGlitch,
  staticPop: synthStaticPop,
  ping: synthPing,
  tensionPulse: synthTensionPulse,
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

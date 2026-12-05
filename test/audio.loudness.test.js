import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  DEFAULT_TARGET_LUFS,
  DEFAULT_TRUE_PEAK_DB,
  K_WEIGHTING_48K,
  computeKWeightingCoeffs,
  applyKWeighting,
  measureLoudnessLufs,
  measureTruePeak,
  applyTruePeakLimiter,
  masterAudioBuffer,
} from '../src/audio/loudness.js';
import { encodeWav, decodeWav } from '../src/audio/wav-encoder.js';
import { parseWavBuffer } from './e2e/lib/media-probe.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_LOUDNESS_PATH = join(__dirname, '..', 'src', 'audio', 'loudness.js');
const SRC_WAV_PATH = join(__dirname, '..', 'src', 'audio', 'wav-encoder.js');

function makeStereoSine(freqHz, amp, durationSec, sampleRate = 48000, phaseRad = 0) {
  const len = Math.round(durationSec * sampleRate);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const s = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate + phaseRad);
    left[i] = s;
    right[i] = s;
  }
  return { left, right, sampleRate };
}

test('computeKWeightingCoeffs matches K_WEIGHTING_48K at 48kHz and computes valid coeffs at other rates', () => {
  assert.equal(DEFAULT_TARGET_LUFS, -14.0);
  assert.equal(DEFAULT_TRUE_PEAK_DB, -1.0);
  assert.deepEqual(computeKWeightingCoeffs(48000), K_WEIGHTING_48K);

  const c441 = computeKWeightingCoeffs(44100);
  assert.ok(Number.isFinite(c441.stage1.b0) && Number.isFinite(c441.stage2.a2));
  assert.notEqual(c441.stage1.b0, K_WEIGHTING_48K.stage1.b0);

  assert.throws(() => computeKWeightingCoeffs(0), RangeError);
  assert.throws(() => computeKWeightingCoeffs(-48000), RangeError);
  assert.throws(() => computeKWeightingCoeffs(Number.NaN), RangeError);
});

test('ITU-R BS.1770-4 K-weighting calibration: 1kHz 0dBFS sine ~0.00 LUFS, 400Hz ~-0.69 LUFS, 100Hz ~-1.83 LUFS', () => {
  const sine1k = makeStereoSine(1000, 1.0, 2.0, 48000);
  const res1k = measureLoudnessLufs(sine1k);
  assert.ok(
    Math.abs(res1k.integratedLufs - 0.0) <= 0.05,
    `Expected 1kHz 0dBFS stereo sine ~0.00 LUFS, got ${res1k.integratedLufs}`
  );

  // Mid-band passband (~400 Hz) sits right at the -0.691 LUFS reference offset
  const sine400 = makeStereoSine(400, 1.0, 2.0, 48000);
  const res400 = measureLoudnessLufs(sine400);
  assert.ok(
    Math.abs(res400.integratedLufs - -0.691) <= 0.05,
    `Expected 400Hz 0dBFS stereo sine ~-0.69 LUFS, got ${res400.integratedLufs}`
  );

  // At 100 Hz, Stage 2 RLB HPF (38.135 Hz, Q=0.5003) adds -1.14 dB rolloff -> -1.826 LUFS
  const sine100 = makeStereoSine(100, 1.0, 2.0, 48000);
  const res100 = measureLoudnessLufs(sine100);
  assert.ok(
    Math.abs(res100.integratedLufs - -1.826) <= 0.05,
    `Expected 100Hz 0dBFS stereo sine ~-1.83 LUFS, got ${res100.integratedLufs}`
  );
});

test('400ms / 75%-overlap gating ignores -75 LUFS quiet pauses and handles DC/silence without NaN', () => {
  const sr = 48000;
  // 5s of -14 LUFS 1kHz tone + 5s of -75 LUFS pause + 5s of -14 LUFS tone
  const activeAmp = Math.pow(10, -14 / 20); // ~0.1995
  const quietAmp = Math.pow(10, -75 / 20);
  const totalLen = 15 * sr;
  const left = new Float32Array(totalLen);
  const right = new Float32Array(totalLen);

  for (let i = 0; i < totalLen; i++) {
    const inQuiet = i >= 5 * sr && i < 10 * sr;
    const amp = inQuiet ? quietAmp : activeAmp;
    const s = amp * Math.sin((2 * Math.PI * 1000 * i) / sr);
    left[i] = s;
    right[i] = s;
  }

  const res = measureLoudnessLufs({ left, right, sampleRate: sr });
  assert.ok(
    Math.abs(res.integratedLufs - -14.0) <= 0.15,
    `Expected gated integratedLufs ~-14.0 LUFS ignoring -75 LUFS pause, got ${res.integratedLufs}`
  );
  assert.ok(
    res.gatedBlockCount < res.blockCount - 40,
    `Expected -75 LUFS blocks to be gated out (gated=${res.gatedBlockCount}, total=${res.blockCount})`
  );
  assert.ok(
    res.ungatedLufs < res.integratedLufs - 1.5,
    `Expected ungatedLufs (${res.ungatedLufs}) to be well below gated (${res.integratedLufs})`
  );

  // DC signal must return -Infinity LUFS without NaN, and masterAudioBuffer must not boost it
  const dc = {
    left: Float32Array.from({ length: sr }, () => 0.5),
    right: Float32Array.from({ length: sr }, () => 0.5),
    sampleRate: sr,
  };
  const kwDc = applyKWeighting(dc);
  assert.equal(kwDc.left[0], 0);
  const dcLufs = measureLoudnessLufs(dc);
  assert.equal(dcLufs.integratedLufs, -Infinity);
  assert.equal(dcLufs.ungatedLufs, -Infinity);

  const masteredDc = masterAudioBuffer(dc);
  assert.equal(masteredDc.appliedGainDb, 0);
  assert.equal(masteredDc.after.integratedLufs, -Infinity);
  for (let i = 0; i < sr; i++) {
    assert.ok(Number.isFinite(masteredDc.left[i]) && Number.isFinite(masteredDc.right[i]));
  }

  // Silence must return -Infinity LUFS without NaN
  const silence = { left: new Float32Array(sr), right: new Float32Array(sr), sampleRate: sr };
  const silLufs = measureLoudnessLufs(silence);
  assert.equal(silLufs.integratedLufs, -Infinity);
  const masteredSil = masterAudioBuffer(silence);
  assert.equal(masteredSil.appliedGainDb, 0);
});

test('measureTruePeak catches +3.0 dB inter-sample overshoot on 45-deg shifted fs/4 (12kHz) sine', () => {
  const sr = 48000;
  // fs/4 = 12kHz with 45 deg (pi/4) phase shift -> samples are +-sqrt(2)/2 ~= +-0.7071, inter-sample peak = 1.0
  const sig = makeStereoSine(12000, 1.0, 0.2, sr, Math.PI / 4);
  const tp = measureTruePeak(sig);
  assert.ok(
    Math.abs(tp.samplePeak - Math.SQRT1_2) < 1e-4,
    `Expected samplePeak ~0.7071, got ${tp.samplePeak}`
  );
  assert.ok(tp.truePeak >= 0.99, `Expected 4x truePeak >= 0.99, got ${tp.truePeak}`);
  assert.ok(tp.truePeakDbtp >= -0.09, `Expected truePeakDbtp >= -0.09 dBTP, got ${tp.truePeakDbtp}`);

  // applyTruePeakLimiter caps this inter-sample overshoot strictly <= -1.0 dBTP
  const limited = applyTruePeakLimiter(sig, { truePeakDb: -1.0 });
  const tpAfter = measureTruePeak(limited);
  assert.ok(
    tpAfter.truePeakDbtp <= -1.0 + 1e-6,
    `Expected truePeakDbtp <= -1.0 dBTP after limiter, got ${tpAfter.truePeakDbtp}`
  );
});

test('masterAudioBuffer hits -14.0 +- 0.15 LUFS and <= -1.0 dBTP across quiet and hot mixes', () => {
  const sr = 48000;
  // Quiet -26 LUFS stereo speech-like mixture (amplitude ~0.05) with asymmetric L/R balance
  const len = 2 * sr;
  const qL = new Float32Array(len);
  const qR = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const mod = 0.7 + 0.3 * Math.sin((2 * Math.PI * 3 * i) / sr);
    const wave = mod * (0.04 * Math.sin((2 * Math.PI * 440 * i) / sr) + 0.03 * Math.sin((2 * Math.PI * 1200 * i) / sr));
    qL[i] = wave * 1.1;
    qR[i] = wave * 0.7;
  }

  const masteredQuiet = masterAudioBuffer({ left: qL, right: qR, sampleRate: sr });
  assert.ok(
    Math.abs(masteredQuiet.after.integratedLufs - -14.0) <= 0.15,
    `Expected -14.0 +- 0.15 LUFS, got ${masteredQuiet.after.integratedLufs}`
  );
  assert.ok(
    masteredQuiet.after.truePeakDbtp <= -1.0 + 1e-6,
    `Expected <= -1.0 dBTP, got ${masteredQuiet.after.truePeakDbtp}`
  );

  // Verify coupled stereo limiter preserves L/R panning ratio on hot transient
  const hot = makeStereoSine(1000, 1.5, 1.5, sr);
  for (let i = 0; i < hot.right.length; i++) {
    hot.right[i] *= 0.5;
  }
  const masteredHot = masterAudioBuffer(hot);
  assert.ok(
    Math.abs(masteredHot.after.integratedLufs - -14.0) <= 0.15,
    `Expected hot signal mastered to -14.0 +- 0.15 LUFS, got ${masteredHot.after.integratedLufs}`
  );
  assert.ok(masteredHot.after.truePeakDbtp <= -1.0 + 1e-6);
  // Check stereo ratio L:R stays 2:1
  const ratio = masteredHot.left[12000] / masteredHot.right[12000];
  assert.ok(Math.abs(ratio - 2.0) < 1e-4, `Expected L/R ratio 2.0 preserved, got ${ratio}`);

  assert.throws(() => masterAudioBuffer(hot, { targetLufs: 2 }), RangeError);
  assert.throws(() => masterAudioBuffer(hot, { targetLufs: -75 }), RangeError);
  assert.throws(() => masterAudioBuffer(hot, { truePeakDb: 1 }), RangeError);
  assert.throws(() => masterAudioBuffer(hot, { maxGainDb: -1 }), RangeError);
});

test('encodeWav supports optional { mastering: true } while leaving default behavior untouched', () => {
  const sr = 48000;
  const quiet = makeStereoSine(1000, 0.05, 1.5, sr);

  // Default encodeWav keeps original ~ -26 dBFS amplitude untouched
  const defaultWav = encodeWav(quiet);
  const decDefault = decodeWav(defaultWav);
  const lufsDefault = measureLoudnessLufs(decDefault);
  assert.ok(lufsDefault.integratedLufs < -24.0);

  // Opt-in mastering: true normalizes to -14.0 LUFS & <= -1.0 dBTP with zero clipping
  const masteredWav = encodeWav(quiet, { mastering: true });
  const decMastered = decodeWav(masteredWav);
  const lufsMastered = measureLoudnessLufs(decMastered);
  assert.ok(
    Math.abs(lufsMastered.integratedLufs - -14.0) <= 0.15,
    `Expected mastered WAV ~-14.0 LUFS, got ${lufsMastered.integratedLufs}`
  );
  assert.ok(
    lufsMastered.truePeakDbtp <= -1.0 + 1e-3,
    `Expected mastered WAV <= -1.0 dBTP, got ${lufsMastered.truePeakDbtp}`
  );

  const probed = parseWavBuffer(masteredWav);
  assert.equal(probed.clippingCount, 0);
});

test('src/audio/loudness.js and wav-encoder.js comply with Constitutional Laws 1, 4, and 6', () => {
  for (const filePath of [SRC_LOUDNESS_PATH, SRC_WAV_PATH]) {
    const src = readFileSync(filePath, 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `No Math.random() in ${filePath}`);
    assert.equal(/\bDate\.now\s*\(/.test(src), false, `No Date.now() in ${filePath}`);
    assert.equal(/\bGeorgia\b/.test(src), false, `No Georgia font in ${filePath}`);
    assert.equal(/['"]node:/.test(src), false, `No static node:* imports in ${filePath}`);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  REVERB_PRESETS,
  REVERB_PRESET_CONFIGS,
  generateImpulseResponse,
  convolveStereo,
  applyConvolutionReverb,
} from '../src/audio/reverb.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_REVERB_PATH = join(__dirname, '..', 'src', 'audio', 'reverb.js');

test('REVERB_PRESETS and generateImpulseResponse determinism across presets and seeds', () => {
  assert.deepEqual(REVERB_PRESETS, ['none', 'studio', 'room', 'hall', 'plate']);

  const noneIr = generateImpulseResponse({ preset: 'none', sampleRate: 48000 });
  assert.equal(noneIr.left.length, 1);
  assert.equal(noneIr.left[0], 0);
  assert.equal(noneIr.right[0], 0);
  assert.equal(noneIr.durationSec, 0);

  for (const preset of REVERB_PRESETS) {
    if (preset === 'none') continue;
    const a = generateImpulseResponse({ preset, seed: 42, sampleRate: 48000 });
    const b = generateImpulseResponse({ preset, seed: 42, sampleRate: 48000 });
    const c = generateImpulseResponse({ preset, seed: 99, sampleRate: 48000 });

    assert.equal(a.channels, 2);
    assert.equal(a.sampleRate, 48000);
    assert.equal(a.preset, preset);
    assert.deepEqual(a.left, b.left);
    assert.deepEqual(a.right, b.right);

    // Different seeds must produce distinct stereo IRs
    let diff = 0;
    let sumSq = 0;
    for (let i = 0; i < a.left.length; i++) {
      assert.ok(Number.isFinite(a.left[i]) && Number.isFinite(a.right[i]));
      diff += Math.abs(a.left[i] - c.left[i]);
      sumSq += a.left[i] * a.left[i] + a.right[i] * a.right[i];
    }
    assert.ok(diff > 1e-3, `Expected distinct IRs for different seeds on preset ${preset}`);

    // Calibrated L2 energy (~0.35)
    const rmsEnergy = Math.sqrt(0.5 * sumSq);
    assert.ok(
      Math.abs(rmsEnergy - 0.35) < 1e-4,
      `Expected L2 energy ~0.35 for ${preset}, got ${rmsEnergy}`
    );
    assert.equal(a.left[a.left.length - 1], 0);
    assert.equal(a.right[a.right.length - 1], 0);
  }
});

test('generateImpulseResponse throws RangeError on invalid parameters and avoids NaN on short custom durations', () => {
  assert.throws(() => generateImpulseResponse({ preset: 'cathedral' }), RangeError);
  assert.throws(() => generateImpulseResponse({ preset: 123 }), RangeError);
  assert.throws(() => generateImpulseResponse({ durationSec: -0.1 }), RangeError);
  assert.throws(() => generateImpulseResponse({ durationSec: 12 }), RangeError);
  assert.throws(() => generateImpulseResponse({ durationSec: Number.NaN }), RangeError);
  assert.throws(() => generateImpulseResponse({ decay: 0 }), RangeError);
  assert.throws(() => generateImpulseResponse({ decay: -2 }), RangeError);
  assert.throws(() => generateImpulseResponse({ sampleRate: 0 }), RangeError);
  assert.throws(() => generateImpulseResponse({ sampleRate: Number.NaN }), RangeError);

  // Very short custom durationSec where preDelaySec >= durationSec and 2ms/15ms ramps exceed tail length
  for (const durationSec of [0.00005, 0.001, 0.005, 0.01]) {
    const ir = generateImpulseResponse({
      preset: 'room',
      durationSec,
      sampleRate: 48000,
      seed: 7,
    });
    assert.ok(ir.left.length >= 1);
    for (let i = 0; i < ir.left.length; i++) {
      assert.ok(
        Number.isFinite(ir.left[i]) && Number.isFinite(ir.right[i]),
        `Non-finite sample at i=${i} for durationSec=${durationSec}`
      );
    }
  }
});

test('convolveStereo UPOLS FFT preserves exact impulse invariance across multi-partition blocks', () => {
  const sr = 48000;
  const ir = generateImpulseResponse({ preset: 'room', seed: 123, sampleRate: sr });
  const irLen = ir.left.length; // 26400 samples (> 12 partitions of B=2048)

  // 1. Unit impulse at n = 0 with preserveTail: true
  const dryLen = 5000; // crosses 2 * B = 4096 boundary
  const impL = new Float32Array(dryLen);
  const impR = new Float32Array(dryLen);
  impL[0] = 1.0;
  impR[0] = 1.0;

  const fullConv = convolveStereo({ left: impL, right: impR, sampleRate: sr }, ir, {
    preserveTail: true,
  });
  assert.equal(fullConv.left.length, dryLen + irLen - 1);

  let maxErrL = 0;
  let maxErrR = 0;
  for (let i = 0; i < irLen; i++) {
    const errL = Math.abs(fullConv.left[i] - ir.left[i]);
    const errR = Math.abs(fullConv.right[i] - ir.right[i]);
    if (errL > maxErrL) maxErrL = errL;
    if (errR > maxErrR) maxErrR = errR;
  }
  assert.ok(maxErrL < 1e-6, `Left channel impulse error ${maxErrL} >= 1e-6`);
  assert.ok(maxErrR < 1e-6, `Right channel impulse error ${maxErrR} >= 1e-6`);
  for (let i = irLen; i < fullConv.left.length; i++) {
    assert.ok(Math.abs(fullConv.left[i]) < 1e-6);
    assert.ok(Math.abs(fullConv.right[i]) < 1e-6);
  }

  // 2. Delayed impulse at n = 2500 (inside 2nd block) with default preserveTail: false
  const delayedL = new Float32Array(dryLen);
  const delayedR = new Float32Array(dryLen);
  const delay = 2500;
  delayedL[delay] = 0.5;
  delayedR[delay] = 0.5;

  const truncConv = convolveStereo({ left: delayedL, right: delayedR, sampleRate: sr }, ir);
  assert.equal(truncConv.left.length, dryLen);
  for (let i = 0; i < delay; i++) {
    assert.ok(Math.abs(truncConv.left[i]) < 1e-6);
  }
  for (let i = delay; i < dryLen; i++) {
    assert.ok(Math.abs(truncConv.left[i] - 0.5 * ir.left[i - delay]) < 1e-6);
    assert.ok(Math.abs(truncConv.right[i] - 0.5 * ir.right[i - delay]) < 1e-6);
  }
});

test('applyConvolutionReverb mixes dry and wet energy cleanly and preserves dry bypass', () => {
  const sr = 48000;
  const len = sr; // 1.0s
  const dryL = new Float32Array(len);
  const dryR = new Float32Array(len);
  // Short 50ms burst at t=0
  for (let i = 0; i < 2400; i++) {
    const env = Math.sin((Math.PI * i) / 2400);
    const s = 0.6 * env * Math.sin((2 * Math.PI * 880 * i) / sr);
    dryL[i] = s;
    dryR[i] = s;
  }

  // 'none' preset returns exact dry copy
  const bypassed = applyConvolutionReverb({ left: dryL, right: dryR, sampleRate: sr }, { preset: 'none' });
  assert.deepEqual(bypassed.left, dryL);
  assert.deepEqual(bypassed.right, dryR);

  // 'hall' preset adds wet tail after the 50ms burst ends (samples 4800..24000)
  const hall = applyConvolutionReverb(
    { left: dryL, right: dryR, sampleRate: sr },
    { preset: 'hall', dry: 1.0, wet: REVERB_PRESET_CONFIGS.hall.defaultWet, seed: 5 }
  );
  assert.equal(hall.left.length, len);
  let tailSumSq = 0;
  for (let i = 4800; i < 24000; i++) {
    tailSumSq += hall.left[i] * hall.left[i] + hall.right[i] * hall.right[i];
  }
  const tailRms = Math.sqrt(tailSumSq / (2 * (24000 - 4800)));
  assert.ok(tailRms > 1e-3, `Expected audible hall reverb tail RMS > 1e-3, got ${tailRms}`);

  // Dry=0 returns pure wet signal
  const pureWet = applyConvolutionReverb(
    { left: dryL, right: dryR, sampleRate: sr },
    { preset: 'studio', dry: 0, wet: 0.5, preserveTail: true, seed: 5 }
  );
  assert.equal(pureWet.left.length, len + pureWet.ir.left.length - 1);
  assert.throws(() => applyConvolutionReverb({ left: dryL, right: dryR }, { wet: -0.1 }), RangeError);
});

test('src/audio/reverb.js complies with Constitutional Laws 1, 4, and 6', () => {
  const src = readFileSync(SRC_REVERB_PATH, 'utf8');
  assert.equal(/\bMath\.random\s*\(/.test(src), false, 'No Math.random() allowed');
  assert.equal(/\bDate\.now\s*\(/.test(src), false, 'No Date.now() allowed');
  assert.equal(/\bGeorgia\b/.test(src), false, 'No Georgia font allowed');
  assert.equal(/['"]node:/.test(src), false, 'No static node:* imports allowed in src/');
});

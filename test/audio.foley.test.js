import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FOLEY_PRESETS,
  FOLEY_ALIASES,
  FOLEY_DEFAULT_DURATIONS,
  resolveFoleyPreset,
  isFoleyPreset,
  generateFoleySamples,
} from '../src/audio/foley.js';

function rms(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function zeroCrossings(buf) {
  let count = 0;
  for (let i = 1; i < buf.length; i++) {
    if ((buf[i - 1] < 0 && buf[i] >= 0) || (buf[i - 1] >= 0 && buf[i] < 0)) {
      count++;
    }
  }
  return count;
}

test('foley presets, aliases, and dual call signatures work deterministically', () => {
  assert.deepEqual(FOLEY_PRESETS, ['whoosh', 'impact', 'subDrop', 'tick', 'click', 'pen', 'chime']);
  assert.equal(resolveFoleyPreset('chalk'), 'pen');
  assert.equal(resolveFoleyPreset('reveal'), 'chime');
  assert.equal(resolveFoleyPreset('subdrop'), 'subDrop');
  assert.equal(resolveFoleyPreset('sub_drop'), 'subDrop');
  assert.equal(resolveFoleyPreset('WHOOSH'), 'whoosh');
  assert.equal(resolveFoleyPreset('nonexistent'), null);
  assert.equal(isFoleyPreset('chalk'), true);
  assert.equal(isFoleyPreset('nonexistent'), false);

  for (const preset of FOLEY_PRESETS) {
    const a = generateFoleySamples({ preset, sampleRate: 48000, seed: 42, volume: 0.8 });
    const b = generateFoleySamples(preset, { seed: 42, volume: 0.8 }, 48000);
    assert.equal(a.preset, preset);
    assert.equal(a.channels, 2);
    assert.equal(a.sampleRate, 48000);
    assert.equal(a.durationSec, FOLEY_DEFAULT_DURATIONS[preset]);
    assert.deepEqual(a.left, b.left);
    assert.deepEqual(a.right, b.right);
    assert.ok(rms(a.left) > 1e-3, `${preset} should be non-silent`);
    assert.equal(a.left[0], 0, `${preset} attack must start at 0`);
    assert.equal(a.left[a.left.length - 1], 0, `${preset} release must end at 0`);
  }

  // Alias parity
  const chalk = generateFoleySamples({ preset: 'chalk', seed: 77 });
  const pen = generateFoleySamples({ preset: 'pen', seed: 77 });
  assert.equal(chalk.preset, 'pen');
  assert.deepEqual(chalk.left, pen.left);

  const reveal = generateFoleySamples('reveal', { seed: 99 }, 48000);
  const chime = generateFoleySamples('chime', { seed: 99 }, 48000);
  assert.deepEqual(reveal.left, chime.left);
});

test('foley responds to seed, duration override, and sfxPitchStep pitch shifts', () => {
  const s1 = generateFoleySamples({ preset: 'whoosh', seed: 10 });
  const s2 = generateFoleySamples({ preset: 'whoosh', seed: 11 });
  assert.notDeepEqual(s1.left, s2.left);

  const customDur = generateFoleySamples({ preset: 'impact', duration: 0.2, seed: 5 });
  assert.equal(customDur.left.length, Math.round(0.2 * 48000));
  assert.equal(customDur.durationSec, 0.2);

  // sfxPitchStep progression (1.0, 1.04, 1.08, 1.5) increases zero crossings monotonically
  const pitches = [1.0, 1.04, 1.08, 1.5];
  const crossings = pitches.map((pitch) =>
    zeroCrossings(generateFoleySamples({ preset: 'chime', pitch, seed: 12 }).left)
  );
  for (let i = 1; i < crossings.length; i++) {
    assert.ok(
      crossings[i] > crossings[i - 1],
      `Expected higher pitch ${pitches[i]} (${crossings[i]}) > ${pitches[i - 1]} (${crossings[i - 1]})`
    );
  }

  assert.throws(() => generateFoleySamples({ preset: 'unknown_fx' }), RangeError);
});

test('foley equal-power pan guarantees exact hard-L and hard-R isolation', () => {
  const hardLeft = generateFoleySamples({ preset: 'click', pan: -1, seed: 3 });
  const hardRight = generateFoleySamples({ preset: 'click', pan: 1, seed: 3 });
  const center = generateFoleySamples({ preset: 'click', pan: 0, seed: 3 });

  assert.ok(hardLeft.right.every((v) => v === 0), 'pan = -1 must produce exact 0 on right channel');
  assert.ok(rms(hardLeft.left) > 1e-2);

  assert.ok(hardRight.left.every((v) => v === 0), 'pan = +1 must produce exact 0 on left channel');
  assert.ok(rms(hardRight.right) > 1e-2);

  assert.deepEqual(center.left, center.right);
});

test('src/audio modules contain zero Math.random(), zero _nextId, and zero static node:* imports in browser-safe files', () => {
  const audioDir = path.resolve(import.meta.dirname, '../src/audio');
  const browserSafe = new Set([
    'foley.js',
    'wav-encoder.js',
    'sample-bank.js',
    'webaudio-player.js',
    'offline-mixer.js',
  ]);

  for (const file of fs.readdirSync(audioDir)) {
    if (!file.endsWith('.js')) continue;
    const content = fs.readFileSync(path.join(audioDir, file), 'utf8');
    assert.ok(!content.includes('Math.random('), `${file} must not call Math.random()`);
    assert.ok(!content.includes('_nextId'), `${file} must not use module-global _nextId`);

    if (browserSafe.has(file)) {
      const staticNodeImport = /^\s*import\s+[\s\S]*?from\s+['"]node:/m;
      assert.ok(
        !staticNodeImport.test(content),
        `${file} must not contain static node:* imports`
      );
    }
  }
});

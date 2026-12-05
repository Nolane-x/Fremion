import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FOLEY_CORE_PRESETS,
  FOLEY_PRESETS,
  FOLEY_CATEGORIES,
  FOLEY_ALIASES,
  FOLEY_DEFAULT_DURATIONS,
  resolveFoleyPreset,
  isFoleyPreset,
  listFoleyPresets,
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

test('foley presets, categories, aliases, and dual call signatures work deterministically across all 28 presets', () => {
  assert.deepEqual(FOLEY_CORE_PRESETS, ['whoosh', 'impact', 'subDrop', 'tick', 'click', 'pen', 'chime']);
  assert.equal(FOLEY_PRESETS.length, 28);
  assert.deepEqual(FOLEY_PRESETS.slice(0, 7), FOLEY_CORE_PRESETS);

  assert.deepEqual(Object.keys(FOLEY_CATEGORIES), ['motion', 'tactile', 'mechanical', 'ui', 'telemetry']);
  const categorized = Object.values(FOLEY_CATEGORIES).flat();
  assert.equal(categorized.length, 28);
  assert.equal(new Set(categorized).size, 28);
  assert.deepEqual(new Set(categorized), new Set(FOLEY_PRESETS));

  const allListed = listFoleyPresets();
  assert.deepEqual(allListed, FOLEY_PRESETS);
  allListed.push('mutated');
  assert.equal(FOLEY_PRESETS.length, 28);

  for (const cat of Object.keys(FOLEY_CATEGORIES)) {
    const listed = listFoleyPresets(cat);
    assert.deepEqual(listed, FOLEY_CATEGORIES[cat]);
    assert.deepEqual(listFoleyPresets(cat.toUpperCase()), FOLEY_CATEGORIES[cat]);
  }
  assert.throws(() => listFoleyPresets('unknown_category'), RangeError);
  assert.throws(() => listFoleyPresets(123), RangeError);

  assert.equal(resolveFoleyPreset('chalk'), 'pen');
  assert.equal(resolveFoleyPreset('reveal'), 'chime');
  assert.equal(resolveFoleyPreset('subdrop'), 'subDrop');
  assert.equal(resolveFoleyPreset('sub_drop'), 'subDrop');
  assert.equal(resolveFoleyPreset('WHOOSH'), 'whoosh');
  assert.equal(resolveFoleyPreset('nonexistent'), null);
  assert.equal(isFoleyPreset('chalk'), true);
  assert.equal(isFoleyPreset('nonexistent'), false);

  for (const [alias, canonical] of Object.entries(FOLEY_ALIASES)) {
    assert.equal(resolveFoleyPreset(alias), canonical, `Alias ${alias} should resolve to ${canonical}`);
    assert.equal(isFoleyPreset(alias), true);
  }

  for (const preset of FOLEY_PRESETS) {
    const a = generateFoleySamples({ preset, sampleRate: 48000, seed: 42, volume: 0.8 });
    const b = generateFoleySamples(preset, { seed: 42, volume: 0.8 }, 48000);
    assert.equal(a.preset, preset);
    assert.equal(a.channels, 2);
    assert.equal(a.sampleRate, 48000);
    assert.equal(a.durationSec, Math.round(FOLEY_DEFAULT_DURATIONS[preset] * 48000) / 48000);
    assert.deepEqual(a.left, b.left);
    assert.deepEqual(a.right, b.right);
    assert.ok(a.left.every(Number.isFinite), `${preset} left samples must be finite`);
    assert.ok(a.right.every(Number.isFinite), `${preset} right samples must be finite`);
    assert.ok(rms(a.left) > 1e-3, `${preset} should be non-silent (rms=${rms(a.left)})`);
    assert.equal(a.left[0], 0, `${preset} left attack must start at 0`);
    assert.equal(a.left[a.left.length - 1], 0, `${preset} left release must end at 0`);
    assert.equal(a.right[0], 0, `${preset} right attack must start at 0`);
    assert.equal(a.right[a.right.length - 1], 0, `${preset} right release must end at 0`);

    const s10 = generateFoleySamples({ preset, seed: 10 });
    const s10Repeat = generateFoleySamples({ preset, seed: 10 });
    const s11 = generateFoleySamples({ preset, seed: 11 });
    assert.deepEqual(s10.left, s10Repeat.left, `${preset} must be bit-identical for same seed`);
    assert.notDeepEqual(s10.left, s11.left, `${preset} must vary deterministically across seeds`);
  }

  // Alias parity across all aliases
  for (const [alias, canonical] of Object.entries(FOLEY_ALIASES)) {
    const aliased = generateFoleySamples({ preset: alias, seed: 77 });
    const direct = generateFoleySamples({ preset: canonical, seed: 77 });
    assert.equal(aliased.preset, canonical);
    assert.deepEqual(aliased.left, direct.left);
  }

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
  for (const preset of ['chime', 'ping', 'uiConfirm']) {
    const crossings = pitches.map((pitch) =>
      zeroCrossings(generateFoleySamples({ preset, pitch, seed: 12 }).left)
    );
    for (let i = 1; i < crossings.length; i++) {
      assert.ok(
        crossings[i] > crossings[i - 1],
        `${preset}: expected higher pitch ${pitches[i]} (${crossings[i]}) > ${pitches[i - 1]} (${crossings[i - 1]})`
      );
    }
  }

  assert.throws(() => generateFoleySamples({ preset: 'unknown_fx' }), RangeError);
  assert.throws(() => generateFoleySamples({ preset: 'click', sampleRate: 0 }), RangeError);
  assert.throws(() => generateFoleySamples({ preset: 'click', duration: -0.1 }), RangeError);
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
    'spatial.js',
    'reverb.js',
    'loudness.js',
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

    if (file === 'foley.js' || file === 'spatial.js' || file === 'reverb.js' || file === 'loudness.js') {
      assert.ok(!content.includes('Date.now('), `${file} must not call Date.now()`);
    }

    if (browserSafe.has(file)) {
      const staticNodeImport = /^\s*import\s+[\s\S]*?from\s+['"]node:/m;
      assert.ok(
        !staticNodeImport.test(content),
        `${file} must not contain static node:* imports`
      );
    }
  }
});

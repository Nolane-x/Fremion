import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPrng, mulberry32, deriveSeed, pseudoNoise } from '../src/core/prng.js';

test('createPrng produces identical deterministic sequences for identical seeds', () => {
  const a = createPrng(42);
  const b = mulberry32(42);
  assert.equal(a.seed, 42);
  for (let i = 0; i < 100; i++) {
    const va = a.next();
    const vb = b.next();
    assert.equal(va, vb);
    assert.ok(va >= 0 && va < 1);
  }
});

test('createPrng handles seed = 0 without degenerating to constant zeros', () => {
  const p = createPrng(0);
  const vals = Array.from({ length: 10 }, () => p.next());
  const unique = new Set(vals);
  assert.ok(unique.size > 8);
});

test('int, float, bool, pick, shuffle, gaussian, and fork behave deterministically', () => {
  const p1 = createPrng(1337);
  const p2 = createPrng(1337);

  for (let i = 0; i < 50; i++) {
    const r = p1.int(-5, 5);
    assert.ok(Number.isInteger(r) && r >= -5 && r <= 5);
    assert.equal(r, p2.int(-5, 5));
  }
  assert.equal(p1.int(7, 7), 7);
  assert.throws(() => p1.int(10, 5), RangeError);
  assert.throws(() => p1.int(Number.NaN, 5), RangeError);

  assert.equal(p1.float(10, 20), p2.float(10, 20));
  assert.equal(p1.bool(0.3), p2.bool(0.3));
  assert.equal(p1.pick([]), undefined);
  assert.equal(p1.pick(['a', 'b', 'c']), p2.pick(['a', 'b', 'c']));

  const arr = [1, 2, 3, 4, 5, 6];
  const s1 = p1.shuffle(arr);
  const s2 = p2.shuffle(arr);
  assert.deepEqual(s1, s2);
  assert.deepEqual(arr, [1, 2, 3, 4, 5, 6]); // original untouched

  for (let i = 0; i < 50; i++) {
    const g1 = p1.gaussian(10, 2);
    const g2 = p2.gaussian(10, 2);
    assert.ok(Number.isFinite(g1));
    assert.equal(g1, g2);
  }

  // fork depends only on base seed + label, independent of prior next() calls
  const f1 = createPrng(999).fork('grain');
  const pAdvanced = createPrng(999);
  pAdvanced.next();
  pAdvanced.next();
  const f2 = pAdvanced.fork('grain');
  assert.equal(f1.next(), f2.next());
  assert.notEqual(f1.seed, createPrng(999).fork('particles').seed);
});

test('deriveSeed exhibits avalanche across similar seeds and labels', () => {
  const s0 = deriveSeed(0, 'a');
  const s1 = deriveSeed(1, 'a');
  const s2 = deriveSeed(0, 'b');
  const sEmpty = deriveSeed(0, '');
  const sUni = deriveSeed(0, 'Nghịch lý');

  assert.equal(new Set([s0, s1, s2, sEmpty, sUni]).size, 5);
  for (const s of [s0, s1, s2, sEmpty, sUni]) {
    assert.ok(Number.isInteger(s) && s >= 0 && s <= 0xffffffff);
  }
});

test('pseudoNoise is pure, continuous, bounded in [-1, 1], and supports 1-arg fallback', () => {
  for (let x = -20; x <= 20; x += 0.13) {
    const v = pseudoNoise(77, x);
    assert.ok(v >= -1 && v <= 1, `out of range at ${x}: ${v}`);
    assert.equal(v, pseudoNoise(77, x));
  }
  // Continuity: small delta yields small change
  const v0 = pseudoNoise(77, 3.5);
  const v1 = pseudoNoise(77, 3.501);
  assert.ok(Math.abs(v1 - v0) < 0.01);

  // 1-arg backward fallback
  assert.equal(pseudoNoise(12.34), pseudoNoise(0, 12.34));
  assert.equal(pseudoNoise(1, Number.NaN), 0);
});

test('src/core contains zero Math.random() or module-global _nextId', () => {
  const coreDir = path.resolve(import.meta.dirname, '../src/core');
  for (const file of fs.readdirSync(coreDir)) {
    if (!file.endsWith('.js')) continue;
    const content = fs.readFileSync(path.join(coreDir, file), 'utf8');
    assert.ok(!content.includes('Math.random('), `${file} must not call Math.random()`);
    assert.ok(!content.includes('_nextId'), `${file} must not use module-global _nextId`);
  }
});

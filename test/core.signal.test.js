import test from 'node:test';
import assert from 'node:assert/strict';
import { Signal, Computed, signal, computed } from '../src/core/signal.js';
import { Timeline } from '../src/core/timeline.js';

test('Signal snapshots, resets, and supports peek() without tracking', () => {
  const s = signal(10, { name: 'x' });
  s.captureInitialState();
  s.value = 99;
  assert.equal(s.peek(), 99);
  s.resetToInitialState();
  assert.equal(s.value, 10);

  // Deep snapshot for nested objects/arrays inside Signal
  const arrSig = new Signal({ pts: [1, 2], vec: new Float32Array([3, 4]) });
  arrSig.captureInitialState();
  arrSig.value.pts.push(99);
  arrSig.value.vec[0] = 777;
  arrSig.resetToInitialState();
  assert.deepEqual(arrSig.value.pts, [1, 2]);
  assert.deepEqual(Array.from(arrSig.value.vec), [3, 4]);
});

test('Computed tracks dependencies dynamically and resolves diamond DAGs cleanly', () => {
  const a = signal(2, { name: 'a' });
  const b = computed(() => a.value * 3, { name: 'b' });
  const c = computed(() => a.value + 5, { name: 'c' });
  const d = computed(() => b.value + c.value, { name: 'd' });

  assert.equal(d.value, 2 * 3 + (2 + 5));
  assert.deepEqual(d.dependencies, [b, c]);
  assert.deepEqual(b.dependencies, [a]);

  a.value = 10;
  assert.equal(d.value, 10 * 3 + (10 + 5));
});

test('Computed detects cyclic dependencies synchronously and throws', () => {
  let refB;
  const a = computed(() => refB.value + 1, { name: 'cycleA' });
  refB = computed(() => a.value + 1, { name: 'cycleB' });

  assert.throws(() => a.value, /Cyclic dependency detected/);
});

test('Signal + Computed + Timeline seek invariance across arbitrary backward/forward jumps', () => {
  const tl = new Timeline({ fps: 60 });
  const x = signal(0, { name: 'x' });
  const derived = computed(() => x.value * x.value + 1, { name: 'xSqPlus1' });

  tl.to(x, { value: 10 }, { at: 0, duration: 2, ease: 'linear' });
  tl.bake();

  // Seek non-linearly: 0 -> 120 -> 30 -> 90 -> 30 -> 0 -> 60
  const expectedAt = (frame) => {
    const xv = 10 * Math.min(1, Math.max(0, frame / 120));
    return xv * xv + 1;
  };

  for (const f of [0, 120, 30, 90, 30, 0, 60]) {
    tl.evaluate(f);
    assert.ok(Math.abs(derived.value - expectedAt(f)) < 1e-9, `Mismatch at frame ${f}`);
  }
});

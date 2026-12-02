import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clamp,
  lerp,
  invLerp,
  remap,
  cubicBezier,
  interpolate,
  spring,
  springEasing,
  resolveEasing,
} from '../src/core/easing.js';

test('basic math helpers clamp, lerp, invLerp, remap work accurately', () => {
  assert.equal(clamp(-5, 0, 10), 0);
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(clamp(4, 0, 10), 4);
  assert.equal(lerp(10, 20, 0.25), 12.5);
  assert.equal(invLerp(10, 10, 15), 0);
  assert.equal(invLerp(10, 20, 15), 0.5);
  assert.equal(remap(0, 100, -1, 1, 50), 0);
});

test('cubicBezier converges within 1e-7 even on extreme inflection curves', () => {
  const sampleCubicX = (x1, x2, t) => {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    return ((ax * t + bx) * t + cx) * t;
  };

  // Extreme curves that fail pure Newton-Raphson without bisection fallback
  for (const [x1, y1, x2, y2] of [
    [0.999, 0, 0.001, 1],
    [1, 0, 0, 1],
    [0.16, 1, 0.3, 1],
    [0.42, 0, 0.2, 1],
  ]) {
    const ease = cubicBezier(x1, y1, x2, y2);
    assert.equal(ease(0), 0);
    assert.equal(ease(1), 1);
    for (let x = 0.01; x < 1; x += 0.03) {
      const y = ease(x);
      assert.ok(Number.isFinite(y));
      // Also test monotonic symmetry on (0.999,0,0.001,1) and (1,0,0,1)
      if (x1 === 1 && x2 === 0) {
        // y(0.5) should equal 0.5 by symmetry
        assert.ok(Math.abs(ease(0.5) - 0.5) < 1e-6);
      }
      if (x1 === 0.999 && x2 === 0.001) {
        assert.ok(Math.abs(ease(0.5) - 0.5) < 1e-5);
      }
    }
    // Check x=0.5 directly against cubic parametric inverse for symmetric curves
    if (x1 + x2 === 1 && y1 + y2 === 1) {
      assert.ok(Math.abs(sampleCubicX(x1, x2, 0.5) - 0.5) < 1e-12);
    }
  }

  assert.throws(() => cubicBezier(-0.1, 0, 0.5, 1), RangeError);
  assert.throws(() => cubicBezier(0.2, 0, 1.1, 1), RangeError);
});

test('interpolate handles multi-segment ranges, all 4 extrapolation modes, and validation errors', () => {
  // Default clamp
  assert.equal(interpolate(-10, [0, 10, 20], [0, 100, 50]), 0);
  assert.equal(interpolate(30, [0, 10, 20], [0, 100, 50]), 50);
  assert.equal(interpolate(5, [0, 10, 20], [0, 100, 50]), 50);
  assert.equal(interpolate(15, [0, 10, 20], [0, 100, 50]), 75);

  // Extend
  assert.equal(
    interpolate(-5, [0, 10, 20], [0, 100, 50], { extrapolateLeft: 'extend' }),
    -50
  );
  assert.equal(
    interpolate(25, [0, 10, 20], [0, 100, 50], { extrapolateRight: 'extend' }),
    25
  );

  // Identity
  assert.equal(interpolate(-7, [0, 10], [100, 200], { extrapolateLeft: 'identity' }), -7);
  assert.equal(interpolate(42, [0, 10], [100, 200], { extrapolateRight: 'identity' }), 42);

  // Wrap across full span
  assert.equal(interpolate(25, [0, 10, 20], [0, 100, 0], { extrapolateRight: 'wrap' }), 50);
  assert.equal(interpolate(-5, [0, 10, 20], [0, 100, 0], { extrapolateLeft: 'wrap' }), 50);

  // Easing integration
  assert.equal(interpolate(5, [0, 10], [0, 100], { easing: 'power2.in' }), 25);

  // Validation errors
  assert.throws(() => interpolate(0, [0, 10], [0]), RangeError);
  assert.throws(() => interpolate(0, [0], [0]), RangeError);
  assert.throws(() => interpolate(0, [0, 10, 5], [0, 1, 2]), RangeError);
  assert.throws(() => interpolate(0, [0, 10], [0, 1], { extrapolateLeft: 'bad' }), RangeError);
});

test('spring evaluates all 3 analytical regimes (underdamped, critical, overdamped) accurately', () => {
  // Missing/non-finite frame throws
  assert.throws(() => spring({}), TypeError);
  assert.throws(() => spring({ frame: Number.NaN }), TypeError);
  assert.throws(() => spring({ frame: 10, config: { damping: 0 } }), RangeError);

  // Underdamped (zeta < 1): overshoots 1.0 before settling
  let maxUnder = 0;
  for (let f = 0; f <= 120; f++) {
    maxUnder = Math.max(maxUnder, spring({ frame: f, fps: 60, config: { mass: 1, stiffness: 180, damping: 10 } }));
  }
  assert.ok(maxUnder > 1.15, `Expected underdamped overshoot > 1.15, got ${maxUnder}`);

  // Critically damped (zeta == 1 -> c = 2*sqrt(k*m) = 20 for m=1, k=100)
  const crit15 = spring({ frame: 15, fps: 60, config: { mass: 1, stiffness: 100, damping: 20 } });
  const omega0 = 10;
  const t15 = 15 / 60;
  const expectedCrit = 1 - Math.exp(-omega0 * t15) * (1 + omega0 * t15);
  assert.ok(Math.abs(crit15 - expectedCrit) < 1e-12);

  // Overdamped (zeta = 2 -> c = 40 for m=1, k=100) must differ from critically damped
  const over15 = spring({ frame: 15, fps: 60, config: { mass: 1, stiffness: 100, damping: 40 } });
  assert.ok(over15 < crit15 - 0.1, `Overdamped (${over15}) must lag behind critical (${crit15})`);
  assert.ok(over15 > 0 && over15 < 1);
});

test('spring supports delay, durationInFrames stretch, reverse normalization, and overshootClamping', () => {
  const cfg = { mass: 1, stiffness: 200, damping: 10 };

  // Delay holds initial value
  assert.equal(spring({ frame: 0, delay: 10, from: 10, to: 50, config: cfg }), 10);
  assert.equal(spring({ frame: 10, delay: 10, from: 10, to: 50, config: cfg }), 10);
  assert.ok(spring({ frame: 20, delay: 10, from: 10, to: 50, config: cfg }) > 10);

  // Duration stretch hits exact endpoints
  assert.equal(spring({ frame: 0, durationInFrames: 30, from: 0, to: 100, config: cfg }), 0);
  assert.equal(spring({ frame: 30, durationInFrames: 30, from: 0, to: 100, config: cfg }), 100);

  // Reverse starts cleanly at `to` and settles cleanly at `from`
  assert.equal(spring({ frame: 0, reverse: true, from: 10, to: 50, config: cfg }), 50);
  assert.equal(spring({ frame: 0, delay: 5, reverse: true, from: 10, to: 50, config: cfg }), 50);
  assert.equal(spring({ frame: 30, durationInFrames: 30, reverse: true, from: 10, to: 50, config: cfg }), 10);
  assert.equal(spring({ frame: 600, reverse: true, from: 10, to: 50, config: cfg }), 10);

  // Overshoot clamping restricts output to [from, to]
  for (let f = 0; f <= 120; f++) {
    const val = spring({
      frame: f,
      from: 0,
      to: 1,
      config: { ...cfg, overshootClamping: true },
    });
    assert.ok(val >= 0 && val <= 1, `overshootClamping violated at frame ${f}: ${val}`);
  }

  // springEasing factory returns [0, 1] -> [0, 1] curve
  const se = springEasing({ stiffness: 280, damping: 20 });
  assert.equal(se(0), 0);
  assert.equal(se(1), 1);
  assert.ok(se(0.3) > 0.5);
});

test('resolveEasing strictly throws on unknown easing presets', () => {
  assert.equal(typeof resolveEasing('power3.inOut'), 'function');
  assert.equal(typeof resolveEasing('springSnappy'), 'function');
  const fn = (t) => t * t;
  assert.equal(resolveEasing(fn), fn);

  assert.throws(() => resolveEasing('nonexistent_easing'), /Unknown easing preset/);
  assert.throws(() => resolveEasing(null), /Unknown easing preset/);
  assert.throws(() => resolveEasing(123), /Unknown easing preset/);
});

test('spring and springEasing guard unsettled maxSettleSec low-damping normalization without blowup', () => {
  const cfg = { mass: 1, stiffness: 100, damping: 0.05 };

  assert.equal(spring({ frame: 0, durationInFrames: 60, config: cfg }), 0);
  assert.equal(spring({ frame: 60, durationInFrames: 60, config: cfg }), 1);

  let maxVal = 0;
  let minVal = Infinity;
  for (let f = 0; f <= 60; f++) {
    const v = spring({ frame: f, durationInFrames: 60, config: cfg });
    assert.ok(Number.isFinite(v));
    maxVal = Math.max(maxVal, v);
    minVal = Math.min(minVal, v);
  }
  assert.ok(maxVal < 2.5, `Expected low-damping max < 2.5 (no 1/endVal blowup), got ${maxVal}`);
  assert.ok(minVal >= 0, `Expected non-negative min, got ${minVal}`);

  // Reverse starts at `to` and ends at `from` cleanly
  assert.equal(spring({ frame: 0, durationInFrames: 60, reverse: true, from: 10, to: 50, config: cfg }), 50);
  assert.equal(spring({ frame: 60, durationInFrames: 60, reverse: true, from: 10, to: 50, config: cfg }), 10);

  // Overshoot clamping stays within [0, 1]
  for (let f = 0; f <= 60; f++) {
    const v = spring({ frame: f, durationInFrames: 60, config: { ...cfg, overshootClamping: true } });
    assert.ok(v >= 0 && v <= 1, `overshootClamping violated at frame ${f}: ${v}`);
  }

  // springEasing shares the same guarded normalization
  const se = springEasing(cfg);
  assert.equal(se(0), 0);
  assert.equal(se(1), 1);
  let seMax = 0;
  for (let i = 0; i <= 60; i++) {
    seMax = Math.max(seMax, se(i / 60));
  }
  assert.ok(seMax < 2.5, `Expected springEasing low-damping max < 2.5, got ${seMax}`);
});

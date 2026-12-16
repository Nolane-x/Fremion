/**
 * Pure Frame-Evaluated Reactive Signal & Computed Graph
 * Replaces stateful dt-accumulating updaters with deterministic dependency evaluation.
 */

const _evalStack = [];

function cloneSignalValue(val, seen = new WeakMap()) {
  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t === 'number' || t === 'boolean' || t === 'string' || t === 'bigint' || t === 'symbol') {
    return val;
  }
  if (t === 'function') return val;
  if (ArrayBuffer.isView(val) && !(val instanceof DataView)) {
    return new val.constructor(val);
  }
  if (val instanceof Date) {
    return new Date(val.getTime());
  }
  if (seen.has(val)) return seen.get(val);
  if (Array.isArray(val)) {
    const out = new Array(val.length);
    seen.set(val, out);
    for (let i = 0; i < val.length; i++) {
      out[i] = cloneSignalValue(val[i], seen);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(val);
  if (proto === Object.prototype || proto === null) {
    const out = {};
    seen.set(val, out);
    for (const [k, v] of Object.entries(val)) {
      out[k] = cloneSignalValue(v, seen);
    }
    return out;
  }
  return val;
}

export class Signal {
  constructor(initialValue, opts = {}) {
    this.name = opts.name ?? 'signal';
    this._value = initialValue;
    this._initialState = null;
  }

  get value() {
    if (_evalStack.length > 0) {
      _evalStack[_evalStack.length - 1].deps.add(this);
    }
    return this._value;
  }

  set value(nextValue) {
    this._value = nextValue;
  }

  peek() {
    return this._value;
  }

  captureInitialState() {
    this._initialState = { value: cloneSignalValue(this._value) };
    return this;
  }

  resetToInitialState() {
    if (this._initialState) {
      this._value = cloneSignalValue(this._initialState.value);
    }
  }
}

export class Computed {
  constructor(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError('Computed requires an evaluator function');
    }
    this.name = opts.name ?? 'computed';
    this._fn = fn;
    this._evaluating = false;
    this._deps = new Set();
  }

  get value() {
    if (this._evaluating) {
      throw new Error(`Cyclic dependency detected in Computed "${this.name}"`);
    }
    if (_evalStack.length > 0) {
      _evalStack[_evalStack.length - 1].deps.add(this);
    }
    const frame = { deps: new Set() };
    _evalStack.push(frame);
    this._evaluating = true;
    try {
      const result = this._fn();
      this._deps = frame.deps;
      return result;
    } finally {
      this._evaluating = false;
      _evalStack.pop();
    }
  }

  peek() {
    return this.value;
  }

  get dependencies() {
    return Array.from(this._deps);
  }
}

function assertFiniteNumber(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return val;
}

/**
 * Manim-style numeric reactive tracker extending Signal with fluent value helpers
 * and deterministic Timeline tweening via `animateTo()`.
 */
export class ValueTracker extends Signal {
  constructor(initialValue = 0, opts = {}) {
    assertFiniteNumber(initialValue, 'ValueTracker initialValue');
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(initialValue, { name: safeOpts.name ?? 'valueTracker', ...safeOpts });
    if (safeOpts.min !== undefined && safeOpts.min !== null) {
      this.min = assertFiniteNumber(safeOpts.min, 'ValueTracker min');
    }
    if (safeOpts.max !== undefined && safeOpts.max !== null) {
      this.max = assertFiniteNumber(safeOpts.max, 'ValueTracker max');
    }
    if (this.min !== undefined && this.max !== undefined && this.max <= this.min) {
      throw new RangeError(`ValueTracker max (${this.max}) must be > min (${this.min})`);
    }
    if (safeOpts.step !== undefined && safeOpts.step !== null) {
      const s = assertFiniteNumber(safeOpts.step, 'ValueTracker step');
      if (s <= 0) {
        throw new RangeError(`ValueTracker step must be > 0, got ${s}`);
      }
      this.step = s;
    }
    if (safeOpts.meta && typeof safeOpts.meta === 'object') {
      this.meta = { ...safeOpts.meta };
    }
  }

  get value() {
    return super.value;
  }

  set value(nextValue) {
    assertFiniteNumber(nextValue, 'ValueTracker value');
    super.value = nextValue;
  }

  getValue() {
    return this.value;
  }

  setValue(nextValue) {
    assertFiniteNumber(nextValue, 'ValueTracker.setValue');
    this.value = nextValue;
    return this;
  }

  incrementValue(delta) {
    assertFiniteNumber(delta, 'ValueTracker.incrementValue');
    const next = this._value + delta;
    assertFiniteNumber(next, 'ValueTracker.incrementValue result');
    this.value = next;
    return this;
  }

  animateTo(timeline, targetValue, opts = {}) {
    if (!timeline || typeof timeline.to !== 'function') {
      throw new TypeError('ValueTracker.animateTo requires a Timeline instance');
    }
    assertFiniteNumber(targetValue, 'ValueTracker.animateTo targetValue');
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const tweenOpts = {
      duration: safeOpts.duration ?? 0.65,
      ease: safeOpts.ease ?? 'power3.inOut',
    };
    if (safeOpts.at !== undefined) tweenOpts.at = safeOpts.at;
    if (safeOpts.sfx !== undefined) tweenOpts.sfx = safeOpts.sfx;
    if (safeOpts.advance !== undefined) tweenOpts.advance = safeOpts.advance;
    if (safeOpts.label !== undefined) tweenOpts.label = safeOpts.label;
    if (safeOpts.from !== undefined) {
      if (typeof safeOpts.from === 'number') {
        assertFiniteNumber(safeOpts.from, 'ValueTracker.animateTo from');
        tweenOpts.from = { value: safeOpts.from };
      } else if (safeOpts.from && typeof safeOpts.from === 'object') {
        if (safeOpts.from.value !== undefined) {
          assertFiniteNumber(safeOpts.from.value, 'ValueTracker.animateTo from.value');
        }
        tweenOpts.from = { ...safeOpts.from };
      } else {
        throw new TypeError('ValueTracker.animateTo from must be a finite number or object');
      }
    }
    timeline.to(this, { value: targetValue }, tweenOpts);
    return this;
  }

  captureInitialState() {
    assertFiniteNumber(this._value, 'ValueTracker initial state');
    return super.captureInitialState();
  }

  resetToInitialState() {
    super.resetToInitialState();
    return this;
  }
}

export const signal = (initialValue, opts) => new Signal(initialValue, opts);
export const computed = (fn, opts) => new Computed(fn, opts);
export const valueTracker = (initialValue = 0, opts) => new ValueTracker(initialValue, opts);

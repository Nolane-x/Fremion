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

export const signal = (initialValue, opts) => new Signal(initialValue, opts);
export const computed = (fn, opts) => new Computed(fn, opts);

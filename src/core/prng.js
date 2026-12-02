/**
 * Deterministic Seeded PRNG (Mulberry32) & Stateless 1D Noise
 * Pure seeded arithmetic — identical output across previews and renders.
 */

function splitMix32(h) {
  h = h >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Derive a deterministic 32-bit unsigned sub-seed from a base seed and string label
 * using FNV-1a mixing followed by Murmur3 avalanche finalization.
 */
export function deriveSeed(baseSeed = 0, label = '') {
  const base = Number.isFinite(Number(baseSeed)) ? (Number(baseSeed) >>> 0) : 0;
  let h = 0x811c9dc5;
  // Mix all 4 bytes of base seed
  for (let k = 0; k < 4; k++) {
    h ^= (base >>> (k * 8)) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  const str = String(label ?? '');
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    h ^= code & 0xff;
    h = Math.imul(h, 0x01000193);
    if (code > 0xff) {
      h ^= (code >>> 8) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
  }
  return splitMix32(h);
}

/**
 * Create a deterministic Mulberry32 PRNG instance.
 */
export function createPrng(seed = 1) {
  const base = Number.isFinite(Number(seed)) ? (Number(seed) >>> 0) : 1;
  let state = base;

  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const float = (min = 0, max = 1) => min + (max - min) * next();

  const int = (min, max) => {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      throw new RangeError(`prng.int requires finite bounds, got (${min}, ${max})`);
    }
    const lo = Math.trunc(min);
    const hi = Math.trunc(max);
    if (lo > hi) {
      throw new RangeError(`prng.int requires min <= max, got (${lo}, ${hi})`);
    }
    if (lo === hi) return lo;
    return Math.floor(next() * (hi - lo + 1)) + lo;
  };

  const bool = (prob = 0.5) => next() < prob;

  const pick = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return undefined;
    return arr[Math.floor(next() * arr.length)];
  };

  const shuffle = (arr) => {
    const copy = Array.isArray(arr) ? arr.slice() : [];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  };

  const gaussian = (mean = 0, stdDev = 1) => {
    const u1 = Math.max(1e-12, next());
    const u2 = next();
    const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return mean + z0 * stdDev;
  };

  const fork = (label = '') => createPrng(deriveSeed(base, label));

  return {
    get seed() {
      return base;
    },
    next,
    float,
    int,
    bool,
    pick,
    shuffle,
    gaussian,
    fork,
  };
}

export const mulberry32 = createPrng;

function hashLattice1D(seed, idx) {
  let h = (seed >>> 0) ^ Math.imul(idx | 0, 0x9e3779b1);
  h = splitMix32(h);
  return (h / 4294967295) * 2 - 1;
}

/**
 * Pure stateless 1D smooth value noise in [-1, 1].
 * Supports both pseudoNoise(seed, x) and legacy 1-arg pseudoNoise(x).
 */
export function pseudoNoise(seed, x) {
  let s = seed;
  let pos = x;
  if (pos === undefined) {
    pos = s;
    s = 0;
  }
  if (!Number.isFinite(pos)) return 0;
  const baseSeed = Number.isFinite(Number(s)) ? (Number(s) >>> 0) : 0;
  const i = Math.floor(pos);
  const f = pos - i;
  const u = f * f * (3 - 2 * f);
  const n0 = hashLattice1D(baseSeed, i);
  const n1 = hashLattice1D(baseSeed, i + 1);
  return n0 + (n1 - n0) * u;
}

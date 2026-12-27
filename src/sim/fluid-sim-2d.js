/**
 * Fremion — Bounded Eulerian Stable Fluids 2D Solver (`W13-M7` / `ADR-073`, Pillar 6B)
 *
 * Constitutional invariants:
 * - 100% browser-safe pure JS ESM (`Node >= 22`), zero `node:*`, `render/*`, `studio/*`.
 * - Pre-allocated `Float32Array` ping-pong buffers (zero GC thrash per step).
 * - Exact lossless `Float32Array` seek-invariance checkpoints every 30 frames,
 *   strictly bounded by `3 * 4 * nx * ny <= FLUID_CHECKPOINT_BUDGET_BYTES` (128 KB).
 * - Semi-Lagrangian backtrace advection, vorticity confinement, and 20-iteration
 *   damped Jacobi divergence-free projection with free-slip tangential and
 *   no-penetration normal velocity walls plus zero-gradient Neumann scalar/pressure boundaries.
 * - Deterministic integer-frame replay with `Mulberry32` seeded emitters; zero Canvas2D filter effects.
 */

import { clamp, lerp } from '../core/easing.js';
import { PALETTE } from '../core/palette.js';
import { createPrng, deriveSeed } from '../core/prng.js';

export const FLUID_CHECKPOINT_INTERVAL = 30;
export const FLUID_CHECKPOINT_BUDGET_BYTES = 131072; // 128 KB exact
export const FLUID_DEFAULT_JACOBI_ITERS = 20;

const MIN_GRID_DIM = 8;
const MAX_GRID_DIM = 128;
const BYTES_PER_CELL_SNAPSHOT = 3 * Float32Array.BYTES_PER_ELEMENT; // u + v + density = 12 B/cell
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FLUID_OPT_KEYS = new Set([
  'nx',
  'ny',
  'fps',
  'dt',
  'maxFrame',
  'jacobiIters',
  'jacobiOmega',
  'vorticity',
  'velocityDissipation',
  'densityDissipation',
  'maxSpeed',
  'maxDensity',
  'checkpointInterval',
  'maxCheckpoints',
  'seed',
  'emitters',
  'impulses',
]);

const EMITTER_KEYS = new Set([
  'id',
  'x',
  'y',
  'radius',
  'vx',
  'vy',
  'density',
  'swirl',
  'jitter',
  'startFrame',
  'endFrame',
  'pulsePeriod',
]);

const IMPULSE_KEYS = new Set(['frame', 'x', 'y', 'radius', 'vx', 'vy', 'density', 'swirl']);
const RENDER_OPT_KEYS = new Set(['width', 'height', 'accentColor', 'accentWeight', 'exposure', 'showVelocity', 'transparentBg']);
const EVAL_OPT_KEYS = new Set(['copy']);

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const HEX_COLOR_RE = /^#([0-9a-fA-F]{6})$/;

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function nfc(val) {
  return String(val).normalize('NFC');
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    throw new RangeError(`${label} must not contain Symbol keys`);
  }
  const seenNfc = new Set();
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!Object.prototype.propertyIsEnumerable.call(raw, key)) {
      throw new RangeError(`Non-enumerable key "${key}" is not allowed in ${label}`);
    }
    const normKey = nfc(key);
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
      throw new RangeError(`Forbidden prototype key "${key}" in ${label}`);
    }
    if (seenNfc.has(normKey)) {
      throw new RangeError(`Duplicate NFC-normalized key "${normKey}" in ${label}`);
    }
    seenNfc.add(normKey);
    if (allowedSet && !allowedSet.has(normKey)) {
      throw new RangeError(`Unknown key "${key}" in ${label}`);
    }
  }
}

function assertFiniteRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  if (val < min || val > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function assertIntRange(val, min, max, label) {
  if (!Number.isInteger(val)) {
    throw new RangeError(`${label} must be an integer, got ${val}`);
  }
  if (val < min || val > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function parseHexRgb(hex, label) {
  if (typeof hex !== 'string') {
    throw new TypeError(`${label} must be a #RRGGBB hex string`);
  }
  const m = HEX_COLOR_RE.exec(hex.trim());
  if (!m) {
    throw new RangeError(`${label} must match #RRGGBB, got "${hex}"`);
  }
  const v = parseInt(m[1], 16);
  return [(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function fnv1aByte(h, b) {
  return ((h ^ BigInt(b & 0xff)) * FNV1A_64_PRIME) & MASK_64;
}

function fnv1aUint32(h, val) {
  const u = val >>> 0;
  let hash = fnv1aByte(h, u & 0xff);
  hash = fnv1aByte(hash, (u >>> 8) & 0xff);
  hash = fnv1aByte(hash, (u >>> 16) & 0xff);
  hash = fnv1aByte(hash, (u >>> 24) & 0xff);
  return hash;
}

function fnv1aFloat32Array(h, arr, scratch) {
  let hash = fnv1aUint32(h, arr.length);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i] === 0 ? 0 : arr[i];
    scratch.setFloat32(0, v, true);
    hash = fnv1aUint32(hash, scratch.getUint32(0, true));
  }
  return hash;
}

function assertSeedUint32(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || !Number.isInteger(val) || val < 0 || val > 0xffffffff) {
    throw new RangeError(`${label} must be an integer in [0, 4294967295], got ${val}`);
  }
  return normZero(val);
}

function normalizeEmitter(raw, idx) {
  const lbl = `FluidSim2D.emitters[${idx}]`;
  assertSafeObject(raw, EMITTER_KEYS, lbl);
  const startFrame = raw.startFrame !== undefined
    ? assertIntRange(raw.startFrame, 0, 100000, `${lbl}.startFrame`)
    : 0;
  const endFrame = raw.endFrame !== undefined
    ? assertIntRange(raw.endFrame, startFrame, 100000, `${lbl}.endFrame`)
    : 100000;
  const pulsePeriod = raw.pulsePeriod !== undefined
    ? assertIntRange(raw.pulsePeriod, 0, 10000, `${lbl}.pulsePeriod`)
    : 0;
  let id = `emitter_${idx}`;
  if (raw.id !== undefined) {
    if (typeof raw.id !== 'string') {
      throw new TypeError(`${lbl}.id must be a string`);
    }
    id = raw.id.normalize('NFC').trim();
    if (!id) {
      throw new RangeError(`${lbl}.id must be a non-empty string`);
    }
    if (FORBIDDEN_KEYS.has(raw.id) || FORBIDDEN_KEYS.has(id)) {
      throw new RangeError(`Forbidden prototype key "${raw.id}" in ${lbl}.id`);
    }
  }
  return Object.freeze({
    id,
    x: assertFiniteRange(raw.x !== undefined ? raw.x : 0.5, 0, 1, `${lbl}.x`),
    y: assertFiniteRange(raw.y !== undefined ? raw.y : 0.5, 0, 1, `${lbl}.y`),
    radius: assertFiniteRange(raw.radius !== undefined ? raw.radius : 0.08, 0.005, 0.5, `${lbl}.radius`),
    vx: assertFiniteRange(raw.vx !== undefined ? raw.vx : 0, -500, 500, `${lbl}.vx`),
    vy: assertFiniteRange(raw.vy !== undefined ? raw.vy : 0, -500, 500, `${lbl}.vy`),
    density: assertFiniteRange(raw.density !== undefined ? raw.density : 1.0, 0, 20, `${lbl}.density`),
    swirl: assertFiniteRange(raw.swirl !== undefined ? raw.swirl : 0, -500, 500, `${lbl}.swirl`),
    jitter: assertFiniteRange(raw.jitter !== undefined ? raw.jitter : 0, 0, 100, `${lbl}.jitter`),
    startFrame,
    endFrame,
    pulsePeriod,
  });
}

function normalizeImpulse(raw, idx) {
  const lbl = `FluidSim2D.impulses[${idx}]`;
  assertSafeObject(raw, IMPULSE_KEYS, lbl);
  return Object.freeze({
    frame: assertIntRange(raw.frame !== undefined ? raw.frame : 1, 1, 100000, `${lbl}.frame`),
    x: assertFiniteRange(raw.x !== undefined ? raw.x : 0.5, 0, 1, `${lbl}.x`),
    y: assertFiniteRange(raw.y !== undefined ? raw.y : 0.5, 0, 1, `${lbl}.y`),
    radius: assertFiniteRange(raw.radius !== undefined ? raw.radius : 0.08, 0.005, 0.5, `${lbl}.radius`),
    vx: assertFiniteRange(raw.vx !== undefined ? raw.vx : 0, -2000, 2000, `${lbl}.vx`),
    vy: assertFiniteRange(raw.vy !== undefined ? raw.vy : 0, -2000, 2000, `${lbl}.vy`),
    density: assertFiniteRange(raw.density !== undefined ? raw.density : 0, 0, 50, `${lbl}.density`),
    swirl: assertFiniteRange(raw.swirl !== undefined ? raw.swirl : 0, -2000, 2000, `${lbl}.swirl`),
  });
}

export class FluidSim2D {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, FLUID_OPT_KEYS, 'FluidSim2D.opts');
    }
    const o = opts ?? {};

    const nx = o.nx !== undefined ? assertIntRange(o.nx, MIN_GRID_DIM, MAX_GRID_DIM, 'nx') : 64;
    const ny = o.ny !== undefined ? assertIntRange(o.ny, MIN_GRID_DIM, MAX_GRID_DIM, 'ny') : 64;
    const checkpointBytes = nx * ny * BYTES_PER_CELL_SNAPSHOT;
    if (checkpointBytes > FLUID_CHECKPOINT_BUDGET_BYTES) {
      throw new RangeError(
        `FluidSim2D grid ${nx}x${ny} requires ${checkpointBytes} bytes per lossless checkpoint, exceeding budget ${FLUID_CHECKPOINT_BUDGET_BYTES} bytes (128 KB)`,
      );
    }

    const fps = o.fps !== undefined ? assertFiniteRange(o.fps, 1, 240, 'fps') : 60;
    const dt = o.dt !== undefined
      ? assertFiniteRange(o.dt, 1e-4, 0.25, 'dt')
      : assertFiniteRange(normZero(1 / fps), 1e-4, 0.25, 'dt (derived from 1/fps)');
    const maxFrame = o.maxFrame !== undefined
      ? assertIntRange(o.maxFrame, 1, 10800, 'maxFrame')
      : 3600;
    const jacobiIters = o.jacobiIters !== undefined
      ? assertIntRange(o.jacobiIters, 1, 128, 'jacobiIters')
      : FLUID_DEFAULT_JACOBI_ITERS;
    const jacobiOmega = o.jacobiOmega !== undefined
      ? assertFiniteRange(o.jacobiOmega, 0.05, 1.0, 'jacobiOmega')
      : 0.8;
    const vorticity = o.vorticity !== undefined
      ? assertFiniteRange(o.vorticity, 0, 50, 'vorticity')
      : 1.5;
    const velocityDissipation = o.velocityDissipation !== undefined
      ? assertFiniteRange(o.velocityDissipation, 0, 1, 'velocityDissipation')
      : 0.992;
    const densityDissipation = o.densityDissipation !== undefined
      ? assertFiniteRange(o.densityDissipation, 0, 1, 'densityDissipation')
      : 0.985;
    const maxSpeed = o.maxSpeed !== undefined
      ? assertFiniteRange(o.maxSpeed, 1, 1000, 'maxSpeed')
      : 200;
    const maxDensity = o.maxDensity !== undefined
      ? assertFiniteRange(o.maxDensity, 0.1, 64, 'maxDensity')
      : 4.0;
    const checkpointInterval = o.checkpointInterval !== undefined
      ? assertIntRange(o.checkpointInterval, 1, 600, 'checkpointInterval')
      : FLUID_CHECKPOINT_INTERVAL;
    const maxCheckpoints = o.maxCheckpoints !== undefined
      ? assertIntRange(o.maxCheckpoints, 1, 256, 'maxCheckpoints')
      : 64;
    const seed = o.seed !== undefined
      ? assertSeedUint32(o.seed, 'seed')
      : 1337;

    const rawEmitters = o.emitters === undefined ? [] : o.emitters;
    if (!Array.isArray(rawEmitters)) {
      throw new TypeError('FluidSim2D.emitters must be an array');
    }
    const emittersList = [];
    for (let i = 0; i < rawEmitters.length; i++) {
      emittersList.push(normalizeEmitter(rawEmitters[i], i));
    }
    const emitters = Object.freeze(emittersList);

    const rawImpulses = o.impulses === undefined ? [] : o.impulses;
    if (!Array.isArray(rawImpulses)) {
      throw new TypeError('FluidSim2D.impulses must be an array');
    }
    const impulsesByFrame = new Map();
    for (let i = 0; i < rawImpulses.length; i++) {
      const imp = normalizeImpulse(rawImpulses[i], i);
      const list = impulsesByFrame.get(imp.frame) ?? [];
      list.push(imp);
      impulsesByFrame.set(imp.frame, list);
    }

    this.nx = nx;
    this.ny = ny;
    this.cellCount = nx * ny;
    this.fps = fps;
    this.dt = dt;
    this.maxFrame = maxFrame;
    this.jacobiIters = jacobiIters;
    this.jacobiOmega = jacobiOmega;
    this.vorticity = vorticity;
    this.velocityDissipation = velocityDissipation;
    this.densityDissipation = densityDissipation;
    this.maxSpeed = maxSpeed;
    this.maxDensity = maxDensity;
    this.checkpointInterval = checkpointInterval;
    this.maxCheckpoints = maxCheckpoints;
    this.bytesPerCheckpoint = checkpointBytes;
    this.seed = seed;
    this.emitters = emitters;

    // Pre-allocated ping-pong buffers (zero GC allocations during stepping)
    const n = this.cellCount;
    this._u = new Float32Array(n);
    this._u0 = new Float32Array(n);
    this._v = new Float32Array(n);
    this._v0 = new Float32Array(n);
    this._density = new Float32Array(n);
    this._density0 = new Float32Array(n);
    this._div = new Float32Array(n);
    this._p = new Float32Array(n);
    this._p0 = new Float32Array(n);
    this._curl = new Float32Array(n);

    this._impulsesByFrame = impulsesByFrame;
    this._checkpoints = new Map();
    this._currentFrame = 0;
    this._hashScratch = new DataView(new ArrayBuffer(4));

    this._saveCheckpoint(0);
  }

  _saveCheckpoint(frame) {
    if (this._checkpoints.has(frame)) return;
    if (frame !== 0 && this._checkpoints.size >= this.maxCheckpoints) {
      // Evict oldest non-zero checkpoint; frame 0 is pinned permanently.
      let evictKey = null;
      for (const k of this._checkpoints.keys()) {
        if (k !== 0) {
          evictKey = k;
          break;
        }
      }
      if (evictKey !== null) {
        this._checkpoints.delete(evictKey);
      }
      if (this._checkpoints.size >= this.maxCheckpoints) {
        return;
      }
    }
    this._checkpoints.set(frame, {
      u: new Float32Array(this._u),
      v: new Float32Array(this._v),
      density: new Float32Array(this._density),
      byteLength: this.bytesPerCheckpoint,
    });
  }

  _loadCheckpoint(frame) {
    const cp = this._checkpoints.get(frame);
    if (!cp) {
      throw new Error(`Missing fluid checkpoint for frame ${frame}`);
    }
    this._u.set(cp.u);
    this._v.set(cp.v);
    this._density.set(cp.density);
    this._currentFrame = frame;
  }

  _findNearestCheckpoint(targetFrame) {
    let best = 0;
    for (const cpFrame of this._checkpoints.keys()) {
      if (cpFrame <= targetFrame && cpFrame > best) {
        best = cpFrame;
      }
    }
    return best;
  }

  _setBoundary(b, field) {
    const nx = this.nx;
    const ny = this.ny;
    for (let j = 1; j < ny - 1; j++) {
      const row = j * nx;
      field[row] = b === 1 ? -field[row + 1] : field[row + 1];
      field[row + nx - 1] = b === 1 ? -field[row + nx - 2] : field[row + nx - 2];
    }
    const topRow = 0;
    const botRow = (ny - 1) * nx;
    for (let i = 1; i < nx - 1; i++) {
      field[topRow + i] = b === 2 ? -field[nx + i] : field[nx + i];
      field[botRow + i] = b === 2 ? -field[(ny - 2) * nx + i] : field[(ny - 2) * nx + i];
    }
    field[0] = 0.5 * (field[1] + field[nx]);
    field[nx - 1] = 0.5 * (field[nx - 2] + field[2 * nx - 1]);
    field[botRow] = 0.5 * (field[botRow + 1] + field[(ny - 2) * nx]);
    field[botRow + nx - 1] = 0.5 * (field[botRow + nx - 2] + field[(ny - 1) * nx - 1]);
  }

  _applySplat(cxNorm, cyNorm, radiusNorm, vx, vy, density, swirl) {
    const nx = this.nx;
    const ny = this.ny;
    const cx = cxNorm * (nx - 1);
    const cy = cyNorm * (ny - 1);
    const rad = Math.max(1, radiusNorm * Math.min(nx, ny));
    const rad2 = rad * rad;
    const iMin = Math.max(1, Math.floor(cx - rad * 1.5));
    const iMax = Math.min(nx - 2, Math.ceil(cx + rad * 1.5));
    const jMin = Math.max(1, Math.floor(cy - rad * 1.5));
    const jMax = Math.min(ny - 2, Math.ceil(cy + rad * 1.5));

    for (let j = jMin; j <= jMax; j++) {
      const dy = j - cy;
      const row = j * nx;
      for (let i = iMin; i <= iMax; i++) {
        const dx = i - cx;
        const d2 = dx * dx + dy * dy;
        const w = Math.exp(-d2 / (0.5 * rad2));
        if (w < 1e-4) continue;
        const idx = row + i;
        let dvx = vx;
        let dvy = vy;
        if (swirl !== 0) {
          const d = Math.hypot(dx, dy);
          if (d > 1e-6) {
            dvx += (-dy / d) * swirl;
            dvy += (dx / d) * swirl;
          }
        }
        this._u[idx] = clamp(this._u[idx] + dvx * w * this.dt, -this.maxSpeed, this.maxSpeed);
        this._v[idx] = clamp(this._v[idx] + dvy * w * this.dt, -this.maxSpeed, this.maxSpeed);
        this._density[idx] = clamp(this._density[idx] + density * w, 0, this.maxDensity);
      }
    }
  }

  _applyExternalForces(stepFrame) {
    for (let i = 0; i < this.emitters.length; i++) {
      const em = this.emitters[i];
      if (stepFrame < em.startFrame || stepFrame > em.endFrame) continue;
      if (em.pulsePeriod > 0) {
        const phase = ((stepFrame - em.startFrame) % em.pulsePeriod) / em.pulsePeriod;
        if (phase >= 0.5) continue;
      }
      let jx = 0;
      let jy = 0;
      if (em.jitter > 0) {
        const rng = createPrng(deriveSeed(this.seed, `em:${i}:${stepFrame}`));
        jx = rng.float(-em.jitter, em.jitter);
        jy = rng.float(-em.jitter, em.jitter);
      }
      this._applySplat(em.x, em.y, em.radius, em.vx + jx, em.vy + jy, em.density * this.dt * 2.5, em.swirl);
    }

    const imps = this._impulsesByFrame.get(stepFrame);
    if (imps) {
      for (let i = 0; i < imps.length; i++) {
        const imp = imps[i];
        this._applySplat(imp.x, imp.y, imp.radius, imp.vx, imp.vy, imp.density, imp.swirl);
      }
    }
  }

  _applyVorticity() {
    if (this.vorticity <= 0) return;
    const nx = this.nx;
    const ny = this.ny;
    const u = this._u;
    const v = this._v;
    const curl = this._curl;
    curl.fill(0);

    for (let j = 1; j < ny - 1; j++) {
      const row = j * nx;
      for (let i = 1; i < nx - 1; i++) {
        const idx = row + i;
        curl[idx] = 0.5 * ((v[idx + 1] - v[idx - 1]) - (u[idx + nx] - u[idx - nx]));
      }
    }

    const scale = this.vorticity * this.dt;
    for (let j = 1; j < ny - 1; j++) {
      const row = j * nx;
      for (let i = 1; i < nx - 1; i++) {
        const idx = row + i;
        const dwDx = 0.5 * (Math.abs(curl[idx + 1]) - Math.abs(curl[idx - 1]));
        const dwDy = 0.5 * (Math.abs(curl[idx + nx]) - Math.abs(curl[idx - nx]));
        const len = Math.hypot(dwDx, dwDy);
        if (len > 1e-6) {
          const w = curl[idx];
          const nxG = dwDx / len;
          const nyG = dwDy / len;
          u[idx] = clamp(u[idx] + scale * nyG * w, -this.maxSpeed, this.maxSpeed);
          v[idx] = clamp(v[idx] - scale * nxG * w, -this.maxSpeed, this.maxSpeed);
        }
      }
    }
    this._setBoundary(1, u);
    this._setBoundary(2, v);
  }

  _project(iters = this.jacobiIters) {
    const nx = this.nx;
    const ny = this.ny;
    const u = this._u;
    const v = this._v;
    const div = this._div;
    let p = this._p;
    let p0 = this._p0;

    div.fill(0);
    p.fill(0);
    p0.fill(0);

    for (let j = 1; j < ny - 1; j++) {
      const row = j * nx;
      for (let i = 1; i < nx - 1; i++) {
        const idx = row + i;
        div[idx] = -0.5 * (u[idx + 1] - u[idx - 1] + v[idx + nx] - v[idx - nx]);
      }
    }
    this._setBoundary(0, div);

    const omega = this.jacobiOmega;
    const oneMinusOmega = 1 - omega;
    for (let iter = 0; iter < iters; iter++) {
      for (let j = 1; j < ny - 1; j++) {
        const row = j * nx;
        for (let i = 1; i < nx - 1; i++) {
          const idx = row + i;
          const target = 0.25 * (div[idx] + p[idx - 1] + p[idx + 1] + p[idx - nx] + p[idx + nx]);
          p0[idx] = oneMinusOmega * p[idx] + omega * target;
        }
      }
      this._setBoundary(0, p0);
      const tmp = p;
      p = p0;
      p0 = tmp;
    }
    this._p = p;
    this._p0 = p0;

    for (let j = 1; j < ny - 1; j++) {
      const row = j * nx;
      for (let i = 1; i < nx - 1; i++) {
        const idx = row + i;
        u[idx] -= 0.5 * (p[idx + 1] - p[idx - 1]);
        v[idx] -= 0.5 * (p[idx + nx] - p[idx - nx]);
      }
    }
    this._setBoundary(1, u);
    this._setBoundary(2, v);
  }

  _advect(b, dst, src, uVel, vVel) {
    const nx = this.nx;
    const ny = this.ny;
    const dt = this.dt;
    const maxX = nx - 1.5;
    const maxY = ny - 1.5;

    for (let j = 1; j < ny - 1; j++) {
      const row = j * nx;
      for (let i = 1; i < nx - 1; i++) {
        const idx = row + i;
        const x = clamp(i - dt * uVel[idx], 0.5, maxX);
        const y = clamp(j - dt * vVel[idx], 0.5, maxY);
        const i0 = Math.floor(x);
        const i1 = i0 + 1;
        const j0 = Math.floor(y);
        const j1 = j0 + 1;
        const sx = x - i0;
        const sy = y - j0;
        const r0 = j0 * nx;
        const r1 = j1 * nx;
        const top = lerp(src[r0 + i0], src[r0 + i1], sx);
        const bot = lerp(src[r1 + i0], src[r1 + i1], sx);
        dst[idx] = lerp(top, bot, sy);
      }
    }
    this._setBoundary(b, dst);
  }

  _clampAndDissipate() {
    const n = this.cellCount;
    const vDiss = this.velocityDissipation;
    const dDiss = this.densityDissipation;
    const maxSpd = this.maxSpeed;
    const maxDen = this.maxDensity;
    const u = this._u;
    const v = this._v;
    const d = this._density;

    for (let i = 0; i < n; i++) {
      const ui = u[i];
      const vi = v[i];
      const di = d[i];
      u[i] = Number.isFinite(ui) ? clamp(ui * vDiss, -maxSpd, maxSpd) : 0;
      v[i] = Number.isFinite(vi) ? clamp(vi * vDiss, -maxSpd, maxSpd) : 0;
      d[i] = Number.isFinite(di) ? clamp(di * dDiss, 0, maxDen) : 0;
    }
  }

  _stepFrame(stepFrame) {
    this._applyExternalForces(stepFrame);
    this._applyVorticity();
    this._project(this.jacobiIters);

    // Swap velocity ping-pong buffers and advect velocity field
    let tmp = this._u;
    this._u = this._u0;
    this._u0 = tmp;
    tmp = this._v;
    this._v = this._v0;
    this._v0 = tmp;

    this._advect(1, this._u, this._u0, this._u0, this._v0);
    this._advect(2, this._v, this._v0, this._u0, this._v0);
    this._project(this.jacobiIters);

    // Advect scalar density using divergence-free velocity field
    tmp = this._density;
    this._density = this._density0;
    this._density0 = tmp;
    this._advect(0, this._density, this._density0, this._u, this._v);

    this._clampAndDissipate();
  }

  _measureCurrentDivergence() {
    const nx = this.nx;
    const ny = this.ny;
    const u = this._u;
    const v = this._v;
    let sumSq = 0;
    let maxAbs = 0;
    let count = 0;
    for (let j = 1; j < ny - 1; j++) {
      const row = j * nx;
      for (let i = 1; i < nx - 1; i++) {
        const idx = row + i;
        const d = 0.5 * (u[idx + 1] - u[idx - 1] + v[idx + nx] - v[idx - nx]);
        const ad = Math.abs(d);
        if (ad > maxAbs) maxAbs = ad;
        sumSq += d * d;
        count += 1;
      }
    }
    return Object.freeze({
      rms: normZero(count > 0 ? Math.sqrt(sumSq / count) : 0),
      maxAbs: normZero(maxAbs),
    });
  }

  _computeCurrentHash(frame) {
    let h = FNV1A_64_OFFSET;
    h = fnv1aUint32(h, this.nx);
    h = fnv1aUint32(h, this.ny);
    h = fnv1aUint32(h, frame);
    h = fnv1aFloat32Array(h, this._u, this._hashScratch);
    h = fnv1aFloat32Array(h, this._v, this._hashScratch);
    h = fnv1aFloat32Array(h, this._density, this._hashScratch);
    return h.toString(16).padStart(16, '0');
  }

  _seekTo(frame) {
    const f = assertIntRange(frame, 0, this.maxFrame, 'FluidSim2D.frame');
    if (f === this._currentFrame) return f;

    const cpFrame = this._findNearestCheckpoint(f);
    if (f < this._currentFrame || cpFrame > this._currentFrame) {
      this._loadCheckpoint(cpFrame);
    }

    for (let step = this._currentFrame + 1; step <= f; step++) {
      this._stepFrame(step);
      if (step % this.checkpointInterval === 0) {
        this._saveCheckpoint(step);
      }
    }
    this._currentFrame = f;
    return f;
  }

  evaluateAtFrame(frame, opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, EVAL_OPT_KEYS, 'FluidSim2D.evaluateAtFrame.opts');
    }
    const o = opts ?? {};
    const f = this._seekTo(frame);
    const copy = o.copy !== false;
    return Object.freeze({
      frame: f,
      nx: this.nx,
      ny: this.ny,
      u: copy ? new Float32Array(this._u) : this._u,
      v: copy ? new Float32Array(this._v) : this._v,
      density: copy ? new Float32Array(this._density) : this._density,
      hash: this._computeCurrentHash(f),
      divergence: this._measureCurrentDivergence(),
    });
  }

  getStateHash(frame = this._currentFrame) {
    const f = this._seekTo(frame);
    return this._computeCurrentHash(f);
  }

  measureDivergence(frame = this._currentFrame) {
    this._seekTo(frame);
    return this._measureCurrentDivergence();
  }

  _sampleBilinear(field, xNorm, yNorm) {
    const x = clamp(xNorm * (this.nx - 1), 0, this.nx - 1);
    const y = clamp(yNorm * (this.ny - 1), 0, this.ny - 1);
    const i0 = Math.floor(x);
    const i1 = Math.min(this.nx - 1, i0 + 1);
    const j0 = Math.floor(y);
    const j1 = Math.min(this.ny - 1, j0 + 1);
    const sx = x - i0;
    const sy = y - j0;
    const r0 = j0 * this.nx;
    const r1 = j1 * this.nx;
    const top = lerp(field[r0 + i0], field[r0 + i1], sx);
    const bot = lerp(field[r1 + i0], field[r1 + i1], sx);
    return normZero(lerp(top, bot, sy));
  }

  sampleVelocity(xNorm, yNorm, frame = this._currentFrame) {
    assertFiniteRange(xNorm, -1e6, 1e6, 'sampleVelocity.x');
    assertFiniteRange(yNorm, -1e6, 1e6, 'sampleVelocity.y');
    this._seekTo(frame);
    return Object.freeze({
      u: this._sampleBilinear(this._u, xNorm, yNorm),
      v: this._sampleBilinear(this._v, xNorm, yNorm),
    });
  }

  sampleDensity(xNorm, yNorm, frame = this._currentFrame) {
    assertFiniteRange(xNorm, -1e6, 1e6, 'sampleDensity.x');
    assertFiniteRange(yNorm, -1e6, 1e6, 'sampleDensity.y');
    this._seekTo(frame);
    return this._sampleBilinear(this._density, xNorm, yNorm);
  }

  getCheckpointStats() {
    const frames = Array.from(this._checkpoints.keys()).sort((a, b) => a - b);
    let totalBytes = 0;
    for (const cp of this._checkpoints.values()) {
      totalBytes += cp.byteLength;
    }
    return Object.freeze({
      count: frames.length,
      maxCheckpoints: this.maxCheckpoints,
      interval: this.checkpointInterval,
      bytesPerCheckpoint: this.bytesPerCheckpoint,
      budgetBytes: FLUID_CHECKPOINT_BUDGET_BYTES,
      totalBytes,
      frames: Object.freeze(frames),
    });
  }

  renderToRgbaBuffer(frame = this._currentFrame, opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, RENDER_OPT_KEYS, 'FluidSim2D.renderToRgbaBuffer.opts');
    }
    const o = opts ?? {};
    const width = o.width !== undefined ? assertIntRange(o.width, 1, 1920, 'width') : this.nx;
    const height = o.height !== undefined ? assertIntRange(o.height, 1, 1080, 'height') : this.ny;
    const exposure = o.exposure !== undefined ? assertFiniteRange(o.exposure, 0.05, 10, 'exposure') : 1.0;
    const accentWeight = o.accentWeight !== undefined
      ? assertFiniteRange(o.accentWeight, 0, 1, 'accentWeight')
      : 0.25;
    const accentRgb = parseHexRgb(o.accentColor !== undefined ? o.accentColor : PALETTE.accentSlate, 'accentColor');
    const bgRgb = parseHexRgb(PALETTE.bg, 'bgColor');
    const inkRgb = parseHexRgb(PALETTE.ink, 'inkColor');
    const showVelocity = o.showVelocity === true;
    if (o.transparentBg !== undefined && typeof o.transparentBg !== 'boolean') {
      throw new TypeError('transparentBg must be a boolean');
    }
    const transparentBg = o.transparentBg === true;

    this._seekTo(frame);
    const out = new Uint8ClampedArray(width * height * 4);
    const invW = width > 1 ? 1 / (width - 1) : 0;
    const invH = height > 1 ? 1 / (height - 1) : 0;

    for (let y = 0; y < height; y++) {
      const yn = y * invH;
      for (let x = 0; x < width; x++) {
        const xn = x * invW;
        const den = clamp(this._sampleBilinear(this._density, xn, yn) * exposure, 0, 1);
        let speedNorm = 0;
        if (showVelocity || accentWeight > 0) {
          const uVal = this._sampleBilinear(this._u, xn, yn);
          const vVal = this._sampleBilinear(this._v, xn, yn);
          speedNorm = clamp(Math.hypot(uVal, vVal) / (this.maxSpeed * 0.25), 0, 1);
        }
        const inkMix = showVelocity ? clamp(Math.max(den, speedNorm * 0.75), 0, 1) : den;
        const tintMix = clamp(speedNorm * accentWeight * (0.25 + 0.75 * inkMix), 0, 1);
        const p = (y * width + x) * 4;
        if (transparentBg) {
          const alpha = Math.round(inkMix * 255);
          if (alpha === 0) {
            out[p] = 0;
            out[p + 1] = 0;
            out[p + 2] = 0;
            out[p + 3] = 0;
          } else {
            out[p] = Math.round(lerp(inkRgb[0], accentRgb[0], tintMix));
            out[p + 1] = Math.round(lerp(inkRgb[1], accentRgb[1], tintMix));
            out[p + 2] = Math.round(lerp(inkRgb[2], accentRgb[2], tintMix));
            out[p + 3] = alpha;
          }
        } else {
          const rBase = lerp(bgRgb[0], inkRgb[0], inkMix);
          const gBase = lerp(bgRgb[1], inkRgb[1], inkMix);
          const bBase = lerp(bgRgb[2], inkRgb[2], inkMix);
          out[p] = Math.round(lerp(rBase, accentRgb[0], tintMix));
          out[p + 1] = Math.round(lerp(gBase, accentRgb[1], tintMix));
          out[p + 2] = Math.round(lerp(bBase, accentRgb[2], tintMix));
          out[p + 3] = 255;
        }
      }
    }
    return out;
  }
}

export function createFluidSim2D(opts = {}) {
  return new FluidSim2D(opts);
}

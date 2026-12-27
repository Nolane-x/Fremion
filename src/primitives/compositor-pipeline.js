/**
 * Fremion — Deterministic VFX Compositor Pipeline & Animated Rotoscope Masks
 * (`W13-M6` / `ADR-072`, Pillar 5)
 *
 * 100% browser-safe pure JS ESM:
 * - ZERO `node:*`, `src/render/*`, or `src/studio/*` imports.
 * - ZERO `ctx.filter` anywhere (Canvas2D GPU/CPU blur kernels diverge across OSes).
 * - All feathering, soft mattes, and halation passes run pure-JS O(W*H)
 *   2-pass separable box-blur over `Float32Array` / `Uint8ClampedArray` buffers.
 * - Integer-frame deterministic; zero unseeded RNG or wall-clock timers.
 */

import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { quantizeFrame } from '../core/node.js';
import { createPrng, deriveSeed } from '../core/prng.js';

export const COMPOSITOR_BLEND_MODES = Object.freeze([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'add',
  'darken',
  'lighten',
]);

export const MATTE_MODES = Object.freeze([
  'none',
  'alpha',
  'luma',
  'invertedAlpha',
  'invertedLuma',
]);

export const MASK_FILL_RULES = Object.freeze(['nonzero', 'evenodd']);
export const GARBAGE_MASK_MODES = Object.freeze(['subtract', 'intersect']);

export const MAX_COMPOSITOR_DIMENSION = 4096;
export const MAX_BLUR_RADIUS = 256;
export const MAX_BLUR_PASSES = 3;
export const MAX_MASK_POINTS = 256;
export const MAX_MASK_KEYFRAMES = 256;
export const MAX_GARBAGE_MASK_DEPTH = 8;

export const DEFAULT_COLOR_GRADE = Object.freeze({
  enabled: true,
  lift: Object.freeze([0, 0, 0]),
  gamma: Object.freeze([1, 1, 1]),
  gain: Object.freeze([1, 1, 1]),
  saturation: 1,
});

export const DEFAULT_HALATION_CONFIG = Object.freeze({
  enabled: false,
  threshold: 0.78,
  radius: 6,
  intensity: 0.35,
  passes: 2,
  tint: Object.freeze([1.0, 0.72, 0.42]),
});

export const DEFAULT_GRAIN_CONFIG = Object.freeze({
  enabled: false,
  opacity: 0.025,
  grainFps: 24,
  grainPhase: 0,
  grainSize: 128,
  seed: 1337,
});

const BLEND_MODE_SET = new Set(COMPOSITOR_BLEND_MODES);
const MATTE_MODE_SET = new Set(MATTE_MODES);
const FILL_RULE_SET = new Set(MASK_FILL_RULES);
const GARBAGE_MODE_SET = new Set(GARBAGE_MASK_MODES);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MASK_KEYS = new Set([
  'id',
  'name',
  'enabled',
  'fillRule',
  'inverted',
  'featherPx',
  'featherPasses',
  'supersample',
  'segmentsPerCurve',
  'keyframes',
  'garbageMask',
  'garbageMaskMode',
]);
const MASK_KEYFRAME_KEYS = new Set(['frame', 'easing', 'controlPoints']);
const MASK_POINT_KEYS = new Set(['x', 'y', 'inTangent', 'outTangent']);
const GRADE_KEYS = new Set(['enabled', 'lift', 'gamma', 'gain', 'saturation', 'premultiplied']);
const HALATION_KEYS = new Set(['enabled', 'threshold', 'radius', 'intensity', 'passes', 'tint', 'inPlace']);
const GRAIN_KEYS = new Set(['enabled', 'opacity', 'grainFps', 'grainPhase', 'grainSize', 'seed', 'stage', 'inPlace']);
const BLUR_ALPHA_KEYS = new Set(['passes', 'clamp01']);
const BLUR_RGBA_KEYS = new Set(['passes', 'premultiply']);
const RASTERIZE_OPTS_KEYS = new Set(['fillRule', 'supersample', 'segmentsPerCurve']);
const COMPOSITE_OPTS_KEYS = new Set(['frame', 'outPremultiplied', 'baseBuffer', 'basePremultiplied']);
const LAYER_KEYS = new Set([
  'id',
  'name',
  'pixels',
  'enabled',
  'startFrame',
  'endFrame',
  'opacity',
  'blendMode',
  'matteMode',
  'matte',
  'matteLayer',
  'premultiplied',
]);
const RENDER_CTX_OPTS_KEYS = new Set(['x', 'y']);
const EVALUATE_OPTS_KEYS = new Set(['baseBuffer', 'basePremultiplied', 'stage']);
const RENDER_METHOD_OPTS_KEYS = new Set(['baseBuffer', 'basePremultiplied', 'stage', 'x', 'y']);

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const syms = Object.getOwnPropertySymbols(raw);
  if (syms.length > 0) {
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
  if (typeof val !== 'number' || !Number.isInteger(val)) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  if (val < min || val > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function assertDimensions(width, height, label = 'buffer') {
  assertIntRange(width, 1, MAX_COMPOSITOR_DIMENSION, `${label}.width`);
  assertIntRange(height, 1, MAX_COMPOSITOR_DIMENSION, `${label}.height`);
}

function assertRgbTuple(raw, min, max, fallback, label) {
  if (raw === undefined || raw === null) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new TypeError(`${label} must be a 3-element numeric array [r, g, b]`);
  }
  return [
    assertFiniteRange(raw[0], min, max, `${label}[0]`),
    assertFiniteRange(raw[1], min, max, `${label}[1]`),
    assertFiniteRange(raw[2], min, max, `${label}[2]`),
  ];
}

function assertRgbaBuffer(buf, width, height, label) {
  assertDimensions(width, height, label);
  if (!(buf instanceof Uint8ClampedArray) && !(buf instanceof Uint8Array)) {
    throw new TypeError(`${label} must be a Uint8ClampedArray or Uint8Array`);
  }
  const expected = width * height * 4;
  if (buf.length !== expected) {
    throw new RangeError(`${label} length (${buf.length}) does not match ${width}x${height}x4 (${expected})`);
  }
}

function assertFloatMatteBuffer(buf, width, height, label) {
  assertDimensions(width, height, label);
  if (!(buf instanceof Float32Array)) {
    throw new TypeError(`${label} must be a Float32Array`);
  }
  const expected = width * height;
  if (buf.length !== expected) {
    throw new RangeError(`${label} length (${buf.length}) does not match ${width}x${height} (${expected})`);
  }
  for (let i = 0; i < expected; i += 1) {
    if (!Number.isFinite(buf[i])) {
      throw new RangeError(`${label}[${i}] must be finite, got ${buf[i]}`);
    }
  }
}

function parseTangent(raw, label) {
  if (raw === undefined || raw === null) {
    return { x: 0, y: 0 };
  }
  if (Array.isArray(raw)) {
    if (raw.length !== 2) {
      throw new TypeError(`${label} array must have length 2`);
    }
    return {
      x: assertFiniteRange(raw[0], -100_000, 100_000, `${label}[0]`),
      y: assertFiniteRange(raw[1], -100_000, 100_000, `${label}[1]`),
    };
  }
  assertSafeObject(raw, new Set(['x', 'y']), label);
  return {
    x: raw.x !== undefined ? assertFiniteRange(raw.x, -100_000, 100_000, `${label}.x`) : 0,
    y: raw.y !== undefined ? assertFiniteRange(raw.y, -100_000, 100_000, `${label}.y`) : 0,
  };
}

function parseControlPoint(raw, label) {
  assertSafeObject(raw, MASK_POINT_KEYS, label);
  return {
    x: assertFiniteRange(raw.x, -100_000, 100_000, `${label}.x`),
    y: assertFiniteRange(raw.y, -100_000, 100_000, `${label}.y`),
    inTangent: parseTangent(raw.inTangent, `${label}.inTangent`),
    outTangent: parseTangent(raw.outTangent, `${label}.outTangent`),
  };
}

function assertEasing(raw, label) {
  const name = raw === undefined ? 'linear' : nfc(raw).trim();
  if (typeof raw !== 'string' && raw !== undefined) {
    throw new TypeError(`${label} must be a string easing name`);
  }
  if (!name) {
    throw new RangeError(`${label} must be a non-empty easing name`);
  }
  resolveEasing(name);
  return name;
}

/**
 * Pure-JS O(W*H) 2-pass separable box-blur over a single-channel Float32Array.
 * Uses Float64Array sliding-window accumulators with clamp-to-edge boundaries
 * for bit-identical cross-OS output, exact constant invariance, and symmetry.
 */
export function boxBlurAlphaFloat32(src, width, height, radius, opts = {}) {
  assertFloatMatteBuffer(src, width, height, 'boxBlurAlphaFloat32.src');
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, BLUR_ALPHA_KEYS, 'boxBlurAlphaFloat32.opts');
  }
  const o = opts ?? {};
  const passes = o.passes !== undefined
    ? assertIntRange(o.passes, 1, MAX_BLUR_PASSES, 'boxBlurAlphaFloat32.passes')
    : 1;
  const clamp01 = o.clamp01 === true;
  if (o.clamp01 !== undefined && typeof o.clamp01 !== 'boolean') {
    throw new TypeError('boxBlurAlphaFloat32.clamp01 must be a boolean');
  }
  const r = assertIntRange(radius, 0, MAX_BLUR_RADIUS, 'boxBlurAlphaFloat32.radius');
  const len = width * height;
  const out = new Float32Array(len);

  if (r === 0) {
    for (let i = 0; i < len; i += 1) {
      out[i] = clamp01 ? clamp(src[i], 0, 1) : normZero(src[i]);
    }
    return out;
  }

  let curr = new Float32Array(src);
  const tmp = new Float32Array(len);
  const kSize = 2 * r + 1;
  const invK = 1 / kSize;
  const rowAcc = new Float64Array(width);
  const colAcc = new Float64Array(height);

  for (let p = 0; p < passes; p += 1) {
    // Horizontal pass (clamp-to-edge sliding window)
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      let sum = 0;
      for (let dx = -r; dx <= r; dx += 1) {
        const sx = dx < 0 ? 0 : (dx >= width ? width - 1 : dx);
        sum += curr[rowOffset + sx];
      }
      rowAcc[0] = sum * invK;
      for (let x = 1; x < width; x += 1) {
        const addIdx = x + r >= width ? width - 1 : x + r;
        const subIdx = x - r - 1 < 0 ? 0 : x - r - 1;
        sum += curr[rowOffset + addIdx] - curr[rowOffset + subIdx];
        rowAcc[x] = sum * invK;
      }
      for (let x = 0; x < width; x += 1) {
        tmp[rowOffset + x] = rowAcc[x];
      }
    }

    // Vertical pass (clamp-to-edge sliding window)
    const dst = p === passes - 1 ? out : curr;
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let dy = -r; dy <= r; dy += 1) {
        const sy = dy < 0 ? 0 : (dy >= height ? height - 1 : dy);
        sum += tmp[sy * width + x];
      }
      colAcc[0] = sum * invK;
      for (let y = 1; y < height; y += 1) {
        const addIdx = y + r >= height ? height - 1 : y + r;
        const subIdx = y - r - 1 < 0 ? 0 : y - r - 1;
        sum += tmp[addIdx * width + x] - tmp[subIdx * width + x];
        colAcc[y] = sum * invK;
      }
      for (let y = 0; y < height; y += 1) {
        const val = colAcc[y];
        dst[y * width + x] = (p === passes - 1 && clamp01) ? clamp(val, 0, 1) : normZero(val);
      }
    }
  }

  return out;
}

/**
 * Pure-JS O(W*H) 2-pass separable box-blur over an RGBA Uint8ClampedArray / Uint8Array.
 * When `opts.premultiply` is true, blurs premultiplied RGB and un-premultiplies cleanly.
 */
export function boxBlurRgbaUint8(src, width, height, radius, opts = {}) {
  assertRgbaBuffer(src, width, height, 'boxBlurRgbaUint8.src');
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, BLUR_RGBA_KEYS, 'boxBlurRgbaUint8.opts');
  }
  const o = opts ?? {};
  const passes = o.passes !== undefined
    ? assertIntRange(o.passes, 1, MAX_BLUR_PASSES, 'boxBlurRgbaUint8.passes')
    : 1;
  const premultiply = o.premultiply === true;
  if (o.premultiply !== undefined && typeof o.premultiply !== 'boolean') {
    throw new TypeError('boxBlurRgbaUint8.premultiply must be a boolean');
  }
  const r = assertIntRange(radius, 0, MAX_BLUR_RADIUS, 'boxBlurRgbaUint8.radius');
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);

  if (r === 0) {
    out.set(src);
    return out;
  }

  const chR = new Float32Array(pixelCount);
  const chG = new Float32Array(pixelCount);
  const chB = new Float32Array(pixelCount);
  const chA = new Float32Array(pixelCount);

  if (premultiply) {
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      const a = src[idx + 3] / 255;
      chR[i] = src[idx] * a;
      chG[i] = src[idx + 1] * a;
      chB[i] = src[idx + 2] * a;
      chA[i] = a;
    }
  } else {
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      chR[i] = src[idx];
      chG[i] = src[idx + 1];
      chB[i] = src[idx + 2];
      chA[i] = src[idx + 3];
    }
  }

  const blurOpts = { passes, clamp01: false };
  const bR = boxBlurAlphaFloat32(chR, width, height, r, blurOpts);
  const bG = boxBlurAlphaFloat32(chG, width, height, r, blurOpts);
  const bB = boxBlurAlphaFloat32(chB, width, height, r, blurOpts);
  const bA = boxBlurAlphaFloat32(chA, width, height, r, blurOpts);

  if (premultiply) {
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      const a = clamp(bA[i], 0, 1);
      if (a > 1e-6) {
        out[idx] = Math.round(clamp(bR[i] / a, 0, 255));
        out[idx + 1] = Math.round(clamp(bG[i] / a, 0, 255));
        out[idx + 2] = Math.round(clamp(bB[i] / a, 0, 255));
      } else {
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
      }
      out[idx + 3] = Math.round(a * 255);
    }
  } else {
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      out[idx] = Math.round(clamp(bR[i], 0, 255));
      out[idx + 1] = Math.round(clamp(bG[i], 0, 255));
      out[idx + 2] = Math.round(clamp(bB[i], 0, 255));
      out[idx + 3] = Math.round(clamp(bA[i], 0, 255));
    }
  }

  return out;
}

function flattenClosedBezierContour(controlPoints, segmentsPerCurve = 16) {
  const n = controlPoints.length;
  const poly = [];
  for (let i = 0; i < n; i += 1) {
    const p0 = controlPoints[i];
    const p3 = controlPoints[(i + 1) % n];
    const c1x = p0.x + p0.outTangent.x;
    const c1y = p0.y + p0.outTangent.y;
    const c2x = p3.x + p3.inTangent.x;
    const c2y = p3.y + p3.inTangent.y;
    for (let s = 0; s < segmentsPerCurve; s += 1) {
      const u = s / segmentsPerCurve;
      const inv = 1 - u;
      const inv2 = inv * inv;
      const inv3 = inv2 * inv;
      const u2 = u * u;
      const u3 = u2 * u;
      poly.push({
        x: inv3 * p0.x + 3 * inv2 * u * c1x + 3 * inv * u2 * c2x + u3 * p3.x,
        y: inv3 * p0.y + 3 * inv2 * u * c1y + 3 * inv * u2 * c2y + u3 * p3.y,
      });
    }
  }
  return poly;
}

/**
 * Pure-JS deterministic scanline rasterizer for closed cubic Bézier contours.
 * Supports `nonzero` and `evenodd` fill rules and `1x1`, `2x2`, or `4x4` supersampling.
 */
export function rasterizeMaskContour(controlPoints, width, height, opts = {}) {
  assertDimensions(width, height, 'rasterizeMaskContour');
  if (!Array.isArray(controlPoints) || controlPoints.length < 3 || controlPoints.length > MAX_MASK_POINTS) {
    throw new RangeError(`controlPoints must contain between 3 and ${MAX_MASK_POINTS} points`);
  }
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, RASTERIZE_OPTS_KEYS, 'rasterizeMaskContour.opts');
  }
  const o = opts ?? {};
  const fillRule = o.fillRule ?? 'nonzero';
  if (!FILL_RULE_SET.has(fillRule)) {
    throw new RangeError(`Unknown fillRule "${fillRule}"; expected one of ${MASK_FILL_RULES.join(', ')}`);
  }
  const supersample = o.supersample ?? 2;
  if (supersample !== 1 && supersample !== 2 && supersample !== 4) {
    throw new RangeError(`supersample must be 1, 2, or 4, got ${supersample}`);
  }
  const segmentsPerCurve = o.segmentsPerCurve !== undefined
    ? assertIntRange(o.segmentsPerCurve, 4, 64, 'segmentsPerCurve')
    : 16;

  const validatedPts = controlPoints.map((pt, idx) =>
    parseControlPoint(pt, `controlPoints[${idx}]`),
  );

  const poly = flattenClosedBezierContour(validatedPts, segmentsPerCurve);
  const edgeCount = poly.length;
  const matte = new Float32Array(width * height);
  const weight = 1 / (supersample * supersample);
  const crossings = [];

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let syi = 0; syi < supersample; syi += 1) {
      const sy = y + (syi + 0.5) / supersample;
      crossings.length = 0;

      for (let e = 0; e < edgeCount; e += 1) {
        const a = poly[e];
        const b = poly[(e + 1) % edgeCount];
        const ay = a.y;
        const by = b.y;
        // Top-inclusive, bottom-exclusive rule eliminates shared-vertex double counting.
        const crosses = (ay <= sy && by > sy) || (by <= sy && ay > sy);
        if (!crosses) continue;
        const t = (sy - ay) / (by - ay);
        const ix = a.x + (b.x - a.x) * t;
        crossings.push({ x: ix, winding: by > ay ? 1 : -1 });
      }

      if (crossings.length < 2) continue;
      crossings.sort((u, v) => u.x - v.x);

      let insideCount = 0;
      for (let k = 0; k < crossings.length - 1; k += 1) {
        if (fillRule === 'evenodd') {
          insideCount ^= 1;
        } else {
          insideCount += crossings[k].winding;
        }
        if (insideCount === 0) continue;

        const x0 = crossings[k].x;
        const x1 = crossings[k + 1].x;
        if (x1 <= x0 || x1 <= 0 || x0 >= width) continue;

        const pxStart = Math.max(0, Math.floor(x0));
        const pxEnd = Math.min(width - 1, Math.floor(x1));
        for (let px = pxStart; px <= pxEnd; px += 1) {
          const idx = rowOffset + px;
          for (let sxi = 0; sxi < supersample; sxi += 1) {
            const sx = px + (sxi + 0.5) / supersample;
            if (sx >= x0 && sx < x1) {
              matte[idx] += weight;
            }
          }
        }
      }
    }
  }

  for (let i = 0; i < matte.length; i += 1) {
    matte[i] = clamp(matte[i], 0, 1);
  }
  return matte;
}

function assertGarbageMaskChain(mask, baseDepth = 0) {
  const seen = new Set();
  let curr = mask;
  let d = baseDepth;
  while (curr) {
    if (seen.has(curr)) {
      throw new RangeError('Cyclic RotoscopeMask garbageMask reference detected');
    }
    if (d > MAX_GARBAGE_MASK_DEPTH) {
      throw new RangeError(`RotoscopeMask garbageMask nesting exceeds maximum depth (${MAX_GARBAGE_MASK_DEPTH})`);
    }
    seen.add(curr);
    curr = curr.garbageMask;
    d += 1;
  }
}

/**
 * Animated closed cubic Bézier rotoscope mask with O(log K) seek-invariant
 * keyframe interpolation, pure-JS separable box-blur feathering, inversion,
 * and optional garbage mask subtraction/intersection.
 */
export class RotoscopeMask {
  constructor(opts = {}, _depth = 0) {
    if (_depth > MAX_GARBAGE_MASK_DEPTH) {
      throw new RangeError(`RotoscopeMask garbageMask nesting exceeds maximum depth (${MAX_GARBAGE_MASK_DEPTH})`);
    }
    assertSafeObject(opts, MASK_KEYS, 'RotoscopeMask');

    if (opts.id !== undefined && typeof opts.id !== 'string') {
      throw new TypeError('RotoscopeMask.id must be a string');
    }
    this.id = opts.id !== undefined ? nfc(opts.id).trim() : 'mask_1';
    if (!this.id) {
      throw new RangeError('RotoscopeMask.id must be a non-empty string');
    }
    if (opts.name !== undefined && typeof opts.name !== 'string') {
      throw new TypeError('RotoscopeMask.name must be a string');
    }
    this.name = opts.name !== undefined ? nfc(opts.name).trim() : this.id;
    if (opts.enabled !== undefined && typeof opts.enabled !== 'boolean') {
      throw new TypeError('RotoscopeMask.enabled must be a boolean');
    }
    this.enabled = opts.enabled !== false;

    const fillRule = opts.fillRule ?? 'nonzero';
    if (!FILL_RULE_SET.has(fillRule)) {
      throw new RangeError(`RotoscopeMask.fillRule must be one of ${MASK_FILL_RULES.join(', ')}, got "${fillRule}"`);
    }
    this.fillRule = fillRule;

    if (opts.inverted !== undefined && typeof opts.inverted !== 'boolean') {
      throw new TypeError('RotoscopeMask.inverted must be a boolean');
    }
    this.inverted = opts.inverted === true;

    this.featherPx = opts.featherPx !== undefined
      ? assertIntRange(opts.featherPx, 0, MAX_BLUR_RADIUS, 'RotoscopeMask.featherPx')
      : 0;
    this.featherPasses = opts.featherPasses !== undefined
      ? assertIntRange(opts.featherPasses, 1, MAX_BLUR_PASSES, 'RotoscopeMask.featherPasses')
      : 2;
    this.supersample = opts.supersample ?? 2;
    if (this.supersample !== 1 && this.supersample !== 2 && this.supersample !== 4) {
      throw new RangeError(`RotoscopeMask.supersample must be 1, 2, or 4, got ${this.supersample}`);
    }
    this.segmentsPerCurve = opts.segmentsPerCurve !== undefined
      ? assertIntRange(opts.segmentsPerCurve, 4, 64, 'RotoscopeMask.segmentsPerCurve')
      : 16;

    const garbageMode = opts.garbageMaskMode ?? 'subtract';
    if (!GARBAGE_MODE_SET.has(garbageMode)) {
      throw new RangeError(`RotoscopeMask.garbageMaskMode must be one of ${GARBAGE_MASK_MODES.join(', ')}, got "${garbageMode}"`);
    }
    this.garbageMaskMode = garbageMode;

    if (opts.garbageMask !== undefined && opts.garbageMask !== null) {
      if (opts.garbageMask instanceof RotoscopeMask) {
        assertGarbageMaskChain(opts.garbageMask, _depth + 1);
        this.garbageMask = opts.garbageMask;
      } else {
        this.garbageMask = new RotoscopeMask(opts.garbageMask, _depth + 1);
      }
    } else {
      this.garbageMask = null;
    }

    if (!Array.isArray(opts.keyframes) || opts.keyframes.length === 0) {
      throw new RangeError('RotoscopeMask.keyframes must be a non-empty array');
    }
    if (opts.keyframes.length > MAX_MASK_KEYFRAMES) {
      throw new RangeError(`RotoscopeMask.keyframes exceeds maximum (${MAX_MASK_KEYFRAMES})`);
    }

    const seenFrames = new Set();
    let expectedVertexCount = null;
    const parsedKfs = [];
    for (let i = 0; i < opts.keyframes.length; i += 1) {
      const rawKf = opts.keyframes[i];
      assertSafeObject(rawKf, MASK_KEYFRAME_KEYS, `RotoscopeMask.keyframes[${i}]`);
      const frame = assertIntRange(rawKf.frame, 0, 10_000_000, `RotoscopeMask.keyframes[${i}].frame`);
      if (seenFrames.has(frame)) {
        throw new RangeError(`Duplicate RotoscopeMask keyframe frame ${frame}`);
      }
      seenFrames.add(frame);
      const easing = assertEasing(rawKf.easing, `RotoscopeMask.keyframes[${i}].easing`);
      if (!Array.isArray(rawKf.controlPoints) || rawKf.controlPoints.length < 3 || rawKf.controlPoints.length > MAX_MASK_POINTS) {
        throw new RangeError(`RotoscopeMask.keyframes[${i}].controlPoints must contain 3..${MAX_MASK_POINTS} points`);
      }
      if (expectedVertexCount === null) {
        expectedVertexCount = rawKf.controlPoints.length;
      } else if (rawKf.controlPoints.length !== expectedVertexCount) {
        throw new RangeError(
          `RotoscopeMask keyframe vertex count mismatch at frame ${frame}: expected ${expectedVertexCount}, got ${rawKf.controlPoints.length}`,
        );
      }
      const controlPoints = rawKf.controlPoints.map((pt, j) =>
        parseControlPoint(pt, `RotoscopeMask.keyframes[${i}].controlPoints[${j}]`),
      );
      parsedKfs.push({ frame, easing, controlPoints });
    }
    parsedKfs.sort((a, b) => a.frame - b.frame);
    this.vertexCount = expectedVertexCount;
    this.keyframes = parsedKfs;
  }

  evaluateAtFrame(frame = 0) {
    if (typeof frame !== 'number' || !Number.isFinite(frame)) {
      throw new RangeError(`RotoscopeMask.evaluateAtFrame requires a finite frame, got ${frame}`);
    }
    const kfs = this.keyframes;
    if (frame <= kfs[0].frame) {
      return cloneControlPoints(kfs[0].controlPoints);
    }
    const last = kfs[kfs.length - 1];
    if (frame >= last.frame) {
      return cloneControlPoints(last.controlPoints);
    }

    // O(log K) binary search locating largest index lo with kfs[lo].frame <= frame
    let lo = 0;
    let hi = kfs.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (kfs[mid].frame <= frame) lo = mid;
      else hi = mid;
    }

    const kf0 = kfs[lo];
    const kf1 = kfs[hi];
    if (kf0.frame === frame) {
      return cloneControlPoints(kf0.controlPoints);
    }
    const span = kf1.frame - kf0.frame;
    const rawU = span > 0 ? clamp((frame - kf0.frame) / span, 0, 1) : 1;
    const easeFn = resolveEasing(kf1.easing);
    const u = easeFn(rawU);

    const out = new Array(kf0.controlPoints.length);
    for (let i = 0; i < kf0.controlPoints.length; i += 1) {
      const a = kf0.controlPoints[i];
      const b = kf1.controlPoints[i];
      out[i] = {
        x: normZero(lerp(a.x, b.x, u)),
        y: normZero(lerp(a.y, b.y, u)),
        inTangent: {
          x: normZero(lerp(a.inTangent.x, b.inTangent.x, u)),
          y: normZero(lerp(a.inTangent.y, b.inTangent.y, u)),
        },
        outTangent: {
          x: normZero(lerp(a.outTangent.x, b.outTangent.x, u)),
          y: normZero(lerp(a.outTangent.y, b.outTangent.y, u)),
        },
      };
    }
    return out;
  }

  rasterize(width, height, frame = 0) {
    return this._rasterizeInternal(width, height, frame, new Set(), 0);
  }

  _rasterizeInternal(width, height, frame, visited, depth) {
    assertDimensions(width, height, 'RotoscopeMask.rasterize');
    if (typeof frame !== 'number' || !Number.isFinite(frame)) {
      throw new RangeError(`RotoscopeMask.rasterize requires a finite frame, got ${frame}`);
    }
    if (visited.has(this)) {
      throw new RangeError('Cyclic RotoscopeMask garbageMask reference detected');
    }
    if (depth > MAX_GARBAGE_MASK_DEPTH) {
      throw new RangeError(`RotoscopeMask garbageMask nesting exceeds maximum depth (${MAX_GARBAGE_MASK_DEPTH})`);
    }
    const len = width * height;
    if (!this.enabled) {
      return new Float32Array(len);
    }

    visited.add(this);
    try {
      const pts = this.evaluateAtFrame(frame);
      let matte = rasterizeMaskContour(pts, width, height, {
        fillRule: this.fillRule,
        supersample: this.supersample,
        segmentsPerCurve: this.segmentsPerCurve,
      });

      if (this.featherPx > 0) {
        matte = boxBlurAlphaFloat32(matte, width, height, this.featherPx, {
          passes: this.featherPasses,
          clamp01: true,
        });
      }

      if (this.inverted) {
        for (let i = 0; i < len; i += 1) {
          matte[i] = clamp(1 - matte[i], 0, 1);
        }
      }

      if (this.garbageMask) {
        const gm = this.garbageMask._rasterizeInternal(width, height, frame, visited, depth + 1);
        if (this.garbageMaskMode === 'intersect') {
          for (let i = 0; i < len; i += 1) {
            matte[i] = clamp(matte[i] * gm[i], 0, 1);
          }
        } else {
          for (let i = 0; i < len; i += 1) {
            matte[i] = clamp(matte[i] * (1 - gm[i]), 0, 1);
          }
        }
      }

      return matte;
    } finally {
      visited.delete(this);
    }
  }
}

function cloneControlPoints(pts) {
  return pts.map((p) => ({
    x: normZero(p.x),
    y: normZero(p.y),
    inTangent: { x: normZero(p.inTangent.x), y: normZero(p.inTangent.y) },
    outTangent: { x: normZero(p.outTangent.x), y: normZero(p.outTangent.y) },
  }));
}

function blendChannel(mode, b, s) {
  switch (mode) {
    case 'normal':
      return s;
    case 'multiply':
      return b * s;
    case 'screen':
      return b + s - b * s;
    case 'overlay':
      return b < 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case 'add':
      return Math.min(1, b + s);
    case 'darken':
      return Math.min(b, s);
    case 'lighten':
      return Math.max(b, s);
    default:
      throw new RangeError(`Unknown blend mode "${mode}"`);
  }
}

function resolveMatteWeight(matteSource, matteMode, pixelIndex, width, height, frame, cache) {
  if (matteMode === 'none' || matteSource === null || matteSource === undefined) {
    return 1;
  }
  let resolved = cache.get(matteSource);
  if (!resolved) {
    if (matteSource instanceof RotoscopeMask) {
      resolved = { kind: 'float', data: matteSource.rasterize(width, height, frame) };
    } else if (matteSource instanceof Float32Array) {
      assertFloatMatteBuffer(matteSource, width, height, 'layer.matte');
      resolved = { kind: 'float', data: matteSource };
    } else if (matteSource instanceof Uint8ClampedArray || matteSource instanceof Uint8Array) {
      assertRgbaBuffer(matteSource, width, height, 'layer.matte');
      resolved = { kind: 'rgba', data: matteSource };
    } else {
      throw new TypeError('layer.matte must be a RotoscopeMask, Float32Array, Uint8ClampedArray, or Uint8Array');
    }
    cache.set(matteSource, resolved);
  }

  let val;
  if (resolved.kind === 'float') {
    val = clamp(resolved.data[pixelIndex], 0, 1);
  } else {
    const idx = pixelIndex * 4;
    if (matteMode === 'alpha' || matteMode === 'invertedAlpha') {
      val = resolved.data[idx + 3] / 255;
    } else {
      val = clamp(
        (0.2126 * resolved.data[idx] + 0.7152 * resolved.data[idx + 1] + 0.0722 * resolved.data[idx + 2]) / 255,
        0,
        1,
      );
    }
  }

  if (matteMode === 'invertedAlpha' || matteMode === 'invertedLuma') {
    return 1 - val;
  }
  return val;
}

/**
 * Premultiplied-safe deterministic per-pixel RGBA compositing over a stack of layers.
 * Output is straight RGBA Uint8ClampedArray unless `opts.outPremultiplied === true`.
 */
export function compositeRgbaLayers(width, height, layers, opts = {}) {
  assertDimensions(width, height, 'compositeRgbaLayers');
  if (!Array.isArray(layers)) {
    throw new TypeError('compositeRgbaLayers layers must be an array');
  }
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, COMPOSITE_OPTS_KEYS, 'compositeRgbaLayers.opts');
  }
  const o = opts ?? {};
  const frame = o.frame !== undefined ? assertFiniteRange(o.frame, 0, 10_000_000, 'compositeRgbaLayers.frame') : 0;
  const outPremultiplied = o.outPremultiplied === true;
  if (o.outPremultiplied !== undefined && typeof o.outPremultiplied !== 'boolean') {
    throw new TypeError('compositeRgbaLayers.outPremultiplied must be a boolean');
  }
  if (o.basePremultiplied !== undefined && typeof o.basePremultiplied !== 'boolean') {
    throw new TypeError('compositeRgbaLayers.basePremultiplied must be a boolean');
  }

  const pixelCount = width * height;
  const accR = new Float32Array(pixelCount);
  const accG = new Float32Array(pixelCount);
  const accB = new Float32Array(pixelCount);
  const accA = new Float32Array(pixelCount);

  if (o.baseBuffer !== undefined && o.baseBuffer !== null) {
    assertRgbaBuffer(o.baseBuffer, width, height, 'compositeRgbaLayers.baseBuffer');
    const basePremul = o.basePremultiplied === true;
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      const a = o.baseBuffer[idx + 3] / 255;
      accA[i] = a;
      if (basePremul) {
        accR[i] = clamp(o.baseBuffer[idx] / 255, 0, 1);
        accG[i] = clamp(o.baseBuffer[idx + 1] / 255, 0, 1);
        accB[i] = clamp(o.baseBuffer[idx + 2] / 255, 0, 1);
      } else {
        accR[i] = (o.baseBuffer[idx] / 255) * a;
        accG[i] = (o.baseBuffer[idx + 1] / 255) * a;
        accB[i] = (o.baseBuffer[idx + 2] / 255) * a;
      }
    }
  }

  const matteCache = new Map();

  for (let li = 0; li < layers.length; li += 1) {
    const layer = layers[li];
    assertSafeObject(layer, LAYER_KEYS, `compositeRgbaLayers.layer[${li}]`);
    if (layer.enabled !== undefined && typeof layer.enabled !== 'boolean') {
      throw new TypeError(`layer[${li}].enabled must be a boolean`);
    }

    const startFrame = layer.startFrame !== undefined
      ? assertFiniteRange(layer.startFrame, 0, 10_000_000, `layer[${li}].startFrame`)
      : 0;
    const endFrame = layer.endFrame !== undefined
      ? (layer.endFrame === Infinity ? Infinity : assertFiniteRange(layer.endFrame, 0, 10_000_000, `layer[${li}].endFrame`))
      : Infinity;
    if (endFrame < startFrame) {
      throw new RangeError(`layer[${li}].endFrame (${endFrame}) must be >= startFrame (${startFrame})`);
    }

    const opacity = layer.opacity !== undefined
      ? assertFiniteRange(layer.opacity, 0, 1, `layer[${li}].opacity`)
      : 1;
    const blendMode = layer.blendMode ?? 'normal';
    if (!BLEND_MODE_SET.has(blendMode)) {
      throw new RangeError(`Unknown blendMode "${blendMode}" on layer[${li}]; expected one of ${COMPOSITOR_BLEND_MODES.join(', ')}`);
    }
    const matteMode = layer.matteMode ?? 'none';
    if (!MATTE_MODE_SET.has(matteMode)) {
      throw new RangeError(`Unknown matteMode "${matteMode}" on layer[${li}]; expected one of ${MATTE_MODES.join(', ')}`);
    }
    const premultiplied = layer.premultiplied === true;
    if (layer.premultiplied !== undefined && typeof layer.premultiplied !== 'boolean') {
      throw new TypeError(`layer[${li}].premultiplied must be a boolean`);
    }
    if (layer.matte !== undefined && layer.matte !== null && layer.matteLayer !== undefined && layer.matteLayer !== null) {
      throw new RangeError(`layer[${li}] cannot specify both matte and matteLayer`);
    }
    const matteSource = layer.matte ?? layer.matteLayer ?? null;
    if (matteMode !== 'none' && matteSource === null) {
      throw new RangeError(`layer[${li}] specifies matteMode="${matteMode}" without a matte source`);
    }
    if (matteSource !== null) {
      if (matteSource instanceof RotoscopeMask) {
        // valid
      } else if (matteSource instanceof Float32Array) {
        assertFloatMatteBuffer(matteSource, width, height, `layer[${li}].matte`);
      } else if (matteSource instanceof Uint8ClampedArray || matteSource instanceof Uint8Array) {
        assertRgbaBuffer(matteSource, width, height, `layer[${li}].matte`);
      } else {
        throw new TypeError(`layer[${li}].matte must be a RotoscopeMask, Float32Array, Uint8ClampedArray, or Uint8Array`);
      }
    }
    if (typeof layer.pixels !== 'function') {
      assertRgbaBuffer(layer.pixels, width, height, `layer[${li}].pixels`);
    }

    if (layer.enabled === false) continue;
    if (frame < startFrame || frame > endFrame) continue;
    if (opacity === 0) continue;

    const rawPixels = typeof layer.pixels === 'function'
      ? layer.pixels(frame, width, height)
      : layer.pixels;
    assertRgbaBuffer(rawPixels, width, height, `layer[${li}].pixels`);

    for (let i = 0; i < pixelCount; i += 1) {
      const mw = resolveMatteWeight(matteSource, matteMode, i, width, height, frame, matteCache);
      if (mw <= 0) continue;
      const idx = i * 4;
      const rawSa = rawPixels[idx + 3] / 255;
      const sa = clamp(rawSa * opacity * mw, 0, 1);
      if (sa <= 0) continue;

      let sr;
      let sg;
      let sb;
      if (premultiplied) {
        if (rawSa > 1e-6) {
          sr = clamp((rawPixels[idx] / 255) / rawSa, 0, 1);
          sg = clamp((rawPixels[idx + 1] / 255) / rawSa, 0, 1);
          sb = clamp((rawPixels[idx + 2] / 255) / rawSa, 0, 1);
        } else {
          sr = 0;
          sg = 0;
          sb = 0;
        }
      } else {
        sr = rawPixels[idx] / 255;
        sg = rawPixels[idx + 1] / 255;
        sb = rawPixels[idx + 2] / 255;
      }

      const ba = accA[i];
      let br = 0;
      let bg = 0;
      let bb = 0;
      if (ba > 1e-6) {
        br = clamp(accR[i] / ba, 0, 1);
        bg = clamp(accG[i] / ba, 0, 1);
        bb = clamp(accB[i] / ba, 0, 1);
      }

      const blR = blendChannel(blendMode, br, sr);
      const blG = blendChannel(blendMode, bg, sg);
      const blB = blendChannel(blendMode, bb, sb);

      const invSa = 1 - sa;
      const invBa = 1 - ba;
      const baSa = ba * sa;

      accR[i] = clamp(invSa * accR[i] + invBa * sa * sr + baSa * blR, 0, 1);
      accG[i] = clamp(invSa * accG[i] + invBa * sa * sg + baSa * blG, 0, 1);
      accB[i] = clamp(invSa * accB[i] + invBa * sa * sb + baSa * blB, 0, 1);
      accA[i] = clamp(sa + ba * invSa, 0, 1);
    }
  }

  const out = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const a = accA[i];
    if (outPremultiplied) {
      out[idx] = Math.round(accR[i] * 255);
      out[idx + 1] = Math.round(accG[i] * 255);
      out[idx + 2] = Math.round(accB[i] * 255);
    } else if (a > 1e-6) {
      out[idx] = Math.round(clamp(accR[i] / a, 0, 1) * 255);
      out[idx + 1] = Math.round(clamp(accG[i] / a, 0, 1) * 255);
      out[idx + 2] = Math.round(clamp(accB[i] / a, 0, 1) * 255);
    } else {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
    }
    out[idx + 3] = Math.round(a * 255);
  }
  return out;
}

/**
 * Convenience alias compositing a backdrop buffer + foreground overlay layer.
 */
export function compositeFrameBuffer(baseBuffer, layers, width, height, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, COMPOSITE_OPTS_KEYS, 'compositeFrameBuffer.opts');
  }
  return compositeRgbaLayers(width, height, layers, { ...(opts ?? {}), baseBuffer });
}

/**
 * Pure-JS 3-way Lift / Gamma / Gain color grading over an RGBA buffer:
 *   out = clamp((gain * (in + lift * (1 - in)))^(1 / gamma), 0, 1)
 * followed by optional BT.709 saturation adjustment.
 */
export function gradeBufferLiftGammaGain(src, width, height, grade = {}) {
  assertRgbaBuffer(src, width, height, 'gradeBufferLiftGammaGain.src');
  if (grade !== undefined && grade !== null) {
    assertSafeObject(grade, GRADE_KEYS, 'gradeBufferLiftGammaGain.grade');
  }
  const g = grade ?? {};
  if (g.enabled !== undefined && typeof g.enabled !== 'boolean') {
    throw new TypeError('grade.enabled must be a boolean');
  }
  const lift = assertRgbTuple(g.lift, -1, 1, DEFAULT_COLOR_GRADE.lift, 'grade.lift');
  const gamma = assertRgbTuple(g.gamma, 0.1, 10, DEFAULT_COLOR_GRADE.gamma, 'grade.gamma');
  const gain = assertRgbTuple(g.gain, 0, 10, DEFAULT_COLOR_GRADE.gain, 'grade.gain');
  const saturation = g.saturation !== undefined
    ? assertFiniteRange(g.saturation, 0, 4, 'grade.saturation')
    : DEFAULT_COLOR_GRADE.saturation;
  if (g.premultiplied !== undefined && typeof g.premultiplied !== 'boolean') {
    throw new TypeError('grade.premultiplied must be a boolean');
  }
  const premultiplied = g.premultiplied === true;

  const out = new Uint8ClampedArray(src.length);
  if (g.enabled === false) {
    out.set(src);
    return out;
  }

  const invGammaR = 1 / gamma[0];
  const invGammaG = 1 / gamma[1];
  const invGammaB = 1 / gamma[2];
  const pixelCount = width * height;

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const aByte = src[idx + 3];
    const a = aByte / 255;
    if (premultiplied && a <= 1e-6) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = aByte;
      continue;
    }
    if (!premultiplied && aByte === 0) {
      out[idx] = src[idx];
      out[idx + 1] = src[idx + 1];
      out[idx + 2] = src[idx + 2];
      out[idx + 3] = 0;
      continue;
    }

    let r = premultiplied ? clamp((src[idx] / 255) / a, 0, 1) : src[idx] / 255;
    let gr = premultiplied ? clamp((src[idx + 1] / 255) / a, 0, 1) : src[idx + 1] / 255;
    let b = premultiplied ? clamp((src[idx + 2] / 255) / a, 0, 1) : src[idx + 2] / 255;

    const vr = Math.max(0, gain[0] * (r + lift[0] * (1 - r)));
    const vg = Math.max(0, gain[1] * (gr + lift[1] * (1 - gr)));
    const vb = Math.max(0, gain[2] * (b + lift[2] * (1 - b)));

    r = clamp(vr === 0 ? 0 : Math.pow(vr, invGammaR), 0, 1);
    gr = clamp(vg === 0 ? 0 : Math.pow(vg, invGammaG), 0, 1);
    b = clamp(vb === 0 ? 0 : Math.pow(vb, invGammaB), 0, 1);

    if (saturation !== 1) {
      const luma = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      r = clamp(luma + (r - luma) * saturation, 0, 1);
      gr = clamp(luma + (gr - luma) * saturation, 0, 1);
      b = clamp(luma + (b - luma) * saturation, 0, 1);
    }

    if (premultiplied) {
      out[idx] = Math.round(r * a * 255);
      out[idx + 1] = Math.round(gr * a * 255);
      out[idx + 2] = Math.round(b * a * 255);
    } else {
      out[idx] = Math.round(r * 255);
      out[idx + 1] = Math.round(gr * 255);
      out[idx + 2] = Math.round(b * 255);
    }
    out[idx + 3] = aByte;
  }

  return out;
}

/**
 * Controlled highlight halation pass:
 * thresholded bright-pass extraction -> pure-JS separable box-blur -> tinted additive blend.
 * ZERO `ctx.filter`.
 */
export function applyHalationPass(src, width, height, opts = {}) {
  assertRgbaBuffer(src, width, height, 'applyHalationPass.src');
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, HALATION_KEYS, 'applyHalationPass.opts');
  }
  const o = opts ?? {};
  if (o.enabled !== undefined && typeof o.enabled !== 'boolean') {
    throw new TypeError('halation.enabled must be a boolean');
  }
  const threshold = o.threshold !== undefined
    ? assertFiniteRange(o.threshold, 0, 1, 'halation.threshold')
    : DEFAULT_HALATION_CONFIG.threshold;
  const radius = o.radius !== undefined
    ? assertIntRange(o.radius, 0, MAX_BLUR_RADIUS, 'halation.radius')
    : DEFAULT_HALATION_CONFIG.radius;
  const intensity = o.intensity !== undefined
    ? assertFiniteRange(o.intensity, 0, 4, 'halation.intensity')
    : DEFAULT_HALATION_CONFIG.intensity;
  const passes = o.passes !== undefined
    ? assertIntRange(o.passes, 1, MAX_BLUR_PASSES, 'halation.passes')
    : DEFAULT_HALATION_CONFIG.passes;
  const tint = assertRgbTuple(o.tint, 0, 4, DEFAULT_HALATION_CONFIG.tint, 'halation.tint');

  if (o.inPlace !== undefined && typeof o.inPlace !== 'boolean') {
    throw new TypeError('halation.inPlace must be a boolean');
  }
  const out = o.inPlace === true && (src instanceof Uint8ClampedArray || src instanceof Uint8Array)
    ? src
    : new Uint8ClampedArray(src);

  if (o.enabled === false || intensity === 0) {
    return out;
  }

  const pixelCount = width * height;
  const bright = new Float32Array(pixelCount);
  const denom = Math.max(1e-6, 1 - threshold);

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const a = src[idx + 3] / 255;
    if (a <= 0) continue;
    const luma = ((0.2126 * src[idx] + 0.7152 * src[idx + 1] + 0.0722 * src[idx + 2]) / 255) * a;
    if (luma > threshold) {
      bright[i] = clamp((luma - threshold) / denom, 0, 1);
    }
  }

  const blurred = radius > 0
    ? boxBlurAlphaFloat32(bright, width, height, radius, { passes, clamp01: true })
    : bright;

  for (let i = 0; i < pixelCount; i += 1) {
    const energy = blurred[i] * intensity;
    if (energy <= 0) continue;
    const idx = i * 4;
    if (src[idx + 3] === 0) continue;
    out[idx] = Math.round(clamp(src[idx] / 255 + energy * tint[0], 0, 1) * 255);
    out[idx + 1] = Math.round(clamp(src[idx + 1] / 255 + energy * tint[1], 0, 1) * 255);
    out[idx + 2] = Math.round(clamp(src[idx + 2] / 255 + energy * tint[2], 0, 1) * 255);
    out[idx + 3] = src[idx + 3];
  }

  return out;
}

function buildDeterministicGrainTiles(seed, grainSize) {
  const total = grainSize * grainSize * 4;
  const tiles = new Array(8);
  for (let slot = 0; slot < 8; slot += 1) {
    const pixels = new Uint8ClampedArray(total);
    const prng = createPrng(deriveSeed(seed, `stage_grain_${slot}`));
    for (let i = 0; i < total; i += 4) {
      const v = Math.floor(prng.next() * 256);
      pixels[i] = v;
      pixels[i + 1] = v;
      pixels[i + 2] = v;
      pixels[i + 3] = 255;
    }
    tiles[slot] = { pixels };
  }
  return tiles;
}

function resolveValidatedGrainTiles(stage, seed, grainSize) {
  if (stage) {
    if (typeof stage._ensureGrainTiles === 'function') {
      stage._ensureGrainTiles();
    }
    const tiles = stage._grainTiles;
    if (!Array.isArray(tiles) || tiles.length !== 8) {
      throw new RangeError('Stage._grainTiles must contain exactly 8 seeded tiles');
    }
    const size = stage.grainSize ?? grainSize;
    assertIntRange(size, 16, 512, 'Stage.grainSize');
    const expectedLen = size * size * 4;
    for (let i = 0; i < 8; i += 1) {
      const px = tiles[i]?.pixels;
      if (!(px instanceof Uint8ClampedArray) && !(px instanceof Uint8Array)) {
        throw new TypeError(`Stage._grainTiles[${i}].pixels must be a Uint8ClampedArray or Uint8Array`);
      }
      if (px.length !== expectedLen) {
        throw new RangeError(`Stage._grainTiles[${i}].pixels length (${px.length}) does not match ${size}x${size}x4 (${expectedLen})`);
      }
    }
    const stageSeed = assertIntRange(stage.seed ?? seed, 0, 0xFFFFFFFF, 'Stage.seed');
    return { tiles, tileSize: size, seed: stageSeed };
  }
  return {
    tiles: buildDeterministicGrainTiles(seed, grainSize),
    tileSize: grainSize,
    seed,
  };
}

/**
 * Deterministic film grain pass reusing `Stage._grainTiles` (8 Mulberry32 tiles)
 * when a Stage instance is provided, or generating bit-identical fallback tiles
 * via `deriveSeed(seed, 'stage_grain_' + slot)`.
 */
export function applyFilmGrainFromStage(src, width, height, frame = 0, fps = 60, opts = {}) {
  assertRgbaBuffer(src, width, height, 'applyFilmGrainFromStage.src');
  assertFiniteRange(frame, 0, 10_000_000, 'applyFilmGrainFromStage.frame');
  assertFiniteRange(fps, 1, 240, 'applyFilmGrainFromStage.fps');
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, GRAIN_KEYS, 'applyFilmGrainFromStage.opts');
  }
  const o = opts ?? {};
  if (o.enabled !== undefined && typeof o.enabled !== 'boolean') {
    throw new TypeError('grain.enabled must be a boolean');
  }
  if (o.stage !== undefined && o.stage !== null && (typeof o.stage !== 'object' || Array.isArray(o.stage) || ArrayBuffer.isView(o.stage))) {
    throw new TypeError('grain.stage must be a Stage-like object');
  }
  const opacity = assertFiniteRange(
    o.opacity !== undefined ? o.opacity : (o.stage?.grainOpacity ?? DEFAULT_GRAIN_CONFIG.opacity),
    0, 1, 'grain.opacity',
  );
  const grainFps = assertFiniteRange(
    o.grainFps !== undefined ? o.grainFps : (o.stage?.grainFps ?? DEFAULT_GRAIN_CONFIG.grainFps),
    0, 120, 'grain.grainFps',
  );
  const grainPhase = assertFiniteRange(
    o.grainPhase !== undefined ? o.grainPhase : (o.stage?.grainPhase ?? DEFAULT_GRAIN_CONFIG.grainPhase),
    -10_000, 10_000, 'grain.grainPhase',
  );
  const grainSize = assertIntRange(
    o.grainSize !== undefined ? o.grainSize : (o.stage?.grainSize ?? DEFAULT_GRAIN_CONFIG.grainSize),
    16, 512, 'grain.grainSize',
  );
  const seed = assertIntRange(
    o.seed !== undefined ? o.seed : (o.stage?.seed ?? DEFAULT_GRAIN_CONFIG.seed),
    0, 0xFFFFFFFF, 'grain.seed',
  );

  if (o.inPlace !== undefined && typeof o.inPlace !== 'boolean') {
    throw new TypeError('grain.inPlace must be a boolean');
  }
  const out = o.inPlace === true && (src instanceof Uint8ClampedArray || src instanceof Uint8Array)
    ? src
    : new Uint8ClampedArray(src);

  if (o.enabled === false || opacity === 0) {
    return out;
  }

  const resolved = resolveValidatedGrainTiles(o.stage ?? null, seed, grainSize);
  let tileIdx = 0;
  let dx = 0;
  let dy = 0;
  if (grainFps > 0) {
    const bucketFrame = quantizeFrame(frame, fps, grainFps, grainPhase);
    const phase = Math.round(grainPhase || 0);
    const bucketIdx = grainFps < fps
      ? Math.floor((Math.max(0, Math.round(frame) - phase) * grainFps) / fps)
      : bucketFrame;
    tileIdx = ((bucketIdx % 8) + 8) % 8;
    const offsetPrng = createPrng(deriveSeed(resolved.seed, `stage_grain_offset_${bucketFrame}`));
    const maxOffset = Math.max(0, resolved.tileSize - 1);
    dx = maxOffset > 0 ? offsetPrng.int(0, maxOffset) : 0;
    dy = maxOffset > 0 ? offsetPrng.int(0, maxOffset) : 0;
  }

  const tilePixels = resolved.tiles[tileIdx].pixels;
  const ts = resolved.tileSize;
  const invOp = 1 - opacity;

  for (let y = 0; y < height; y += 1) {
    const ty = (y + dy) % ts;
    const tileRow = ty * ts;
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const tx = (x + dx) % ts;
      const gVal = tilePixels[(tileRow + tx) * 4];
      const idx = (rowOff + x) * 4;
      if (src[idx + 3] === 0) continue;
      out[idx] = Math.round(clamp(src[idx] * invOp + gVal * opacity, 0, 255));
      out[idx + 1] = Math.round(clamp(src[idx + 1] * invOp + gVal * opacity, 0, 255));
      out[idx + 2] = Math.round(clamp(src[idx + 2] * invOp + gVal * opacity, 0, 255));
      out[idx + 3] = src[idx + 3];
    }
  }

  return out;
}

/**
 * Pure Canvas2D output helper writing an RGBA framebuffer via putImageData / createImageData.
 * ZERO `ctx.filter`.
 */
export function renderToCanvasCtx(ctx, rgbaBuffer, width, height, opts = {}) {
  if (!ctx || typeof ctx.putImageData !== 'function') {
    throw new TypeError('renderToCanvasCtx requires a CanvasRenderingContext2D-like object with putImageData');
  }
  assertRgbaBuffer(rgbaBuffer, width, height, 'renderToCanvasCtx.rgbaBuffer');
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, RENDER_CTX_OPTS_KEYS, 'renderToCanvasCtx.opts');
  }
  const o = opts ?? {};
  const dx = o.x !== undefined ? assertIntRange(o.x, -100_000, 100_000, 'renderToCanvasCtx.x') : 0;
  const dy = o.y !== undefined ? assertIntRange(o.y, -100_000, 100_000, 'renderToCanvasCtx.y') : 0;

  let imgData;
  if (typeof ctx.createImageData === 'function') {
    imgData = ctx.createImageData(width, height);
    imgData.data.set(rgbaBuffer);
  } else {
    imgData = { width, height, data: new Uint8ClampedArray(rgbaBuffer) };
  }
  ctx.putImageData(imgData, dx, dy);
  return imgData;
}

/**
 * Multi-pass deterministic VFX compositor running:
 *   layer stack -> Lift/Gamma/Gain color grade -> halation -> Stage film grain.
 */
export class CompositorPipeline {
  constructor(opts = {}) {
    assertSafeObject(
      opts,
      new Set(['width', 'height', 'layers', 'colorGrade', 'halation', 'grain', 'seed', 'fps']),
      'CompositorPipeline',
    );
    this.width = assertIntRange(opts.width, 1, MAX_COMPOSITOR_DIMENSION, 'CompositorPipeline.width');
    this.height = assertIntRange(opts.height, 1, MAX_COMPOSITOR_DIMENSION, 'CompositorPipeline.height');
    this.fps = opts.fps !== undefined ? assertFiniteRange(opts.fps, 1, 240, 'CompositorPipeline.fps') : 60;
    this.seed = opts.seed !== undefined ? assertIntRange(opts.seed, 0, 0xFFFFFFFF, 'CompositorPipeline.seed') : 1337;
    if (opts.layers !== undefined && !Array.isArray(opts.layers)) {
      throw new TypeError('CompositorPipeline.layers must be an array');
    }
    this.layers = opts.layers ? opts.layers.map((layer, li) => {
      assertSafeObject(layer, LAYER_KEYS, `CompositorPipeline.layers[${li}]`);
      if (layer.enabled !== undefined && typeof layer.enabled !== 'boolean') {
        throw new TypeError(`CompositorPipeline.layers[${li}].enabled must be a boolean`);
      }
      const startFrame = layer.startFrame !== undefined
        ? assertFiniteRange(layer.startFrame, 0, 10_000_000, `CompositorPipeline.layers[${li}].startFrame`)
        : 0;
      const endFrame = layer.endFrame !== undefined
        ? (layer.endFrame === Infinity ? Infinity : assertFiniteRange(layer.endFrame, 0, 10_000_000, `CompositorPipeline.layers[${li}].endFrame`))
        : Infinity;
      if (endFrame < startFrame) {
        throw new RangeError(`CompositorPipeline.layers[${li}].endFrame (${endFrame}) must be >= startFrame (${startFrame})`);
      }
      if (layer.opacity !== undefined) {
        assertFiniteRange(layer.opacity, 0, 1, `CompositorPipeline.layers[${li}].opacity`);
      }
      const blendMode = layer.blendMode ?? 'normal';
      if (!BLEND_MODE_SET.has(blendMode)) {
        throw new RangeError(`Unknown blendMode "${blendMode}" on CompositorPipeline.layers[${li}]`);
      }
      const matteMode = layer.matteMode ?? 'none';
      if (!MATTE_MODE_SET.has(matteMode)) {
        throw new RangeError(`Unknown matteMode "${matteMode}" on CompositorPipeline.layers[${li}]`);
      }
      if (layer.premultiplied !== undefined && typeof layer.premultiplied !== 'boolean') {
        throw new TypeError(`CompositorPipeline.layers[${li}].premultiplied must be a boolean`);
      }
      if (layer.matte !== undefined && layer.matte !== null && layer.matteLayer !== undefined && layer.matteLayer !== null) {
        throw new RangeError(`CompositorPipeline.layers[${li}] cannot specify both matte and matteLayer`);
      }
      const matteSource = layer.matte ?? layer.matteLayer ?? null;
      if (matteMode !== 'none' && matteSource === null) {
        throw new RangeError(`CompositorPipeline.layers[${li}] specifies matteMode="${matteMode}" without a matte source`);
      }
      if (matteSource !== null) {
        if (matteSource instanceof RotoscopeMask) {
          // valid
        } else if (matteSource instanceof Float32Array) {
          assertFloatMatteBuffer(matteSource, this.width, this.height, `CompositorPipeline.layers[${li}].matte`);
        } else if (matteSource instanceof Uint8ClampedArray || matteSource instanceof Uint8Array) {
          assertRgbaBuffer(matteSource, this.width, this.height, `CompositorPipeline.layers[${li}].matte`);
        } else {
          throw new TypeError(`CompositorPipeline.layers[${li}].matte must be a RotoscopeMask, Float32Array, Uint8ClampedArray, or Uint8Array`);
        }
      }
      if (typeof layer.pixels !== 'function') {
        assertRgbaBuffer(layer.pixels, this.width, this.height, `CompositorPipeline.layers[${li}].pixels`);
      }
      return { ...layer };
    }) : [];
    const dummy = new Uint8ClampedArray(4);
    if (opts.colorGrade !== undefined && opts.colorGrade !== null) {
      assertSafeObject(opts.colorGrade, GRADE_KEYS, 'CompositorPipeline.colorGrade');
      gradeBufferLiftGammaGain(dummy, 1, 1, { ...opts.colorGrade, enabled: true });
      this.colorGrade = {
        ...opts.colorGrade,
        ...(Array.isArray(opts.colorGrade.lift) ? { lift: opts.colorGrade.lift.slice() } : {}),
        ...(Array.isArray(opts.colorGrade.gamma) ? { gamma: opts.colorGrade.gamma.slice() } : {}),
        ...(Array.isArray(opts.colorGrade.gain) ? { gain: opts.colorGrade.gain.slice() } : {}),
      };
    } else {
      this.colorGrade = null;
    }
    if (opts.halation !== undefined && opts.halation !== null) {
      assertSafeObject(opts.halation, HALATION_KEYS, 'CompositorPipeline.halation');
      applyHalationPass(dummy, 1, 1, { ...opts.halation, enabled: false });
      this.halation = {
        ...opts.halation,
        ...(Array.isArray(opts.halation.tint) ? { tint: opts.halation.tint.slice() } : {}),
      };
    } else {
      this.halation = null;
    }
    if (opts.grain !== undefined && opts.grain !== null) {
      assertSafeObject(opts.grain, GRAIN_KEYS, 'CompositorPipeline.grain');
      if (opts.grain.stage !== undefined && opts.grain.stage !== null) {
        if (typeof opts.grain.stage !== 'object' || Array.isArray(opts.grain.stage) || ArrayBuffer.isView(opts.grain.stage)) {
          throw new TypeError('CompositorPipeline.grain.stage must be a Stage-like object');
        }
        resolveValidatedGrainTiles(
          opts.grain.stage,
          opts.grain.seed ?? this.seed,
          opts.grain.grainSize ?? DEFAULT_GRAIN_CONFIG.grainSize,
        );
      }
      applyFilmGrainFromStage(dummy, 1, 1, 0, this.fps, { ...opts.grain, enabled: false });
      this.grain = { ...opts.grain };
    } else {
      this.grain = null;
    }
  }

  evaluate(frame = 0, opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, EVALUATE_OPTS_KEYS, 'CompositorPipeline.evaluate.opts');
    }
    const o = opts ?? {};
    if (o.basePremultiplied !== undefined && typeof o.basePremultiplied !== 'boolean') {
      throw new TypeError('CompositorPipeline.evaluate.basePremultiplied must be a boolean');
    }
    const f = assertFiniteRange(frame, 0, 10_000_000, 'CompositorPipeline.evaluate.frame');
    let buffer = compositeRgbaLayers(this.width, this.height, this.layers, {
      frame: f,
      baseBuffer: o.baseBuffer ?? null,
      basePremultiplied: o.basePremultiplied === true,
      outPremultiplied: false,
    });

    if (this.colorGrade && this.colorGrade.enabled !== false) {
      buffer = gradeBufferLiftGammaGain(buffer, this.width, this.height, this.colorGrade);
    }
    if (this.halation && this.halation.enabled === true) {
      buffer = applyHalationPass(buffer, this.width, this.height, { ...this.halation, inPlace: true });
    }
    if (this.grain && this.grain.enabled === true) {
      buffer = applyFilmGrainFromStage(buffer, this.width, this.height, f, this.fps, {
        ...this.grain,
        seed: this.grain.seed ?? this.seed,
        stage: o.stage ?? this.grain.stage ?? null,
        inPlace: true,
      });
    }
    return buffer;
  }

  renderToCanvasCtx(ctx, frame = 0, opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, RENDER_METHOD_OPTS_KEYS, 'CompositorPipeline.renderToCanvasCtx.opts');
    }
    const o = opts ?? {};
    const evalOpts = {};
    if (o.baseBuffer !== undefined) evalOpts.baseBuffer = o.baseBuffer;
    if (o.basePremultiplied !== undefined) evalOpts.basePremultiplied = o.basePremultiplied;
    if (o.stage !== undefined) evalOpts.stage = o.stage;
    const buffer = this.evaluate(frame, evalOpts);
    return renderToCanvasCtx(ctx, buffer, this.width, this.height, {
      x: o.x ?? 0,
      y: o.y ?? 0,
    });
  }
}

export default {
  COMPOSITOR_BLEND_MODES,
  MATTE_MODES,
  MASK_FILL_RULES,
  GARBAGE_MASK_MODES,
  MAX_COMPOSITOR_DIMENSION,
  MAX_BLUR_RADIUS,
  MAX_BLUR_PASSES,
  MAX_MASK_POINTS,
  MAX_MASK_KEYFRAMES,
  MAX_GARBAGE_MASK_DEPTH,
  DEFAULT_COLOR_GRADE,
  DEFAULT_HALATION_CONFIG,
  DEFAULT_GRAIN_CONFIG,
  boxBlurAlphaFloat32,
  boxBlurRgbaUint8,
  rasterizeMaskContour,
  RotoscopeMask,
  compositeRgbaLayers,
  compositeFrameBuffer,
  gradeBufferLiftGammaGain,
  applyHalationPass,
  applyFilmGrainFromStage,
  renderToCanvasCtx,
  CompositorPipeline,
};

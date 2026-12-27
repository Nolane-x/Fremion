/**
 * Fremion — Planar Tracker, Hartley-Normalized DLT Homography, Projective Quad Warp
 * & Match-Move Export to `fremion.camera/v1` (`W13-M6` / `ADR-072`, Pillar 5)
 *
 * 100% browser-safe pure JS ESM:
 * - ZERO `node:*`, `src/render/*`, or `src/studio/*` imports.
 * - ZERO `ctx.filter` anywhere.
 * - Integer-frame deterministic; zero unseeded RNG or wall-clock timers.
 * - `exportMatchMoveToCameraSidecar()` emits strictly validated `fremion.camera/v1`
 *   documents matching shipped `src/studio/w12/sidecars/camera-sidecar.js` verbatim.
 */

import { clamp, lerp } from '../core/easing.js';
import { createPrng } from '../core/prng.js';

// Exact shipped bounds from `src/studio/w12/sidecars/camera-sidecar.js` (no src/studio/* import here).
const CAMERA_SCHEMA = 'fremion.camera/v1';
const ALLOWED_PROJECTIONS = new Set(['2d', 'perspective3d', 'orthographic3d']);
const ALLOWED_ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1', '4:5', '2.39:1']);
const ALLOWED_CONTROL_MODES = new Set(['orbit', 'position']);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 20;
const FOCAL_MIN_MM = 12;
const FOCAL_MAX_MM = 300;
const FOV_MIN_DEG = 5;
const FOV_MAX_DEG = 160;
const NEAR_MIN = 0.01;
const NEAR_MAX = 1000;
const FAR_MAX = 100000;
const MAX_KEYFRAMES_PER_CAMERA = 512;
const MAX_FRAME_DIM = 4096;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const POINT_2D_KEYS = new Set(['x', 'y']);
const FRAME_INPUT_KEYS = new Set(['data', 'width', 'height']);
const TRACK_POINT_OPTS_KEYS = new Set(['levels', 'halfWin', 'searchRadius', 'minScore', 'width', 'height']);
const RANSAC_OPTS_KEYS = new Set(['iterations', 'reprojThresholdPx', 'seed']);
const TRACK_QUAD_OPTS_KEYS = new Set([
  'gridSize',
  'levels',
  'halfWin',
  'searchRadius',
  'minScore',
  'useRansac',
  'seed',
  'reprojThresholdPx',
  'width',
  'height',
]);
const WARP_IMAGE_OPTS_KEYS = new Set(['edgeMode']);
const SUBDIVIDED_QUAD_OPTS_KEYS = new Set(['subdivisions', 'edgeBleedPx']);
const WARP_CANVAS_OPTS_KEYS = new Set(['srcWidth', 'srcHeight', 'subdivisions', 'edgeBleedPx']);
const TRACK_RESULT_FRAME_KEYS = new Set(['frame', 'quad', 'homography', 'inlierCount', 'reprojectionError', 'valid', 'ambiguous']);

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function roundNum(val, digits = 6) {
  const f = 10 ** digits;
  return normZero(Math.round(val * f) / f);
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

function assertFinite(val, label, min = -Infinity, max = Infinity) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  if (val < min || val > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function assertInt(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function assertPoint2D(raw, label) {
  if (Array.isArray(raw)) {
    if (raw.length !== 2) {
      throw new TypeError(`${label} array must have length 2`);
    }
    return {
      x: assertFinite(raw[0], `${label}[0]`),
      y: assertFinite(raw[1], `${label}[1]`),
    };
  }
  assertSafeObject(raw, POINT_2D_KEYS, label);
  return {
    x: assertFinite(raw.x, `${label}.x`),
    y: assertFinite(raw.y, `${label}.y`),
  };
}

function assertHomography(H, label = 'H') {
  if ((!Array.isArray(H) && !(H instanceof Float64Array) && !(H instanceof Float32Array)) || H.length !== 9) {
    throw new TypeError(`${label} must be a 9-element row-major 3x3 matrix`);
  }
  const out = new Array(9);
  for (let i = 0; i < 9; i += 1) {
    out[i] = assertFinite(H[i], `${label}[${i}]`);
  }
  return out;
}

function assertSafeId(raw, label) {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string identifier`);
  }
  const id = nfc(raw).trim();
  if (!SAFE_ID_RE.test(id) || FORBIDDEN_KEYS.has(id)) {
    throw new RangeError(`Invalid identifier "${id}" in ${label}`);
  }
  return id;
}

function mat3Mul(A, B) {
  const C = new Array(9);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      C[r * 3 + c] =
        A[r * 3 + 0] * B[0 * 3 + c]
        + A[r * 3 + 1] * B[1 * 3 + c]
        + A[r * 3 + 2] * B[2 * 3 + c];
    }
  }
  return C;
}

function mat3MulVec3(M, v) {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
  ];
}

function mat3Transpose(M) {
  return [
    M[0], M[3], M[6],
    M[1], M[4], M[7],
    M[2], M[5], M[8],
  ];
}

function vec3Cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vec3Dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vec3Normalize(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len <= 1e-12) return [0, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Convert an RGBA (`width*height*4`) or grayscale (`width*height`) typed array into
 * normalized Float32Array grayscale luminance (ITU-R BT.709 for RGBA).
 */
export function toGrayscaleFloat32(buf, width, height) {
  assertInt(width, 2, MAX_FRAME_DIM, 'toGrayscaleFloat32.width');
  assertInt(height, 2, MAX_FRAME_DIM, 'toGrayscaleFloat32.height');
  if (!(buf instanceof Uint8ClampedArray) && !(buf instanceof Uint8Array) && !(buf instanceof Float32Array)) {
    throw new TypeError('toGrayscaleFloat32 requires Uint8ClampedArray, Uint8Array, or Float32Array');
  }
  const pixelCount = width * height;
  if (buf.length === pixelCount) {
    const out = new Float32Array(pixelCount);
    const scale = buf instanceof Float32Array ? 1 : (1 / 255);
    for (let i = 0; i < pixelCount; i += 1) {
      const v = buf[i];
      if (!Number.isFinite(v)) {
        throw new RangeError(`toGrayscaleFloat32 encountered non-finite pixel at index ${i}`);
      }
      out[i] = v * scale;
    }
    return out;
  }
  if (buf.length === pixelCount * 4) {
    const out = new Float32Array(pixelCount);
    const scale = buf instanceof Float32Array ? 1 : (1 / 255);
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      const r = buf[idx];
      const g = buf[idx + 1];
      const b = buf[idx + 2];
      const aRaw = buf[idx + 3];
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(aRaw)) {
        throw new RangeError(`toGrayscaleFloat32 encountered non-finite RGBA pixel at ${i}`);
      }
      const a = clamp(aRaw * scale, 0, 1);
      out[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) * scale * a;
    }
    return out;
  }
  throw new RangeError(
    `Buffer length (${buf.length}) matches neither grayscale (${pixelCount}) nor RGBA (${pixelCount * 4}) for ${width}x${height}`,
  );
}

/**
 * Deterministic 2x box-downsampled grayscale image pyramid.
 */
export function buildGrayscalePyramid(imageBuf, width, height, levels = 3) {
  assertInt(levels, 1, 6, 'buildGrayscalePyramid.levels');
  const base = toGrayscaleFloat32(imageBuf, width, height);
  const pyramid = [{ data: base, width, height, scale: 1 }];
  let curr = base;
  let cw = width;
  let ch = height;
  let scale = 1;

  for (let lv = 1; lv < levels; lv += 1) {
    const nw = Math.floor(cw / 2);
    const nh = Math.floor(ch / 2);
    if (nw < 8 || nh < 8) break;
    const next = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y += 1) {
      const r0 = (y * 2) * cw;
      const r1 = r0 + cw;
      for (let x = 0; x < nw; x += 1) {
        const x0 = x * 2;
        next[y * nw + x] = 0.25 * (curr[r0 + x0] + curr[r0 + x0 + 1] + curr[r1 + x0] + curr[r1 + x0 + 1]);
      }
    }
    scale *= 0.5;
    pyramid.push({ data: next, width: nw, height: nh, scale });
    curr = next;
    cw = nw;
    ch = nh;
  }

  return pyramid;
}

function sampleGrayBilinear(data, width, height, x, y) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const cx0 = clamp(x0, 0, width - 1);
  const cx1 = clamp(x0 + 1, 0, width - 1);
  const cy0 = clamp(y0, 0, height - 1);
  const cy1 = clamp(y0 + 1, 0, height - 1);
  const v00 = data[cy0 * width + cx0];
  const v10 = data[cy0 * width + cx1];
  const v01 = data[cy1 * width + cx0];
  const v11 = data[cy1 * width + cx1];
  return lerp(lerp(v00, v10, fx), lerp(v01, v11, fx), fy);
}

/**
 * Exact zero-mean Normalized Cross-Correlation (NCC) between two grayscale patches.
 * Zero-variance flat patches return `{ score: 0, valid: false }` without `NaN`.
 */
export function computeNccScore(tplGray, tplW, tplH, tx, ty, srcGray, srcW, srcH, sx, sy, halfWin = 6) {
  assertInt(tplW, 2, MAX_FRAME_DIM, 'tplW');
  assertInt(tplH, 2, MAX_FRAME_DIM, 'tplH');
  assertInt(srcW, 2, MAX_FRAME_DIM, 'srcW');
  assertInt(srcH, 2, MAX_FRAME_DIM, 'srcH');
  assertInt(halfWin, 1, 64, 'halfWin');
  if (!(tplGray instanceof Float32Array) && !(tplGray instanceof Uint8ClampedArray) && !(tplGray instanceof Uint8Array)) {
    throw new TypeError('computeNccScore.tplGray must be Float32Array, Uint8ClampedArray, or Uint8Array');
  }
  if (!(srcGray instanceof Float32Array) && !(srcGray instanceof Uint8ClampedArray) && !(srcGray instanceof Uint8Array)) {
    throw new TypeError('computeNccScore.srcGray must be Float32Array, Uint8ClampedArray, or Uint8Array');
  }
  if (tplGray.length !== tplW * tplH) {
    throw new RangeError(`computeNccScore.tplGray length (${tplGray.length}) does not match ${tplW}x${tplH}`);
  }
  if (srcGray.length !== srcW * srcH) {
    throw new RangeError(`computeNccScore.srcGray length (${srcGray.length}) does not match ${srcW}x${srcH}`);
  }
  if (
    tx - halfWin < 0 || tx + halfWin > tplW - 1
    || ty - halfWin < 0 || ty + halfWin > tplH - 1
    || sx - halfWin < 0 || sx + halfWin > srcW - 1
    || sy - halfWin < 0 || sy + halfWin > srcH - 1
  ) {
    return { score: 0, valid: false, templateVar: 0, searchVar: 0 };
  }

  const side = 2 * halfWin + 1;
  const count = side * side;
  const tplSamples = new Float64Array(count);
  const srcSamples = new Float64Array(count);
  let meanT = 0;
  let meanS = 0;
  let k = 0;

  for (let dy = -halfWin; dy <= halfWin; dy += 1) {
    for (let dx = -halfWin; dx <= halfWin; dx += 1) {
      const vt = sampleGrayBilinear(tplGray, tplW, tplH, tx + dx, ty + dy);
      const vs = sampleGrayBilinear(srcGray, srcW, srcH, sx + dx, sy + dy);
      if (!Number.isFinite(vt) || !Number.isFinite(vs)) {
        throw new RangeError('computeNccScore encountered non-finite sampled pixel');
      }
      tplSamples[k] = vt;
      srcSamples[k] = vs;
      meanT += vt;
      meanS += vs;
      k += 1;
    }
  }
  meanT /= count;
  meanS /= count;

  let varT = 0;
  let varS = 0;
  let cov = 0;
  for (let i = 0; i < count; i += 1) {
    const dt = tplSamples[i] - meanT;
    const ds = srcSamples[i] - meanS;
    varT += dt * dt;
    varS += ds * ds;
    cov += dt * ds;
  }

  const denom = Math.sqrt(varT * varS);
  if (!Number.isFinite(denom) || varT <= 1e-10 || varS <= 1e-10 || denom <= 1e-12) {
    return { score: 0, valid: false, templateVar: normZero(varT), searchVar: normZero(varS) };
  }
  const score = clamp(cov / denom, -1, 1);
  return {
    score: normZero(score),
    valid: true,
    templateVar: normZero(varT),
    searchVar: normZero(varS),
  };
}

function parabolicSubpixelOffset(vNeg, vZero, vPos) {
  const denom = vNeg - 2 * vZero + vPos;
  if (!Number.isFinite(denom) || Math.abs(denom) <= 1e-9) return 0;
  return normZero(clamp((0.5 * (vNeg - vPos)) / denom, -0.5, 0.5));
}

function normalizeFrameInput(input, fallbackW, fallbackH, label) {
  if (input && typeof input === 'object' && !ArrayBuffer.isView(input) && input.data) {
    assertSafeObject(input, FRAME_INPUT_KEYS, label);
    const w = input.width ?? fallbackW;
    const h = input.height ?? fallbackH;
    return { data: toGrayscaleFloat32(input.data, w, h), width: w, height: h };
  }
  if (ArrayBuffer.isView(input)) {
    return { data: toGrayscaleFloat32(input, fallbackW, fallbackH), width: fallbackW, height: fallbackH };
  }
  throw new TypeError(`${label} must be an image buffer or { data, width, height } object`);
}

/**
 * Coarse-to-fine multi-scale NCC pyramid tracker with parabolic sub-pixel peak refinement.
 *
 * Note on periodic textures: strictly repeating patterns (e.g. regular checkerboards or
 * sine gratings) can yield competing near-identical NCC peaks; when a distinct secondary
 * local maximum >= 3px from the primary peak achieves >= 98% of the best score, the
 * returned object sets `ambiguous: true` as a diagnostic hint.
 */
export function trackFeaturePoint(prevImg, nextImg, point, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, TRACK_POINT_OPTS_KEYS, 'trackFeaturePoint.opts');
  }
  const o = opts ?? {};
  const levels = o.levels !== undefined ? assertInt(o.levels, 1, 6, 'trackFeaturePoint.levels') : 3;
  const halfWin = o.halfWin !== undefined ? assertInt(o.halfWin, 1, 32, 'trackFeaturePoint.halfWin') : 6;
  const searchRadius = o.searchRadius !== undefined ? assertInt(o.searchRadius, 1, 64, 'trackFeaturePoint.searchRadius') : 8;
  const minScore = o.minScore !== undefined ? assertFinite(o.minScore, 'trackFeaturePoint.minScore', -1, 1) : 0.5;

  const p0 = assertPoint2D(point, 'trackFeaturePoint.point');
  const prev = normalizeFrameInput(prevImg, o.width, o.height, 'trackFeaturePoint.prevImg');
  const next = normalizeFrameInput(nextImg, prev.width, prev.height, 'trackFeaturePoint.nextImg');
  if (prev.width !== next.width || prev.height !== next.height) {
    throw new RangeError(
      `Frame size mismatch: prev=${prev.width}x${prev.height}, next=${next.width}x${next.height}`,
    );
  }

  const pyrPrev = buildGrayscalePyramid(prev.data, prev.width, prev.height, levels);
  const pyrNext = buildGrayscalePyramid(next.data, next.width, next.height, levels);
  const lvCount = Math.min(pyrPrev.length, pyrNext.length);

  let guessX = p0.x * pyrPrev[lvCount - 1].scale;
  let guessY = p0.y * pyrPrev[lvCount - 1].scale;
  let bestScore = 0;
  let valid = false;
  let ambiguous = false;

  for (let lv = lvCount - 1; lv >= 0; lv -= 1) {
    const tLvl = pyrPrev[lv];
    const sLvl = pyrNext[lv];
    const tx = p0.x * tLvl.scale;
    const ty = p0.y * tLvl.scale;
    const hw = Math.max(2, Math.min(halfWin, Math.floor(Math.min(tLvl.width, tLvl.height) / 4) - 1));
    const rad = lv === lvCount - 1 ? searchRadius : Math.max(2, Math.min(searchRadius, 3));

    const cx = Math.round(guessX);
    const cy = Math.round(guessY);

    let levelBestScore = -Infinity;
    let bestDx = 0;
    let bestDy = 0;
    let anyValid = false;
    const side = 2 * rad + 1;
    const scoreGrid = new Float64Array(side * side);
    const validGrid = new Uint8Array(side * side);

    for (let dy = -rad; dy <= rad; dy += 1) {
      for (let dx = -rad; dx <= rad; dx += 1) {
        const res = computeNccScore(
          tLvl.data, tLvl.width, tLvl.height, tx, ty,
          sLvl.data, sLvl.width, sLvl.height, cx + dx, cy + dy,
          hw,
        );
        const gi = (dy + rad) * side + (dx + rad);
        scoreGrid[gi] = res.score;
        validGrid[gi] = res.valid ? 1 : 0;
        if (!res.valid) continue;
        anyValid = true;
        if (res.score > levelBestScore) {
          levelBestScore = res.score;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    if (!anyValid) {
      if (lv > 0) {
        // Coarse pyramid level clipped near image border; fall back to unshifted finer level.
        guessX = p0.x * pyrPrev[lv - 1].scale;
        guessY = p0.y * pyrPrev[lv - 1].scale;
        continue;
      }
      return {
        x: normZero(p0.x),
        y: normZero(p0.y),
        dx: 0,
        dy: 0,
        score: 0,
        valid: false,
        ambiguous: false,
      };
    }

    if (lv === 0 && levelBestScore >= minScore) {
      // Detect competing distinct local peaks (>= 3px away) indicative of periodic textures.
      ambiguous = false;
      for (let dy = -rad + 1; dy <= rad - 1 && !ambiguous; dy += 1) {
        for (let dx = -rad + 1; dx <= rad - 1; dx += 1) {
          if (Math.max(Math.abs(dx - bestDx), Math.abs(dy - bestDy)) < 3) continue;
          const ci = (dy + rad) * side + (dx + rad);
          if (!validGrid[ci]) continue;
          const cs = scoreGrid[ci];
          if (cs < levelBestScore * 0.98) continue;
          let isLocalMax = true;
          for (let oy = -1; oy <= 1 && isLocalMax; oy += 1) {
            for (let ox = -1; ox <= 1; ox += 1) {
              if (ox === 0 && oy === 0) continue;
              const ni = (dy + oy + rad) * side + (dx + ox + rad);
              if (validGrid[ni] && scoreGrid[ni] > cs) {
                isLocalMax = false;
                break;
              }
            }
          }
          if (isLocalMax) {
            ambiguous = true;
            break;
          }
        }
      }
    }

    let subX = 0;
    let subY = 0;
    const canX = bestDx > -rad && bestDx < rad;
    const canY = bestDy > -rad && bestDy < rad;
    const idxAt = (ox, oy) => (bestDy + oy + rad) * side + (bestDx + ox + rad);
    let used2d = false;
    if (canX && canY) {
      const i00 = idxAt(-1, -1); const i10 = idxAt(0, -1); const i20 = idxAt(1, -1);
      const i01 = idxAt(-1, 0);  const i11 = idxAt(0, 0);  const i21 = idxAt(1, 0);
      const i02 = idxAt(-1, 1);  const i12 = idxAt(0, 1);  const i22 = idxAt(1, 1);
      if (
        validGrid[i00] && validGrid[i10] && validGrid[i20]
        && validGrid[i01] && validGrid[i11] && validGrid[i21]
        && validGrid[i02] && validGrid[i12] && validGrid[i22]
      ) {
        const gx = 0.5 * (scoreGrid[i21] - scoreGrid[i01]);
        const gy = 0.5 * (scoreGrid[i12] - scoreGrid[i10]);
        const hxx = scoreGrid[i21] - 2 * scoreGrid[i11] + scoreGrid[i01];
        const hyy = scoreGrid[i12] - 2 * scoreGrid[i11] + scoreGrid[i10];
        const hxy = 0.25 * (scoreGrid[i22] - scoreGrid[i20] - scoreGrid[i02] + scoreGrid[i00]);
        const det = hxx * hyy - hxy * hxy;
        if (hxx < -1e-9 && hyy < -1e-9 && det > 1e-12) {
          subX = normZero(clamp(-(hyy * gx - hxy * gy) / det, -0.5, 0.5));
          subY = normZero(clamp(-(-hxy * gx + hxx * gy) / det, -0.5, 0.5));
          used2d = true;
        }
      }
    }
    if (!used2d) {
      if (canX) {
        const iL = idxAt(-1, 0);
        const iC = idxAt(0, 0);
        const iR = idxAt(1, 0);
        if (validGrid[iL] && validGrid[iC] && validGrid[iR]) {
          subX = parabolicSubpixelOffset(scoreGrid[iL], scoreGrid[iC], scoreGrid[iR]);
        }
      }
      if (canY) {
        const iU = idxAt(0, -1);
        const iC = idxAt(0, 0);
        const iD = idxAt(0, 1);
        if (validGrid[iU] && validGrid[iC] && validGrid[iD]) {
          subY = parabolicSubpixelOffset(scoreGrid[iU], scoreGrid[iC], scoreGrid[iD]);
        }
      }
    }

    const foundX = cx + bestDx + subX;
    const foundY = cy + bestDy + subY;
    bestScore = levelBestScore;
    valid = levelBestScore >= minScore;

    if (lv > 0) {
      guessX = foundX * 2;
      guessY = foundY * 2;
    } else {
      guessX = foundX;
      guessY = foundY;
    }
  }

  if (!valid || !Number.isFinite(guessX) || !Number.isFinite(guessY)) {
    return {
      x: normZero(p0.x),
      y: normZero(p0.y),
      dx: 0,
      dy: 0,
      score: normZero(clamp(bestScore, -1, 1)),
      valid: false,
      ambiguous: false,
    };
  }

  return {
    x: normZero(guessX),
    y: normZero(guessY),
    dx: normZero(guessX - p0.x),
    dy: normZero(guessY - p0.y),
    score: normZero(clamp(bestScore, -1, 1)),
    valid: true,
    ambiguous,
  };
}

/**
 * Hartley isotropic 2D point normalization (centroid to origin, mean radius = sqrt(2)).
 */
export function normalizePointsHartley2D(pts) {
  if (!Array.isArray(pts) || pts.length < 4) {
    throw new RangeError('normalizePointsHartley2D requires at least 4 points');
  }
  const clean = pts.map((p, i) => assertPoint2D(p, `pts[${i}]`));
  let mx = 0;
  let my = 0;
  for (let i = 0; i < clean.length; i += 1) {
    mx += clean[i].x;
    my += clean[i].y;
  }
  mx /= clean.length;
  my /= clean.length;

  let meanDist = 0;
  for (let i = 0; i < clean.length; i += 1) {
    meanDist += Math.hypot(clean[i].x - mx, clean[i].y - my);
  }
  meanDist /= clean.length;
  if (!Number.isFinite(meanDist) || meanDist <= 1e-12) {
    throw new RangeError('Degenerate coincident point configuration in normalizePointsHartley2D');
  }

  const s = Math.SQRT2 / meanDist;
  const T = [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
  const Tinv = [1 / s, 0, mx, 0, 1 / s, my, 0, 0, 1];
  const points = clean.map((p) => ({
    x: (p.x - mx) * s,
    y: (p.y - my) * s,
  }));
  return { points, T, Tinv };
}

/**
 * Pure-JS deterministic symmetric 9x9 Jacobi eigensolver returning eigenvalues
 * sorted ascending and corresponding column eigenvectors.
 */
function jacobiEigenSymmetric9x9(ata, maxSweeps = 250) {
  const n = 9;
  const A = new Float64Array(ata);
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) V[i * n + i] = 1;

  let maxDiag = 0;
  for (let i = 0; i < n; i += 1) {
    const v = Math.abs(A[i * n + i]);
    if (v > maxDiag) maxDiag = v;
  }
  const eps = Math.max(1, maxDiag) * 1e-15;

  for (let iter = 0; iter < maxSweeps * 36; iter += 1) {
    let p = 0;
    let q = 1;
    let maxOff = 0;
    for (let i = 0; i < n - 1; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const val = Math.abs(A[i * n + j]);
        if (val > maxOff) {
          maxOff = val;
          p = i;
          q = j;
        }
      }
    }
    if (maxOff <= eps) break;

    const app = A[p * n + p];
    const aqq = A[q * n + q];
    const apq = A[p * n + q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0
      ? 1 / (tau + Math.sqrt(1 + tau * tau))
      : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;

    for (let r = 0; r < n; r += 1) {
      if (r === p || r === q) continue;
      const arp = A[r * n + p];
      const arq = A[r * n + q];
      const np = c * arp - s * arq;
      const nq = s * arp + c * arq;
      A[r * n + p] = np;
      A[p * n + r] = np;
      A[r * n + q] = nq;
      A[q * n + r] = nq;
    }

    A[p * n + p] = app - t * apq;
    A[q * n + q] = aqq + t * apq;
    A[p * n + q] = 0;
    A[q * n + p] = 0;

    for (let r = 0; r < n; r += 1) {
      const vrp = V[r * n + p];
      const vrq = V[r * n + q];
      V[r * n + p] = c * vrp - s * vrq;
      V[r * n + q] = s * vrp + c * vrq;
    }
  }

  const order = Array.from({ length: n }, (_, i) => i)
    .sort((i, j) => (A[i * n + i] - A[j * n + j]) || (i - j));

  const eigenvalues = order.map((idx) => A[idx * n + idx]);
  const eigenvectors = order.map((idx) => {
    const col = new Array(n);
    for (let r = 0; r < n; r += 1) col[r] = V[r * n + idx];
    return col;
  });

  return { eigenvalues, eigenvectors };
}

function homographyDet(H) {
  return (
    H[0] * (H[4] * H[8] - H[5] * H[7])
    - H[1] * (H[3] * H[8] - H[5] * H[6])
    + H[2] * (H[3] * H[7] - H[4] * H[6])
  );
}

/**
 * Verify that 4 ordered corners form a strictly convex, non-degenerate quadrilateral
 * (all 4 cyclic edge cross products share the same strict sign with |cross| > 1e-6).
 */
export function isStrictlyConvexQuad(quad) {
  if (!Array.isArray(quad) || quad.length !== 4) return false;
  let pts;
  try {
    pts = quad.map((p, i) => assertPoint2D(p, `quad[${i}]`));
  } catch {
    return false;
  }
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (!Number.isFinite(cross) || Math.abs(cross) <= 1e-6) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function quadSignedArea(quad) {
  let sum = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return 0.5 * sum;
}

/**
 * Exact cofactor/adjugate inverse of a 3x3 homography matrix (scale-relative singularity check).
 */
export function invertHomography3x3(H) {
  const m = assertHomography(H, 'invertHomography3x3.H');
  const fNorm = Math.hypot(...m);
  if (!Number.isFinite(fNorm) || fNorm <= 1e-12) {
    throw new RangeError('Homography matrix is zero / singular');
  }
  const mNorm = m.map((v) => v / fNorm);
  const detNorm = homographyDet(mNorm);
  if (!Number.isFinite(detNorm) || Math.abs(detNorm) <= 1e-12) {
    throw new RangeError(`Homography matrix is singular (normalized det=${detNorm})`);
  }
  const s = 1 / (detNorm * fNorm);
  return [
    normZero((mNorm[4] * mNorm[8] - mNorm[5] * mNorm[7]) * s),
    normZero((mNorm[2] * mNorm[7] - mNorm[1] * mNorm[8]) * s),
    normZero((mNorm[1] * mNorm[5] - mNorm[2] * mNorm[4]) * s),
    normZero((mNorm[5] * mNorm[6] - mNorm[3] * mNorm[8]) * s),
    normZero((mNorm[0] * mNorm[8] - mNorm[2] * mNorm[6]) * s),
    normZero((mNorm[2] * mNorm[3] - mNorm[0] * mNorm[5]) * s),
    normZero((mNorm[3] * mNorm[7] - mNorm[4] * mNorm[6]) * s),
    normZero((mNorm[1] * mNorm[6] - mNorm[0] * mNorm[7]) * s),
    normZero((mNorm[0] * mNorm[4] - mNorm[1] * mNorm[3]) * s),
  ];
}

/**
 * Project a 2D point through a row-major 3x3 homography matrix.
 */
export function projectPointHomography(H, pt) {
  const m = assertHomography(H, 'projectPointHomography.H');
  const p = assertPoint2D(pt, 'projectPointHomography.pt');
  const w = m[6] * p.x + m[7] * p.y + m[8];
  if (!Number.isFinite(w) || Math.abs(w) <= 1e-12) {
    throw new RangeError(`Homography projection denominator near zero (w=${w})`);
  }
  return {
    x: normZero((m[0] * p.x + m[1] * p.y + m[2]) / w),
    y: normZero((m[3] * p.x + m[4] * p.y + m[5]) / w),
  };
}

/**
 * Solve exact 3x3 planar homography `dst ~ H * src` via Hartley-normalized DLT
 * and deterministic 9x9 Jacobi symmetric eigensolve on `A^T A`.
 * Throws loudly on collinear / degenerate / rank < 8 point configurations.
 */
export function solveHomographyDLT(srcPts, dstPts) {
  if (!Array.isArray(srcPts) || !Array.isArray(dstPts)) {
    throw new TypeError('solveHomographyDLT requires srcPts and dstPts arrays');
  }
  if (srcPts.length < 4 || srcPts.length !== dstPts.length) {
    throw new RangeError(`solveHomographyDLT requires matching arrays with >= 4 points (got ${srcPts.length}, ${dstPts.length})`);
  }

  const nSrc = normalizePointsHartley2D(srcPts);
  const nDst = normalizePointsHartley2D(dstPts);
  const ata = new Float64Array(81);
  const row1 = new Float64Array(9);
  const row2 = new Float64Array(9);

  for (let i = 0; i < nSrc.points.length; i += 1) {
    const x = nSrc.points[i].x;
    const y = nSrc.points[i].y;
    const u = nDst.points[i].x;
    const v = nDst.points[i].y;

    row1[0] = -x; row1[1] = -y; row1[2] = -1;
    row1[3] = 0; row1[4] = 0; row1[5] = 0;
    row1[6] = u * x; row1[7] = u * y; row1[8] = u;

    row2[0] = 0; row2[1] = 0; row2[2] = 0;
    row2[3] = -x; row2[4] = -y; row2[5] = -1;
    row2[6] = v * x; row2[7] = v * y; row2[8] = v;

    for (let r = 0; r < 9; r += 1) {
      const a1 = row1[r];
      const a2 = row2[r];
      for (let c = r; c < 9; c += 1) {
        ata[r * 9 + c] += a1 * row1[c] + a2 * row2[c];
      }
    }
  }
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < r; c += 1) {
      ata[r * 9 + c] = ata[c * 9 + r];
    }
  }

  const { eigenvalues, eigenvectors } = jacobiEigenSymmetric9x9(ata);
  const lamMax = eigenvalues[8];
  const lam1 = eigenvalues[1];
  if (!Number.isFinite(lamMax) || lamMax <= 1e-12 || !Number.isFinite(lam1) || lam1 / lamMax <= 1e-10) {
    throw new RangeError('Degenerate or collinear point configuration for homography DLT (rank < 8)');
  }

  const hNorm = eigenvectors[0];
  const detHNorm = homographyDet(hNorm);
  if (!Number.isFinite(detHNorm) || Math.abs(detHNorm) <= 1e-12) {
    throw new RangeError('Solved homography matrix is singular / degenerate');
  }
  let H = mat3Mul(mat3Mul(nDst.Tinv, hNorm), nSrc.T);
  const fNorm = Math.hypot(...H);
  if (!Number.isFinite(fNorm) || fNorm <= 1e-12) {
    throw new RangeError('Solved homography matrix is zero / degenerate');
  }

  if (Math.abs(H[8]) > 1e-12 * fNorm) {
    const inv = 1 / H[8];
    H = H.map((v) => normZero(v * inv));
  } else {
    let maxIdx = 0;
    let maxAbs = Math.abs(H[0]);
    for (let i = 1; i < 9; i += 1) {
      const a = Math.abs(H[i]);
      if (a > maxAbs) {
        maxAbs = a;
        maxIdx = i;
      }
    }
    const sign = H[maxIdx] < 0 ? -1 : 1;
    const inv = sign / fNorm;
    H = H.map((v) => normZero(v * inv));
  }

  return H;
}

function computeMeanReprojError(H, srcPts, dstPts) {
  let sum = 0;
  for (let i = 0; i < srcPts.length; i += 1) {
    const p = projectPointHomography(H, srcPts[i]);
    const d = assertPoint2D(dstPts[i], `dstPts[${i}]`);
    sum += Math.hypot(p.x - d.x, p.y - d.y);
  }
  return sum / srcPts.length;
}

/**
 * Deterministic seeded RANSAC homography estimator using Mulberry32 (`createPrng`).
 */
export function estimateHomographyRansac(srcPts, dstPts, opts = {}) {
  if (!Array.isArray(srcPts) || !Array.isArray(dstPts) || srcPts.length < 4 || srcPts.length !== dstPts.length) {
    throw new RangeError('estimateHomographyRansac requires matching arrays with >= 4 correspondences');
  }
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, RANSAC_OPTS_KEYS, 'estimateHomographyRansac.opts');
  }
  const o = opts ?? {};
  const iterations = o.iterations !== undefined ? assertInt(o.iterations, 1, 5000, 'ransac.iterations') : 120;
  const reprojThresholdPx = o.reprojThresholdPx !== undefined
    ? assertFinite(o.reprojThresholdPx, 'ransac.reprojThresholdPx', 1e-6, 500)
    : 2.5;
  const seed = o.seed !== undefined ? assertInt(o.seed, -2_147_483_648, 4_294_967_295, 'ransac.seed') : 1337;

  const src = srcPts.map((p, i) => assertPoint2D(p, `srcPts[${i}]`));
  const dst = dstPts.map((p, i) => assertPoint2D(p, `dstPts[${i}]`));
  const n = src.length;
  if (n === 4) {
    const H = solveHomographyDLT(src, dst);
    return {
      H,
      inliers: [0, 1, 2, 3],
      inlierCount: 4,
      reprojectionError: normZero(computeMeanReprojError(H, src, dst)),
      iterations: 1,
    };
  }

  const prng = createPrng(seed);
  let bestInliers = [];
  let bestSse = Infinity;
  let bestH = null;

  for (let iter = 0; iter < iterations; iter += 1) {
    const sample = [];
    const used = new Set();
    while (sample.length < 4) {
      const idx = prng.int(0, n - 1);
      if (used.has(idx)) continue;
      used.add(idx);
      sample.push(idx);
    }

    let candH;
    try {
      candH = solveHomographyDLT(
        sample.map((i) => src[i]),
        sample.map((i) => dst[i]),
      );
    } catch {
      continue;
    }

    const inliers = [];
    let sse = 0;
    for (let i = 0; i < n; i += 1) {
      try {
        const proj = projectPointHomography(candH, src[i]);
        const err = Math.hypot(proj.x - dst[i].x, proj.y - dst[i].y);
        if (err <= reprojThresholdPx) {
          inliers.push(i);
          sse += err * err;
        }
      } catch {
        // Skip points hitting vanishing line for this candidate
      }
    }

    if (
      inliers.length > bestInliers.length
      || (inliers.length === bestInliers.length && sse < bestSse)
    ) {
      bestInliers = inliers;
      bestSse = sse;
      bestH = candH;
    }
  }

  if (!bestH || bestInliers.length < 4) {
    throw new RangeError('RANSAC failed to find at least 4 consistent inliers for homography');
  }

  const refitSrc = bestInliers.map((i) => src[i]);
  const refitDst = bestInliers.map((i) => dst[i]);
  const H = solveHomographyDLT(refitSrc, refitDst);
  const reprojectionError = computeMeanReprojError(H, refitSrc, refitDst);

  return {
    H,
    inliers: bestInliers,
    inlierCount: bestInliers.length,
    reprojectionError: normZero(reprojectionError),
    iterations,
  };
}

/**
 * Track a planar quad across an ordered sequence of frames using interior NCC
 * sample grid + Hartley-normalized DLT/RANSAC homography propagation.
 *
 * Enforces strict convexity on `initialQuad` and every tracked frame quad, rejects
 * winding flips and extreme area drift (< 0.1x or > 10x) without advancing `prevH`
 * or `lastValidFrameIdx`. Note: periodic textures may trigger `ambiguous: true`
 * diagnostics when distinct competing NCC peaks are present.
 */
export function trackPlanarQuad(frames, initialQuad, opts = {}) {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new RangeError('trackPlanarQuad requires a non-empty array of frames');
  }
  if (!Array.isArray(initialQuad) || initialQuad.length !== 4) {
    throw new RangeError('trackPlanarQuad initialQuad must contain exactly 4 corner points [TL, TR, BR, BL]');
  }
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, TRACK_QUAD_OPTS_KEYS, 'trackPlanarQuad.opts');
  }
  const o = opts ?? {};
  const gridSize = o.gridSize !== undefined ? assertInt(o.gridSize, 2, 8, 'trackPlanarQuad.gridSize') : 4;
  const levels = o.levels !== undefined ? assertInt(o.levels, 1, 6, 'trackPlanarQuad.levels') : 3;
  const halfWin = o.halfWin !== undefined ? assertInt(o.halfWin, 1, 32, 'trackPlanarQuad.halfWin') : 6;
  const searchRadius = o.searchRadius !== undefined ? assertInt(o.searchRadius, 1, 64, 'trackPlanarQuad.searchRadius') : 8;
  const minScore = o.minScore !== undefined ? assertFinite(o.minScore, 'trackPlanarQuad.minScore', -1, 1) : 0.45;
  if (o.useRansac !== undefined && typeof o.useRansac !== 'boolean') {
    throw new TypeError('trackPlanarQuad.useRansac must be a boolean');
  }
  const useRansac = o.useRansac !== false;
  const seed = o.seed !== undefined ? assertInt(o.seed, -2_147_483_648, 4_294_967_295, 'trackPlanarQuad.seed') : 1337;
  const reprojThresholdPx = o.reprojThresholdPx !== undefined
    ? assertFinite(o.reprojThresholdPx, 'trackPlanarQuad.reprojThresholdPx', 1e-6, 500)
    : 2.5;

  const quad0 = initialQuad.map((p, i) => assertPoint2D(p, `initialQuad[${i}]`));
  if (!isStrictlyConvexQuad(quad0)) {
    throw new RangeError('trackPlanarQuad initialQuad must be a strictly convex non-degenerate quadrilateral');
  }
  const area0 = quadSignedArea(quad0);
  // Validate non-degenerate quad via unit-square homography solve.
  const unitCorners = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  solveHomographyDLT(unitCorners, quad0);

  const normalizedFrames = frames.map((fr, i) =>
    normalizeFrameInput(fr, o.width, o.height, `frames[${i}]`),
  );
  const w = normalizedFrames[0].width;
  const h = normalizedFrames[0].height;
  for (let i = 1; i < normalizedFrames.length; i += 1) {
    if (normalizedFrames[i].width !== w || normalizedFrames[i].height !== h) {
      throw new RangeError(`frames[${i}] size mismatch: expected ${w}x${h}`);
    }
  }

  // Generate interior bilinear grid sample points inside initial quad (margin keeps patches inside).
  const margin = clamp((halfWin + 1) / Math.max(2, Math.min(w, h)), 0.05, 0.25);
  const samplePts0 = [];
  const uvToQuad0 = solveHomographyDLT(unitCorners, quad0);
  for (let gy = 0; gy < gridSize; gy += 1) {
    const v = gridSize === 1 ? 0.5 : lerp(margin, 1 - margin, gy / (gridSize - 1));
    for (let gx = 0; gx < gridSize; gx += 1) {
      const u = gridSize === 1 ? 0.5 : lerp(margin, 1 - margin, gx / (gridSize - 1));
      samplePts0.push(projectPointHomography(uvToQuad0, { x: u, y: v }));
    }
  }

  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const results = [{
    frame: 0,
    quad: quad0.map((p) => ({ x: p.x, y: p.y })),
    homography: identity,
    inlierCount: samplePts0.length,
    reprojectionError: 0,
    valid: true,
  }];

  let prevPts = samplePts0;
  let prevH = identity;
  let lastValidFrameIdx = 0;

  for (let t = 1; t < normalizedFrames.length; t += 1) {
    const srcPts = [];
    const dstPts = [];
    let anyAmbiguous = false;
    for (let i = 0; i < prevPts.length; i += 1) {
      const tr = trackFeaturePoint(normalizedFrames[lastValidFrameIdx], normalizedFrames[t], prevPts[i], {
        levels,
        halfWin,
        searchRadius,
        minScore,
      });
      if (tr.valid) {
        srcPts.push(samplePts0[i]);
        dstPts.push({ x: tr.x, y: tr.y });
        if (tr.ambiguous) anyAmbiguous = true;
      }
    }

    if (srcPts.length < 4) {
      results.push({
        frame: t,
        quad: quad0.map((p) => projectPointHomography(prevH, p)),
        homography: prevH.slice(),
        inlierCount: srcPts.length,
        reprojectionError: 0,
        valid: false,
      });
      continue;
    }

    let solved;
    try {
      if (useRansac && srcPts.length >= 5) {
        solved = estimateHomographyRansac(srcPts, dstPts, {
          seed: seed + t * 97,
          reprojThresholdPx,
        });
      } else {
        const H = solveHomographyDLT(srcPts, dstPts);
        solved = {
          H,
          inlierCount: srcPts.length,
          reprojectionError: computeMeanReprojError(H, srcPts, dstPts),
        };
      }
    } catch (err) {
      if (err instanceof RangeError) {
        results.push({
          frame: t,
          quad: quad0.map((p) => projectPointHomography(prevH, p)),
          homography: prevH.slice(),
          inlierCount: srcPts.length,
          reprojectionError: 0,
          valid: false,
        });
        continue;
      }
      throw err;
    }

    let candQuad;
    let candPrevPts;
    try {
      candQuad = quad0.map((p) => projectPointHomography(solved.H, p));
      candPrevPts = samplePts0.map((p) => projectPointHomography(solved.H, p));
    } catch (err) {
      if (err instanceof RangeError) {
        results.push({
          frame: t,
          quad: quad0.map((p) => projectPointHomography(prevH, p)),
          homography: prevH.slice(),
          inlierCount: solved.inlierCount,
          reprojectionError: 0,
          valid: false,
        });
        continue;
      }
      throw err;
    }

    const areaT = quadSignedArea(candQuad);
    const areaRatio = Math.abs(areaT) / Math.abs(area0);
    if (
      !isStrictlyConvexQuad(candQuad)
      || Math.sign(areaT) !== Math.sign(area0)
      || !Number.isFinite(areaRatio)
      || areaRatio < 0.1
      || areaRatio > 10
    ) {
      results.push({
        frame: t,
        quad: quad0.map((p) => projectPointHomography(prevH, p)),
        homography: prevH.slice(),
        inlierCount: solved.inlierCount,
        reprojectionError: 0,
        valid: false,
      });
      continue;
    }

    prevH = solved.H;
    prevPts = candPrevPts;
    lastValidFrameIdx = t;

    results.push({
      frame: t,
      quad: candQuad,
      homography: prevH.slice(),
      inlierCount: solved.inlierCount,
      reprojectionError: normZero(solved.reprojectionError),
      valid: true,
      ...(anyAmbiguous ? { ambiguous: true } : {}),
    });
  }

  return {
    width: w,
    height: h,
    initialQuad: quad0,
    frames: results,
    homographies: results.map((r) => r.homography),
    quads: results.map((r) => r.quad),
  };
}

/**
 * Pure-JS inverse-homography bilinear RGBA image sampler.
 * `H` maps source `(sx, sy)` -> destination `(dx, dy)`.
 */
export function warpImageHomography(srcRgba, srcW, srcH, dstW, dstH, H, opts = {}) {
  assertInt(srcW, 1, MAX_FRAME_DIM, 'srcW');
  assertInt(srcH, 1, MAX_FRAME_DIM, 'srcH');
  assertInt(dstW, 1, MAX_FRAME_DIM, 'dstW');
  assertInt(dstH, 1, MAX_FRAME_DIM, 'dstH');
  if (!(srcRgba instanceof Uint8ClampedArray) && !(srcRgba instanceof Uint8Array)) {
    throw new TypeError('warpImageHomography requires Uint8ClampedArray or Uint8Array');
  }
  if (srcRgba.length !== srcW * srcH * 4) {
    throw new RangeError(`srcRgba length (${srcRgba.length}) does not match ${srcW}x${srcH}x4`);
  }
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, WARP_IMAGE_OPTS_KEYS, 'warpImageHomography.opts');
  }
  const o = opts ?? {};
  const edgeMode = o.edgeMode ?? 'transparent';
  if (edgeMode !== 'transparent' && edgeMode !== 'clamp') {
    throw new RangeError(`Invalid edgeMode "${edgeMode}"; expected 'transparent' or 'clamp'`);
  }

  let Hinv = invertHomography3x3(H);
  const invNorm = Math.hypot(...Hinv);
  if (!Number.isFinite(invNorm) || invNorm <= 0) {
    throw new RangeError('Inverted homography matrix is zero / degenerate');
  }
  Hinv = Hinv.map((v) => normZero(v / invNorm));
  // Canonicalize Hinv sign so destination center has w > 0 (fallback Hinv[8] >= 0).
  const centerW = Hinv[6] * (dstW * 0.5) + Hinv[7] * (dstH * 0.5) + Hinv[8];
  if (Math.abs(centerW) > 1e-12) {
    if (centerW < 0) Hinv = Hinv.map((v) => normZero(-v));
  } else if (Hinv[8] < 0) {
    Hinv = Hinv.map((v) => normZero(-v));
  }
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  for (let y = 0; y < dstH; y += 1) {
    for (let x = 0; x < dstW; x += 1) {
      const w = Hinv[6] * x + Hinv[7] * y + Hinv[8];
      if (!Number.isFinite(w) || w <= 1e-12) continue;
      const sx = (Hinv[0] * x + Hinv[1] * y + Hinv[2]) / w;
      const sy = (Hinv[3] * x + Hinv[4] * y + Hinv[5]) / w;

      if (edgeMode === 'transparent') {
        if (sx < 0 || sy < 0 || sx > srcW - 1 || sy > srcH - 1) continue;
      }

      const cx = clamp(sx, 0, srcW - 1);
      const cy = clamp(sy, 0, srcH - 1);
      const x0 = Math.floor(cx);
      const y0 = Math.floor(cy);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const y1 = Math.min(srcH - 1, y0 + 1);
      const fx = cx - x0;
      const fy = cy - y0;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const a00 = srcRgba[i00 + 3] * w00;
      const a10 = srcRgba[i10 + 3] * w10;
      const a01 = srcRgba[i01 + 3] * w01;
      const a11 = srcRgba[i11 + 3] * w11;
      const aSum = a00 + a10 + a01 + a11;

      const dstIdx = (y * dstW + x) * 4;
      if (aSum <= 1e-6) {
        out[dstIdx] = 0;
        out[dstIdx + 1] = 0;
        out[dstIdx + 2] = 0;
        out[dstIdx + 3] = 0;
        continue;
      }
      out[dstIdx] = Math.round(clamp((srcRgba[i00] * a00 + srcRgba[i10] * a10 + srcRgba[i01] * a01 + srcRgba[i11] * a11) / aSum, 0, 255));
      out[dstIdx + 1] = Math.round(clamp((srcRgba[i00 + 1] * a00 + srcRgba[i10 + 1] * a10 + srcRgba[i01 + 1] * a01 + srcRgba[i11 + 1] * a11) / aSum, 0, 255));
      out[dstIdx + 2] = Math.round(clamp((srcRgba[i00 + 2] * a00 + srcRgba[i10 + 2] * a10 + srcRgba[i01 + 2] * a01 + srcRgba[i11 + 2] * a11) / aSum, 0, 255));
      out[dstIdx + 3] = Math.round(clamp(aSum, 0, 255));
    }
  }

  return out;
}

function expandTriangleOutward(p0, p1, p2, bleedPx) {
  if (bleedPx <= 0) return [p0, p1, p2];
  const cx = (p0.x + p1.x + p2.x) / 3;
  const cy = (p0.y + p1.y + p2.y) / 3;
  const expand = (p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-9) return { x: p.x, y: p.y };
    return {
      x: normZero(p.x + (dx / len) * bleedPx),
      y: normZero(p.y + (dy / len) * bleedPx),
    };
  };
  return [expand(p0), expand(p1), expand(p2)];
}

/**
 * Compute subdivided projective triangle mesh (`2 * N * N` triangles) from unit UV
 * coordinates onto `dstQuad`, expanding each triangle outward by `edgeBleedPx` (default `0.5px`)
 * to prevent inter-triangle hairline seams.
 */
export function computeSubdividedQuadTriangles(dstQuad, srcW, srcH, opts = {}) {
  if (!Array.isArray(dstQuad) || dstQuad.length !== 4) {
    throw new RangeError('dstQuad must contain exactly 4 corner points [TL, TR, BR, BL]');
  }
  assertFinite(srcW, 'srcW', 1, 16384);
  assertFinite(srcH, 'srcH', 1, 16384);
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, SUBDIVIDED_QUAD_OPTS_KEYS, 'computeSubdividedQuadTriangles.opts');
  }
  const o = opts ?? {};
  const subdivisions = o.subdivisions !== undefined ? assertInt(o.subdivisions, 1, 32, 'subdivisions') : 12;
  const edgeBleedPx = o.edgeBleedPx !== undefined ? assertFinite(o.edgeBleedPx, 'edgeBleedPx', 0, 4) : 0.5;

  const q = dstQuad.map((p, i) => assertPoint2D(p, `dstQuad[${i}]`));
  if (!isStrictlyConvexQuad(q)) {
    throw new RangeError('computeSubdividedQuadTriangles dstQuad must be a strictly convex non-degenerate quadrilateral');
  }
  const H = solveHomographyDLT(
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
    q,
  );

  const gridPts = [];
  for (let iy = 0; iy <= subdivisions; iy += 1) {
    const v = iy / subdivisions;
    const row = [];
    for (let ix = 0; ix <= subdivisions; ix += 1) {
      const u = ix / subdivisions;
      const p = projectPointHomography(H, { x: u, y: v });
      row.push({ x: p.x, y: p.y, u: u * srcW, v: v * srcH });
    }
    gridPts.push(row);
  }

  const triangles = [];
  for (let iy = 0; iy < subdivisions; iy += 1) {
    for (let ix = 0; ix < subdivisions; ix += 1) {
      const a = gridPts[iy][ix];
      const b = gridPts[iy][ix + 1];
      const c = gridPts[iy + 1][ix + 1];
      const d = gridPts[iy + 1][ix];

      const t1 = expandTriangleOutward(a, b, c, edgeBleedPx);
      triangles.push({
        dst: t1,
        src: [
          { x: a.u, y: a.v },
          { x: b.u, y: b.v },
          { x: c.u, y: c.v },
        ],
      });

      const t2 = expandTriangleOutward(a, c, d, edgeBleedPx);
      triangles.push({
        dst: t2,
        src: [
          { x: a.u, y: a.v },
          { x: c.u, y: c.v },
          { x: d.u, y: d.v },
        ],
      });
    }
  }
  return { H, subdivisions, edgeBleedPx, triangles };
}

function solveAffineTriangleTransform(src, dst) {
  const [s0, s1, s2] = src;
  const [d0, d1, d2] = dst;
  const det = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y);
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) return null;
  const inv = 1 / det;
  const a = (d0.x * (s1.y - s2.y) + d1.x * (s2.y - s0.y) + d2.x * (s0.y - s1.y)) * inv;
  const c = (d0.x * (s2.x - s1.x) + d1.x * (s0.x - s2.x) + d2.x * (s1.x - s0.x)) * inv;
  const e = (d0.x * (s1.x * s2.y - s2.x * s1.y) + d1.x * (s2.x * s0.y - s0.x * s2.y) + d2.x * (s0.x * s1.y - s1.x * s0.y)) * inv;
  const b = (d0.y * (s1.y - s2.y) + d1.y * (s2.y - s0.y) + d2.y * (s0.y - s1.y)) * inv;
  const d = (d0.y * (s2.x - s1.x) + d1.y * (s0.x - s2.x) + d2.y * (s1.x - s0.x)) * inv;
  const f = (d0.y * (s1.x * s2.y - s2.x * s1.y) + d1.y * (s2.x * s0.y - s0.x * s2.y) + d2.y * (s0.x * s1.y - s1.x * s0.y)) * inv;
  return [a, b, c, d, e, f];
}

/**
 * Render an image/canvas warped onto `dstQuad` via subdivided projective triangle mesh
 * (`12x12` default, `8x8` supported) with `0.5px` outward edge bleed. ZERO `ctx.filter`.
 */
export function warpQuadProjectiveCanvas(ctx, image, dstQuad, opts = {}) {
  if (!ctx || typeof ctx.drawImage !== 'function' || typeof ctx.save !== 'function' || typeof ctx.restore !== 'function') {
    throw new TypeError('warpQuadProjectiveCanvas requires a CanvasRenderingContext2D-like object');
  }
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, WARP_CANVAS_OPTS_KEYS, 'warpQuadProjectiveCanvas.opts');
  }
  const o = opts ?? {};
  const srcW = o.srcWidth ?? image?.width ?? image?.naturalWidth;
  const srcH = o.srcHeight ?? image?.height ?? image?.naturalHeight;
  assertFinite(srcW, 'warpQuadProjectiveCanvas.srcWidth', 1, 16384);
  assertFinite(srcH, 'warpQuadProjectiveCanvas.srcHeight', 1, 16384);

  const mesh = computeSubdividedQuadTriangles(dstQuad, srcW, srcH, {
    subdivisions: o.subdivisions ?? 12,
    edgeBleedPx: o.edgeBleedPx ?? 0.5,
  });

  for (let i = 0; i < mesh.triangles.length; i += 1) {
    const tri = mesh.triangles[i];
    const xform = solveAffineTriangleTransform(tri.src, tri.dst);
    if (!xform) continue;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tri.dst[0].x, tri.dst[0].y);
    ctx.lineTo(tri.dst[1].x, tri.dst[1].y);
    ctx.lineTo(tri.dst[2].x, tri.dst[2].y);
    ctx.closePath();
    ctx.clip();
    if (typeof ctx.transform === 'function') {
      ctx.transform(xform[0], xform[1], xform[2], xform[3], xform[4], xform[5]);
    }
    ctx.drawImage(image, 0, 0, srcW, srcH);
    ctx.restore();
  }

  return mesh;
}

function posTargetToOrbit(pos3d, target3d, near) {
  const dx = pos3d[0] - target3d[0];
  const dy = pos3d[1] - target3d[1];
  const dz = pos3d[2] - target3d[2];
  const dist = Math.hypot(dx, dy, dz);
  const safeDist = clamp(dist > near + 0.05 ? dist : near + 0.5, near + 0.05, FAR_MAX);
  const horiz = Math.hypot(dx, dy);
  // Pole-safe azimuth guard when camera sits directly above/below target.
  const azimuthDeg = horiz <= 1e-12 ? 0 : roundNum(clamp((Math.atan2(dy, dx) * 180) / Math.PI, -3600, 3600), 4);
  const elevationDeg = dist <= 1e-12 ? 0 : roundNum(clamp((Math.atan2(dz, horiz) * 180) / Math.PI, -89.5, 89.5), 4);
  return {
    azimuthDeg,
    elevationDeg,
    distance: roundNum(safeDist, 4),
  };
}

/**
 * Decompose a planar homography `H` into a bounded camera pose hint compatible with
 * Fremion's Z-up / shipped `camera3d` contract.
 */
export function decomposeHomographyToCameraHint(H, intrinsics = {}) {
  const m = assertHomography(H, 'decomposeHomographyToCameraHint.H');
  if (intrinsics !== undefined && intrinsics !== null) {
    assertSafeObject(
      intrinsics,
      new Set(['width', 'height', 'fovDeg', 'focalPx', 'cx', 'cy', 'near', 'far']),
      'decomposeHomographyToCameraHint.intrinsics',
    );
  }
  const intr = intrinsics ?? {};
  const width = intr.width !== undefined ? assertFinite(intr.width, 'intrinsics.width', 1, 16384) : 1920;
  const height = intr.height !== undefined ? assertFinite(intr.height, 'intrinsics.height', 1, 16384) : 1080;
  const near = intr.near !== undefined ? assertFinite(intr.near, 'intrinsics.near', NEAR_MIN, NEAR_MAX) : 0.25;
  const far = intr.far !== undefined ? assertFinite(intr.far, 'intrinsics.far', near + 0.01, FAR_MAX) : Math.max(500, near + 1);
  const fovDeg = intr.fovDeg !== undefined
    ? assertFinite(intr.fovDeg, 'intrinsics.fovDeg', FOV_MIN_DEG, FOV_MAX_DEG)
    : 42;
  const cx = intr.cx !== undefined ? assertFinite(intr.cx, 'intrinsics.cx', -16384, 16384) : width * 0.5;
  const cy = intr.cy !== undefined ? assertFinite(intr.cy, 'intrinsics.cy', -16384, 16384) : height * 0.5;
  const focalPx = intr.focalPx !== undefined
    ? assertFinite(intr.focalPx, 'intrinsics.focalPx', 1, 100_000)
    : (height * 0.5) / Math.tan((fovDeg * Math.PI) / 360);

  // Scale-invariant Frobenius normalization & singularity check before decomposition.
  const fNorm = Math.hypot(...m);
  if (!Number.isFinite(fNorm) || fNorm <= 1e-12) {
    throw new RangeError('Homography matrix is zero / singular');
  }
  const mF = m.map((v) => v / fNorm);
  const detF = homographyDet(mF);
  if (!Number.isFinite(detF) || Math.abs(detF) <= 1e-12) {
    throw new RangeError(`Homography matrix is singular (normalized det=${detF})`);
  }

  const K = [
    focalPx, 0, cx,
    0, focalPx, cy,
    0, 0, 1,
  ];
  const Kinv = [
    1 / focalPx, 0, -cx / focalPx,
    0, 1 / focalPx, -cy / focalPx,
    0, 0, 1,
  ];

  // Canonicalize projective scale & sign using B[8] = K^-1*mF*K at (2,2) (equals t_z in camera frame)
  // when non-vanishing, else H[8], else largest-magnitude element positive.
  const wCenter = mF[6] * cx + mF[7] * cy + mF[8];
  let mCanon;
  if (Math.abs(wCenter) > 1e-12) {
    const invW = 1 / wCenter;
    mCanon = mF.map((v) => normZero(v * invW));
  } else if (Math.abs(mF[8]) > 1e-12) {
    const inv8 = 1 / mF[8];
    mCanon = mF.map((v) => normZero(v * inv8));
  } else {
    let maxIdx = 0;
    let maxAbs = Math.abs(mF[0]);
    for (let i = 1; i < 9; i += 1) {
      const a = Math.abs(mF[i]);
      if (a > maxAbs) {
        maxAbs = a;
        maxIdx = i;
      }
    }
    const s = mF[maxIdx] < 0 ? -1 : 1;
    mCanon = mF.map((v) => normZero(v * s));
  }

  const canonNorm = Math.hypot(...mCanon);
  const detCanon = homographyDet(mCanon);
  if (!Number.isFinite(detCanon) || Math.abs(detCanon) <= 1e-12 * (canonNorm ** 3)) {
    throw new RangeError(`Homography matrix is singular (det=${detCanon})`);
  }
  if (detCanon < 0) {
    throw new RangeError(`Homography matrix is orientation-reversing / reflection (det=${detCanon})`);
  }

  const B = mat3Mul(mat3Mul(Kinv, mCanon), K);
  let b1 = [B[0], B[3], B[6]];
  let b2 = [B[1], B[4], B[7]];
  let b3 = [B[2], B[5], B[8]];

  const n1 = Math.hypot(b1[0], b1[1], b1[2]);
  const n2 = Math.hypot(b2[0], b2[1], b2[2]);
  const scale = 0.5 * (n1 + n2);
  if (!Number.isFinite(n1) || n1 <= 1e-12 || !Number.isFinite(n2) || n2 <= 1e-12 || !Number.isFinite(scale) || scale <= 1e-12) {
    throw new RangeError('Homography decomposition scale is degenerate');
  }

  const invS = 1 / scale;
  b1 = [b1[0] * invS, b1[1] * invS, b1[2] * invS];
  b2 = [b2[0] * invS, b2[1] * invS, b2[2] * invS];
  const tVec = [b3[0] * invS, b3[1] * invS, b3[2] * invS];

  // Gram-Schmidt SO(3) orthonormalization with guaranteed right-handed det(R) = +1
  const r1 = vec3Normalize(b1);
  if (Math.hypot(r1[0], r1[1], r1[2]) <= 1e-6) {
    throw new RangeError('Homography decomposition failed: r1 is degenerate');
  }
  const dot12 = vec3Dot(r1, b2);
  const r2Raw = [b2[0] - dot12 * r1[0], b2[1] - dot12 * r1[1], b2[2] - dot12 * r1[2]];
  let r2 = vec3Normalize(r2Raw);
  if (Math.hypot(r2[0], r2[1], r2[2]) <= 1e-6) {
    const aux = Math.abs(r1[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const proj = vec3Dot(aux, r1);
    r2 = vec3Normalize([aux[0] - proj * r1[0], aux[1] - proj * r1[1], aux[2] - proj * r1[2]]);
  }
  const r3 = vec3Normalize(vec3Cross(r1, r2));
  r2 = vec3Normalize(vec3Cross(r3, r1));

  const R = [
    r1[0], r2[0], r3[0],
    r1[1], r2[1], r3[1],
    r1[2], r2[2], r3[2],
  ];
  const Rt = mat3Transpose(R);
  // Proper SO(3) mapping (det = +1) from pinhole camera space (x right, y down, z forward)
  // to Fremion's right-handed Z-up world convention: (X, Y, Z) = (x, z, -y).
  const camToWorldZUp = (v) => [v[0], v[2], -v[1]];
  const negRtT = camToWorldZUp(mat3MulVec3(Rt, [-tVec[0], -tVec[1], -tVec[2]]));
  const target3d = [0, 0, 0];
  const rawPos = [
    clamp(negRtT[0], -100000, 100000),
    clamp(negRtT[1], -100000, 100000),
    clamp(negRtT[2], -100000, 100000),
  ];
  const minDist = near + 0.05;
  const rawDist = Math.hypot(rawPos[0], rawPos[1], rawPos[2]);
  let posVec = rawPos;
  if (!Number.isFinite(rawDist) || rawDist < minDist + 1e-3) {
    if (rawDist > 1e-12) {
      const push = (minDist + 1e-3) / rawDist;
      posVec = [rawPos[0] * push, rawPos[1] * push, rawPos[2] * push];
    } else {
      posVec = [0, -Math.max(minDist, 1), 0];
    }
  }
  const pos3d = [
    roundNum(posVec[0], 4),
    roundNum(posVec[1], 4),
    roundNum(posVec[2], 4),
  ];
  const forward = vec3Normalize([target3d[0] - pos3d[0], target3d[1] - pos3d[1], target3d[2] - pos3d[2]]);
  let rawUp = vec3Normalize(camToWorldZUp(mat3MulVec3(Rt, [0, -1, 0])));
  if (Math.hypot(rawUp[0], rawUp[1], rawUp[2]) <= 1e-6 || Math.abs(vec3Dot(forward, rawUp)) > 0.99) {
    rawUp = Math.abs(forward[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  }
  // Always Gram-Schmidt orthogonalize up3d against forward.
  const upProj = vec3Dot(rawUp, forward);
  rawUp = vec3Normalize([
    rawUp[0] - upProj * forward[0],
    rawUp[1] - upProj * forward[1],
    rawUp[2] - upProj * forward[2],
  ]);
  const up3d = Math.hypot(rawUp[0], rawUp[1], rawUp[2]) > 1e-6
    ? [roundNum(rawUp[0], 4), roundNum(rawUp[1], 4), roundNum(rawUp[2], 4)]
    : [0, 0, 1];
  const orbit = posTargetToOrbit(pos3d, target3d, near);

  // Normalize H by H[8] (or Frobenius norm when H[8] vanishes) for projective scale invariance.
  const m2d = Math.abs(mF[8]) > 1e-12
    ? mF.map((v) => v / mF[8])
    : mCanon;
  const tx = roundNum(clamp(m2d[2], -50000, 50000), 4);
  const ty = roundNum(clamp(m2d[5], -50000, 50000), 4);
  const zoom = roundNum(clamp(Math.hypot(m2d[0], m2d[3]), ZOOM_MIN, ZOOM_MAX), 4);
  const rotation = roundNum(clamp(Math.atan2(m2d[3], m2d[0]), -Math.PI * 16, Math.PI * 16), 4);

  return {
    rotation: R,
    translation: tVec.map((v) => roundNum(v, 4)),
    transform2d: { x: tx, y: ty, zoom, rotation },
    camera3d: {
      controlMode: 'orbit',
      pos3d,
      target3d,
      up3d,
      fovDeg: roundNum(fovDeg, 3),
      near: roundNum(near, 4),
      far: roundNum(far, 4),
      orbit,
    },
  };
}

/**
 * Export planar tracking / homography results directly into a strictly valid
 * shipped `fremion.camera/v1` sidecar document (zero incompatible schema forks).
 */
export function exportMatchMoveToCameraSidecar(trackResult, opts = {}) {
  assertSafeObject(trackResult, null, 'exportMatchMoveToCameraSidecar.trackResult');
  if (opts !== undefined && opts !== null) {
    assertSafeObject(
      opts,
      new Set([
        'seq',
        'cameraId',
        'cameraName',
        'projection',
        'aspectRatio',
        'focalMm',
        'fovDeg',
        'near',
        'far',
        'controlMode',
        'width',
        'height',
        'safeZones',
      ]),
      'exportMatchMoveToCameraSidecar.opts',
    );
  }
  const o = opts ?? {};
  const seq = o.seq !== undefined ? assertInt(o.seq, 0, Number.MAX_SAFE_INTEGER, 'seq') : 0;
  const cameraId = o.cameraId !== undefined ? assertSafeId(o.cameraId, 'cameraId') : 'cam_matchmove';
  if (o.cameraName !== undefined && typeof o.cameraName !== 'string') {
    throw new TypeError('cameraName must be a string');
  }
  const cameraName = o.cameraName !== undefined ? nfc(o.cameraName).trim().slice(0, 80) : 'Match-Move Camera';
  if (!cameraName) {
    throw new RangeError('cameraName must be a non-empty string');
  }
  const projection = o.projection ?? 'perspective3d';
  if (!ALLOWED_PROJECTIONS.has(projection)) {
    throw new RangeError(`Invalid projection "${projection}"; expected 2d, perspective3d, or orthographic3d`);
  }
  const aspectRatio = o.aspectRatio ?? '16:9';
  if (!ALLOWED_ASPECT_RATIOS.has(aspectRatio)) {
    throw new RangeError(`Invalid aspectRatio "${aspectRatio}"`);
  }
  const controlMode = o.controlMode ?? 'orbit';
  if (!ALLOWED_CONTROL_MODES.has(controlMode)) {
    throw new RangeError(`Invalid controlMode "${controlMode}"`);
  }
  const focalMm = o.focalMm !== undefined
    ? assertFinite(o.focalMm, 'focalMm', FOCAL_MIN_MM, FOCAL_MAX_MM)
    : 35;
  const width = o.width ?? trackResult.width ?? 1920;
  const height = o.height ?? trackResult.height ?? 1080;
  assertFinite(width, 'width', 1, 16384);
  assertFinite(height, 'height', 1, 16384);
  // Convert 36mm full-frame horizontal FOV to vertical FOV matching camera-sidecar.js (stage.height * 0.5).
  const aspect = width / height;
  const hFovRad = 2 * Math.atan(36 / (2 * focalMm));
  const derivedVertFovDeg = (2 * Math.atan(Math.tan(hFovRad * 0.5) / aspect) * 180) / Math.PI;
  const fovDeg = o.fovDeg !== undefined
    ? assertFinite(o.fovDeg, 'fovDeg', FOV_MIN_DEG, FOV_MAX_DEG)
    : roundNum(clamp(derivedVertFovDeg, FOV_MIN_DEG, FOV_MAX_DEG), 2);
  const near = o.near !== undefined ? assertFinite(o.near, 'near', NEAR_MIN, NEAR_MAX) : 0.25;
  const far = o.far !== undefined ? assertFinite(o.far, 'far', near + 0.01, FAR_MAX) : Math.max(500, near + 1);

  let safeZones = {
    actionSafe: true,
    titleSafe: true,
    ruleOfThirds: false,
    centerCross: false,
  };
  if (o.safeZones !== undefined && o.safeZones !== null) {
    assertSafeObject(o.safeZones, new Set(['actionSafe', 'titleSafe', 'ruleOfThirds', 'centerCross']), 'safeZones');
    const assertBoolOpt = (val, key) => {
      if (val === undefined) return key === 'actionSafe' || key === 'titleSafe';
      if (typeof val !== 'boolean') {
        throw new TypeError(`safeZones.${key} must be a boolean`);
      }
      return val;
    };
    safeZones = {
      actionSafe: assertBoolOpt(o.safeZones.actionSafe, 'actionSafe'),
      titleSafe: assertBoolOpt(o.safeZones.titleSafe, 'titleSafe'),
      ruleOfThirds: assertBoolOpt(o.safeZones.ruleOfThirds, 'ruleOfThirds'),
      centerCross: assertBoolOpt(o.safeZones.centerCross, 'centerCross'),
    };
  }

  let frameEntries = [];
  if (Array.isArray(trackResult.frames) && trackResult.frames.length > 0) {
    const validFrames = [];
    for (let idx = 0; idx < trackResult.frames.length; idx += 1) {
      const f = trackResult.frames[idx];
      assertSafeObject(f, TRACK_RESULT_FRAME_KEYS, `trackResult.frames[${idx}]`);
      if (f.valid !== undefined && typeof f.valid !== 'boolean') {
        throw new TypeError(`trackResult.frames[${idx}].valid must be a boolean`);
      }
      if (f.valid === false || !f.homography) continue;
      const frameIdx = f.frame !== undefined
        ? assertInt(f.frame, 0, 10_000_000, `trackResult.frames[${idx}].frame`)
        : idx;
      validFrames.push({
        frame: frameIdx,
        homography: assertHomography(f.homography, `frames[${idx}].homography`),
      });
    }
    frameEntries = validFrames;
  } else if (Array.isArray(trackResult.homographies) && trackResult.homographies.length > 0) {
    frameEntries = trackResult.homographies.map((H, idx) => ({
      frame: idx,
      homography: assertHomography(H, `homographies[${idx}]`),
    }));
  } else if (
    Array.isArray(trackResult.homography)
    || trackResult.homography instanceof Float64Array
    || trackResult.homography instanceof Float32Array
  ) {
    frameEntries = [{
      frame: 0,
      homography: assertHomography(trackResult.homography, 'homography'),
    }];
  } else {
    throw new RangeError('trackResult must provide frames[], homographies[], or homography');
  }

  if (frameEntries.length === 0) {
    throw new RangeError('trackResult contains zero valid tracked frames to export');
  }
  if (frameEntries.length > MAX_KEYFRAMES_PER_CAMERA) {
    throw new RangeError(`Tracked frame count (${frameEntries.length}) exceeds camera keyframe cap (${MAX_KEYFRAMES_PER_CAMERA})`);
  }

  const seenFrames = new Set();
  const keyframes = [];
  let initialHint = null;

  frameEntries
    .slice()
    .sort((a, b) => a.frame - b.frame)
    .forEach((entry) => {
      if (seenFrames.has(entry.frame)) {
        throw new RangeError(`Duplicate tracked frame index ${entry.frame}`);
      }
      seenFrames.add(entry.frame);
      const hint = decomposeHomographyToCameraHint(entry.homography, { width, height, fovDeg, near, far });
      if (!initialHint) initialHint = hint;
      keyframes.push({
        id: `mm_f${entry.frame}`,
        frame: entry.frame,
        x: hint.transform2d.x,
        y: hint.transform2d.y,
        zoom: hint.transform2d.zoom,
        rotation: hint.transform2d.rotation,
        easing: 'linear',
        pathMode: 'linear',
        inHandle: { dx: 0, dy: 0 },
        outHandle: { dx: 0, dy: 0 },
        hold: false,
      });
    });

  const cam3d = initialHint.camera3d;
  return {
    schema: CAMERA_SCHEMA,
    seq,
    enabled: true,
    activeCameraId: cameraId,
    cameras: [{
      id: cameraId,
      name: cameraName,
      enabled: true,
      projection,
      transform: { ...initialHint.transform2d },
      framing: {
        focalMm,
        aspectRatio,
        safeZones,
      },
      tracking: {
        enabled: false,
        targetNodeId: '',
        mode: 'follow',
        offsetX: 0,
        offsetY: 0,
        damping: 0.25,
        pivotX: 0,
        pivotY: 0,
      },
      keyframes,
      camera3d: {
        controlMode,
        pos3d: cam3d.pos3d,
        target3d: cam3d.target3d,
        up3d: cam3d.up3d,
        fovDeg: cam3d.fovDeg,
        near: cam3d.near,
        far: cam3d.far,
        orbit: { ...cam3d.orbit },
      },
    }],
    shots: [],
  };
}

export default {
  toGrayscaleFloat32,
  buildGrayscalePyramid,
  computeNccScore,
  trackFeaturePoint,
  trackPlanarQuad,
  isStrictlyConvexQuad,
  normalizePointsHartley2D,
  solveHomographyDLT,
  invertHomography3x3,
  projectPointHomography,
  estimateHomographyRansac,
  warpImageHomography,
  computeSubdividedQuadTriangles,
  warpQuadProjectiveCanvas,
  decomposeHomographyToCameraHint,
  exportMatchMoveToCameraSidecar,
};

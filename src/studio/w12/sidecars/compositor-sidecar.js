/**
 * Fremion Studio — Wave 13 Compositor Sidecar (`W13-M6` / `ADR-072`, Pillar 5)
 *
 * Schema: `'fremion.compositor/v1'` (`<stem>.compositor.json`)
 *
 * 100% browser-safe pure JS ESM:
 * - ZERO `node:*` imports.
 * - ZERO `ctx.filter`.
 * - NOT re-exported from `src/index.js` (lives under `src/studio/w12/sidecars/`).
 */

import { clamp, lerp, resolveEasing } from '../../../core/easing.js';
import {
  COMPOSITOR_BLEND_MODES,
  DEFAULT_COLOR_GRADE,
  DEFAULT_GRAIN_CONFIG,
  DEFAULT_HALATION_CONFIG,
  GARBAGE_MASK_MODES,
  MASK_FILL_RULES,
  MATTE_MODES,
  MAX_GARBAGE_MASK_DEPTH,
  RotoscopeMask,
} from '../../../primitives/compositor-pipeline.js';
import { isStrictlyConvexQuad } from '../../../primitives/planar-tracker.js';

export const COMPOSITOR_SCHEMA = 'fremion.compositor/v1';

export const MAX_COMP_LAYERS = 32;
export const MAX_MASKS = 32;
export const MAX_MASK_KEYFRAMES = 256;
export const MAX_MASK_POINTS = 256;
export const MAX_TRACKS = 32;
export const MAX_TRACK_KEYFRAMES = 512;

const ALLOWED_LAYER_KINDS = Object.freeze(['plate', 'stage', 'solid', 'adjustment', 'node']);
const BLEND_SET = new Set(COMPOSITOR_BLEND_MODES);
const MATTE_SET = new Set(MATTE_MODES);
const FILL_RULE_SET = new Set(MASK_FILL_RULES);
const GARBAGE_MODE_SET = new Set(GARBAGE_MASK_MODES);
const LAYER_KIND_SET = new Set(ALLOWED_LAYER_KINDS);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

const TOP_KEYS = new Set(['schema', 'seq', 'enabled', 'layers', 'masks', 'tracks', 'colorGrade', 'halation', 'grain']);
const LAYER_KEYS = new Set([
  'id',
  'name',
  'kind',
  'enabled',
  'startFrame',
  'endFrame',
  'opacity',
  'blendMode',
  'matteMode',
  'matteMaskId',
  'matteLayerId',
  'sourceRef',
  'nodeId',
  'trackId',
  'premultiplied',
  'color',
  'zIndex',
]);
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
  'garbageMaskId',
  'garbageMaskMode',
  'keyframes',
]);
const MASK_KF_KEYS = new Set(['frame', 'easing', 'controlPoints']);
const MASK_PT_KEYS = new Set(['x', 'y', 'inTangent', 'outTangent']);
const TRACK_KEYS = new Set(['id', 'name', 'enabled', 'keyframes']);
const TRACK_KF_KEYS = new Set(['frame', 'quad', 'homography', 'reprojectionError', 'valid']);
const GRADE_KEYS = new Set(['enabled', 'lift', 'gamma', 'gain', 'saturation']);
const HALATION_KEYS = new Set(['enabled', 'threshold', 'radius', 'intensity', 'passes', 'tint']);
const GRAIN_KEYS = new Set(['enabled', 'opacity', 'grainFps', 'grainPhase', 'grainSize', 'seed']);
const EVAL_OPTS_KEYS = new Set(['validate']);
const APPLY_OPTS_KEYS = new Set(['validate', 'sceneFps', 'timeline', 'comp', 'compCtx']);
const ILLEGAL_REF_CHARS_RE = /[<>:"|?*]/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\s*\.|\s*$)/i;
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const ENCODED_UNSAFE_RE = /%(?:2e|252e|2f|5c|00)/i;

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

function makeError(statusCode, message) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  return err;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain JSON object`);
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

function assertFiniteRange(raw, min, max, label) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new RangeError(`${label} must be a finite number, got ${raw}`);
  }
  if (raw < min || raw > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${raw}`);
  }
  return normZero(raw);
}

function assertIntRange(raw, min, max, label) {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${raw}`);
  }
  if (raw < min || raw > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${raw}`);
  }
  return normZero(raw);
}

function assertString(raw, label) {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  return raw;
}

function homographyDet3x3(H) {
  return (
    H[0] * (H[4] * H[8] - H[5] * H[7])
    - H[1] * (H[3] * H[8] - H[5] * H[6])
    + H[2] * (H[3] * H[7] - H[4] * H[6])
  );
}

function isNonSingularHomography(H) {
  if (!Array.isArray(H) || H.length !== 9) return false;
  const fNorm = Math.hypot(...H);
  if (!Number.isFinite(fNorm) || fNorm <= 1e-12) return false;
  const detNorm = homographyDet3x3(H.map((v) => v / fNorm));
  return Number.isFinite(detNorm) && Math.abs(detNorm) > 1e-12;
}

function assertBoolean(raw, label) {
  if (typeof raw !== 'boolean') {
    throw new TypeError(`${label} must be a boolean`);
  }
  return raw;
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

function assertSourceRef(raw, label) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  const s = nfc(raw);
  if (s.length > 260) {
    throw new RangeError(`${label} exceeds maximum length of 260 characters`);
  }
  if (CONTROL_CHARS_RE.test(s) || ENCODED_UNSAFE_RE.test(s)) {
    throw new RangeError(`Forbidden control or encoded character in ${label}`);
  }
  if (/^(?:\\\\[?.]|\/\/[?.])(?:[\\/]|$)/.test(s)) {
    throw new RangeError(`Extended or device path prefix forbidden in ${label}`);
  }
  if (/^(?:\\\\|\/\/)/.test(s)) {
    throw new RangeError(`UNC path forbidden in ${label}`);
  }
  if (/^[a-zA-Z]:/.test(s)) {
    throw new RangeError(`Drive path forbidden in ${label}`);
  }
  if (s.startsWith('/') || s.startsWith('\\')) {
    throw new RangeError(`Absolute path forbidden in ${label}`);
  }
  if (URI_SCHEME_RE.test(s)) {
    throw new RangeError(`URI scheme forbidden in ${label}`);
  }
  if (s !== s.trim()) {
    throw new RangeError(`Leading or trailing whitespace forbidden in ${label}`);
  }
  const parts = s.split(/[\\/]/);
  for (const seg of parts) {
    if (!seg) continue;
    if (seg === '..') {
      throw new RangeError(`Path traversal forbidden in ${label}`);
    }
    if (ILLEGAL_REF_CHARS_RE.test(seg)) {
      throw new RangeError(`Illegal character in path segment "${seg}" (${label})`);
    }
    if (WINDOWS_RESERVED_BASENAME_RE.test(seg)) {
      throw new RangeError(`Reserved filename segment "${seg}" forbidden in ${label}`);
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      throw new RangeError(`Trailing dot or space forbidden in path segment "${seg}" (${label})`);
    }
  }
  return s;
}

function validateTangent(raw, label) {
  if (raw === undefined || raw === null) return { x: 0, y: 0 };
  if (Array.isArray(raw)) {
    if (raw.length !== 2) throw new TypeError(`${label} must have length 2`);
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

function validateMaskPoint(raw, label) {
  assertSafeObject(raw, MASK_PT_KEYS, label);
  return {
    x: assertFiniteRange(raw.x, -100_000, 100_000, `${label}.x`),
    y: assertFiniteRange(raw.y, -100_000, 100_000, `${label}.y`),
    inTangent: validateTangent(raw.inTangent, `${label}.inTangent`),
    outTangent: validateTangent(raw.outTangent, `${label}.outTangent`),
  };
}

function validateMaskEntry(raw, label) {
  assertSafeObject(raw, MASK_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const name = raw.name !== undefined ? nfc(assertString(raw.name, `${label}.name`)).trim() : id;
  if (!name) throw new RangeError(`${label}.name must be a non-empty string`);
  if (name.length > 80) throw new RangeError(`${label}.name exceeds maximum length of 80 characters`);
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : true;
  const fillRule = raw.fillRule !== undefined ? nfc(assertString(raw.fillRule, `${label}.fillRule`)).trim() : 'nonzero';
  if (!FILL_RULE_SET.has(fillRule)) {
    throw new RangeError(`${label}.fillRule must be one of ${MASK_FILL_RULES.join(', ')}`);
  }
  const inverted = raw.inverted !== undefined ? assertBoolean(raw.inverted, `${label}.inverted`) : false;
  const featherPx = raw.featherPx !== undefined ? assertIntRange(raw.featherPx, 0, 256, `${label}.featherPx`) : 0;
  const featherPasses = raw.featherPasses !== undefined ? assertIntRange(raw.featherPasses, 1, 3, `${label}.featherPasses`) : 2;
  const supersample = raw.supersample ?? 2;
  if (supersample !== 1 && supersample !== 2 && supersample !== 4) {
    throw new RangeError(`${label}.supersample must be 1, 2, or 4`);
  }
  const segmentsPerCurve = raw.segmentsPerCurve !== undefined
    ? assertIntRange(raw.segmentsPerCurve, 4, 64, `${label}.segmentsPerCurve`)
    : 16;
  const garbageMaskId = raw.garbageMaskId !== undefined && raw.garbageMaskId !== null && raw.garbageMaskId !== ''
    ? assertSafeId(raw.garbageMaskId, `${label}.garbageMaskId`)
    : '';
  const garbageMaskMode = raw.garbageMaskMode !== undefined
    ? nfc(assertString(raw.garbageMaskMode, `${label}.garbageMaskMode`)).trim()
    : 'subtract';
  if (!GARBAGE_MODE_SET.has(garbageMaskMode)) {
    throw new RangeError(`${label}.garbageMaskMode must be one of ${GARBAGE_MASK_MODES.join(', ')}`);
  }

  if (!Array.isArray(raw.keyframes) || raw.keyframes.length === 0 || raw.keyframes.length > MAX_MASK_KEYFRAMES) {
    throw new RangeError(`${label}.keyframes must contain 1..${MAX_MASK_KEYFRAMES} entries`);
  }
  const seenFrames = new Set();
  let expectedCount = null;
  const keyframes = [];
  for (let i = 0; i < raw.keyframes.length; i += 1) {
    const rawKf = raw.keyframes[i];
    assertSafeObject(rawKf, MASK_KF_KEYS, `${label}.keyframes[${i}]`);
    const frame = assertIntRange(rawKf.frame, 0, 10_000_000, `${label}.keyframes[${i}].frame`);
    if (seenFrames.has(frame)) {
      throw new RangeError(`Duplicate frame ${frame} in ${label}.keyframes`);
    }
    seenFrames.add(frame);
    const easing = rawKf.easing !== undefined
      ? nfc(assertString(rawKf.easing, `${label}.keyframes[${i}].easing`)).trim()
      : 'linear';
    if (!easing) {
      throw new RangeError(`${label}.keyframes[${i}].easing must be a non-empty string`);
    }
    resolveEasing(easing);
    if (!Array.isArray(rawKf.controlPoints) || rawKf.controlPoints.length < 3 || rawKf.controlPoints.length > MAX_MASK_POINTS) {
      throw new RangeError(`${label}.keyframes[${i}].controlPoints must contain 3..${MAX_MASK_POINTS} points`);
    }
    if (expectedCount === null) expectedCount = rawKf.controlPoints.length;
    else if (rawKf.controlPoints.length !== expectedCount) {
      throw new RangeError(`${label}.keyframes[${i}] vertex count mismatch: expected ${expectedCount}, got ${rawKf.controlPoints.length}`);
    }
    keyframes.push({
      frame,
      easing,
      controlPoints: rawKf.controlPoints.map((pt, j) => validateMaskPoint(pt, `${label}.keyframes[${i}].controlPoints[${j}]`)),
    });
  }
  keyframes.sort((a, b) => a.frame - b.frame);

  return {
    id,
    name,
    enabled,
    fillRule,
    inverted,
    featherPx,
    featherPasses,
    supersample,
    segmentsPerCurve,
    garbageMaskId,
    garbageMaskMode,
    keyframes,
  };
}

function validateTrackEntry(raw, label) {
  assertSafeObject(raw, TRACK_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const name = raw.name !== undefined ? nfc(assertString(raw.name, `${label}.name`)).trim() : id;
  if (!name) throw new RangeError(`${label}.name must be a non-empty string`);
  if (name.length > 80) throw new RangeError(`${label}.name exceeds maximum length of 80 characters`);
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : true;

  const rawKfs = raw.keyframes === undefined ? [] : raw.keyframes;
  if (!Array.isArray(rawKfs) || rawKfs.length > MAX_TRACK_KEYFRAMES) {
    throw new RangeError(`${label}.keyframes must be an array with <= ${MAX_TRACK_KEYFRAMES} entries`);
  }
  const seenFrames = new Set();
  const keyframes = [];
  for (let i = 0; i < rawKfs.length; i += 1) {
    const rawKf = rawKfs[i];
    assertSafeObject(rawKf, TRACK_KF_KEYS, `${label}.keyframes[${i}]`);
    const frame = assertIntRange(rawKf.frame, 0, 10_000_000, `${label}.keyframes[${i}].frame`);
    if (seenFrames.has(frame)) {
      throw new RangeError(`Duplicate frame ${frame} in ${label}.keyframes`);
    }
    seenFrames.add(frame);
    if (!Array.isArray(rawKf.quad) || rawKf.quad.length !== 4) {
      throw new RangeError(`${label}.keyframes[${i}].quad must contain 4 corner points`);
    }
    const quad = rawKf.quad.map((pt, j) => {
      if (Array.isArray(pt) && pt.length === 2) {
        return {
          x: assertFiniteRange(pt[0], -100_000, 100_000, `${label}.keyframes[${i}].quad[${j}][0]`),
          y: assertFiniteRange(pt[1], -100_000, 100_000, `${label}.keyframes[${i}].quad[${j}][1]`),
        };
      }
      assertSafeObject(pt, new Set(['x', 'y']), `${label}.keyframes[${i}].quad[${j}]`);
      return {
        x: assertFiniteRange(pt.x, -100_000, 100_000, `${label}.keyframes[${i}].quad[${j}].x`),
        y: assertFiniteRange(pt.y, -100_000, 100_000, `${label}.keyframes[${i}].quad[${j}].y`),
      };
    });
    if (!isStrictlyConvexQuad(quad)) {
      throw new RangeError(`${label}.keyframes[${i}].quad must be a strictly convex non-degenerate quadrilateral`);
    }
    let homography = null;
    if (rawKf.homography !== undefined && rawKf.homography !== null) {
      if (!Array.isArray(rawKf.homography) || rawKf.homography.length !== 9) {
        throw new RangeError(`${label}.keyframes[${i}].homography must be a 9-element numeric array`);
      }
      homography = rawKf.homography.map((v, j) =>
        assertFiniteRange(v, -1e9, 1e9, `${label}.keyframes[${i}].homography[${j}]`),
      );
      if (!isNonSingularHomography(homography)) {
        throw new RangeError(`${label}.keyframes[${i}].homography must be non-singular`);
      }
    }
    const reprojectionError = rawKf.reprojectionError !== undefined
      ? assertFiniteRange(rawKf.reprojectionError, 0, 1e6, `${label}.keyframes[${i}].reprojectionError`)
      : 0;
    const valid = rawKf.valid !== undefined ? assertBoolean(rawKf.valid, `${label}.keyframes[${i}].valid`) : true;
    keyframes.push({ frame, quad, homography, reprojectionError, valid });
  }
  keyframes.sort((a, b) => a.frame - b.frame);
  return { id, name, enabled, keyframes };
}

function validateLayerEntry(raw, label) {
  assertSafeObject(raw, LAYER_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const name = raw.name !== undefined ? nfc(assertString(raw.name, `${label}.name`)).trim() : id;
  if (!name) throw new RangeError(`${label}.name must be a non-empty string`);
  if (name.length > 80) throw new RangeError(`${label}.name exceeds maximum length of 80 characters`);
  const kind = raw.kind !== undefined ? nfc(assertString(raw.kind, `${label}.kind`)).trim() : 'stage';
  if (!LAYER_KIND_SET.has(kind)) {
    throw new RangeError(`${label}.kind must be one of ${ALLOWED_LAYER_KINDS.join(', ')}`);
  }
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : true;
  const startFrame = raw.startFrame !== undefined ? assertIntRange(raw.startFrame, 0, 10_000_000, `${label}.startFrame`) : 0;
  const endFrame = raw.endFrame !== undefined && raw.endFrame !== null
    ? assertIntRange(raw.endFrame, 0, 10_000_000, `${label}.endFrame`)
    : 10_000_000;
  if (endFrame < startFrame) {
    throw new RangeError(`${label}.endFrame (${endFrame}) must be >= startFrame (${startFrame})`);
  }
  const opacity = raw.opacity !== undefined ? assertFiniteRange(raw.opacity, 0, 1, `${label}.opacity`) : 1;
  const blendMode = raw.blendMode !== undefined ? nfc(assertString(raw.blendMode, `${label}.blendMode`)).trim() : 'normal';
  if (!BLEND_SET.has(blendMode)) {
    throw new RangeError(`${label}.blendMode must be one of ${COMPOSITOR_BLEND_MODES.join(', ')}`);
  }
  const matteMode = raw.matteMode !== undefined ? nfc(assertString(raw.matteMode, `${label}.matteMode`)).trim() : 'none';
  if (!MATTE_SET.has(matteMode)) {
    throw new RangeError(`${label}.matteMode must be one of ${MATTE_MODES.join(', ')}`);
  }
  const matteMaskId = raw.matteMaskId !== undefined && raw.matteMaskId !== null && raw.matteMaskId !== ''
    ? assertSafeId(raw.matteMaskId, `${label}.matteMaskId`)
    : '';
  const matteLayerId = raw.matteLayerId !== undefined && raw.matteLayerId !== null && raw.matteLayerId !== ''
    ? assertSafeId(raw.matteLayerId, `${label}.matteLayerId`)
    : '';
  const sourceRef = assertSourceRef(raw.sourceRef, `${label}.sourceRef`);
  const nodeId = raw.nodeId !== undefined && raw.nodeId !== null && raw.nodeId !== ''
    ? nfc(assertString(raw.nodeId, `${label}.nodeId`)).trim()
    : '';
  if (nodeId.length > 120) {
    throw new RangeError(`${label}.nodeId exceeds maximum length of 120 characters`);
  }
  if (FORBIDDEN_KEYS.has(nodeId)) {
    throw new RangeError(`Forbidden prototype key "${nodeId}" in ${label}.nodeId`);
  }
  const trackId = raw.trackId !== undefined && raw.trackId !== null && raw.trackId !== ''
    ? assertSafeId(raw.trackId, `${label}.trackId`)
    : '';
  const premultiplied = raw.premultiplied !== undefined ? assertBoolean(raw.premultiplied, `${label}.premultiplied`) : false;
  let color = '#060608';
  if (raw.color !== undefined && raw.color !== null) {
    if (typeof raw.color !== 'string' || !HEX_COLOR_RE.test(raw.color.trim())) {
      throw new RangeError(`${label}.color must be #RRGGBB or #RRGGBBAA`);
    }
    color = raw.color.trim();
  }
  const zIndex = raw.zIndex !== undefined ? assertIntRange(raw.zIndex, -10_000, 10_000, `${label}.zIndex`) : 0;

  return {
    id,
    name,
    kind,
    enabled,
    startFrame,
    endFrame,
    opacity,
    blendMode,
    matteMode,
    matteMaskId,
    matteLayerId,
    sourceRef,
    nodeId,
    trackId,
    premultiplied,
    color,
    zIndex,
  };
}

function validateColorGrade(raw) {
  if (raw === undefined || raw === null) {
    return {
      enabled: false,
      lift: [...DEFAULT_COLOR_GRADE.lift],
      gamma: [...DEFAULT_COLOR_GRADE.gamma],
      gain: [...DEFAULT_COLOR_GRADE.gain],
      saturation: DEFAULT_COLOR_GRADE.saturation,
    };
  }
  assertSafeObject(raw, GRADE_KEYS, 'compositor.colorGrade');
  return {
    enabled: raw.enabled !== undefined ? assertBoolean(raw.enabled, 'colorGrade.enabled') : true,
    lift: assertRgbTuple(raw.lift, -1, 1, DEFAULT_COLOR_GRADE.lift, 'colorGrade.lift'),
    gamma: assertRgbTuple(raw.gamma, 0.1, 10, DEFAULT_COLOR_GRADE.gamma, 'colorGrade.gamma'),
    gain: assertRgbTuple(raw.gain, 0, 10, DEFAULT_COLOR_GRADE.gain, 'colorGrade.gain'),
    saturation: raw.saturation !== undefined
      ? assertFiniteRange(raw.saturation, 0, 4, 'colorGrade.saturation')
      : DEFAULT_COLOR_GRADE.saturation,
  };
}

function validateHalation(raw) {
  if (raw === undefined || raw === null) {
    return {
      enabled: DEFAULT_HALATION_CONFIG.enabled,
      threshold: DEFAULT_HALATION_CONFIG.threshold,
      radius: DEFAULT_HALATION_CONFIG.radius,
      intensity: DEFAULT_HALATION_CONFIG.intensity,
      passes: DEFAULT_HALATION_CONFIG.passes,
      tint: [...DEFAULT_HALATION_CONFIG.tint],
    };
  }
  assertSafeObject(raw, HALATION_KEYS, 'compositor.halation');
  return {
    enabled: raw.enabled !== undefined ? assertBoolean(raw.enabled, 'halation.enabled') : false,
    threshold: raw.threshold !== undefined ? assertFiniteRange(raw.threshold, 0, 1, 'halation.threshold') : DEFAULT_HALATION_CONFIG.threshold,
    radius: raw.radius !== undefined ? assertIntRange(raw.radius, 0, 256, 'halation.radius') : DEFAULT_HALATION_CONFIG.radius,
    intensity: raw.intensity !== undefined ? assertFiniteRange(raw.intensity, 0, 4, 'halation.intensity') : DEFAULT_HALATION_CONFIG.intensity,
    passes: raw.passes !== undefined ? assertIntRange(raw.passes, 1, 3, 'halation.passes') : DEFAULT_HALATION_CONFIG.passes,
    tint: assertRgbTuple(raw.tint, 0, 4, DEFAULT_HALATION_CONFIG.tint, 'halation.tint'),
  };
}

function validateGrain(raw) {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_GRAIN_CONFIG };
  }
  assertSafeObject(raw, GRAIN_KEYS, 'compositor.grain');
  return {
    enabled: raw.enabled !== undefined ? assertBoolean(raw.enabled, 'grain.enabled') : false,
    opacity: raw.opacity !== undefined ? assertFiniteRange(raw.opacity, 0, 1, 'grain.opacity') : DEFAULT_GRAIN_CONFIG.opacity,
    grainFps: raw.grainFps !== undefined ? assertFiniteRange(raw.grainFps, 0, 120, 'grain.grainFps') : DEFAULT_GRAIN_CONFIG.grainFps,
    grainPhase: raw.grainPhase !== undefined ? assertFiniteRange(raw.grainPhase, -10_000, 10_000, 'grain.grainPhase') : DEFAULT_GRAIN_CONFIG.grainPhase,
    grainSize: raw.grainSize !== undefined ? assertIntRange(raw.grainSize, 16, 512, 'grain.grainSize') : DEFAULT_GRAIN_CONFIG.grainSize,
    seed: raw.seed !== undefined ? assertIntRange(raw.seed, 0, 0xFFFFFFFF, 'grain.seed') : DEFAULT_GRAIN_CONFIG.seed,
  };
}

export function createDefaultCompositorSidecar(seq = 0) {
  const validSeq = assertIntRange(seq, 0, Number.MAX_SAFE_INTEGER, 'compositor.seq');
  return {
    schema: COMPOSITOR_SCHEMA,
    seq: validSeq,
    enabled: false,
    layers: [],
    masks: [],
    tracks: [],
    colorGrade: {
      enabled: false,
      lift: [...DEFAULT_COLOR_GRADE.lift],
      gamma: [...DEFAULT_COLOR_GRADE.gamma],
      gain: [...DEFAULT_COLOR_GRADE.gain],
      saturation: DEFAULT_COLOR_GRADE.saturation,
    },
    halation: {
      enabled: false,
      threshold: DEFAULT_HALATION_CONFIG.threshold,
      radius: DEFAULT_HALATION_CONFIG.radius,
      intensity: DEFAULT_HALATION_CONFIG.intensity,
      passes: DEFAULT_HALATION_CONFIG.passes,
      tint: [...DEFAULT_HALATION_CONFIG.tint],
    },
    grain: { ...DEFAULT_GRAIN_CONFIG },
  };
}

export function validateCompositorSidecar(raw) {
  assertSafeObject(raw, TOP_KEYS, 'compositor sidecar');
  if (raw.schema !== undefined && raw.schema !== COMPOSITOR_SCHEMA) {
    throw makeError(400, `Unsupported compositor sidecar schema "${raw.schema}"; expected "${COMPOSITOR_SCHEMA}"`);
  }
  const seq = raw.seq === undefined ? 0 : assertIntRange(raw.seq, 0, Number.MAX_SAFE_INTEGER, 'compositor.seq');
  const enabled = raw.enabled === undefined ? false : assertBoolean(raw.enabled, 'compositor.enabled');

  const rawMasks = raw.masks === undefined ? [] : raw.masks;
  if (!Array.isArray(rawMasks) || rawMasks.length > MAX_MASKS) {
    throw new RangeError(`compositor.masks must be an array with <= ${MAX_MASKS} entries`);
  }
  const masks = [];
  const maskIds = new Set();
  for (let i = 0; i < rawMasks.length; i += 1) {
    const m = validateMaskEntry(rawMasks[i], `compositor.masks[${i}]`);
    if (maskIds.has(m.id)) throw new RangeError(`Duplicate mask id "${m.id}"`);
    maskIds.add(m.id);
    masks.push(m);
  }
  // Verify garbageMaskId references exist, form no cycle, and respect MAX_GARBAGE_MASK_DEPTH.
  const maskById = new Map(masks.map((m) => [m.id, m]));
  for (const m of masks) {
    if (!m.garbageMaskId) continue;
    if (!maskIds.has(m.garbageMaskId)) {
      throw new RangeError(`Mask "${m.id}" references missing garbageMaskId "${m.garbageMaskId}"`);
    }
    const seen = new Set([m.id]);
    let curr = maskById.get(m.garbageMaskId);
    let depth = 1;
    while (curr) {
      if (seen.has(curr.id)) {
        throw new RangeError(`Cyclic garbageMaskId reference detected involving mask "${curr.id}"`);
      }
      if (depth > MAX_GARBAGE_MASK_DEPTH) {
        throw new RangeError(`Mask "${m.id}" garbageMaskId nesting exceeds maximum depth (${MAX_GARBAGE_MASK_DEPTH})`);
      }
      seen.add(curr.id);
      curr = curr.garbageMaskId ? maskById.get(curr.garbageMaskId) : null;
      depth += 1;
    }
  }

  const rawTracks = raw.tracks === undefined ? [] : raw.tracks;
  if (!Array.isArray(rawTracks) || rawTracks.length > MAX_TRACKS) {
    throw new RangeError(`compositor.tracks must be an array with <= ${MAX_TRACKS} entries`);
  }
  const tracks = [];
  const trackIds = new Set();
  for (let i = 0; i < rawTracks.length; i += 1) {
    const tr = validateTrackEntry(rawTracks[i], `compositor.tracks[${i}]`);
    if (trackIds.has(tr.id)) throw new RangeError(`Duplicate track id "${tr.id}"`);
    trackIds.add(tr.id);
    tracks.push(tr);
  }

  const rawLayers = raw.layers === undefined ? [] : raw.layers;
  if (!Array.isArray(rawLayers) || rawLayers.length > MAX_COMP_LAYERS) {
    throw new RangeError(`compositor.layers must be an array with <= ${MAX_COMP_LAYERS} entries`);
  }
  const layers = [];
  const layerIds = new Set();
  for (let i = 0; i < rawLayers.length; i += 1) {
    const layer = validateLayerEntry(rawLayers[i], `compositor.layers[${i}]`);
    if (layerIds.has(layer.id)) throw new RangeError(`Duplicate layer id "${layer.id}"`);
    layerIds.add(layer.id);
    layers.push(layer);
  }
  const layerById = new Map(layers.map((l) => [l.id, l]));
  for (const layer of layers) {
    if (layer.matteMaskId && layer.matteLayerId) {
      throw new RangeError(`Layer "${layer.id}" cannot specify both matteMaskId and matteLayerId`);
    }
    if (layer.matteMode !== 'none' && !layer.matteMaskId && !layer.matteLayerId) {
      throw new RangeError(`Layer "${layer.id}" specifies matteMode="${layer.matteMode}" without matteMaskId or matteLayerId`);
    }
    if (layer.matteMaskId && !maskIds.has(layer.matteMaskId)) {
      throw new RangeError(`Layer "${layer.id}" references missing matteMaskId "${layer.matteMaskId}"`);
    }
    if (layer.matteLayerId) {
      if (layer.matteLayerId === layer.id) {
        throw new RangeError(`Layer "${layer.id}" cannot reference itself as matteLayerId`);
      }
      if (!layerIds.has(layer.matteLayerId)) {
        throw new RangeError(`Layer "${layer.id}" references missing matteLayerId "${layer.matteLayerId}"`);
      }
      const seen = new Set([layer.id]);
      let curr = layerById.get(layer.matteLayerId);
      let depth = 1;
      while (curr) {
        if (seen.has(curr.id)) {
          throw new RangeError(`Cyclic matteLayerId reference detected involving layer "${curr.id}"`);
        }
        if (depth > MAX_COMP_LAYERS) {
          throw new RangeError(`Layer "${layer.id}" matteLayerId nesting exceeds maximum depth (${MAX_COMP_LAYERS})`);
        }
        seen.add(curr.id);
        curr = curr.matteLayerId ? layerById.get(curr.matteLayerId) : null;
        depth += 1;
      }
    }
    if (layer.trackId && !trackIds.has(layer.trackId)) {
      throw new RangeError(`Layer "${layer.id}" references missing trackId "${layer.trackId}"`);
    }
  }

  return {
    schema: COMPOSITOR_SCHEMA,
    seq,
    enabled,
    layers,
    masks,
    tracks,
    colorGrade: validateColorGrade(raw.colorGrade),
    halation: validateHalation(raw.halation),
    grain: validateGrain(raw.grain),
  };
}

export function cloneCompositorSidecar(doc) {
  const safe = validateCompositorSidecar(doc);
  return {
    schema: safe.schema,
    seq: safe.seq,
    enabled: safe.enabled,
    layers: safe.layers.map((l) => ({ ...l })),
    masks: safe.masks.map((m) => ({
      ...m,
      keyframes: m.keyframes.map((kf) => ({
        frame: kf.frame,
        easing: kf.easing,
        controlPoints: kf.controlPoints.map((pt) => ({
          x: pt.x,
          y: pt.y,
          inTangent: { ...pt.inTangent },
          outTangent: { ...pt.outTangent },
        })),
      })),
    })),
    tracks: safe.tracks.map((tr) => ({
      ...tr,
      keyframes: tr.keyframes.map((kf) => ({
        frame: kf.frame,
        quad: kf.quad.map((pt) => ({ ...pt })),
        homography: kf.homography ? kf.homography.slice() : null,
        reprojectionError: kf.reprojectionError,
        valid: kf.valid,
      })),
    })),
    colorGrade: {
      ...safe.colorGrade,
      lift: [...safe.colorGrade.lift],
      gamma: [...safe.colorGrade.gamma],
      gain: [...safe.colorGrade.gain],
    },
    halation: {
      ...safe.halation,
      tint: [...safe.halation.tint],
    },
    grain: { ...safe.grain },
  };
}

function evalTrackAtFrame(track, frame) {
  const kfs = track.keyframes;
  if (!track.enabled || kfs.length === 0) return null;
  if (frame <= kfs[0].frame) {
    return {
      id: track.id,
      frame: kfs[0].frame,
      quad: kfs[0].quad.map((p) => ({ ...p })),
      homography: kfs[0].homography ? kfs[0].homography.slice() : null,
      valid: kfs[0].valid,
    };
  }
  const last = kfs[kfs.length - 1];
  if (frame >= last.frame) {
    return {
      id: track.id,
      frame: last.frame,
      quad: last.quad.map((p) => ({ ...p })),
      homography: last.homography ? last.homography.slice() : null,
      valid: last.valid,
    };
  }
  let lo = 0;
  let hi = kfs.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (kfs[mid].frame <= frame) lo = mid;
    else hi = mid;
  }
  const a = kfs[lo];
  const b = kfs[hi];
  if (frame === a.frame) {
    return {
      id: track.id,
      frame: a.frame,
      quad: a.quad.map((p) => ({ ...p })),
      homography: a.homography ? a.homography.slice() : null,
      valid: a.valid,
    };
  }
  const span = b.frame - a.frame;
  const u = span > 0 ? clamp((frame - a.frame) / span, 0, 1) : 1;
  const quad = a.quad.map((p, i) => ({
    x: normZero(lerp(p.x, b.quad[i].x, u)),
    y: normZero(lerp(p.y, b.quad[i].y, u)),
  }));
  const quadConvex = isStrictlyConvexQuad(quad);
  let homography = null;
  let homographyValid = true;
  if (a.homography && b.homography) {
    const hLin = a.homography.map((v, i) => normZero(lerp(v, b.homography[i], u)));
    if (isNonSingularHomography(hLin)) {
      homography = hLin;
    } else {
      const stepped = u < 0.5 ? a.homography : b.homography;
      const alt = u < 0.5 ? b.homography : a.homography;
      homography = isNonSingularHomography(stepped)
        ? stepped.slice()
        : (isNonSingularHomography(alt) ? alt.slice() : null);
      homographyValid = false;
    }
  } else if (a.homography) {
    homography = a.homography.slice();
  }
  return {
    id: track.id,
    frame,
    quad,
    homography,
    valid: a.valid && b.valid && quadConvex && homographyValid,
  };
}

function buildMaskInstanceMap(masks) {
  const byId = new Map(masks.map((m) => [m.id, m]));
  const built = new Map();
  const visiting = new Set();
  const build = (id, depth = 0) => {
    if (built.has(id)) return built.get(id);
    if (visiting.has(id)) {
      throw new RangeError(`Cyclic garbageMaskId reference detected involving mask "${id}"`);
    }
    if (depth > MAX_GARBAGE_MASK_DEPTH) {
      throw new RangeError(`Mask "${id}" garbageMaskId nesting exceeds maximum depth (${MAX_GARBAGE_MASK_DEPTH})`);
    }
    const def = byId.get(id);
    if (!def) return null;
    visiting.add(id);
    try {
      const garbageMask = def.garbageMaskId ? build(def.garbageMaskId, depth + 1) : null;
      const inst = new RotoscopeMask({
        id: def.id,
        name: def.name,
        enabled: def.enabled,
        fillRule: def.fillRule,
        inverted: def.inverted,
        featherPx: def.featherPx,
        featherPasses: def.featherPasses,
        supersample: def.supersample,
        segmentsPerCurve: def.segmentsPerCurve,
        garbageMask,
        garbageMaskMode: def.garbageMaskMode,
        keyframes: def.keyframes,
      });
      built.set(id, inst);
      return inst;
    } finally {
      visiting.delete(id);
    }
  };
  for (const m of masks) build(m.id, 0);
  return built;
}

/**
 * Pure O(log K) seek-invariant evaluation of a validated `fremion.compositor/v1` document.
 */
export function evaluateCompositorAtFrame(doc, frame = 0, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, EVAL_OPTS_KEYS, 'evaluateCompositorAtFrame.opts');
    if (opts.validate !== undefined && typeof opts.validate !== 'boolean') {
      throw new TypeError('evaluateCompositorAtFrame.opts.validate must be a boolean');
    }
  }
  const safe = opts?.validate === false ? doc : validateCompositorSidecar(doc);
  const f = assertFiniteRange(frame, 0, 10_000_000, 'evaluateCompositorAtFrame.frame');
  if (!safe.enabled) {
    return {
      schema: COMPOSITOR_SCHEMA,
      enabled: false,
      frame: f,
      activeLayers: [],
      masks: {},
      tracks: {},
      colorGrade: {
        ...safe.colorGrade,
        lift: [...safe.colorGrade.lift],
        gamma: [...safe.colorGrade.gamma],
        gain: [...safe.colorGrade.gain],
      },
      halation: {
        ...safe.halation,
        tint: [...safe.halation.tint],
      },
      grain: { ...safe.grain },
    };
  }

  const maskInstances = buildMaskInstanceMap(safe.masks);
  const masksOut = {};
  for (const m of safe.masks) {
    if (!m.enabled) continue;
    const inst = maskInstances.get(m.id);
    masksOut[m.id] = {
      id: m.id,
      fillRule: m.fillRule,
      inverted: m.inverted,
      featherPx: m.featherPx,
      featherPasses: m.featherPasses,
      supersample: m.supersample,
      segmentsPerCurve: m.segmentsPerCurve,
      garbageMaskId: m.garbageMaskId,
      garbageMaskMode: m.garbageMaskMode,
      controlPoints: inst.evaluateAtFrame(f),
    };
  }

  const tracksOut = {};
  for (const tr of safe.tracks) {
    const evalTr = evalTrackAtFrame(tr, f);
    if (evalTr) tracksOut[tr.id] = evalTr;
  }

  const activeLayers = safe.layers
    .filter((l) => l.enabled && f >= l.startFrame && f <= l.endFrame)
    .slice()
    .sort((a, b) => (a.zIndex - b.zIndex) || (a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)))
    .map((l) => ({ ...l }));

  return {
    schema: COMPOSITOR_SCHEMA,
    enabled: true,
    frame: f,
    activeLayers,
    masks: masksOut,
    tracks: tracksOut,
    colorGrade: {
      ...safe.colorGrade,
      lift: [...safe.colorGrade.lift],
      gamma: [...safe.colorGrade.gamma],
      gain: [...safe.colorGrade.gain],
    },
    halation: {
      ...safe.halation,
      tint: [...safe.halation.tint],
    },
    grain: { ...safe.grain },
  };
}

/**
 * Safely evaluate and store the compositor runtime descriptor on `stage._compositorState`
 * without mutating any unrelated Stage fields.
 */
export function applyCompositorSidecar(stage, doc, frame = 0, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, APPLY_OPTS_KEYS, 'applyCompositorSidecar.opts');
    if (opts.validate !== undefined && typeof opts.validate !== 'boolean') {
      throw new TypeError('applyCompositorSidecar.opts.validate must be a boolean');
    }
  }
  const safe = opts?.validate === false ? doc : validateCompositorSidecar(doc);
  const state = evaluateCompositorAtFrame(safe, frame, { validate: false });
  if (stage && typeof stage === 'object') {
    stage._compositorState = state;
  }
  return state;
}

/**
 * Merge a validated partial patch onto a compositor sidecar document, bumping `seq`
 * and re-validating the merged result atomically.
 */
function copyDefinedKeys(src) {
  const out = {};
  for (const key of Object.keys(src)) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  return out;
}

export function mergeCompositorPatch(currentDoc, patch) {
  const base = currentDoc ? cloneCompositorSidecar(currentDoc) : createDefaultCompositorSidecar(0);
  assertSafeObject(patch, TOP_KEYS, 'compositor patch');
  if (patch.schema !== undefined && patch.schema !== COMPOSITOR_SCHEMA) {
    throw makeError(400, `Unsupported compositor schema "${patch.schema}"`);
  }
  const definedPatch = copyDefinedKeys(patch);
  const merged = {
    ...base,
    ...definedPatch,
    schema: COMPOSITOR_SCHEMA,
    seq: patch.seq !== undefined ? patch.seq : base.seq + 1,
    colorGrade: patch.colorGrade !== undefined
      ? {
          ...base.colorGrade,
          ...(() => {
            assertSafeObject(patch.colorGrade, GRADE_KEYS, 'compositor patch.colorGrade');
            return copyDefinedKeys(patch.colorGrade);
          })(),
        }
      : base.colorGrade,
    halation: patch.halation !== undefined
      ? {
          ...base.halation,
          ...(() => {
            assertSafeObject(patch.halation, HALATION_KEYS, 'compositor patch.halation');
            return copyDefinedKeys(patch.halation);
          })(),
        }
      : base.halation,
    grain: patch.grain !== undefined
      ? {
          ...base.grain,
          ...(() => {
            assertSafeObject(patch.grain, GRAIN_KEYS, 'compositor patch.grain');
            return copyDefinedKeys(patch.grain);
          })(),
        }
      : base.grain,
  };
  return validateCompositorSidecar(merged);
}

export default {
  COMPOSITOR_SCHEMA,
  MAX_COMP_LAYERS,
  MAX_MASKS,
  MAX_MASK_KEYFRAMES,
  MAX_MASK_POINTS,
  MAX_TRACKS,
  MAX_TRACK_KEYFRAMES,
  createDefaultCompositorSidecar,
  validateCompositorSidecar,
  cloneCompositorSidecar,
  evaluateCompositorAtFrame,
  applyCompositorSidecar,
  mergeCompositorPatch,
};

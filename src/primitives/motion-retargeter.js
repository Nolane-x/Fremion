/**
 * Deterministic Browser-Safe Motion Retargeter (`MotionRetargeter`) — Wave 13 Milestone 4 (`W13-M4` / `ADR-070`)
 *
 * - 100% browser-safe pure JS ESM (zero `node:*`, `src/studio/*`, `src/render/*`, ML/Python/WASM/ONNX,
 *   unseeded randomness, or wall-clock timers).
 * - Accepts MediaPipe Pose 33-landmark arrays/maps, generic 2D/3D keypoint JSON streams, or
 *   extracted RGBA silhouette feature streams.
 * - Exact One-Euro adaptive low-pass filter & integer-rational Savitzky-Golay (`w5` / `w7` / `w9`).
 * - Exact FK angle inversion matching `StickCharacterRig._solveJoints()` sign conventions.
 * - Deterministic occlusion gap interpolation, foot-contact detection & anti-skate locking.
 * - Multi-channel Ramer-Douglas-Peucker simplification guaranteed `<= 512` keyframes emitting
 *   validated `fremion.motion/v2` sidecar documents.
 */

import { clamp, lerp, resolveEasing } from '../core/easing.js';
import {
  STICK_POSE_BONE_KEYS,
  STICK_PROP_SOCKETS,
  STICK_POSES,
} from './stick-character-rig.js';
import {
  VALID_CHARACTER_FPS,
  validateCharacterFps,
  validateCharacterExpression,
} from './stick-kinematics.js';

// ============================================================================
// Frozen Constants (Collision-Free Barrel Exports)
// ============================================================================

export const RETARGET_MAX_KEYFRAMES = 512;

export const FOOT_LOCK_DIAGNOSTICS_SYMBOL = Symbol.for('fremion.footLockDiagnostics');

const DEFAULT_SILHOUETTE_MAPPING = Object.freeze({
  silhouette_axis: 'torsoTilt',
  silhouette_centroid: 'pelvis',
  silhouette_velocity: 'hipR',
});

export const MEDIAPIPE_POSE_33_NAMES = Object.freeze([
  'nose',
  'left_eye_inner',
  'left_eye',
  'left_eye_outer',
  'right_eye_inner',
  'right_eye',
  'right_eye_outer',
  'left_ear',
  'right_ear',
  'mouth_left',
  'mouth_right',
  'left_shoulder',
  'right_shoulder',
  'left_elbow',
  'right_elbow',
  'left_wrist',
  'right_wrist',
  'left_pinky',
  'right_pinky',
  'left_index',
  'right_index',
  'left_thumb',
  'right_thumb',
  'left_hip',
  'right_hip',
  'left_knee',
  'right_knee',
  'left_ankle',
  'right_ankle',
  'left_heel',
  'right_heel',
  'left_foot_index',
  'right_foot_index',
]);

export const DEFAULT_MEDIAPIPE_BONE_MAPPING = Object.freeze({
  nose: 'head',
  left_shoulder: 'shoulderL',
  right_shoulder: 'shoulderR',
  left_elbow: 'elbowL',
  right_elbow: 'elbowR',
  left_wrist: 'handL',
  right_wrist: 'handR',
  left_hip: 'hipL',
  right_hip: 'hipR',
  left_knee: 'kneeL',
  right_knee: 'kneeR',
  left_ankle: 'footL',
  right_ankle: 'footR',
  left_heel: 'footL',
  right_heel: 'footR',
  left_foot_index: 'footL',
  right_foot_index: 'footR',
});

export const SAVITZKY_GOLAY_KERNELS = Object.freeze({
  w5: Object.freeze({
    coeffs: Object.freeze([-3, 12, 17, 12, -3]),
    denom: 35,
  }),
  w7: Object.freeze({
    coeffs: Object.freeze([-2, 3, 6, 7, 6, 3, -2]),
    denom: 21,
  }),
  w9: Object.freeze({
    coeffs: Object.freeze([-21, 14, 39, 54, 59, 54, 39, 14, -21]),
    denom: 231,
  }),
});

// Exact local duplicates of `HARD_JOINT_LIMITS` / `DEFAULT_JOINT_CONSTRAINTS` in
// `src/studio/w12/sidecars/motion-sidecar.js` (zero static `src/studio/*` import).
export const RETARGET_HARD_JOINT_LIMITS = Object.freeze({
  torsoTilt: Object.freeze({ minAngle: -1.8, maxAngle: 1.8, twistLimit: 0.8, rule: 'spine' }),
  headTilt: Object.freeze({ minAngle: -1.5, maxAngle: 1.5, twistLimit: 1.1, rule: 'spine' }),
  shoulderL: Object.freeze({ minAngle: -Math.PI, maxAngle: Math.PI, twistLimit: 1.8, rule: 'ball' }),
  elbowL: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.9, rule: 'hinge' }),
  shoulderR: Object.freeze({ minAngle: -Math.PI, maxAngle: Math.PI, twistLimit: 1.8, rule: 'ball' }),
  elbowR: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.9, rule: 'hinge' }),
  hipL: Object.freeze({ minAngle: -2.6, maxAngle: 2.6, twistLimit: 1.2, rule: 'ball' }),
  kneeL: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.6, rule: 'hinge' }),
  hipR: Object.freeze({ minAngle: -2.6, maxAngle: 2.6, twistLimit: 1.2, rule: 'ball' }),
  kneeR: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.6, rule: 'hinge' }),
});

export const RETARGET_DEFAULT_JOINT_CONSTRAINTS = Object.freeze({
  torsoTilt: Object.freeze({ minAngle: -1.1, maxAngle: 1.2, twistLimit: 0.4, rule: 'spine' }),
  headTilt: Object.freeze({ minAngle: -0.9, maxAngle: 0.9, twistLimit: 0.6, rule: 'spine' }),
  shoulderL: Object.freeze({ minAngle: -2.6, maxAngle: 2.9, twistLimit: 1.2, rule: 'ball' }),
  elbowL: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.5, rule: 'hinge' }),
  shoulderR: Object.freeze({ minAngle: -2.6, maxAngle: 2.9, twistLimit: 1.2, rule: 'ball' }),
  elbowR: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.5, rule: 'hinge' }),
  hipL: Object.freeze({ minAngle: -1.8, maxAngle: 2.0, twistLimit: 0.7, rule: 'ball' }),
  kneeL: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.35, rule: 'hinge' }),
  hipR: Object.freeze({ minAngle: -1.8, maxAngle: 2.0, twistLimit: 0.7, rule: 'ball' }),
  kneeR: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.35, rule: 'hinge' }),
});

const BONE_KEY_SET = new Set(STICK_POSE_BONE_KEYS);
const SOCKET_SET = new Set(STICK_PROP_SOCKETS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const MOTION_SCHEMA = 'fremion.motion/v2';
const MEDIAPIPE_INDEX_BY_NAME = new Map(MEDIAPIPE_POSE_33_NAMES.map((name, idx) => [name, idx]));
const ALLOWED_RULES_BY_HARD_RULE = Object.freeze({
  hinge: new Set(['hinge']),
  spine: new Set(['spine', 'ball']),
  ball: new Set(['ball']),
});

// ============================================================================
// Pure Validation & Math Helpers
// ============================================================================

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function sliceCodePoints(str, max) {
  if (!str || max <= 0) return '';
  // Enforce <= max UTF-16 code units without splitting surrogate pairs so strings
  // stay lone-surrogate-free across both this module and motion-sidecar.js `.slice(0, max)`.
  let out = '';
  let units = 0;
  for (const ch of str) {
    if (units + ch.length > max) break;
    out += ch;
    units += ch.length;
  }
  return out;
}

function unwrapAngleModPi(angle, ref) {
  let d = (angle - ref) % Math.PI;
  if (d > Math.PI * 0.5) d -= Math.PI;
  else if (d < -Math.PI * 0.5) d += Math.PI;
  return ref + d;
}

function partitionContiguousFrameRuns(items) {
  const runs = [];
  if (items.length === 0) return runs;
  let start = 0;
  for (let i = 1; i < items.length; i += 1) {
    if (items[i].frame - items[i - 1].frame !== 1) {
      runs.push([start, i]);
      start = i;
    }
  }
  runs.push([start, items.length]);
  return runs;
}

function normZero(n) {
  return Object.is(n, -0) || Math.abs(n) < 1e-12 ? 0 : n;
}

function roundNum(val, digits = 4) {
  const f = 10 ** digits;
  return normZero(Math.round(val * f) / f);
}

function wrapAngle(a) {
  return normZero(Math.atan2(Math.sin(a), Math.cos(a)));
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertFinite(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a number, got ${val === null ? 'null' : typeof val}`);
  }
  if (!Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, label) {
  const n = assertFinite(val, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return n;
}

function assertNonNegFinite(val, label) {
  const n = assertFinite(val, label);
  if (n < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return n;
}

function assertUnitInterval(val, label) {
  const n = assertFinite(val, label);
  if (n < 0 || n > 1) {
    throw new RangeError(`${label} must be in [0, 1], got ${val}`);
  }
  return n;
}

function assertIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function assertSafeId(raw, label) {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string identifier`);
  }
  const clean = nfc(raw).trim();
  if (!SAFE_ID_RE.test(clean) || FORBIDDEN_KEYS.has(clean)) {
    throw new RangeError(`Invalid identifier "${clean}" in ${label}`);
  }
  return clean;
}

function assertSafeObjectKeys(obj, label) {
  for (const k of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(k)) {
      throw new RangeError(`Forbidden prototype key "${k}" in ${label}`);
    }
  }
}

function cloneJointConstraints(raw, label = 'jointConstraints') {
  const src = raw ?? RETARGET_HARD_JOINT_LIMITS;
  if (!isPlainObject(src)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  assertSafeObjectKeys(src, label);
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    const hard = RETARGET_HARD_JOINT_LIMITS[bone];
    const c = Object.hasOwn(src, bone) && src[bone] != null ? src[bone] : hard;
    if (!isPlainObject(c)) {
      throw new TypeError(`${label}.${bone} must be a plain object`);
    }
    assertSafeObjectKeys(c, `${label}.${bone}`);
    const minAngle = c.minAngle !== undefined ? assertFinite(c.minAngle, `${label}.${bone}.minAngle`) : hard.minAngle;
    const maxAngle = c.maxAngle !== undefined ? assertFinite(c.maxAngle, `${label}.${bone}.maxAngle`) : hard.maxAngle;
    const effMin = Math.max(hard.minAngle, minAngle);
    const effMax = Math.min(hard.maxAngle, maxAngle);
    if (effMin > effMax) {
      throw new RangeError(`${label}.${bone} range [${minAngle}, ${maxAngle}] does not intersect hard limits [${hard.minAngle}, ${hard.maxAngle}]`);
    }
    const twistLimit = c.twistLimit !== undefined
      ? clamp(assertNonNegFinite(c.twistLimit, `${label}.${bone}.twistLimit`), 0, hard.twistLimit)
      : hard.twistLimit;
    const rule = c.rule !== undefined ? nfc(c.rule).trim() : hard.rule;
    const allowedRules = ALLOWED_RULES_BY_HARD_RULE[hard.rule];
    if (!allowedRules || !allowedRules.has(rule)) {
      throw new RangeError(`${label}.${bone}.rule "${rule}" is invalid for "${bone}"`);
    }
    out[bone] = {
      minAngle: normZero(effMin),
      maxAngle: normZero(effMax),
      twistLimit: normZero(twistLimit),
      rule,
    };
  }
  return out;
}

function validateMapping(raw, label = 'mapping') {
  const src = raw ?? DEFAULT_MEDIAPIPE_BONE_MAPPING;
  if (!isPlainObject(src)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  assertSafeObjectKeys(src, label);
  const out = {};
  for (const k of Object.getOwnPropertyNames(src)) {
    const cleanKey = sliceCodePoints(nfc(k).trim(), 64);
    if (!cleanKey || FORBIDDEN_KEYS.has(cleanKey)) {
      throw new RangeError(`Invalid mapping key "${k}" in ${label}`);
    }
    const target = src[k];
    if (typeof target !== 'string') {
      throw new TypeError(`${label}.${k} must be a string`);
    }
    const cleanT = nfc(target).trim();
    if (!BONE_KEY_SET.has(cleanT) && !SOCKET_SET.has(cleanT)) {
      throw new RangeError(`${label}.${k} target "${cleanT}" must be a valid bone key or prop socket`);
    }
    out[cleanKey] = cleanT;
  }
  return out;
}

function snapCharacterFps(fps) {
  let best = VALID_CHARACTER_FPS[0];
  let bestDist = Math.abs(fps - best);
  for (let i = 1; i < VALID_CHARACTER_FPS.length; i += 1) {
    const cand = VALID_CHARACTER_FPS[i];
    const dist = Math.abs(fps - cand);
    if (dist < bestDist) {
      best = cand;
      bestDist = dist;
    }
  }
  return best;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return (sorted.length & 1) === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function normalizeFacing(raw, label = 'facing') {
  if (raw !== 1 && raw !== -1) {
    throw new RangeError(`${label} must be 1 or -1, got ${raw}`);
  }
  return raw;
}

function validateEasingOption(raw, defaultEasing = 'linear') {
  if (raw === undefined || raw === null) return defaultEasing;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new TypeError('easing must be a non-empty string');
  }
  const clean = nfc(raw).trim();
  resolveEasing(clean);
  return clean;
}

function validateOneEuroOption(raw) {
  if (raw === undefined || raw === false || raw === true) {
    return { enabled: raw !== false, opts: {} };
  }
  if (!isPlainObject(raw)) {
    throw new TypeError('oneEuro must be a boolean or plain object');
  }
  assertSafeObjectKeys(raw, 'oneEuro');
  const opts = {};
  if (raw.fps !== undefined) opts.fps = assertPositiveFinite(raw.fps, 'oneEuro.fps');
  if (raw.minCutoff !== undefined) opts.minCutoff = assertPositiveFinite(raw.minCutoff, 'oneEuro.minCutoff');
  if (raw.beta !== undefined) opts.beta = assertNonNegFinite(raw.beta, 'oneEuro.beta');
  if (raw.dCutoff !== undefined) opts.dCutoff = assertPositiveFinite(raw.dCutoff, 'oneEuro.dCutoff');
  return { enabled: true, opts };
}

function validateFootLockOption(raw) {
  if (raw === undefined || raw === false || raw === true) {
    return { enabled: raw !== false, opts: {} };
  }
  if (!isPlainObject(raw)) {
    throw new TypeError('footLock must be a boolean or plain object');
  }
  assertSafeObjectKeys(raw, 'footLock');
  const opts = {};
  if (raw.minFrames !== undefined) {
    opts.minFrames = assertIntRange(raw.minFrames, 1, 100_000, 'footLock.minFrames');
  }
  if (raw.velocityThreshold !== undefined) {
    opts.velocityThreshold = assertNonNegFinite(raw.velocityThreshold, 'footLock.velocityThreshold');
  }
  if (raw.floorTolerance !== undefined) {
    opts.floorTolerance = assertNonNegFinite(raw.floorTolerance, 'footLock.floorTolerance');
  }
  if (raw.floorY !== undefined && raw.floorY !== null) {
    opts.floorY = assertFinite(raw.floorY, 'footLock.floorY');
  }
  if (raw.releaseBlendFrames !== undefined) {
    opts.releaseBlendFrames = assertIntRange(raw.releaseBlendFrames, 0, 1000, 'footLock.releaseBlendFrames');
  }
  return { enabled: true, opts };
}

/**
 * Validate retargeting & sidecar-emission options up-front without running any
 * stream processing or spawning FFmpeg/FFprobe. Shared by `retargetPoseStreamToMotion`,
 * `retargetSilhouetteStreamToMotion`, and `extractVideoToMotionSidecar`.
 */
export function validateRetargetSidecarOptions(opts = {}, defaults = {}) {
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('retarget sidecar opts must be a plain object');
  }
  if (defaults !== undefined && defaults !== null && !isPlainObject(defaults)) {
    throw new TypeError('retarget sidecar defaults must be a plain object');
  }
  const o = opts ?? {};
  const d = defaults ?? {};
  assertSafeObjectKeys(o, 'opts');

  const fps = o.fps !== undefined ? assertFinite(o.fps, 'fps') : null;
  if (fps !== null && (fps < 1 || fps > 240)) {
    throw new RangeError(`fps must be in [1, 240], got ${fps}`);
  }
  const rigId = assertSafeId(o.rigId ?? d.rigId ?? 'actor_1', 'rigId');
  const name = o.name ?? rigId;
  const layerId = assertSafeId(o.layerId ?? d.layerId ?? 'retarget_base', 'layerId');
  const layerName = o.layerName ?? d.layerName ?? 'Retargeted Pose';
  const sourceRef = o.sourceRef ?? d.sourceRef ?? 'pose-stream.json';
  const confidenceMin = o.confidenceMin !== undefined
    ? assertUnitInterval(o.confidenceMin, 'confidenceMin')
    : 0.5;
  const expression = o.expression !== undefined
    ? validateCharacterExpression(o.expression)
    : 'neutral';
  const space = o.space ?? '2d';
  if (space !== '2d' && space !== '2.5d' && space !== '3d') {
    throw new RangeError(`Invalid space "${space}"; expected '2d', '2.5d', or '3d'`);
  }
  const seq = o.seq !== undefined ? assertIntRange(o.seq, 0, Number.MAX_SAFE_INTEGER, 'seq') : 1;
  const charFps = o.characterFps !== undefined ? validateCharacterFps(o.characterFps) : null;
  const easing = validateEasingOption(o.easing, 'linear');
  const maxKeyframes = o.maxKeyframes !== undefined
    ? assertIntRange(o.maxKeyframes, 2, RETARGET_MAX_KEYFRAMES, 'maxKeyframes')
    : RETARGET_MAX_KEYFRAMES;
  const epsilon = o.epsilon !== undefined ? assertNonNegFinite(o.epsilon, 'epsilon') : 0.015;
  const jointConstraints = cloneJointConstraints(o.jointConstraints ?? RETARGET_HARD_JOINT_LIMITS, 'jointConstraints');
  const hasCustomMapping = o.mapping !== undefined && o.mapping !== null;
  const mapping = validateMapping(o.mapping ?? d.mapping, 'mapping');
  const fixedFacing = o.facing !== undefined ? normalizeFacing(o.facing, 'facing') : undefined;
  const sgWindow = o.savitzkyGolay === false || o.savitzkyGolay === null
    ? null
    : (o.savitzkyGolay ?? 5);
  if (sgWindow !== null && sgWindow !== 5 && sgWindow !== 7 && sgWindow !== 9) {
    throw new RangeError(`savitzkyGolay must be 5, 7, 9, or false/null, got ${String(sgWindow)}`);
  }
  const oneEuro = validateOneEuroOption(o.oneEuro);
  const footLock = validateFootLockOption(o.footLock);
  if (o.onFootLockDiagnostic !== undefined && typeof o.onFootLockDiagnostic !== 'function') {
    throw new TypeError(`onFootLockDiagnostic must be a function, got ${typeof o.onFootLockDiagnostic}`);
  }

  return {
    fps,
    rigId,
    name,
    layerId,
    layerName,
    sourceRef,
    confidenceMin,
    expression,
    space,
    seq,
    charFps,
    easing,
    maxKeyframes,
    epsilon,
    jointConstraints,
    hasCustomMapping,
    mapping,
    fixedFacing,
    sgWindow,
    useOneEuro: oneEuro.enabled,
    oneEuroOpts: oneEuro.opts,
    useFootLock: footLock.enabled,
    footLockOpts: footLock.opts,
    onFootLockDiagnostic: o.onFootLockDiagnostic ?? null,
  };
}

function buildCustomMappingIndex(mapping) {
  const byTarget = new Map();
  const targetBySource = new Map();
  if (!mapping) return { byTarget, targetBySource };
  for (const [srcName, target] of Object.entries(mapping)) {
    targetBySource.set(srcName, target);
    let list = byTarget.get(target);
    if (!list) {
      list = [];
      byTarget.set(target, list);
    }
    list.push(srcName);
  }
  return { byTarget, targetBySource };
}

function resolveCandidateNames(customIndex, targetKeys, fallbackNames) {
  if (!customIndex || customIndex.byTarget.size === 0) return fallbackNames;
  const { byTarget, targetBySource } = customIndex;
  const targetSet = new Set(targetKeys);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < targetKeys.length; i += 1) {
    const mapped = byTarget.get(targetKeys[i]);
    if (!mapped) continue;
    for (let j = 0; j < mapped.length; j += 1) {
      if (!seen.has(mapped[j])) {
        seen.add(mapped[j]);
        out.push(mapped[j]);
      }
    }
  }
  for (let i = 0; i < fallbackNames.length; i += 1) {
    const fb = fallbackNames[i];
    const remappedTarget = targetBySource.get(fb);
    if (remappedTarget !== undefined && !targetSet.has(remappedTarget)) continue;
    if (!seen.has(fb)) {
      seen.add(fb);
      out.push(fb);
    }
  }
  return out;
}

// ============================================================================
// 1. Anatomical Hard-Limit Clamping (Mirrors `motion-sidecar.js`)
// ============================================================================

/**
 * Clamp all 10 StickCharacterRig bone angles against `jointConstraints` intersected
 * with `RETARGET_HARD_JOINT_LIMITS`. Non-mutating; throws loudly on non-finite bones.
 */
export function clampPoseToHardLimits(pose, jointConstraints = RETARGET_HARD_JOINT_LIMITS) {
  if (pose !== undefined && pose !== null && !isPlainObject(pose)) {
    throw new TypeError('clampPoseToHardLimits pose must be a plain object');
  }
  const src = pose ?? {};
  assertSafeObjectKeys(src, 'clampPoseToHardLimits.pose');
  for (const key of Object.getOwnPropertyNames(src)) {
    if (!BONE_KEY_SET.has(key)) {
      throw new RangeError(`Unknown bone key "${key}" in clampPoseToHardLimits.pose`);
    }
    if (src[key] !== undefined) {
      assertFinite(src[key], `pose.${key}`);
    }
  }
  const limits = cloneJointConstraints(jointConstraints, 'clampPoseToHardLimits.jointConstraints');
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    const raw = Object.hasOwn(src, bone) && src[bone] !== undefined
      ? src[bone]
      : STICK_POSES.idle[bone];
    const c = limits[bone];
    out[bone] = normZero(clamp(raw, c.minAngle, c.maxAngle));
  }
  return out;
}

// ============================================================================
// 2. Deterministic Signal Filters (One-Euro & Savitzky-Golay w5/w7/w9)
// ============================================================================

function oneEuroAlpha(cutoff, dt) {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
}

function classifySeriesKind(samples, label) {
  if (!Array.isArray(samples)) {
    throw new TypeError(`${label} must be an array`);
  }
  if (samples.length === 0) return { kind: 'empty', hasZ: false };
  const first = samples[0];
  if (typeof first === 'number') {
    for (let i = 0; i < samples.length; i += 1) {
      assertFinite(samples[i], `${label}[${i}]`);
    }
    return { kind: 'scalar', hasZ: false };
  }
  if (isPlainObject(first)) {
    let hasZ = false;
    for (let i = 0; i < samples.length; i += 1) {
      const item = samples[i];
      if (!isPlainObject(item)) {
        throw new TypeError(`${label}[${i}] must be a { x, y, z? } plain object`);
      }
      assertSafeObjectKeys(item, `${label}[${i}]`);
      assertFinite(item.x, `${label}[${i}].x`);
      assertFinite(item.y, `${label}[${i}].y`);
      if (item.z !== undefined) {
        assertFinite(item.z, `${label}[${i}].z`);
        hasZ = true;
      }
    }
    if (hasZ) {
      for (let i = 0; i < samples.length; i += 1) {
        if (samples[i].z === undefined) {
          throw new TypeError(`${label}[${i}].z must be present across all samples when z channel is used`);
        }
      }
    }
    return { kind: 'vec', hasZ };
  }
  throw new TypeError(`${label}[0] must be a finite number or { x, y, z? } object`);
}

function filterOneEuroScalarArray(values, fps, minCutoff, beta, dCutoff) {
  const dt = 1 / fps;
  const aD = oneEuroAlpha(dCutoff, dt);
  const out = new Array(values.length);
  let xHat = values[0];
  let dxHat = 0;
  out[0] = normZero(xHat);
  for (let i = 1; i < values.length; i += 1) {
    const x = values[i];
    const dx = (x - xHat) * fps;
    dxHat = aD * dx + (1 - aD) * dxHat;
    const cutoff = minCutoff + beta * Math.abs(dxHat);
    const a = oneEuroAlpha(cutoff, dt);
    xHat = a * x + (1 - a) * xHat;
    out[i] = normZero(xHat);
  }
  return out;
}

/**
 * Deterministic One-Euro adaptive low-pass filter (Casiez et al. 2012) evaluated
 * with fixed `dt = 1 / fps`. Supports `number[]` or `{ x, y, z? }[]`; non-mutating.
 */
export function filterOneEuroSeries(samples, opts = {}) {
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('filterOneEuroSeries opts must be a plain object');
  }
  const o = opts ?? {};
  const fps = o.fps !== undefined ? assertPositiveFinite(o.fps, 'filterOneEuroSeries.fps') : 60;
  const minCutoff = o.minCutoff !== undefined ? assertPositiveFinite(o.minCutoff, 'filterOneEuroSeries.minCutoff') : 1.0;
  const beta = o.beta !== undefined ? assertNonNegFinite(o.beta, 'filterOneEuroSeries.beta') : 0.05;
  const dCutoff = o.dCutoff !== undefined ? assertPositiveFinite(o.dCutoff, 'filterOneEuroSeries.dCutoff') : 1.0;

  const { kind, hasZ } = classifySeriesKind(samples, 'filterOneEuroSeries.samples');
  if (kind === 'empty') return [];
  if (kind === 'scalar') {
    return filterOneEuroScalarArray(samples, fps, minCutoff, beta, dCutoff);
  }

  const fx = filterOneEuroScalarArray(samples.map((p) => p.x), fps, minCutoff, beta, dCutoff);
  const fy = filterOneEuroScalarArray(samples.map((p) => p.y), fps, minCutoff, beta, dCutoff);
  const fz = hasZ
    ? filterOneEuroScalarArray(samples.map((p) => p.z), fps, minCutoff, beta, dCutoff)
    : null;

  return samples.map((p, i) => {
    const next = { ...p, x: fx[i], y: fy[i] };
    if (fz) next.z = fz[i];
    return next;
  });
}

function convolveSavitzkyGolayScalar(values, kernel) {
  const n = values.length;
  const coeffs = kernel.coeffs;
  const denom = kernel.denom;
  const half = (coeffs.length - 1) >> 1;
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    for (let k = -half; k <= half; k += 1) {
      let idx = i + k;
      if (idx < 0) idx = 0;
      else if (idx >= n) idx = n - 1;
      sum += coeffs[k + half] * values[idx];
    }
    out[i] = normZero(sum / denom);
  }
  return out;
}

/**
 * Exact integer-rational Savitzky-Golay smoothing (`windowSize` in `{5, 7, 9}`).
 * Preserves polynomials up to degree 2/3 exactly on interior samples; non-mutating.
 */
export function applySavitzkyGolay(samples, windowSize = 5) {
  let kernel;
  if (windowSize === 5) kernel = SAVITZKY_GOLAY_KERNELS.w5;
  else if (windowSize === 7) kernel = SAVITZKY_GOLAY_KERNELS.w7;
  else if (windowSize === 9) kernel = SAVITZKY_GOLAY_KERNELS.w9;
  else {
    throw new RangeError(`applySavitzkyGolay windowSize must be 5, 7, or 9, got ${String(windowSize)}`);
  }

  const { kind, hasZ } = classifySeriesKind(samples, 'applySavitzkyGolay.samples');
  if (kind === 'empty') return [];
  if (kind === 'scalar') {
    return convolveSavitzkyGolayScalar(samples, kernel);
  }

  const fx = convolveSavitzkyGolayScalar(samples.map((p) => p.x), kernel);
  const fy = convolveSavitzkyGolayScalar(samples.map((p) => p.y), kernel);
  const fz = hasZ
    ? convolveSavitzkyGolayScalar(samples.map((p) => p.z), kernel)
    : null;

  return samples.map((p, i) => {
    const next = { ...p, x: fx[i], y: fy[i] };
    if (fz) next.z = fz[i];
    return next;
  });
}

// ============================================================================
// 3. Landmark Normalization & Occlusion Gap Interpolation
// ============================================================================

function getRawConfidence(lm) {
  if (!lm || typeof lm !== 'object') return 0;
  if (lm.visibility !== undefined) return lm.visibility;
  if (lm.confidence !== undefined) return lm.confidence;
  return 1;
}

function isValidLandmarkEntry(lm, confidenceMin) {
  if (!isPlainObject(lm)) return false;
  if (typeof lm.x !== 'number' || !Number.isFinite(lm.x)) return false;
  if (typeof lm.y !== 'number' || !Number.isFinite(lm.y)) return false;
  if (lm.z !== undefined && (typeof lm.z !== 'number' || !Number.isFinite(lm.z))) return false;
  const conf = getRawConfidence(lm);
  if (typeof conf !== 'number' || !Number.isFinite(conf)) return false;
  return conf >= confidenceMin;
}

function cloneLandmark(lm) {
  if (!lm || !isPlainObject(lm)) return null;
  const out = { ...lm };
  if (typeof out.x === 'number' && Number.isFinite(out.x)) out.x = normZero(out.x);
  if (typeof out.y === 'number' && Number.isFinite(out.y)) out.y = normZero(out.y);
  if (typeof out.z === 'number' && Number.isFinite(out.z)) out.z = normZero(out.z);
  return out;
}

function hasFiniteLandmarkCoords(lm) {
  if (!lm || !isPlainObject(lm)) return false;
  if (typeof lm.x !== 'number' || !Number.isFinite(lm.x)) return false;
  if (typeof lm.y !== 'number' || !Number.isFinite(lm.y)) return false;
  if (lm.z !== undefined && (typeof lm.z !== 'number' || !Number.isFinite(lm.z))) return false;
  return true;
}

function sanitizeInvalidLandmark(lm) {
  if (!lm || !isPlainObject(lm)) return null;
  const out = { ...lm };
  out.x = typeof out.x === 'number' && Number.isFinite(out.x) ? normZero(out.x) : null;
  out.y = typeof out.y === 'number' && Number.isFinite(out.y) ? normZero(out.y) : null;
  if (Object.hasOwn(out, 'z')) {
    if (out.z === undefined) {
      delete out.z;
    } else {
      out.z = typeof out.z === 'number' && Number.isFinite(out.z) ? normZero(out.z) : null;
    }
  }
  const coordsOk = out.x !== null && out.y !== null && (!Object.hasOwn(out, 'z') || out.z !== null);
  if (!coordsOk || (out.visibility !== undefined && (typeof out.visibility !== 'number' || !Number.isFinite(out.visibility)))) {
    delete out.visibility;
  }
  out.confidence = 0;
  out.interpolated = false;
  return out;
}

function isStreamFrameWrapper(item) {
  return isPlainObject(item) && Object.hasOwn(item, 'landmarks');
}

function getFrameIndexValue(item, fallbackIdx, isWrapped) {
  if (isWrapped && item.frame !== undefined) {
    return assertFinite(item.frame, `frames[${fallbackIdx}].frame`);
  }
  return fallbackIdx;
}

/**
 * Deterministically interpolate missing or low-confidence landmark entries across a
 * frame sequence, keeping explicit `confidence` / `interpolated` provenance.
 * Supports either `[{ frame, landmarks }]` stream frames or raw landmark frames.
 */
export function fillOcclusionGaps(frames, opts = {}) {
  if (!Array.isArray(frames)) {
    throw new TypeError('fillOcclusionGaps frames must be an array');
  }
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('fillOcclusionGaps opts must be a plain object');
  }
  if (frames.length === 0) return [];
  const o = opts ?? {};
  const confidenceMin = o.confidenceMin !== undefined
    ? assertUnitInterval(o.confidenceMin, 'fillOcclusionGaps.confidenceMin')
    : 0.5;

  const firstNonNull = frames.find((f) => f !== null && f !== undefined);
  if (firstNonNull === undefined) {
    return frames.map(() => null);
  }
  const isWrapped = isStreamFrameWrapper(firstNonNull);
  const frameCoords = new Array(frames.length);
  const rawContainers = new Array(frames.length);

  let mode = null; // 'array' | 'object'
  let arrayLen = 0;
  const keySet = new Set();

  for (let i = 0; i < frames.length; i += 1) {
    const item = frames[i];
    if (isWrapped) {
      if (!isPlainObject(item)) {
        throw new TypeError(`fillOcclusionGaps frames[${i}] must be a { frame, landmarks } object`);
      }
      assertSafeObjectKeys(item, `frames[${i}]`);
    }
    frameCoords[i] = getFrameIndexValue(item, i, isWrapped);
    if (i > 0 && frameCoords[i] <= frameCoords[i - 1]) {
      throw new RangeError(`fillOcclusionGaps frames must have strictly ascending frame indices (${frameCoords[i]} <= ${frameCoords[i - 1]})`);
    }
    const container = isWrapped ? item.landmarks : item;
    rawContainers[i] = container;
    if (container === null || container === undefined) continue;
    if (Array.isArray(container)) {
      if (mode === 'object') {
        throw new TypeError('fillOcclusionGaps cannot mix array and object landmark containers');
      }
      mode = 'array';
      if (container.length > arrayLen) arrayLen = container.length;
    } else if (isPlainObject(container)) {
      if (mode === 'array') {
        throw new TypeError('fillOcclusionGaps cannot mix array and object landmark containers');
      }
      assertSafeObjectKeys(container, `frames[${i}].landmarks`);
      mode = 'object';
      for (const k of Object.getOwnPropertyNames(container)) keySet.add(k);
    } else {
      throw new TypeError(`fillOcclusionGaps frames[${i}] landmarks must be an array, plain object, or null`);
    }
  }

  if (mode === null) {
    return frames.map((item) => (isWrapped ? { ...item, landmarks: null } : null));
  }

  const keys = mode === 'array'
    ? Array.from({ length: arrayLen }, (_, idx) => idx)
    : [...keySet];

  const outContainers = Array.from(
    { length: frames.length },
    () => (mode === 'array' ? new Array(arrayLen).fill(null) : {}),
  );

  for (const key of keys) {
    const validIndices = [];
    for (let i = 0; i < frames.length; i += 1) {
      const container = rawContainers[i];
      if (!container) continue;
      const lm = mode === 'array' ? container[key] : (Object.hasOwn(container, key) ? container[key] : undefined);
      if (isValidLandmarkEntry(lm, confidenceMin)) {
        validIndices.push(i);
      }
    }

    if (validIndices.length === 0) {
      for (let i = 0; i < frames.length; i += 1) {
        const container = rawContainers[i];
        const lm = container
          ? (mode === 'array' ? container[key] : (Object.hasOwn(container, key) ? container[key] : undefined))
          : null;
        if (lm !== undefined && lm !== null) {
          outContainers[i][key] = sanitizeInvalidLandmark(lm);
        } else if (mode === 'array') {
          outContainers[i][key] = null;
        }
      }
      continue;
    }

    let cursor = 0;
    const firstIdx = validIndices[0];
    const lastIdx = validIndices[validIndices.length - 1];

    for (let i = 0; i < frames.length; i += 1) {
      const container = rawContainers[i];
      const origLm = container
        ? (mode === 'array' ? container[key] : (Object.hasOwn(container, key) ? container[key] : undefined))
        : null;

      if (i === validIndices[cursor]) {
        const obs = cloneLandmark(origLm);
        const obsConf = clamp(getRawConfidence(origLm), 0, 1);
        obs.confidence = normZero(obsConf);
        obs.interpolated = false;
        outContainers[i][key] = obs;
        if (cursor < validIndices.length - 1) cursor += 1;
        continue;
      }

      const coordsOk = hasFiniteLandmarkCoords(origLm);
      const rawConfVal = coordsOk ? getRawConfidence(origLm) : 0;
      const rawConf = coordsOk && typeof rawConfVal === 'number' && Number.isFinite(rawConfVal)
        ? normZero(clamp(rawConfVal, 0, 1))
        : 0;
      const preserveVis = coordsOk && origLm.visibility !== undefined
        && typeof origLm.visibility === 'number' && Number.isFinite(origLm.visibility);

      if (i < firstIdx) {
        const nextLm = rawContainers[firstIdx][key];
        const filled = { x: normZero(nextLm.x), y: normZero(nextLm.y) };
        if (typeof nextLm.z === 'number' && Number.isFinite(nextLm.z)) filled.z = normZero(nextLm.z);
        if (preserveVis) {
          filled.visibility = origLm.visibility;
        }
        filled.confidence = rawConf;
        filled.interpolated = true;
        outContainers[i][key] = filled;
      } else if (i > lastIdx) {
        const prevLm = rawContainers[lastIdx][key];
        const filled = { x: normZero(prevLm.x), y: normZero(prevLm.y) };
        if (typeof prevLm.z === 'number' && Number.isFinite(prevLm.z)) filled.z = normZero(prevLm.z);
        if (preserveVis) {
          filled.visibility = origLm.visibility;
        }
        filled.confidence = rawConf;
        filled.interpolated = true;
        outContainers[i][key] = filled;
      } else {
        const nextIdx = validIndices[cursor];
        const prevIdx = validIndices[cursor - 1];
        const prevLm = rawContainers[prevIdx][key];
        const nextLm = rawContainers[nextIdx][key];
        const span = frameCoords[nextIdx] - frameCoords[prevIdx];
        const u = span > 0 ? (frameCoords[i] - frameCoords[prevIdx]) / span : 0;
        const filled = {
          x: normZero(lerp(prevLm.x, nextLm.x, u)),
          y: normZero(lerp(prevLm.y, nextLm.y, u)),
        };
        if (
          typeof prevLm.z === 'number' && Number.isFinite(prevLm.z)
          && typeof nextLm.z === 'number' && Number.isFinite(nextLm.z)
        ) {
          filled.z = normZero(lerp(prevLm.z, nextLm.z, u));
        }
        if (preserveVis) {
          filled.visibility = origLm.visibility;
        }
        filled.confidence = rawConf;
        filled.interpolated = true;
        outContainers[i][key] = filled;
      }
    }
  }

  return frames.map((item, i) => (isWrapped
    ? { ...item, landmarks: outContainers[i] }
    : outContainers[i]));
}

// ============================================================================
// 4. Foot-Contact Window Detection & Anti-Skate Locking
// ============================================================================

function normalizeFootTrack(footTrack, label) {
  if (!Array.isArray(footTrack)) {
    throw new TypeError(`${label} must be an array`);
  }
  const out = new Array(footTrack.length);
  for (let i = 0; i < footTrack.length; i += 1) {
    const pt = footTrack[i];
    if (!isPlainObject(pt)) {
      throw new TypeError(`${label}[${i}] must be a { frame?, x, y } plain object`);
    }
    assertSafeObjectKeys(pt, `${label}[${i}]`);
    const frame = pt.frame !== undefined ? assertFinite(pt.frame, `${label}[${i}].frame`) : i;
    const x = assertFinite(pt.x, `${label}[${i}].x`);
    const y = assertFinite(pt.y, `${label}[${i}].y`);
    if (i > 0 && frame <= out[i - 1].frame) {
      throw new RangeError(`${label} frame indices must be strictly ascending (${frame} <= ${out[i - 1].frame})`);
    }
    out[i] = { ...pt, frame, x, y };
  }
  return out;
}

/**
 * Detect grounded foot-contact windows using per-frame velocity threshold and
 * floor-height proximity. Returns frozen `[{ startFrame, endFrame, anchorX, anchorY }]`.
 * When `opts.velocityThreshold` is omitted, uses a scale-aware bbox heuristic:
 * `Math.max(1e-4, trackSpan * 0.015)` for normalized coordinates (`maxCoord <= 2`),
 * and `2.0` px/frame for pixel-scale coordinates (`trackSpan > 2 || maxCoord > 2`).
 */
export function detectFootContactWindows(footTrack, opts = {}) {
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('detectFootContactWindows opts must be a plain object');
  }
  const track = normalizeFootTrack(footTrack, 'detectFootContactWindows.footTrack');
  if (track.length === 0) return Object.freeze([]);
  const o = opts ?? {};
  const minFrames = o.minFrames !== undefined
    ? assertIntRange(o.minFrames, 1, 100_000, 'detectFootContactWindows.minFrames')
    : 3;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < track.length; i += 1) {
    if (track[i].x < minX) minX = track[i].x;
    if (track[i].x > maxX) maxX = track[i].x;
    if (track[i].y < minY) minY = track[i].y;
    if (track[i].y > maxY) maxY = track[i].y;
  }
  const trackSpan = Math.hypot(maxX - minX, maxY - minY);
  const maxAbsCoord = Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY));
  const isPixelScale = trackSpan > 2 || maxAbsCoord > 2;
  const defaultVelThreshold = isPixelScale
    ? 2.0
    : Math.max(1e-4, trackSpan * 0.015);
  const defaultFloorTolerance = isPixelScale
    ? Math.max(2.0, (maxY - minY) * 0.12)
    : Math.max(1e-3, (maxY - minY) * 0.12);
  const velocityThreshold = o.velocityThreshold !== undefined
    ? assertNonNegFinite(o.velocityThreshold, 'detectFootContactWindows.velocityThreshold')
    : defaultVelThreshold;
  const floorY = o.floorY !== undefined && o.floorY !== null
    ? assertFinite(o.floorY, 'detectFootContactWindows.floorY')
    : maxY;
  const floorTolerance = o.floorTolerance !== undefined
    ? assertNonNegFinite(o.floorTolerance, 'detectFootContactWindows.floorTolerance')
    : defaultFloorTolerance;

  const nearFloor = track.map((pt) => Math.abs(pt.y - floorY) <= floorTolerance);
  const windows = [];

  if (track.length === 1) {
    if (minFrames === 1 && nearFloor[0]) {
      windows.push(Object.freeze({
        startFrame: track[0].frame,
        endFrame: track[0].frame,
        anchorX: normZero(track[0].x),
        anchorY: normZero(track[0].y),
      }));
    }
    return Object.freeze(windows);
  }

  let runStart = -1;
  const flushRun = (startIdx, endIdx) => {
    const count = endIdx - startIdx + 1;
    if (count < minFrames) return;
    const xs = [];
    const ys = [];
    for (let k = startIdx; k <= endIdx; k += 1) {
      xs.push(track[k].x);
      ys.push(track[k].y);
    }
    windows.push(Object.freeze({
      startFrame: track[startIdx].frame,
      endFrame: track[endIdx].frame,
      anchorX: normZero(median(xs)),
      anchorY: normZero(median(ys)),
    }));
  };

  for (let i = 0; i < track.length - 1; i += 1) {
    const df = Math.max(1, track[i + 1].frame - track[i].frame);
    const speed = Math.hypot(track[i + 1].x - track[i].x, track[i + 1].y - track[i].y) / df;
    const edgeStationary = nearFloor[i] && nearFloor[i + 1] && speed <= velocityThreshold;
    if (edgeStationary) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      flushRun(runStart, i);
      runStart = -1;
    }
  }
  if (runStart !== -1) {
    flushRun(runStart, track.length - 1);
  }

  return Object.freeze(windows);
}

/**
 * Pin grounded feet to exact `(anchorX, anchorY)` inside every locked contact window
 * (`0.00 px` skate). Optional `releaseBlendFrames` smoothly decays residual offset
 * strictly outside locked windows without disturbing locked samples.
 */
export function lockFootContacts(footTrack, windows = [], opts = {}) {
  if (!Array.isArray(windows)) {
    throw new TypeError('lockFootContacts windows must be an array');
  }
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('lockFootContacts opts must be a plain object');
  }
  const track = normalizeFootTrack(footTrack, 'lockFootContacts.footTrack');
  if (track.length === 0) return [];
  const o = opts ?? {};
  const releaseBlendFrames = o.releaseBlendFrames !== undefined
    ? assertIntRange(o.releaseBlendFrames, 0, 1000, 'lockFootContacts.releaseBlendFrames')
    : 0;

  const sortedWins = windows.map((w, idx) => {
    if (!isPlainObject(w)) {
      throw new TypeError(`lockFootContacts windows[${idx}] must be a plain object`);
    }
    const startFrame = assertFinite(w.startFrame, `windows[${idx}].startFrame`);
    const endFrame = assertFinite(w.endFrame, `windows[${idx}].endFrame`);
    if (endFrame < startFrame) {
      throw new RangeError(`windows[${idx}] endFrame (${endFrame}) must be >= startFrame (${startFrame})`);
    }
    return {
      startFrame,
      endFrame,
      anchorX: assertFinite(w.anchorX, `windows[${idx}].anchorX`),
      anchorY: assertFinite(w.anchorY, `windows[${idx}].anchorY`),
    };
  }).sort((a, b) => (a.startFrame - b.startFrame) || (a.endFrame - b.endFrame));

  for (let i = 1; i < sortedWins.length; i += 1) {
    if (sortedWins[i].startFrame <= sortedWins[i - 1].endFrame) {
      throw new RangeError(`lockFootContacts windows[${i}] overlaps previous window`);
    }
  }

  let winIdx = 0;
  let prevWin = null;
  let prevWinEndRaw = null;

  return track.map((pt) => {
    while (winIdx < sortedWins.length && sortedWins[winIdx].endFrame < pt.frame) {
      prevWin = sortedWins[winIdx];
      winIdx += 1;
    }

    const active = winIdx < sortedWins.length && pt.frame >= sortedWins[winIdx].startFrame && pt.frame <= sortedWins[winIdx].endFrame
      ? sortedWins[winIdx]
      : null;

    if (active) {
      prevWinEndRaw = { frame: active.endFrame, dx: active.anchorX - pt.x, dy: active.anchorY - pt.y };
      return {
        ...pt,
        x: active.anchorX,
        y: active.anchorY,
        locked: true,
      };
    }

    if (releaseBlendFrames > 0 && prevWin && pt.frame > prevWin.endFrame) {
      const dist = pt.frame - prevWin.endFrame;
      if (dist <= releaseBlendFrames) {
        const weight = 1 - dist / (releaseBlendFrames + 1);
        const dx = prevWinEndRaw && prevWinEndRaw.frame === prevWin.endFrame ? prevWinEndRaw.dx : 0;
        const dy = prevWinEndRaw && prevWinEndRaw.frame === prevWin.endFrame ? prevWinEndRaw.dy : 0;
        return {
          ...pt,
          x: normZero(pt.x + dx * weight),
          y: normZero(pt.y + dy * weight),
          locked: false,
        };
      }
    }

    return { ...pt, locked: false };
  });
}

// ============================================================================
// 5. Landmark → StickCharacterRig FK Retargeting
// ============================================================================

function readLandmarkCandidate(container, isArray, names, confidenceMin) {
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    let lm;
    if (isArray) {
      const mpIdx = MEDIAPIPE_INDEX_BY_NAME.get(name);
      if (mpIdx === undefined) continue;
      lm = container[mpIdx];
    } else if (Object.hasOwn(container, name)) {
      lm = container[name];
    } else {
      continue;
    }
    if (!isPlainObject(lm)) continue;
    if (typeof lm.x !== 'number' || !Number.isFinite(lm.x)) continue;
    if (typeof lm.y !== 'number' || !Number.isFinite(lm.y)) continue;
    if (lm.z !== undefined && (typeof lm.z !== 'number' || !Number.isFinite(lm.z))) continue;
    const rawConf = getRawConfidence(lm);
    if (typeof rawConf !== 'number' || !Number.isFinite(rawConf)) continue;
    const isInterp = lm.interpolated === true;
    if (!isInterp && rawConf < confidenceMin) continue;
    return {
      x: normZero(lm.x),
      y: normZero(lm.y),
      z: lm.z !== undefined ? normZero(lm.z) : 0,
      confidence: normZero(clamp(rawConf, 0, 1)),
      interpolated: isInterp,
    };
  }
  return null;
}

function midpointOpt(a, b) {
  if (a && b) {
    return {
      x: normZero((a.x + b.x) * 0.5),
      y: normZero((a.y + b.y) * 0.5),
      z: normZero((a.z + b.z) * 0.5),
      confidence: normZero((a.confidence + b.confidence) * 0.5),
      interpolated: a.interpolated || b.interpolated,
    };
  }
  return a || b || null;
}

function segmentAngle(fromPt, toPt) {
  if (!fromPt || !toPt) return null;
  const dx = toPt.x - fromPt.x;
  const dy = toPt.y - fromPt.y;
  if (Math.hypot(dx, dy) <= 1e-6) return null;
  return Math.atan2(dy, dx);
}

function inferFacing(headPt, torsoPt, earMid, heelL, footIdxL, heelR, footIdxR) {
  if (heelL && footIdxL && Math.abs(footIdxL.x - heelL.x) > 1e-4) {
    return footIdxL.x >= heelL.x ? 1 : -1;
  }
  if (heelR && footIdxR && Math.abs(footIdxR.x - heelR.x) > 1e-4) {
    return footIdxR.x >= heelR.x ? 1 : -1;
  }
  if (headPt && earMid && Math.abs(headPt.x - earMid.x) > 1e-4) {
    return headPt.x >= earMid.x ? 1 : -1;
  }
  if (headPt && torsoPt && Math.abs(headPt.x - torsoPt.x) > 1e-4) {
    return headPt.x >= torsoPt.x ? 1 : -1;
  }
  return 1;
}

/**
 * Retarget a MediaPipe Pose 33-landmark array or named 2D/3D keypoint object into
 * exact `StickCharacterRig._solveJoints()` FK bone angles clamped to anatomical limits.
 */
export function retargetLandmarksToPose(landmarks, opts = {}) {
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('retargetLandmarksToPose opts must be a plain object');
  }
  const o = opts ?? {};
  const confidenceMin = o.confidenceMin !== undefined
    ? assertUnitInterval(o.confidenceMin, 'retargetLandmarksToPose.confidenceMin')
    : 0.5;
  const fallbackPose = o.fallbackPose ?? STICK_POSES.idle;
  if (!isPlainObject(fallbackPose)) {
    throw new TypeError('retargetLandmarksToPose.fallbackPose must be a plain object');
  }
  assertSafeObjectKeys(fallbackPose, 'retargetLandmarksToPose.fallbackPose');
  for (const key of Object.getOwnPropertyNames(fallbackPose)) {
    if (!BONE_KEY_SET.has(key)) {
      throw new RangeError(`Unknown bone key "${key}" in retargetLandmarksToPose.fallbackPose`);
    }
    if (fallbackPose[key] !== undefined) {
      assertFinite(fallbackPose[key], `retargetLandmarksToPose.fallbackPose.${key}`);
    }
  }
  const customIndex = o.mapping !== undefined && o.mapping !== null
    ? buildCustomMappingIndex(validateMapping(o.mapping, 'retargetLandmarksToPose.mapping'))
    : null;

  let isArray = false;
  if (Array.isArray(landmarks)) {
    if (landmarks.length !== MEDIAPIPE_POSE_33_NAMES.length) {
      throw new RangeError(
        `retargetLandmarksToPose array input must contain exactly ${MEDIAPIPE_POSE_33_NAMES.length} MediaPipe Pose landmarks, got ${landmarks.length}`,
      );
    }
    isArray = true;
  } else if (isPlainObject(landmarks)) {
    assertSafeObjectKeys(landmarks, 'retargetLandmarksToPose.landmarks');
  } else {
    throw new TypeError('retargetLandmarksToPose landmarks must be a 33-element array or plain object');
  }

  const get = (names) => readLandmarkCandidate(landmarks, isArray, names, confidenceMin);
  const getMapped = (targets, fallbacks) => get(resolveCandidateNames(customIndex, targets, fallbacks));

  const rawShoulderL = getMapped(['shoulderL'], ['shoulderL', 'left_shoulder']);
  const rawShoulderR = getMapped(['shoulderR'], ['shoulderR', 'right_shoulder']);
  const rawTorso = getMapped(['torso', 'neck'], ['torso']);
  const shoulderL = rawShoulderL || rawTorso;
  const shoulderR = rawShoulderR || rawTorso;

  const rawHipL = getMapped(['hipL'], ['hipL', 'left_hip']);
  const rawHipR = getMapped(['hipR'], ['hipR', 'right_hip']);
  const rawPelvis = getMapped(['pelvis'], ['pelvis']);
  const hipL = rawHipL || rawPelvis;
  const hipR = rawHipR || rawPelvis;

  const elbowL = getMapped(['elbowL'], ['elbowL', 'left_elbow']);
  const elbowR = getMapped(['elbowR'], ['elbowR', 'right_elbow']);
  const wristL = getMapped(['handL'], ['wristL', 'handL', 'left_wrist']);
  const wristR = getMapped(['handR'], ['wristR', 'handR', 'right_wrist']);
  const kneeL = getMapped(['kneeL'], ['kneeL', 'left_knee']);
  const kneeR = getMapped(['kneeR'], ['kneeR', 'right_knee']);
  const ankleL = getMapped(['footL'], ['ankleL', 'footL', 'left_ankle']);
  const ankleR = getMapped(['footR'], ['ankleR', 'footR', 'right_ankle']);

  const earL = get(['left_ear']);
  const earR = get(['right_ear']);
  const eyeL = get(['left_eye']);
  const eyeR = get(['right_eye']);
  const earMid = earL && earR ? midpointOpt(earL, earR) : null;
  const eyeMid = eyeL && eyeR ? midpointOpt(eyeL, eyeR) : null;
  const headPt = getMapped(['head'], ['head', 'nose']) || earMid || eyeMid;

  const heelL = get(['left_heel']);
  const heelR = get(['right_heel']);
  const footIdxL = get(['left_foot_index']);
  const footIdxR = get(['right_foot_index']);

  const pelvisPt = rawPelvis || midpointOpt(rawHipL, rawHipR);
  const torsoPt = rawTorso || midpointOpt(rawShoulderL, rawShoulderR);

  const observed = [
    headPt, shoulderL, shoulderR, elbowL, elbowR, wristL, wristR,
    hipL, hipR, kneeL, kneeR, ankleL, ankleR,
  ].filter(Boolean);
  if (observed.length === 0) {
    throw new RangeError('retargetLandmarksToPose requires at least one valid landmark above confidenceMin');
  }

  const facing = o.facing !== undefined
    ? normalizeFacing(o.facing, 'retargetLandmarksToPose.facing')
    : inferFacing(headPt, torsoPt, earMid, heelL, footIdxL, heelR, footIdxR);
  const f = facing;

  const fb = (k) => (Object.hasOwn(fallbackPose, k) && fallbackPose[k] !== undefined ? fallbackPose[k] : STICK_POSES.idle[k]);

  // Exact inversion of `StickCharacterRig._solveJoints()` FK equations:
  //   spineAngle = -PI/2 + f * torsoTilt
  //   headAngle  = spineAngle + f * headTilt
  //   upperArmAngle = PI/2 - f * shoulder
  //   forearmAngle  = upperArmAngle - f * elbow
  //   thighAngle    = PI/2 - f * hip
  //   shinAngle     = thighAngle + f * knee
  const spineAngleRaw = segmentAngle(pelvisPt, torsoPt);
  const torsoTilt = spineAngleRaw !== null ? f * wrapAngle(spineAngleRaw + Math.PI * 0.5) : fb('torsoTilt');
  const spineAngle = spineAngleRaw !== null ? spineAngleRaw : (-Math.PI * 0.5 + f * torsoTilt);

  const headAngleRaw = segmentAngle(torsoPt, headPt);
  const headTilt = headAngleRaw !== null ? f * wrapAngle(headAngleRaw - spineAngle) : fb('headTilt');

  const upperLAngleRaw = segmentAngle(shoulderL, elbowL);
  const shoulderLVal = upperLAngleRaw !== null ? f * wrapAngle(Math.PI * 0.5 - upperLAngleRaw) : fb('shoulderL');
  const upperLAngle = upperLAngleRaw !== null ? upperLAngleRaw : (Math.PI * 0.5 - f * shoulderLVal);
  const foreLAngleRaw = segmentAngle(elbowL, wristL);
  const elbowLVal = foreLAngleRaw !== null ? f * wrapAngle(upperLAngle - foreLAngleRaw) : fb('elbowL');

  const upperRAngleRaw = segmentAngle(shoulderR, elbowR);
  const shoulderRVal = upperRAngleRaw !== null ? f * wrapAngle(Math.PI * 0.5 - upperRAngleRaw) : fb('shoulderR');
  const upperRAngle = upperRAngleRaw !== null ? upperRAngleRaw : (Math.PI * 0.5 - f * shoulderRVal);
  const foreRAngleRaw = segmentAngle(elbowR, wristR);
  const elbowRVal = foreRAngleRaw !== null ? f * wrapAngle(upperRAngle - foreRAngleRaw) : fb('elbowR');

  const thighLAngleRaw = segmentAngle(hipL, kneeL);
  const hipLVal = thighLAngleRaw !== null ? f * wrapAngle(Math.PI * 0.5 - thighLAngleRaw) : fb('hipL');
  const thighLAngle = thighLAngleRaw !== null ? thighLAngleRaw : (Math.PI * 0.5 - f * hipLVal);
  const shinLAngleRaw = segmentAngle(kneeL, ankleL);
  const kneeLVal = shinLAngleRaw !== null ? f * wrapAngle(shinLAngleRaw - thighLAngle) : fb('kneeL');

  const thighRAngleRaw = segmentAngle(hipR, kneeR);
  const hipRVal = thighRAngleRaw !== null ? f * wrapAngle(Math.PI * 0.5 - thighRAngleRaw) : fb('hipR');
  const thighRAngle = thighRAngleRaw !== null ? thighRAngleRaw : (Math.PI * 0.5 - f * hipRVal);
  const shinRAngleRaw = segmentAngle(kneeR, ankleR);
  const kneeRVal = shinRAngleRaw !== null ? f * wrapAngle(shinRAngleRaw - thighRAngle) : fb('kneeR');

  const rawAngles = {
    torsoTilt: normZero(torsoTilt),
    headTilt: normZero(headTilt),
    shoulderL: normZero(shoulderLVal),
    elbowL: normZero(elbowLVal),
    shoulderR: normZero(shoulderRVal),
    elbowR: normZero(elbowRVal),
    hipL: normZero(hipLVal),
    kneeL: normZero(kneeLVal),
    hipR: normZero(hipRVal),
    kneeR: normZero(kneeRVal),
  };

  const pose = clampPoseToHardLimits(rawAngles, o.jointConstraints ?? RETARGET_HARD_JOINT_LIMITS);
  const confidence = normZero(
    observed.reduce((sum, lm) => sum + lm.confidence, 0) / 13,
  );

  return {
    pose,
    facing,
    confidence,
    footPositions: {
      footL: ankleL ? { x: ankleL.x, y: ankleL.y } : null,
      footR: ankleR ? { x: ankleR.x, y: ankleR.y } : null,
    },
    hipCenter: pelvisPt ? { x: pelvisPt.x, y: pelvisPt.y } : null,
    rawAngles,
  };
}

// ============================================================================
// 6. Multi-Channel Ramer-Douglas-Peucker Keyframe Compression
// ============================================================================

function pointLineMaxErrorFlat(framesArr, dataArr, numCh, a, b, i) {
  const span = framesArr[b] - framesArr[a];
  const u = span > 0 ? (framesArr[i] - framesArr[a]) / span : 0;
  const offA = a * numCh;
  const offB = b * numCh;
  const offI = i * numCh;
  let maxErr = 0;
  for (let c = 0; c < numCh; c += 1) {
    const va = dataArr[offA + c];
    const interp = va + (dataArr[offB + c] - va) * u;
    const err = Math.abs(dataArr[offI + c] - interp);
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

function runRdpIterativeFlat(framesArr, dataArr, numCh, n, epsilon) {
  if (n <= 2) return { indices: n === 1 ? [0] : [0, 1], maxObservedErr: 0 };
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const effEps = epsilon === 0 ? 1e-12 : epsilon;
  let maxObservedErr = 0;

  while (stack.length > 0) {
    const [start, end] = stack.pop();
    if (end - start <= 1) continue;
    const midPos = (start + end) * 0.5;
    let bestIdx = -1;
    let bestErr = -1;
    let bestDist = Infinity;
    for (let i = start + 1; i < end; i += 1) {
      const err = pointLineMaxErrorFlat(framesArr, dataArr, numCh, start, end, i);
      if (err > bestErr + 1e-15) {
        bestErr = err;
        bestIdx = i;
        bestDist = Math.abs(i - midPos);
      } else if (Math.abs(err - bestErr) <= 1e-15) {
        // Prefer balanced midpoint split on exact ties to keep recursion O(N log N).
        const dist = Math.abs(i - midPos);
        if (dist < bestDist) {
          bestIdx = i;
          bestDist = dist;
        }
      }
    }
    if (bestErr > maxObservedErr) maxObservedErr = bestErr;
    if (bestErr > effEps && bestIdx !== -1) {
      keep[bestIdx] = 1;
      stack.push([start, bestIdx]);
      stack.push([bestIdx, end]);
    }
  }

  const indices = [];
  for (let i = 0; i < n; i += 1) {
    if (keep[i]) indices.push(i);
  }
  return { indices, maxObservedErr };
}

function decimateIndicesToCapFlat(framesArr, dataArr, numCh, indices, maxKeyframes) {
  const kept = [...indices];
  while (kept.length > maxKeyframes && kept.length > 2) {
    let dropPos = 1;
    let dropErr = Infinity;
    for (let pos = 1; pos < kept.length - 1; pos += 1) {
      const err = pointLineMaxErrorFlat(framesArr, dataArr, numCh, kept[pos - 1], kept[pos + 1], kept[pos]);
      if (err < dropErr) {
        dropErr = err;
        dropPos = pos;
      }
    }
    kept.splice(dropPos, 1);
  }
  return kept;
}

/**
 * Deterministic multi-channel Ramer-Douglas-Peucker simplification preserving endpoints
 * and guaranteeing `output.length <= maxKeyframes` (`<= 512`).
 */
export function simplifyKeyframesDouglasPeucker(keyframes, opts = {}) {
  if (!Array.isArray(keyframes)) {
    throw new TypeError('simplifyKeyframesDouglasPeucker keyframes must be an array');
  }
  if (keyframes.length === 0) {
    throw new RangeError('simplifyKeyframesDouglasPeucker requires at least one keyframe');
  }
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('simplifyKeyframesDouglasPeucker opts must be a plain object');
  }
  const o = opts ?? {};
  const epsilon = o.epsilon !== undefined
    ? assertNonNegFinite(o.epsilon, 'simplifyKeyframesDouglasPeucker.epsilon')
    : 0.02;
  const maxKeyframes = o.maxKeyframes !== undefined
    ? assertIntRange(o.maxKeyframes, 2, RETARGET_MAX_KEYFRAMES, 'simplifyKeyframesDouglasPeucker.maxKeyframes')
    : RETARGET_MAX_KEYFRAMES;
  const channels = o.channels ?? STICK_POSE_BONE_KEYS;
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new RangeError('simplifyKeyframesDouglasPeucker channels must be a non-empty array of bone keys');
  }
  for (let i = 0; i < channels.length; i += 1) {
    if (!BONE_KEY_SET.has(channels[i])) {
      throw new RangeError(`Unknown bone channel "${channels[i]}" in simplifyKeyframesDouglasPeucker`);
    }
  }

  const n = keyframes.length;
  const numCh = channels.length;
  const framesArr = new Float64Array(n);
  const dataArr = new Float64Array(n * numCh);

  for (let i = 0; i < n; i += 1) {
    const kf = keyframes[i];
    if (!isPlainObject(kf)) {
      throw new TypeError(`keyframes[${i}] must be a plain object`);
    }
    assertSafeObjectKeys(kf, `keyframes[${i}]`);
    const fr = assertFinite(kf.frame, `keyframes[${i}].frame`);
    if (!Number.isInteger(fr) || fr < 0) {
      throw new RangeError(`keyframes[${i}].frame must be a non-negative integer, got ${fr}`);
    }
    if (i > 0 && fr <= framesArr[i - 1]) {
      throw new RangeError(`keyframes frame indices must be strictly ascending (${fr} <= ${framesArr[i - 1]})`);
    }
    framesArr[i] = fr;
    if (!isPlainObject(kf.pose)) {
      throw new TypeError(`keyframes[${i}].pose must be a plain object`);
    }
    const base = i * numCh;
    for (let c = 0; c < numCh; c += 1) {
      const ch = channels[c];
      if (Object.hasOwn(kf.pose, ch) && kf.pose[ch] !== undefined) {
        dataArr[base + c] = assertFinite(kf.pose[ch], `keyframes[${i}].pose.${ch}`);
      } else {
        dataArr[base + c] = STICK_POSES.idle[ch];
      }
    }
  }

  if (n <= 2) {
    return keyframes.map((kf) => ({ ...kf, pose: { ...kf.pose } }));
  }

  const initial = runRdpIterativeFlat(framesArr, dataArr, numCh, n, epsilon);
  let chosen = initial.indices;

  if (chosen.length > maxKeyframes) {
    let lo = epsilon;
    let hi = Math.max(epsilon * 2, initial.maxObservedErr + 1e-6);
    let bestFitting = null;
    for (let iter = 0; iter < 24; iter += 1) {
      if (hi - lo <= 1e-9) break;
      const mid = (lo + hi) * 0.5;
      const attempt = runRdpIterativeFlat(framesArr, dataArr, numCh, n, mid);
      if (attempt.indices.length <= maxKeyframes) {
        bestFitting = attempt.indices;
        hi = mid;
      } else {
        lo = mid;
      }
    }
    if (bestFitting && bestFitting.length >= Math.min(2, n) && (bestFitting.length > 2 || maxKeyframes === 2)) {
      chosen = bestFitting;
    } else {
      chosen = decimateIndicesToCapFlat(framesArr, dataArr, numCh, chosen, maxKeyframes);
    }
    if (chosen.length > maxKeyframes) {
      chosen = decimateIndicesToCapFlat(framesArr, dataArr, numCh, chosen, maxKeyframes);
    }
  }

  return chosen.map((idx) => ({ ...keyframes[idx], pose: { ...keyframes[idx].pose } }));
}

// ============================================================================
// 7. Pure-JS RGBA Silhouette Feature Extractor
// ============================================================================

/**
 * Compute deterministic foreground silhouette moments from an RGBA pixel buffer
 * (`Uint8ClampedArray` / `Uint8Array` / `Buffer`).
 */
export function extractSilhouetteFeaturesFromRgba(rgba, width, height, opts = {}) {
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray)) {
    throw new TypeError('extractSilhouetteFeaturesFromRgba rgba must be a Uint8Array, Uint8ClampedArray, or Buffer');
  }
  const w = assertIntRange(width, 1, 16_384, 'extractSilhouetteFeaturesFromRgba.width');
  const h = assertIntRange(height, 1, 16_384, 'extractSilhouetteFeaturesFromRgba.height');
  const expectedBytes = w * h * 4;
  if (rgba.length < expectedBytes) {
    throw new RangeError(`RGBA buffer too short: got ${rgba.length} bytes, expected >= ${expectedBytes} for ${w}x${h}`);
  }
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('extractSilhouetteFeaturesFromRgba opts must be a plain object');
  }
  const o = opts ?? {};
  const threshold = o.threshold !== undefined
    ? assertFinite(o.threshold, 'extractSilhouetteFeaturesFromRgba.threshold')
    : 28;
  if (threshold < 0 || threshold > 255) {
    throw new RangeError(`extractSilhouetteFeaturesFromRgba.threshold must be in [0, 255], got ${threshold}`);
  }
  const darkForeground = o.darkForeground === true;
  const bg = o.backgroundRgba ?? null;
  let mode = o.mode ?? 'auto';
  if (mode !== 'auto' && mode !== 'luminance' && mode !== 'background') {
    throw new RangeError(`Invalid silhouette mode "${mode}"; expected 'auto', 'luminance', or 'background'`);
  }
  if (mode === 'auto') {
    mode = bg ? 'background' : 'luminance';
  }
  if (mode === 'background') {
    if (!bg) {
      throw new RangeError('background mode requires opts.backgroundRgba');
    }
    const isColorTuple = Array.isArray(bg) && (bg.length === 3 || bg.length === 4);
    const isBgBuffer = (bg instanceof Uint8Array || bg instanceof Uint8ClampedArray) && bg.length >= expectedBytes;
    if (!isColorTuple && !isBgBuffer) {
      throw new TypeError('opts.backgroundRgba must be an [r, g, b, a?] array or RGBA buffer matching width*height*4');
    }
    if (isColorTuple) {
      for (let i = 0; i < bg.length; i += 1) {
        const ch = assertFinite(bg[i], `backgroundRgba[${i}]`);
        if (ch < 0 || ch > 255) {
          throw new RangeError(`backgroundRgba[${i}] must be in [0, 255], got ${bg[i]}`);
        }
      }
    }
  }

  const isBgBuf = mode === 'background' && !(Array.isArray(bg));
  const hasBgAlpha = mode === 'background' && (isBgBuf || bg.length === 4);
  const bgR = mode === 'background' && !isBgBuf ? bg[0] : 0;
  const bgG = mode === 'background' && !isBgBuf ? bg[1] : 0;
  const bgB = mode === 'background' && !isBgBuf ? bg[2] : 0;
  const bgA = hasBgAlpha && !isBgBuf ? bg[3] : 255;

  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumYY = 0;
  let sumXY = 0;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y += 1) {
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += 1) {
      const idx = rowOff + x * 4;
      const a = rgba[idx + 3];
      if (a === 0) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      let isFg = false;
      if (mode === 'background') {
        const rr = isBgBuf ? bg[idx] : bgR;
        const gg = isBgBuf ? bg[idx + 1] : bgG;
        const bb = isBgBuf ? bg[idx + 2] : bgB;
        const rgbDist = 0.299 * Math.abs(r - rr) + 0.587 * Math.abs(g - gg) + 0.114 * Math.abs(b - bb);
        const dist = hasBgAlpha
          ? Math.max(rgbDist, Math.abs(a - (isBgBuf ? bg[idx + 3] : bgA)))
          : rgbDist;
        isFg = dist >= threshold;
      } else {
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        isFg = darkForeground ? luma <= threshold : luma >= threshold;
      }

      if (!isFg) continue;
      count += 1;
      sumX += x;
      sumY += y;
      sumXX += x * x;
      sumYY += y * y;
      sumXY += x * y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (count === 0) {
    return {
      count: 0,
      coverage: 0,
      centroidX: null,
      centroidY: null,
      bbox: null,
      principalAxisRad: 0,
      eccentricity: 0,
    };
  }

  const cx = sumX / count;
  const cy = sumY / count;
  const mu20 = Math.max(0, sumXX / count - cx * cx);
  const mu02 = Math.max(0, sumYY / count - cy * cy);
  const mu11 = sumXY / count - cx * cy;
  const principalAxisRad = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
  const term = Math.hypot(mu20 - mu02, 2 * mu11);
  const lam1 = Math.max(0, 0.5 * (mu20 + mu02 + term));
  const lam2 = Math.max(0, 0.5 * (mu20 + mu02 - term));
  const eccentricity = lam1 > 1e-9 ? Math.sqrt(clamp(1 - lam2 / lam1, 0, 1)) : 0;

  return {
    count,
    coverage: normZero(count / (w * h)),
    centroidX: normZero(cx),
    centroidY: normZero(cy),
    bbox: {
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    },
    principalAxisRad: normZero(principalAxisRad),
    eccentricity: normZero(eccentricity),
  };
}

// ============================================================================
// 8. End-to-End Retargeting Pipelines -> `fremion.motion/v2`
// ============================================================================

function evalLegFk(hipPt, thighLen, shinLen, facing, hipAngle, kneeAngle) {
  const thA = Math.PI * 0.5 - facing * hipAngle;
  const shA = thA + facing * kneeAngle;
  return {
    x: hipPt.x + thighLen * Math.cos(thA) + shinLen * Math.cos(shA),
    y: hipPt.y + thighLen * Math.sin(thA) + shinLen * Math.sin(shA),
  };
}

function solveLockedLegAngles(
  hipPt,
  lockedFootPt,
  thighLen,
  shinLen,
  facing,
  fallbackKnee,
  kneeLimits = RETARGET_HARD_JOINT_LIMITS.kneeL,
  hipLimits = RETARGET_HARD_JOINT_LIMITS.hipL,
) {
  const dx = lockedFootPt.x - hipPt.x;
  const dy = lockedFootPt.y - hipPt.y;
  const rawDist = Math.hypot(dx, dy);
  if (rawDist <= 1e-6 || thighLen <= 1e-6 || shinLen <= 1e-6) return null;
  const minReach = Math.abs(thighLen - shinLen) + 1e-6;
  const maxReach = Math.max(minReach, thighLen + shinLen - 1e-6);
  const dist = clamp(rawDist, minReach, maxReach);
  const baseAngle = Math.atan2(dy, dx);
  const cosAlpha = clamp((thighLen * thighLen + dist * dist - shinLen * shinLen) / (2 * thighLen * dist), -1, 1);
  const cosKnee = clamp((thighLen * thighLen + shinLen * shinLen - dist * dist) / (2 * thighLen * shinLen), -1, 1);
  const rawKneeMag = Math.PI - Math.acos(cosKnee);
  const alpha = Math.acos(cosAlpha);

  const solveCandidate = (sign) => {
    // StickCharacterRig leg FK: shinAngle = thighAngle + f * knee, knee >= 0 bends backward.
    const thighAngle = baseAngle - facing * sign * alpha;
    const rawHip = normZero(facing * wrapAngle(Math.PI * 0.5 - thighAngle));
    const rawKnee = normZero(sign * rawKneeMag);
    const clampedHip = normZero(clamp(rawHip, hipLimits.minAngle, hipLimits.maxAngle));
    const clampedKnee = normZero(clamp(rawKnee, kneeLimits.minAngle, kneeLimits.maxAngle));
    const fk = evalLegFk(hipPt, thighLen, shinLen, facing, clampedHip, clampedKnee);
    const residual = normZero(Math.hypot(fk.x - lockedFootPt.x, fk.y - lockedFootPt.y));
    const inBounds = rawKnee >= kneeLimits.minAngle && rawKnee <= kneeLimits.maxAngle
      && rawHip >= hipLimits.minAngle && rawHip <= hipLimits.maxAngle;
    return {
      hip: rawHip,
      knee: rawKnee,
      clampedHip,
      clampedKnee,
      residual,
      inBounds,
      clamped: clampedHip !== rawHip || clampedKnee !== rawKnee,
    };
  };

  // Prefer fallbackKnee sign when valid and exact; otherwise try alternate knee sign if
  // clamping breaks reach within jointConstraints, falling back to minimum FK residual.
  const preferredSign = fallbackKnee < 0 ? -1 : 1;
  const pref = solveCandidate(preferredSign);
  if (pref.inBounds && pref.residual <= 1e-4) {
    return pref;
  }
  const alt = solveCandidate(-preferredSign);
  if (alt.inBounds && (!pref.inBounds || alt.residual + 1e-9 < pref.residual)) {
    return alt;
  }
  if (!pref.inBounds && alt.residual + 1e-9 < pref.residual) {
    return alt;
  }
  return pref;
}

function roundBoneAngleSafe(val, bone) {
  const hard = RETARGET_HARD_JOINT_LIMITS[bone];
  return normZero(clamp(roundNum(val, 4), hard.minAngle, hard.maxAngle));
}

function buildMotionSidecarDoc({
  rigId,
  name,
  space,
  facing,
  charFps,
  expression,
  seq,
  layerId,
  layerName,
  jointConstraints,
  keyframes,
  sourceRef,
  confidenceMin,
  sourceFps,
  mapping,
  footLockDiagnostics = [],
}) {
  const roundedBase = {};
  const firstPose = keyframes[0].pose;
  for (const bone of STICK_POSE_BONE_KEYS) {
    roundedBase[bone] = roundBoneAngleSafe(firstPose[bone], bone);
  }
  const cleanConstraints = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    const c = jointConstraints[bone];
    cleanConstraints[bone] = {
      minAngle: c.minAngle,
      maxAngle: c.maxAngle,
      twistLimit: c.twistLimit,
      rule: c.rule,
    };
  }
  const doc = {
    schema: MOTION_SCHEMA,
    seq,
    enabled: true,
    characters: [
      {
        id: rigId,
        rigId,
        name: sliceCodePoints(nfc(name).trim(), 80) || rigId,
        enabled: true,
        space,
        facing,
        fps: charFps,
        expression,
        lookAt: { enabled: false, targetX: 0, targetY: 0, targetNodeId: '' },
        basePose: roundedBase,
        jointConstraints: cleanConstraints,
        layers: [
          {
            id: layerId,
            name: sliceCodePoints(nfc(layerName).trim(), 80) || layerId,
            enabled: true,
            mode: 'override',
            weight: 1,
            boneGroup: 'all',
            keyframes: keyframes.map((kf, idx) => {
              const pose = {};
              for (const bone of STICK_POSE_BONE_KEYS) {
                pose[bone] = roundBoneAngleSafe(kf.pose[bone], bone);
              }
              return {
                id: `kf_${String(idx).padStart(4, '0')}`,
                frame: kf.frame,
                pose,
                expression: kf.expression ?? expression,
                facing: kf.facing ?? facing,
                lookAt: null,
                ikTargets: null,
                easing: kf.easing,
              };
            }),
          },
        ],
        clips: [],
        ikTargets: { handL: null, handR: null, footL: null, footR: null },
        stateMachine: null,
        retargetSource: {
          kind: 'video-pose',
          sourceRef: sliceCodePoints(nfc(sourceRef).trim(), 260),
          confidenceMin: roundNum(confidenceMin, 4),
          fps: roundNum(sourceFps, 4),
          mapping,
        },
        behaviorIntent: null,
        physicsBindings: [],
      },
    ],
    poses: [],
  };
  Object.defineProperty(doc, FOOT_LOCK_DIAGNOSTICS_SYMBOL, {
    value: Object.freeze(footLockDiagnostics.map((d) => Object.freeze(d))),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return doc;
}

/**
 * Full deterministic pipeline:
 *   `fillOcclusionGaps` -> optional One-Euro -> optional Savitzky-Golay (`5|7|9`) ->
 *   `retargetLandmarksToPose` -> optional foot-contact detection & lock ->
 *   `simplifyKeyframesDouglasPeucker` (`<= 512`) -> `fremion.motion/v2` document.
 */
export function retargetPoseStreamToMotion(input, opts = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('retargetPoseStreamToMotion input must be a plain object { fps, frames }');
  }
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('retargetPoseStreamToMotion opts must be a plain object');
  }
  const o = opts ?? {};
  const sourceFps = assertFinite(input.fps ?? o.fps ?? 60, 'retargetPoseStreamToMotion.fps');
  if (sourceFps < 1 || sourceFps > 240) {
    throw new RangeError(`retargetPoseStreamToMotion fps must be in [1, 240], got ${sourceFps}`);
  }
  if (!Array.isArray(input.frames) || input.frames.length === 0) {
    throw new RangeError('retargetPoseStreamToMotion input.frames must be a non-empty array');
  }
  for (let i = 0; i < input.frames.length; i += 1) {
    const f = input.frames[i];
    if (!isPlainObject(f)) {
      throw new TypeError(`input.frames[${i}] must be a plain { frame, landmarks } object`);
    }
    if (typeof f.frame !== 'number' || !Number.isInteger(f.frame) || f.frame < 0) {
      throw new RangeError(`input.frames[${i}].frame must be a non-negative integer, got ${f.frame}`);
    }
    if (i > 0 && f.frame <= input.frames[i - 1].frame) {
      throw new RangeError(`input.frames frame indices must be strictly ascending (${f.frame} <= ${input.frames[i - 1].frame})`);
    }
  }

  const cfg = validateRetargetSidecarOptions(o, {
    rigId: 'actor_1',
    layerId: 'retarget_base',
    layerName: 'Retargeted Pose',
    sourceRef: input.sourceRef ?? 'pose-stream.json',
    mapping: DEFAULT_MEDIAPIPE_BONE_MAPPING,
  });
  const {
    rigId, name, layerId, layerName, sourceRef, confidenceMin, expression,
    space, seq, easing, maxKeyframes, epsilon, jointConstraints,
    hasCustomMapping, mapping, fixedFacing, sgWindow, useOneEuro, oneEuroOpts,
    useFootLock, footLockOpts, onFootLockDiagnostic,
  } = cfg;
  const charFps = cfg.charFps ?? snapCharacterFps(sourceFps);
  const customIndex = hasCustomMapping ? buildCustomMappingIndex(mapping) : null;

  // 1. Fill occlusion gaps deterministically
  let stream = fillOcclusionGaps(input.frames, { confidenceMin });

  // 2. Smooth each contiguous integer-frame run independently so non-uniform frame
  //    gaps never bleed across One-Euro state or Savitzky-Golay windows.
  const effectiveOneEuroOpts = oneEuroOpts.fps !== undefined
    ? oneEuroOpts
    : { ...oneEuroOpts, fps: sourceFps };

  if (useOneEuro || sgWindow !== null) {
    const hasAnyLandmarks = stream.some((fr) => fr.landmarks !== null && fr.landmarks !== undefined);
    if (hasAnyLandmarks) {
      const filteredContainers = stream.map((fr) => {
        if (!fr.landmarks) return fr.landmarks;
        return Array.isArray(fr.landmarks)
          ? fr.landmarks.map((lm) => (lm ? { ...lm } : null))
          : { ...fr.landmarks };
      });
      const runs = partitionContiguousFrameRuns(stream);

      for (let r = 0; r < runs.length; r += 1) {
        const [runStart, runEnd] = runs[r];
        if (runEnd - runStart < 2) continue;
        let firstValid = null;
        for (let i = runStart; i < runEnd; i += 1) {
          if (stream[i].landmarks !== null && stream[i].landmarks !== undefined) {
            firstValid = stream[i].landmarks;
            break;
          }
        }
        if (!firstValid) continue;
        const isArr = Array.isArray(firstValid);
        const keys = isArr
          ? Array.from({ length: firstValid.length }, (_, idx) => idx)
          : Object.getOwnPropertyNames(firstValid);

        for (const key of keys) {
          const series = [];
          let allValid = true;
          let hasZ = true;
          for (let i = runStart; i < runEnd; i += 1) {
            const lm = stream[i].landmarks?.[key];
            if (!isPlainObject(lm) || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) {
              allValid = false;
              break;
            }
            if (typeof lm.z !== 'number' || !Number.isFinite(lm.z)) hasZ = false;
            series.push(lm);
          }
          if (!allValid || series.length < 2) continue;
          let cleaned = series.map((lm) => (hasZ ? { x: lm.x, y: lm.y, z: lm.z } : { x: lm.x, y: lm.y }));
          if (useOneEuro) cleaned = filterOneEuroSeries(cleaned, effectiveOneEuroOpts);
          if (sgWindow !== null) cleaned = applySavitzkyGolay(cleaned, sgWindow);
          for (let j = 0; j < cleaned.length; j += 1) {
            const i = runStart + j;
            filteredContainers[i][key] = {
              ...stream[i].landmarks[key],
              x: cleaned[j].x,
              y: cleaned[j].y,
              ...(hasZ ? { z: cleaned[j].z } : {}),
            };
          }
        }
      }
      stream = stream.map((fr, i) => ({ ...fr, landmarks: filteredContainers[i] }));
    }
  }

  // 3. Per-frame FK retargeting (forwarding custom mapping when provided)
  const retargeted = [];
  let prevPose = STICK_POSES.idle;
  for (let i = 0; i < stream.length; i += 1) {
    const res = retargetLandmarksToPose(stream[i].landmarks, {
      facing: fixedFacing,
      confidenceMin,
      jointConstraints,
      fallbackPose: prevPose,
      ...(hasCustomMapping ? { mapping } : {}),
    });
    prevPose = res.pose;
    retargeted.push({
      frame: stream[i].frame,
      pose: res.pose,
      facing: res.facing,
      footPositions: res.footPositions,
      landmarks: stream[i].landmarks,
    });
  }

  // 4. Optional foot-contact detection & anti-skate leg angle locking
  const footLockDiagnostics = [];
  if (useFootLock && retargeted.length >= 2) {
    for (const side of ['L', 'R']) {
      const footKey = side === 'L' ? 'footL' : 'footR';
      const hipNames = resolveCandidateNames(
        customIndex,
        [side === 'L' ? 'hipL' : 'hipR'],
        side === 'L' ? ['hipL', 'left_hip'] : ['hipR', 'right_hip'],
      ).concat(resolveCandidateNames(customIndex, ['pelvis'], ['pelvis']));
      const kneeNames = resolveCandidateNames(
        customIndex,
        [side === 'L' ? 'kneeL' : 'kneeR'],
        side === 'L' ? ['kneeL', 'left_knee'] : ['kneeR', 'right_knee'],
      );
      const ankleNames = resolveCandidateNames(
        customIndex,
        [footKey],
        side === 'L' ? ['ankleL', 'footL', 'left_ankle'] : ['ankleR', 'footR', 'right_ankle'],
      );
      const track = [];
      const trackMapIdx = [];
      const thighLens = [];
      const shinLens = [];
      for (let i = 0; i < retargeted.length; i += 1) {
        const fp = retargeted[i].footPositions[footKey];
        if (!fp) continue;
        track.push({ frame: retargeted[i].frame, x: fp.x, y: fp.y });
        trackMapIdx.push(i);
        const lm = retargeted[i].landmarks;
        const isArr = Array.isArray(lm);
        const hp = readLandmarkCandidate(lm, isArr, hipNames, confidenceMin);
        const kp = readLandmarkCandidate(lm, isArr, kneeNames, confidenceMin);
        const ap = readLandmarkCandidate(lm, isArr, ankleNames, confidenceMin);
        if (hp && kp && ap) {
          const tl = Math.hypot(kp.x - hp.x, kp.y - hp.y);
          const sl = Math.hypot(ap.x - kp.x, ap.y - kp.y);
          if (tl > 1e-6) thighLens.push(tl);
          if (sl > 1e-6) shinLens.push(sl);
        }
      }
      if (track.length >= (footLockOpts.minFrames ?? 3) && thighLens.length > 0 && shinLens.length > 0) {
        const medThigh = median(thighLens);
        const medShin = median(shinLens);
        const residualTol = Math.max(1e-4, (medThigh + medShin) * 1e-3);
        const effectiveFootLockOpts = footLockOpts.velocityThreshold === undefined
          ? { ...footLockOpts, velocityThreshold: Math.max(1e-4, (medThigh + medShin) * 0.025) }
          : footLockOpts;
        const windows = detectFootContactWindows(track, effectiveFootLockOpts);
        if (windows.length > 0) {
          const releaseBlendFrames = footLockOpts.releaseBlendFrames ?? 0;
          const locked = lockFootContacts(track, windows, { releaseBlendFrames: 0 });
          const hipBone = side === 'L' ? 'hipL' : 'hipR';
          const kneeBone = side === 'L' ? 'kneeL' : 'kneeR';
          let winIdx = 0;
          let prevWin = null;
          let prevEndDelta = null;

          for (let j = 0; j < locked.length; j += 1) {
            const ptFrame = track[j].frame;
            while (winIdx < windows.length && windows[winIdx].endFrame < ptFrame) {
              prevWin = windows[winIdx];
              winIdx += 1;
            }
            const rIdx = trackMapIdx[j];
            const entry = retargeted[rIdx];
            if (locked[j].locked) {
              const isArr = Array.isArray(entry.landmarks);
              const hp = readLandmarkCandidate(entry.landmarks, isArr, hipNames, confidenceMin);
              if (!hp) continue;
              const solved = solveLockedLegAngles(
                hp,
                locked[j],
                medThigh,
                medShin,
                entry.facing,
                entry.pose[kneeBone],
                jointConstraints[kneeBone],
                jointConstraints[hipBone],
              );
              if (!solved) continue;
              const nextPose = clampPoseToHardLimits(
                { ...entry.pose, [hipBone]: solved.hip, [kneeBone]: solved.knee },
                jointConstraints,
              );
              if (solved.residual > residualTol) {
                const diag = Object.freeze({
                  frame: ptFrame,
                  side,
                  anchorX: locked[j].anchorX,
                  anchorY: locked[j].anchorY,
                  residual: solved.residual,
                  clamped: solved.clamped,
                  hipBone,
                  kneeBone,
                  solvedHip: solved.hip,
                  solvedKnee: solved.knee,
                  clampedHip: nextPose[hipBone],
                  clampedKnee: nextPose[kneeBone],
                });
                footLockDiagnostics.push(diag);
                if (onFootLockDiagnostic) onFootLockDiagnostic(diag);
              }
              const activeWin = winIdx < windows.length ? windows[winIdx] : null;
              if (activeWin) {
                prevEndDelta = {
                  endFrame: activeWin.endFrame,
                  dHip: nextPose[hipBone] - entry.pose[hipBone],
                  dKnee: nextPose[kneeBone] - entry.pose[kneeBone],
                };
              }
              entry.pose = nextPose;
            } else if (releaseBlendFrames > 0 && prevWin && prevEndDelta && prevEndDelta.endFrame === prevWin.endFrame) {
              const dist = ptFrame - prevWin.endFrame;
              if (dist > 0 && dist <= releaseBlendFrames) {
                const w = 1 - dist / (releaseBlendFrames + 1);
                entry.pose = clampPoseToHardLimits(
                  {
                    ...entry.pose,
                    [hipBone]: entry.pose[hipBone] + prevEndDelta.dHip * w,
                    [kneeBone]: entry.pose[kneeBone] + prevEndDelta.dKnee * w,
                  },
                  jointConstraints,
                );
              }
            }
          }
        }
      }
    }
  }

  // 5. Compress keyframes via multi-channel Douglas-Peucker (<= 512)
  const denseKeyframes = retargeted.map((r) => ({
    frame: r.frame,
    pose: r.pose,
    facing: r.facing,
    expression,
    easing,
  }));
  const simplified = simplifyKeyframesDouglasPeucker(denseKeyframes, { epsilon, maxKeyframes });
  const facingSum = retargeted.reduce((sum, r) => sum + r.facing, 0);
  const dominantFacing = fixedFacing ?? (facingSum < 0 ? -1 : 1);

  return buildMotionSidecarDoc({
    rigId,
    name,
    space,
    facing: dominantFacing,
    charFps,
    expression,
    seq,
    layerId,
    layerName,
    jointConstraints,
    keyframes: simplified,
    sourceRef,
    confidenceMin,
    sourceFps,
    mapping,
    footLockDiagnostics,
  });
}

/**
 * Retarget extracted silhouette motion features (centroids, principal axes, and velocity
 * envelopes from `VideoMotionExtractor`) into a validated `fremion.motion/v2` sidecar.
 *
 * Note: `opts.mapping` is validated and stored strictly as provenance metadata in
 * silhouette mode because silhouette extraction produces aggregate torso/head motion
 * rather than per-landmark pose keys.
 */
export function retargetSilhouetteStreamToMotion(featureStream, opts = {}) {
  if (!isPlainObject(featureStream)) {
    throw new TypeError('retargetSilhouetteStreamToMotion featureStream must be a plain object');
  }
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('retargetSilhouetteStreamToMotion opts must be a plain object');
  }
  const o = opts ?? {};
  const sourceFps = assertFinite(featureStream.fps ?? o.fps ?? 30, 'featureStream.fps');
  if (sourceFps < 1 || sourceFps > 240) {
    throw new RangeError(`retargetSilhouetteStreamToMotion fps must be in [1, 240], got ${sourceFps}`);
  }
  const width = assertPositiveFinite(featureStream.width, 'featureStream.width');
  assertPositiveFinite(featureStream.height, 'featureStream.height');
  const frames = featureStream.frames;
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new RangeError('featureStream.frames must be a non-empty array');
  }

  const cfg = validateRetargetSidecarOptions(o, {
    rigId: 'actor_1',
    layerId: 'retarget_silhouette',
    layerName: 'Silhouette Motion',
    sourceRef: featureStream.sourceRef ?? 'video-silhouette.mp4',
    mapping: DEFAULT_SILHOUETTE_MAPPING,
  });
  const {
    rigId, name, layerId, layerName, sourceRef, confidenceMin, expression,
    space, seq, easing, maxKeyframes, epsilon, jointConstraints,
    mapping, fixedFacing, sgWindow, useOneEuro, oneEuroOpts,
  } = cfg;
  const charFps = cfg.charFps ?? snapCharacterFps(sourceFps);

  let avgVx = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i];
    if (!isPlainObject(f)) {
      throw new TypeError(`featureStream.frames[${i}] must be a plain object`);
    }
    if (typeof f.frame !== 'number' || !Number.isInteger(f.frame) || f.frame < 0) {
      throw new RangeError(`featureStream.frames[${i}].frame must be a non-negative integer`);
    }
    if (i > 0 && f.frame <= frames[i - 1].frame) {
      throw new RangeError('featureStream.frames frame indices must be strictly ascending');
    }
    avgVx += Number.isFinite(f.velocityX) ? f.velocityX : 0;
  }
  const dominantFacing = fixedFacing ?? (avgVx < -1e-4 ? -1 : 1);

  const runs = partitionContiguousFrameRuns(frames);
  const velScale = Math.max(1, width * 0.08);
  const rawPoses = new Array(frames.length);
  let stridePhase = 0;
  for (let r = 0; r < runs.length; r += 1) {
    const [runStart, runEnd] = runs[r];
    let prevAxis = null;
    for (let i = runStart; i < runEnd; i += 1) {
      const f = frames[i];
      const hasAxis = Number.isFinite(f.principalAxisRad);
      const rawAxis = hasAxis ? f.principalAxisRad : Math.PI * 0.5;
      // Unwrap undirected principal axis modulo PI inside each contiguous run so jitter
      // across principalAxisRad = 0 (or +/-PI/2) never triggers a 1.4 rad sign flip.
      const axis = prevAxis === null
        ? (hasAxis ? unwrapAngleModPi(rawAxis, Math.PI * 0.5) : Math.PI * 0.5)
        : (hasAxis ? unwrapAngleModPi(rawAxis, prevAxis) : Math.PI * 0.5);
      if (hasAxis) prevAxis = axis;
      const ecc = Number.isFinite(f.eccentricity) ? clamp(f.eccentricity, 0, 1) : 0;
      const vx = Number.isFinite(f.velocityX) ? f.velocityX : 0;
      const speed = Number.isFinite(f.speed) ? Math.max(0, f.speed) : Math.abs(vx);
      const tiltFromVertical = axis - Math.PI * 0.5;
      const signedVelNorm = clamp((dominantFacing * vx) / velScale, -1, 1);
      const energy = clamp(speed / velScale, 0, 1);
      if (i > 0) {
        const df = f.frame - frames[i - 1].frame;
        stridePhase += energy * df * (2 * Math.PI) / Math.max(12, sourceFps * 0.8);
      }
      const swing = Math.sin(stridePhase) * energy * 0.55;
      const breath = Math.sin((f.frame / Math.max(1, sourceFps)) * Math.PI * 0.8) * 0.03;
      const torsoTilt = clamp(dominantFacing * tiltFromVertical * ecc * 0.75 + signedVelNorm * 0.28 + breath, -0.7, 0.7);
      const headTilt = clamp(-torsoTilt * 0.35 + signedVelNorm * 0.12, -0.45, 0.45);
      const rawPose = {
        torsoTilt,
        headTilt,
        shoulderL: STICK_POSES.idle.shoulderL + swing,
        elbowL: STICK_POSES.idle.elbowL + Math.max(0, swing) * 0.35,
        shoulderR: STICK_POSES.idle.shoulderR - swing,
        elbowR: STICK_POSES.idle.elbowR + Math.max(0, -swing) * 0.35,
        hipL: STICK_POSES.idle.hipL - swing * 0.85,
        kneeL: STICK_POSES.idle.kneeL + Math.max(0, swing) * 0.75,
        hipR: STICK_POSES.idle.hipR + swing * 0.85,
        kneeR: STICK_POSES.idle.kneeR + Math.max(0, -swing) * 0.75,
      };
      rawPoses[i] = clampPoseToHardLimits(rawPose, jointConstraints);
    }
  }

  if (useOneEuro || sgWindow !== null) {
    const effectiveOneEuroOpts = oneEuroOpts.fps !== undefined
      ? oneEuroOpts
      : { ...oneEuroOpts, fps: sourceFps };
    for (let r = 0; r < runs.length; r += 1) {
      const [runStart, runEnd] = runs[r];
      if (runEnd - runStart < 2) continue;
      for (const bone of STICK_POSE_BONE_KEYS) {
        let channel = new Array(runEnd - runStart);
        for (let j = 0; j < channel.length; j += 1) {
          channel[j] = rawPoses[runStart + j][bone];
        }
        if (useOneEuro) channel = filterOneEuroSeries(channel, effectiveOneEuroOpts);
        if (sgWindow !== null) channel = applySavitzkyGolay(channel, sgWindow);
        for (let j = 0; j < channel.length; j += 1) {
          rawPoses[runStart + j][bone] = channel[j];
        }
      }
    }
  }

  const denseKeyframes = frames.map((f, i) => ({
    frame: f.frame,
    pose: clampPoseToHardLimits(rawPoses[i], jointConstraints),
    facing: dominantFacing,
    expression,
    easing,
  }));
  const simplified = simplifyKeyframesDouglasPeucker(denseKeyframes, { epsilon, maxKeyframes });

  return buildMotionSidecarDoc({
    rigId,
    name,
    space,
    facing: dominantFacing,
    charFps,
    expression,
    seq,
    layerId,
    layerName,
    jointConstraints,
    keyframes: simplified,
    sourceRef,
    confidenceMin,
    sourceFps,
    mapping,
  });
}

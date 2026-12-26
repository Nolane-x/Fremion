/**
 * Arc-Length Parameterized Procedural Locomotion (`ProceduralLocomotion`) — Wave 13 Milestone 5 (`W13-M5` / `ADR-071`)
 *
 * - 100% browser-safe pure JS ESM (zero platform built-ins, studio, render, or external runtime deps).
 * - Strictly integer-frame deterministic (seeded `Mulberry32` only; zero wall-clock timers or global counters).
 * - Cumulative arc-length integration (`chord` / 4-substep composite Simpson quadrature on `pathFn`)
 *   driving continuous gait phase `φ(s)` with automatic speed-adaptive stride length & foot lift.
 * - Analytic finite-difference acceleration torso lean (window-smoothed, zero snap on constant speed or pause)
 *   and opposing head counter-stabilization (`headStabilization ∈ [0, 1]`).
 * - Grounded anti-skate `footLock` stance windows pinning foot world position at window entry contact
 *   (`0.00 px` drift inside stance), with smooth cycloid swing arcs and zero knee flip.
 * - Sticky pause facing hysteresis computed purely from the pre-baked path table (no mutable cross-seek state).
 * - Supports both 2D `StickCharacterRig` and 3D `CharacterRig3D` seamlessly.
 * - Emits deterministic speed-scaled, stereo-panned foot-plant Foley cues validated against `FOLEY_PRESETS`.
 */

import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { invertMatrix, transformPoint } from '../core/node.js';
import { LAYOUT } from '../core/palette.js';
import { resolveFoleyPreset } from '../audio/foley.js';
import { computeSpatialPan } from '../audio/spatial.js';
import { mat3Mul, mat3MulVec3 } from './camera-3d.js';
import { world3DToRig2D } from './character-rig-3d.js';

export const LOCOMOTION_MODES = Object.freeze(['walk', 'brisk', 'run']);

export const DEFAULT_LOCOMOTION_CONFIG = Object.freeze({
  fps: 60,
  space: '2d',
  minStride: 42,
  maxStride: 96,
  baseStride: 76,
  walkSpeed: 110,
  briskSpeed: 210,
  runSpeed: 320,
  maxLift: 34,
  stanceDuty: 0.60,
  hipHeight: 72,
  maxTorsoLean: 0.34,
  leanGain: 0.00055,
  leanSmoothWindow: 5,
  headStabilization: 0.85,
  cruiseLean: 0,
  pauseSpeedEps: 1e-2,
  pelvisBobAmp: 4,
  armSwingAmp: 0.62,
  reverseMode: 'turn',
  initialFacing: 1,
  adaptiveStride: true,
  interpolation: 'linear',
  pathSpace: 'pelvis',
  seed: 1337,
  hipWidth3D: 0,
  maxFootReach: 82,
});

const DEFAULT_LOCOMOTION_3D_SCALED = Object.freeze({
  minStride: 0.45,
  maxStride: 1.35,
  baseStride: 0.85,
  walkSpeed: 1.1,
  briskSpeed: 1.9,
  runSpeed: 2.8,
  maxLift: 0.28,
  hipHeight: 1.2,
  maxFootReach: 1.3666667,
  pelvisBobAmp: 0.05,
  hipWidth3D: 0.28,
  leanGain: 0.055,
  pauseSpeedEps: 1e-3,
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_SPACES = new Set(['2d', '3d']);
const VALID_REVERSE_MODES = new Set(['turn', 'backpedal']);
const VALID_INTERPOLATIONS = new Set(['linear', 'catmull-rom']);
const VALID_PATH_SPACES = new Set(['pelvis', 'ground']);
const DEFAULT_FOOTSTEP_PRESETS = Object.freeze({
  walk: 'tick',
  brisk: 'click',
  run: 'impact',
});

const LOCOMOTION_OPT_KEYS = new Set([
  'waypoints',
  'pathFn',
  'samples',
  'durationFrames',
  'fps',
  'space',
  'strideLength',
  'adaptiveStride',
  'minStride',
  'maxStride',
  'baseStride',
  'walkSpeed',
  'briskSpeed',
  'runSpeed',
  'maxLift',
  'stanceDuty',
  'groundY',
  'groundZ',
  'hipHeight',
  'hipWidth3D',
  'maxFootReach',
  'pathSpace',
  'maxTorsoLean',
  'leanGain',
  'leanSmoothWindow',
  'headStabilization',
  'cruiseLean',
  'pauseSpeedEps',
  'pelvisBobAmp',
  'armSwingAmp',
  'reverseMode',
  'initialFacing',
  'interpolation',
  'ease',
  'timeWarp',
  'footstepPreset',
  'seed',
  'id',
]);

const FOOTSTEP_OPT_KEYS = new Set([
  'preset',
  'footstepPreset',
  'camera',
  'viewport',
  'width',
  'height',
  'volumeScale',
  'pitchJitter',
  'worldToPxScale',
  'label',
  'maxPan',
]);

const APPLY_OPT_KEYS = new Set([
  'preserveUpperBody',
  'useIk',
  'applyPosition',
  'applyFacing',
  'sceneFps',
  'ikOffset',
]);

const BOUND_LOCOMOTION_CUES = new WeakMap();

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function normZero(v) {
  return Object.is(v, -0) || Math.abs(v) < 1e-12 ? 0 : v;
}

function assertSafeId(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  const id = nfc(val).trim();
  if (!id) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  if (FORBIDDEN_KEYS.has(id)) {
    throw new TypeError(`Forbidden key "${id}" in ${label}`);
  }
  return id;
}

function assertPlainObject(val, label, allowedKeys = null) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(val).length > 0) {
    throw new TypeError(`Symbol keys are not allowed in ${label}`);
  }
  const names = Object.getOwnPropertyNames(val);
  for (let i = 0; i < names.length; i++) {
    const key = names[i];
    if (FORBIDDEN_KEYS.has(key)) {
      throw new TypeError(`Forbidden key "${key}" in ${label}`);
    }
    const desc = Object.getOwnPropertyDescriptor(val, key);
    if (!desc || !desc.enumerable) {
      throw new TypeError(`Non-enumerable own key "${key}" is not allowed in ${label}`);
    }
    if (allowedKeys && !allowedKeys.has(key)) {
      throw new RangeError(`Unknown key "${key}" in ${label}`);
    }
  }
  return val;
}

function rotX(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [1, 0, 0],
    [0, c, -s],
    [0, s, c],
  ];
}

function rotY(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [c, 0, s],
    [0, 1, 0],
    [-s, 0, c],
  ];
}

function rotZ(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    [c, -s, 0],
    [s, c, 0],
    [0, 0, 1],
  ];
}

function buildEulerMat3(rot) {
  let pitch = 0;
  let yaw = 0;
  let roll = 0;
  if (typeof rot === 'number' && Number.isFinite(rot)) {
    yaw = rot;
  } else if (Array.isArray(rot) && rot.length >= 3) {
    pitch = Number.isFinite(rot[0]) ? rot[0] : 0;
    yaw = Number.isFinite(rot[1]) ? rot[1] : 0;
    roll = Number.isFinite(rot[2]) ? rot[2] : 0;
  }
  if (pitch === 0 && yaw === 0 && roll === 0) {
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  }
  return mat3Mul(rotZ(yaw), mat3Mul(rotY(roll), rotX(pitch)));
}

function assertFinite(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPosFinite(val, label) {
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

function assertIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function normalizePathPoint(pt, label, space) {
  assertPlainObject(pt, label, new Set(['x', 'y', 'z']));
  const x = assertFinite(pt.x, `${label}.x`);
  const y = assertFinite(pt.y, `${label}.y`);
  let z = 0;
  if (Object.hasOwn(pt, 'z') && pt.z !== undefined) {
    z = assertFinite(pt.z, `${label}.z`);
  } else if (space === '3d') {
    z = 0;
  }
  return { x, y, z };
}

function normalizeFootstepPresets(raw, label = 'footstepPreset') {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_FOOTSTEP_PRESETS };
  }
  if (typeof raw === 'string') {
    const resolved = resolveFoleyPreset(nfc(raw));
    if (!resolved) {
      throw new RangeError(`Unknown foley preset "${raw}" in ${label}`);
    }
    return { walk: resolved, brisk: resolved, run: resolved };
  }
  assertPlainObject(raw, label, new Set(['walk', 'brisk', 'run']));
  const out = { ...DEFAULT_FOOTSTEP_PRESETS };
  for (const mode of LOCOMOTION_MODES) {
    if (Object.hasOwn(raw, mode) && raw[mode] !== undefined) {
      const resolved = resolveFoleyPreset(nfc(raw[mode]));
      if (!resolved) {
        throw new RangeError(`Unknown foley preset "${raw[mode]}" in ${label}.${mode}`);
      }
      out[mode] = resolved;
    }
  }
  return out;
}

function catmullRomScalar(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1)
    + (-p0 + p2) * t
    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
    + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

function buildWaypointEvaluator(waypoints, interpolation, space) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    throw new RangeError('Locomotion waypoints must be an array with at least 2 points');
  }
  const pts = waypoints.map((wp, i) => normalizePathPoint(wp, `waypoints[${i}]`, space));
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    const ds = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
    cum[i] = cum[i - 1] + ds;
  }
  const totalLen = cum[pts.length - 1];

  return (u) => {
    const uu = clamp(u, 0, 1);
    if (totalLen <= 1e-12) {
      return { x: pts[0].x, y: pts[0].y, z: pts[0].z };
    }
    const targetS = uu * totalLen;
    let lo = 0;
    let hi = pts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (cum[mid] <= targetS) lo = mid;
      else hi = mid - 1;
    }
    const segLen = cum[lo + 1] - cum[lo];
    const localT = segLen > 1e-12 ? clamp((targetS - cum[lo]) / segLen, 0, 1) : 0;
    if (interpolation === 'catmull-rom' && pts.length >= 3) {
      const p0 = pts[Math.max(0, lo - 1)];
      const p1 = pts[lo];
      const p2 = pts[lo + 1];
      const p3 = pts[Math.min(pts.length - 1, lo + 2)];
      return {
        x: normZero(catmullRomScalar(p0.x, p1.x, p2.x, p3.x, localT)),
        y: normZero(catmullRomScalar(p0.y, p1.y, p2.y, p3.y, localT)),
        z: normZero(catmullRomScalar(p0.z, p1.z, p2.z, p3.z, localT)),
      };
    }
    return {
      x: normZero(lerp(pts[lo].x, pts[lo + 1].x, localT)),
      y: normZero(lerp(pts[lo].y, pts[lo + 1].y, localT)),
      z: normZero(lerp(pts[lo].z, pts[lo + 1].z, localT)),
    };
  };
}

function buildSampleArrayEvaluator(samples, space) {
  if (!Array.isArray(samples) || samples.length < 2) {
    throw new RangeError('Locomotion samples must be an array with at least 2 points');
  }
  const pts = samples.map((pt, i) => normalizePathPoint(pt, `samples[${i}]`, space));
  const last = pts.length - 1;
  return (u) => {
    const scaled = clamp(u, 0, 1) * last;
    const i0 = Math.floor(scaled);
    const i1 = Math.min(last, i0 + 1);
    const t = scaled - i0;
    return {
      x: normZero(lerp(pts[i0].x, pts[i1].x, t)),
      y: normZero(lerp(pts[i0].y, pts[i1].y, t)),
      z: normZero(lerp(pts[i0].z, pts[i1].z, t)),
    };
  };
}

function integrateSegmentArcSimpson(evalFn, u0, u1) {
  if (u1 <= u0) return 0;
  // 4-subinterval composite chord + Simpson velocity norm estimate guaranteeing strict monotonicity >= 0.
  const steps = 4;
  const h = (u1 - u0) / steps;
  let chordSum = 0;
  const pts = new Array(steps + 1);
  pts[0] = evalFn(u0);
  for (let i = 1; i <= steps; i++) {
    pts[i] = evalFn(u0 + h * i);
    chordSum += Math.hypot(
      pts[i].x - pts[i - 1].x,
      pts[i].y - pts[i - 1].y,
      pts[i].z - pts[i - 1].z,
    );
  }
  // Compute Simpson estimate of |dp/du| over the 4 intervals; guard against any overshoot below chordSum.
  const speeds = new Float64Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    if (i === 0) {
      speeds[i] = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y, pts[1].z - pts[0].z) / h;
    } else if (i === steps) {
      speeds[i] = Math.hypot(
        pts[steps].x - pts[steps - 1].x,
        pts[steps].y - pts[steps - 1].y,
        pts[steps].z - pts[steps - 1].z,
      ) / h;
    } else {
      speeds[i] = Math.hypot(
        pts[i + 1].x - pts[i - 1].x,
        pts[i + 1].y - pts[i - 1].y,
        pts[i + 1].z - pts[i - 1].z,
      ) / (2 * h);
    }
  }
  const simpson = (h / 3) * (speeds[0] + 4 * speeds[1] + 2 * speeds[2] + 4 * speeds[3] + speeds[4]);
  return Math.max(chordSum, Number.isFinite(simpson) ? simpson : chordSum);
}

function buildSymmetricTriangularWeights(windowSize) {
  const half = (windowSize - 1) >>> 1;
  const w = new Float64Array(windowSize);
  let sum = 0;
  for (let i = 0; i < windowSize; i++) {
    const val = half + 1 - Math.abs(i - half);
    w[i] = val;
    sum += val;
  }
  for (let i = 0; i < windowSize; i++) {
    w[i] /= sum;
  }
  return w;
}

function cycloidProgress(su) {
  const u = clamp(su, 0, 1);
  return u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
}

function normalizeRigSpace(rig) {
  if (!rig || typeof rig !== 'object') {
    throw new TypeError('applyToRig requires a StickCharacterRig or CharacterRig3D instance');
  }
  if (rig.type === 'CharacterRig3D' || typeof rig.getSocketWorld3D === 'function') {
    return '3d';
  }
  if (typeof rig.getSocketWorldTransform === 'function') {
    return '2d';
  }
  throw new TypeError('applyToRig target must expose getSocketWorldTransform() or getSocketWorld3D()');
}

function buildFootWindows(phiArr, posX, posY, posZ, groundArr, speedArr, facingArr, stanceDuty, pauseSpeedEps, phaseOffset, space) {
  const F = phiArr.length;
  const inStance = new Uint8Array(F);
  for (let f = 0; f < F; f++) {
    if (speedArr[f] <= pauseSpeedEps) {
      inStance[f] = 1;
    } else {
      const cycleU = (((phiArr[f] + phaseOffset) % 1) + 1) % 1;
      inStance[f] = cycleU < stanceDuty ? 1 : 0;
    }
  }

  // Group contiguous stance frames into locked windows with constant anchor coordinates.
  const windows = [];
  const winIdxOfFrame = new Int32Array(F);
  winIdxOfFrame.fill(-1);

  let f = 0;
  while (f < F) {
    if (inStance[f] === 0) {
      f++;
      continue;
    }
    const startF = f;
    let endF = f;
    while (endF + 1 < F && inStance[endF + 1] === 1) {
      // Split window if the gait phase wrapped across an integer cycle boundary during continuous motion.
      const prevCycle = (((phiArr[endF] + phaseOffset) % 1) + 1) % 1;
      const nextCycle = (((phiArr[endF + 1] + phaseOffset) % 1) + 1) % 1;
      const movingFast = speedArr[endF + 1] > pauseSpeedEps;
      if (movingFast && nextCycle < prevCycle && Math.abs(phiArr[endF + 1] - phiArr[endF]) > 1e-6) {
        break;
      }
      // Also split if transitioning between a paused rest and moving travel so paused feet stay under the hips.
      if ((speedArr[endF] <= pauseSpeedEps) !== (speedArr[endF + 1] <= pauseSpeedEps)) {
        break;
      }
      endF++;
    }

    const isPausedOnly = speedArr[startF] <= pauseSpeedEps && speedArr[endF] <= pauseSpeedEps;
    const anchorX = normZero(0.5 * (posX[startF] + posX[endF]));
    const anchorY = space === '3d'
      ? normZero(0.5 * (posY[startF] + posY[endF]))
      : normZero(0.5 * (groundArr[startF] + groundArr[endF]));
    const anchorZ = space === '3d'
      ? normZero(0.5 * (groundArr[startF] + groundArr[endF]))
      : 0;

    const wIdx = windows.length;
    windows.push(Object.freeze({
      startFrame: startF,
      endFrame: endF,
      anchorX,
      anchorY,
      anchorZ,
      facing: facingArr[startF],
      isPausedOnly,
      isStepPlant: !isPausedOnly && startF > 0,
    }));
    for (let k = startF; k <= endF; k++) {
      winIdxOfFrame[k] = wIdx;
    }
    f = endF + 1;
  }

  return { inStance, windows, winIdxOfFrame };
}

function resolveLegAnglesFromFoot(hipX, hipY, footX, footY, l1, l2, facing) {
  const dx = (footX - hipX) * facing;
  const dy = footY - hipY;
  const distSq = dx * dx + dy * dy;
  const dist = Math.sqrt(Math.max(1e-12, distSq));
  const minR = Math.abs(l1 - l2) + 1e-4;
  const maxR = l1 + l2 - 1e-4;
  const d = clamp(dist, minR, maxR);
  const cosKnee = clamp((d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2), -1, 1);
  const knee = Math.acos(cosKnee);
  const alpha = Math.atan2(dx, dy);
  const beta = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  const hip = alpha + beta;
  return {
    hip: normZero(clamp(hip, -1.8, 2.0)),
    knee: normZero(clamp(knee, 0, 2.55)),
  };
}

/**
 * Bake an immutable, seek-invariant arc-length parameterized locomotion plan.
 */
export function bakeLocomotionPlan(opts = {}) {
  assertPlainObject(opts, 'bakeLocomotionPlan', LOCOMOTION_OPT_KEYS);

  const hasWaypoints = Object.hasOwn(opts, 'waypoints') && opts.waypoints !== undefined;
  const hasPathFn = Object.hasOwn(opts, 'pathFn') && opts.pathFn !== undefined;
  const hasSamples = Object.hasOwn(opts, 'samples') && opts.samples !== undefined;
  const srcCount = (hasWaypoints ? 1 : 0) + (hasPathFn ? 1 : 0) + (hasSamples ? 1 : 0);
  if (srcCount !== 1) {
    throw new RangeError('bakeLocomotionPlan requires exactly one of waypoints, pathFn, or samples');
  }

  const space = opts.space !== undefined ? nfc(opts.space).trim() : DEFAULT_LOCOMOTION_CONFIG.space;
  if (!VALID_SPACES.has(space)) {
    throw new RangeError(`Locomotion space must be '2d' or '3d', got "${opts.space}"`);
  }

  const fps = opts.fps !== undefined ? assertPosFinite(opts.fps, 'Locomotion fps') : DEFAULT_LOCOMOTION_CONFIG.fps;
  if (hasSamples && !Array.isArray(opts.samples)) {
    throw new TypeError('Locomotion samples must be an array');
  }
  const defaultDuration = hasSamples ? opts.samples.length : 120;
  const durationFrames = opts.durationFrames !== undefined
    ? assertIntRange(opts.durationFrames, 2, 360000, 'Locomotion durationFrames')
    : assertIntRange(defaultDuration, 2, 360000, 'Locomotion durationFrames');

  const reverseMode = opts.reverseMode !== undefined
    ? nfc(opts.reverseMode).trim()
    : DEFAULT_LOCOMOTION_CONFIG.reverseMode;
  if (!VALID_REVERSE_MODES.has(reverseMode)) {
    throw new RangeError(`Locomotion reverseMode must be 'turn' or 'backpedal', got "${opts.reverseMode}"`);
  }

  const initialFacing = opts.initialFacing !== undefined ? opts.initialFacing : DEFAULT_LOCOMOTION_CONFIG.initialFacing;
  if (initialFacing !== 1 && initialFacing !== -1) {
    throw new RangeError(`Locomotion initialFacing must be 1 or -1, got ${initialFacing}`);
  }

  const interpolation = opts.interpolation !== undefined
    ? nfc(opts.interpolation).trim()
    : DEFAULT_LOCOMOTION_CONFIG.interpolation;
  if (!VALID_INTERPOLATIONS.has(interpolation)) {
    throw new RangeError(`Locomotion interpolation must be 'linear' or 'catmull-rom', got "${opts.interpolation}"`);
  }

  const pathSpace = opts.pathSpace !== undefined
    ? nfc(opts.pathSpace).trim()
    : DEFAULT_LOCOMOTION_CONFIG.pathSpace;
  if (!VALID_PATH_SPACES.has(pathSpace)) {
    throw new RangeError(`Locomotion pathSpace must be 'pelvis' or 'ground', got "${opts.pathSpace}"`);
  }

  let timeWarpFn = (u) => u;
  if (opts.ease !== undefined && opts.ease !== null) {
    if (opts.timeWarp !== undefined && opts.timeWarp !== null) {
      throw new RangeError('Locomotion cannot specify both ease and timeWarp');
    }
    const easeFn = resolveEasing(opts.ease);
    timeWarpFn = (u) => clamp(easeFn(u), 0, 1);
  } else if (opts.timeWarp !== undefined && opts.timeWarp !== null) {
    if (typeof opts.timeWarp !== 'function') {
      throw new TypeError('Locomotion timeWarp must be a function');
    }
    timeWarpFn = (u) => {
      const val = opts.timeWarp(u);
      return clamp(assertFinite(val, 'Locomotion timeWarp output'), 0, 1);
    };
  }

  const is3D = space === '3d';
  const def = is3D ? DEFAULT_LOCOMOTION_3D_SCALED : DEFAULT_LOCOMOTION_CONFIG;

  const fixedStrideProvided = opts.strideLength !== undefined;
  if (opts.adaptiveStride !== undefined && typeof opts.adaptiveStride !== 'boolean') {
    throw new TypeError('Locomotion adaptiveStride must be a boolean');
  }
  const adaptiveStride = opts.adaptiveStride !== undefined
    ? opts.adaptiveStride
    : !fixedStrideProvided;

  const stanceDuty = assertFinite(opts.stanceDuty ?? DEFAULT_LOCOMOTION_CONFIG.stanceDuty, 'Locomotion stanceDuty');
  if (stanceDuty < 0.4 || stanceDuty > 0.85) {
    throw new RangeError(`Locomotion stanceDuty must be in [0.4, 0.85], got ${stanceDuty}`);
  }

  const hipHeight = assertPosFinite(
    opts.hipHeight ?? def.hipHeight,
    'Locomotion hipHeight',
  );
  const maxFootReach = assertPosFinite(
    opts.maxFootReach ?? def.maxFootReach,
    'Locomotion maxFootReach',
  );
  const hipWidth3D = assertNonNegFinite(opts.hipWidth3D ?? def.hipWidth3D, 'Locomotion hipWidth3D');
  const pelvisBobAmp = assertNonNegFinite(
    opts.pelvisBobAmp ?? def.pelvisBobAmp,
    'Locomotion pelvisBobAmp',
  );

  let baseStride = fixedStrideProvided
    ? assertPosFinite(opts.strideLength, 'Locomotion strideLength')
    : assertPosFinite(opts.baseStride ?? def.baseStride, 'Locomotion baseStride');
  let minStride = opts.minStride !== undefined
    ? assertPosFinite(opts.minStride, 'Locomotion minStride')
    : Math.min(baseStride, def.minStride);
  let maxStride = opts.maxStride !== undefined
    ? assertPosFinite(opts.maxStride, 'Locomotion maxStride')
    : Math.max(baseStride, def.maxStride);
  if (minStride > maxStride) {
    throw new RangeError(`Locomotion minStride (${minStride}) must be <= maxStride (${maxStride})`);
  }

  const walkSpeed = assertPosFinite(opts.walkSpeed ?? def.walkSpeed, 'Locomotion walkSpeed');
  const briskSpeed = assertPosFinite(opts.briskSpeed ?? def.briskSpeed, 'Locomotion briskSpeed');
  const runSpeed = assertPosFinite(opts.runSpeed ?? def.runSpeed, 'Locomotion runSpeed');
  if (!(walkSpeed <= briskSpeed && briskSpeed <= runSpeed)) {
    throw new RangeError('Locomotion requires walkSpeed <= briskSpeed <= runSpeed');
  }

  const maxLift = assertNonNegFinite(opts.maxLift ?? def.maxLift, 'Locomotion maxLift');

  const maxTorsoLean = assertNonNegFinite(
    opts.maxTorsoLean ?? DEFAULT_LOCOMOTION_CONFIG.maxTorsoLean,
    'Locomotion maxTorsoLean',
  );
  const leanGain = assertNonNegFinite(opts.leanGain ?? def.leanGain, 'Locomotion leanGain');
  const leanSmoothWindow = assertIntRange(
    opts.leanSmoothWindow ?? DEFAULT_LOCOMOTION_CONFIG.leanSmoothWindow,
    1,
    31,
    'Locomotion leanSmoothWindow',
  );
  if (leanSmoothWindow % 2 === 0) {
    throw new RangeError(`Locomotion leanSmoothWindow must be an odd integer, got ${leanSmoothWindow}`);
  }
  const headStabilization = assertFinite(
    opts.headStabilization ?? DEFAULT_LOCOMOTION_CONFIG.headStabilization,
    'Locomotion headStabilization',
  );
  if (headStabilization < 0 || headStabilization > 1) {
    throw new RangeError(`Locomotion headStabilization must be in [0, 1], got ${headStabilization}`);
  }
  const cruiseLean = assertFinite(opts.cruiseLean ?? DEFAULT_LOCOMOTION_CONFIG.cruiseLean, 'Locomotion cruiseLean');
  const pauseSpeedEps = assertNonNegFinite(
    opts.pauseSpeedEps ?? def.pauseSpeedEps,
    'Locomotion pauseSpeedEps',
  );
  const armSwingAmp = assertNonNegFinite(
    opts.armSwingAmp ?? DEFAULT_LOCOMOTION_CONFIG.armSwingAmp,
    'Locomotion armSwingAmp',
  );

  const groundYOpt = opts.groundY !== undefined && opts.groundY !== null
    ? assertFinite(opts.groundY, 'Locomotion groundY')
    : null;
  const groundZOpt = opts.groundZ !== undefined && opts.groundZ !== null
    ? assertFinite(opts.groundZ, 'Locomotion groundZ')
    : null;

  const seedRaw = opts.seed ?? DEFAULT_LOCOMOTION_CONFIG.seed;
  if (typeof seedRaw !== 'number' || !Number.isInteger(seedRaw) || seedRaw < 0 || seedRaw > 0xffffffff) {
    throw new RangeError(`Locomotion seed must be an integer in [0, 4294967295], got ${seedRaw}`);
  }
  const seed = seedRaw;

  const planId = opts.id !== undefined && opts.id !== null ? assertSafeId(opts.id, 'Locomotion id') : 'locomotion';

  const footstepPresets = normalizeFootstepPresets(opts.footstepPreset);

  let rawEval;
  if (hasWaypoints) {
    rawEval = buildWaypointEvaluator(opts.waypoints, interpolation, space);
  } else if (hasSamples) {
    rawEval = buildSampleArrayEvaluator(opts.samples, space);
  } else {
    if (typeof opts.pathFn !== 'function') {
      throw new TypeError('Locomotion pathFn must be a function');
    }
    rawEval = (u) => {
      const pt = opts.pathFn(u, u * (durationFrames - 1));
      return normalizePathPoint(pt, 'pathFn()', space);
    };
  }

  const evalPath = (u) => {
    const warped = timeWarpFn(clamp(u, 0, 1));
    const pt = rawEval(warped);
    if (pathSpace === 'ground') {
      if (space === '3d') {
        return { x: pt.x, y: pt.y, z: normZero(pt.z + hipHeight) };
      }
      return { x: pt.x, y: normZero(pt.y - hipHeight), z: pt.z };
    }
    return pt;
  };

  const F = durationFrames;
  const dt = 1 / fps;
  const lastFrame = F - 1;

  const posX = new Float64Array(F);
  const posY = new Float64Array(F);
  const posZ = new Float64Array(F);
  const groundArr = new Float64Array(F);
  const sTotal = new Float64Array(F);
  const sSigned = new Float64Array(F);
  const vxArr = new Float64Array(F);
  const vyArr = new Float64Array(F);
  const vzArr = new Float64Array(F);
  const speedArr = new Float64Array(F);
  const signedSpeedArr = new Float64Array(F);
  const facingArr = new Int8Array(F);
  const strideArr = new Float64Array(F);
  const phiArr = new Float64Array(F);
  const liftArr = new Float64Array(F);
  const torsoTiltArr = new Float64Array(F);
  const headTiltArr = new Float64Array(F);
  const pelvisBobArr = new Float64Array(F);

  // 1. Sample path and integrate monotonic arc length s(frame).
  const p0 = evalPath(0);
  posX[0] = p0.x;
  posY[0] = p0.y;
  posZ[0] = p0.z;
  groundArr[0] = space === '3d'
    ? (groundZOpt !== null ? groundZOpt : normZero(posZ[0] - hipHeight))
    : (groundYOpt !== null ? groundYOpt : normZero(posY[0] + hipHeight));

  for (let f = 1; f < F; f++) {
    const u0 = (f - 1) / lastFrame;
    const u1 = f / lastFrame;
    const pt = evalPath(u1);
    posX[f] = pt.x;
    posY[f] = pt.y;
    posZ[f] = pt.z;
    groundArr[f] = space === '3d'
      ? (groundZOpt !== null ? groundZOpt : normZero(posZ[f] - hipHeight))
      : (groundYOpt !== null ? groundYOpt : normZero(posY[f] + hipHeight));
    const ds = hasPathFn || interpolation === 'catmull-rom'
      ? integrateSegmentArcSimpson(evalPath, u0, u1)
      : Math.hypot(posX[f] - posX[f - 1], posY[f] - posY[f - 1], posZ[f] - posZ[f - 1]);
    sTotal[f] = sTotal[f - 1] + ds;
  }

  // Dynamically bound defaulted stride lengths against geometric reach margin (accounting for ramp slope).
  const fullHeight = hipHeight + pelvisBobAmp;
  const safeReach = 0.98 * maxFootReach;
  if (fullHeight < safeReach && !fixedStrideProvided && (opts.maxStride === undefined || opts.baseStride === undefined)) {
    let maxSinSlope = 0;
    for (let f = 1; f < F; f++) {
      const ds = sTotal[f] - sTotal[f - 1];
      if (ds > 1e-6) {
        const dGround = Math.abs(groundArr[f] - groundArr[f - 1]);
        const sinSlope = clamp(dGround / ds, 0, 1);
        if (sinSlope > maxSinSlope) maxSinSlope = sinSlope;
      }
    }
    const bTerm = fullHeight * maxSinSlope;
    const hMax = -bTerm + Math.sqrt(bTerm * bTerm + (safeReach * safeReach - fullHeight * fullHeight));
    const reachMaxStride = (2 * hMax) / stanceDuty;
    if (opts.maxStride === undefined && maxStride > reachMaxStride) {
      if (opts.minStride === undefined) {
        minStride = Math.min(minStride, reachMaxStride);
      }
      maxStride = Math.max(minStride, reachMaxStride);
    }
    if (opts.baseStride === undefined && baseStride > maxStride) {
      baseStride = maxStride;
    }
  }

  // 2. Analytic centered finite-difference velocities.
  for (let f = 0; f < F; f++) {
    if (f === 0) {
      vxArr[f] = (posX[1] - posX[0]) / dt;
      vyArr[f] = (posY[1] - posY[0]) / dt;
      vzArr[f] = (posZ[1] - posZ[0]) / dt;
    } else if (f === lastFrame) {
      vxArr[f] = (posX[f] - posX[f - 1]) / dt;
      vyArr[f] = (posY[f] - posY[f - 1]) / dt;
      vzArr[f] = (posZ[f] - posZ[f - 1]) / dt;
    } else {
      vxArr[f] = (posX[f + 1] - posX[f - 1]) / (2 * dt);
      vyArr[f] = (posY[f + 1] - posY[f - 1]) / (2 * dt);
      vzArr[f] = (posZ[f + 1] - posZ[f - 1]) / (2 * dt);
    }
    speedArr[f] = normZero(Math.hypot(vxArr[f], vyArr[f], vzArr[f]));
  }

  // 3. Sticky deterministic facing hysteresis (zero mutable cross-seek state).
  if (reverseMode === 'backpedal') {
    for (let f = 0; f < F; f++) {
      facingArr[f] = initialFacing;
    }
  } else {
    let firstMoveFacing = null;
    for (let f = 0; f < F; f++) {
      if (Math.abs(vxArr[f]) > pauseSpeedEps) {
        firstMoveFacing = vxArr[f] >= 0 ? 1 : -1;
        break;
      }
    }
    let current = firstMoveFacing ?? initialFacing;
    for (let f = 0; f < F; f++) {
      if (Math.abs(vxArr[f]) > pauseSpeedEps) {
        current = vxArr[f] >= 0 ? 1 : -1;
      }
      facingArr[f] = current;
    }
  }

  // 4. Signed arc length, adaptive stride length, continuous gait phase φ(s), and foot lift.
  const computeStrideForSpeed = (spd) => {
    if (!adaptiveStride) return baseStride;
    const speedNorm = clamp(spd / runSpeed, 0, 1);
    return clamp(lerp(minStride, maxStride, speedNorm), minStride, maxStride);
  };

  for (let f = 0; f < F; f++) {
    const dirSign = reverseMode === 'backpedal'
      ? (vxArr[f] * facingArr[f] < -pauseSpeedEps ? -1 : 1)
      : 1;
    signedSpeedArr[f] = speedArr[f] <= pauseSpeedEps ? 0 : dirSign * speedArr[f];
    strideArr[f] = computeStrideForSpeed(speedArr[f]);
    liftArr[f] = speedArr[f] <= pauseSpeedEps
      ? 0
      : normZero(maxLift * clamp(speedArr[f] / runSpeed, 0.15, 1));
    if (f > 0) {
      const ds = sTotal[f] - sTotal[f - 1];
      const dxStep = posX[f] - posX[f - 1];
      const stepSign = reverseMode === 'backpedal' && dxStep * facingArr[f] < -1e-9 ? -1 : 1;
      sSigned[f] = sSigned[f - 1] + stepSign * ds;
      if (!adaptiveStride) {
        phiArr[f] = sSigned[f] / baseStride;
      } else {
        const midStride = 0.5 * (strideArr[f - 1] + strideArr[f]);
        phiArr[f] = phiArr[f - 1] + (stepSign * ds) / Math.max(1e-6, midStride);
      }
    }
  }

  // 5. Analytic window-smoothed acceleration torso lean & head counter-stabilization.
  const rawSignedAccel = new Float64Array(F);
  for (let f = 0; f < F; f++) {
    let ax;
    let ay;
    if (f === 0) {
      ax = (vxArr[1] - vxArr[0]) / dt;
      ay = (vyArr[1] - vyArr[0]) / dt;
    } else if (f === lastFrame) {
      ax = (vxArr[f] - vxArr[f - 1]) / dt;
      ay = (vyArr[f] - vyArr[f - 1]) / dt;
    } else {
      ax = (vxArr[f + 1] - vxArr[f - 1]) / (2 * dt);
      ay = (vyArr[f + 1] - vyArr[f - 1]) / (2 * dt);
    }
    if (space === '3d') {
      const hSpd = Math.hypot(vxArr[f], vyArr[f]);
      if (Math.abs(vyArr[f]) > Math.abs(vxArr[f]) && hSpd > pauseSpeedEps) {
        // Tangential horizontal acceleration along depth travel axis (positive = speeding up -> forward lean).
        rawSignedAccel[f] = normZero((vxArr[f] * ax + vyArr[f] * ay) / hSpd);
      } else {
        rawSignedAccel[f] = normZero(facingArr[f] * ax);
      }
    } else {
      rawSignedAccel[f] = normZero(facingArr[f] * ax);
    }
  }
  const weights = buildSymmetricTriangularWeights(leanSmoothWindow);
  const halfW = (leanSmoothWindow - 1) >>> 1;
  for (let f = 0; f < F; f++) {
    let accSmooth = 0;
    for (let k = -halfW; k <= halfW; k++) {
      const idx = clamp(f + k, 0, lastFrame);
      accSmooth += rawSignedAccel[idx] * weights[k + halfW];
    }
    const speedRatio = clamp(speedArr[f] / runSpeed, 0, 1);
    const accelLean = Math.abs(accSmooth) < 1e-6 ? 0 : accSmooth * leanGain;
    const targetLean = clamp(accelLean + cruiseLean * speedRatio, -maxTorsoLean, maxTorsoLean);
    torsoTiltArr[f] = normZero(targetLean);
    headTiltArr[f] = normZero(-torsoTiltArr[f] * headStabilization);
    const bobScale = speedArr[f] <= pauseSpeedEps ? 0 : clamp(speedArr[f] / briskSpeed, 0.25, 1);
    pelvisBobArr[f] = normZero(Math.abs(Math.sin(2 * Math.PI * phiArr[f])) * pelvisBobAmp * bobScale);
  }

  // 6. Anti-skate stance windows & foot world positions (`0.00 px` drift inside stance).
  const leftPlan = buildFootWindows(
    phiArr, posX, posY, posZ, groundArr, speedArr, facingArr, stanceDuty, pauseSpeedEps, 0, space,
  );
  const rightPlan = buildFootWindows(
    phiArr, posX, posY, posZ, groundArr, speedArr, facingArr, stanceDuty, pauseSpeedEps, 0.5, space,
  );

  const solveFootTrack = (plan) => {
    const fx = new Float64Array(F);
    const fy = new Float64Array(F);
    const fz = new Float64Array(F);
    const locked = plan.inStance;
    const wins = plan.windows;

    for (let f = 0; f < F; f++) {
      const wIdx = plan.winIdxOfFrame[f];
      if (wIdx >= 0) {
        const w = wins[wIdx];
        fx[f] = w.anchorX;
        fy[f] = w.anchorY;
        fz[f] = w.anchorZ;
      } else {
        // Swing arc strictly between adjacent locked stance windows.
        let prevW = null;
        let nextW = null;
        for (let i = 0; i < wins.length; i++) {
          if (wins[i].endFrame < f) prevW = wins[i];
          else if (wins[i].startFrame > f && nextW === null) {
            nextW = wins[i];
            break;
          }
        }
        const sStart = prevW ? prevW.endFrame : 0;
        const sEnd = nextW ? nextW.startFrame : lastFrame;
        const span = Math.max(1, sEnd - sStart);
        const su = clamp((f - sStart) / span, 0, 1);
        const eased = cycloidProgress(su);
        const startX = prevW ? prevW.anchorX : posX[sStart];
        const endX = nextW ? nextW.anchorX : posX[sEnd];
        const startY = prevW ? prevW.anchorY : (space === '3d' ? posY[sStart] : groundArr[sStart]);
        const endY = nextW ? nextW.anchorY : (space === '3d' ? posY[sEnd] : groundArr[sEnd]);
        const startZ = prevW ? prevW.anchorZ : (space === '3d' ? groundArr[sStart] : 0);
        const endZ = nextW ? nextW.anchorZ : (space === '3d' ? groundArr[sEnd] : 0);
        const lift = liftArr[f] * Math.sin(Math.PI * su);
        fx[f] = normZero(lerp(startX, endX, eased));
        if (space === '3d') {
          fy[f] = normZero(lerp(startY, endY, eased));
          fz[f] = normZero(lerp(startZ, endZ, eased) + lift);
        } else {
          fy[f] = normZero(lerp(startY, endY, eased) - lift);
          fz[f] = 0;
        }
      }
    }
    return { fx, fy, fz, locked, windows: wins, winIdxOfFrame: plan.winIdxOfFrame };
  };

  const footLTrack = solveFootTrack(leftPlan);
  const footRTrack = solveFootTrack(rightPlan);

  // 7. Build deterministic footstep event schedule from stance-entry frames.
  const classifyMode = (spd) => {
    if (spd <= pauseSpeedEps) return 'idle';
    if (spd >= runSpeed * 0.82) return 'run';
    if (spd >= briskSpeed * 0.82) return 'brisk';
    return 'walk';
  };

  const rawSteps = [];
  const collectFootSteps = (track, footName) => {
    for (let i = 0; i < track.windows.length; i++) {
      const w = track.windows[i];
      if (!w.isStepPlant) continue;
      const f = w.startFrame;
      const spd = speedArr[f];
      if (spd <= pauseSpeedEps) continue;
      const mode = classifyMode(spd);
      const safeMode = mode === 'idle' ? 'walk' : mode;
      rawSteps.push({
        frame: f,
        foot: footName,
        mode: safeMode,
        speed: spd,
        position: space === '3d'
          ? Object.freeze([w.anchorX, w.anchorY, w.anchorZ])
          : Object.freeze({ x: w.anchorX, y: w.anchorY }),
      });
    }
  };
  collectFootSteps(footLTrack, 'footL');
  collectFootSteps(footRTrack, 'footR');
  rawSteps.sort((a, b) => (a.frame - b.frame) || (a.foot < b.foot ? -1 : a.foot > b.foot ? 1 : 0));

  const footstepEvents = Object.freeze(rawSteps.map((st, idx) => {
    const prng = createPrng(deriveSeed(seed, `${planId}:footstep:${idx}`));
    const speedNorm = clamp(st.speed / runSpeed, 0, 1);
    return Object.freeze({
      id: `${planId}_step_${idx}_${st.foot}_f${st.frame}`,
      frame: st.frame,
      time: normZero(st.frame / fps),
      foot: st.foot,
      mode: st.mode,
      preset: footstepPresets[st.mode],
      speed: normZero(st.speed),
      volume: normZero(clamp(0.22 + 0.65 * speedNorm, 0.15, 0.92)),
      pitch: normZero(0.94 + prng.next() * 0.12),
      position: st.position,
    });
  }));

  // 8. Pre-bake immutable per-frame pose & state snapshots for O(1) seek-invariant lookup.
  const l1 = maxFootReach * (42 / 82);
  const l2 = maxFootReach * (40 / 82);
  const frames = new Array(F);

  for (let f = 0; f < F; f++) {
    const spd = speedArr[f];
    const mode = classifyMode(spd);
    const facing = facingArr[f];
    const bob = pelvisBobArr[f];
    const px = normZero(posX[f]);
    const py = space === '3d' ? normZero(posY[f]) : normZero(posY[f] - bob);
    const pz = space === '3d' ? normZero(posZ[f] + bob) : normZero(posZ[f]);
    const swingNorm = spd <= pauseSpeedEps ? 0 : clamp(spd / briskSpeed, 0.25, 1);
    const armPhase = Math.sin(2 * Math.PI * phiArr[f]);
    const shoulderL = normZero(-armPhase * armSwingAmp * swingNorm);
    const shoulderR = normZero(armPhase * armSwingAmp * swingNorm);
    const elbowBase = spd <= pauseSpeedEps ? 0.28 : lerp(0.32, 0.95, clamp(spd / runSpeed, 0, 1));
    const elbowL = normZero(clamp(elbowBase + Math.max(0, shoulderL) * 0.35, 0, 2.55));
    const elbowR = normZero(clamp(elbowBase + Math.max(0, shoulderR) * 0.35, 0, 2.55));

    const hip2DY = space === '3d' ? -pz : py;
    const footL2DY = space === '3d' ? -footLTrack.fz[f] : footLTrack.fy[f];
    const footR2DY = space === '3d' ? -footRTrack.fz[f] : footRTrack.fy[f];
    const legL = resolveLegAnglesFromFoot(px, hip2DY, footLTrack.fx[f], footL2DY, l1, l2, facing);
    const legR = resolveLegAnglesFromFoot(px, hip2DY, footRTrack.fx[f], footR2DY, l1, l2, facing);

    const fLWin = footLTrack.winIdxOfFrame[f];
    const fRWin = footRTrack.winIdxOfFrame[f];

    const pose = Object.freeze({
      torsoTilt: torsoTiltArr[f],
      headTilt: headTiltArr[f],
      shoulderL,
      elbowL,
      shoulderR,
      elbowR,
      hipL: legL.hip,
      kneeL: legL.knee,
      hipR: legR.hip,
      kneeR: legR.knee,
    });

    const footLObj = Object.freeze({
      world: space === '3d'
        ? Object.freeze([footLTrack.fx[f], normZero(footLTrack.fy[f] + 0.5 * hipWidth3D), footLTrack.fz[f]])
        : Object.freeze({ x: footLTrack.fx[f], y: footLTrack.fy[f] }),
      locked: footLTrack.locked[f] === 1,
      windowIndex: fLWin,
      anchor: fLWin >= 0
        ? Object.freeze(space === '3d'
          ? [footLTrack.windows[fLWin].anchorX, normZero(footLTrack.windows[fLWin].anchorY + 0.5 * hipWidth3D), footLTrack.windows[fLWin].anchorZ]
          : { x: footLTrack.windows[fLWin].anchorX, y: footLTrack.windows[fLWin].anchorY })
        : null,
    });

    const footRObj = Object.freeze({
      world: space === '3d'
        ? Object.freeze([footRTrack.fx[f], normZero(footRTrack.fy[f] - 0.5 * hipWidth3D), footRTrack.fz[f]])
        : Object.freeze({ x: footRTrack.fx[f], y: footRTrack.fy[f] }),
      locked: footRTrack.locked[f] === 1,
      windowIndex: fRWin,
      anchor: fRWin >= 0
        ? Object.freeze(space === '3d'
          ? [footRTrack.windows[fRWin].anchorX, normZero(footRTrack.windows[fRWin].anchorY - 0.5 * hipWidth3D), footRTrack.windows[fRWin].anchorZ]
          : { x: footRTrack.windows[fRWin].anchorX, y: footRTrack.windows[fRWin].anchorY })
        : null,
    });

    frames[f] = Object.freeze({
      frame: f,
      time: normZero(f / fps),
      space,
      mode,
      position: space === '3d'
        ? Object.freeze([px, py, pz])
        : Object.freeze({ x: px, y: py }),
      rawPosition: space === '3d'
        ? Object.freeze([normZero(posX[f]), normZero(posY[f]), normZero(posZ[f])])
        : Object.freeze({ x: normZero(posX[f]), y: normZero(posY[f]) }),
      velocity: space === '3d'
        ? Object.freeze([normZero(vxArr[f]), normZero(vyArr[f]), normZero(vzArr[f])])
        : Object.freeze({ x: normZero(vxArr[f]), y: normZero(vyArr[f]) }),
      speed: spd,
      signedSpeed: normZero(signedSpeedArr[f]),
      arcLength: normZero(sTotal[f]),
      signedArcLength: normZero(sSigned[f]),
      phase: normZero(phiArr[f]),
      strideLength: normZero(strideArr[f]),
      footLift: normZero(liftArr[f]),
      groundLevel: normZero(groundArr[f]),
      facing,
      torsoTilt: torsoTiltArr[f],
      headTilt: headTiltArr[f],
      pelvisBob: bob,
      pose,
      footL: footLObj,
      footR: footRObj,
    });
  }

  const evaluateAtFrame = (frame) => {
    const idx = assertIntRange(frame, 0, F - 1, 'Locomotion.evaluateAtFrame frame');
    return frames[idx];
  };

  const applyToRig = (rig, frame, applyOpts = {}) => {
    assertPlainObject(applyOpts, 'Locomotion.applyToRig opts', APPLY_OPT_KEYS);
    const rigSpace = normalizeRigSpace(rig);
    const st = evaluateAtFrame(frame);
    const preserveUpper = Boolean(applyOpts.preserveUpperBody ?? false);
    const useIk = applyOpts.useIk !== false;
    const applyPos = applyOpts.applyPosition !== false;
    const applyFacing = applyOpts.applyFacing !== false;
    let ikOffX = 0;
    let ikOffY = 0;
    let ikOffZ = 0;
    if (applyOpts.ikOffset !== undefined && applyOpts.ikOffset !== null) {
      if (Array.isArray(applyOpts.ikOffset)) {
        if (applyOpts.ikOffset.length < 2 || applyOpts.ikOffset.length > 3) {
          throw new RangeError('Locomotion.applyToRig ikOffset array must have length 2 or 3');
        }
        ikOffX = assertFinite(applyOpts.ikOffset[0], 'ikOffset[0]');
        ikOffY = assertFinite(applyOpts.ikOffset[1], 'ikOffset[1]');
        ikOffZ = applyOpts.ikOffset.length >= 3 ? assertFinite(applyOpts.ikOffset[2], 'ikOffset[2]') : 0;
      } else {
        assertPlainObject(applyOpts.ikOffset, 'Locomotion.applyToRig ikOffset', new Set(['x', 'y', 'z']));
        ikOffX = assertFinite(applyOpts.ikOffset.x, 'ikOffset.x');
        ikOffY = assertFinite(applyOpts.ikOffset.y, 'ikOffset.y');
        ikOffZ = applyOpts.ikOffset.z !== undefined ? assertFinite(applyOpts.ikOffset.z, 'ikOffset.z') : 0;
      }
    }

    const targetPose = preserveUpper
      ? {
          hipL: st.pose.hipL,
          kneeL: st.pose.kneeL,
          hipR: st.pose.hipR,
          kneeR: st.pose.kneeR,
        }
      : st.pose;

    if (rigSpace === '3d') {
      if (applyPos) {
        if (st.space === '3d') {
          rig.position = [st.position[0], st.position[1], st.position[2]];
        } else {
          rig.position = [st.position.x, rig.position[1] ?? 0, -st.position.y];
        }
      }
      if (applyFacing) {
        rig.facing = st.facing;
      }
      rig.setPose(targetPose);
      if (typeof rig.setIkTarget3D === 'function') {
        if (useIk) {
          const R = buildEulerMat3(rig.rotation);
          if (st.space === '3d') {
            const halfHip = 0.5 * (rig.proportions?.hipWidth3D ?? 0) * (rig.spaceBlend ?? 1) * (rig.scale ?? 1);
            const planHalfHip = 0.5 * hipWidth3D;
            const fL = st.footL.world;
            const fR = st.footR.world;
            const latVec = mat3MulVec3(R, [0, halfHip, 0]);
            rig.setIkTarget3D('footL', [
              normZero(fL[0] + latVec[0] + ikOffX),
              normZero(fL[1] - planHalfHip + latVec[1] + ikOffY),
              normZero(fL[2] + latVec[2] + ikOffZ),
            ]);
            rig.setIkTarget3D('footR', [
              normZero(fR[0] - latVec[0] + ikOffX),
              normZero(fR[1] + planHalfHip - latVec[1] + ikOffY),
              normZero(fR[2] - latVec[2] + ikOffZ),
            ]);
          } else {
            const halfHip = 0.5 * (rig.proportions?.hipWidth3D ?? 0) * (rig.spaceBlend ?? 1) * (rig.scale ?? 1);
            const yCenter = rig.position[1] ?? 0;
            const latVec = mat3MulVec3(R, [0, halfHip, 0]);
            rig.setIkTarget3D('footL', [
              normZero(st.footL.world.x + latVec[0] + ikOffX),
              normZero(yCenter + latVec[1] + ikOffZ),
              normZero(-st.footL.world.y + latVec[2] - ikOffY),
            ]);
            rig.setIkTarget3D('footR', [
              normZero(st.footR.world.x - latVec[0] + ikOffX),
              normZero(yCenter - latVec[1] + ikOffZ),
              normZero(-st.footR.world.y - latVec[2] - ikOffY),
            ]);
          }
        } else {
          rig.setIkTarget3D('footL', null);
          rig.setIkTarget3D('footR', null);
        }
      }
    } else {
      if (applyPos) {
        if (st.space === '2d') {
          rig.x = st.position.x;
          rig.y = st.position.y;
        } else {
          const pt2 = world3DToRig2D(st.position);
          rig.x = pt2.x;
          rig.y = pt2.y;
        }
      }
      if (applyFacing) {
        rig.facing = st.facing;
      }
      rig.walkPhase = 0;
      rig.setPose(targetPose, { preserveIk: preserveUpper });
      if (typeof rig.setIkTarget === 'function') {
        if (useIk) {
          const inv = invertMatrix(rig.getWorldMatrix());
          const wL = st.space === '2d' ? st.footL.world : world3DToRig2D(st.footL.world);
          const wR = st.space === '2d' ? st.footR.world : world3DToRig2D(st.footR.world);
          const localL = transformPoint(inv, wL.x + ikOffX, wL.y + ikOffY);
          const localR = transformPoint(inv, wR.x + ikOffX, wR.y + ikOffY);
          rig.setIkTarget('footL', { x: normZero(localL.x), y: normZero(localL.y) });
          rig.setIkTarget('footR', { x: normZero(localR.x), y: normZero(localR.y) });
        } else {
          rig.setIkTarget('footL', null);
          rig.setIkTarget('footR', null);
        }
      }
    }
    return st;
  };

  const buildFootstepAudioCues = (timelineOrGraph = null, cueOpts = {}) => {
    assertPlainObject(cueOpts, 'Locomotion.buildFootstepAudioCues opts', FOOTSTEP_OPT_KEYS);
    const width = cueOpts.width !== undefined ? assertPosFinite(cueOpts.width, 'width') : LAYOUT.width;
    const height = cueOpts.height !== undefined ? assertPosFinite(cueOpts.height, 'height') : LAYOUT.height;
    const camera = cueOpts.camera ?? null;
    const viewport = cueOpts.viewport ?? null;
    const maxPan = cueOpts.maxPan !== undefined ? assertFinite(cueOpts.maxPan, 'maxPan') : 0.85;
    if (maxPan <= 0 || maxPan > 1) {
      throw new RangeError(`maxPan must be in (0, 1], got ${maxPan}`);
    }
    const volumeScale = cueOpts.volumeScale !== undefined
      ? assertNonNegFinite(cueOpts.volumeScale, 'volumeScale')
      : 1;
    const worldToPxScale = cueOpts.worldToPxScale !== undefined
      ? assertPosFinite(cueOpts.worldToPxScale, 'worldToPxScale')
      : 180;
    const presetOverride = cueOpts.preset ?? cueOpts.footstepPreset ?? null;
    const customPresets = presetOverride !== null
      ? normalizeFootstepPresets(presetOverride, 'buildFootstepAudioCues.preset')
      : null;
    const label = cueOpts.label !== undefined ? nfc(cueOpts.label) : planId;

    const cues = footstepEvents.map((ev) => {
      let spatialTarget;
      if (space === '3d') {
        if (viewport && typeof viewport.projectToWorld === 'function') {
          const p = viewport.projectToWorld(ev.position, ev.time);
          spatialTarget = { x: p.x, y: p.y };
        } else if (viewport && typeof viewport.project === 'function') {
          const p = viewport.project(ev.position, ev.time);
          spatialTarget = { x: p.x, y: p.y };
        } else {
          const p2 = world3DToRig2D(ev.position, { scale: 1 });
          spatialTarget = { x: p2.x * worldToPxScale, y: p2.y * worldToPxScale };
        }
      } else {
        spatialTarget = ev.position;
      }
      const pan = normZero(computeSpatialPan(spatialTarget, camera, {
        width,
        height,
        t: ev.time,
        maxPan,
      }));
      const preset = customPresets ? customPresets[ev.mode] : ev.preset;
      return Object.freeze({
        id: ev.id,
        frame: ev.frame,
        time: ev.time,
        foot: ev.foot,
        mode: ev.mode,
        preset,
        volume: normZero(clamp(ev.volume * volumeScale, 0, 1)),
        pitch: ev.pitch,
        pan,
        label,
        position: ev.position,
      });
    });

    if (timelineOrGraph !== null && timelineOrGraph !== undefined) {
      let byPlan = BOUND_LOCOMOTION_CUES.get(timelineOrGraph);
      if (!byPlan) {
        byPlan = new WeakMap();
        BOUND_LOCOMOTION_CUES.set(timelineOrGraph, byPlan);
      }
      let seen = byPlan.get(frames);
      if (!seen) {
        seen = new Map();
        byPlan.set(frames, seen);
      }
      const isTimeline = typeof timelineOrGraph.sfx === 'function';
      const isArray = Array.isArray(timelineOrGraph);
      const isEventsObj = !isTimeline && !isArray && Array.isArray(timelineOrGraph.events);
      if (!isTimeline && !isArray && !isEventsObj) {
        throw new TypeError('buildFootstepAudioCues target must be a Timeline, AudioEventGraph, Array, or null');
      }
      const removeById = (arr, id) => {
        if (!Array.isArray(arr)) return;
        for (let j = arr.length - 1; j >= 0; j--) {
          if (arr[j] && arr[j].id === id) arr.splice(j, 1);
        }
      };
      for (let i = 0; i < cues.length; i++) {
        const cue = cues[i];
        const sig = `${cue.preset}|${cue.volume}|${cue.pan}|${cue.pitch}|${cue.label}`;
        if (seen.get(cue.id) === sig) continue;
        if (seen.has(cue.id)) {
          if (isTimeline) removeById(timelineOrGraph.sfxEvents, cue.id);
          else if (isArray) removeById(timelineOrGraph, cue.id);
          else removeById(timelineOrGraph.events, cue.id);
        }
        seen.set(cue.id, sig);
        if (isTimeline) {
          timelineOrGraph.sfx({
            id: cue.id,
            preset: cue.preset,
            volume: cue.volume,
            pitch: cue.pitch,
            pan: cue.pan,
            label: cue.label,
          }, cue.time);
        } else if (isArray) {
          timelineOrGraph.push(cue);
        } else {
          timelineOrGraph.events.push(cue);
        }
      }
    }

    return Object.freeze(cues);
  };

  return Object.freeze({
    id: planId,
    space,
    fps,
    durationFrames: F,
    totalArcLength: normZero(sTotal[lastFrame]),
    stanceDuty,
    adaptiveStride,
    reverseMode,
    seed,
    frames: Object.freeze(frames),
    leftWindows: Object.freeze(footLTrack.windows),
    rightWindows: Object.freeze(footRTrack.windows),
    footstepEvents,
    evaluateAtFrame,
    applyToRig,
    buildFootstepAudioCues,
  });
}

/**
 * Class wrapper around `bakeLocomotionPlan()`.
 */
export class ProceduralLocomotion {
  constructor(opts = {}) {
    this.plan = bakeLocomotionPlan(opts);
    this.id = this.plan.id;
    this.space = this.plan.space;
    this.fps = this.plan.fps;
    this.durationFrames = this.plan.durationFrames;
    this.totalArcLength = this.plan.totalArcLength;
  }

  evaluateAtFrame(frame) {
    return this.plan.evaluateAtFrame(frame);
  }

  applyToRig(rig, frame, opts = {}) {
    return this.plan.applyToRig(rig, frame, opts);
  }

  getFootstepEvents() {
    return this.plan.footstepEvents;
  }

  buildFootstepAudioCues(timelineOrGraph = null, opts = {}) {
    return this.plan.buildFootstepAudioCues(timelineOrGraph, opts);
  }
}

export function createProceduralLocomotion(opts = {}) {
  return new ProceduralLocomotion(opts);
}

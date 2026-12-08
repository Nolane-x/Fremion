/**
 * High-FPS Character Kinematics, Spline Evaluators, Ground Clamp & Foot-Lock IK (W6-M3 / ADR-023)
 *
 * 100% browser-safe pure ESM module:
 * - Selectable character cadence validation & integer-safe quantization (12 | 24 | 30 | 45 | 60 fps)
 * - Cubic Hermite & Centripetal Catmull-Rom (alpha = 0.5) splines
 * - C1 PoseTrack evaluator (bone angles, root offsets, volume-preserving squash, expression holds)
 * - Volume-preserving squash & stretch helper (scaleX * scaleY === 1)
 * - Ground-plane clamping & anti-skate footLock pinning window solver
 */

import {
  clamp,
  lerp,
  resolveEasing,
  evaluateCubicHermite,
  evaluateCatmullRom,
} from '../core/easing.js';

export { evaluateCubicHermite, evaluateCatmullRom };

export const VALID_CHARACTER_FPS = Object.freeze([12, 24, 30, 45, 60]);
const VALID_CHARACTER_FPS_SET = new Set(VALID_CHARACTER_FPS);

export const CHARACTER_EXPRESSIONS = Object.freeze([
  'neutral',
  'curious',
  'focused',
  'excited',
  'shocked',
  'proud',
  'thinking',
]);
const CHARACTER_EXPRESSION_SET = new Set(CHARACTER_EXPRESSIONS);

const BONE_KEYS = Object.freeze([
  'torsoTilt', 'headTilt',
  'shoulderL', 'elbowL',
  'shoulderR', 'elbowR',
  'hipL', 'kneeL',
  'hipR', 'kneeR',
]);

const BASE_POSE_PRESETS = Object.freeze({
  idle: Object.freeze({
    torsoTilt: 0.04, headTilt: 0.0,
    shoulderL: -0.22, elbowL: 0.28, shoulderR: 0.25, elbowR: 0.35,
    hipL: -0.18, kneeL: 0.12, hipR: 0.20, kneeR: 0.15,
  }),
  push: Object.freeze({
    torsoTilt: 0.38, headTilt: -0.1,
    shoulderL: 1.15, elbowL: 0.25, shoulderR: 1.25, elbowR: 0.20,
    hipL: -0.55, kneeL: 0.15, hipR: 0.55, kneeR: 0.65,
  }),
  climb: Object.freeze({
    torsoTilt: 0.12, headTilt: -0.15,
    shoulderL: 2.20, elbowL: 0.85, shoulderR: 1.10, elbowR: 1.10,
    hipL: 0.75, kneeL: 1.05, hipR: 0.15, kneeR: 0.35,
  }),
  jump: Object.freeze({
    torsoTilt: 0.18, headTilt: -0.05,
    shoulderL: 1.80, elbowL: 0.50, shoulderR: 2.10, elbowR: 0.40,
    hipL: 0.70, kneeL: 1.10, hipR: -0.35, kneeR: 0.75,
  }),
  brace: Object.freeze({
    torsoTilt: 0.28, headTilt: 0.05,
    shoulderL: 0.90, elbowL: 1.10, shoulderR: 1.00, elbowR: 1.15,
    hipL: -0.55, kneeL: 0.85, hipR: 0.55, kneeR: 0.95,
  }),
  point: Object.freeze({
    torsoTilt: 0.05, headTilt: 0.0,
    shoulderL: -0.25, elbowL: 0.30, shoulderR: 1.55, elbowR: 0.05,
    hipL: -0.16, kneeL: 0.10, hipR: 0.18, kneeR: 0.12,
  }),
});

const TRACK_INTERPOLATIONS = new Set(['catmull-rom', 'hermite', 'linear']);

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

/**
 * Validate selectable character frame cadence (12 | 24 | 30 | 45 | 60 fps).
 */
export function validateCharacterFps(fps) {
  if (typeof fps !== 'number') {
    throw new TypeError(`characterFps must be a number (${VALID_CHARACTER_FPS.join(' | ')}), got ${typeof fps}`);
  }
  if (!Number.isFinite(fps) || !VALID_CHARACTER_FPS_SET.has(fps)) {
    throw new RangeError(
      `Invalid characterFps ${fps}; expected one of: ${VALID_CHARACTER_FPS.join(', ')}`,
    );
  }
  return fps;
}

/**
 * Validate minimal Obsidian character facial expression name.
 */
export function validateCharacterExpression(expression) {
  if (typeof expression !== 'string') {
    throw new TypeError(`StickCharacterRig expression must be a string, got ${typeof expression}`);
  }
  const norm = expression.normalize('NFC').trim();
  if (!CHARACTER_EXPRESSION_SET.has(norm)) {
    throw new RangeError(
      `Unknown StickCharacterRig expression "${expression}"; expected one of: ${CHARACTER_EXPRESSIONS.join(', ')}`,
    );
  }
  return norm;
}

/**
 * Integer-safe scene frame quantization for selectable character fps.
 * Returns the canonical first scene frame of the active character-fps bucket so
 * repeated calls are idempotent (`q(q(f)) === q(f)`) and immune to float drift.
 */
export function quantizeCharacterFrame(frame, sceneFps = 60, characterFps = 60) {
  if (typeof frame !== 'number' || !Number.isFinite(frame)) {
    throw new TypeError(`quantizeCharacterFrame expects finite frame, got ${frame}`);
  }
  if (typeof sceneFps !== 'number' || !Number.isFinite(sceneFps) || sceneFps <= 0) {
    throw new RangeError(`quantizeCharacterFrame sceneFps must be positive finite, got ${sceneFps}`);
  }
  const cFps = validateCharacterFps(characterFps);
  const baseFrame = Math.round(frame);
  if (cFps >= sceneFps) {
    return normZero(baseFrame);
  }
  const bucket = Math.floor((baseFrame * cFps) / sceneFps + 1e-9);
  if (bucket === 0) return 0;
  return normZero(Math.ceil((bucket * sceneFps) / cFps - 1e-9));
}

/**
 * Integer-safe timestamp quantization onto `1 / characterFps` steps.
 * Avoids IEEE-754 drift (e.g. `(5/60) * 24 === 1.9999999998`) via sceneFps snapping.
 */
export function quantizeCharacterTime(t, characterFps = 60, sceneFps = 60) {
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new TypeError(`quantizeCharacterTime expects finite time t, got ${t}`);
  }
  const cFps = validateCharacterFps(characterFps);
  if (typeof sceneFps !== 'number' || !Number.isFinite(sceneFps) || sceneFps <= 0) {
    throw new RangeError(`quantizeCharacterTime sceneFps must be positive finite, got ${sceneFps}`);
  }
  const scaledScene = t * sceneFps;
  const nearestFrame = Math.round(scaledScene);
  let bucket;
  if (Math.abs(scaledScene - nearestFrame) < 1e-7) {
    bucket = Math.floor((nearestFrame * cFps) / sceneFps + 1e-9);
  } else {
    bucket = Math.floor(t * cFps + 1e-9);
  }
  return normZero(bucket / cFps);
}

/**
 * Volume-preserving squash & stretch scale helper enforcing `scaleX * scaleY === 1`
 * safely bounded against 0, negative values, NaN, and Infinity.
 */
export function computeVolumePreservingScale(squashRatio = 1, bounds = null, opts = {}) {
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('computeVolumePreservingScale opts must be a plain object');
  }
  const safeOpts = opts ?? {};
  const minScale = Number.isFinite(safeOpts.minScale) && safeOpts.minScale > 0
    ? Math.max(1e-4, safeOpts.minScale)
    : 0.05;
  const maxScale = Number.isFinite(safeOpts.maxScale) && safeOpts.maxScale >= minScale
    ? safeOpts.maxScale
    : Math.max(minScale, 20);
  const axis = safeOpts.axis === 'x' ? 'x' : 'y';

  let safeRatio;
  if (typeof squashRatio !== 'number' || Number.isNaN(squashRatio)) {
    safeRatio = 1;
  } else if (squashRatio === Infinity) {
    safeRatio = maxScale;
  } else if (squashRatio === -Infinity || squashRatio <= 0) {
    safeRatio = minScale;
  } else {
    safeRatio = clamp(squashRatio, minScale, maxScale);
  }

  const scaleY = axis === 'y' ? safeRatio : 1 / safeRatio;
  const scaleX = 1 / scaleY;

  const out = { scaleX, scaleY };
  if (bounds && typeof bounds === 'object') {
    const bx = Number.isFinite(bounds.x) ? bounds.x : 0;
    const by = Number.isFinite(bounds.y) ? bounds.y : 0;
    const bw = Number.isFinite(bounds.width) ? bounds.width : 0;
    const bh = Number.isFinite(bounds.height) ? bounds.height : 0;
    out.anchorOffsetX = normZero((bx + bw * 0.5) * (1 - scaleX));
    out.anchorOffsetY = normZero((by + bh) * (1 - scaleY));
  }
  return out;
}

/**
 * Clamp a 2D point against a floor plane `groundY` (Canvas2D +Y down: y <= groundY).
 */
export function clampGroundY(point, groundY, opts = {}) {
  if (!point || typeof point !== 'object' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new RangeError('clampGroundY requires finite point { x, y }');
  }
  if (groundY === null || groundY === undefined) {
    return { x: normZero(point.x), y: normZero(point.y), clamped: false };
  }
  if (typeof groundY !== 'number' || !Number.isFinite(groundY)) {
    throw new RangeError(`clampGroundY groundY must be null or finite number, got ${groundY}`);
  }
  const offset = Number.isFinite(opts?.footOffsetY) ? opts.footOffsetY : 0;
  const limitY = groundY - offset;
  if (point.y > limitY) {
    return { x: normZero(point.x), y: normZero(limitY), clamped: true };
  }
  return { x: normZero(point.x), y: normZero(point.y), clamped: false };
}

function normalizeLockSide(rawList, sideName) {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) {
    throw new TypeError(`footLock.${sideName} must be an array of [t0, t1] windows`);
  }
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    let t0;
    let t1;
    let pin = null;
    if (Array.isArray(item)) {
      if (item.length < 2) {
        throw new RangeError(`footLock.${sideName}[${i}] must have [t0, t1]`);
      }
      t0 = item[0];
      t1 = item[1];
      if (item[2] !== undefined && item[2] !== null) {
        if (typeof item[2] !== 'object' || !Number.isFinite(item[2].x) || !Number.isFinite(item[2].y)) {
          throw new RangeError(`footLock.${sideName}[${i}][2] pin must have finite { x, y }`);
        }
        pin = { x: Number(item[2].x), y: Number(item[2].y) };
      }
    } else if (item && typeof item === 'object') {
      t0 = item.t0 ?? item.start;
      t1 = item.t1 ?? item.end;
      const rawPin = item.pin ?? item.point ?? null;
      if (rawPin !== null) {
        if (typeof rawPin !== 'object' || !Number.isFinite(rawPin.x) || !Number.isFinite(rawPin.y)) {
          throw new RangeError(`footLock.${sideName}[${i}].pin must have finite { x, y }`);
        }
        pin = { x: Number(rawPin.x), y: Number(rawPin.y) };
      }
    } else {
      throw new TypeError(`footLock.${sideName}[${i}] must be [t0, t1] or { start, end, pin? }`);
    }

    if (typeof t0 !== 'number' || !Number.isFinite(t0) || typeof t1 !== 'number' || !Number.isFinite(t1)) {
      throw new RangeError(`footLock.${sideName}[${i}] bounds must be finite numbers`);
    }
    if (t1 < t0) {
      throw new RangeError(`footLock.${sideName}[${i}] end (${t1}) must be >= start (${t0})`);
    }
    const entry = { t0: normZero(t0), t1: normZero(t1) };
    if (pin) entry.pin = pin;
    if (!Array.isArray(item) && item && item.sampleAt !== undefined && item.sampleAt !== null) {
      if (typeof item.sampleAt !== 'function') {
        throw new TypeError(`footLock.${sideName}[${i}].sampleAt must be a function`);
      }
      entry.sampleAt = item.sampleAt;
    }
    out.push(entry);
  }
  out.sort((a, b) => (a.t0 - b.t0) || (a.t1 - b.t1));
  return out;
}

/**
 * Validate and normalize `{ left: [[t0, t1], ...], right: [[t0, t1], ...] }` foot-lock windows.
 */
export function normalizeFootLockConfig(footLock) {
  if (footLock === null || footLock === undefined) return null;
  if (typeof footLock !== 'object' || Array.isArray(footLock)) {
    throw new TypeError('footLock must be null or a { left?, right? } object');
  }
  const out = {
    left: normalizeLockSide(footLock.left, 'left'),
    right: normalizeLockSide(footLock.right, 'right'),
  };
  if (footLock.sampleAt !== undefined && footLock.sampleAt !== null) {
    if (typeof footLock.sampleAt !== 'function') {
      throw new TypeError('footLock.sampleAt must be a function');
    }
    out.sampleAt = footLock.sampleAt;
  }
  return out;
}

/**
 * Resolve active foot-lock world/local pin targets at time `t`.
 */
export function solveFootLockTargets(footLockConfig, t, opts = {}) {
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new RangeError(`solveFootLockTargets t must be finite, got ${t}`);
  }
  const normalized = normalizeFootLockConfig(footLockConfig);
  if (!normalized) {
    return { left: null, right: null };
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const eps = Number.isFinite(safeOpts.eps) && safeOpts.eps >= 0 ? safeOpts.eps : 1e-6;
  const groundY = safeOpts.groundY ?? null;
  const resolvePin = typeof safeOpts.resolvePin === 'function' ? safeOpts.resolvePin : null;
  const worldToLocal = typeof safeOpts.worldToLocal === 'function' ? safeOpts.worldToLocal : null;

  const resolveSide = (sideName) => {
    const windows = normalized[sideName];
    for (let i = 0; i < windows.length; i++) {
      const win = windows[i];
      if (t >= win.t0 - eps && t <= win.t1 + eps) {
        let rawPin = win.pin ?? null;
        if (!rawPin && resolvePin) {
          rawPin = resolvePin(sideName, win, i);
        }
        if (!rawPin || !Number.isFinite(rawPin.x) || !Number.isFinite(rawPin.y)) {
          return null;
        }
        const worldPin = groundY != null
          ? clampGroundY(rawPin, groundY, safeOpts)
          : { x: normZero(rawPin.x), y: normZero(rawPin.y), clamped: false };
        const localTarget = worldToLocal
          ? worldToLocal({ x: worldPin.x, y: worldPin.y })
          : { x: worldPin.x, y: worldPin.y };
        return {
          side: sideName,
          limb: sideName === 'left' ? 'footL' : 'footR',
          windowIndex: i,
          t0: win.t0,
          t1: win.t1,
          worldPin: { x: worldPin.x, y: worldPin.y },
          localTarget: { x: normZero(localTarget.x), y: normZero(localTarget.y) },
        };
      }
    }
    return null;
  };

  return {
    left: resolveSide('left'),
    right: resolveSide('right'),
  };
}

function resolveKeyframePose(kf, basePose, posePresets) {
  const presets = posePresets && typeof posePresets === 'object' ? posePresets : BASE_POSE_PRESETS;
  let resolved = { ...basePose };

  if (typeof kf.pose === 'string') {
    const pName = kf.pose.trim();
    if (!Object.hasOwn(presets, pName)) {
      throw new RangeError(`Unknown pose preset "${kf.pose}" in evaluatePoseTrack`);
    }
    resolved = { ...presets[pName] };
  } else if (kf.pose && typeof kf.pose === 'object' && !Array.isArray(kf.pose)) {
    for (const k of BONE_KEYS) {
      if (Object.hasOwn(kf.pose, k) && kf.pose[k] !== undefined) {
        if (typeof kf.pose[k] !== 'number' || !Number.isFinite(kf.pose[k])) {
          throw new RangeError(`Pose keyframe "${k}" must be finite, got ${kf.pose[k]}`);
        }
        resolved[k] = kf.pose[k];
      }
    }
  } else if (kf.pose !== undefined) {
    throw new TypeError('Pose keyframe "pose" must be a preset name or plain pose object');
  }

  // Also allow inline bone keys directly on the keyframe object
  for (const k of BONE_KEYS) {
    if (Object.hasOwn(kf, k) && kf[k] !== undefined) {
      if (typeof kf[k] !== 'number' || !Number.isFinite(kf[k])) {
        throw new RangeError(`Keyframe "${k}" must be finite, got ${kf[k]}`);
      }
      resolved[k] = kf[k];
    }
  }

  return resolved;
}

function computeScalarTrackSlopes(times, values) {
  const n = times.length;
  const slopes = new Array(n).fill(0);
  if (n < 2) return slopes;

  const dt01 = times[1] - times[0];
  slopes[0] = dt01 > 1e-9 ? (values[1] - values[0]) / dt01 : 0;

  const dtLast = times[n - 1] - times[n - 2];
  slopes[n - 1] = dtLast > 1e-9 ? (values[n - 1] - values[n - 2]) / dtLast : 0;

  for (let i = 1; i < n - 1; i++) {
    const dt0 = times[i] - times[i - 1];
    const dt1 = times[i + 1] - times[i];
    if (dt0 <= 1e-9 && dt1 <= 1e-9) {
      slopes[i] = 0;
    } else if (dt0 <= 1e-9) {
      slopes[i] = (values[i + 1] - values[i]) / dt1;
    } else if (dt1 <= 1e-9) {
      slopes[i] = (values[i] - values[i - 1]) / dt0;
    } else {
      // Yuksel knot-consistent C1 tangent formula
      slopes[i] = (
        (values[i] - values[i - 1]) / dt0
        - (values[i + 1] - values[i - 1]) / (dt0 + dt1)
        + (values[i + 1] - values[i]) / dt1
      );
    }
  }
  return slopes;
}

/**
 * Deterministic C1 pose-track evaluator across bone angles, root `(x, y)` offsets,
 * volume-preserving squash, `eyeLookOffset`, and held discrete `expression` / `facing`.
 */
export function evaluatePoseTrack(keyframes, u, opts = {}) {
  if (!Array.isArray(keyframes)) {
    throw new TypeError('evaluatePoseTrack requires an Array of keyframes');
  }
  if (keyframes.length === 0) {
    throw new RangeError('evaluatePoseTrack requires at least 1 keyframe');
  }
  if (typeof u !== 'number' || !Number.isFinite(u)) {
    throw new RangeError(`evaluatePoseTrack u must be finite, got ${u}`);
  }
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('evaluatePoseTrack opts must be a plain object');
  }

  const safeOpts = opts ?? {};
  const interpolation = safeOpts.interpolation ?? 'catmull-rom';
  if (!TRACK_INTERPOLATIONS.has(interpolation)) {
    throw new RangeError(
      `Unknown evaluatePoseTrack interpolation "${interpolation}"; expected 'catmull-rom', 'hermite', or 'linear'`,
    );
  }
  const alpha = safeOpts.alpha ?? 0.5;
  if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    throw new RangeError(`evaluatePoseTrack alpha must be finite in [0, 1], got ${alpha}`);
  }

  const basePose = safeOpts.basePose && typeof safeOpts.basePose === 'object'
    ? { ...BASE_POSE_PRESETS.idle, ...safeOpts.basePose }
    : { ...BASE_POSE_PRESETS.idle };

  const n = keyframes.length;
  const normalized = new Array(n);
  let lastExpr = 'neutral';
  let lastFacing = 1;

  for (let i = 0; i < n; i++) {
    const kf = keyframes[i];
    if (!kf || typeof kf !== 'object' || Array.isArray(kf)) {
      throw new TypeError(`evaluatePoseTrack keyframes[${i}] must be a plain object`);
    }
    const rawTime = kf.u ?? kf.t ?? kf.time ?? (n === 1 ? 0 : i / (n - 1));
    if (typeof rawTime !== 'number' || !Number.isFinite(rawTime)) {
      throw new RangeError(`evaluatePoseTrack keyframes[${i}] time/u must be finite, got ${rawTime}`);
    }
    if (i > 0 && rawTime < normalized[i - 1].time) {
      throw new RangeError(
        `evaluatePoseTrack keyframes must be monotonically non-decreasing (${rawTime} < ${normalized[i - 1].time} at index ${i})`,
      );
    }

    const pose = resolveKeyframePose(kf, basePose, safeOpts.posePresets);
    const rx = kf.x ?? kf.offset?.x ?? kf.rootOffset?.x ?? 0;
    const ry = kf.y ?? kf.offset?.y ?? kf.rootOffset?.y ?? 0;
    if (typeof rx !== 'number' || !Number.isFinite(rx) || typeof ry !== 'number' || !Number.isFinite(ry)) {
      throw new RangeError(`evaluatePoseTrack keyframes[${i}] root x/y must be finite`);
    }
    const rawSquash = kf.squash ?? kf.squashRatio ?? 1;
    if (typeof rawSquash !== 'number' || !Number.isFinite(rawSquash) || rawSquash <= 0) {
      throw new RangeError(`evaluatePoseTrack keyframes[${i}] squash must be positive finite, got ${rawSquash}`);
    }

    const eyeX = kf.eyeLookOffset?.x ?? 0;
    const eyeY = kf.eyeLookOffset?.y ?? 0;
    if (typeof eyeX !== 'number' || !Number.isFinite(eyeX) || typeof eyeY !== 'number' || !Number.isFinite(eyeY)) {
      throw new RangeError(`evaluatePoseTrack keyframes[${i}] eyeLookOffset must have finite { x, y }`);
    }

    if (kf.expression !== undefined && kf.expression !== null) {
      lastExpr = validateCharacterExpression(kf.expression);
    }
    if (kf.facing !== undefined) {
      if (kf.facing !== 1 && kf.facing !== -1) {
        throw new RangeError(
          `evaluatePoseTrack keyframes[${i}].facing must be 1 or -1, got ${kf.facing}`,
        );
      }
      lastFacing = kf.facing;
    }
    const easeFn = kf.ease !== undefined && kf.ease !== null ? resolveEasing(kf.ease) : null;

    normalized[i] = {
      time: rawTime,
      pose,
      x: rx,
      y: ry,
      squash: rawSquash,
      eyeLookOffset: { x: eyeX, y: eyeY },
      expression: lastExpr,
      hasExplicitExpression: kf.expression !== undefined && kf.expression !== null,
      facing: lastFacing,
      tangents: kf.tangents && typeof kf.tangents === 'object' ? kf.tangents : null,
      ease: kf.ease ?? null,
      easeFn,
    };
  }

  if (n === 1) {
    const k0 = normalized[0];
    const scale = computeVolumePreservingScale(k0.squash);
    return {
      pose: { ...k0.pose },
      x: normZero(k0.x),
      y: normZero(k0.y),
      squash: k0.squash,
      scaleX: scale.scaleX,
      scaleY: scale.scaleY,
      expression: k0.expression,
      eyeLookOffset: { x: normZero(k0.eyeLookOffset.x), y: normZero(k0.eyeLookOffset.y) },
      facing: k0.facing,
      segmentIndex: 0,
      localU: 0,
    };
  }

  const uMin = normalized[0].time;
  const uMax = normalized[n - 1].time;
  const uClamped = clamp(u, uMin, uMax);

  let seg = n - 2;
  for (let i = 0; i < n - 1; i++) {
    if (uClamped <= normalized[i + 1].time) {
      seg = i;
      break;
    }
  }

  const kA = normalized[seg];
  const kB = normalized[seg + 1];
  const dt = kB.time - kA.time;
  const rawS = dt > 1e-12 ? clamp((uClamped - kA.time) / dt, 0, 1) : 0;
  const easeFn = kA.easeFn ?? ((val) => val);
  const s = easeFn(rawS);

  const times = normalized.map((k) => k.time);

  const evalScalarChannel = (getter, tangentKey = null) => {
    if (dt <= 1e-12) return getter(kA);
    const vA = getter(kA);
    const vB = getter(kB);
    if (interpolation === 'linear') {
      return lerp(vA, vB, s);
    }
    const vals = normalized.map(getter);
    const slopes = computeScalarTrackSlopes(times, vals);
    const slopeA = (interpolation === 'hermite' && tangentKey && Number.isFinite(kA.tangents?.[tangentKey]))
      ? kA.tangents[tangentKey]
      : slopes[seg];
    const slopeB = (interpolation === 'hermite' && tangentKey && Number.isFinite(kB.tangents?.[tangentKey]))
      ? kB.tangents[tangentKey]
      : slopes[seg + 1];
    return evaluateCubicHermite(vA, slopeA * dt, vB, slopeB * dt, s);
  };

  const outPose = {};
  for (const bone of BONE_KEYS) {
    outPose[bone] = normZero(evalScalarChannel((k) => k.pose[bone], bone));
  }

  let outX;
  let outY;
  if (interpolation === 'catmull-rom' && alpha > 0 && dt > 1e-12 && safeOpts.spatialRoot === true) {
    const pts = normalized.map((k) => ({ x: k.x, y: k.y }));
    const uNorm = uMax > uMin ? (uClamped - uMin) / (uMax - uMin) : 0;
    const pt = evaluateCatmullRom(pts, uNorm, { alpha });
    outX = normZero(pt.x);
    outY = normZero(pt.y);
  } else {
    outX = normZero(evalScalarChannel((k) => k.x, 'x'));
    outY = normZero(evalScalarChannel((k) => k.y, 'y'));
  }

  const outSquash = Math.max(0.05, evalScalarChannel((k) => k.squash, 'squash'));
  const scale = computeVolumePreservingScale(outSquash);
  const eyeX = normZero(evalScalarChannel((k) => k.eyeLookOffset.x));
  const eyeY = normZero(evalScalarChannel((k) => k.eyeLookOffset.y));

  // Discrete holds for expression & facing
  const heldKf = rawS >= 1 - 1e-9 ? kB : kA;

  return {
    pose: outPose,
    x: outX,
    y: outY,
    squash: normZero(outSquash),
    scaleX: scale.scaleX,
    scaleY: scale.scaleY,
    expression: heldKf.expression,
    eyeLookOffset: { x: eyeX, y: eyeY },
    facing: heldKf.facing,
    segmentIndex: seg,
    localU: normZero(rawS),
  };
}

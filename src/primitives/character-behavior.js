/**
 * Live Character Behavior & Acting Executor (`CharacterBehavior`) — Wave 13 Milestone 5 (`W13-M5` / `ADR-071`)
 *
 * - 100% browser-safe pure JS ESM (zero platform built-ins, studio, render, or external deps).
 * - Executes `fremion.motion/v2` `behaviorIntent` (`{ mood, focusTargetId, energy, notes }`) strictly
 *   as a pure function of integer `frame` (`Mulberry32`-seeded breathing phase offsets, zero `dt` drift).
 * - Maps all moods exclusively onto shipped `CHARACTER_EXPRESSIONS`
 *   (`neutral`, `curious`, `focused`, `excited`, `shocked`, `proud`, `thinking`).
 * - Deterministic gaze / look-at tracking supporting 2D `StickCharacterRig`, 3D `CharacterRig3D`,
 *   `Node.getWorldPosition()`, and plain `{ x, y, [z] }` focus targets (`CharacterRig3D` has no `eyeLookOffset`
 *   property, so 3D gaze drives `headTilt`, `neckTwist3D`, and `headAbduction3D` only).
 * - Anticipation / hesitation reaction beats driven by personality timing multipliers.
 * - Idempotent `applyBehaviorToRig` supporting repeated calls at the same frame without drift.
 */

import { clamp, lerp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { LAYOUT } from '../core/palette.js';
import { CHARACTER_EXPRESSIONS, STICK_POSE_BONE_KEYS } from './stick-character-rig.js';
import { mat3Mul, mat3MulVec3, mat3Transpose } from './camera-3d.js';
import { world3DToRig2D } from './character-rig-3d.js';

const EXPRESSION_SET = new Set(CHARACTER_EXPRESSIONS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BEHAVIOR_INTENT_KEYS = new Set(['mood', 'focusTargetId', 'energy', 'notes']);
const PERSONALITY_KEYS = new Set(['tempo', 'anticipationScale', 'overshootScale', 'hesitationFrames', 'idleAmplitude']);
const BEAT_OPT_KEYS = new Set([
  'startFrame',
  'windUpFrames',
  'holdFrames',
  'actionFrames',
  'settleFrames',
  'amplitude',
  'overshoot',
  'personality',
]);
const REACTION_OPT_KEYS = new Set([
  'delayFrames',
  'hesitationFrames',
  'windUpFrames',
  'holdFrames',
  'actionFrames',
  'settleFrames',
  'amplitude',
  'direction',
  'overshoot',
  'personality',
]);
const EVAL_OPT_KEYS = new Set([
  'fps',
  'seed',
  'actorId',
  'targetsById',
  'personality',
  'maxHeadTilt',
  'maxNeckTwist',
  'reactionBeats',
  'gazeWeight',
  'worldToPxScale',
]);
const APPLY_OPT_KEYS = new Set(['basePose', 'basePose3d', 'usePoseLayer', 'layerId']);
const BEHAVIOR_CLASS_OPT_KEYS = new Set([
  'fps',
  'seed',
  'actorId',
  'personality',
  'maxHeadTilt',
  'maxNeckTwist',
  'reactionBeats',
  'gazeWeight',
  'worldToPxScale',
]);
const BEHAVIOR_UPPER_KEYS = new Set(['torsoTilt', 'headTilt', 'shoulderL', 'elbowL', 'shoulderR', 'elbowR']);
const DEFAULT_WORLD_TO_PX_SCALE = 180;

export const DEFAULT_PERSONALITY = Object.freeze({
  tempo: 1,
  anticipationScale: 1,
  overshootScale: 1,
  hesitationFrames: 0,
  idleAmplitude: 1,
});

export const BEHAVIOR_MOODS = Object.freeze({
  neutral: Object.freeze({
    expression: 'neutral',
    breathFreqHz: 0.28,
    breathAmp: 0.025,
    headOffset: 0,
    torsoOffset: 0,
    tempo: 1.0,
    anticipationScale: 1.0,
    overshootScale: 0.9,
    hesitationFrames: 0,
    idleAmplitude: 1.0,
  }),
  curious: Object.freeze({
    expression: 'curious',
    breathFreqHz: 0.34,
    breathAmp: 0.032,
    headOffset: 0.14,
    torsoOffset: 0.05,
    tempo: 1.08,
    anticipationScale: 1.15,
    overshootScale: 1.0,
    hesitationFrames: 3,
    idleAmplitude: 1.1,
  }),
  focused: Object.freeze({
    expression: 'focused',
    breathFreqHz: 0.24,
    breathAmp: 0.02,
    headOffset: -0.04,
    torsoOffset: 0.08,
    tempo: 1.05,
    anticipationScale: 0.95,
    overshootScale: 0.85,
    hesitationFrames: 0,
    idleAmplitude: 0.8,
  }),
  excited: Object.freeze({
    expression: 'excited',
    breathFreqHz: 0.52,
    breathAmp: 0.055,
    headOffset: -0.08,
    torsoOffset: -0.04,
    tempo: 1.3,
    anticipationScale: 1.25,
    overshootScale: 1.35,
    hesitationFrames: 0,
    idleAmplitude: 1.35,
  }),
  shocked: Object.freeze({
    expression: 'shocked',
    breathFreqHz: 0.65,
    breathAmp: 0.06,
    headOffset: -0.16,
    torsoOffset: -0.12,
    tempo: 1.45,
    anticipationScale: 1.3,
    overshootScale: 1.4,
    hesitationFrames: 4,
    idleAmplitude: 1.2,
  }),
  proud: Object.freeze({
    expression: 'proud',
    breathFreqHz: 0.26,
    breathAmp: 0.03,
    headOffset: -0.1,
    torsoOffset: -0.07,
    tempo: 0.95,
    anticipationScale: 1.0,
    overshootScale: 1.0,
    hesitationFrames: 0,
    idleAmplitude: 0.95,
  }),
  thinking: Object.freeze({
    expression: 'thinking',
    breathFreqHz: 0.22,
    breathAmp: 0.02,
    headOffset: 0.16,
    torsoOffset: 0.06,
    tempo: 0.86,
    anticipationScale: 1.1,
    overshootScale: 0.75,
    hesitationFrames: 6,
    idleAmplitude: 0.85,
  }),
  // Expressive aliases mapped strictly to valid shipped CHARACTER_EXPRESSIONS.
  calm: Object.freeze({
    expression: 'neutral',
    breathFreqHz: 0.2,
    breathAmp: 0.018,
    headOffset: 0,
    torsoOffset: -0.01,
    tempo: 0.85,
    anticipationScale: 0.9,
    overshootScale: 0.7,
    hesitationFrames: 2,
    idleAmplitude: 0.75,
  }),
  happy: Object.freeze({
    expression: 'excited',
    breathFreqHz: 0.42,
    breathAmp: 0.044,
    headOffset: -0.06,
    torsoOffset: -0.02,
    tempo: 1.2,
    anticipationScale: 1.15,
    overshootScale: 1.25,
    hesitationFrames: 0,
    idleAmplitude: 1.2,
  }),
  hesitant: Object.freeze({
    expression: 'thinking',
    breathFreqHz: 0.3,
    breathAmp: 0.024,
    headOffset: 0.1,
    torsoOffset: -0.03,
    tempo: 0.78,
    anticipationScale: 1.3,
    overshootScale: 0.65,
    hesitationFrames: 10,
    idleAmplitude: 0.9,
  }),
});

export const BEHAVIOR_MOOD_NAMES = Object.freeze(Object.keys(BEHAVIOR_MOODS));

const RIG3D_APPLIED_STATE = new WeakMap();
const RIG2D_APPLIED_STATE = new WeakMap();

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

function clonePlainValue(val, label) {
  if (val === null || val === undefined || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item, idx) => clonePlainValue(item, `${label}[${idx}]`));
  }
  assertPlainObject(val, label);
  const out = {};
  for (const k of Object.getOwnPropertyNames(val)) {
    out[k] = clonePlainValue(val[k], `${label}.${k}`);
  }
  return out;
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

function assertNonNegInt(val, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
    throw new RangeError(`${label} must be a non-negative integer, got ${val}`);
  }
  return val;
}

function assertSeedUint32(val, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 0xffffffff) {
    throw new RangeError(`${label} must be an integer in [0, 4294967295], got ${val}`);
  }
  return val;
}

function normalizeMapOrObject(raw, label) {
  if (raw === undefined || raw === null) return new Map();
  if (raw instanceof Map) {
    const out = new Map();
    for (const [k, v] of raw.entries()) {
      const id = assertSafeId(k, label);
      if (out.has(id)) throw new RangeError(`Duplicate NFC-normalized key "${id}" in ${label}`);
      out.set(id, v);
    }
    return out;
  }
  assertPlainObject(raw, label);
  const out = new Map();
  for (const key of Object.getOwnPropertyNames(raw)) {
    const id = assertSafeId(key, label);
    if (out.has(id)) throw new RangeError(`Duplicate NFC-normalized key "${id}" in ${label}`);
    out.set(id, raw[key]);
  }
  return out;
}

function normalizePersonality(raw, moodProfile = null) {
  const base = moodProfile
    ? {
        tempo: moodProfile.tempo,
        anticipationScale: moodProfile.anticipationScale,
        overshootScale: moodProfile.overshootScale,
        hesitationFrames: moodProfile.hesitationFrames,
        idleAmplitude: moodProfile.idleAmplitude,
      }
    : DEFAULT_PERSONALITY;
  if (raw === undefined || raw === null) {
    return Object.freeze({ ...base });
  }
  assertPlainObject(raw, 'personality', PERSONALITY_KEYS);
  const tempo = raw.tempo !== undefined ? assertPosFinite(raw.tempo, 'personality.tempo') : base.tempo;
  if (tempo > 5) throw new RangeError(`personality.tempo must be in (0, 5], got ${tempo}`);
  const anticipationScale = raw.anticipationScale !== undefined
    ? assertNonNegFinite(raw.anticipationScale, 'personality.anticipationScale')
    : base.anticipationScale;
  if (anticipationScale > 4) throw new RangeError(`personality.anticipationScale must be in [0, 4], got ${anticipationScale}`);
  const overshootScale = raw.overshootScale !== undefined
    ? assertNonNegFinite(raw.overshootScale, 'personality.overshootScale')
    : base.overshootScale;
  if (overshootScale > 4) throw new RangeError(`personality.overshootScale must be in [0, 4], got ${overshootScale}`);
  const hesitationFrames = raw.hesitationFrames !== undefined
    ? assertNonNegInt(raw.hesitationFrames, 'personality.hesitationFrames')
    : base.hesitationFrames;
  const idleAmplitude = raw.idleAmplitude !== undefined
    ? assertNonNegFinite(raw.idleAmplitude, 'personality.idleAmplitude')
    : base.idleAmplitude;
  if (idleAmplitude > 4) throw new RangeError(`personality.idleAmplitude must be in [0, 4], got ${idleAmplitude}`);
  return Object.freeze({ tempo, anticipationScale, overshootScale, hesitationFrames, idleAmplitude });
}

function resolveWorldPoint(entity, worldToPxScale = DEFAULT_WORLD_TO_PX_SCALE) {
  if (!entity || typeof entity !== 'object') return null;
  if (entity.type === 'CharacterRig3D' || (Array.isArray(entity.position) && entity.position.length >= 3)) {
    const p3 = entity.position;
    if (!Number.isFinite(p3[0]) || !Number.isFinite(p3[1]) || !Number.isFinite(p3[2])) return null;
    const p2 = world3DToRig2D(p3, { scale: 1 / worldToPxScale });
    return { x: p2.x, y: p2.y, z: p2.depthY, x3: p3[0], y3: p3[1], z3: p3[2], is3D: true };
  }
  if (typeof entity.getWorldPosition === 'function') {
    const wp = entity.getWorldPosition();
    if (wp && Number.isFinite(wp.x) && Number.isFinite(wp.y)) {
      return {
        x: wp.x,
        y: wp.y,
        z: 0,
        x3: wp.x / worldToPxScale,
        y3: 0,
        z3: -wp.y / worldToPxScale,
        is3D: false,
      };
    }
  }
  if (Number.isFinite(entity.x) && Number.isFinite(entity.y)) {
    const z = Number.isFinite(entity.z) ? entity.z : 0;
    return {
      x: entity.x,
      y: entity.y,
      z,
      x3: entity.x / worldToPxScale,
      y3: z / worldToPxScale,
      z3: -entity.y / worldToPxScale,
      is3D: false,
    };
  }
  return null;
}

function isRig3D(rig) {
  return Boolean(rig && typeof rig === 'object' && (rig.type === 'CharacterRig3D' || typeof rig.getSocketWorld3D === 'function'));
}

function smoothstep01(t) {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * Resolve any valid mood string (NFC) strictly onto a shipped `CHARACTER_EXPRESSIONS` name.
 */
export function resolveBehaviorExpression(mood) {
  if (typeof mood !== 'string') {
    throw new TypeError(`behavior mood must be a string, got ${typeof mood}`);
  }
  const clean = nfc(mood).trim();
  if (!Object.hasOwn(BEHAVIOR_MOODS, clean)) {
    throw new RangeError(`Unknown behavior mood "${mood}"; expected one of: ${BEHAVIOR_MOOD_NAMES.join(', ')}`);
  }
  const expr = BEHAVIOR_MOODS[clean].expression;
  if (!EXPRESSION_SET.has(expr)) {
    throw new Error(`Internal mood mapping error: "${expr}" is not in CHARACTER_EXPRESSIONS`);
  }
  return expr;
}

/**
 * Normalize & validate a `fremion.motion/v2` `behaviorIntent` object.
 * Matches `motion-sidecar.js:validateBehaviorIntent` where blank
 * `mood: ''` coerces to `'neutral'` for round-trip sidecar compatibility (while
 * `resolveBehaviorExpression('')` throws strictly).
 */
export function normalizeBehaviorIntent(raw, label = 'behaviorIntent') {
  if (raw === undefined || raw === null) {
    return Object.freeze({ mood: 'neutral', focusTargetId: '', energy: 0.5, notes: '' });
  }
  assertPlainObject(raw, label, BEHAVIOR_INTENT_KEYS);
  const rawMood = raw.mood !== undefined ? raw.mood : 'neutral';
  if (typeof rawMood !== 'string') {
    throw new TypeError(`${label}.mood must be a string`);
  }
  const mood = nfc(rawMood).trim() || 'neutral';
  resolveBehaviorExpression(mood);

  let focusTargetId = '';
  if (raw.focusTargetId !== undefined && raw.focusTargetId !== null) {
    if (typeof raw.focusTargetId !== 'string') {
      throw new TypeError(`${label}.focusTargetId must be a string`);
    }
    focusTargetId = nfc(raw.focusTargetId).trim().slice(0, 120);
    if (FORBIDDEN_KEYS.has(focusTargetId)) {
      throw new TypeError(`Forbidden key "${focusTargetId}" in ${label}.focusTargetId`);
    }
  }

  const energy = raw.energy !== undefined
    ? assertFinite(raw.energy, `${label}.energy`)
    : 0.5;
  if (energy < 0 || energy > 1) {
    throw new RangeError(`${label}.energy must be in [0, 1], got ${energy}`);
  }

  let notes = '';
  if (raw.notes !== undefined && raw.notes !== null) {
    if (typeof raw.notes !== 'string') {
      throw new TypeError(`${label}.notes must be a string`);
    }
    notes = nfc(raw.notes).trim().slice(0, 1000);
  }

  return Object.freeze({ mood, focusTargetId, energy, notes });
}

/**
 * Evaluate a deterministic anticipation -> hold -> action -> overshoot -> settle acting beat.
 */
export function evaluateAnticipationBeat(frame, beatOpts = {}) {
  const f = assertNonNegInt(frame, 'evaluateAnticipationBeat frame');
  assertPlainObject(beatOpts, 'evaluateAnticipationBeat opts', BEAT_OPT_KEYS);

  const p = normalizePersonality(beatOpts.personality);
  const startFrame = beatOpts.startFrame !== undefined ? assertNonNegInt(beatOpts.startFrame, 'startFrame') : 0;
  const invTempo = 1 / p.tempo;
  const windUpFrames = Math.max(0, Math.round((beatOpts.windUpFrames ?? 8) * invTempo));
  const holdFrames = Math.max(0, Math.round((beatOpts.holdFrames ?? 4) * invTempo));
  const actionFrames = Math.max(1, Math.round((beatOpts.actionFrames ?? 12) * invTempo));
  const settleFrames = Math.max(0, Math.round((beatOpts.settleFrames ?? 10) * invTempo));
  const amplitude = beatOpts.amplitude !== undefined ? assertFinite(beatOpts.amplitude, 'amplitude') : 1;
  const overshoot = beatOpts.overshoot !== undefined ? assertNonNegFinite(beatOpts.overshoot, 'overshoot') : 0.18;

  const totalFrames = windUpFrames + holdFrames + actionFrames + settleFrames;
  const local = f - startFrame;
  if (local < 0) {
    return Object.freeze({ phase: 'idle', value: 0, velocity: 0, progress: 0, totalFrames });
  }
  if (local >= totalFrames) {
    return Object.freeze({ phase: 'done', value: 0, velocity: 0, progress: 1, totalFrames });
  }

  const windAmp = -0.28 * amplitude * p.anticipationScale;
  const overAmp = amplitude * (1 + overshoot * p.overshootScale);
  const progress = normZero(local / Math.max(1, totalFrames));

  const sampleVal = (lf) => {
    if (lf < windUpFrames) {
      const u = windUpFrames > 0 ? lf / windUpFrames : 1;
      return windAmp * smoothstep01(u);
    }
    if (lf < windUpFrames + holdFrames) {
      return windAmp;
    }
    if (lf < windUpFrames + holdFrames + actionFrames) {
      const u = (lf - windUpFrames - holdFrames) / actionFrames;
      return lerp(windAmp, overAmp, smoothstep01(u));
    }
    const u = settleFrames > 0 ? (lf - windUpFrames - holdFrames - actionFrames) / settleFrames : 1;
    return lerp(overAmp, 0, smoothstep01(u));
  };

  let phase;
  if (local < windUpFrames) phase = 'anticipation';
  else if (local < windUpFrames + holdFrames) phase = 'hold';
  else if (local < windUpFrames + holdFrames + actionFrames) phase = 'action';
  else phase = local < windUpFrames + holdFrames + actionFrames + Math.ceil(settleFrames * 0.4) ? 'overshoot' : 'settle';

  const value = normZero(sampleVal(local));
  const prevVal = local > 0 ? sampleVal(local - 1) : 0;
  return Object.freeze({
    phase,
    value,
    velocity: normZero(value - prevVal),
    progress,
    totalFrames,
  });
}

/**
 * Evaluate a hesitation-delayed reaction beat driven by personality multipliers.
 */
export function scheduleReactionBeat(frame, triggerFrame, reactionOpts = {}) {
  const f = assertNonNegInt(frame, 'scheduleReactionBeat frame');
  const trig = assertNonNegInt(triggerFrame, 'scheduleReactionBeat triggerFrame');
  assertPlainObject(reactionOpts, 'scheduleReactionBeat opts', REACTION_OPT_KEYS);

  const p = normalizePersonality(reactionOpts.personality);
  const delayFrames = reactionOpts.delayFrames !== undefined ? assertNonNegInt(reactionOpts.delayFrames, 'delayFrames') : 0;
  const hesit = reactionOpts.hesitationFrames !== undefined
    ? assertNonNegInt(reactionOpts.hesitationFrames, 'hesitationFrames')
    : p.hesitationFrames;
  const dir = reactionOpts.direction !== undefined ? reactionOpts.direction : 1;
  if (dir !== 1 && dir !== -1) {
    throw new RangeError(`scheduleReactionBeat direction must be 1 or -1, got ${dir}`);
  }
  const effectiveStart = trig + delayFrames + hesit;
  if (f >= trig && f < effectiveStart) {
    return Object.freeze({
      active: true,
      phase: 'hesitation',
      value: 0,
      headTiltDelta: 0,
      torsoTiltDelta: 0,
      shoulderDelta: 0,
      progress: 0,
      effectiveStartFrame: effectiveStart,
    });
  }
  const beat = evaluateAnticipationBeat(f, {
    startFrame: effectiveStart,
    windUpFrames: reactionOpts.windUpFrames ?? 7,
    holdFrames: reactionOpts.holdFrames ?? 3,
    actionFrames: reactionOpts.actionFrames ?? 11,
    settleFrames: reactionOpts.settleFrames ?? 12,
    amplitude: reactionOpts.amplitude ?? 1,
    overshoot: reactionOpts.overshoot ?? 0.2,
    personality: p,
  });
  const active = beat.phase !== 'idle' && beat.phase !== 'done';
  return Object.freeze({
    active,
    phase: beat.phase,
    value: normZero(beat.value * dir),
    headTiltDelta: normZero(beat.value * dir * 0.2),
    torsoTiltDelta: normZero(beat.value * dir * 0.14),
    shoulderDelta: normZero(beat.value * 0.18),
    progress: beat.progress,
    effectiveStartFrame: effectiveStart,
  });
}

/**
 * Evaluate `behaviorIntent` purely at integer `frame` for either `StickCharacterRig` or `CharacterRig3D`.
 */
export function evaluateBehaviorAtFrame(rig, intent, frame, opts = {}) {
  const f = assertNonNegInt(frame, 'evaluateBehaviorAtFrame frame');
  assertPlainObject(opts, 'evaluateBehaviorAtFrame opts', EVAL_OPT_KEYS);

  const normIntent = normalizeBehaviorIntent(intent);
  const moodSpec = BEHAVIOR_MOODS[normIntent.mood];
  const expression = resolveBehaviorExpression(normIntent.mood);
  const fps = opts.fps !== undefined ? assertPosFinite(opts.fps, 'fps') : LAYOUT.fps;
  const seed = opts.seed !== undefined ? assertSeedUint32(opts.seed, 'seed') : 1337;
  const actorId = opts.actorId !== undefined ? nfc(opts.actorId).trim() : nfc(rig?.id ?? 'actor');
  const personality = normalizePersonality(opts.personality, moodSpec);
  const maxHeadTilt = opts.maxHeadTilt !== undefined ? assertNonNegFinite(opts.maxHeadTilt, 'maxHeadTilt') : 0.72;
  const maxNeckTwist = opts.maxNeckTwist !== undefined ? assertNonNegFinite(opts.maxNeckTwist, 'maxNeckTwist') : 0.85;
  const gazeWeight = opts.gazeWeight !== undefined ? assertFinite(opts.gazeWeight, 'gazeWeight') : 1;
  if (gazeWeight < 0 || gazeWeight > 1) {
    throw new RangeError(`gazeWeight must be in [0, 1], got ${gazeWeight}`);
  }
  const worldToPxScale = opts.worldToPxScale !== undefined
    ? assertPosFinite(opts.worldToPxScale, 'worldToPxScale')
    : DEFAULT_WORLD_TO_PX_SCALE;
  const t = normZero(f / fps);

  // 1. Seeded breathing idle harmonic (100% seek-invariant, zero mutable state).
  const breathPrng = createPrng(deriveSeed(seed, `${actorId}:breath`));
  const breathPhaseOffset = breathPrng.next() * Math.PI * 2;
  const breathScale = (0.35 + 0.9 * normIntent.energy) * personality.idleAmplitude;
  const breathWave = Math.sin(2 * Math.PI * moodSpec.breathFreqHz * t + breathPhaseOffset);
  const breathHarmonic = Math.sin(4 * Math.PI * moodSpec.breathFreqHz * t + breathPhaseOffset * 0.5);
  const breath = Object.freeze({
    phaseOffset: normZero(breathPhaseOffset),
    wave: normZero(breathWave),
    torsoTilt: normZero(breathWave * moodSpec.breathAmp * breathScale),
    headTilt: normZero(-breathWave * moodSpec.breathAmp * 0.45 * breathScale + breathHarmonic * 0.008 * breathScale),
    shoulderL: normZero(-Math.max(0, breathWave) * moodSpec.breathAmp * 1.4 * breathScale),
    shoulderR: normZero(Math.max(0, breathWave) * moodSpec.breathAmp * 1.4 * breathScale),
  });

  // 2. Deterministic gaze / look-at tracking toward `focusTargetId`.
  const targets = normalizeMapOrObject(opts.targetsById, 'targetsById');
  const rigPt = resolveWorldPoint(rig, worldToPxScale);
  const targetEntity = normIntent.focusTargetId ? targets.get(normIntent.focusTargetId) : null;
  const targetPt = resolveWorldPoint(targetEntity, worldToPxScale);

  let gaze = Object.freeze({
    hasTarget: false,
    targetId: normIntent.focusTargetId || null,
    targetPoint: null,
    headTilt: 0,
    neckTwist3D: 0,
    headAbduction3D: 0,
    eyeLookOffset: Object.freeze({ x: 0, y: 0 }),
    targetAngle: 0,
  });

  if (rigPt && targetPt) {
    const facing = rig?.facing === -1 ? -1 : 1;
    const dx = targetPt.x - rigPt.x;
    const dy = targetPt.y - rigPt.y;
    const dist2D = Math.hypot(dx, dy);
    if (isRig3D(rig)) {
      const dx3 = targetPt.x3 - rigPt.x3;
      const dy3 = targetPt.y3 - rigPt.y3;
      const dz3 = targetPt.z3 - rigPt.z3;
      const dist3D = Math.hypot(dx3, dy3, dz3);
      if (dist3D > 1e-6) {
        const invR = mat3Transpose(buildEulerMat3(rig?.rotation));
        const localDelta = mat3MulVec3(invR, [dx3, dy3, dz3]);
        const lx = localDelta[0];
        const ly = localDelta[1];
        const lz = localDelta[2];
        const horiz = Math.hypot(lx, ly);
        const fwdComp = lx * facing;
        const latComp = ly * facing;
        // Continuous behind-head yaw prevents +/-maxNeckTwist snaps across the rear axis while preserving sign.
        const yaw = Math.atan2(latComp, Math.abs(fwdComp));
        const neckTwist3D = normZero(clamp(yaw * gazeWeight, -maxNeckTwist, maxNeckTwist));
        // CharacterRig3D rotates head up [0,0,1] via rotX(abd) -> [0,-sin(abd),cos(abd)] regardless of facing.
        const headAbduction3D = normZero(clamp(-Math.atan2(ly, Math.max(0.5, Math.abs(lx))) * 0.4 * gazeWeight, -0.55, 0.55));
        const pitch3D = Math.atan2(-lz, Math.max(0.25, horiz));
        const angle = Math.atan2(-lz, fwdComp);
        gaze = Object.freeze({
          hasTarget: true,
          targetId: normIntent.focusTargetId,
          targetPoint: Object.freeze([normZero(targetPt.x3), normZero(targetPt.y3), normZero(targetPt.z3)]),
          headTilt: normZero(clamp(pitch3D * gazeWeight, -maxHeadTilt, maxHeadTilt)),
          neckTwist3D,
          headAbduction3D,
          eyeLookOffset: Object.freeze({
            x: normZero(clamp(fwdComp / dist3D, -1, 1)),
            y: normZero(clamp(-lz / dist3D, -1, 1)),
          }),
          targetAngle: normZero(angle),
        });
      }
    } else if (dist2D > 1e-6) {
      const lookDirX = dx / dist2D;
      const lookDirY = dy / dist2D;
      const fwd2 = dx * facing;
      // Smoothly soften pitch when a 2D target sits behind the actor so it does not mirror blindly.
      const rearScale = fwd2 >= 0 ? 1 : clamp(Math.abs(dy) / dist2D, 0.2, 1);
      const angle = Math.atan2(dy, fwd2);
      const headTiltRaw = clamp(Math.atan2(dy, Math.max(20, Math.abs(dx))) * (0.85 * gazeWeight * rearScale), -maxHeadTilt, maxHeadTilt);
      gaze = Object.freeze({
        hasTarget: true,
        targetId: normIntent.focusTargetId,
        targetPoint: Object.freeze({ x: normZero(targetPt.x), y: normZero(targetPt.y) }),
        headTilt: normZero(headTiltRaw),
        neckTwist3D: 0,
        headAbduction3D: 0,
        eyeLookOffset: Object.freeze({
          x: normZero(clamp(lookDirX * facing, -1, 1)),
          y: normZero(clamp(lookDirY, -1, 1)),
        }),
        targetAngle: normZero(angle),
      });
    }
  }

  // 3. Optional anticipation / hesitation reaction beats.
  let reactionHead = 0;
  let reactionTorso = 0;
  let reactionShoulder = 0;
  let reactionSummary = null;
  if (opts.reactionBeats !== undefined && opts.reactionBeats !== null) {
    if (!Array.isArray(opts.reactionBeats)) {
      throw new TypeError('reactionBeats must be an array');
    }
    for (let i = 0; i < opts.reactionBeats.length; i++) {
      const rb = opts.reactionBeats[i];
      assertPlainObject(rb, `reactionBeats[${i}]`);
      const triggerFrame = assertNonNegInt(rb.triggerFrame ?? rb.startFrame ?? 0, `reactionBeats[${i}].triggerFrame`);
      const { triggerFrame: _tf, startFrame: _sf, ...rest } = rb;
      const ev = scheduleReactionBeat(f, triggerFrame, { personality, ...rest });
      if (ev.active) {
        reactionHead += ev.headTiltDelta;
        reactionTorso += ev.torsoTiltDelta;
        reactionShoulder += ev.shoulderDelta;
        reactionSummary = ev;
      }
    }
  }

  const poseDelta = Object.freeze({
    torsoTilt: normZero(moodSpec.torsoOffset + breath.torsoTilt + reactionTorso),
    headTilt: normZero(moodSpec.headOffset + breath.headTilt + gaze.headTilt + reactionHead),
    shoulderL: normZero(breath.shoulderL - reactionShoulder),
    elbowL: 0,
    shoulderR: normZero(breath.shoulderR + reactionShoulder),
    elbowR: 0,
    hipL: 0,
    kneeL: 0,
    hipR: 0,
    kneeR: 0,
  });

  const pose3dDelta = Object.freeze({
    headTilt: Object.freeze({
      abduction: gaze.headAbduction3D,
      twist: gaze.neckTwist3D,
    }),
  });

  return Object.freeze({
    frame: f,
    time: t,
    mood: normIntent.mood,
    expression,
    energy: normIntent.energy,
    focusTargetId: normIntent.focusTargetId,
    notes: normIntent.notes,
    personality,
    poseDelta,
    pose3dDelta,
    eyeLookOffset: gaze.eyeLookOffset,
    gaze,
    breath,
    reaction: reactionSummary,
  });
}

/**
 * Idempotently apply evaluated behavior result to either `StickCharacterRig` or `CharacterRig3D`.
 */
export function applyBehaviorToRig(rig, behaviorResult, opts = {}) {
  if (!rig || typeof rig !== 'object') {
    throw new TypeError('applyBehaviorToRig requires a StickCharacterRig or CharacterRig3D');
  }
  assertPlainObject(behaviorResult, 'behaviorResult');
  assertPlainObject(opts, 'applyBehaviorToRig opts', APPLY_OPT_KEYS);

  const expr = behaviorResult.expression;
  if (typeof expr !== 'string' || !EXPRESSION_SET.has(expr)) {
    throw new RangeError(`applyBehaviorToRig invalid expression "${expr}"`);
  }

  const delta = behaviorResult.poseDelta ?? {};
  const delta3d = behaviorResult.pose3dDelta ?? {};
  const layerId = opts.layerId !== undefined
    ? assertSafeId(opts.layerId, 'applyBehaviorToRig layerId')
    : '__behavior_intent';

  if (isRig3D(rig)) {
    rig.expression = expr;
    rig.showExpression = true;
    const prev = opts.basePose ? null : (RIG3D_APPLIED_STATE.get(rig) ?? null);
    const writeKeys = STICK_POSE_BONE_KEYS.filter(
      (k) => BEHAVIOR_UPPER_KEYS.has(k)
        || Math.abs(delta[k] ?? 0) > 0
        || (prev && prev.writtenSet.has(k)),
    );
    const write3dKeys = STICK_POSE_BONE_KEYS.filter(
      (k) => Object.hasOwn(delta3d, k)
        || (prev && prev.written3dSet.has(k)),
    );
    const nextBasePose = {};
    const nextPose = {};
    for (const k of writeKeys) {
      const cur = rig.pose?.[k] ?? 0;
      const matchesKey = prev && prev.writtenSet.has(k) && Math.abs(cur - (prev.appliedPose[k] ?? 0)) < 1e-9;
      const bVal = opts.basePose ? (opts.basePose[k] ?? 0) : (matchesKey ? prev.basePose[k] : cur);
      nextBasePose[k] = bVal;
      nextPose[k] = normZero(bVal + (delta[k] ?? 0));
    }
    const nextBase3d = {};
    const next3d = {};
    for (const k of write3dKeys) {
      const cur3 = rig.pose3d?.[k] ?? { abduction: 0, twist: 0 };
      const prev3App = prev?.appliedPose3d?.[k];
      const prev3Base = prev?.basePose3d?.[k];
      const hadPrev3 = Boolean(prev && prev.written3dSet.has(k) && prev3App && prev3Base);
      const matchAbd = hadPrev3 && Math.abs((cur3.abduction ?? 0) - (prev3App.abduction ?? 0)) < 1e-9;
      const matchTw = hadPrev3 && Math.abs((cur3.twist ?? 0) - (prev3App.twist ?? 0)) < 1e-9;
      const bAbd = opts.basePose
        ? (opts.basePose3d?.[k]?.abduction ?? 0)
        : (matchAbd ? prev3Base.abduction : (cur3.abduction ?? 0));
      const bTw = opts.basePose
        ? (opts.basePose3d?.[k]?.twist ?? 0)
        : (matchTw ? prev3Base.twist : (cur3.twist ?? 0));
      nextBase3d[k] = { abduction: bAbd, twist: bTw };
      const d3 = delta3d[k] ?? { abduction: 0, twist: 0 };
      next3d[k] = {
        abduction: normZero(bAbd + (d3.abduction ?? 0)),
        twist: normZero(bTw + (d3.twist ?? 0)),
      };
    }
    rig.setPose(nextPose, next3d);
    if (!opts.basePose) {
      const appliedPose = {};
      for (const k of writeKeys) appliedPose[k] = rig.pose?.[k] ?? 0;
      const appliedPose3d = {};
      for (const k of write3dKeys) {
        appliedPose3d[k] = {
          abduction: rig.pose3d?.[k]?.abduction ?? 0,
          twist: rig.pose3d?.[k]?.twist ?? 0,
        };
      }
      RIG3D_APPLIED_STATE.set(rig, {
        writtenSet: new Set(writeKeys),
        written3dSet: new Set(write3dKeys),
        basePose: nextBasePose,
        basePose3d: nextBase3d,
        appliedPose,
        appliedPose3d,
      });
    } else {
      RIG3D_APPLIED_STATE.delete(rig);
    }
    return behaviorResult;
  }

  // 2D StickCharacterRig
  if (typeof rig.setExpression === 'function') {
    rig.setExpression(expr, { eyeLookOffset: behaviorResult.eyeLookOffset ?? { x: 0, y: 0 } });
  }
  const useLayer = opts.usePoseLayer !== false && typeof rig.addPoseLayer === 'function' && typeof rig.setPoseLayer === 'function';
  if (useLayer) {
    const existing = Array.isArray(rig.poseLayers) && rig.poseLayers.some((l) => l.id === layerId);
    const layerPose = {
      torsoTilt: delta.torsoTilt ?? 0,
      headTilt: delta.headTilt ?? 0,
      shoulderL: delta.shoulderL ?? 0,
      elbowL: delta.elbowL ?? 0,
      shoulderR: delta.shoulderR ?? 0,
      elbowR: delta.elbowR ?? 0,
    };
    if (!existing) {
      rig.addPoseLayer({
        id: layerId,
        mode: 'additive',
        weight: 1,
        mask: 'upperBody',
        pose: layerPose,
        order: 90,
      });
    } else {
      rig.setPoseLayer(layerId, {
        mode: 'additive',
        mask: 'upperBody',
        order: 90,
        enabled: true,
        weight: 1,
        pose: layerPose,
      });
    }
  } else if (typeof rig.setPose === 'function') {
    const prev = opts.basePose ? null : (RIG2D_APPLIED_STATE.get(rig) ?? null);
    const writeKeys = STICK_POSE_BONE_KEYS.filter(
      (k) => BEHAVIOR_UPPER_KEYS.has(k)
        || Math.abs(delta[k] ?? 0) > 0
        || (prev && prev.writtenSet.has(k)),
    );
    const nextBase = {};
    const merged = { ...rig.pose };
    for (const k of writeKeys) {
      const cur = rig.pose?.[k] ?? 0;
      const matchesKey = prev && prev.writtenSet.has(k) && Math.abs(cur - (prev.appliedPose[k] ?? 0)) < 1e-9;
      const bVal = opts.basePose ? (opts.basePose[k] ?? 0) : (matchesKey ? prev.basePose[k] : cur);
      nextBase[k] = bVal;
      merged[k] = normZero(bVal + (delta[k] ?? 0));
    }
    rig.setPose(merged, { preserveIk: true });
    if (!opts.basePose) {
      const appliedPose = {};
      for (const k of writeKeys) appliedPose[k] = rig.pose?.[k] ?? 0;
      RIG2D_APPLIED_STATE.set(rig, {
        writtenSet: new Set(writeKeys),
        basePose: nextBase,
        appliedPose,
      });
    } else {
      RIG2D_APPLIED_STATE.delete(rig);
    }
  }
  return behaviorResult;
}

/**
 * Class wrapper binding a validated `behaviorIntent` and personality configuration.
 */
export class CharacterBehavior {
  constructor(intent = {}, opts = {}) {
    assertPlainObject(opts, 'CharacterBehavior opts', BEHAVIOR_CLASS_OPT_KEYS);
    this.intent = normalizeBehaviorIntent(intent);
    this.expression = resolveBehaviorExpression(this.intent.mood);
    this.fps = opts.fps !== undefined ? assertPosFinite(opts.fps, 'CharacterBehavior.fps') : LAYOUT.fps;
    this.seed = opts.seed !== undefined ? assertSeedUint32(opts.seed, 'CharacterBehavior.seed') : 1337;
    if (opts.actorId !== undefined && opts.actorId !== null) {
      if (typeof opts.actorId !== 'string') {
        throw new TypeError('CharacterBehavior.actorId must be a string');
      }
      const cleanActorId = nfc(opts.actorId).trim();
      if (cleanActorId && FORBIDDEN_KEYS.has(cleanActorId)) {
        throw new TypeError(`Forbidden key "${cleanActorId}" in CharacterBehavior.actorId`);
      }
      this.actorId = cleanActorId;
    } else {
      this.actorId = '';
    }
    this.personality = normalizePersonality(opts.personality, BEHAVIOR_MOODS[this.intent.mood]);
    this.maxHeadTilt = opts.maxHeadTilt !== undefined ? assertNonNegFinite(opts.maxHeadTilt, 'maxHeadTilt') : 0.72;
    this.maxNeckTwist = opts.maxNeckTwist !== undefined ? assertNonNegFinite(opts.maxNeckTwist, 'maxNeckTwist') : 0.85;
    this.gazeWeight = opts.gazeWeight !== undefined ? assertFinite(opts.gazeWeight, 'gazeWeight') : 1;
    if (this.gazeWeight < 0 || this.gazeWeight > 1) {
      throw new RangeError(`CharacterBehavior.gazeWeight must be in [0, 1], got ${this.gazeWeight}`);
    }
    this.worldToPxScale = opts.worldToPxScale !== undefined
      ? assertPosFinite(opts.worldToPxScale, 'CharacterBehavior.worldToPxScale')
      : DEFAULT_WORLD_TO_PX_SCALE;
    if (opts.reactionBeats !== undefined && opts.reactionBeats !== null) {
      if (!Array.isArray(opts.reactionBeats)) {
        throw new TypeError('CharacterBehavior.reactionBeats must be an array');
      }
      this.reactionBeats = Object.freeze(opts.reactionBeats.map((rb, i) => {
        assertPlainObject(rb, `reactionBeats[${i}]`);
        return Object.freeze(clonePlainValue(rb, `reactionBeats[${i}]`));
      }));
    } else {
      this.reactionBeats = null;
    }
  }

  evaluateAtFrame(rig, frame, targetsById = null) {
    return evaluateBehaviorAtFrame(rig, this.intent, frame, {
      fps: this.fps,
      seed: this.seed,
      actorId: this.actorId || nfc(rig?.id ?? 'actor'),
      targetsById,
      personality: this.personality,
      maxHeadTilt: this.maxHeadTilt,
      maxNeckTwist: this.maxNeckTwist,
      gazeWeight: this.gazeWeight,
      worldToPxScale: this.worldToPxScale,
      reactionBeats: this.reactionBeats,
    });
  }

  applyToRig(rig, frame, targetsById = null, applyOpts = {}) {
    const res = this.evaluateAtFrame(rig, frame, targetsById);
    return applyBehaviorToRig(rig, res, applyOpts);
  }
}

export function createCharacterBehavior(intent = {}, opts = {}) {
  return new CharacterBehavior(intent, opts);
}

/**
 * Offline Alan Becker Pose (32+) & Action (18+) Asset Library + Timeline Compiler (W6-M4 / ADR-024)
 *
 * 100% browser-safe pure ESM:
 * - ZERO static `node:*`, `render/*`, `studio/*`, or Node-only manifest generator imports.
 * - Strict offline loading via AssetRegistry (or guarded Node-only dynamic FS fallback).
 * - Strict schema validation for `fremion.pose/v1` and `fremion.action/v1`.
 * - Seek-invariant compilation onto Timeline + StickCharacterRig + FOLEY_PRESETS + SwingSmear + SpringRibbon.
 */

import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { AssetRegistry, createDefaultAssetRegistry } from '../core/asset-registry.js';
import { FOLEY_PRESETS } from '../audio/foley.js';
import {
  VALID_CHARACTER_FPS,
  CHARACTER_EXPRESSIONS,
  validateCharacterFps,
  validateCharacterExpression,
  quantizeCharacterTime,
  evaluatePoseTrack,
  computeVolumePreservingScale,
} from './stick-kinematics.js';
import { STICK_POSE_BONE_KEYS, STICK_POSES } from './stick-character-rig.js';

export const POSE_SCHEMA_VERSION = 'fremion.pose/v1';
export const ACTION_SCHEMA_VERSION = 'fremion.action/v1';

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FOLEY_PRESET_SET = new Set(FOLEY_PRESETS);
const ACTION_INTERPOLATIONS = new Set(['catmull-rom', 'hermite']);
const VALID_ANCHORS = new Set(['bottom', 'center', 'top']);
const VALID_SMEAR_LIMBS = new Set(['handL', 'handR', 'footL', 'footR', 'head']);

const POSE_ALLOWED_KEYS = new Set([
  'schema', 'id', 'name', 'category', 'tags', 'license', 'bones', 'expression', 'squash',
]);
const BONE_KEY_SET = new Set(STICK_POSE_BONE_KEYS);

const ACTION_ALLOWED_KEYS = new Set([
  'schema', 'id', 'name', 'category', 'tags', 'license',
  'defaultFps', 'durationSec', 'interpolation', 'keyframes',
  'footLock', 'smear', 'sfx', 'anchor',
]);
const KEYFRAME_ALLOWED_KEYS = new Set([
  't', 'u', 'time', 'poseId', 'pose', 'bones',
  'offsetX', 'offsetY', 'x', 'y', 'squash',
  'facing', 'expression', 'ease', 'eyeLookOffset', 'tangents',
]);
const FOOTLOCK_ALLOWED_KEYS = new Set(['left', 'right']);
const SMEAR_ALLOWED_KEYS = new Set([
  'enabled', 'limb', 'autoThresholdRadPerSec', 'duration',
  'angleDelta', 'opacity', 'subArcs', 'lookbackFrames', 'color',
]);
const SFX_ALLOWED_KEYS = new Set(['u', 'preset', 'volume', 'pan', 'pitch', 'label']);
const EASE_OBJECT_ALLOWED_KEYS = new Set([
  'kind', 'type', 'name',
  'x1', 'y1', 'x2', 'y2',
  'stiffness', 'damping', 'mass',
  'overshootClamping', 'durationRestThreshold',
]);
const TANGENT_ALLOWED_KEYS = new Set([...STICK_POSE_BONE_KEYS, 'x', 'y', 'squash']);

const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c/i;
const UNC_PATH_RE = /^\\\\|^\/\/[^/]/;
const FILE_URL_RE = /^file:/i;

const MAX_POSE_ANGLE_RAD = Math.PI * 2;
const ACTION_POSE_CACHE = new WeakMap();
const REGISTRY_CACHE = new WeakMap();
const RIG_PLAY_STATE = new WeakMap();

function getRegistryCache(registry) {
  if (!registry || typeof registry !== 'object') return null;
  const manifestRef = registry.manifest ?? null;
  let entry = REGISTRY_CACHE.get(registry);
  if (!entry || entry.manifest !== manifestRef) {
    entry = { manifest: manifestRef, poses: new Map(), actions: new Map() };
    REGISTRY_CACHE.set(registry, entry);
  }
  return entry;
}

function peekRegistryCache(registry) {
  if (!registry || typeof registry !== 'object') return null;
  const entry = REGISTRY_CACHE.get(registry);
  if (!entry || entry.manifest !== (registry.manifest ?? null)) return null;
  return entry;
}

function assertValidRegistryOpt(registry, callerName) {
  if (registry === undefined || registry === null) return null;
  if (typeof registry !== 'object' || typeof registry.get !== 'function') {
    throw new TypeError(`${callerName} opts.registry must be a valid AssetRegistry instance`);
  }
  return registry;
}

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function isNodeRuntime() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

function isBrowserRuntime() {
  return typeof document !== 'undefined' || typeof window !== 'undefined';
}

function isRemoteUrl(val) {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  return /^(?:https?|wss?|ftp|file):/i.test(s) || s.startsWith('//');
}

function assertSafeBaseUrl(raw, label = 'baseUrl') {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  const s = nfc(raw.trim());
  if (s.includes('\0')) {
    throw new Error(`${label} contains null byte`);
  }
  if (FILE_URL_RE.test(s) || isRemoteUrl(s)) {
    throw new Error(`${label} forbids remote or file URLs: "${s}"`);
  }
  if (UNC_PATH_RE.test(s)) {
    throw new Error(`${label} forbids UNC network paths: "${s}"`);
  }
  if (ENCODED_TRAVERSAL_RE.test(s)) {
    throw new Error(`${label} forbids encoded path traversal: "${s}"`);
  }
  const posix = s.replace(/\\/g, '/');
  if (/(?:^|\/)\.\.(?:\/|$)/.test(posix)) {
    throw new Error(`${label} forbids path traversal: "${s}"`);
  }
  return s;
}

function assertSafeAssetLocator(raw, label = 'assetId') {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  const s = nfc(raw.trim());
  if (s.includes('\0')) {
    throw new Error(`${label} contains null byte`);
  }
  if (FILE_URL_RE.test(s) || isRemoteUrl(s)) {
    throw new Error(`${label} forbids remote or file URLs: "${s}"`);
  }
  if (UNC_PATH_RE.test(s)) {
    throw new Error(`${label} forbids UNC network paths: "${s}"`);
  }
  if (ENCODED_TRAVERSAL_RE.test(s)) {
    throw new Error(`${label} forbids encoded path traversal: "${s}"`);
  }
  if (s.includes('\\') || /^[a-zA-Z]:/.test(s) || s.includes('..') || /(?:^|\/)\.\.(?:\/|$)/.test(s)) {
    throw new Error(`${label} forbids path traversal: "${s}"`);
  }
  return s;
}

function assertCleanPlainObject(val, label, allowedKeys = null) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const keys = Object.getOwnPropertyNames(val);
  for (const k of keys) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) {
      throw new TypeError(`${label} contains forbidden prototype key "${k}"`);
    }
    if (allowedKeys && !allowedKeys.has(k)) {
      throw new RangeError(`${label} contains unknown key "${k}"`);
    }
  }
  return val;
}

function assertNonEmptyNfcString(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  const trimmed = nfc(val).trim();
  if (!trimmed) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  return trimmed;
}

function normalizeTags(rawTags, label) {
  if (!Array.isArray(rawTags)) {
    throw new TypeError(`${label} must be an array of strings`);
  }
  const out = [];
  for (let i = 0; i < rawTags.length; i++) {
    out.push(assertNonEmptyNfcString(rawTags[i], `${label}[${i}]`));
  }
  return Object.freeze(out);
}

function normalizePoseAssetRef(idOrPath, label = 'poseId') {
  const s = assertSafeAssetLocator(idOrPath, label);
  const clean = s.replace(/^\/+/, '');
  if (clean.startsWith('assets/')) {
    if (!/^assets\/poses\/[^/]+\.json$/i.test(clean)) {
      throw new RangeError(`Invalid pose asset path "${idOrPath}"; expected under assets/poses/*.json`);
    }
    const stem = clean.slice('assets/poses/'.length, -'.json'.length);
    return { stem, assetId: `pose/${stem}`, path: clean };
  }
  if (clean.includes('/')) {
    if (!/^pose\/[^/]+$/.test(clean)) {
      throw new RangeError(`Invalid pose asset ID "${idOrPath}"; expected "pose/<id>"`);
    }
    const stem = clean.slice('pose/'.length);
    return { stem, assetId: `pose/${stem}`, path: `assets/poses/${stem}.json` };
  }
  return { stem: clean, assetId: `pose/${clean}`, path: `assets/poses/${clean}.json` };
}

function normalizeActionAssetRef(idOrPath, label = 'actionId') {
  const s = assertSafeAssetLocator(idOrPath, label);
  const clean = s.replace(/^\/+/, '');
  if (clean.startsWith('assets/')) {
    if (!/^assets\/actions\/[^/]+\.json$/i.test(clean)) {
      throw new RangeError(`Invalid action asset path "${idOrPath}"; expected under assets/actions/*.json`);
    }
    const stem = clean.slice('assets/actions/'.length, -'.json'.length);
    return { stem, assetId: `action/${stem}`, path: clean };
  }
  if (clean.includes('/')) {
    if (!/^action\/[^/]+$/.test(clean)) {
      throw new RangeError(`Invalid action asset ID "${idOrPath}"; expected "action/<id>"`);
    }
    const stem = clean.slice('action/'.length);
    return { stem, assetId: `action/${stem}`, path: `assets/actions/${stem}.json` };
  }
  return { stem: clean, assetId: `action/${clean}`, path: `assets/actions/${clean}.json` };
}

function validateBoneAngle(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a number, got ${typeof val}`);
  }
  if (!Number.isFinite(val) || Math.abs(val) > MAX_POSE_ANGLE_RAD) {
    throw new RangeError(`${label} must be a finite radian angle in [-2π, 2π], got ${val}`);
  }
  return normZero(val);
}

/**
 * Validate and freeze a `fremion.pose/v1` parametric pose preset.
 */
export function validatePosePreset(rawPose) {
  assertCleanPlainObject(rawPose, 'Pose preset', POSE_ALLOWED_KEYS);

  if (typeof rawPose.schema !== 'string') {
    throw new TypeError('Pose preset "schema" must be a string');
  }
  if (rawPose.schema !== POSE_SCHEMA_VERSION) {
    throw new RangeError(
      `Invalid pose schema "${rawPose.schema}"; expected "${POSE_SCHEMA_VERSION}"`,
    );
  }

  const id = assertNonEmptyNfcString(rawPose.id, 'Pose preset "id"');
  if (
    id.includes('/') || id.includes('\\') || id.includes('\0') || id.includes('..')
    || ENCODED_TRAVERSAL_RE.test(id) || UNC_PATH_RE.test(id) || FILE_URL_RE.test(id) || isRemoteUrl(id)
  ) {
    throw new RangeError(`Pose preset "id" contains illegal characters: "${id}"`);
  }

  const name = assertNonEmptyNfcString(rawPose.name, 'Pose preset "name"');
  const category = assertNonEmptyNfcString(rawPose.category, 'Pose preset "category"');
  const tags = normalizeTags(rawPose.tags, 'Pose preset "tags"');
  const license = rawPose.license !== undefined
    ? assertNonEmptyNfcString(rawPose.license, 'Pose preset "license"')
    : 'MIT';

  assertCleanPlainObject(rawPose.bones, 'Pose preset "bones"', BONE_KEY_SET);
  const bones = {};
  for (const key of STICK_POSE_BONE_KEYS) {
    if (!Object.hasOwn(rawPose.bones, key)) {
      throw new RangeError(`Pose preset "${id}" missing required bone "${key}"`);
    }
    bones[key] = validateBoneAngle(rawPose.bones[key], `Pose "${id}".bones.${key}`);
  }
  Object.freeze(bones);

  const expression = validateCharacterExpression(rawPose.expression);

  const out = {
    schema: POSE_SCHEMA_VERSION,
    id,
    name,
    category,
    tags,
    license,
    bones,
    expression,
  };

  if (rawPose.squash !== undefined) {
    if (typeof rawPose.squash !== 'number') {
      throw new TypeError(`Pose "${id}".squash must be a number`);
    }
    if (!Number.isFinite(rawPose.squash) || rawPose.squash <= 0) {
      throw new RangeError(`Pose "${id}".squash must be a positive finite number, got ${rawPose.squash}`);
    }
    out.squash = normZero(rawPose.squash);
  }

  return Object.freeze(out);
}

function validateNormalizedFootLock(rawFootLock, clipId) {
  if (rawFootLock === undefined || rawFootLock === null) {
    return Object.freeze({ left: Object.freeze([]), right: Object.freeze([]) });
  }
  assertCleanPlainObject(rawFootLock, `Action "${clipId}".footLock`, FOOTLOCK_ALLOWED_KEYS);

  const parseSide = (sideName) => {
    const rawList = rawFootLock[sideName];
    if (rawList === undefined || rawList === null) return Object.freeze([]);
    if (!Array.isArray(rawList)) {
      throw new TypeError(`Action "${clipId}".footLock.${sideName} must be an array`);
    }
    const windows = [];
    for (let i = 0; i < rawList.length; i++) {
      const win = rawList[i];
      let u0;
      let u1;
      if (Array.isArray(win)) {
        if (win.length !== 2) {
          throw new RangeError(`Action "${clipId}".footLock.${sideName}[${i}] must be [u0, u1]`);
        }
        u0 = win[0];
        u1 = win[1];
      } else if (win && typeof win === 'object') {
        assertCleanPlainObject(win, `Action "${clipId}".footLock.${sideName}[${i}]`, new Set(['start', 'end', 't0', 't1']));
        u0 = win.t0 ?? win.start;
        u1 = win.t1 ?? win.end;
      } else {
        throw new TypeError(`Action "${clipId}".footLock.${sideName}[${i}] must be [u0, u1]`);
      }

      if (typeof u0 !== 'number' || typeof u1 !== 'number') {
        throw new TypeError(`Action "${clipId}".footLock.${sideName}[${i}] bounds must be numbers`);
      }
      if (!Number.isFinite(u0) || !Number.isFinite(u1) || u0 < 0 || u0 > 1 || u1 < 0 || u1 > 1 || u1 < u0) {
        throw new RangeError(
          `Action "${clipId}".footLock.${sideName}[${i}] must have 0 <= u0 <= u1 <= 1, got [${u0}, ${u1}]`,
        );
      }
      windows.push(Object.freeze([normZero(u0), normZero(u1)]));
    }
    windows.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    return Object.freeze(windows);
  };

  return Object.freeze({
    left: parseSide('left'),
    right: parseSide('right'),
  });
}

function validateActionSmear(rawSmear, clipId) {
  if (rawSmear === undefined || rawSmear === null) return null;
  assertCleanPlainObject(rawSmear, `Action "${clipId}".smear`, SMEAR_ALLOWED_KEYS);

  const enabled = rawSmear.enabled !== undefined ? Boolean(rawSmear.enabled) : true;
  if (rawSmear.enabled !== undefined && typeof rawSmear.enabled !== 'boolean') {
    throw new TypeError(`Action "${clipId}".smear.enabled must be a boolean`);
  }

  const limb = rawSmear.limb ?? 'handR';
  if (typeof limb !== 'string') {
    throw new TypeError(`Action "${clipId}".smear.limb must be a string`);
  }
  if (!VALID_SMEAR_LIMBS.has(limb)) {
    throw new RangeError(
      `Action "${clipId}".smear.limb "${limb}" invalid; expected one of ${[...VALID_SMEAR_LIMBS].join(', ')}`,
    );
  }

  const out = { enabled, limb };

  if (rawSmear.autoThresholdRadPerSec !== undefined && rawSmear.autoThresholdRadPerSec !== null) {
    if (typeof rawSmear.autoThresholdRadPerSec !== 'number') {
      throw new TypeError(`Action "${clipId}".smear.autoThresholdRadPerSec must be a number`);
    }
    if (!Number.isFinite(rawSmear.autoThresholdRadPerSec) || rawSmear.autoThresholdRadPerSec < 0) {
      throw new RangeError(`Action "${clipId}".smear.autoThresholdRadPerSec must be finite >= 0`);
    }
    out.autoThresholdRadPerSec = normZero(rawSmear.autoThresholdRadPerSec);
  }
  if (rawSmear.duration !== undefined) {
    if (typeof rawSmear.duration !== 'number') {
      throw new TypeError(`Action "${clipId}".smear.duration must be a number`);
    }
    if (!Number.isFinite(rawSmear.duration) || rawSmear.duration <= 0) {
      throw new RangeError(`Action "${clipId}".smear.duration must be > 0`);
    }
    out.duration = normZero(rawSmear.duration);
  }
  if (rawSmear.angleDelta !== undefined) {
    if (typeof rawSmear.angleDelta !== 'number') {
      throw new TypeError(`Action "${clipId}".smear.angleDelta must be a number`);
    }
    if (!Number.isFinite(rawSmear.angleDelta)) {
      throw new RangeError(`Action "${clipId}".smear.angleDelta must be finite`);
    }
    out.angleDelta = normZero(rawSmear.angleDelta);
  }
  if (rawSmear.opacity !== undefined) {
    if (typeof rawSmear.opacity !== 'number') {
      throw new TypeError(`Action "${clipId}".smear.opacity must be a number`);
    }
    if (!Number.isFinite(rawSmear.opacity) || rawSmear.opacity < 0 || rawSmear.opacity > 1) {
      throw new RangeError(`Action "${clipId}".smear.opacity must be in [0, 1]`);
    }
    out.opacity = normZero(rawSmear.opacity);
  }
  if (rawSmear.subArcs !== undefined) {
    if (typeof rawSmear.subArcs !== 'number' || !Number.isInteger(rawSmear.subArcs) || rawSmear.subArcs < 1) {
      throw new RangeError(`Action "${clipId}".smear.subArcs must be an integer >= 1`);
    }
    out.subArcs = rawSmear.subArcs;
  }
  if (rawSmear.lookbackFrames !== undefined) {
    if (typeof rawSmear.lookbackFrames !== 'number' || !Number.isFinite(rawSmear.lookbackFrames) || rawSmear.lookbackFrames <= 0) {
      throw new RangeError(`Action "${clipId}".smear.lookbackFrames must be > 0`);
    }
    out.lookbackFrames = normZero(rawSmear.lookbackFrames);
  }
  if (rawSmear.color !== undefined) {
    out.color = assertNonEmptyNfcString(rawSmear.color, `Action "${clipId}".smear.color`);
  }

  return Object.freeze(out);
}

function validateActionSfx(rawSfx, clipId) {
  if (!Array.isArray(rawSfx)) {
    throw new TypeError(`Action "${clipId}".sfx must be an array`);
  }
  const out = [];
  for (let i = 0; i < rawSfx.length; i++) {
    const item = rawSfx[i];
    assertCleanPlainObject(item, `Action "${clipId}".sfx[${i}]`, SFX_ALLOWED_KEYS);

    if (typeof item.u !== 'number') {
      throw new TypeError(`Action "${clipId}".sfx[${i}].u must be a number`);
    }
    if (!Number.isFinite(item.u) || item.u < 0 || item.u > 1) {
      throw new RangeError(`Action "${clipId}".sfx[${i}].u must be in [0, 1], got ${item.u}`);
    }

    if (typeof item.preset !== 'string') {
      throw new TypeError(`Action "${clipId}".sfx[${i}].preset must be a string`);
    }
    const preset = item.preset.trim();
    if (!FOLEY_PRESET_SET.has(preset)) {
      throw new RangeError(
        `Invalid FOLEY_PRESETS preset "${item.preset}" in Action "${clipId}".sfx[${i}]`,
      );
    }

    const volume = item.volume ?? 0.75;
    if (typeof volume !== 'number') {
      throw new TypeError(`Action "${clipId}".sfx[${i}].volume must be a number`);
    }
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new RangeError(`Action "${clipId}".sfx[${i}].volume must be in [0, 1], got ${volume}`);
    }

    const cue = {
      u: normZero(item.u),
      preset,
      volume: normZero(volume),
    };

    if (item.pan !== undefined && item.pan !== null) {
      if (typeof item.pan !== 'number') {
        throw new TypeError(`Action "${clipId}".sfx[${i}].pan must be a number`);
      }
      if (!Number.isFinite(item.pan) || item.pan < -1 || item.pan > 1) {
        throw new RangeError(`Action "${clipId}".sfx[${i}].pan must be in [-1, 1], got ${item.pan}`);
      }
      cue.pan = normZero(item.pan);
    }
    if (item.pitch !== undefined && item.pitch !== null) {
      if (typeof item.pitch !== 'number') {
        throw new TypeError(`Action "${clipId}".sfx[${i}].pitch must be a number`);
      }
      if (!Number.isFinite(item.pitch) || item.pitch <= 0 || item.pitch > 4) {
        throw new RangeError(`Action "${clipId}".sfx[${i}].pitch must be in (0, 4], got ${item.pitch}`);
      }
      cue.pitch = normZero(item.pitch);
    }
    if (item.label !== undefined && item.label !== null) {
      cue.label = assertNonEmptyNfcString(item.label, `Action "${clipId}".sfx[${i}].label`);
    }

    out.push(Object.freeze(cue));
  }
  out.sort((a, b) => a.u - b.u);
  return Object.freeze(out);
}

/**
 * Validate and freeze a `fremion.action/v1` choreographed action clip.
 */
export function validateActionClip(rawAction) {
  assertCleanPlainObject(rawAction, 'Action clip', ACTION_ALLOWED_KEYS);

  if (typeof rawAction.schema !== 'string') {
    throw new TypeError('Action clip "schema" must be a string');
  }
  if (rawAction.schema !== ACTION_SCHEMA_VERSION) {
    throw new RangeError(
      `Invalid action schema "${rawAction.schema}"; expected "${ACTION_SCHEMA_VERSION}"`,
    );
  }

  const id = assertNonEmptyNfcString(rawAction.id, 'Action clip "id"');
  if (
    id.includes('/') || id.includes('\\') || id.includes('\0') || id.includes('..')
    || ENCODED_TRAVERSAL_RE.test(id) || UNC_PATH_RE.test(id) || FILE_URL_RE.test(id) || isRemoteUrl(id)
  ) {
    throw new RangeError(`Action clip "id" contains illegal characters: "${id}"`);
  }

  const name = assertNonEmptyNfcString(rawAction.name, 'Action clip "name"');
  const category = assertNonEmptyNfcString(rawAction.category, 'Action clip "category"');
  const tags = normalizeTags(rawAction.tags, 'Action clip "tags"');
  const license = rawAction.license !== undefined
    ? assertNonEmptyNfcString(rawAction.license, 'Action clip "license"')
    : 'MIT';

  const defaultFps = validateCharacterFps(rawAction.defaultFps ?? 60);

  if (typeof rawAction.durationSec !== 'number') {
    throw new TypeError(`Action "${id}".durationSec must be a number`);
  }
  if (!Number.isFinite(rawAction.durationSec) || rawAction.durationSec <= 0) {
    throw new RangeError(`Action "${id}".durationSec must be > 0, got ${rawAction.durationSec}`);
  }

  if (typeof rawAction.interpolation !== 'string') {
    throw new TypeError(`Action "${id}".interpolation must be a string`);
  }
  const interpolation = rawAction.interpolation.trim();
  if (!ACTION_INTERPOLATIONS.has(interpolation)) {
    throw new RangeError(
      `Action "${id}".interpolation must be 'catmull-rom' or 'hermite', got "${rawAction.interpolation}"`,
    );
  }

  let anchor = 'bottom';
  if (rawAction.anchor !== undefined) {
    if (typeof rawAction.anchor !== 'string' || !VALID_ANCHORS.has(rawAction.anchor)) {
      throw new RangeError(`Action "${id}".anchor must be 'bottom', 'center', or 'top'`);
    }
    anchor = rawAction.anchor;
  }

  if (!Array.isArray(rawAction.keyframes)) {
    throw new TypeError(`Action "${id}".keyframes must be an array`);
  }
  if (rawAction.keyframes.length < 3) {
    throw new RangeError(
      `Action "${id}".keyframes must contain >= 3 multi-beat keyframes, got ${rawAction.keyframes.length}`,
    );
  }

  const keyframes = [];
  let prevT = -Infinity;
  for (let i = 0; i < rawAction.keyframes.length; i++) {
    const kf = rawAction.keyframes[i];
    assertCleanPlainObject(kf, `Action "${id}".keyframes[${i}]`, KEYFRAME_ALLOWED_KEYS);

    const rawT = kf.t ?? kf.u ?? kf.time;
    if (typeof rawT !== 'number') {
      throw new TypeError(`Action "${id}".keyframes[${i}].t must be a number`);
    }
    if (!Number.isFinite(rawT) || rawT < 0 || rawT > 1) {
      throw new RangeError(`Action "${id}".keyframes[${i}].t must be in [0, 1], got ${rawT}`);
    }
    if (rawT < prevT) {
      throw new RangeError(
        `Action "${id}".keyframes must be monotonically non-decreasing (${rawT} < ${prevT} at index ${i})`,
      );
    }
    prevT = rawT;

    if (kf.poseId === undefined && kf.pose === undefined && kf.bones === undefined) {
      throw new RangeError(
        `Action "${id}".keyframes[${i}] must specify poseId, pose, or bones`,
      );
    }

    const normKf = { t: normZero(rawT) };

    if (kf.poseId !== undefined && kf.poseId !== null) {
      const ref = normalizePoseAssetRef(kf.poseId, `Action "${id}".keyframes[${i}].poseId`);
      normKf.poseId = ref.assetId;
    }

    if (kf.pose !== undefined && kf.pose !== null) {
      if (typeof kf.pose === 'string') {
        assertSafeAssetLocator(kf.pose, `Action "${id}".keyframes[${i}].pose`);
        const poseName = assertNonEmptyNfcString(kf.pose, `Action "${id}".keyframes[${i}].pose`);
        if (!Object.hasOwn(STICK_POSES, poseName)) {
          throw new RangeError(
            `Unknown built-in pose "${kf.pose}" in Action "${id}".keyframes[${i}].pose; use poseId for library pose assets`,
          );
        }
        normKf.pose = poseName;
      } else {
        assertCleanPlainObject(kf.pose, `Action "${id}".keyframes[${i}].pose`, BONE_KEY_SET);
        const poseObj = {};
        for (const [bk, bv] of Object.entries(kf.pose)) {
          poseObj[bk] = validateBoneAngle(bv, `Action "${id}".keyframes[${i}].pose.${bk}`);
        }
        normKf.pose = Object.freeze(poseObj);
      }
    }

    if (kf.bones !== undefined && kf.bones !== null) {
      assertCleanPlainObject(kf.bones, `Action "${id}".keyframes[${i}].bones`, BONE_KEY_SET);
      const boneObj = {};
      for (const [bk, bv] of Object.entries(kf.bones)) {
        boneObj[bk] = validateBoneAngle(bv, `Action "${id}".keyframes[${i}].bones.${bk}`);
      }
      normKf.bones = Object.freeze(boneObj);
    }

    const ox = kf.offsetX ?? kf.x ?? 0;
    const oy = kf.offsetY ?? kf.y ?? 0;
    if (typeof ox !== 'number' || typeof oy !== 'number') {
      throw new TypeError(`Action "${id}".keyframes[${i}] offsetX/offsetY must be numbers`);
    }
    if (!Number.isFinite(ox) || !Number.isFinite(oy)) {
      throw new RangeError(`Action "${id}".keyframes[${i}] offsetX/offsetY must be finite`);
    }
    normKf.offsetX = normZero(ox);
    normKf.offsetY = normZero(oy);

    if (kf.squash !== undefined) {
      if (typeof kf.squash !== 'number') {
        throw new TypeError(`Action "${id}".keyframes[${i}].squash must be a number`);
      }
      if (!Number.isFinite(kf.squash) || kf.squash <= 0) {
        throw new RangeError(`Action "${id}".keyframes[${i}].squash must be > 0, got ${kf.squash}`);
      }
      normKf.squash = normZero(kf.squash);
    }

    if (kf.facing !== undefined) {
      if (kf.facing !== 1 && kf.facing !== -1) {
        throw new RangeError(`Action "${id}".keyframes[${i}].facing must be 1 or -1, got ${kf.facing}`);
      }
      normKf.facing = kf.facing;
    }

    if (kf.expression !== undefined && kf.expression !== null) {
      normKf.expression = validateCharacterExpression(kf.expression);
    }

    if (kf.ease !== undefined && kf.ease !== null) {
      if (typeof kf.ease === 'string') {
        const easeStr = assertNonEmptyNfcString(kf.ease, `Action "${id}".keyframes[${i}].ease`);
        resolveEasing(easeStr);
        normKf.ease = easeStr;
      } else if (typeof kf.ease === 'object') {
        assertCleanPlainObject(kf.ease, `Action "${id}".keyframes[${i}].ease`, EASE_OBJECT_ALLOWED_KEYS);
        const easeOut = {};
        for (const k of ['kind', 'type', 'name']) {
          if (kf.ease[k] !== undefined) {
            easeOut[k] = assertNonEmptyNfcString(kf.ease[k], `Action "${id}".keyframes[${i}].ease.${k}`);
          }
        }
        for (const k of ['x1', 'y1', 'x2', 'y2', 'stiffness', 'damping', 'mass', 'durationRestThreshold']) {
          if (kf.ease[k] !== undefined) {
            if (typeof kf.ease[k] !== 'number' || !Number.isFinite(kf.ease[k])) {
              throw new RangeError(`Action "${id}".keyframes[${i}].ease.${k} must be a finite number`);
            }
            easeOut[k] = normZero(kf.ease[k]);
          }
        }
        if (kf.ease.overshootClamping !== undefined) {
          if (typeof kf.ease.overshootClamping !== 'boolean') {
            throw new TypeError(`Action "${id}".keyframes[${i}].ease.overshootClamping must be a boolean`);
          }
          easeOut.overshootClamping = kf.ease.overshootClamping;
        }
        resolveEasing(easeOut);
        normKf.ease = Object.freeze(easeOut);
      } else {
        throw new TypeError(`Action "${id}".keyframes[${i}].ease must be a string or plain easing descriptor object`);
      }
    }

    if (kf.eyeLookOffset !== undefined && kf.eyeLookOffset !== null) {
      assertCleanPlainObject(kf.eyeLookOffset, `Action "${id}".keyframes[${i}].eyeLookOffset`, new Set(['x', 'y']));
      if (typeof kf.eyeLookOffset.x !== 'number' || !Number.isFinite(kf.eyeLookOffset.x)
        || typeof kf.eyeLookOffset.y !== 'number' || !Number.isFinite(kf.eyeLookOffset.y)) {
        throw new RangeError(`Action "${id}".keyframes[${i}].eyeLookOffset must have finite { x, y }`);
      }
      normKf.eyeLookOffset = Object.freeze({
        x: normZero(clamp(kf.eyeLookOffset.x, -1, 1)),
        y: normZero(clamp(kf.eyeLookOffset.y, -1, 1)),
      });
    }

    if (kf.tangents !== undefined && kf.tangents !== null) {
      assertCleanPlainObject(kf.tangents, `Action "${id}".keyframes[${i}].tangents`, TANGENT_ALLOWED_KEYS);
      const tObj = {};
      for (const [tk, tv] of Object.entries(kf.tangents)) {
        if (typeof tv !== 'number' || !Number.isFinite(tv)) {
          throw new RangeError(`Action "${id}".keyframes[${i}].tangents.${tk} must be finite`);
        }
        tObj[tk] = normZero(tv);
      }
      normKf.tangents = Object.freeze(tObj);
    }

    keyframes.push(Object.freeze(normKf));
  }

  const footLock = validateNormalizedFootLock(rawAction.footLock, id);
  const smear = validateActionSmear(rawAction.smear, id);
  const sfx = validateActionSfx(rawAction.sfx ?? [], id);

  const out = {
    schema: ACTION_SCHEMA_VERSION,
    id,
    name,
    category,
    tags,
    license,
    defaultFps,
    durationSec: normZero(rawAction.durationSec),
    interpolation,
    anchor,
    keyframes: Object.freeze(keyframes),
    footLock,
    sfx,
  };
  if (smear) out.smear = smear;

  return Object.freeze(out);
}

async function readNodeLocalJsonFallback(relPath, baseUrl = null) {
  if (!isNodeRuntime() || isBrowserRuntime()) return null;
  const fsPromises = await import('node:fs/promises');
  const pathMod = await import('node:path');
  const cleanRel = relPath.replace(/^\/+/, '');
  const roots = [];
  if (typeof baseUrl === 'string' && baseUrl.trim() && !baseUrl.startsWith('file://')) {
    roots.push(pathMod.resolve(baseUrl));
  } else {
    roots.push(process.cwd());
    if (import.meta?.dirname) {
      roots.push(pathMod.resolve(import.meta.dirname, '..', '..'));
    }
  }
  let lastErr = null;
  for (const r of roots) {
    const full = pathMod.resolve(r, cleanRel);
    try {
      const text = await fsPromises.readFile(full, 'utf8');
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`PoseActionLibrary missing offline file "${relPath}": ${lastErr?.message ?? 'not found'}`);
}

/**
 * Browser-safe offline pose & action asset library backed by AssetRegistry.
 */
export class PoseActionLibrary {
  constructor(opts = {}) {
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('PoseActionLibrary options must be a plain object');
    }
    const safeOpts = opts ?? {};
    if (safeOpts.strictOffline === false) {
      throw new RangeError('PoseActionLibrary enforces strictOffline: true (network assets are forbidden)');
    }
    if (safeOpts.baseUrl !== undefined && safeOpts.baseUrl !== null) {
      assertSafeBaseUrl(String(safeOpts.baseUrl), 'PoseActionLibrary baseUrl');
    }
    if (safeOpts.fetchFn !== undefined && safeOpts.fetchFn !== null && typeof safeOpts.fetchFn !== 'function') {
      throw new TypeError('PoseActionLibrary opts.fetchFn must be a function');
    }
    this._fetchFn = safeOpts.fetchFn ?? null;

    if (safeOpts.registry !== undefined && safeOpts.registry !== null) {
      if (typeof safeOpts.registry !== 'object' || typeof safeOpts.registry.get !== 'function') {
        throw new TypeError('PoseActionLibrary opts.registry must be a valid AssetRegistry instance');
      }
      this.registry = safeOpts.registry;
    } else {
      this.registry = createDefaultAssetRegistry({
        baseUrl: safeOpts.baseUrl ?? null,
      });
    }

    this.baseUrl = safeOpts.baseUrl ?? this.registry.baseUrl ?? null;
    this.renderGate = safeOpts.renderGate ?? null;
    this.strictOffline = true;

    this._poses = new Map();
    this._actions = new Map();
    this._loadedAll = false;
  }

  async _ensureRegistryLoaded(opts = {}) {
    if (!this.registry.manifest) {
      const fetchFn = opts.fetchFn ?? this._fetchFn;
      await this.registry.load(fetchFn ? { fetchFn } : {});
    }
  }

  async _readJsonAsset(entry, opts = {}) {
    const verify = Boolean(opts.verifySha256 ?? this.registry.verifySha256);
    const fetchFn = opts.fetchFn ?? this._fetchFn;
    const readOpts = fetchFn ? { fetchFn } : {};
    let bytes = null;
    if (verify) {
      const verifyRes = await this.registry.verifyAsset(entry.id, readOpts);
      if (verifyRes && verifyRes._bytes instanceof Uint8Array) {
        bytes = verifyRes._bytes;
      }
    }

    if (!bytes) {
      if (typeof this.registry._readRawBytes === 'function') {
        bytes = await this.registry._readRawBytes(entry.path, readOpts);
      } else {
        const parsed = await readNodeLocalJsonFallback(entry.path, this.baseUrl);
        return parsed;
      }
    }

    const text = typeof TextDecoder === 'function'
      ? new TextDecoder('utf-8').decode(bytes)
      : globalThis.Buffer.from(bytes).toString('utf8');
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new Error(`PoseActionLibrary failed to parse JSON "${entry.path}": ${err.message}`);
    }
  }

  async loadPose(idOrPath, opts = {}) {
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('PoseActionLibrary.loadPose opts must be a plain object');
    }
    const ref = normalizePoseAssetRef(idOrPath, 'PoseActionLibrary.loadPose');
    const gate = !opts._skipGate ? this.renderGate : null;
    const handle = gate && typeof gate.delayRender === 'function'
      ? gate.delayRender('pose_preset')
      : null;

    try {
      await this._ensureRegistryLoaded(opts);

      const entry = this.registry.get(ref.assetId) ?? this.registry.findByPath(ref.path);
      if (!entry || entry.category !== 'pose') {
        throw new RangeError(`Unknown offline pose asset "${idOrPath}" (not in AssetRegistry manifest)`);
      }

      const raw = await this._readJsonAsset(entry, opts);
      const validated = validatePosePreset(raw);
      if (validated.id !== ref.stem) {
        throw new RangeError(
          `Pose asset "${entry.path}" id mismatch: expected "${ref.stem}", got "${validated.id}"`,
        );
      }
      this._poses.set(validated.id, validated);
      getRegistryCache(this.registry)?.poses.set(validated.id, validated);
      if (handle !== null) gate.continueRender(handle);
      return validated;
    } catch (err) {
      if (handle !== null) gate.cancelRender(err);
      throw err;
    }
  }

  async loadAction(idOrPath, opts = {}) {
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('PoseActionLibrary.loadAction opts must be a plain object');
    }
    const ref = normalizeActionAssetRef(idOrPath, 'PoseActionLibrary.loadAction');
    const gate = !opts._skipGate ? this.renderGate : null;
    const handle = gate && typeof gate.delayRender === 'function'
      ? gate.delayRender('action_clip')
      : null;

    try {
      await this._ensureRegistryLoaded(opts);

      const entry = this.registry.get(ref.assetId) ?? this.registry.findByPath(ref.path);
      if (!entry || entry.category !== 'action') {
        throw new RangeError(`Unknown offline action asset "${idOrPath}" (not in AssetRegistry manifest)`);
      }

      const raw = await this._readJsonAsset(entry, opts);
      const validated = validateActionClip(raw);
      if (validated.id !== ref.stem) {
        throw new RangeError(
          `Action asset "${entry.path}" id mismatch: expected "${ref.stem}", got "${validated.id}"`,
        );
      }

      const poseMap = new Map();
      const childOpts = { ...opts, _skipGate: true };
      for (const kf of validated.keyframes) {
        if (kf.poseId) {
          const pRef = normalizePoseAssetRef(kf.poseId, 'Action keyframe poseId');
          let pose = this._poses.get(pRef.stem);
          if (!pose) {
            pose = await this.loadPose(pRef.assetId, childOpts);
          }
          poseMap.set(pRef.stem, pose);
        }
      }

      ACTION_POSE_CACHE.set(validated, poseMap);
      this._actions.set(validated.id, validated);
      getRegistryCache(this.registry)?.actions.set(validated.id, validated);
      if (handle !== null) gate.continueRender(handle);
      return validated;
    } catch (err) {
      if (handle !== null) gate.cancelRender(err);
      throw err;
    }
  }

  async loadAll({ verifySha256 = false, fetchFn = null } = {}) {
    const gate = this.renderGate;
    const handle = gate && typeof gate.delayRender === 'function'
      ? gate.delayRender('pose_action_library')
      : null;

    try {
      await this._ensureRegistryLoaded({ fetchFn });
      const poseEntries = this.registry.list({ category: 'pose' });
      const actionEntries = this.registry.list({ category: 'action' });

      for (const entry of poseEntries) {
        await this.loadPose(entry.id, { verifySha256, fetchFn, _skipGate: true });
      }
      for (const entry of actionEntries) {
        await this.loadAction(entry.id, { verifySha256, fetchFn, _skipGate: true });
      }
      this._loadedAll = true;

      if (handle !== null) {
        gate.continueRender(handle);
      }
      return {
        poses: this.listPoses(),
        actions: this.listActions(),
        poseCount: this._poses.size,
        actionCount: this._actions.size,
      };
    } catch (err) {
      if (handle !== null) {
        gate.cancelRender(err);
      }
      throw err;
    }
  }

  getPose(idOrPath) {
    const ref = normalizePoseAssetRef(idOrPath, 'PoseActionLibrary.getPose');
    return this._poses.get(ref.stem) ?? null;
  }

  getAction(idOrPath) {
    const ref = normalizeActionAssetRef(idOrPath, 'PoseActionLibrary.getAction');
    return this._actions.get(ref.stem) ?? null;
  }

  _filterItems(map, { category, tag, query } = {}) {
    const catFilter = category !== undefined && category !== null && String(category).trim() !== ''
      ? nfc(String(category)).trim().toLowerCase()
      : null;
    const tagFilter = tag !== undefined && tag !== null && String(tag).trim() !== ''
      ? nfc(String(tag)).trim().toLowerCase()
      : null;
    const qFilter = query !== undefined && query !== null && String(query).trim() !== ''
      ? nfc(String(query)).trim().toLowerCase()
      : null;

    const items = [];
    for (const item of map.values()) {
      if (catFilter !== null && item.category.toLowerCase() !== catFilter) continue;
      if (tagFilter !== null && !item.tags.some((t) => t.toLowerCase() === tagFilter)) continue;
      if (qFilter !== null) {
        const hay = `${item.id} ${item.name} ${item.category} ${item.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(qFilter)) continue;
      }
      items.push(item);
    }
    items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return items;
  }

  listPoses(filters = {}) {
    if (filters !== undefined && (!filters || typeof filters !== 'object' || Array.isArray(filters))) {
      throw new TypeError('PoseActionLibrary.listPoses filters must be a plain object');
    }
    return this._filterItems(this._poses, filters ?? {});
  }

  listActions(filters = {}) {
    if (filters !== undefined && (!filters || typeof filters !== 'object' || Array.isArray(filters))) {
      throw new TypeError('PoseActionLibrary.listActions filters must be a plain object');
    }
    return this._filterItems(this._actions, filters ?? {});
  }
}

export async function loadPosePreset(idOrPath, opts = {}) {
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('loadPosePreset opts must be a plain object');
  }
  const safeOpts = opts ?? {};
  const lib = safeOpts.library ?? new PoseActionLibrary({
    registry: safeOpts.registry ?? null,
    baseUrl: safeOpts.baseUrl ?? null,
    renderGate: safeOpts.renderGate ?? null,
    fetchFn: safeOpts.fetchFn ?? null,
  });
  return lib.loadPose(idOrPath, safeOpts);
}

export async function loadActionClip(idOrPath, opts = {}) {
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('loadActionClip opts must be a plain object');
  }
  const safeOpts = opts ?? {};
  const lib = safeOpts.library ?? new PoseActionLibrary({
    registry: safeOpts.registry ?? null,
    baseUrl: safeOpts.baseUrl ?? null,
    renderGate: safeOpts.renderGate ?? null,
    fetchFn: safeOpts.fetchFn ?? null,
  });
  return lib.loadAction(idOrPath, safeOpts);
}

function recordAppliedAssetId(rig, assetId) {
  if (!rig || typeof rig !== 'object') return;
  if (!(rig._appliedAssetIds instanceof Set)) {
    rig._appliedAssetIds = new Set();
  }
  rig._appliedAssetIds.add(nfc(assetId));
}

function resolvePoseSync(poseOrId, opts = {}) {
  const reg = assertValidRegistryOpt(opts.registry, 'resolvePoseSync');
  const regCache = reg ? peekRegistryCache(reg) : null;
  if (typeof poseOrId === 'string') {
    const ref = normalizePoseAssetRef(poseOrId, 'poseOrId');
    if (reg?.manifest) {
      const regEntry = reg.get(ref.assetId) ?? reg.findByPath(ref.path);
      if (!regEntry || regEntry.category !== 'pose') {
        throw new RangeError(`Pose preset "${poseOrId}" is not in AssetRegistry manifest`);
      }
    }
    const cached = opts.library?.getPose?.(ref.assetId)
      ?? regCache?.poses.get(ref.stem)
      ?? opts.poses?.get?.(ref.stem)
      ?? opts.poses?.[ref.stem]
      ?? null;
    if (!cached) {
      throw new RangeError(
        `Pose preset "${poseOrId}" is not loaded/cached; call await library.loadPose("${ref.assetId}") or loadAll() first`,
      );
    }
    return validatePosePreset(cached);
  }
  const validated = validatePosePreset(poseOrId);
  if (reg?.manifest) {
    const regEntry = reg.get(`pose/${validated.id}`);
    if (!regEntry || regEntry.category !== 'pose') {
      throw new RangeError(`Pose preset "${validated.id}" is not in AssetRegistry manifest`);
    }
  }
  return validated;
}

function resolveActionAndPosesSync(actionOrId, opts = {}) {
  const reg = assertValidRegistryOpt(opts.registry, 'resolveActionAndPosesSync');
  const regCache = reg ? peekRegistryCache(reg) : null;
  let clip;
  if (typeof actionOrId === 'string') {
    const ref = normalizeActionAssetRef(actionOrId, 'actionOrId');
    if (reg?.manifest) {
      const regEntry = reg.get(ref.assetId) ?? reg.findByPath(ref.path);
      if (!regEntry || regEntry.category !== 'action') {
        throw new RangeError(`Action clip "${actionOrId}" is not in AssetRegistry manifest`);
      }
    }
    const cached = opts.library?.getAction?.(ref.assetId)
      ?? regCache?.actions.get(ref.stem)
      ?? null;
    if (!cached) {
      throw new RangeError(
        `Action clip "${actionOrId}" is not loaded/cached; call await library.loadAction("${ref.assetId}") or loadAll() first`,
      );
    }
    clip = validateActionClip(cached);
  } else {
    clip = validateActionClip(actionOrId);
    if (reg?.manifest) {
      const regEntry = reg.get(`action/${clip.id}`);
      if (!regEntry || regEntry.category !== 'action') {
        throw new RangeError(`Action clip "${clip.id}" is not in AssetRegistry manifest`);
      }
    }
  }

  const weakMapPoses = typeof actionOrId === 'object' && actionOrId !== null
    ? (ACTION_POSE_CACHE.get(actionOrId) ?? ACTION_POSE_CACHE.get(clip))
    : ACTION_POSE_CACHE.get(clip);

  const poseMap = new Map();
  for (const kf of clip.keyframes) {
    if (!kf.poseId) continue;
    const pRef = normalizePoseAssetRef(kf.poseId, 'Action keyframe poseId');
    if (reg?.manifest) {
      const pEntry = reg.get(pRef.assetId) ?? reg.findByPath(pRef.path);
      if (!pEntry || pEntry.category !== 'pose') {
        throw new RangeError(
          `Referenced pose "${kf.poseId}" for action "${clip.id}" is not in AssetRegistry manifest`,
        );
      }
    }
    let pose = opts.library?.getPose?.(pRef.assetId)
      ?? regCache?.poses.get(pRef.stem)
      ?? weakMapPoses?.get(pRef.stem)
      ?? null;
    if (!pose && opts.poses) {
      const rawP = opts.poses instanceof Map ? opts.poses.get(pRef.stem) : opts.poses[pRef.stem];
      if (rawP) pose = validatePosePreset(rawP);
    }
    if (!pose) {
      throw new RangeError(
        `Missing referenced pose "${kf.poseId}" for action "${clip.id}"; preload via PoseActionLibrary.loadAll() or loadAction()`,
      );
    }
    poseMap.set(pRef.stem, pose);
  }

  return { clip, poseMap };
}

/**
 * Apply a validated `fremion.pose/v1` preset directly onto a StickCharacterRig.
 */
export function applyPosePreset(rig, poseOrId, opts = {}) {
  if (!rig || typeof rig !== 'object' || typeof rig.setPose !== 'function') {
    throw new TypeError('applyPosePreset requires a StickCharacterRig instance');
  }
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('applyPosePreset opts must be a plain object');
  }
  const safeOpts = opts ?? {};
  const pose = resolvePoseSync(poseOrId, safeOpts);
  const anchor = safeOpts.anchor ?? 'bottom';

  if (safeOpts.applySquash !== false && typeof rig.setSquash === 'function') {
    const curSx = Number.isFinite(rig.scaleX) ? rig.scaleX : 1;
    const curSy = Number.isFinite(rig.scaleY) ? rig.scaleY : 1;
    if (Math.abs(curSy - 1) > 1e-12 || Math.abs(curSx - 1) > 1e-12) {
      rig.setSquash(1, { anchor });
    }
  }

  rig.setPose(pose.bones, { preserveIk: Boolean(safeOpts.preserveIk) });
  if (safeOpts.applyExpression !== false) {
    rig.setExpression(pose.expression, { showExpression: safeOpts.showExpression !== false });
  }
  if (safeOpts.applySquash !== false) {
    const targetSquash = pose.squash ?? 1;
    const curSx = Number.isFinite(rig.scaleX) ? rig.scaleX : 1;
    const curSy = Number.isFinite(rig.scaleY) ? rig.scaleY : 1;
    if (Math.abs(targetSquash - 1) > 1e-12 || Math.abs(curSy - 1) > 1e-12 || Math.abs(curSx - 1) > 1e-12) {
      rig.setSquash(targetSquash, { anchor });
    }
  }
  if (safeOpts.facing === 1 || safeOpts.facing === -1) {
    rig.facing = safeOpts.facing;
    if (typeof rig.getJointPositions === 'function') rig.getJointPositions();
  } else if (safeOpts.facing !== undefined && safeOpts.facing !== null) {
    throw new RangeError(`applyPosePreset facing must be 1 or -1, got ${safeOpts.facing}`);
  }

  recordAppliedAssetId(rig, `pose/${pose.id}`);
  return rig;
}

function buildTrackKeyframeFromActionKf(kf, poseMap, rigBasePose, opts = {}) {
  let poseBones = { ...rigBasePose };
  let baseExpr = null;
  let baseSquash = 1;

  if (kf.poseId) {
    const pRef = normalizePoseAssetRef(kf.poseId, 'Action keyframe poseId');
    const preset = poseMap.get(pRef.stem);
    poseBones = { ...preset.bones };
    baseExpr = preset.expression;
    if (preset.squash !== undefined) baseSquash = preset.squash;
  }

  if (typeof kf.pose === 'string') {
    const poseKey = kf.pose.trim();
    if (Object.hasOwn(STICK_POSES, poseKey)) {
      poseBones = { ...STICK_POSES[poseKey] };
    } else {
      const mapped = poseMap.get(poseKey.replace(/^pose\//, ''));
      if (!mapped) {
        throw new RangeError(`Unknown pose "${kf.pose}" in action keyframe`);
      }
      poseBones = { ...mapped.bones };
      baseExpr = mapped.expression;
      if (mapped.squash !== undefined) baseSquash = mapped.squash;
    }
  } else if (kf.pose && typeof kf.pose === 'object') {
    poseBones = { ...poseBones, ...kf.pose };
  }

  if (kf.bones && typeof kf.bones === 'object') {
    poseBones = { ...poseBones, ...kf.bones };
  }

  const out = {
    u: kf.t,
    pose: poseBones,
    x: normZero((opts.deltaRootX ?? 0) + ((opts.loopOffsetX ?? 0) + kf.offsetX) * (opts.scaleRoot ?? 1)),
    y: normZero((opts.deltaRootY ?? 0) + ((opts.loopOffsetY ?? 0) + kf.offsetY) * (opts.scaleRoot ?? 1)),
    squash: kf.squash ?? baseSquash,
  };

  const expr = kf.expression ?? baseExpr;
  if (expr) out.expression = expr;
  const facing = opts.facingOverride ?? kf.facing;
  if (facing === 1 || facing === -1) out.facing = facing;
  if (kf.ease) out.ease = kf.ease;
  if (kf.eyeLookOffset) out.eyeLookOffset = { ...kf.eyeLookOffset };
  if (kf.tangents) out.tangents = { ...kf.tangents };

  return out;
}

function easesEqual(ea, eb) {
  if (ea === eb) return true;
  if (!ea || !eb || typeof ea !== 'object' || typeof eb !== 'object') return false;
  const ka = Object.keys(ea);
  const kb = Object.keys(eb);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(eb, k) || ea[k] !== eb[k]) return false;
  }
  return true;
}

function tangentsEqual(ta, tb) {
  if (ta === tb) return true;
  if (!ta || !tb || typeof ta !== 'object' || typeof tb !== 'object') return false;
  const ka = Object.keys(ta);
  const kb = Object.keys(tb);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(tb, k)) return false;
    if (Math.abs((ta[k] ?? 0) - (tb[k] ?? 0)) > 1e-6) return false;
  }
  return true;
}

function keyframesSeamEqual(a, b) {
  if (!a || !b) return false;
  if (Math.abs(a.x - b.x) > 1e-6 || Math.abs(a.y - b.y) > 1e-6) return false;
  if (Math.abs((a.squash ?? 1) - (b.squash ?? 1)) > 1e-6) return false;
  if (a.expression !== b.expression || a.facing !== b.facing) return false;
  const eyeAx = a.eyeLookOffset?.x ?? 0;
  const eyeAy = a.eyeLookOffset?.y ?? 0;
  const eyeBx = b.eyeLookOffset?.x ?? 0;
  const eyeBy = b.eyeLookOffset?.y ?? 0;
  if (Math.abs(eyeAx - eyeBx) > 1e-6 || Math.abs(eyeAy - eyeBy) > 1e-6) return false;
  if (!easesEqual(a.ease, b.ease)) return false;
  if (!tangentsEqual(a.tangents, b.tangents)) return false;
  for (const k of STICK_POSE_BONE_KEYS) {
    if (Math.abs((a.pose?.[k] ?? 0) - (b.pose?.[k] ?? 0)) > 1e-6) return false;
  }
  return true;
}

function expandActionData(clip, poseMap, rig, opts = {}) {
  const loopCount = opts.loopCount ?? 1;
  if (typeof loopCount !== 'number' || !Number.isInteger(loopCount) || loopCount < 1) {
    throw new RangeError(`playCharacterAction loopCount must be an integer >= 1, got ${loopCount}`);
  }
  const scaleRoot = opts.scaleRoot ?? 1;
  if (typeof scaleRoot !== 'number' || !Number.isFinite(scaleRoot)) {
    throw new RangeError(`playCharacterAction scaleRoot must be finite, got ${scaleRoot}`);
  }

  let facingOverride = null;
  if (opts.facing !== undefined && opts.facing !== null) {
    if (opts.facing !== 1 && opts.facing !== -1) {
      throw new RangeError(`playCharacterAction facing must be 1 or -1, got ${opts.facing}`);
    }
    facingOverride = opts.facing;
  }

  const rigX = Number.isFinite(rig.x) ? rig.x : 0;
  const rigY = Number.isFinite(rig.y) ? rig.y : 0;
  let deltaRootX = 0;
  let deltaRootY = 0;
  if (opts.rootX !== undefined) {
    if (typeof opts.rootX !== 'number' || !Number.isFinite(opts.rootX)) {
      throw new RangeError(`playCharacterAction rootX must be finite, got ${opts.rootX}`);
    }
    deltaRootX = opts.rootX - rigX;
  }
  if (opts.rootY !== undefined) {
    if (typeof opts.rootY !== 'number' || !Number.isFinite(opts.rootY)) {
      throw new RangeError(`playCharacterAction rootY must be finite, got ${opts.rootY}`);
    }
    deltaRootY = opts.rootY - rigY;
  }

  const kfs = clip.keyframes;
  const cycleDx = kfs[kfs.length - 1].offsetX - kfs[0].offsetX;
  const cycleDy = kfs[kfs.length - 1].offsetY - kfs[0].offsetY;

  const expandedKeyframes = [];
  let hasExplicitFacing = facingOverride !== null;

  for (let loopIdx = 0; loopIdx < loopCount; loopIdx++) {
    const loopOffsetX = loopIdx * cycleDx;
    const loopOffsetY = loopIdx * cycleDy;
    for (let i = 0; i < kfs.length; i++) {
      const srcKf = kfs[i];
      if (srcKf.facing === 1 || srcKf.facing === -1) hasExplicitFacing = true;
      const trackKf = buildTrackKeyframeFromActionKf(srcKf, poseMap, rig.pose, {
        deltaRootX,
        deltaRootY,
        loopOffsetX,
        loopOffsetY,
        scaleRoot,
        facingOverride,
      });
      trackKf.u = normZero((loopIdx + srcKf.t) / loopCount);

      if (loopIdx > 0 && i === 0 && expandedKeyframes.length > 0) {
        const prev = expandedKeyframes[expandedKeyframes.length - 1];
        if (Math.abs(prev.u - trackKf.u) < 1e-9 && keyframesSeamEqual(prev, trackKf)) {
          continue;
        }
      }
      expandedKeyframes.push(trackKf);
    }
  }

  return {
    expandedKeyframes,
    hasExplicitFacing,
    totalDeltaX: loopCount * cycleDx * scaleRoot,
    totalDeltaY: loopCount * cycleDy * scaleRoot,
    deltaRootX,
    deltaRootY,
  };
}

function scaleFootLockWindows(footLock, startAt, totalDur, loopCount = 1) {
  const scaleSide = (list) => {
    const out = [];
    for (let loopIdx = 0; loopIdx < loopCount; loopIdx++) {
      for (const [u0, u1] of list) {
        const t0 = normZero(startAt + ((loopIdx + u0) / loopCount) * totalDur);
        const t1 = normZero(startAt + ((loopIdx + u1) / loopCount) * totalDur);
        out.push([t0, Math.max(t0, t1)]);
      }
    }
    return out;
  };
  return {
    left: scaleSide(footLock?.left ?? []),
    right: scaleSide(footLock?.right ?? []),
  };
}

function scheduleClipSfx(clip, rig, timeline, startAt, totalDur, loopCount = 1) {
  for (let loopIdx = 0; loopIdx < loopCount; loopIdx++) {
    for (const cue of clip.sfx) {
      const cueTime = normZero(startAt + ((loopIdx + cue.u) / loopCount) * totalDur);
      const spec = {
        preset: cue.preset,
        volume: cue.volume,
        label: cue.label ?? `action_${clip.id}_${cue.preset}`,
      };
      if (cue.pan !== undefined) spec.pan = cue.pan;
      if (cue.pitch !== undefined) spec.pitch = cue.pitch;
      timeline.sfx(spec, cueTime, { target: rig });
    }
  }
}

function coupleRibbonToRig(ribbon, rig, timeline, endTimeSec, fps, bakeRibbon) {
  if (typeof ribbon !== 'object' || ribbon === null || typeof ribbon.bake !== 'function') {
    throw new TypeError('playCharacterAction opts.ribbon must be a SpringRibbon instance');
  }
  if (!ribbon._anchorRig) {
    ribbon._anchorRig = rig;
    ribbon.anchorSpace = 'world';
  }
  const effFps = Number.isFinite(fps) && fps > 0 ? fps : (timeline.fps ?? 60);
  ribbon.fps = effFps;
  const neededFrames = Math.max(ribbon.durationInFrames ?? 1, Math.ceil(endTimeSec * effFps));
  ribbon.durationInFrames = neededFrames;
  if (bakeRibbon !== false) {
    ribbon.bake(neededFrames, { timeline });
  }
}

function shiftFootLockListInRange(list, rangeStart, rangeEnd, delta) {
  if (!Array.isArray(list) || Math.abs(delta) <= 1e-12) return list;
  const out = [];
  for (const w of list) {
    if (Array.isArray(w) && w.length >= 2) {
      const t0 = w[0];
      const t1 = w[1];
      if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= rangeStart - 1e-6 && t0 <= rangeEnd + 1e-6) {
        const nt0 = normZero(Math.max(0, t0 + delta));
        const nt1 = normZero(Math.max(nt0, t1 + delta));
        out.push(w.length > 2 ? [nt0, nt1, w[2]] : [nt0, nt1]);
      } else {
        out.push([...w]);
      }
    } else if (w && typeof w === 'object') {
      const t0 = w.t0 ?? w.start;
      const t1 = w.t1 ?? w.end;
      if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= rangeStart - 1e-6 && t0 <= rangeEnd + 1e-6) {
        const nt0 = normZero(Math.max(0, t0 + delta));
        const nt1 = normZero(Math.max(nt0, t1 + delta));
        out.push({
          ...w,
          ...(Object.hasOwn(w, 't0') ? { t0: nt0 } : { start: nt0 }),
          ...(Object.hasOwn(w, 't1') ? { t1: nt1 } : { end: nt1 }),
        });
      } else {
        out.push({ ...w });
      }
    }
  }
  return out;
}

function shiftRigFootLockAndSfx(rig, sfxEvents, rangeStart, rangeEnd, delta) {
  if (!Number.isFinite(delta) || Math.abs(delta) <= 1e-12) return;
  const shiftObj = (fl) => {
    if (!fl || typeof fl !== 'object') return;
    fl.left = shiftFootLockListInRange(fl.left, rangeStart, rangeEnd, delta);
    fl.right = shiftFootLockListInRange(fl.right, rangeStart, rangeEnd, delta);
  };
  shiftObj(rig?.footLock);
  shiftObj(rig?._initialState?.footLock);
  rig?._footLockPinCache?.clear?.();
  if (Array.isArray(sfxEvents)) {
    for (const ev of sfxEvents) {
      if (ev && Number.isFinite(ev.time)) {
        ev.time = normZero(Math.max(0, ev.time + delta));
      }
    }
  }
}

function getRigPlayState(rig, timeline) {
  let tlMap = RIG_PLAY_STATE.get(rig);
  if (!tlMap) {
    tlMap = new WeakMap();
    RIG_PLAY_STATE.set(rig, tlMap);
  }
  let state = tlMap.get(timeline);
  if (!state) {
    state = {
      priorFps: rig.characterFps,
      priorFpsStep: rig.fpsStep,
      priorSmearConfig: rig.swingSmearConfig ? { ...rig.swingSmearConfig } : null,
      priorSmearColor: rig.smearColor ?? null,
      priorSmearTimeline: rig._swingSmearTimeline ?? null,
      priorScaleX: Number.isFinite(rig.scaleX) ? rig.scaleX : 1,
      priorScaleY: Number.isFinite(rig.scaleY) ? rig.scaleY : 1,
      baseX: Number.isFinite(rig.x) ? rig.x : 0,
      baseY: Number.isFinite(rig.y) ? rig.y : 0,
      basePose: { ...rig.pose },
      windows: [],
    };
    tlMap.set(timeline, state);
  } else if (Array.isArray(timeline?.actions)) {
    // Prune windows whose Timeline action descriptor was truncated (e.g. Studio transient preview clear)
    state.windows = state.windows.filter((w) => !w.actionRef || timeline.actions.includes(w.actionRef));
  }
  return state;
}

/**
 * Compile and schedule a `fremion.action/v1` clip onto a StickCharacterRig + Timeline.
 */
export function playCharacterAction(rig, timeline, actionOrId, opts = {}) {
  if (!rig || typeof rig !== 'object' || typeof rig.playPoseTrack !== 'function') {
    throw new TypeError('playCharacterAction requires a StickCharacterRig instance');
  }
  if (!timeline || typeof timeline !== 'object' || typeof timeline.action !== 'function' || typeof timeline.sfx !== 'function') {
    throw new TypeError('playCharacterAction requires a Timeline instance');
  }
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('playCharacterAction opts must be a plain object');
  }
  const safeOpts = opts ?? {};

  if (safeOpts.at !== undefined) {
    if (typeof safeOpts.at !== 'number' || !Number.isFinite(safeOpts.at) || safeOpts.at < 0) {
      throw new RangeError(`playCharacterAction at must be finite >= 0, got ${safeOpts.at}`);
    }
  }
  if (safeOpts.fps !== undefined) {
    if (typeof safeOpts.fps !== 'number' || !Number.isFinite(safeOpts.fps) || safeOpts.fps <= 0) {
      throw new RangeError(`playCharacterAction fps must be positive finite, got ${safeOpts.fps}`);
    }
  }

  const { clip, poseMap } = resolveActionAndPosesSync(actionOrId, safeOpts);
  const loopCount = safeOpts.loopCount ?? 1;
  const effCharFps = validateCharacterFps(safeOpts.characterFps ?? clip.defaultFps);

  let totalDur;
  if (safeOpts.duration !== undefined) {
    if (typeof safeOpts.duration !== 'number' || !Number.isFinite(safeOpts.duration) || safeOpts.duration <= 0) {
      throw new RangeError(`playCharacterAction duration must be positive finite, got ${safeOpts.duration}`);
    }
    totalDur = safeOpts.duration;
  } else {
    totalDur = clip.durationSec * loopCount;
  }

  if (safeOpts.ribbon !== undefined && safeOpts.ribbon !== null) {
    if (typeof safeOpts.ribbon !== 'object' || typeof safeOpts.ribbon.bake !== 'function') {
      throw new TypeError('playCharacterAction opts.ribbon must be a SpringRibbon instance');
    }
  }

  const state = getRigPlayState(rig, timeline);
  const startAt = safeOpts.at !== undefined ? safeOpts.at : timeline.cursor;
  const endAt = normZero(startAt + totalDur);
  const applyRootOffset = safeOpts.applyRootOffset !== false;
  const applySquash = safeOpts.applySquash !== false;
  const applyExpression = safeOpts.applyExpression !== false;
  const persist = safeOpts.persist !== false;

  let prevPersisted = null;
  for (const w of state.windows) {
    if (w.persist && w.endAt <= startAt + 1e-9) {
      if (!prevPersisted || w.endAt >= prevPersisted.endAt) {
        prevPersisted = w;
      }
    }
  }

  const expandOpts = { ...safeOpts };
  if (safeOpts.rootX === undefined && prevPersisted) {
    expandOpts.rootX = prevPersisted.endX;
  }
  if (safeOpts.rootY === undefined && prevPersisted) {
    expandOpts.rootY = prevPersisted.endY;
  }

  const expanded = expandActionData(clip, poseMap, rig, expandOpts);
  if (expanded.hasExplicitFacing && expanded.expandedKeyframes.length > 0 && expanded.expandedKeyframes[0].facing === undefined) {
    expanded.expandedKeyframes[0].facing = rig.facing === -1 ? -1 : 1;
  }
  const scaledFootLock = scaleFootLockWindows(clip.footLock, startAt, totalDur, loopCount);

  let mergedSmear = null;
  if (safeOpts.smear !== false && (safeOpts.smear || clip.smear)) {
    const smearPatch = safeOpts.smear && typeof safeOpts.smear === 'object' ? safeOpts.smear : {};
    mergedSmear = {
      ...(clip.smear ?? {}),
      ...smearPatch,
      timeline,
    };
  }

  let smearCfgSnapshot = null;
  const smearDisabled = safeOpts.smear === false || Boolean(mergedSmear && mergedSmear.enabled === false);
  if (mergedSmear && mergedSmear.enabled !== false && typeof rig.enableSwingSmear === 'function') {
    const prevCfg = rig.swingSmearConfig;
    const prevCol = rig.smearColor;
    const prevSmearTl = rig._swingSmearTimeline;
    try {
      rig.enableSwingSmear(mergedSmear);
      smearCfgSnapshot = { ...rig.swingSmearConfig };
    } finally {
      rig.swingSmearConfig = prevCfg;
      rig.smearColor = prevCol;
      rig._swingSmearTimeline = prevSmearTl;
    }
  }

  const clipEaseFn = resolveEasing(safeOpts.ease ?? 'linear');

  const trackOpts = {
    at: startAt,
    duration: totalDur,
    interpolation: clip.interpolation,
    anchor: safeOpts.anchor ?? clip.anchor ?? 'bottom',
    footLock: scaledFootLock,
    replaceFootLock: Boolean(safeOpts.replaceFootLock),
    applyFacing: expanded.hasExplicitFacing,
    applyRootOffset,
    applySquash,
    applyExpression,
    persist,
    advance: safeOpts.advance !== false && safeOpts.at === undefined,
    label: safeOpts.label ?? `action_${clip.id}`,
  };
  if (safeOpts.showExpression !== undefined) trackOpts.showExpression = safeOpts.showExpression;
  if (safeOpts.ease !== undefined) trackOpts.ease = safeOpts.ease;
  if (safeOpts.alpha !== undefined) trackOpts.alpha = safeOpts.alpha;

  rig.playPoseTrack(timeline, expanded.expandedKeyframes, trackOpts);

  const lastKf = expanded.expandedKeyframes[expanded.expandedKeyframes.length - 1];
  const endX = applyRootOffset
    ? normZero((Number.isFinite(rig.x) ? rig.x : 0) + (lastKf?.x ?? 0))
    : (prevPersisted ? prevPersisted.endX : state.baseX);
  const endY = applyRootOffset
    ? normZero((Number.isFinite(rig.y) ? rig.y : 0) + (lastKf?.y ?? 0))
    : (prevPersisted ? prevPersisted.endY : state.baseY);

  const win = {
    startAt,
    endAt,
    duration: totalDur,
    characterFps: effCharFps,
    smearCfgSnapshot,
    smearDisabled,
    applyRootOffset,
    persist,
    endX,
    endY,
    actionRef: null,
  };
  state.windows.push(win);

  const sceneFps = Number.isFinite(timeline.fps) && timeline.fps > 0 ? timeline.fps : 60;
  const allSameCharFps = state.windows.every((w) => w.characterFps === state.windows[0].characterFps);
  const rigCadenceFps = allSameCharFps
    ? state.windows[0].characterFps
    : (VALID_CHARACTER_FPS.includes(sceneFps) ? sceneFps : 60);
  rig.setCharacterFps(rigCadenceFps);

  const addedAction = timeline.actions[timeline.actions.length - 1];
  win.actionRef = addedAction ?? null;
  if (addedAction && typeof addedAction.fn === 'function') {
    const innerFn = addedAction.fn;
    addedAction.fn = (p, tEff) => {
      const curStart = Number.isFinite(addedAction.start) ? addedAction.start : win.startAt;
      const curEnd = Number.isFinite(addedAction.end) ? Math.max(curStart + 1e-6, addedAction.end) : (curStart + win.duration);
      const curDur = Math.max(1e-6, curEnd - curStart);
      const evalTime = Number.isFinite(tEff) ? tEff : (curStart + p * curDur);
      const inWindow = evalTime <= curEnd + 1e-9;
      const laterActive = state.windows.some((w) => {
        if (w === win) return false;
        const wStart = Number.isFinite(w.actionRef?.start) ? w.actionRef.start : w.startAt;
        const wEnd = Number.isFinite(w.actionRef?.end) ? w.actionRef.end : w.endAt;
        return wStart <= evalTime + 1e-9 && (w.persist || evalTime <= wEnd + 1e-9);
      });

      let effP = p;
      const relT = Math.max(0, evalTime - curStart);
      if (relT >= curDur - 1e-9) {
        effP = 1;
      } else if (effCharFps < sceneFps) {
        const qRelT = Math.min(curDur, quantizeCharacterTime(relT, effCharFps, sceneFps));
        effP = clipEaseFn(clamp(qRelT / curDur, 0, 1));
      }

      if (applyRootOffset && applySquash) {
        rig.scaleX = state.priorScaleX;
        rig.scaleY = state.priorScaleY;
      }

      innerFn(effP, tEff);

      if (inWindow || !laterActive) {
        rig.characterFps = effCharFps;
        rig.fpsStep = effCharFps;
        if (smearCfgSnapshot) {
          rig.swingSmearConfig = smearCfgSnapshot;
          rig.smearColor = smearCfgSnapshot.color;
          rig._swingSmearTimeline = timeline;
        } else if (smearDisabled) {
          rig.swingSmearConfig = null;
          rig.smearColor = null;
        } else {
          rig.swingSmearConfig = state.priorSmearConfig ? { ...state.priorSmearConfig } : null;
          rig.smearColor = state.priorSmearColor;
          rig._swingSmearTimeline = state.priorSmearTimeline;
        }
      }
    };
  }

  const sfxBefore = Array.isArray(timeline.sfxEvents) ? timeline.sfxEvents.length : 0;
  if (safeOpts.muteSfx !== true && safeOpts.sfx !== false) {
    scheduleClipSfx(clip, rig, timeline, startAt, totalDur, loopCount);
  }
  const ownedSfxEvents = Array.isArray(timeline.sfxEvents) ? timeline.sfxEvents.slice(sfxBefore) : [];

  if (addedAction) {
    Object.defineProperty(addedAction, '_shiftCharacterWindow', {
      value: (deltaSec) => {
        if (!Number.isFinite(deltaSec) || Math.abs(deltaSec) <= 1e-12) return;
        const prevWinStart = win.startAt;
        const prevWinEnd = win.endAt;
        shiftRigFootLockAndSfx(rig, ownedSfxEvents, prevWinStart, prevWinEnd, deltaSec);
        win.startAt = normZero(Math.max(0, prevWinStart + deltaSec));
        win.endAt = normZero(Math.max(win.startAt + 0.05, prevWinEnd + deltaSec));
      },
      enumerable: false,
      configurable: true,
    });
  }

  if (safeOpts.advance !== false && safeOpts.at === undefined) {
    timeline.cursor = Math.max(timeline.cursor, endAt);
  }

  recordAppliedAssetId(rig, `action/${clip.id}`);
  for (const stem of poseMap.keys()) {
    recordAppliedAssetId(rig, `pose/${stem}`);
  }

  if (safeOpts.ribbon !== undefined && safeOpts.ribbon !== null) {
    coupleRibbonToRig(
      safeOpts.ribbon,
      rig,
      timeline,
      startAt + totalDur,
      safeOpts.fps ?? timeline.fps ?? 60,
      safeOpts.bakeRibbon,
    );
  }

  return {
    action: clip,
    startAt,
    endAt,
    duration: totalDur,
    timeline,
    rig,
  };
}

function interpolateTrackSamples(sA, sB, w) {
  const outPose = {};
  for (const k of STICK_POSE_BONE_KEYS) {
    outPose[k] = normZero(lerp(sA.pose[k], sB.pose[k], w));
  }
  const squash = Math.max(0.05, lerp(sA.squash, sB.squash, w));
  const scale = computeVolumePreservingScale(squash);
  const eyeX = normZero(lerp(sA.eyeLookOffset?.x ?? 0, sB.eyeLookOffset?.x ?? 0, w));
  const eyeY = normZero(lerp(sA.eyeLookOffset?.y ?? 0, sB.eyeLookOffset?.y ?? 0, w));
  return {
    pose: outPose,
    x: normZero(lerp(sA.x, sB.x, w)),
    y: normZero(lerp(sA.y, sB.y, w)),
    squash: normZero(squash),
    scaleX: scale.scaleX,
    scaleY: scale.scaleY,
    expression: w >= 0.5 ? sB.expression : sA.expression,
    eyeLookOffset: { x: eyeX, y: eyeY },
    facing: w >= 0.5 ? sB.facing : sA.facing,
  };
}

/**
 * Sequence multiple `fremion.action/v1` clips back-to-back with smooth Hermite crossfading,
 * cumulative root translation, preserved footLock windows, and deterministic Foley SFX cues.
 */
export function sequenceCharacterActions(rig, timeline, entries, opts = {}) {
  if (!rig || typeof rig !== 'object' || typeof rig.playPoseTrack !== 'function') {
    throw new TypeError('sequenceCharacterActions requires a StickCharacterRig instance');
  }
  if (!timeline || typeof timeline !== 'object' || typeof timeline.action !== 'function' || typeof timeline.sfx !== 'function') {
    throw new TypeError('sequenceCharacterActions requires a Timeline instance');
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new RangeError('sequenceCharacterActions requires a non-empty Array of action entries');
  }
  if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('sequenceCharacterActions opts must be a plain object');
  }
  const safeOpts = opts ?? {};

  const defaultCrossfade = safeOpts.crossfadeSec ?? 0.12;
  if (typeof defaultCrossfade !== 'number' || !Number.isFinite(defaultCrossfade) || defaultCrossfade < 0) {
    throw new RangeError(`sequenceCharacterActions crossfadeSec must be finite >= 0, got ${defaultCrossfade}`);
  }
  if (safeOpts.at !== undefined) {
    if (typeof safeOpts.at !== 'number' || !Number.isFinite(safeOpts.at) || safeOpts.at < 0) {
      throw new RangeError(`sequenceCharacterActions at must be finite >= 0, got ${safeOpts.at}`);
    }
  }
  if (safeOpts.ribbon !== undefined && safeOpts.ribbon !== null) {
    if (typeof safeOpts.ribbon !== 'object' || typeof safeOpts.ribbon.bake !== 'function') {
      throw new TypeError('sequenceCharacterActions opts.ribbon must be a SpringRibbon instance');
    }
  }

  const seqStart = safeOpts.at !== undefined ? safeOpts.at : timeline.cursor;
  const baseX = Number.isFinite(rig.x) ? rig.x : 0;
  const baseY = Number.isFinite(rig.y) ? rig.y : 0;

  let curStart = seqStart;
  let cumDeltaX = 0;
  let cumDeltaY = 0;
  let carryFacing = rig.facing === -1 ? -1 : 1;

  const segments = [];
  for (let i = 0; i < entries.length; i++) {
    const rawEntry = entries[i];
    const isSpec = rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry) && Object.hasOwn(rawEntry, 'action');
    const actionOrId = isSpec ? rawEntry.action : rawEntry;
    const entryOpts = isSpec ? rawEntry : {};

    const entryLoopCount = entryOpts.loopCount ?? 1;
    const { clip, poseMap } = resolveActionAndPosesSync(actionOrId, {
      ...safeOpts,
      ...entryOpts,
    });
    const entryDur = entryOpts.duration !== undefined
      ? entryOpts.duration
      : clip.durationSec * entryLoopCount;
    if (typeof entryDur !== 'number' || !Number.isFinite(entryDur) || entryDur <= 0) {
      throw new RangeError(`sequenceCharacterActions entry[${i}] duration must be > 0, got ${entryDur}`);
    }

    const segCharFps = validateCharacterFps(entryOpts.characterFps ?? safeOpts.characterFps ?? clip.defaultFps);

    const reqCf = i === 0 ? 0 : (entryOpts.crossfadeSec ?? defaultCrossfade);
    if (typeof reqCf !== 'number' || !Number.isFinite(reqCf) || reqCf < 0) {
      throw new RangeError(`sequenceCharacterActions entry[${i}].crossfadeSec must be finite >= 0`);
    }
    const prevDur = i > 0 ? segments[i - 1].duration : 0;
    const cf = i === 0 ? 0 : Math.min(reqCf, prevDur * 0.45, entryDur * 0.45);
    const clipStart = i === 0 ? curStart : normZero(curStart - cf);
    const clipEnd = normZero(clipStart + entryDur);

    const effRootX = entryOpts.rootX !== undefined
      ? entryOpts.rootX
      : (i === 0 && safeOpts.rootX !== undefined ? safeOpts.rootX : baseX + cumDeltaX);
    const effRootY = entryOpts.rootY !== undefined
      ? entryOpts.rootY
      : (i === 0 && safeOpts.rootY !== undefined ? safeOpts.rootY : baseY + cumDeltaY);

    const expanded = expandActionData(clip, poseMap, rig, {
      loopCount: entryLoopCount,
      scaleRoot: entryOpts.scaleRoot ?? safeOpts.scaleRoot ?? 1,
      facing: entryOpts.facing ?? safeOpts.facing,
      rootX: effRootX,
      rootY: effRootY,
    });

    if (expanded.expandedKeyframes.length > 0 && expanded.expandedKeyframes[0].facing === undefined) {
      expanded.expandedKeyframes[0].facing = carryFacing;
    }
    for (const kf of expanded.expandedKeyframes) {
      if (kf.facing === 1 || kf.facing === -1) {
        carryFacing = kf.facing;
      }
    }

    const scaledFootLock = scaleFootLockWindows(clip.footLock, clipStart, entryDur, entryLoopCount);

    const rawSmearOpt = entryOpts.smear !== undefined ? entryOpts.smear : safeOpts.smear;
    let smearConfig = null;
    if (rawSmearOpt !== false && (rawSmearOpt || clip.smear)) {
      const smearPatch = rawSmearOpt && typeof rawSmearOpt === 'object' ? rawSmearOpt : {};
      const mergedSmear = { ...(clip.smear ?? {}), ...smearPatch, timeline };
      if (mergedSmear.enabled !== false && typeof rig.enableSwingSmear === 'function') {
        const prevCfg = rig.swingSmearConfig;
        const prevCol = rig.smearColor;
        const prevSmearTl = rig._swingSmearTimeline;
        try {
          rig.enableSwingSmear(mergedSmear);
          smearConfig = { ...rig.swingSmearConfig };
        } finally {
          rig.swingSmearConfig = prevCfg;
          rig.smearColor = prevCol;
          rig._swingSmearTimeline = prevSmearTl;
        }
      }
    }

    segments.push({
      clip,
      poseMap,
      startAt: clipStart,
      endAt: clipEnd,
      duration: entryDur,
      crossfadeFromPrev: cf,
      loopCount: entryLoopCount,
      expanded,
      scaledFootLock,
      muteSfx: entryOpts.muteSfx ?? safeOpts.muteSfx ?? false,
      smearConfig,
      anchor: entryOpts.anchor ?? safeOpts.anchor ?? clip.anchor ?? 'bottom',
      characterFps: segCharFps,
    });

    cumDeltaX = (effRootX - baseX) + expanded.totalDeltaX;
    cumDeltaY = (effRootY - baseY) + expanded.totalDeltaY;
    curStart = clipEnd;
  }

  const seqEnd = segments[segments.length - 1].endAt;
  const seqDur = Math.max(0.05, seqEnd - seqStart);

  const sceneFps = Number.isFinite(timeline.fps) && timeline.fps > 0 ? timeline.fps : 60;
  const allSameCharFps = segments.every((s) => s.characterFps === segments[0].characterFps);
  const rigCadenceFps = allSameCharFps
    ? segments[0].characterFps
    : (VALID_CHARACTER_FPS.includes(sceneFps) ? sceneFps : 60);
  rig.setCharacterFps(rigCadenceFps);

  const mergedFootLock = {
    left: [],
    right: [],
  };
  if (!safeOpts.replaceFootLock && rig.footLock) {
    mergedFootLock.left.push(...(rig.footLock.left ?? []));
    mergedFootLock.right.push(...(rig.footLock.right ?? []));
  }
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const minWinStart = i === 0 ? seg.startAt : seg.startAt + seg.crossfadeFromPrev * 0.5;
    const maxWinEnd = i < segments.length - 1
      ? segments[i + 1].startAt + segments[i + 1].crossfadeFromPrev * 0.5
      : seg.endAt;
    for (const side of ['left', 'right']) {
      for (const [w0, w1] of seg.scaledFootLock[side]) {
        const c0 = Math.max(w0, minWinStart);
        const c1 = Math.min(w1, maxWinEnd);
        if (c1 > c0 + 1e-6) {
          mergedFootLock[side].push([normZero(c0), normZero(c1)]);
        }
      }
    }
  }

  const initialBasePose = { ...rig.pose };
  const anyExplicitFacing = segments.some((s) => s.expanded.hasExplicitFacing);
  const anySmearConfig = segments.some((s) => s.smearConfig !== null);
  const seqAnchor = safeOpts.anchor ?? segments[0].anchor ?? 'bottom';

  timeline.registerTarget(rig);
  rig._activeTimeline = timeline;
  rig.setFootLock(mergedFootLock, { timeline });

  let seqTrackedStart = seqStart;
  let seqTrackedEnd = seqEnd;
  let seqActionRef = null;

  timeline.action(
    (p) => {
      const curStart = Number.isFinite(seqActionRef?.start) ? seqActionRef.start : seqTrackedStart;
      const curEnd = Number.isFinite(seqActionRef?.end) ? Math.max(curStart + 0.05, seqActionRef.end) : (curStart + seqDur);
      const t = curStart + p * Math.max(0.05, curEnd - curStart);

      // Determine active segment at time t (latest segment whose startAt <= t)
      let activeIdx = 0;
      for (let i = 1; i < segments.length; i++) {
        if (t >= segments[i].startAt) {
          activeIdx = i;
        } else {
          break;
        }
      }

      const curr = segments[activeIdx];
      const evalSeg = (seg, timeSec) => {
        const relT = Math.max(0, timeSec - seg.startAt);
        let u;
        if (relT >= seg.duration - 1e-9) {
          u = 1;
        } else {
          const effRelT = seg.characterFps < sceneFps
            ? Math.min(seg.duration, quantizeCharacterTime(relT, seg.characterFps, sceneFps))
            : relT;
          u = clamp(effRelT / seg.duration, 0, 1);
        }
        return evaluatePoseTrack(seg.expanded.expandedKeyframes, u, {
          interpolation: seg.clip.interpolation,
          basePose: initialBasePose,
        });
      };

      let sample;
      if (
        activeIdx > 0
        && curr.crossfadeFromPrev > 1e-6
        && t >= curr.startAt
        && t < curr.startAt + curr.crossfadeFromPrev
      ) {
        const prev = segments[activeIdx - 1];
        const relCrossT = Math.max(0, t - curr.startAt);
        const effCrossT = curr.characterFps < sceneFps
          ? Math.min(curr.crossfadeFromPrev, quantizeCharacterTime(relCrossT, curr.characterFps, sceneFps))
          : relCrossT;
        const alpha = clamp(effCrossT / curr.crossfadeFromPrev, 0, 1);
        const w = alpha * alpha * (3 - 2 * alpha); // C1 smooth Hermite blend
        const sA = evalSeg(prev, t);
        const sB = evalSeg(curr, t);
        sample = interpolateTrackSamples(sA, sB, w);
      } else {
        sample = evalSeg(curr, t);
      }

      rig.pose = sample.pose;
      rig.x = normZero(baseX + sample.x);
      rig.y = normZero(baseY + sample.y);
      rig.characterFps = curr.characterFps;
      rig.fpsStep = curr.characterFps;
      rig.setSquash(sample.squash, { anchor: curr.anchor ?? seqAnchor });
      rig.expression = sample.expression;
      if (sample.eyeLookOffset) {
        rig.eyeLookOffset = sample.eyeLookOffset;
      }
      rig.showExpression = safeOpts.showExpression !== false;
      if (anyExplicitFacing) {
        rig.facing = sample.facing;
      }
      if (anySmearConfig) {
        if (curr.smearConfig) {
          rig.swingSmearConfig = curr.smearConfig;
          rig.smearColor = curr.smearConfig.color;
          rig._swingSmearTimeline = timeline;
        } else {
          rig.swingSmearConfig = null;
          rig.smearColor = null;
        }
      }
      rig._syncJointNodes(rig._solveJoints());
    },
    {
      target: rig,
      at: seqStart,
      duration: seqDur,
      ease: 'linear',
      persist: safeOpts.persist ?? true,
      advance: false,
      label: safeOpts.label ?? 'action_sequence',
    },
  );
  seqActionRef = timeline.actions[timeline.actions.length - 1] ?? null;

  const seqSfxBefore = Array.isArray(timeline.sfxEvents) ? timeline.sfxEvents.length : 0;
  for (const seg of segments) {
    if (!seg.muteSfx && safeOpts.sfx !== false) {
      scheduleClipSfx(seg.clip, rig, timeline, seg.startAt, seg.duration, seg.loopCount);
    }
    recordAppliedAssetId(rig, `action/${seg.clip.id}`);
    for (const stem of seg.poseMap.keys()) {
      recordAppliedAssetId(rig, `pose/${stem}`);
    }
  }
  const ownedSeqSfxEvents = Array.isArray(timeline.sfxEvents) ? timeline.sfxEvents.slice(seqSfxBefore) : [];

  if (seqActionRef) {
    Object.defineProperty(seqActionRef, '_shiftCharacterWindow', {
      value: (deltaSec) => {
        if (!Number.isFinite(deltaSec) || Math.abs(deltaSec) <= 1e-12) return;
        shiftRigFootLockAndSfx(rig, ownedSeqSfxEvents, seqTrackedStart, seqTrackedEnd, deltaSec);
        for (const seg of segments) {
          seg.startAt = normZero(Math.max(0, seg.startAt + deltaSec));
          seg.endAt = normZero(Math.max(seg.startAt + 0.05, seg.endAt + deltaSec));
        }
        seqTrackedStart = normZero(Math.max(0, seqTrackedStart + deltaSec));
        seqTrackedEnd = normZero(Math.max(seqTrackedStart + 0.05, seqTrackedEnd + deltaSec));
      },
      enumerable: false,
      configurable: true,
    });
  }

  if (safeOpts.advance !== false && safeOpts.at === undefined) {
    timeline.cursor = Math.max(timeline.cursor, seqEnd);
  }

  if (safeOpts.ribbon !== undefined && safeOpts.ribbon !== null) {
    coupleRibbonToRig(
      safeOpts.ribbon,
      rig,
      timeline,
      seqEnd,
      safeOpts.fps ?? timeline.fps ?? 60,
      safeOpts.bakeRibbon,
    );
  }

  return {
    segments: segments.map((s) => ({
      action: s.clip,
      startAt: s.startAt,
      endAt: s.endAt,
      duration: s.duration,
    })),
    startAt: seqStart,
    endAt: seqEnd,
    duration: seqDur,
    timeline,
    rig,
  };
}

/**
 * Fremion Studio — Wave 12 System 4: Character Motion Sidecar Store (`W12-M7`, `ADR-061`)
 *
 * Persists `<stem>.motion.json` (`schema: 'fremion.motion/v2'`) strictly beside
 * the active scene file without touching `scene.js` or `<stem>.layout.json`,
 * plus optional personal pose library under `<workspaceRoot>/.fremion-library/poses.json`.
 *
 * Security:
 * - Reuses `src/studio/w12/path-guard.js` (cross-OS containment, `\\?\`/`\\.\`,
 *   reserved names, `win32`/`darwin` case-folding, outermost-alias canonicalization,
 *   segment `lstatSync` symlink walk, hardlink rejection, post-canonicalization validation)
 * - Reuses `parseSafeJson()` from `project-store.js`
 * - Uses `withSuppressedSidecarWrite` so `/api/motion*` writes emit zero `scene-reloaded`
 * - Serializes atomic temp-file writes on shared `queues` Map
 * - Enforces defense-in-depth `actorType === 'agent'` non-destructive guardrails
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { parseSafeJson } from './project-store.js';
import {
  ILLEGAL_SEGMENT_CHARS_RE,
  WINDOWS_RESERVED_BASENAME_RE,
  normalizePathKey as normalizeKey,
  isUnderDir,
  validateRawSegments,
  walkRejectSymlinksBelow,
  assertNoSymlinkOrHardlink as _assertNoSymlinkOrHardlink,
  resolveAuthorizedSceneDir,
} from './path-guard.js';
import {
  MOTION_SCHEMA,
  STICK_POSE_BONE_KEYS,
  STICK_IK_LIMBS,
  HARD_JOINT_LIMITS,
  createDefaultMotionSidecar,
  createDefaultCharacterEntry,
  cloneMotionSidecar,
  validateMotionSidecar,
  validateCharacterEntry,
  validateJointConstraints,
  validateMotionLayer,
  validateMotionKeyframe,
  validateMotionClip,
  validatePoseEntry,
  clampPoseToConstraints,
  mirrorPoseLR,
  buildBuiltinPoses,
  duplicateClip,
  reverseClip,
  mergeMotionPatch,
  MAX_POSES,
  assertSafeKeysDeep,
} from './sidecars/motion-sidecar.js';

export { MOTION_SCHEMA };

const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json', 'sequence.json']);
const EXTRA_FORBIDDEN_SEGMENTS = Object.freeze(['sequence.json']);
const MAX_MOTION_BYTES = 8_000_000;
const MAX_PERSONAL_POSES_BYTES = 4_000_000;

function makeError(statusCode, message) {
  const err = new Error(String(message ?? 'Motion store error').normalize('NFC'));
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

const BONE_KEY_SET = new Set(STICK_POSE_BONE_KEYS);
const SET_POSE_KEYS = new Set([
  'name', 'enabled', 'space', 'facing', 'fps', 'expression', 'lookAt', 'ikTargets',
  'stateMachine', 'retargetSource', 'behaviorIntent', 'physicsBindings',
  'pose', 'mirror', 'mirrorLR', 'enable', 'replace', 'expectedSeq',
]);
const SET_CONSTRAINTS_WRAPPER_KEYS = new Set(['jointConstraints', 'enable', 'replace', 'expectedSeq']);
const SET_CONSTRAINTS_DIRECT_KEYS = new Set([...STICK_POSE_BONE_KEYS, 'enable', 'replace', 'expectedSeq']);
const ADD_LAYER_KEYS = new Set(['rigId', 'id', 'name', 'enabled', 'mode', 'weight', 'boneGroup', 'keyframes', 'enable', 'expectedSeq']);
const UPDATE_LAYER_KEYS = new Set(['rigId', 'name', 'enabled', 'mode', 'weight', 'boneGroup', 'keyframes', 'replace', 'expectedSeq']);
const ADD_KF_KEYS = new Set(['rigId', 'layerId', 'id', 'frame', 'pose', 'expression', 'facing', 'lookAt', 'ikTargets', 'easing', 'enable', 'expectedSeq']);
const UPDATE_KF_KEYS = new Set(['rigId', 'layerId', 'frame', 'pose', 'expression', 'facing', 'lookAt', 'ikTargets', 'easing', 'expectedSeq']);
const ADD_CLIP_KEYS = new Set([
  'rigId', 'duplicateFromId', 'id', 'name', 'actionId', 'enabled', 'startFrame', 'durationFrames',
  'speed', 'trimIn', 'trimOut', 'loop', 'reverse', 'blendInFrames', 'blendOutFrames',
  'weight', 'mode', 'boneGroup', 'enable', 'expectedSeq',
]);
const UPDATE_CLIP_KEYS = new Set([
  'rigId', 'name', 'actionId', 'enabled', 'startFrame', 'durationFrames',
  'speed', 'trimIn', 'trimOut', 'loop', 'reverse', 'toggleReverse', 'blendInFrames', 'blendOutFrames',
  'weight', 'mode', 'boneGroup', 'replace', 'expectedSeq',
]);
const SAVE_POSE_KEYS = new Set(['id', 'name', 'category', 'tags', 'pose', 'expression', 'scope', 'expectedSeq']);

function assertAllowedKeys(obj, allowedSet, label) {
  if (!isPlainObject(obj)) throw makeError(400, `${label} must be a plain object`);
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (!allowedSet.has(key)) {
      throw makeError(400, `Unknown key "${key}" in ${label}`);
    }
  }
}

function assertValidBoneKeys(obj, label) {
  if (obj === undefined) return;
  if (!isPlainObject(obj)) throw makeError(400, `${label} must be a plain object`);
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (!BONE_KEY_SET.has(key)) {
      throw makeError(400, `Unknown bone key "${key}" in ${label}`);
    }
  }
}

function posesEqual(a, b) {
  const keysA = Object.keys(a || {});
  const keysB = Object.keys(b || {});
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.hasOwn(b, k) || b[k] !== a[k]) return false;
  }
  return true;
}

function objectsJsonEqual(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function normId(val) {
  return typeof val === 'string' ? val.normalize('NFC').trim() : null;
}

function assertOptionalId(val, label) {
  if (val === undefined || val === null) return null;
  if (typeof val !== 'string') {
    throw makeError(400, `${label} must be a non-empty string`);
  }
  const clean = val.normalize('NFC').trim();
  if (!clean) {
    throw makeError(400, `${label} must be a non-empty string`);
  }
  return clean;
}

function assertNoSymlinkOrHardlink(absPath, stopDir = null, label = 'motion sidecar path') {
  return _assertNoSymlinkOrHardlink(absPath, stopDir, label);
}

export function resolveMotionSidecarPath(scenePath, customRootOrRoots = null) {
  const { absScenePath, realSceneDir } = resolveAuthorizedSceneDir(scenePath, customRootOrRoots, {
    label: 'scenePath',
    extraForbiddenSegments: EXTRA_FORBIDDEN_SEGMENTS,
    requireDirExists: true,
  });

  const ext = path.extname(absScenePath);
  const stem = path.basename(absScenePath, ext);
  if (
    !stem
    || stem === '.'
    || stem === '..'
    || ILLEGAL_SEGMENT_CHARS_RE.test(stem)
    || WINDOWS_RESERVED_BASENAME_RE.test(stem)
    || FORBIDDEN_CASE_SEGMENTS.has(stem.toLowerCase())
    || stem.endsWith('.')
    || stem.endsWith(' ')
  ) {
    throw makeError(400, `Invalid scene stem "${stem}" for motion sidecar`);
  }

  const sidecarPath = path.join(realSceneDir, `${stem}.motion.json`);
  if (!isUnderDir(sidecarPath, realSceneDir)) {
    throw makeError(403, 'Resolved motion sidecar escapes scene directory');
  }
  assertNoSymlinkOrHardlink(sidecarPath, realSceneDir, 'motion sidecar path');
  return sidecarPath;
}

function allocateUniqueId(existingSet, prefix) {
  let idx = 1;
  while (existingSet.has(`${prefix}_${idx}`)) idx += 1;
  return `${prefix}_${idx}`;
}

export class MotionSidecarStore {
  constructor(opts = {}) {
    this.workspaceRoot = opts.workspaceRoot ? path.resolve(opts.workspaceRoot) : null;
    this.personalLibraryPath = opts.personalLibraryPath ? path.resolve(opts.personalLibraryPath) : null;
    this.allowedRoots = Array.isArray(opts.allowedRoots) ? opts.allowedRoots.map((r) => path.resolve(r)) : null;
    this.getAllowedRoots = typeof opts.getAllowedRoots === 'function' ? opts.getAllowedRoots : null;
    this.withSuppressedSidecarWrite = typeof opts.withSuppressedSidecarWrite === 'function' ? opts.withSuppressedSidecarWrite : null;
    this.queues = opts.queues instanceof Map ? opts.queues : new Map();
    this._tempCounter = 0;
  }

  _enqueue(key, task) {
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.queues.set(key, next);
    return next.finally(() => {
      if (this.queues.get(key) === next) {
        this.queues.delete(key);
      }
    });
  }

  _resolve(scenePath) {
    if (this.getAllowedRoots) {
      const roots = this.getAllowedRoots();
      if (Array.isArray(roots) && roots.length > 0) {
        return resolveMotionSidecarPath(scenePath, roots);
      }
    }
    if (this.allowedRoots && this.allowedRoots.length > 0) {
      return resolveMotionSidecarPath(scenePath, this.allowedRoots);
    }
    return resolveMotionSidecarPath(scenePath, this.workspaceRoot);
  }

  _resolvePersonalPosesPath(scenePath = null) {
    let baseRoot = this.workspaceRoot;
    if (!baseRoot && scenePath) {
      baseRoot = path.dirname(path.resolve(scenePath));
    }
    if (!baseRoot) {
      throw makeError(400, 'Personal pose library requires a configured workspaceRoot');
    }
    const target = this.personalLibraryPath || path.join(baseRoot, '.fremion-library', 'poses.json');
    validateRawSegments(target, 'personal pose library', { extraForbiddenSegments: EXTRA_FORBIDDEN_SEGMENTS });
    if (!this.personalLibraryPath && !isUnderDir(target, baseRoot)) {
      throw makeError(403, 'Personal pose library escapes workspace root');
    }
    const anchor = !this.personalLibraryPath ? baseRoot : (isUnderDir(target, baseRoot) ? baseRoot : null);
    walkRejectSymlinksBelow(target, anchor, 'personal pose library', { includeLeaf: true });
    return target;
  }

  async _readUnlocked(sidecarPath) {
    assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath), 'motion sidecar path');
    let raw;
    try {
      const stat = await fs.lstat(sidecarPath);
      if (stat.isSymbolicLink()) {
        throw makeError(403, 'Motion sidecar must not be a symlink');
      }
      if (!stat.isFile()) {
        throw makeError(400, 'Motion sidecar must be a regular file');
      }
      if (stat.nlink > 1) {
        throw makeError(403, 'Motion sidecar must not be a hardlink');
      }
      if (stat.size > MAX_MOTION_BYTES) {
        throw makeError(413, 'Motion sidecar exceeds maximum size');
      }
      raw = await fs.readFile(sidecarPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return createDefaultMotionSidecar(0);
      }
      throw err;
    }
    const parsed = parseSafeJson(raw, 'motion sidecar');
    return validateMotionSidecar(parsed);
  }

  async _writeAtomic(targetPath, data, { suppressWatch = true, maxBytes = MAX_MOTION_BYTES, anchorDir = null } = {}) {
    const runWrite = async () => {
      const dir = path.dirname(targetPath);
      await fs.mkdir(dir, { recursive: true });
      const checkAnchor = anchorDir || dir;
      assertNoSymlinkOrHardlink(targetPath, checkAnchor, 'motion sidecar path');
      const base = path.basename(targetPath);
      this._tempCounter += 1;
      const tmpPath = path.join(dir, `.${base}.${process.pid}.${this._tempCounter}.tmp`);
      const json = `${JSON.stringify(data, null, 2)}\n`;
      if (Buffer.byteLength(json, 'utf8') > maxBytes) {
        throw makeError(413, 'Serialized motion payload exceeds maximum size');
      }
      const fh = await fs.open(tmpPath, 'wx', 0o600);
      try {
        await fh.writeFile(json, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }
      try {
        let lastErr = null;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          assertNoSymlinkOrHardlink(targetPath, checkAnchor, 'motion sidecar path');
          try {
            await fs.rename(tmpPath, targetPath);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && attempt < 5) {
              await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
              continue;
            }
            throw err;
          }
        }
        if (lastErr) throw lastErr;
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }
    };
    if (suppressWatch && this.withSuppressedSidecarWrite) {
      await this.withSuppressedSidecarWrite(targetPath, runWrite);
    } else {
      await runWrite();
    }
  }

  _checkSeq(current, expectedSeq) {
    if (expectedSeq !== undefined && expectedSeq !== null && current.seq !== expectedSeq) {
      const err = makeError(409, `Motion conflict: expected seq ${expectedSeq}, current seq is ${current.seq}`);
      err.currentSeq = current.seq;
      throw err;
    }
  }

  async _mutate(scenePath, expectedSeq, mutator) {
    const sidecarPath = this._resolve(scenePath);
    const key = `motion:${normalizeKey(sidecarPath)}`;
    return this._enqueue(key, async () => {
      const current = await this._readUnlocked(sidecarPath);
      this._checkSeq(current, expectedSeq);
      const outcome = await mutator(current);
      const next = cloneMotionSidecar(outcome.doc);
      next.seq = current.seq + 1;
      await this._writeAtomic(sidecarPath, next, { suppressWatch: true });
      return { sidecarPath, motion: next, extra: outcome.extra || null };
    });
  }

  _ensureCharacter(doc, rigId) {
    const cleanRigId = normId(rigId);
    if (!cleanRigId) throw makeError(400, 'rigId must be a non-empty string');
    let ch = doc.characters.find((c) => c.rigId === cleanRigId || c.id === cleanRigId);
    if (!ch) {
      ch = createDefaultCharacterEntry(cleanRigId);
      doc.characters.push(ch);
    }
    return ch;
  }

  _assertAgentPoseOverwrite(oldPose, nextPose) {
    if (!oldPose || !isPlainObject(nextPose)) return;
    if (
      (nextPose.name !== undefined && nextPose.name !== oldPose.name)
      || (nextPose.category !== undefined && nextPose.category !== oldPose.category)
      || (nextPose.expression !== undefined && nextPose.expression !== oldPose.expression)
      || (nextPose.tags !== undefined && !objectsJsonEqual(nextPose.tags, oldPose.tags))
      || (nextPose.pose !== undefined && !posesEqual(nextPose.pose, oldPose.pose))
    ) {
      throw makeError(403, `Overwriting existing pose "${oldPose.id}" requires human Studio authorization`);
    }
  }

  _assertAgentConstraintsNonDestructive(oldConstraints, nextConstraints, oldCh) {
    if (!oldConstraints || !isPlainObject(nextConstraints)) return;
    for (const bone of STICK_POSE_BONE_KEYS) {
      const prev = oldConstraints[bone];
      const next = nextConstraints[bone];
      if (!prev || !isPlainObject(next)) continue;
      if (
        (next.minAngle !== undefined && next.minAngle !== prev.minAngle)
        || (next.maxAngle !== undefined && next.maxAngle !== prev.maxAngle)
        || (next.twistLimit !== undefined && next.twistLimit !== prev.twistLimit)
        || (next.rule !== undefined && next.rule !== prev.rule)
      ) {
        throw makeError(403, `Modifying joint constraint "${bone}" on "${oldCh.rigId}" requires human Studio authorization`);
      }
    }
  }

  _assertAgentKeyframeNonDestructive(oldKf, nextPatch, label, { fullReplace = false } = {}) {
    if (!oldKf || !isPlainObject(nextPatch)) return;
    if (Object.hasOwn(nextPatch, 'pose') || fullReplace) {
      const nextPose = Object.hasOwn(nextPatch, 'pose') ? nextPatch.pose : null;
      if (!isPlainObject(nextPose)) {
        if (Object.keys(oldKf.pose || {}).length > 0 || Object.hasOwn(nextPatch, 'pose')) {
          throw makeError(403, `Clearing pose on keyframe "${oldKf.id}" (${label}) requires human Studio authorization`);
        }
      } else {
        for (const bone of Object.keys(oldKf.pose || {})) {
          if (!Object.hasOwn(nextPose, bone) || nextPose[bone] !== oldKf.pose[bone]) {
            throw makeError(403, `Modifying or wiping bone "${bone}" on keyframe "${oldKf.id}" requires human Studio authorization`);
          }
        }
      }
    }
    if (oldKf.expression != null) {
      if (Object.hasOwn(nextPatch, 'expression')) {
        if (nextPatch.expression !== oldKf.expression) {
          throw makeError(403, `Modifying or clearing expression on keyframe "${oldKf.id}" requires human Studio authorization`);
        }
      } else if (fullReplace) {
        throw makeError(403, `Clearing expression on keyframe "${oldKf.id}" requires human Studio authorization`);
      }
    }
    if (oldKf.facing != null) {
      if (Object.hasOwn(nextPatch, 'facing')) {
        if (nextPatch.facing !== oldKf.facing) {
          throw makeError(403, `Modifying or clearing facing on keyframe "${oldKf.id}" requires human Studio authorization`);
        }
      } else if (fullReplace) {
        throw makeError(403, `Clearing facing on keyframe "${oldKf.id}" requires human Studio authorization`);
      }
    }
    if (oldKf.lookAt != null) {
      const hasOldLookAtData = Boolean(
        oldKf.lookAt.enabled
        || oldKf.lookAt.targetNodeId
        || oldKf.lookAt.targetX !== 0
        || oldKf.lookAt.targetY !== 0,
      );
      if (Object.hasOwn(nextPatch, 'lookAt')) {
        if (nextPatch.lookAt == null || !isPlainObject(nextPatch.lookAt)) {
          throw makeError(403, `Clearing lookAt on keyframe "${oldKf.id}" requires human Studio authorization`);
        }
        const normEnabled = nextPatch.lookAt.enabled === true;
        const normX = typeof nextPatch.lookAt.targetX === 'number' ? nextPatch.lookAt.targetX : 0;
        const normY = typeof nextPatch.lookAt.targetY === 'number' ? nextPatch.lookAt.targetY : 0;
        const normNode = typeof nextPatch.lookAt.targetNodeId === 'string'
          ? nextPatch.lookAt.targetNodeId.normalize('NFC').trim()
          : '';
        if (oldKf.lookAt.enabled && !normEnabled) {
          throw makeError(403, `Disabling lookAt on keyframe "${oldKf.id}" requires human Studio authorization`);
        }
        if (oldKf.lookAt.targetNodeId && normNode !== oldKf.lookAt.targetNodeId) {
          throw makeError(403, `Changing lookAt.targetNodeId on keyframe "${oldKf.id}" requires human Studio authorization`);
        }
        if (
          (oldKf.lookAt.enabled || oldKf.lookAt.targetX !== 0 || oldKf.lookAt.targetY !== 0)
          && (normX !== oldKf.lookAt.targetX || normY !== oldKf.lookAt.targetY)
        ) {
          throw makeError(403, `Modifying or wiping lookAt coordinates on keyframe "${oldKf.id}" requires human Studio authorization`);
        }
      } else if (fullReplace && hasOldLookAtData) {
        throw makeError(403, `Clearing lookAt on keyframe "${oldKf.id}" requires human Studio authorization`);
      }
    }
    if (oldKf.ikTargets != null) {
      const hasOldIk = STICK_IK_LIMBS.some((limb) => oldKf.ikTargets[limb] != null);
      if (Object.hasOwn(nextPatch, 'ikTargets')) {
        if (nextPatch.ikTargets == null || !isPlainObject(nextPatch.ikTargets)) {
          throw makeError(403, `Clearing ikTargets on keyframe "${oldKf.id}" requires human Studio authorization`);
        }
        for (const limb of STICK_IK_LIMBS) {
          const prevPt = oldKf.ikTargets[limb];
          if (!prevPt) continue;
          const nextPt = nextPatch.ikTargets[limb];
          if (!nextPt || !isPlainObject(nextPt) || nextPt.x !== prevPt.x || nextPt.y !== prevPt.y) {
            throw makeError(403, `Modifying or clearing ikTargets.${limb} on keyframe "${oldKf.id}" requires human Studio authorization`);
          }
        }
      } else if (fullReplace && hasOldIk) {
        throw makeError(403, `Clearing ikTargets on keyframe "${oldKf.id}" requires human Studio authorization`);
      }
    }
    if (oldKf.easing) {
      if (Object.hasOwn(nextPatch, 'easing') && nextPatch.easing !== oldKf.easing) {
        throw makeError(403, `Modifying easing on keyframe "${oldKf.id}" requires human Studio authorization`);
      }
      if (fullReplace && !Object.hasOwn(nextPatch, 'easing') && oldKf.easing !== 'power3.inOut') {
        throw makeError(403, `Resetting easing on keyframe "${oldKf.id}" requires human Studio authorization`);
      }
    }
  }

  _assertAgentLayerNonDestructive(oldLayer, nextLayer, { fullReplace = false } = {}) {
    const nextEnabled = Object.hasOwn(nextLayer, 'enabled') ? nextLayer.enabled : (fullReplace ? true : oldLayer.enabled);
    const nextMode = Object.hasOwn(nextLayer, 'mode') ? nextLayer.mode : (fullReplace ? 'override' : oldLayer.mode);
    const nextGroup = Object.hasOwn(nextLayer, 'boneGroup') ? nextLayer.boneGroup : (fullReplace ? 'all' : oldLayer.boneGroup);
    const nextWeight = Object.hasOwn(nextLayer, 'weight') ? nextLayer.weight : (fullReplace ? 1 : oldLayer.weight);
    if (oldLayer.enabled && nextEnabled === false) {
      throw makeError(403, `Disabling layer "${oldLayer.id}" requires human Studio authorization`);
    }
    if (nextMode !== oldLayer.mode) {
      throw makeError(403, `Changing mode on layer "${oldLayer.id}" requires human Studio authorization`);
    }
    if (nextGroup !== oldLayer.boneGroup) {
      throw makeError(403, `Changing boneGroup on layer "${oldLayer.id}" requires human Studio authorization`);
    }
    if (oldLayer.weight > 0 && nextWeight === 0) {
      throw makeError(403, `Zeroing weight on layer "${oldLayer.id}" requires human Studio authorization`);
    }
    if (oldLayer.keyframes.length > 0 && (Object.hasOwn(nextLayer, 'keyframes') || fullReplace) && !Array.isArray(nextLayer.keyframes)) {
      throw makeError(403, `Dropping keyframes on layer "${oldLayer.id}" requires human Studio authorization`);
    }
    if (Array.isArray(nextLayer.keyframes)) {
      const nextKfMap = new Map(nextLayer.keyframes.filter(isPlainObject).map((k) => [normId(k.id), k]));
      for (const oldKf of oldLayer.keyframes) {
        const nextKf = nextKfMap.get(oldKf.id);
        if (!nextKf) {
          throw makeError(403, `Removing keyframe "${oldKf.id}" requires human Studio authorization`);
        }
        this._assertAgentKeyframeNonDestructive(oldKf, nextKf, oldLayer.id, { fullReplace: true });
        if (nextKf.frame !== undefined && nextKf.frame !== oldKf.frame) {
          throw makeError(403, `Moving keyframe "${oldKf.id}" requires human Studio authorization`);
        }
      }
    }
  }

  _assertAgentClipNonDestructive(oldClip, nextClip, { fullReplace = false } = {}) {
    const nextEnabled = Object.hasOwn(nextClip, 'enabled') ? nextClip.enabled : (fullReplace ? true : oldClip.enabled);
    const nextMode = Object.hasOwn(nextClip, 'mode') ? nextClip.mode : (fullReplace ? 'override' : oldClip.mode);
    const nextGroup = Object.hasOwn(nextClip, 'boneGroup') ? nextClip.boneGroup : (fullReplace ? 'all' : oldClip.boneGroup);
    const nextReverse = Object.hasOwn(nextClip, 'reverse') ? nextClip.reverse : (fullReplace ? false : oldClip.reverse);
    const nextTrimIn = Object.hasOwn(nextClip, 'trimIn') ? nextClip.trimIn : (fullReplace ? 0 : oldClip.trimIn);
    const nextTrimOut = Object.hasOwn(nextClip, 'trimOut') ? nextClip.trimOut : (fullReplace ? 1 : oldClip.trimOut);
    const nextWeight = Object.hasOwn(nextClip, 'weight') ? nextClip.weight : (fullReplace ? 1 : oldClip.weight);
    if (oldClip.enabled && nextEnabled === false) {
      throw makeError(403, `Disabling clip "${oldClip.id}" requires human Studio authorization`);
    }
    if (nextClip.actionId !== undefined && nextClip.actionId !== oldClip.actionId) {
      throw makeError(403, `Changing actionId on clip "${oldClip.id}" requires human Studio authorization`);
    }
    if (nextMode !== oldClip.mode) {
      throw makeError(403, `Changing mode on clip "${oldClip.id}" requires human Studio authorization`);
    }
    if (nextGroup !== oldClip.boneGroup) {
      throw makeError(403, `Changing boneGroup on clip "${oldClip.id}" requires human Studio authorization`);
    }
    if (nextClip.toggleReverse === true || nextReverse !== oldClip.reverse) {
      throw makeError(403, `Changing reverse on clip "${oldClip.id}" requires human Studio authorization`);
    }
    if (nextTrimIn !== oldClip.trimIn) {
      throw makeError(403, `Changing trimIn on clip "${oldClip.id}" requires human Studio authorization`);
    }
    if (nextTrimOut !== oldClip.trimOut) {
      throw makeError(403, `Changing trimOut on clip "${oldClip.id}" requires human Studio authorization`);
    }
    if (oldClip.weight > 0 && nextWeight === 0) {
      throw makeError(403, `Zeroing weight on clip "${oldClip.id}" requires human Studio authorization`);
    }
  }

  _assertAgentNonDestructivePatch(current, patchPayload) {
    if (!isPlainObject(patchPayload)) return;
    if (current.enabled && patchPayload.enabled === false) {
      throw makeError(403, 'Disabling an active motion sidecar requires human Studio authorization');
    }
    if (Array.isArray(patchPayload.poses)) {
      const oldPoseMap = new Map(current.poses.map((p) => [p.id, p]));
      for (const nextPose of patchPayload.poses) {
        if (!isPlainObject(nextPose)) continue;
        const pid = normId(nextPose.id);
        const oldPose = pid ? oldPoseMap.get(pid) : null;
        if (oldPose) {
          this._assertAgentPoseOverwrite(oldPose, nextPose);
        }
      }
    }
    if (Array.isArray(patchPayload.characters)) {
      const oldCharByRig = new Map(current.characters.map((c) => [c.rigId, c]));
      for (const nextCh of patchPayload.characters) {
        if (!isPlainObject(nextCh)) continue;
        const rid = normId(nextCh.rigId) || normId(nextCh.id);
        const oldCh = rid ? oldCharByRig.get(rid) : null;
        if (!oldCh) continue;
        if (oldCh.enabled && nextCh.enabled === false) {
          throw makeError(403, `Disabling authored character "${oldCh.rigId}" requires human Studio authorization`);
        }
        if (Object.hasOwn(nextCh, 'jointConstraints')) {
          this._assertAgentConstraintsNonDestructive(oldCh.jointConstraints, nextCh.jointConstraints, oldCh);
        }
        if (oldCh.layers.length > 0 && Object.hasOwn(nextCh, 'layers') && !Array.isArray(nextCh.layers)) {
          throw makeError(403, `Dropping layers on character "${oldCh.rigId}" requires human Studio authorization`);
        }
        if (Array.isArray(nextCh.layers)) {
          const nextLayerMap = new Map(nextCh.layers.filter(isPlainObject).map((l) => [normId(l.id), l]));
          for (const oldLayer of oldCh.layers) {
            const nextLayer = nextLayerMap.get(oldLayer.id);
            if (!nextLayer) {
              throw makeError(403, `Removing layer "${oldLayer.id}" requires human Studio authorization`);
            }
            this._assertAgentLayerNonDestructive(oldLayer, nextLayer, { fullReplace: true });
          }
        }
        if (oldCh.clips.length > 0 && Object.hasOwn(nextCh, 'clips') && !Array.isArray(nextCh.clips)) {
          throw makeError(403, `Dropping clips on character "${oldCh.rigId}" requires human Studio authorization`);
        }
        if (Array.isArray(nextCh.clips)) {
          const nextClipMap = new Map(nextCh.clips.filter(isPlainObject).map((c) => [normId(c.id), c]));
          for (const oldClip of oldCh.clips) {
            const nextClip = nextClipMap.get(oldClip.id);
            if (!nextClip) {
              throw makeError(403, `Removing clip "${oldClip.id}" requires human Studio authorization`);
            }
            this._assertAgentClipNonDestructive(oldClip, nextClip, { fullReplace: true });
          }
        }
        this._assertAgentNonDestructiveSeams(oldCh, nextCh, { mergedBehavior: true });
      }
    }
  }

  _assertAgentNonDestructiveSeams(oldCh, nextPatch, { mergedBehavior = false } = {}) {
    if (!oldCh || !isPlainObject(nextPatch)) return;
    if (Object.hasOwn(nextPatch, 'stateMachine') && oldCh.stateMachine != null) {
      const nextSm = nextPatch.stateMachine;
      if (nextSm == null || !isPlainObject(nextSm)) {
        throw makeError(403, `Clearing "stateMachine" on character "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (oldCh.stateMachine.id && normId(nextSm.id) !== oldCh.stateMachine.id) {
        throw makeError(403, `Changing stateMachine.id on character "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (Array.isArray(oldCh.stateMachine.states) && oldCh.stateMachine.states.length > 0) {
        if (!Array.isArray(nextSm.states)) {
          throw makeError(403, `Dropping stateMachine.states on character "${oldCh.rigId}" requires human Studio authorization`);
        }
        const nextMap = new Map(nextSm.states.filter(isPlainObject).map((s) => [normId(s.id), s]));
        for (const st of oldCh.stateMachine.states) {
          const nextSt = nextMap.get(st.id);
          if (!nextSt) {
            throw makeError(403, `Removing stateMachine state "${st.id}" on "${oldCh.rigId}" requires human Studio authorization`);
          }
          const nextLabel = nextSt.label !== undefined ? String(nextSt.label).normalize('NFC').trim() : st.id;
          const nextClipId = nextSt.clipId !== undefined && nextSt.clipId !== null ? String(nextSt.clipId).normalize('NFC').trim() : null;
          const nextActionId = nextSt.actionId !== undefined && nextSt.actionId !== null ? String(nextSt.actionId).normalize('NFC').trim() : null;
          const nextIsInitial = nextSt.isInitial === true;
          if (
            nextLabel !== st.label
            || nextClipId !== st.clipId
            || nextActionId !== st.actionId
            || nextIsInitial !== st.isInitial
          ) {
            throw makeError(403, `Modifying stateMachine state "${st.id}" on "${oldCh.rigId}" requires human Studio authorization`);
          }
        }
      }
      if (Array.isArray(oldCh.stateMachine.transitions) && oldCh.stateMachine.transitions.length > 0) {
        if (!Array.isArray(nextSm.transitions)) {
          throw makeError(403, `Dropping stateMachine.transitions on character "${oldCh.rigId}" requires human Studio authorization`);
        }
        const nextMap = new Map(nextSm.transitions.filter(isPlainObject).map((t) => [normId(t.id), t]));
        for (const tr of oldCh.stateMachine.transitions) {
          const nextTr = nextMap.get(tr.id);
          if (!nextTr) {
            throw makeError(403, `Removing stateMachine transition "${tr.id}" on "${oldCh.rigId}" requires human Studio authorization`);
          }
          const nextFrom = normId(nextTr.from);
          const nextTo = normId(nextTr.to);
          const nextCond = nextTr.condition !== undefined ? String(nextTr.condition).normalize('NFC').trim() : '';
          const nextDur = nextTr.durationFrames !== undefined ? nextTr.durationFrames : 12;
          const nextEase = nextTr.easing !== undefined ? String(nextTr.easing).normalize('NFC').trim() : 'power3.inOut';
          if (
            nextFrom !== tr.from
            || nextTo !== tr.to
            || nextCond !== tr.condition
            || nextDur !== tr.durationFrames
            || nextEase !== tr.easing
          ) {
            throw makeError(403, `Modifying stateMachine transition "${tr.id}" on "${oldCh.rigId}" requires human Studio authorization`);
          }
        }
      }
      if (isPlainObject(oldCh.stateMachine.params) && Object.keys(oldCh.stateMachine.params).length > 0) {
        if (!isPlainObject(nextSm.params)) {
          throw makeError(403, `Dropping stateMachine.params on character "${oldCh.rigId}" requires human Studio authorization`);
        }
        for (const key of Object.keys(oldCh.stateMachine.params)) {
          if (!Object.hasOwn(nextSm.params, key)) {
            throw makeError(403, `Removing stateMachine param "${key}" on "${oldCh.rigId}" requires human Studio authorization`);
          }
          if (typeof nextSm.params[key] !== typeof oldCh.stateMachine.params[key] || nextSm.params[key] !== oldCh.stateMachine.params[key]) {
            throw makeError(403, `Modifying stateMachine param "${key}" on "${oldCh.rigId}" requires human Studio authorization`);
          }
        }
      }
    }

    if (Object.hasOwn(nextPatch, 'retargetSource') && oldCh.retargetSource != null) {
      const nextRet = nextPatch.retargetSource;
      if (nextRet == null || !isPlainObject(nextRet)) {
        throw makeError(403, `Clearing "retargetSource" on character "${oldCh.rigId}" requires human Studio authorization`);
      }
      const nextKind = nextRet.kind !== undefined ? String(nextRet.kind).normalize('NFC').trim() : 'manual';
      const nextRef = nextRet.sourceRef !== undefined ? String(nextRet.sourceRef).normalize('NFC').trim() : '';
      const nextConf = nextRet.confidenceMin !== undefined ? nextRet.confidenceMin : 0.5;
      const nextFps = nextRet.fps !== undefined ? nextRet.fps : 60;
      if (nextKind !== oldCh.retargetSource.kind) {
        throw makeError(403, `Changing retargetSource.kind on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (oldCh.retargetSource.sourceRef && nextRef !== oldCh.retargetSource.sourceRef) {
        throw makeError(403, `Changing or clearing retargetSource.sourceRef on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (nextConf !== oldCh.retargetSource.confidenceMin) {
        throw makeError(403, `Changing retargetSource.confidenceMin on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (nextFps !== oldCh.retargetSource.fps) {
        throw makeError(403, `Changing retargetSource.fps on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (isPlainObject(oldCh.retargetSource.mapping)) {
        for (const key of Object.keys(oldCh.retargetSource.mapping)) {
          if (!isPlainObject(nextRet.mapping) || nextRet.mapping[key] !== oldCh.retargetSource.mapping[key]) {
            throw makeError(403, `Modifying or removing retargetSource.mapping["${key}"] on "${oldCh.rigId}" requires human Studio authorization`);
          }
        }
      }
    }

    if (Object.hasOwn(nextPatch, 'behaviorIntent') && oldCh.behaviorIntent != null) {
      const nextBeh = nextPatch.behaviorIntent;
      if (nextBeh == null || !isPlainObject(nextBeh)) {
        throw makeError(403, `Clearing "behaviorIntent" on character "${oldCh.rigId}" requires human Studio authorization`);
      }
      const nextMood = Object.hasOwn(nextBeh, 'mood')
        ? String(nextBeh.mood ?? '').normalize('NFC').trim() || 'neutral'
        : (mergedBehavior ? oldCh.behaviorIntent.mood : 'neutral');
      const nextFocus = Object.hasOwn(nextBeh, 'focusTargetId')
        ? String(nextBeh.focusTargetId ?? '').normalize('NFC').trim()
        : (mergedBehavior ? oldCh.behaviorIntent.focusTargetId : '');
      const nextNotes = Object.hasOwn(nextBeh, 'notes')
        ? String(nextBeh.notes ?? '').normalize('NFC').trim()
        : (mergedBehavior ? oldCh.behaviorIntent.notes : '');
      const nextEnergy = Object.hasOwn(nextBeh, 'energy')
        ? nextBeh.energy
        : (mergedBehavior ? oldCh.behaviorIntent.energy : 0.5);
      if (oldCh.behaviorIntent.mood && oldCh.behaviorIntent.mood !== 'neutral' && nextMood !== oldCh.behaviorIntent.mood) {
        throw makeError(403, `Resetting or modifying behaviorIntent.mood on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (oldCh.behaviorIntent.focusTargetId && nextFocus !== oldCh.behaviorIntent.focusTargetId) {
        throw makeError(403, `Overwriting or clearing behaviorIntent.focusTargetId on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (oldCh.behaviorIntent.notes && nextNotes !== oldCh.behaviorIntent.notes) {
        throw makeError(403, `Overwriting or clearing behaviorIntent.notes on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (oldCh.behaviorIntent.energy > 0 && nextEnergy === 0) {
        throw makeError(403, `Zeroing behaviorIntent.energy on "${oldCh.rigId}" requires human Studio authorization`);
      }
      if (!mergedBehavior && !Object.hasOwn(nextBeh, 'energy') && oldCh.behaviorIntent.energy !== 0.5) {
        throw makeError(403, `Resetting behaviorIntent.energy on "${oldCh.rigId}" requires human Studio authorization`);
      }
    }

    if (Object.hasOwn(nextPatch, 'physicsBindings') && Array.isArray(oldCh.physicsBindings) && oldCh.physicsBindings.length > 0) {
      if (!Array.isArray(nextPatch.physicsBindings)) {
        throw makeError(403, `Dropping physicsBindings on character "${oldCh.rigId}" requires human Studio authorization`);
      }
      const nextMap = new Map(
        nextPatch.physicsBindings
          .filter(isPlainObject)
          .map((b) => [`${normId(b.socket)}::${normId(b.targetId)}`, b]),
      );
      for (const oldBind of oldCh.physicsBindings) {
        const key = `${normId(oldBind.socket)}::${normId(oldBind.targetId)}`;
        const nextBind = nextMap.get(key);
        if (!nextBind) {
          throw makeError(403, `Removing physics binding "${oldBind.socket} -> ${oldBind.targetId}" requires human Studio authorization`);
        }
        const nextMode = nextBind.mode !== undefined ? String(nextBind.mode).normalize('NFC').trim() : 'spring';
        const nextStiff = nextBind.stiffness !== undefined ? nextBind.stiffness : 120;
        const nextDamp = nextBind.damping !== undefined ? nextBind.damping : 12;
        const nextSeed = nextBind.seed !== undefined ? nextBind.seed : 42;
        if (nextMode !== oldBind.mode) {
          throw makeError(403, `Changing physics binding mode for "${oldBind.socket} -> ${oldBind.targetId}" requires human Studio authorization`);
        }
        if (oldBind.stiffness > 0 && nextStiff === 0) {
          throw makeError(403, `Zeroing physics binding stiffness for "${oldBind.socket} -> ${oldBind.targetId}" requires human Studio authorization`);
        }
        if (nextBind.stiffness === undefined && oldBind.stiffness !== 120) {
          throw makeError(403, `Resetting physics binding stiffness for "${oldBind.socket} -> ${oldBind.targetId}" requires human Studio authorization`);
        }
        if (oldBind.damping > 0 && nextDamp === 0) {
          throw makeError(403, `Zeroing physics binding damping for "${oldBind.socket} -> ${oldBind.targetId}" requires human Studio authorization`);
        }
        if (nextBind.damping === undefined && oldBind.damping !== 12) {
          throw makeError(403, `Resetting physics binding damping for "${oldBind.socket} -> ${oldBind.targetId}" requires human Studio authorization`);
        }
        if (nextSeed !== oldBind.seed) {
          throw makeError(403, `Changing physics binding seed for "${oldBind.socket} -> ${oldBind.targetId}" requires human Studio authorization`);
        }
      }
    }
  }

  async load(scenePath) {
    const sidecarPath = this._resolve(scenePath);
    const data = await this._readUnlocked(sidecarPath);
    return { sidecarPath, motion: cloneMotionSidecar(data) };
  }

  async save(scenePath, payload, { expectedSeq } = {}) {
    if (!isPlainObject(payload)) {
      throw makeError(400, 'Motion save payload must be a plain JSON object');
    }
    if (payload.schema !== MOTION_SCHEMA) {
      throw makeError(400, `Motion save payload must explicitly specify schema "${MOTION_SCHEMA}"`);
    }
    if (!Array.isArray(payload.characters) || payload.characters.length === 0) {
      throw makeError(400, 'Motion save payload must include a non-empty characters[] array (use DELETE reset to clear)');
    }
    return this._mutate(scenePath, expectedSeq, (current) => ({
      doc: validateMotionSidecar({ ...payload, seq: current.seq }),
    }));
  }

  async patch(scenePath, patchPayload, { expectedSeq, actorType = 'human' } = {}) {
    return this._mutate(scenePath, expectedSeq, (current) => {
      if (isPlainObject(patchPayload) && patchPayload.replace === true && actorType === 'agent') {
        throw makeError(403, 'Replacing motion tracks via replace:true requires human Studio authorization');
      }
      if (actorType === 'agent') {
        this._assertAgentNonDestructivePatch(current, patchPayload);
      }
      const next = mergeMotionPatch(current, patchPayload);
      return { doc: next };
    });
  }

  async reset(scenePath, { expectedSeq } = {}) {
    return this._mutate(scenePath, expectedSeq, (current) => ({
      doc: createDefaultMotionSidecar(current.seq),
    }));
  }

  async setCharacterPose(scenePath, rigId, body = {}, { expectedSeq, actorType = 'human' } = {}) {
    if (!isPlainObject(body)) {
      throw makeError(400, 'Pose payload must be a plain object');
    }
    assertSafeKeysDeep(body, 'setCharacterPose');
    assertAllowedKeys(body, SET_POSE_KEYS, 'setCharacterPose');
    assertValidBoneKeys(body.pose, 'setCharacterPose.pose');
    if (actorType === 'agent' && body.replace === true) {
      throw makeError(403, 'Replacing character state via replace:true requires human Studio authorization');
    }
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const ch = this._ensureCharacter(doc, rigId);
      if (actorType === 'agent' && ch.enabled && body.enabled === false) {
        throw makeError(403, `Disabling authored character "${ch.rigId}" requires human Studio authorization`);
      }
      if (actorType === 'agent') {
        this._assertAgentNonDestructiveSeams(ch, body);
      }

      const incomingPose = isPlainObject(body.pose) ? body.pose : {};
      let mergedPose = { ...ch.basePose };
      for (const bone of STICK_POSE_BONE_KEYS) {
        if (Object.hasOwn(incomingPose, bone) && incomingPose[bone] !== undefined) {
          mergedPose[bone] = incomingPose[bone];
        }
      }
      if (body.mirror === true || body.mirrorLR === true) {
        mergedPose = mirrorPoseLR(mergedPose);
      }
      const clampedPose = clampPoseToConstraints(mergedPose, ch.jointConstraints, { fillDefaults: true });

      const updated = validateCharacterEntry({
        ...ch,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.space !== undefined ? { space: body.space } : {}),
        ...(body.facing !== undefined ? { facing: body.facing } : {}),
        ...(body.fps !== undefined ? { fps: body.fps } : {}),
        ...(body.expression !== undefined ? { expression: body.expression } : {}),
        ...(body.lookAt !== undefined ? { lookAt: body.lookAt } : {}),
        ...(body.ikTargets !== undefined ? { ikTargets: body.ikTargets } : {}),
        ...(body.stateMachine !== undefined ? { stateMachine: body.stateMachine } : {}),
        ...(body.retargetSource !== undefined ? { retargetSource: body.retargetSource } : {}),
        ...(body.behaviorIntent !== undefined ? { behaviorIntent: body.behaviorIntent } : {}),
        ...(body.physicsBindings !== undefined ? { physicsBindings: body.physicsBindings } : {}),
        basePose: clampedPose,
      });

      const idx = doc.characters.findIndex((c) => c.rigId === ch.rigId);
      doc.characters[idx] = updated;
      if (body.enable !== false) doc.enabled = true;
      return { doc, extra: { character: updated } };
    });
  }

  async setCharacterConstraints(scenePath, rigId, body = {}, { expectedSeq, actorType = 'human' } = {}) {
    if (!isPlainObject(body)) {
      throw makeError(400, 'Constraints payload must be a plain object');
    }
    assertSafeKeysDeep(body, 'setCharacterConstraints');
    const usesWrapper = Object.hasOwn(body, 'jointConstraints');
    if (usesWrapper) {
      assertAllowedKeys(body, SET_CONSTRAINTS_WRAPPER_KEYS, 'setCharacterConstraints');
      assertValidBoneKeys(body.jointConstraints, 'setCharacterConstraints.jointConstraints');
    } else {
      assertAllowedKeys(body, SET_CONSTRAINTS_DIRECT_KEYS, 'setCharacterConstraints');
    }
    if (actorType === 'agent' && body.replace === true) {
      throw makeError(403, 'Replacing constraints via replace:true requires human Studio authorization');
    }
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const cleanRigId = normId(rigId);
      const existed = doc.characters.some((c) => c.rigId === cleanRigId || c.id === cleanRigId);
      const ch = this._ensureCharacter(doc, rigId);
      const rawConstraints = usesWrapper ? body.jointConstraints : body;
      if (usesWrapper && !isPlainObject(rawConstraints)) {
        throw makeError(400, 'setCharacterConstraints.jointConstraints must be a plain object');
      }
      const mergedRaw = { ...ch.jointConstraints };
      for (const bone of STICK_POSE_BONE_KEYS) {
        if (Object.hasOwn(rawConstraints, bone) && rawConstraints[bone] !== undefined) {
          if (!isPlainObject(rawConstraints[bone])) {
            throw makeError(400, `Constraint for bone "${bone}" must be a plain object`);
          }
          mergedRaw[bone] = { ...ch.jointConstraints[bone], ...rawConstraints[bone] };
        }
      }
      const nextConstraints = validateJointConstraints(mergedRaw, 'jointConstraints');
      const nextBasePose = clampPoseToConstraints(ch.basePose, nextConstraints, { fillDefaults: true });
      const nextLayers = ch.layers.map((layer) => ({
        ...layer,
        keyframes: layer.keyframes.map((kf) => ({
          ...kf,
          pose: clampPoseToConstraints(kf.pose, nextConstraints, { fillDefaults: false }),
        })),
      }));
      if (actorType === 'agent' && existed) {
        this._assertAgentConstraintsNonDestructive(ch.jointConstraints, nextConstraints, ch);
        if (!posesEqual(ch.basePose, nextBasePose)) {
          throw makeError(403, `Constraints would destructively clamp basePose on "${ch.rigId}"`);
        }
        for (let i = 0; i < ch.layers.length; i += 1) {
          for (let j = 0; j < ch.layers[i].keyframes.length; j += 1) {
            if (!posesEqual(ch.layers[i].keyframes[j].pose, nextLayers[i].keyframes[j].pose)) {
              throw makeError(403, `Constraints would destructively clamp keyframe "${ch.layers[i].keyframes[j].id}" on "${ch.rigId}"`);
            }
          }
        }
      }
      const updated = validateCharacterEntry({
        ...ch,
        jointConstraints: nextConstraints,
        basePose: nextBasePose,
        layers: nextLayers,
      });
      const idx = doc.characters.findIndex((c) => c.rigId === ch.rigId);
      doc.characters[idx] = updated;
      if (body.enable !== false) doc.enabled = true;
      return { doc, extra: { character: updated } };
    });
  }

  async addLayer(scenePath, body = {}, { expectedSeq } = {}) {
    if (!isPlainObject(body)) throw makeError(400, 'Layer body must be a plain object');
    assertSafeKeysDeep(body, 'addLayer');
    assertAllowedKeys(body, ADD_LAYER_KEYS, 'addLayer');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const ch = this._ensureCharacter(doc, body.rigId);
      const existingIds = new Set(ch.layers.map((l) => l.id));
      const id = body.id || allocateUniqueId(existingIds, 'layer');
      const layer = validateMotionLayer({
        id,
        name: body.name || `Layer ${ch.layers.length + 1}`,
        enabled: body.enabled ?? true,
        mode: body.mode ?? 'override',
        weight: body.weight ?? 1,
        boneGroup: body.boneGroup ?? 'all',
        keyframes: body.keyframes ?? [],
      });
      if (existingIds.has(layer.id)) {
        throw makeError(400, `Duplicate layer id "${layer.id}"`);
      }
      ch.layers.push(layer);
      if (body.enable !== false) doc.enabled = true;
      return { doc, extra: { layer, rigId: ch.rigId } };
    });
  }

  async updateLayer(scenePath, layerId, patch = {}, { expectedSeq, actorType = 'human' } = {}) {
    if (!isPlainObject(patch)) throw makeError(400, 'Layer patch must be a plain object');
    assertSafeKeysDeep(patch, 'updateLayer');
    assertAllowedKeys(patch, UPDATE_LAYER_KEYS, 'updateLayer');
    const cleanRig = assertOptionalId(patch.rigId, 'updateLayer.rigId');
    if (actorType === 'agent' && patch.replace === true) {
      throw makeError(403, 'Replacing layer keyframes requires human Studio authorization');
    }
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const matches = [];
      for (const ch of doc.characters) {
        if (cleanRig && ch.rigId !== cleanRig && ch.id !== cleanRig) continue;
        const found = ch.layers.findIndex((l) => l.id === layerId);
        if (found !== -1) matches.push({ ch, layerIdx: found });
      }
      if (matches.length === 0) throw makeError(404, `Layer "${layerId}" not found`);
      if (matches.length > 1) {
        throw makeError(409, `Ambiguous layer id "${layerId}" matches multiple rigs; specify rigId`);
      }
      const { ch: ownerChar, layerIdx } = matches[0];
      const prev = ownerChar.layers[layerIdx];
      if (actorType === 'agent') {
        this._assertAgentLayerNonDestructive(prev, patch);
      }
      const next = validateMotionLayer({
        ...prev,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
        ...(patch.weight !== undefined ? { weight: patch.weight } : {}),
        ...(patch.boneGroup !== undefined ? { boneGroup: patch.boneGroup } : {}),
        ...(patch.keyframes !== undefined ? { keyframes: patch.keyframes } : {}),
      });
      ownerChar.layers[layerIdx] = next;
      return { doc, extra: { layer: next, rigId: ownerChar.rigId } };
    });
  }

  async deleteLayer(scenePath, layerId, { rigId = null, expectedSeq } = {}) {
    const cleanRig = assertOptionalId(rigId, 'deleteLayer.rigId');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const matches = [];
      for (const ch of doc.characters) {
        if (cleanRig && ch.rigId !== cleanRig && ch.id !== cleanRig) continue;
        const idx = ch.layers.findIndex((l) => l.id === layerId);
        if (idx !== -1) matches.push({ ch, idx });
      }
      if (matches.length === 0) throw makeError(404, `Layer "${layerId}" not found`);
      if (matches.length > 1) {
        throw makeError(409, `Ambiguous layer id "${layerId}" matches multiple rigs; specify rigId`);
      }
      const { ch, idx } = matches[0];
      ch.layers.splice(idx, 1);
      return { doc, extra: { deletedLayerId: layerId, rigId: ch.rigId } };
    });
  }

  async addKeyframe(scenePath, body = {}, { expectedSeq } = {}) {
    if (!isPlainObject(body)) throw makeError(400, 'Keyframe body must be a plain object');
    assertSafeKeysDeep(body, 'addKeyframe');
    assertAllowedKeys(body, ADD_KF_KEYS, 'addKeyframe');
    assertValidBoneKeys(body.pose, 'addKeyframe.pose');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const targetRigId = body.rigId || doc.characters[0]?.rigId;
      if (!targetRigId) throw makeError(400, 'rigId is required when no character exists yet');
      const ch = this._ensureCharacter(doc, targetRigId);

      let layer;
      if (body.layerId) {
        layer = ch.layers.find((l) => l.id === body.layerId);
        if (!layer) throw makeError(404, `Layer "${body.layerId}" not found on rig "${ch.rigId}"`);
      } else {
        layer = ch.layers[0];
        if (!layer) {
          layer = validateMotionLayer({
            id: 'layer_base',
            name: 'Base Motion',
            enabled: true,
            mode: 'override',
            weight: 1,
            boneGroup: 'all',
            keyframes: [],
          });
          ch.layers.push(layer);
        }
      }

      const existingIds = new Set(layer.keyframes.map((k) => k.id));
      const id = body.id || allocateUniqueId(existingIds, 'mkf');
      const rawPose = isPlainObject(body.pose) ? body.pose : {};
      const clampedPose = clampPoseToConstraints(rawPose, ch.jointConstraints, { fillDefaults: false });
      const kf = validateMotionKeyframe({
        id,
        frame: body.frame ?? 0,
        pose: clampedPose,
        expression: body.expression ?? null,
        facing: body.facing ?? null,
        lookAt: body.lookAt ?? null,
        ikTargets: body.ikTargets ?? null,
        easing: body.easing ?? 'power3.inOut',
      });
      if (layer.keyframes.some((existing) => existing.frame === kf.frame)) {
        throw makeError(400, `Duplicate keyframe frame ${kf.frame} in layer "${layer.id}"`);
      }
      if (existingIds.has(kf.id)) {
        throw makeError(400, `Duplicate keyframe id "${kf.id}" in layer "${layer.id}"`);
      }
      layer.keyframes.push(kf);
      layer.keyframes.sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
      if (body.enable !== false) doc.enabled = true;
      return { doc, extra: { keyframe: kf, layerId: layer.id, rigId: ch.rigId } };
    });
  }

  async updateKeyframe(scenePath, kfId, patch = {}, { expectedSeq, actorType = 'human' } = {}) {
    if (!isPlainObject(patch)) throw makeError(400, 'Keyframe patch must be a plain object');
    assertSafeKeysDeep(patch, 'updateKeyframe');
    assertAllowedKeys(patch, UPDATE_KF_KEYS, 'updateKeyframe');
    assertValidBoneKeys(patch.pose, 'updateKeyframe.pose');
    const cleanRig = assertOptionalId(patch.rigId, 'updateKeyframe.rigId');
    const cleanLayer = assertOptionalId(patch.layerId, 'updateKeyframe.layerId');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const matches = [];
      for (const ch of doc.characters) {
        if (cleanRig && ch.rigId !== cleanRig && ch.id !== cleanRig) continue;
        for (const l of ch.layers) {
          if (cleanLayer && l.id !== cleanLayer) continue;
          const idx = l.keyframes.findIndex((k) => k.id === kfId);
          if (idx !== -1) matches.push({ ch, l, kfIdx: idx });
        }
      }
      if (matches.length === 0) {
        throw makeError(404, `Keyframe "${kfId}" not found`);
      }
      if (matches.length > 1) {
        throw makeError(409, `Ambiguous keyframe id "${kfId}" matches multiple rigs or layers; specify rigId and layerId`);
      }
      const { ch: ownerChar, l: ownerLayer, kfIdx } = matches[0];
      const prev = ownerLayer.keyframes[kfIdx];
      const nextPose = patch.pose !== undefined
        ? clampPoseToConstraints(patch.pose, ownerChar.jointConstraints, { fillDefaults: false })
        : prev.pose;
      if (actorType === 'agent') {
        const checkPatch = { ...patch };
        if (patch.pose !== undefined) checkPatch.pose = nextPose;
        this._assertAgentKeyframeNonDestructive(prev, checkPatch, ownerLayer.id);
      }
      const next = validateMotionKeyframe({
        ...prev,
        ...(patch.frame !== undefined ? { frame: patch.frame } : {}),
        pose: nextPose,
        ...(patch.expression !== undefined ? { expression: patch.expression } : {}),
        ...(patch.facing !== undefined ? { facing: patch.facing } : {}),
        ...(patch.lookAt !== undefined ? { lookAt: patch.lookAt } : {}),
        ...(patch.ikTargets !== undefined ? { ikTargets: patch.ikTargets } : {}),
        ...(patch.easing !== undefined ? { easing: patch.easing } : {}),
      });
      if (ownerLayer.keyframes.some((other, i) => i !== kfIdx && other.frame === next.frame)) {
        throw makeError(400, `Duplicate keyframe frame ${next.frame} in layer "${ownerLayer.id}"`);
      }
      ownerLayer.keyframes[kfIdx] = next;
      ownerLayer.keyframes.sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
      return { doc, extra: { keyframe: next, layerId: ownerLayer.id, rigId: ownerChar.rigId } };
    });
  }

  async deleteKeyframe(scenePath, kfId, { rigId = null, layerId = null, expectedSeq } = {}) {
    const cleanRig = assertOptionalId(rigId, 'deleteKeyframe.rigId');
    const cleanLayer = assertOptionalId(layerId, 'deleteKeyframe.layerId');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const matches = [];
      for (const ch of doc.characters) {
        if (cleanRig && ch.rigId !== cleanRig && ch.id !== cleanRig) continue;
        for (const l of ch.layers) {
          if (cleanLayer && l.id !== cleanLayer) continue;
          const idx = l.keyframes.findIndex((k) => k.id === kfId);
          if (idx !== -1) matches.push({ ch, l, idx });
        }
      }
      if (matches.length === 0) throw makeError(404, `Keyframe "${kfId}" not found`);
      if (matches.length > 1) {
        throw makeError(409, `Ambiguous keyframe id "${kfId}" matches multiple rigs or layers; specify rigId and layerId`);
      }
      const { ch, l, idx } = matches[0];
      l.keyframes.splice(idx, 1);
      return { doc, extra: { deletedKeyframeId: kfId, layerId: l.id, rigId: ch.rigId } };
    });
  }

  async addClip(scenePath, body = {}, { expectedSeq } = {}) {
    if (!isPlainObject(body)) throw makeError(400, 'Clip body must be a plain object');
    assertSafeKeysDeep(body, 'addClip');
    assertAllowedKeys(body, ADD_CLIP_KEYS, 'addClip');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const targetRigId = body.rigId || doc.characters[0]?.rigId;
      if (!targetRigId) throw makeError(400, 'rigId is required when no character exists yet');
      const ch = this._ensureCharacter(doc, targetRigId);
      const existingIds = new Set(ch.clips.map((c) => c.id));
      let clip;
      if (body.duplicateFromId) {
        const src = ch.clips.find((c) => c.id === body.duplicateFromId);
        if (!src) throw makeError(404, `Source clip "${body.duplicateFromId}" not found`);
        const nextId = body.id || allocateUniqueId(existingIds, 'clip');
        clip = duplicateClip(src, {
          id: nextId,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.startFrame !== undefined ? { startFrame: body.startFrame } : {}),
        });
      } else {
        const id = body.id || allocateUniqueId(existingIds, 'clip');
        clip = validateMotionClip({
          id,
          ...(body.name !== undefined ? { name: body.name } : {}),
          actionId: body.actionId || 'walk',
          enabled: body.enabled ?? true,
          startFrame: body.startFrame ?? 0,
          ...(body.durationFrames !== undefined ? { durationFrames: body.durationFrames } : {}),
          speed: body.speed ?? 1,
          trimIn: body.trimIn ?? 0,
          trimOut: body.trimOut ?? 1,
          loop: body.loop ?? false,
          reverse: body.reverse ?? false,
          blendInFrames: body.blendInFrames ?? 6,
          blendOutFrames: body.blendOutFrames ?? 6,
          weight: body.weight ?? 1,
          mode: body.mode ?? 'override',
          boneGroup: body.boneGroup ?? 'all',
        });
      }
      if (existingIds.has(clip.id)) {
        throw makeError(400, `Duplicate clip id "${clip.id}"`);
      }
      ch.clips.push(clip);
      ch.clips.sort((a, b) => (a.startFrame - b.startFrame) || a.id.localeCompare(b.id));
      if (body.enable !== false) doc.enabled = true;
      return { doc, extra: { clip, rigId: ch.rigId } };
    });
  }

  async updateClip(scenePath, clipId, patch = {}, { expectedSeq, actorType = 'human' } = {}) {
    if (!isPlainObject(patch)) throw makeError(400, 'Clip patch must be a plain object');
    assertSafeKeysDeep(patch, 'updateClip');
    assertAllowedKeys(patch, UPDATE_CLIP_KEYS, 'updateClip');
    const cleanRig = assertOptionalId(patch.rigId, 'updateClip.rigId');
    if (actorType === 'agent' && patch.replace === true) {
      throw makeError(403, 'Replacing clip requires human Studio authorization');
    }
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const matches = [];
      for (const ch of doc.characters) {
        if (cleanRig && ch.rigId !== cleanRig && ch.id !== cleanRig) continue;
        const found = ch.clips.findIndex((c) => c.id === clipId);
        if (found !== -1) matches.push({ ch, clipIdx: found });
      }
      if (matches.length === 0) throw makeError(404, `Clip "${clipId}" not found`);
      if (matches.length > 1) {
        throw makeError(409, `Ambiguous clip id "${clipId}" matches multiple rigs; specify rigId`);
      }
      const { ch: ownerChar, clipIdx } = matches[0];
      const prev = ownerChar.clips[clipIdx];
      if (actorType === 'agent') {
        this._assertAgentClipNonDestructive(prev, patch);
      }
      let next = prev;
      if (patch.toggleReverse === true) {
        next = reverseClip(next);
      }
      next = validateMotionClip({
        ...next,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.actionId !== undefined ? { actionId: patch.actionId } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.startFrame !== undefined ? { startFrame: patch.startFrame } : {}),
        ...(patch.durationFrames !== undefined ? { durationFrames: patch.durationFrames } : {}),
        ...(patch.speed !== undefined ? { speed: patch.speed } : {}),
        ...(patch.trimIn !== undefined ? { trimIn: patch.trimIn } : {}),
        ...(patch.trimOut !== undefined ? { trimOut: patch.trimOut } : {}),
        ...(patch.loop !== undefined ? { loop: patch.loop } : {}),
        ...(patch.reverse !== undefined ? { reverse: patch.reverse } : {}),
        ...(patch.blendInFrames !== undefined ? { blendInFrames: patch.blendInFrames } : {}),
        ...(patch.blendOutFrames !== undefined ? { blendOutFrames: patch.blendOutFrames } : {}),
        ...(patch.weight !== undefined ? { weight: patch.weight } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
        ...(patch.boneGroup !== undefined ? { boneGroup: patch.boneGroup } : {}),
      });
      ownerChar.clips[clipIdx] = next;
      ownerChar.clips.sort((a, b) => (a.startFrame - b.startFrame) || a.id.localeCompare(b.id));
      return { doc, extra: { clip: next, rigId: ownerChar.rigId } };
    });
  }

  async deleteClip(scenePath, clipId, { rigId = null, expectedSeq } = {}) {
    const cleanRig = assertOptionalId(rigId, 'deleteClip.rigId');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const matches = [];
      for (const ch of doc.characters) {
        if (cleanRig && ch.rigId !== cleanRig && ch.id !== cleanRig) continue;
        const idx = ch.clips.findIndex((c) => c.id === clipId);
        if (idx !== -1) matches.push({ ch, idx });
      }
      if (matches.length === 0) throw makeError(404, `Clip "${clipId}" not found`);
      if (matches.length > 1) {
        throw makeError(409, `Ambiguous clip id "${clipId}" matches multiple rigs; specify rigId`);
      }
      const { ch, idx } = matches[0];
      ch.clips.splice(idx, 1);
      return { doc, extra: { deletedClipId: clipId, rigId: ch.rigId } };
    });
  }

  _normalizePoseScope(rawScope) {
    if (rawScope === undefined || rawScope === null || rawScope === '') return 'project';
    if (rawScope === 'project' || rawScope === 'personal') return rawScope;
    throw makeError(400, `Invalid pose scope "${String(rawScope)}"; expected "project" or "personal"`);
  }

  async _readPersonalPosesUnlocked(personalPath) {
    let raw;
    try {
      const stat = await fs.lstat(personalPath);
      if (stat.isSymbolicLink()) throw makeError(403, 'Personal pose library must not be a symlink');
      if (!stat.isFile()) throw makeError(400, 'Personal pose library must be a regular file');
      if (stat.nlink > 1) throw makeError(403, 'Personal pose library must not be a hardlink');
      if (stat.size > MAX_PERSONAL_POSES_BYTES) throw makeError(413, 'Personal pose library exceeds maximum size');
      raw = await fs.readFile(personalPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
    const parsed = parseSafeJson(raw, 'personal pose library');
    assertSafeKeysDeep(parsed, 'personal pose library');
    if (!isPlainObject(parsed) || !Array.isArray(parsed.poses)) {
      throw makeError(400, 'Personal pose library must contain { schema, poses[] }');
    }
    for (const k of Object.getOwnPropertyNames(parsed)) {
      if (k !== 'schema' && k !== 'poses') {
        throw makeError(400, `Unknown key "${k}" in personal pose library`);
      }
    }
    if (parsed.schema !== undefined && parsed.schema !== 'fremion.pose-library/v1') {
      throw makeError(400, `Unsupported personal pose library schema "${parsed.schema}"`);
    }
    if (parsed.poses.length > MAX_POSES) {
      throw makeError(400, `Personal pose library exceeds max ${MAX_POSES} poses`);
    }
    return parsed.poses.map((p, i) => validatePoseEntry(p, `personal.poses[${i}]`));
  }

  async listPoses(scenePath) {
    const { motion } = await this.load(scenePath);
    let personal = [];
    try {
      const personalPath = this._resolvePersonalPosesPath(scenePath);
      personal = await this._readPersonalPosesUnlocked(personalPath);
    } catch (err) {
      if (err?.statusCode === 403 || err?.statusCode === 400) throw err;
      personal = [];
    }
    return {
      builtin: buildBuiltinPoses(),
      project: motion.poses.map((p) => ({ ...p, pose: { ...p.pose }, tags: [...p.tags] })),
      personal,
    };
  }

  async savePose(scenePath, body = {}, { expectedSeq, actorType = 'human' } = {}) {
    this._resolve(scenePath);
    if (!isPlainObject(body)) throw makeError(400, 'Pose body must be a plain object');
    assertSafeKeysDeep(body, 'savePose');
    assertAllowedKeys(body, SAVE_POSE_KEYS, 'savePose');
    assertValidBoneKeys(body.pose, 'savePose.pose');
    const clampedPose = body.pose !== undefined
      ? clampPoseToConstraints(body.pose, HARD_JOINT_LIMITS, { fillDefaults: true })
      : undefined;
    const scope = this._normalizePoseScope(body.scope);
    if (scope === 'personal') {
      const personalPath = this._resolvePersonalPosesPath(scenePath);
      const anchorDir = !this.personalLibraryPath && this.workspaceRoot ? this.workspaceRoot : path.dirname(personalPath);
      const key = `personal-poses:${normalizeKey(personalPath)}`;
      return this._enqueue(key, async () => {
        const list = await this._readPersonalPosesUnlocked(personalPath);
        const existingIds = new Set(list.map((p) => p.id));
        const id = body.id || allocateUniqueId(existingIds, 'pose');
        const entry = validatePoseEntry({
          id,
          name: body.name || id,
          category: body.category || 'Personal',
          tags: body.tags || [],
          pose: clampedPose,
          expression: body.expression || 'neutral',
          source: 'personal',
        });
        const idx = list.findIndex((p) => p.id === entry.id);
        if (idx !== -1) {
          if (actorType === 'agent') {
            throw makeError(403, `Overwriting existing personal pose "${entry.id}" requires human Studio authorization`);
          }
          list[idx] = entry;
        } else {
          if (list.length >= MAX_POSES) {
            throw makeError(400, `Personal pose library exceeds max ${MAX_POSES} poses`);
          }
          list.push(entry);
        }
        await this._writeAtomic(personalPath, { schema: 'fremion.pose-library/v1', poses: list }, {
          suppressWatch: false,
          maxBytes: MAX_PERSONAL_POSES_BYTES,
          anchorDir,
        });
        const { motion } = await this.load(scenePath);
        return { motion, extra: { pose: entry, scope: 'personal' } };
      });
    }

    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const existingIds = new Set(doc.poses.map((p) => p.id));
      const id = body.id || allocateUniqueId(existingIds, 'pose');
      const entry = validatePoseEntry({
        id,
        name: body.name || id,
        category: body.category || 'Project',
        tags: body.tags || [],
        pose: clampedPose,
        expression: body.expression || 'neutral',
        source: 'project',
      });
      const idx = doc.poses.findIndex((p) => p.id === entry.id);
      if (idx !== -1) {
        if (actorType === 'agent') {
          throw makeError(403, `Overwriting existing project pose "${entry.id}" requires human Studio authorization`);
        }
        doc.poses[idx] = entry;
      } else {
        doc.poses.push(entry);
      }
      return { doc, extra: { pose: entry, scope: 'project' } };
    });
  }

  async deletePose(scenePath, poseId, { scope = 'project', expectedSeq } = {}) {
    this._resolve(scenePath);
    const validScope = this._normalizePoseScope(scope);
    if (validScope === 'personal') {
      const personalPath = this._resolvePersonalPosesPath(scenePath);
      const anchorDir = !this.personalLibraryPath && this.workspaceRoot ? this.workspaceRoot : path.dirname(personalPath);
      const key = `personal-poses:${normalizeKey(personalPath)}`;
      return this._enqueue(key, async () => {
        const list = await this._readPersonalPosesUnlocked(personalPath);
        const idx = list.findIndex((p) => p.id === poseId);
        if (idx === -1) throw makeError(404, `Personal pose "${poseId}" not found`);
        list.splice(idx, 1);
        await this._writeAtomic(personalPath, { schema: 'fremion.pose-library/v1', poses: list }, {
          suppressWatch: false,
          maxBytes: MAX_PERSONAL_POSES_BYTES,
          anchorDir,
        });
        const { motion } = await this.load(scenePath);
        return { motion, extra: { deletedPoseId: poseId, scope: 'personal' } };
      });
    }

    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneMotionSidecar(current);
      const idx = doc.poses.findIndex((p) => p.id === poseId);
      if (idx === -1) throw makeError(404, `Pose "${poseId}" not found`);
      doc.poses.splice(idx, 1);
      return { doc, extra: { deletedPoseId: poseId, scope: 'project' } };
    });
  }
}

export default MotionSidecarStore;

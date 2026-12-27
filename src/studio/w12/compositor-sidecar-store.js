/**
 * Fremion Studio — Wave 13 Compositor Sidecar Store (`W13-M8` / `ADR-074`)
 *
 * Persists `<stem>.compositor.json` (`schema: 'fremion.compositor/v1'`) strictly beside
 * the active scene file using atomic temp+rename writes, `withSuppressedSidecarWrite`,
 * symlink/hardlink rejection, and optimistic concurrency (`seq`).
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { parseSafeJson } from './project-store.js';
import {
  ILLEGAL_SEGMENT_CHARS_RE,
  WINDOWS_RESERVED_BASENAME_RE,
  normalizePathKey as normalizeKey,
  isUnderDir,
  assertNoSymlinkOrHardlink as _assertNoSymlinkOrHardlink,
  resolveAuthorizedSceneDir,
} from './path-guard.js';
import {
  COMPOSITOR_SCHEMA,
  createDefaultCompositorSidecar,
  cloneCompositorSidecar,
  validateCompositorSidecar,
  mergeCompositorPatch,
} from './sidecars/compositor-sidecar.js';

export { COMPOSITOR_SCHEMA };

const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json', 'sequence.json']);
const EXTRA_FORBIDDEN_SEGMENTS = Object.freeze(['sequence.json']);
const MAX_COMPOSITOR_BYTES = 4_000_000;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function makeError(statusCode, message) {
  const err = new Error(String(message ?? 'Compositor store error').normalize('NFC'));
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function canonicalEqual(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return normZero(a) === normZero(b);
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!canonicalEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i];
    if (!Object.hasOwn(b, k) || !canonicalEqual(a[k], b[k])) return false;
  }
  return true;
}

function assertNoAccessorsOrNonEnumDeep(val, label, seen = new WeakSet(), depth = 0) {
  if (depth > 64) {
    throw makeError(400, `${label} exceeds maximum nesting depth (64)`);
  }
  if (!val || typeof val !== 'object') return;
  if (seen.has(val)) {
    throw makeError(400, `Circular reference detected in ${label}`);
  }
  seen.add(val);
  try {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      throw makeError(400, `${label} must not contain Symbol keys`);
    }
    if (Array.isArray(val)) {
      for (const key of Object.getOwnPropertyNames(val)) {
        if (key === 'length') continue;
        const desc = Object.getOwnPropertyDescriptor(val, key);
        if (desc.get !== undefined || desc.set !== undefined) {
          throw makeError(400, `Accessor property "${key}" is not allowed in ${label}`);
        }
        if (!desc.enumerable) {
          throw makeError(400, `Non-enumerable key "${key}" is not allowed in ${label}`);
        }
        if (FORBIDDEN_KEYS.has(key)) {
          throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
        }
        assertNoAccessorsOrNonEnumDeep(val[key], `${label}[${key}]`, seen, depth + 1);
      }
      return;
    }
    if (!isPlainObject(val)) {
      throw makeError(400, `${label} must contain plain JSON objects only`);
    }
    for (const key of Object.getOwnPropertyNames(val)) {
      const desc = Object.getOwnPropertyDescriptor(val, key);
      if (desc.get !== undefined || desc.set !== undefined) {
        throw makeError(400, `Accessor property "${key}" is not allowed in ${label}`);
      }
      if (!desc.enumerable) {
        throw makeError(400, `Non-enumerable key "${key}" is not allowed in ${label}`);
      }
      const normKey = key.normalize('NFC');
      if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
        throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
      }
      assertNoAccessorsOrNonEnumDeep(val[key], `${label}.${key}`, seen, depth + 1);
    }
  } finally {
    seen.delete(val);
  }
}

function stripKeyframes(item) {
  const { keyframes: _ignored, ...rest } = item;
  return rest;
}

function normId(v) {
  return typeof v === 'string' ? v.normalize('NFC').trim() : null;
}

function normStrOrRaw(v) {
  return typeof v === 'string' ? v.normalize('NFC').trim() : v;
}

const COMP_STRING_FIELDS = new Set([
  'name',
  'kind',
  'blendMode',
  'matteMode',
  'matteMaskId',
  'matteLayerId',
  'sourceRef',
  'nodeId',
  'trackId',
  'color',
  'fillRule',
  'garbageMaskId',
  'garbageMaskMode',
]);

function normalizeTangentForCompare(raw) {
  if (raw === undefined || raw === null) return { x: 0, y: 0 };
  if (Array.isArray(raw) && raw.length === 2) return { x: raw[0], y: raw[1] };
  if (isPlainObject(raw)) {
    const keys = Object.keys(raw);
    if (keys.every((k) => k === 'x' || k === 'y')) {
      return {
        x: raw.x !== undefined ? raw.x : 0,
        y: raw.y !== undefined ? raw.y : 0,
      };
    }
  }
  return raw;
}

function normalizeControlPointsForCompare(raw) {
  if (!Array.isArray(raw)) return raw;
  return raw.map((pt) => {
    if (!isPlainObject(pt)) return pt;
    const keys = Object.keys(pt);
    if (!keys.every((k) => k === 'x' || k === 'y' || k === 'inTangent' || k === 'outTangent')) {
      return pt;
    }
    return {
      x: pt.x,
      y: pt.y,
      inTangent: normalizeTangentForCompare(pt.inTangent),
      outTangent: normalizeTangentForCompare(pt.outTangent),
    };
  });
}

function normalizeQuadForCompare(raw) {
  if (!Array.isArray(raw)) return raw;
  return raw.map((pt) => {
    if (Array.isArray(pt) && pt.length === 2) return { x: pt[0], y: pt[1] };
    return pt;
  });
}

function assertAgentItemFieldsPreMerge(oldItem, nextItem, label, listKey) {
  for (const k of Object.keys(nextItem)) {
    if (k === 'id' || (k === 'keyframes' && (listKey === 'masks' || listKey === 'tracks'))) continue;
    const rawVal = nextItem[k];
    if (rawVal === undefined) continue;
    if (!Object.hasOwn(oldItem, k)) {
      throw makeError(403, `Modifying authored ${label} "${oldItem.id}" (${k}) requires human Studio authorization`);
    }
    const cmpVal = COMP_STRING_FIELDS.has(k)
      ? (rawVal === null && (k === 'matteMaskId' || k === 'matteLayerId' || k === 'sourceRef' || k === 'nodeId' || k === 'trackId' || k === 'garbageMaskId') ? '' : normStrOrRaw(rawVal))
      : rawVal;
    if (!canonicalEqual(oldItem[k], cmpVal)) {
      throw makeError(403, `Modifying authored ${label} "${oldItem.id}" (${k}) requires human Studio authorization`);
    }
  }
}

function assertAgentKeyframesPreMerge(oldItem, nextItem, label, listKey) {
  if (!Object.hasOwn(nextItem, 'keyframes') || nextItem.keyframes === undefined) return;
  if (!Array.isArray(nextItem.keyframes)) {
    if (Array.isArray(oldItem.keyframes) && oldItem.keyframes.length > 0) {
      throw makeError(403, `Removing keyframes on ${label} "${oldItem.id}" requires human Studio authorization`);
    }
    return;
  }
  const nextByFrame = new Map();
  const dupFrames = new Set();
  for (const kf of nextItem.keyframes) {
    if (!isPlainObject(kf)) continue;
    if (nextByFrame.has(kf.frame)) dupFrames.add(kf.frame);
    nextByFrame.set(kf.frame, kf);
  }
  for (const oldKf of oldItem.keyframes || []) {
    if (dupFrames.has(oldKf.frame)) {
      throw makeError(403, `Modifying keyframe at frame ${oldKf.frame} on ${label} "${oldItem.id}" requires human Studio authorization`);
    }
    const nextKf = nextByFrame.get(oldKf.frame);
    if (!nextKf) {
      throw makeError(403, `Removing keyframe at frame ${oldKf.frame} on ${label} "${oldItem.id}" requires human Studio authorization`);
    }
    for (const k of Object.keys(nextKf)) {
      if (k === 'frame') continue;
      const rawVal = nextKf[k];
      if (rawVal === undefined) continue;
      if (!Object.hasOwn(oldKf, k)) {
        throw makeError(403, `Modifying keyframe at frame ${oldKf.frame} on ${label} "${oldItem.id}" (${k}) requires human Studio authorization`);
      }
      let cmpVal = rawVal;
      if (k === 'easing') cmpVal = normStrOrRaw(rawVal);
      else if (listKey === 'masks' && k === 'controlPoints') cmpVal = normalizeControlPointsForCompare(rawVal);
      else if (listKey === 'tracks' && k === 'quad') cmpVal = normalizeQuadForCompare(rawVal);
      if (!canonicalEqual(oldKf[k], cmpVal)) {
        throw makeError(403, `Modifying keyframe at frame ${oldKf.frame} on ${label} "${oldItem.id}" (${k}) requires human Studio authorization`);
      }
    }
  }
}

function assertAgentCompositorPreMerge(current, patchPayload) {
  if (Object.hasOwn(patchPayload, 'enabled') && patchPayload.enabled !== undefined && patchPayload.enabled !== current.enabled) {
    throw makeError(403, 'Modifying compositor "enabled" requires human Studio authorization');
  }
  for (const fxKey of ['colorGrade', 'halation', 'grain']) {
    if (Object.hasOwn(patchPayload, fxKey) && patchPayload[fxKey] !== undefined) {
      if (!isPlainObject(patchPayload[fxKey])) {
        throw makeError(403, `Clearing or replacing "${fxKey}" requires human Studio authorization`);
      }
      for (const k of Object.keys(patchPayload[fxKey])) {
        const val = patchPayload[fxKey][k];
        if (val !== undefined && Object.hasOwn(current[fxKey], k) && !canonicalEqual(current[fxKey][k], val)) {
          throw makeError(403, `Modifying authored compositor "${fxKey}.${k}" requires human Studio authorization`);
        }
      }
    }
  }
  for (const [listKey, label] of [['layers', 'layer'], ['masks', 'mask'], ['tracks', 'track']]) {
    if (!Object.hasOwn(patchPayload, listKey) || patchPayload[listKey] === undefined) continue;
    if (current[listKey].length > 0 && !Array.isArray(patchPayload[listKey])) {
      throw makeError(403, `Dropping "${listKey}" requires human Studio authorization`);
    }
    if (!Array.isArray(patchPayload[listKey])) continue;
    const nextById = new Map();
    const dupIds = new Set();
    for (const item of patchPayload[listKey]) {
      if (isPlainObject(item)) {
        const itemId = normId(item.id);
        if (itemId) {
          if (nextById.has(itemId)) dupIds.add(itemId);
          nextById.set(itemId, item);
        }
      }
    }
    for (const oldItem of current[listKey]) {
      if (dupIds.has(oldItem.id)) {
        throw makeError(403, `Modifying authored ${label} "${oldItem.id}" (duplicate id) requires human Studio authorization`);
      }
      const nextItem = nextById.get(oldItem.id);
      if (!nextItem) {
        throw makeError(403, `Removing ${label} "${oldItem.id}" requires human Studio authorization`);
      }
      if (oldItem.enabled && nextItem.enabled === false) {
        throw makeError(403, `Disabling authored ${label} "${oldItem.id}" requires human Studio authorization`);
      }
      assertAgentItemFieldsPreMerge(oldItem, nextItem, label, listKey);
      if (listKey === 'masks' || listKey === 'tracks') {
        assertAgentKeyframesPreMerge(oldItem, nextItem, label, listKey);
      }
    }
  }
}

function assertAgentCompositorNonDestructive(current, patchPayload, merged) {
  if (current.enabled !== merged.enabled) {
    throw makeError(403, 'Modifying compositor "enabled" requires human Studio authorization');
  }
  for (const fxKey of ['colorGrade', 'halation', 'grain']) {
    if (Object.hasOwn(patchPayload, fxKey) && patchPayload[fxKey] !== undefined && !isPlainObject(patchPayload[fxKey])) {
      throw makeError(403, `Clearing or replacing "${fxKey}" requires human Studio authorization`);
    }
    if (!canonicalEqual(current[fxKey], merged[fxKey])) {
      throw makeError(403, `Modifying authored compositor "${fxKey}" requires human Studio authorization`);
    }
  }
  for (const [listKey, label] of [['layers', 'layer'], ['masks', 'mask'], ['tracks', 'track']]) {
    if (
      current[listKey].length > 0
      && Object.hasOwn(patchPayload, listKey)
      && patchPayload[listKey] !== undefined
      && !Array.isArray(patchPayload[listKey])
    ) {
      throw makeError(403, `Dropping "${listKey}" requires human Studio authorization`);
    }
    const nextById = new Map(merged[listKey].map((item) => [item.id, item]));
    for (const oldItem of current[listKey]) {
      const nextItem = nextById.get(oldItem.id);
      if (!nextItem) {
        throw makeError(403, `Removing ${label} "${oldItem.id}" requires human Studio authorization`);
      }
      if (oldItem.enabled && nextItem.enabled === false) {
        throw makeError(403, `Disabling authored ${label} "${oldItem.id}" requires human Studio authorization`);
      }
      if (listKey === 'layers') {
        if (!canonicalEqual(oldItem, nextItem)) {
          throw makeError(403, `Modifying authored layer "${oldItem.id}" requires human Studio authorization`);
        }
      } else {
        if (!canonicalEqual(stripKeyframes(oldItem), stripKeyframes(nextItem))) {
          throw makeError(403, `Modifying authored ${label} "${oldItem.id}" requires human Studio authorization`);
        }
        const nextKfsByFrame = new Map((nextItem.keyframes || []).map((k) => [k.frame, k]));
        for (const oldKf of oldItem.keyframes || []) {
          const nextKf = nextKfsByFrame.get(oldKf.frame);
          if (!nextKf) {
            throw makeError(403, `Removing keyframe at frame ${oldKf.frame} on ${label} "${oldItem.id}" requires human Studio authorization`);
          }
          if (!canonicalEqual(oldKf, nextKf)) {
            throw makeError(403, `Modifying keyframe at frame ${oldKf.frame} on ${label} "${oldItem.id}" requires human Studio authorization`);
          }
        }
      }
    }
  }
}

function assertNoSymlinkOrHardlink(absPath, stopDir = null) {
  return _assertNoSymlinkOrHardlink(absPath, stopDir, 'compositor sidecar path');
}

export function resolveCompositorSidecarPath(scenePath, customRootOrRoots = null) {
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
    throw makeError(400, `Invalid scene stem "${stem}" for compositor sidecar`);
  }
  const sidecarPath = path.join(realSceneDir, `${stem}.compositor.json`);
  if (!isUnderDir(sidecarPath, realSceneDir)) {
    throw makeError(403, 'Resolved compositor sidecar escapes scene directory');
  }
  assertNoSymlinkOrHardlink(sidecarPath, realSceneDir);
  return sidecarPath;
}

export class CompositorSidecarStore {
  constructor(opts = {}) {
    this.workspaceRoot = opts.workspaceRoot ? path.resolve(opts.workspaceRoot) : null;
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
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
  }

  _resolve(scenePath) {
    if (this.getAllowedRoots) {
      const roots = this.getAllowedRoots();
      if (Array.isArray(roots) && roots.length > 0) {
        return resolveCompositorSidecarPath(scenePath, roots);
      }
    }
    if (this.allowedRoots && this.allowedRoots.length > 0) {
      return resolveCompositorSidecarPath(scenePath, this.allowedRoots);
    }
    return resolveCompositorSidecarPath(scenePath, this.workspaceRoot);
  }

  async _readUnlocked(sidecarPath) {
    assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
    let raw;
    try {
      const stat = await fs.lstat(sidecarPath);
      if (stat.isSymbolicLink()) throw makeError(403, 'Compositor sidecar must not be a symlink');
      if (!stat.isFile()) throw makeError(400, 'Compositor sidecar must be a regular file');
      if (stat.nlink > 1) throw makeError(403, 'Compositor sidecar must not be a hardlink');
      if (stat.size > MAX_COMPOSITOR_BYTES) throw makeError(413, 'Compositor sidecar exceeds maximum size');
      raw = await fs.readFile(sidecarPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return createDefaultCompositorSidecar(0);
      throw err;
    }
    const parsed = parseSafeJson(raw, 'compositor sidecar');
    return validateCompositorSidecar(parsed);
  }

  async _writeAtomic(sidecarPath, data) {
    const runWrite = async () => {
      assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
      const dir = path.dirname(sidecarPath);
      const base = path.basename(sidecarPath);
      this._tempCounter += 1;
      const tmpPath = path.join(dir, `.${base}.${process.pid}.${this._tempCounter}.tmp`);
      const json = `${JSON.stringify(data, null, 2)}\n`;
      if (Buffer.byteLength(json, 'utf8') > MAX_COMPOSITOR_BYTES) {
        throw makeError(413, 'Serialized compositor sidecar exceeds maximum size');
      }
      let fh = null;
      let created = false;
      try {
        fh = await fs.open(tmpPath, 'wx', 0o600);
        created = true;
        await fh.writeFile(json, 'utf8');
        await fh.sync();
        await fh.close();
        fh = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          assertNoSymlinkOrHardlink(sidecarPath, dir);
          try {
            await fs.rename(tmpPath, sidecarPath);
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
        if (fh) {
          await fh.close().catch(() => {});
          fh = null;
        }
        if (created) {
          await fs.unlink(tmpPath).catch(() => {});
        }
        throw err;
      }
    };
    if (this.withSuppressedSidecarWrite) {
      await this.withSuppressedSidecarWrite(sidecarPath, runWrite);
    } else {
      await runWrite();
    }
  }

  _checkSeq(current, expectedSeq, mismatchStatus = 409) {
    if (expectedSeq !== undefined && expectedSeq !== null && current.seq !== expectedSeq) {
      const err = makeError(
        mismatchStatus,
        `Compositor conflict: expected seq ${expectedSeq}, current seq is ${current.seq}`,
      );
      err.currentSeq = current.seq;
      throw err;
    }
  }

  async _mutate(scenePath, expectedSeq, mismatchStatus, mutator) {
    const sidecarPath = this._resolve(scenePath);
    const key = `compositor:${normalizeKey(sidecarPath)}`;
    return this._enqueue(key, async () => {
      const current = await this._readUnlocked(sidecarPath);
      this._checkSeq(current, expectedSeq, mismatchStatus);
      const outcome = await mutator(current);
      const next = cloneCompositorSidecar(outcome.doc);
      next.seq = current.seq + 1;
      await this._writeAtomic(sidecarPath, next);
      return { sidecarPath, compositor: next };
    });
  }

  async load(scenePath) {
    const sidecarPath = this._resolve(scenePath);
    const data = await this._readUnlocked(sidecarPath);
    return { sidecarPath, compositor: cloneCompositorSidecar(data) };
  }

  async save(scenePath, payload, { expectedSeq, mismatchStatus = 409 } = {}) {
    if (!isPlainObject(payload)) {
      throw makeError(400, 'Compositor save payload must be a plain JSON object');
    }
    assertNoAccessorsOrNonEnumDeep(payload, 'compositor save payload');
    if (payload.schema !== COMPOSITOR_SCHEMA) {
      throw makeError(400, `Compositor save payload must explicitly specify schema "${COMPOSITOR_SCHEMA}"`);
    }
    const validated = validateCompositorSidecar(payload);
    return this._mutate(scenePath, expectedSeq, mismatchStatus, (current) => ({
      doc: { ...validated, seq: current.seq },
    }));
  }

  async patch(scenePath, patchPayload, { expectedSeq, mismatchStatus = 409, actorType = 'human' } = {}) {
    if (!isPlainObject(patchPayload)) {
      throw makeError(400, 'Compositor patch payload must be a plain JSON object');
    }
    assertNoAccessorsOrNonEnumDeep(patchPayload, 'compositor patch');
    return this._mutate(scenePath, expectedSeq, mismatchStatus, (current) => {
      if (actorType === 'agent') {
        assertAgentCompositorPreMerge(current, patchPayload);
      }
      const merged = mergeCompositorPatch(current, patchPayload);
      if (actorType === 'agent') {
        assertAgentCompositorNonDestructive(current, patchPayload, merged);
      }
      return { doc: merged };
    });
  }

  async reset(scenePath, { expectedSeq, mismatchStatus = 409 } = {}) {
    return this._mutate(scenePath, expectedSeq, mismatchStatus, (current) => ({
      doc: createDefaultCompositorSidecar(current.seq),
    }));
  }
}

export default {
  COMPOSITOR_SCHEMA,
  resolveCompositorSidecarPath,
  CompositorSidecarStore,
};

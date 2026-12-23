/**
 * Fremion Studio — Disk-Persisted Human + AI Collaboration Store (`W10-M1`, `ADR-043`)
 *
 * Pure Node ESM store managing:
 * - Transactional Undo/Redo history stack (max 100 entries)
 * - Frame/world-pinned review annotations & threaded replies
 * - AI proposals / patch diff queue with strict state machine
 * - Shared Human <-> AI thread messages (capped at 500)
 * - Live presence registry with deterministic TTL expiry
 * - Atomic `<sceneDir>/<sceneBase>.collab.json` sidecar persistence
 */

import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { resolveEasing } from '../core/easing.js';
import { validateContentSidecar } from './content-sidecar.js';

export const COLLAB_SIDECAR_VERSION = 1;
export const COLLAB_CATEGORIES = Object.freeze([
  'layout',
  'timing',
  'math',
  'audio',
  'style',
  'general',
]);
export const COLLAB_ANNOTATION_STATUSES = Object.freeze([
  'open',
  'in_progress',
  'resolved',
]);
export const COLLAB_PROPOSAL_TARGETS = Object.freeze([
  'layout',
  'timings',
  'content',
  'annotation',
]);
export const COLLAB_PROPOSAL_STATUSES = Object.freeze([
  'pending',
  'approved',
  'rejected',
  'superseded',
]);
export const COLLAB_PROPOSAL_DECISIONS = Object.freeze([
  'approved',
  'rejected',
  'superseded',
]);
export const COLLAB_MESSAGE_KINDS = Object.freeze([
  'chat',
  'action',
  'system',
]);
export const COLLAB_PRESENCE_STATUSES = Object.freeze([
  'idle',
  'inspecting',
  'proposing',
  'editing',
  'rendering',
]);

const CATEGORY_SET = new Set(COLLAB_CATEGORIES);
const ANNOTATION_STATUS_SET = new Set(COLLAB_ANNOTATION_STATUSES);
const PROPOSAL_TARGET_SET = new Set(COLLAB_PROPOSAL_TARGETS);
const PROPOSAL_STATUS_SET = new Set(COLLAB_PROPOSAL_STATUSES);
const PROPOSAL_DECISION_SET = new Set(COLLAB_PROPOSAL_DECISIONS);
const MESSAGE_KIND_SET = new Set(COLLAB_MESSAGE_KINDS);
const PRESENCE_STATUS_SET = new Set(COLLAB_PRESENCE_STATUSES);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_TEXT_LENGTH = 2000;
const MAX_NAME_LENGTH = 120;
const MAX_TITLE_LENGTH = 200;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function makeError(statusCode, message) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function isUnderDir(candidatePath, baseDir) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const cmpBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const cmpCand = process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate;
  if (cmpCand === cmpBase) return false;
  const rel = path.relative(cmpBase, cmpCand);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function assertNoForbiddenKeys(value, label = 'payload', depth = 0) {
  if (depth > 32) {
    throw makeError(400, `${label} exceeds maximum nesting depth`);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenKeys(value[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) {
    throw makeError(400, `${label} must contain only plain objects and arrays`);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    assertNoForbiddenKeys(value[key], `${label}.${key}`, depth + 1);
  }
}

function assertAllowedKeys(obj, allowedSet, label) {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    if (!allowedSet.has(key)) {
      throw makeError(400, `Unknown field "${key}" in ${label}`);
    }
  }
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

function validateNonEmptyText(raw, label, maxLen = MAX_TEXT_LENGTH) {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a non-empty string`);
  }
  const clean = nfc(raw).trim();
  if (!clean) {
    throw makeError(400, `${label} must not be empty`);
  }
  if (clean.length > maxLen) {
    throw makeError(400, `${label} exceeds maximum length of ${maxLen} characters`);
  }
  return clean;
}

function validateOptionalText(raw, label, maxLen = MAX_TEXT_LENGTH) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a string`);
  }
  const clean = nfc(raw).trim();
  if (clean.length > maxLen) {
    throw makeError(400, `${label} exceeds maximum length of ${maxLen} characters`);
  }
  return clean;
}

function validateAuthor(rawAuthor, { allowSystem = false, label = 'author' } = {}) {
  if (!isPlainObject(rawAuthor)) {
    throw makeError(400, `${label} must be a plain object with role and name`);
  }
  assertAllowedKeys(rawAuthor, new Set(['role', 'name']), label);
  const role = nfc(rawAuthor.role).trim();
  const allowedRoles = allowSystem ? ['human', 'agent', 'system'] : ['human', 'agent'];
  if (!allowedRoles.includes(role)) {
    throw makeError(400, `${label}.role must be one of ${allowedRoles.join(', ')}`);
  }
  const name = validateNonEmptyText(rawAuthor.name, `${label}.name`, MAX_NAME_LENGTH);
  return { role, name };
}

function validateLayoutPatch(patch) {
  if (!isPlainObject(patch)) {
    throw makeError(400, 'Layout proposal patch must be a plain object');
  }
  assertNoForbiddenKeys(patch, 'proposal.patch');
  const allowedTop = new Set(['version', 'nodes', 'waypoints']);
  assertAllowedKeys(patch, allowedTop, 'layout proposal patch');
  if (patch.version !== undefined && patch.version !== 1) {
    throw makeError(400, `Layout patch version must be 1, got ${patch.version}`);
  }

  const outNodes = {};
  if (patch.nodes !== undefined) {
    if (!isPlainObject(patch.nodes)) {
      throw makeError(400, 'Layout patch "nodes" must be an object');
    }
    const allowedNodeProps = new Set(['x', 'y', 'scaleX', 'scaleY', 'rotation', 'camera3d']);
    const allowedCamProps = new Set(['phi', 'theta', 'gamma', 'zoom', 'distance']);
    for (const [rawId, val] of Object.entries(patch.nodes)) {
      const id = nfc(rawId).trim();
      if (!id || FORBIDDEN_KEYS.has(id) || !isPlainObject(val)) {
        throw makeError(400, `Invalid node entry "${rawId}" in layout proposal patch`);
      }
      assertAllowedKeys(val, allowedNodeProps, `layout patch node "${id}"`);
      const clean = {};
      for (const [prop, num] of Object.entries(val)) {
        if (prop === 'camera3d') {
          if (!isPlainObject(num)) {
            throw makeError(400, `Node "${id}".camera3d must be a plain object`);
          }
          assertAllowedKeys(num, allowedCamProps, `layout patch node "${id}".camera3d`);
          const cleanCam = {};
          for (const [cProp, cVal] of Object.entries(num)) {
            if (typeof cVal !== 'number' || !Number.isFinite(cVal)) {
              throw makeError(400, `Node "${id}".camera3d.${cProp} must be a finite number`);
            }
            if ((cProp === 'zoom' || cProp === 'distance') && cVal <= 0) {
              throw makeError(400, `Node "${id}".camera3d.${cProp} must be > 0`);
            }
            cleanCam[cProp] = cVal;
          }
          clean.camera3d = cleanCam;
        } else {
          if (typeof num !== 'number' || !Number.isFinite(num)) {
            throw makeError(400, `Node "${id}".${prop} must be a finite number`);
          }
          clean[prop] = num;
        }
      }
      outNodes[id] = clean;
    }
  }

  const outWaypoints = {};
  if (patch.waypoints !== undefined) {
    if (!isPlainObject(patch.waypoints)) {
      throw makeError(400, 'Layout patch "waypoints" must be an object');
    }
    const allowedWpProps = new Set(['x', 'y', 'zoom', 'rotation']);
    for (const [rawId, val] of Object.entries(patch.waypoints)) {
      const id = nfc(rawId).trim();
      if (!id || FORBIDDEN_KEYS.has(id) || !isPlainObject(val)) {
        throw makeError(400, `Invalid waypoint "${rawId}" in layout proposal patch`);
      }
      assertAllowedKeys(val, allowedWpProps, `layout patch waypoint "${id}"`);
      const clean = {};
      for (const [prop, num] of Object.entries(val)) {
        if (typeof num !== 'number' || !Number.isFinite(num)) {
          throw makeError(400, `Waypoint "${id}".${prop} must be a finite number`);
        }
        if (prop === 'zoom' && (num <= 0.05 || num > 10)) {
          throw makeError(400, `Waypoint "${id}".zoom must be in (0.05, 10]`);
        }
        clean[prop] = num;
      }
      outWaypoints[id] = clean;
    }
  }

  if (Object.keys(outNodes).length === 0 && Object.keys(outWaypoints).length === 0) {
    throw makeError(400, 'Layout proposal patch must specify at least one node or waypoint change');
  }

  return {
    version: 1,
    nodes: outNodes,
    waypoints: outWaypoints,
  };
}

function validateTimingsPatch(patch) {
  if (!isPlainObject(patch)) {
    throw makeError(400, 'Timings proposal patch must be a plain object');
  }
  assertNoForbiddenKeys(patch, 'proposal.patch');
  const allowedTop = new Set([
    'version',
    'fps',
    'markers',
    'beats',
    'chapters',
    'tweens',
    'voiceTracks',
    'deletedMarkers',
    'deletedBeats',
    'deletedChapters',
    'replaceMarkers',
    'replaceBeats',
    'replaceChapters',
  ]);
  assertAllowedKeys(patch, allowedTop, 'timings proposal patch');
  if (patch.version !== undefined && patch.version !== 1) {
    throw makeError(400, `Timings patch version must be 1, got ${patch.version}`);
  }
  if (patch.fps !== undefined && (typeof patch.fps !== 'number' || !Number.isFinite(patch.fps) || patch.fps <= 0)) {
    throw makeError(400, 'Timings patch fps must be a positive finite number');
  }
  for (const flag of ['replaceMarkers', 'replaceBeats', 'replaceChapters']) {
    if (patch[flag] !== undefined && typeof patch[flag] !== 'boolean') {
      throw makeError(400, `Timings patch "${flag}" must be a boolean`);
    }
  }
  const MAX_TIMING_DELETE_IDS = 500;
  for (const delKey of ['deletedMarkers', 'deletedBeats', 'deletedChapters']) {
    if (patch[delKey] !== undefined) {
      if (!Array.isArray(patch[delKey])) {
        throw makeError(400, `Timings patch "${delKey}" must be an array of non-empty strings`);
      }
      if (patch[delKey].length > MAX_TIMING_DELETE_IDS) {
        throw makeError(400, `Timings patch "${delKey}" exceeds maximum of ${MAX_TIMING_DELETE_IDS} entries`);
      }
      if (patch[delKey].some((v) => typeof v !== 'string' || !v.trim())) {
        throw makeError(400, `Timings patch "${delKey}" must be an array of non-empty strings`);
      }
    }
  }
  const effectiveFps = typeof patch.fps === 'number' && Number.isFinite(patch.fps) && patch.fps > 0
    ? patch.fps
    : 60;
  if (patch.markers !== undefined) {
    if (Array.isArray(patch.markers)) {
      for (const m of patch.markers) {
        const nameOk = isPlainObject(m) && (
          (typeof m.name === 'string' && m.name.trim())
          || (typeof m.label === 'string' && m.label.trim())
        );
        const tVal = m?.time ?? m?.timeSec;
        const hasTime = (typeof tVal === 'number' && Number.isFinite(tVal) && tVal >= 0)
          || (typeof m?.frame === 'number' && Number.isFinite(m.frame) && m.frame >= 0);
        if (!nameOk || !hasTime) {
          throw makeError(400, 'Invalid marker entry in timings proposal patch');
        }
      }
    } else if (isPlainObject(patch.markers)) {
      for (const [k, v] of Object.entries(patch.markers)) {
        const isObj = isPlainObject(v);
        const t = typeof v === 'number' ? v : (isObj ? (v.time ?? v.timeSec) : undefined);
        const fr = isObj ? v.frame : undefined;
        const hasTime = (typeof t === 'number' && Number.isFinite(t) && t >= 0)
          || (typeof fr === 'number' && Number.isFinite(fr) && fr >= 0);
        if (!k.trim() || !hasTime) {
          throw makeError(400, `Invalid marker "${k}" in timings proposal patch`);
        }
      }
    } else {
      throw makeError(400, 'Timings patch "markers" must be an array or object');
    }
  }
  if (patch.beats !== undefined) {
    if (!Array.isArray(patch.beats)) {
      throw makeError(400, 'Timings patch "beats" must be an array');
    }
    for (const b of patch.beats) {
      if (!isPlainObject(b)) {
        throw makeError(400, 'Invalid beat entry in timings proposal patch');
      }
      const rawId = b.id !== undefined && b.id !== null
        ? b.id
        : (typeof b.name === 'string' && b.name.trim() ? b.name : null);
      const idOk = (typeof rawId === 'string' && rawId.trim().length > 0)
        || (typeof rawId === 'number' && Number.isFinite(rawId));
      if (!idOk) {
        throw makeError(400, 'Invalid beat entry in timings proposal patch');
      }
      const startVal = b.start ?? b.startSec;
      const endVal = b.end ?? b.endSec;
      const durVal = b.duration ?? b.durationSec;
      if (startVal !== undefined && (typeof startVal !== 'number' || !Number.isFinite(startVal) || startVal < 0)) {
        throw makeError(400, 'Invalid beat start in timings proposal patch');
      }
      if (b.startFrame !== undefined && (typeof b.startFrame !== 'number' || !Number.isFinite(b.startFrame) || b.startFrame < 0)) {
        throw makeError(400, 'Invalid beat startFrame in timings proposal patch');
      }
      if (endVal !== undefined && (typeof endVal !== 'number' || !Number.isFinite(endVal) || endVal < 0)) {
        throw makeError(400, 'Invalid beat end in timings proposal patch');
      }
      if (durVal !== undefined && (typeof durVal !== 'number' || !Number.isFinite(durVal) || durVal <= 0)) {
        throw makeError(400, 'Invalid beat duration in timings proposal patch: must be > 0');
      }
      const resolvedStart = startVal !== undefined
        ? startVal
        : (b.startFrame !== undefined ? b.startFrame / effectiveFps : undefined);
      if (resolvedStart !== undefined && endVal !== undefined && endVal <= resolvedStart) {
        throw makeError(400, 'Timings patch beat end must be > start');
      }
      if (b.ease !== undefined && b.ease !== null) {
        try {
          resolveEasing(b.ease);
        } catch (err) {
          throw makeError(400, `Invalid beat ease in timings proposal patch: ${err.message}`);
        }
      }
    }
  }
  if (patch.chapters !== undefined) {
    if (!Array.isArray(patch.chapters)) {
      throw makeError(400, 'Timings patch "chapters" must be an array');
    }
    for (const ch of patch.chapters) {
      const titleOk = isPlainObject(ch) && (
        (typeof ch.title === 'string' && ch.title.trim())
        || (typeof ch.label === 'string' && ch.label.trim())
      );
      const tVal = ch?.time ?? ch?.startSec;
      const hasTime = (typeof tVal === 'number' && Number.isFinite(tVal) && tVal >= 0)
        || (typeof ch?.startFrame === 'number' && Number.isFinite(ch.startFrame) && ch.startFrame >= 0);
      if (!titleOk || !hasTime) {
        throw makeError(400, 'Invalid chapter entry in timings proposal patch');
      }
      const endVal = ch.end ?? ch.endSec;
      const durVal = ch.duration ?? ch.durationSec;
      if (endVal !== undefined && (typeof endVal !== 'number' || !Number.isFinite(endVal) || endVal < 0)) {
        throw makeError(400, 'Invalid chapter end in timings proposal patch');
      }
      if (durVal !== undefined && (typeof durVal !== 'number' || !Number.isFinite(durVal) || durVal <= 0)) {
        throw makeError(400, 'Invalid chapter duration in timings proposal patch: must be > 0');
      }
      const resolvedStart = typeof tVal === 'number' ? tVal : ch.startFrame / effectiveFps;
      if (endVal !== undefined && endVal <= resolvedStart) {
        throw makeError(400, 'Timings patch chapter end must be > start');
      }
    }
  }
  if (patch.tweens !== undefined) {
    if (!Array.isArray(patch.tweens)) {
      throw makeError(400, 'Timings patch "tweens" must be an array');
    }
    for (const tw of patch.tweens) {
      if (!isPlainObject(tw)) {
        throw makeError(400, 'Invalid tween entry in timings proposal patch');
      }
    }
  }
  if (patch.voiceTracks !== undefined) {
    if (!Array.isArray(patch.voiceTracks)) {
      throw makeError(400, 'Timings patch "voiceTracks" must be an array');
    }
    for (const vt of patch.voiceTracks) {
      if (!isPlainObject(vt)) {
        throw makeError(400, 'Invalid voiceTrack entry in timings proposal patch');
      }
    }
  }
  return cloneJson({ ...patch, version: 1 });
}

function validateAnnotationPatch(patch) {
  if (!isPlainObject(patch)) {
    throw makeError(400, 'Annotation proposal patch must be a plain object');
  }
  assertNoForbiddenKeys(patch, 'proposal.patch');
  const allowed = new Set(['action', 'annotationId', 'status', 'text', 'category', 'frame', 'worldX', 'worldY', 'nodeId']);
  assertAllowedKeys(patch, allowed, 'annotation proposal patch');
  if (Object.keys(patch).length === 0) {
    throw makeError(400, 'Annotation proposal patch must not be empty');
  }
  if (patch.action !== undefined) {
    if (typeof patch.action !== 'string' || !['create', 'update', 'resolve'].includes(nfc(patch.action).trim())) {
      throw makeError(400, `Invalid annotation patch action "${patch.action}"; expected create, update, or resolve`);
    }
  }
  if (patch.annotationId !== undefined && patch.annotationId !== null) {
    validateNonEmptyText(patch.annotationId, 'proposal.patch.annotationId', MAX_NAME_LENGTH);
  }
  if (patch.action === 'create' && patch.text === undefined) {
    throw makeError(400, 'Annotation proposal patch with action "create" requires non-empty text');
  }
  if (patch.status !== undefined && !ANNOTATION_STATUS_SET.has(patch.status)) {
    throw makeError(400, `Invalid annotation status "${patch.status}" in proposal patch`);
  }
  if (patch.category !== undefined && !CATEGORY_SET.has(patch.category)) {
    throw makeError(400, `Invalid annotation category "${patch.category}" in proposal patch`);
  }
  if (patch.text !== undefined) {
    validateNonEmptyText(patch.text, 'proposal.patch.text');
  }
  if (patch.frame !== undefined && (!Number.isInteger(patch.frame) || patch.frame < 0)) {
    throw makeError(400, 'proposal.patch.frame must be an integer >= 0');
  }
  if (patch.worldX !== undefined && patch.worldX !== null && (typeof patch.worldX !== 'number' || !Number.isFinite(patch.worldX))) {
    throw makeError(400, 'proposal.patch.worldX must be finite');
  }
  if (patch.worldY !== undefined && patch.worldY !== null && (typeof patch.worldY !== 'number' || !Number.isFinite(patch.worldY))) {
    throw makeError(400, 'proposal.patch.worldY must be finite');
  }
  return cloneJson(patch);
}

export function resolveCollabPath(scenePath) {
  if (scenePath === undefined || scenePath === null || scenePath === '') {
    return null;
  }
  if (typeof scenePath !== 'string' || !scenePath.trim() || scenePath.includes('\0')) {
    throw makeError(400, 'Invalid scenePath for collab sidecar resolution');
  }
  const absScenePath = path.resolve(scenePath);
  const rawSceneDir = path.dirname(absScenePath);
  let realSceneDir;
  try {
    realSceneDir = fsSync.realpathSync(rawSceneDir);
  } catch (err) {
    throw makeError(404, `Scene directory not found: ${err?.message || rawSceneDir}`);
  }
  const ext = path.extname(absScenePath);
  const stem = path.basename(absScenePath, ext);
  const candidate = path.join(realSceneDir, `${stem}.collab.json`);
  if (!isUnderDir(candidate, realSceneDir)) {
    throw makeError(403, 'Collab sidecar path escapes scene directory');
  }
  try {
    const lst = fsSync.lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      let realTarget;
      try {
        realTarget = fsSync.realpathSync(candidate);
      } catch {
        throw makeError(403, 'Forbidden dangling symlink for collab sidecar');
      }
      if (!isUnderDir(realTarget, realSceneDir)) {
        throw makeError(403, 'Collab sidecar symlink escapes scene directory');
      }
      return realTarget;
    }
  } catch (err) {
    if (err?.statusCode) throw err;
  }
  return candidate;
}

async function renameWithRetry(srcPath, dstPath, maxAttempts = 8) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(srcPath, dstPath);
      return;
    } catch (err) {
      const transient = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
      if (!transient || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 15 * (attempt + 1));
        t.unref?.();
      });
    }
  }
}

export class CollabStore {
  constructor(scenePath = null, opts = {}) {
    let resolvedScenePath = scenePath;
    let resolvedOpts = opts;
    if (isPlainObject(scenePath)) {
      resolvedOpts = scenePath;
      resolvedScenePath = resolvedOpts.scenePath ?? null;
    }

    const options = resolvedOpts && typeof resolvedOpts === 'object' ? resolvedOpts : {};
    this.maxHistory = Number.isInteger(options.maxHistory) && options.maxHistory > 0 ? options.maxHistory : 100;
    this.maxMessages = Number.isInteger(options.maxMessages) && options.maxMessages > 0 ? options.maxMessages : 500;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();

    this.scenePath = resolvedScenePath ? path.resolve(resolvedScenePath) : null;
    this.collabPath = this.scenePath ? resolveCollabPath(this.scenePath) : null;

    this.seq = 0;
    this.history = [];
    this.historyCursor = 0;
    this.annotations = [];
    this.proposals = [];
    this.messages = [];
    this.presence = new Map();

    this._writeSeq = 0;
    this._saveQueue = Promise.resolve();
    this._historyLock = Promise.resolve();
  }

  _nextSeq() {
    this.seq += 1;
    return this.seq;
  }

  _resetState() {
    this.seq = 0;
    this.history = [];
    this.historyCursor = 0;
    this.annotations = [];
    this.proposals = [];
    this.messages = [];
    this.presence = new Map();
  }

  async switchScene(scenePath = null) {
    this.scenePath = scenePath ? path.resolve(scenePath) : null;
    this.collabPath = this.scenePath ? resolveCollabPath(this.scenePath) : null;
    this._resetState();
    return await this.load();
  }

  async load() {
    if (!this.collabPath) {
      return this.getState();
    }
    let raw;
    try {
      raw = await fs.readFile(this.collabPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        this._resetState();
        return this.getState();
      }
      throw err;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw makeError(500, `Corrupted collab sidecar JSON at "${this.collabPath}": ${err.message}`);
    }

    if (!isPlainObject(parsed)) {
      throw makeError(500, `Corrupted collab sidecar at "${this.collabPath}": expected plain object`);
    }
    assertNoForbiddenKeys(parsed, 'collab sidecar');
    if (parsed.version !== COLLAB_SIDECAR_VERSION) {
      throw makeError(500, `Unsupported collab sidecar version ${parsed.version} at "${this.collabPath}"`);
    }
    if (!Array.isArray(parsed.annotations) || !Array.isArray(parsed.proposals) || !Array.isArray(parsed.messages) || !Array.isArray(parsed.history)) {
      throw makeError(500, `Corrupted collab sidecar arrays at "${this.collabPath}"`);
    }

    const seqNum = parsed.seq;
    if (typeof seqNum !== 'number' || !Number.isInteger(seqNum) || seqNum < 0) {
      throw makeError(500, `Corrupted collab sidecar seq at "${this.collabPath}"`);
    }
    const cursorNum = parsed.historyCursor ?? parsed.history.length;
    if (typeof cursorNum !== 'number' || !Number.isInteger(cursorNum) || cursorNum < 0 || cursorNum > parsed.history.length) {
      throw makeError(500, `Corrupted collab sidecar historyCursor at "${this.collabPath}"`);
    }

    this.seq = seqNum;
    const droppedHistory = Math.max(0, parsed.history.length - this.maxHistory);
    this.history = cloneJson(parsed.history.slice(-this.maxHistory));
    this.historyCursor = Math.max(0, Math.min(cursorNum - droppedHistory, this.history.length));
    this.annotations = cloneJson(parsed.annotations);
    this.proposals = cloneJson(parsed.proposals);
    this.messages = cloneJson(parsed.messages.slice(-this.maxMessages));
    this.presence = new Map();
    if (Array.isArray(parsed.presence)) {
      for (const p of parsed.presence) {
        if (isPlainObject(p) && typeof p.id === 'string' && p.id && !FORBIDDEN_KEYS.has(p.id)) {
          this.presence.set(nfc(p.id), cloneJson(p));
        }
      }
    }

    return this.getState();
  }

  toJSON() {
    return {
      version: COLLAB_SIDECAR_VERSION,
      seq: this.seq,
      historyCursor: this.historyCursor,
      history: cloneJson(this.history),
      annotations: cloneJson(this.annotations),
      proposals: cloneJson(this.proposals),
      messages: cloneJson(this.messages),
      presence: Array.from(this.presence.values()).map((p) => cloneJson(p)),
    };
  }

  async save() {
    if (!this.collabPath) {
      return null;
    }
    const targetPath = resolveCollabPath(this.scenePath);
    this.collabPath = targetPath;
    const payload = this.toJSON();
    const jsonText = `${JSON.stringify(payload, null, 2).normalize('NFC')}\n`;

    const run = this._saveQueue
      .catch(() => {})
      .then(async () => {
        const dir = path.dirname(targetPath);
        await fs.mkdir(dir, { recursive: true });
        const tmpPath = path.join(
          dir,
          `.${path.basename(targetPath)}.tmp.${process.pid}.${++this._writeSeq}`,
        );
        try {
          await fs.writeFile(tmpPath, jsonText, 'utf8');
          await renameWithRetry(tmpPath, targetPath);
        } catch (err) {
          await fs.unlink(tmpPath).catch(() => {});
          throw err;
        }
        return targetPath;
      });

    this._saveQueue = run;
    return await run;
  }

  recordHistory({ actor, summary, target, before, after }) {
    const cleanActor = validateAuthor(actor, { allowSystem: true, label: 'history.actor' });
    const cleanSummary = validateNonEmptyText(summary, 'history.summary', MAX_TITLE_LENGTH);
    const cleanTarget = validateNonEmptyText(target, 'history.target', 64);
    assertNoForbiddenKeys(before, 'history.before');
    assertNoForbiddenKeys(after, 'history.after');

    if (this.historyCursor < this.history.length) {
      this.history = this.history.slice(0, this.historyCursor);
    }

    const seq = this._nextSeq();
    const entry = {
      id: `hist_${seq}`,
      seq,
      timestamp: this.now(),
      actor: cleanActor,
      summary: cleanSummary,
      target: cleanTarget,
      before: cloneJson(before ?? null),
      after: cloneJson(after ?? null),
    };

    this.history.push(entry);
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory);
    }
    this.historyCursor = this.history.length;
    return cloneJson(entry);
  }

  captureHistorySnapshot() {
    return {
      seq: this.seq,
      historyCursor: this.historyCursor,
      history: cloneJson(this.history),
    };
  }

  restoreHistorySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    this.seq = snapshot.seq;
    this.historyCursor = snapshot.historyCursor;
    this.history = cloneJson(snapshot.history);
  }

  getHistory() {
    return {
      cursor: this.historyCursor,
      total: this.history.length,
      canUndo: this.historyCursor > 0,
      canRedo: this.historyCursor < this.history.length,
      entries: this.history.map((e) => ({
        id: e.id,
        seq: e.seq,
        timestamp: e.timestamp,
        actor: cloneJson(e.actor),
        summary: e.summary,
        target: e.target,
      })),
    };
  }

  _runHistoryOp(fn) {
    const run = this._historyLock.catch(() => {}).then(fn);
    this._historyLock = run.catch(() => {});
    return run;
  }

  undo(applyCallback = null, rollbackCallback = null) {
    if (applyCallback !== null && applyCallback !== undefined && typeof applyCallback !== 'function') {
      throw makeError(400, 'CollabStore.undo applyCallback must be a function');
    }
    if (rollbackCallback !== null && rollbackCallback !== undefined && typeof rollbackCallback !== 'function') {
      throw makeError(400, 'CollabStore.undo rollbackCallback must be a function');
    }
    if (typeof applyCallback !== 'function') {
      if (this.historyCursor <= 0) return null;
      const prevCursor = this.historyCursor;
      const entry = this.history[prevCursor - 1];
      const restorePayload = cloneJson(entry.before);
      this.historyCursor = prevCursor - 1;
      return { entry: cloneJson(entry), restorePayload };
    }

    return this._runHistoryOp(async () => {
      if (this.historyCursor <= 0) return null;
      const prevCursor = this.historyCursor;
      const prevSeq = this.seq;
      const prevAnnotations = cloneJson(this.annotations);
      const prevProposals = cloneJson(this.proposals);
      const entry = this.history[prevCursor - 1];
      const restorePayload = cloneJson(entry.before);
      const result = { entry: cloneJson(entry), restorePayload };
      this.historyCursor = prevCursor - 1;
      let outcome = null;
      try {
        outcome = await applyCallback(restorePayload, cloneJson(entry), 'undo');
        await this.save();
        return result;
      } catch (err) {
        this.historyCursor = prevCursor;
        this.seq = prevSeq;
        this.annotations = prevAnnotations;
        this.proposals = prevProposals;
        if (typeof outcome?.rollback === 'function') {
          try { await outcome.rollback(); } catch { /* preserve original error */ }
        } else if (typeof rollbackCallback === 'function') {
          try { await rollbackCallback(cloneJson(entry), 'undo'); } catch { /* preserve original error */ }
        }
        throw err;
      }
    });
  }

  redo(applyCallback = null, rollbackCallback = null) {
    if (applyCallback !== null && applyCallback !== undefined && typeof applyCallback !== 'function') {
      throw makeError(400, 'CollabStore.redo applyCallback must be a function');
    }
    if (rollbackCallback !== null && rollbackCallback !== undefined && typeof rollbackCallback !== 'function') {
      throw makeError(400, 'CollabStore.redo rollbackCallback must be a function');
    }
    if (typeof applyCallback !== 'function') {
      if (this.historyCursor >= this.history.length) return null;
      const prevCursor = this.historyCursor;
      const entry = this.history[prevCursor];
      const restorePayload = cloneJson(entry.after);
      this.historyCursor = prevCursor + 1;
      return { entry: cloneJson(entry), restorePayload };
    }

    return this._runHistoryOp(async () => {
      if (this.historyCursor >= this.history.length) return null;
      const prevCursor = this.historyCursor;
      const prevSeq = this.seq;
      const prevAnnotations = cloneJson(this.annotations);
      const prevProposals = cloneJson(this.proposals);
      const entry = this.history[prevCursor];
      const restorePayload = cloneJson(entry.after);
      const result = { entry: cloneJson(entry), restorePayload };
      this.historyCursor = prevCursor + 1;
      let outcome = null;
      try {
        outcome = await applyCallback(restorePayload, cloneJson(entry), 'redo');
        await this.save();
        return result;
      } catch (err) {
        this.historyCursor = prevCursor;
        this.seq = prevSeq;
        this.annotations = prevAnnotations;
        this.proposals = prevProposals;
        if (typeof outcome?.rollback === 'function') {
          try { await outcome.rollback(); } catch { /* preserve original error */ }
        } else if (typeof rollbackCallback === 'function') {
          try { await rollbackCallback(cloneJson(entry), 'redo'); } catch { /* preserve original error */ }
        }
        throw err;
      }
    });
  }

  addAnnotation(input) {
    if (!isPlainObject(input)) {
      throw makeError(400, 'Annotation payload must be a plain object');
    }
    assertAllowedKeys(
      input,
      new Set(['author', 'frame', 'timeSec', 'worldX', 'worldY', 'nodeId', 'text', 'category']),
      'annotation',
    );

    const author = validateAuthor(input.author, { allowSystem: false, label: 'annotation.author' });
    if (typeof input.frame !== 'number' || !Number.isInteger(input.frame) || input.frame < 0) {
      throw makeError(400, `annotation.frame must be an integer >= 0, got ${input.frame}`);
    }
    let timeSec = null;
    if (input.timeSec !== undefined && input.timeSec !== null) {
      if (typeof input.timeSec !== 'number' || !Number.isFinite(input.timeSec) || input.timeSec < 0) {
        throw makeError(400, 'annotation.timeSec must be a finite number >= 0');
      }
      timeSec = input.timeSec;
    }
    let worldX = null;
    if (input.worldX !== undefined && input.worldX !== null) {
      if (typeof input.worldX !== 'number' || !Number.isFinite(input.worldX)) {
        throw makeError(400, 'annotation.worldX must be a finite number');
      }
      worldX = input.worldX;
    }
    let worldY = null;
    if (input.worldY !== undefined && input.worldY !== null) {
      if (typeof input.worldY !== 'number' || !Number.isFinite(input.worldY)) {
        throw makeError(400, 'annotation.worldY must be a finite number');
      }
      worldY = input.worldY;
    }
    let nodeId = null;
    if (input.nodeId !== undefined && input.nodeId !== null) {
      if (typeof input.nodeId !== 'string') {
        throw makeError(400, 'annotation.nodeId must be a string');
      }
      const trimmedId = nfc(input.nodeId).trim();
      if (FORBIDDEN_KEYS.has(trimmedId)) {
        throw makeError(400, `Forbidden annotation.nodeId "${trimmedId}"`);
      }
      nodeId = trimmedId || null;
    }

    const category = input.category === undefined || input.category === null
      ? 'general'
      : nfc(input.category).trim();
    if (!CATEGORY_SET.has(category)) {
      throw makeError(400, `Invalid annotation category "${category}"; expected one of ${COLLAB_CATEGORIES.join(', ')}`);
    }

    const text = validateNonEmptyText(input.text, 'annotation.text', MAX_TEXT_LENGTH);
    const seq = this._nextSeq();
    const nowMs = this.now();

    const annotation = {
      id: `ann_${seq}`,
      seq,
      createdAt: nowMs,
      updatedAt: nowMs,
      status: 'open',
      author,
      frame: input.frame,
      timeSec,
      worldX,
      worldY,
      nodeId,
      category,
      text,
      replies: [],
    };
    this.annotations.push(annotation);
    return cloneJson(annotation);
  }

  getAnnotation(id) {
    const cleanId = nfc(id).trim();
    const found = this.annotations.find((a) => a.id === cleanId);
    return found ? cloneJson(found) : null;
  }

  listAnnotations(filters = {}) {
    const opts = isPlainObject(filters) ? filters : {};
    if (opts.status !== undefined && opts.status !== null && opts.status !== '') {
      if (!ANNOTATION_STATUS_SET.has(opts.status)) {
        throw makeError(400, `Invalid annotation status filter "${opts.status}"`);
      }
    }
    if (opts.category !== undefined && opts.category !== null && opts.category !== '') {
      if (!CATEGORY_SET.has(opts.category)) {
        throw makeError(400, `Invalid annotation category filter "${opts.category}"`);
      }
    }
    let filterFrame = null;
    if (opts.frame !== undefined && opts.frame !== null && opts.frame !== '') {
      if (typeof opts.frame === 'string') {
        const trimmedFrame = opts.frame.trim();
        if (!/^\d+$/.test(trimmedFrame)) {
          throw makeError(400, `Invalid annotation frame filter "${opts.frame}"`);
        }
        filterFrame = Number(trimmedFrame);
      } else if (typeof opts.frame === 'number' && Number.isInteger(opts.frame) && opts.frame >= 0) {
        filterFrame = opts.frame;
      } else {
        throw makeError(400, `Invalid annotation frame filter "${opts.frame}"`);
      }
      if (!Number.isSafeInteger(filterFrame) || filterFrame < 0) {
        throw makeError(400, `Invalid annotation frame filter "${opts.frame}"`);
      }
    }

    return this.annotations
      .filter((a) => {
        if (opts.status && a.status !== opts.status) return false;
        if (opts.category && a.category !== opts.category) return false;
        if (opts.nodeId && a.nodeId !== nfc(opts.nodeId).trim()) return false;
        if (filterFrame !== null && a.frame !== filterFrame) return false;
        return true;
      })
      .map((a) => cloneJson(a));
  }

  updateAnnotation(id, patch) {
    if (!isPlainObject(patch)) {
      throw makeError(400, 'Annotation update payload must be a plain object');
    }
    assertAllowedKeys(
      patch,
      new Set(['status', 'text', 'worldX', 'worldY', 'frame', 'nodeId', 'category']),
      'annotation update',
    );
    const cleanId = nfc(id).trim();
    const ann = this.annotations.find((a) => a.id === cleanId);
    if (!ann) {
      throw makeError(404, `Annotation "${cleanId}" not found`);
    }

    if (patch.status !== undefined) {
      const nextStatus = nfc(patch.status).trim();
      if (!ANNOTATION_STATUS_SET.has(nextStatus)) {
        throw makeError(400, `Invalid annotation status "${patch.status}"`);
      }
      ann.status = nextStatus;
    }
    if (patch.text !== undefined) {
      ann.text = validateNonEmptyText(patch.text, 'annotation.text', MAX_TEXT_LENGTH);
    }
    if (patch.category !== undefined) {
      const cat = nfc(patch.category).trim();
      if (!CATEGORY_SET.has(cat)) {
        throw makeError(400, `Invalid annotation category "${patch.category}"`);
      }
      ann.category = cat;
    }
    if (patch.frame !== undefined) {
      if (typeof patch.frame !== 'number' || !Number.isInteger(patch.frame) || patch.frame < 0) {
        throw makeError(400, 'annotation.frame must be an integer >= 0');
      }
      ann.frame = patch.frame;
    }
    if (patch.worldX !== undefined) {
      if (patch.worldX !== null && (typeof patch.worldX !== 'number' || !Number.isFinite(patch.worldX))) {
        throw makeError(400, 'annotation.worldX must be finite or null');
      }
      ann.worldX = patch.worldX;
    }
    if (patch.worldY !== undefined) {
      if (patch.worldY !== null && (typeof patch.worldY !== 'number' || !Number.isFinite(patch.worldY))) {
        throw makeError(400, 'annotation.worldY must be finite or null');
      }
      ann.worldY = patch.worldY;
    }
    if (patch.nodeId !== undefined) {
      if (patch.nodeId !== null && typeof patch.nodeId !== 'string') {
        throw makeError(400, 'annotation.nodeId must be a string or null');
      }
      const trimmedNode = patch.nodeId ? nfc(patch.nodeId).trim() : '';
      if (FORBIDDEN_KEYS.has(trimmedNode)) {
        throw makeError(400, `Forbidden annotation.nodeId "${trimmedNode}"`);
      }
      ann.nodeId = trimmedNode || null;
    }

    ann.updatedAt = this.now();
    return cloneJson(ann);
  }

  replyAnnotation(id, input) {
    if (!isPlainObject(input)) {
      throw makeError(400, 'Annotation reply payload must be a plain object');
    }
    assertAllowedKeys(input, new Set(['author', 'text']), 'annotation reply');
    const cleanId = nfc(id).trim();
    const ann = this.annotations.find((a) => a.id === cleanId);
    if (!ann) {
      throw makeError(404, `Annotation "${cleanId}" not found`);
    }
    const author = validateAuthor(input.author, { allowSystem: false, label: 'reply.author' });
    const text = validateNonEmptyText(input.text, 'reply.text', MAX_TEXT_LENGTH);
    const seq = this._nextSeq();
    const nowMs = this.now();

    const reply = {
      id: `reply_${seq}`,
      seq,
      createdAt: nowMs,
      author,
      text,
    };
    ann.replies.push(reply);
    ann.updatedAt = nowMs;
    return { ...cloneJson(reply), annotationId: ann.id };
  }

  deleteAnnotation(id) {
    const cleanId = nfc(id).trim();
    const idx = this.annotations.findIndex((a) => a.id === cleanId);
    if (idx === -1) {
      throw makeError(404, `Annotation "${cleanId}" not found`);
    }
    const [removed] = this.annotations.splice(idx, 1);
    return cloneJson(removed);
  }

  restoreAnnotation(snapshot) {
    if (!isPlainObject(snapshot) || typeof snapshot.id !== 'string' || !snapshot.id.trim()) {
      throw makeError(400, 'Annotation snapshot must be a plain object with id');
    }
    assertNoForbiddenKeys(snapshot, 'annotation snapshot');
    const clean = cloneJson(snapshot);
    const idx = this.annotations.findIndex((a) => a.id === clean.id);
    if (idx !== -1) {
      this.annotations[idx] = clean;
    } else {
      this.annotations.push(clean);
    }
    return cloneJson(clean);
  }

  createProposal(input) {
    if (!isPlainObject(input)) {
      throw makeError(400, 'Proposal payload must be a plain object');
    }
    assertAllowedKeys(
      input,
      new Set(['author', 'title', 'rationale', 'target', 'patch', 'previewSummary', 'annotationId']),
      'proposal',
    );

    const author = validateAuthor(input.author, { allowSystem: false, label: 'proposal.author' });
    const title = validateNonEmptyText(input.title, 'proposal.title', MAX_TITLE_LENGTH);
    const rationale = validateOptionalText(input.rationale, 'proposal.rationale', MAX_TEXT_LENGTH);
    const previewSummary = validateOptionalText(input.previewSummary, 'proposal.previewSummary', MAX_TEXT_LENGTH);

    const target = nfc(input.target).trim();
    if (!PROPOSAL_TARGET_SET.has(target)) {
      throw makeError(400, `Invalid proposal target "${target}"; expected one of ${COLLAB_PROPOSAL_TARGETS.join(', ')}`);
    }

    let cleanPatch;
    if (target === 'layout') cleanPatch = validateLayoutPatch(input.patch);
    else if (target === 'timings') cleanPatch = validateTimingsPatch(input.patch);
    else if (target === 'content') cleanPatch = validateContentSidecar(input.patch);
    else cleanPatch = validateAnnotationPatch(input.patch);

    let annotationId = null;
    if (input.annotationId !== undefined && input.annotationId !== null && input.annotationId !== '') {
      if (typeof input.annotationId !== 'string') {
        throw makeError(400, 'proposal.annotationId must be a string');
      }
      annotationId = nfc(input.annotationId).trim();
    }

    const seq = this._nextSeq();
    const nowMs = this.now();
    const proposal = {
      id: `prop_${seq}`,
      seq,
      createdAt: nowMs,
      updatedAt: nowMs,
      status: 'pending',
      author,
      title,
      rationale,
      target,
      patch: cleanPatch,
      previewSummary,
      annotationId,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
    };
    this.proposals.push(proposal);
    return cloneJson(proposal);
  }

  listProposals(filters = {}) {
    const opts = isPlainObject(filters) ? filters : {};
    if (opts.status !== undefined && opts.status !== null && opts.status !== '') {
      if (!PROPOSAL_STATUS_SET.has(opts.status)) {
        throw makeError(400, `Invalid proposal status filter "${opts.status}"`);
      }
    }
    if (opts.target !== undefined && opts.target !== null && opts.target !== '') {
      if (!PROPOSAL_TARGET_SET.has(opts.target)) {
        throw makeError(400, `Invalid proposal target filter "${opts.target}"`);
      }
    }
    return this.proposals
      .filter((p) => {
        if (opts.status && p.status !== opts.status) return false;
        if (opts.target && p.target !== opts.target) return false;
        return true;
      })
      .map((p) => cloneJson(p));
  }

  getProposal(id) {
    const cleanId = nfc(id).trim();
    const found = this.proposals.find((p) => p.id === cleanId);
    return found ? cloneJson(found) : null;
  }

  markProposalStatus(id, status, opts = {}) {
    const cleanId = nfc(id).trim();
    const nextStatus = nfc(status).trim();
    if (!PROPOSAL_DECISION_SET.has(nextStatus)) {
      throw makeError(400, `Invalid proposal decision status "${status}"; expected one of ${COLLAB_PROPOSAL_DECISIONS.join(', ')}`);
    }

    const proposal = this.proposals.find((p) => p.id === cleanId);
    if (!proposal) {
      throw makeError(404, `Proposal "${cleanId}" not found`);
    }
    if (proposal.status !== 'pending') {
      throw makeError(409, `Invalid proposal state transition: "${proposal.id}" is already "${proposal.status}"`);
    }

    const options = isPlainObject(opts) ? opts : {};
    const decidedBy = options.decidedBy !== undefined
      ? validateAuthor(options.decidedBy, { allowSystem: true, label: 'decidedBy' })
      : { role: 'human', name: 'studio-user' };
    const note = validateOptionalText(options.note, 'decisionNote', MAX_TEXT_LENGTH);

    const nowMs = this.now();
    proposal.status = nextStatus;
    proposal.updatedAt = nowMs;
    proposal.decidedAt = nowMs;
    proposal.decidedBy = decidedBy;
    proposal.decisionNote = note;
    return cloneJson(proposal);
  }

  postMessage(input) {
    if (!isPlainObject(input)) {
      throw makeError(400, 'Message payload must be a plain object');
    }
    assertAllowedKeys(input, new Set(['author', 'text', 'kind', 'refs']), 'message');
    const author = validateAuthor(input.author, { allowSystem: true, label: 'message.author' });
    const text = validateNonEmptyText(input.text, 'message.text', MAX_TEXT_LENGTH);
    const kind = input.kind === undefined || input.kind === null ? 'chat' : nfc(input.kind).trim();
    if (!MESSAGE_KIND_SET.has(kind)) {
      throw makeError(400, `Invalid message kind "${kind}"; expected one of ${COLLAB_MESSAGE_KINDS.join(', ')}`);
    }
    let refs = null;
    if (input.refs !== undefined && input.refs !== null) {
      assertNoForbiddenKeys(input.refs, 'message.refs');
      refs = cloneJson(input.refs);
    }

    const seq = this._nextSeq();
    const message = {
      id: `msg_${seq}`,
      seq,
      createdAt: this.now(),
      author,
      kind,
      text,
      refs,
    };
    this.messages.push(message);
    if (this.messages.length > this.maxMessages) {
      this.messages.splice(0, this.messages.length - this.maxMessages);
    }
    return cloneJson(message);
  }

  listMessages(opts = {}) {
    const options = isPlainObject(opts) ? opts : {};
    const rawLimit = options.limit ?? 100;
    const rawSince = options.sinceSeq ?? 0;
    const limit = Number(rawLimit);
    const sinceSeq = Number(rawSince);
    if (!Number.isInteger(limit) || limit < 1 || limit > this.maxMessages) {
      throw makeError(400, `messages limit must be an integer in [1, ${this.maxMessages}]`);
    }
    if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
      throw makeError(400, 'messages sinceSeq must be an integer >= 0');
    }
    const filtered = this.messages.filter((m) => m.seq > sinceSeq);
    return filtered.slice(-limit).map((m) => cloneJson(m));
  }

  updatePresence(input) {
    if (!isPlainObject(input)) {
      throw makeError(400, 'Presence payload must be a plain object');
    }
    assertAllowedKeys(
      input,
      new Set(['id', 'role', 'name', 'activeFrame', 'activeNodeId', 'status', 'capabilities']),
      'presence',
    );
    const id = validateNonEmptyText(input.id, 'presence.id', MAX_NAME_LENGTH);
    if (FORBIDDEN_KEYS.has(id)) {
      throw makeError(400, `Forbidden presence.id "${id}"`);
    }
    const role = nfc(input.role).trim();
    if (role !== 'human' && role !== 'agent') {
      throw makeError(400, 'presence.role must be "human" or "agent"');
    }
    const name = validateNonEmptyText(input.name, 'presence.name', MAX_NAME_LENGTH);

    const activeFrame = input.activeFrame === undefined || input.activeFrame === null ? 0 : input.activeFrame;
    if (typeof activeFrame !== 'number' || !Number.isInteger(activeFrame) || activeFrame < 0) {
      throw makeError(400, 'presence.activeFrame must be an integer >= 0');
    }
    let activeNodeId = null;
    if (input.activeNodeId !== undefined && input.activeNodeId !== null) {
      if (typeof input.activeNodeId !== 'string') {
        throw makeError(400, 'presence.activeNodeId must be a string or null');
      }
      const trimmed = nfc(input.activeNodeId).trim();
      if (FORBIDDEN_KEYS.has(trimmed)) {
        throw makeError(400, `Forbidden presence.activeNodeId "${trimmed}"`);
      }
      activeNodeId = trimmed || null;
    }

    const status = input.status === undefined || input.status === null ? 'idle' : nfc(input.status).trim();
    if (!PRESENCE_STATUS_SET.has(status)) {
      throw makeError(400, `Invalid presence status "${status}"; expected one of ${COLLAB_PRESENCE_STATUSES.join(', ')}`);
    }

    let capabilities = [];
    if (input.capabilities !== undefined && input.capabilities !== null) {
      if (!Array.isArray(input.capabilities) || input.capabilities.length > 32) {
        throw makeError(400, 'presence.capabilities must be an array of <= 32 strings');
      }
      capabilities = input.capabilities.map((c) => validateNonEmptyText(c, 'presence.capability', 64));
    }

    const entry = {
      id,
      role,
      name,
      activeFrame,
      activeNodeId,
      status,
      capabilities,
      lastSeenAt: this.now(),
    };
    this.presence.set(id, entry);
    return cloneJson(entry);
  }

  removePresence(id) {
    const cleanId = nfc(id).trim();
    return this.presence.delete(cleanId);
  }

  getActivePresence(nowMs = this.now(), ttlMs = 30_000) {
    const t = Number.isFinite(nowMs) ? nowMs : this.now();
    const ttl = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : 30_000;
    const active = [];
    for (const [id, entry] of this.presence.entries()) {
      if (t - entry.lastSeenAt > ttl) {
        this.presence.delete(id);
      } else {
        active.push(cloneJson(entry));
      }
    }
    return active;
  }

  getState(nowMs = this.now()) {
    return {
      version: COLLAB_SIDECAR_VERSION,
      scenePath: this.scenePath,
      collabPath: this.collabPath,
      seq: this.seq,
      history: this.getHistory(),
      annotations: this.annotations.map((a) => cloneJson(a)),
      proposals: this.proposals.map((p) => cloneJson(p)),
      messages: this.messages.map((m) => cloneJson(m)),
      presence: this.getActivePresence(nowMs),
    };
  }
}

export default CollabStore;

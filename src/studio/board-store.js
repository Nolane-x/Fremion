/**
 * Fremion Studio — Disk-Persisted Storyboard Board Store (`W11-M1`, `ADR-049`)
 *
 * Strictly 1-way Excalidraw v2 storyboard store managing `<sceneDir>/board.excalidraw`:
 * - Independent from `scene.js` and `CollabStore` (own max-100 Undo/Redo stack)
 * - Strict validation of all 9 Excalidraw element types, finite geometry, nesting depth,
 *   prototype-pollution keys, and NFC Unicode normalization on all strings
 * - Deterministic IDs, seeds, versions, and versionNonces powered by
 *   `deriveSeed` / `createPrng` (`Mulberry32`) and monotonic `seq` (no wall-clock or unseeded RNG)
 * - Windows-safe containment + atomic temp-file write + rename retry + serialized write queue
 * - 1-way compilation to runnable ESM scene modules strictly under workspace `scenes/`
 */

import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createPrng, deriveSeed } from '../core/prng.js';
import {
  excalidrawToSceneSpec,
  generateSceneModule,
  normalizeExcalidrawDocument,
} from '../bridge/excalidraw-codec.js';

export const BOARD_FILENAME = 'board.excalidraw';
export const BOARD_FORMAT_VERSION = 1;
export const BOARD_MAX_ELEMENTS = 5000;
export const BOARD_MAX_HISTORY = 100;
export const BOARD_MAX_TEXT_LENGTH = 4000;
export const BOARD_MAX_NOTE_LENGTH = 2000;
export const BOARD_MAX_NAME_LENGTH = 120;
export const BOARD_MAX_CUSTOM_STRING_LENGTH = 8000;
export const BOARD_MAX_POINTS = 10_000;
export const BOARD_MAX_PRESSURES = 10_000;
export const BOARD_MAX_GROUP_IDS = 64;
export const BOARD_MAX_BOUND_ELEMENTS = 128;
export const BOARD_MAX_FILES = 64;
export const BOARD_MAX_FILE_DATA_URL_LENGTH = 4_000_000;
export const BOARD_MAX_FILES_TOTAL_LENGTH = 8_000_000;
export const BOARD_MAX_COORD = 1_000_000;
export const BOARD_MAX_DIM = 1_000_000;
export const BOARD_MAX_SAFE_COUNTER = Number.MAX_SAFE_INTEGER - 1_000_000;
export const BOARD_MAX_DEPTH = 24;
export const BOARD_DEFAULT_FRAME_WIDTH = 1920;
export const BOARD_DEFAULT_FRAME_HEIGHT = 1080;
export const BOARD_DEFAULT_FRAME_GAP = 160;
export const BOARD_DEFAULT_SEED = 1101;

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const BASE64_DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,[A-Za-z0-9+/]+={0,2}$/;
const ALLOWED_ACCENTS = new Set(['blue', 'amber']);

export const BOARD_ELEMENT_TYPES = Object.freeze([
  'frame',
  'rectangle',
  'ellipse',
  'diamond',
  'text',
  'line',
  'arrow',
  'freedraw',
  'image',
]);

const ELEMENT_TYPE_SET = new Set(BOARD_ELEMENT_TYPES);
const POINT_REQUIRED_TYPES = new Set(['line', 'arrow', 'freedraw']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function truncateCodePoints(str, max) {
  const s = nfc(str);
  if (s.length <= max) return s;
  return Array.from(s).slice(0, max).join('');
}

function compareAsciiId(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function makeError(statusCode, message) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  return err;
}

function assertSafeCounter(raw, label, min = 0) {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > BOARD_MAX_SAFE_COUNTER) {
    throw makeError(400, `${label} must be an integer in [${min}, ${BOARD_MAX_SAFE_COUNTER}]`);
  }
  return Object.is(raw, -0) ? 0 : raw;
}

function nextSafeCounter(current, label) {
  const base = assertSafeCounter(current, label, 0);
  const next = base + 1;
  if (!Number.isSafeInteger(next) || next > BOARD_MAX_SAFE_COUNTER) {
    throw makeError(409, `${label} saturated safe integer limit (${BOARD_MAX_SAFE_COUNTER})`);
  }
  return next;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function normalizePathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Canonicalize a filesystem path across OS symlink / short-path aliases
 * (e.g. macOS `/var` -> `/private/var`, Windows 8.3 `RUNNER~1` -> `runneradmin`).
 * Walks up to the nearest existing ancestor, resolves it with `realpathSync.native`
 * (falling back to `realpathSync`), and re-joins any non-existent trailing segments.
 */
export function canonicalizePath(targetPath) {
  const resolved = path.resolve(targetPath);
  const trailing = [];
  let current = resolved;
  const realpathFn = typeof fsSync.realpathSync?.native === 'function'
    ? fsSync.realpathSync.native
    : fsSync.realpathSync;
  while (true) {
    try {
      const real = realpathFn(current);
      return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        return resolved;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailing.push(path.basename(current));
      current = parent;
    }
  }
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

function toPosixRel(baseDir, targetPath) {
  return path.relative(path.resolve(baseDir), path.resolve(targetPath)).split(path.sep).join('/');
}

function hasWindowsReservedSegment(relOrName) {
  const clean = nfc(relOrName || '').trim();
  if (!clean) return false;
  return clean.split(/[\\/]+/).some((seg) => seg && WINDOWS_RESERVED_BASENAME_RE.test(seg));
}

function hasBadNtfsSegment(relOrName) {
  const clean = nfc(relOrName || '');
  if (!clean) return false;
  return clean.split(/[\\/]+/).some((seg) => seg && (seg.endsWith('.') || seg.endsWith(' ')));
}

function hasNtfsAds(rawPath, { allowDrivePrefix = false } = {}) {
  const str = String(rawPath ?? '');
  const probe = allowDrivePrefix ? str.replace(/^[A-Za-z]:/, '') : str;
  return probe.includes(':');
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

function sanitizeAndValidatePlain(value, label = 'payload', depth = 0, opts = {}) {
  if (depth > BOARD_MAX_DEPTH) {
    throw makeError(400, `${label} exceeds maximum nesting depth (${BOARD_MAX_DEPTH})`);
  }
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    const normalized = value.normalize('NFC');
    const maxLen = opts.maxStringLength ?? BOARD_MAX_CUSTOM_STRING_LENGTH;
    if (Number.isFinite(maxLen) && normalized.length > maxLen) {
      throw makeError(400, `${label} exceeds maximum string length (${maxLen})`);
    }
    return normalized;
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw makeError(400, `${label} must not contain non-finite numbers`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = sanitizeAndValidatePlain(value[i], `${label}[${i}]`, depth + 1, opts);
    }
    return out;
  }
  if (!isPlainObject(value)) {
    throw makeError(400, `${label} must contain only plain objects, arrays, and JSON primitives`);
  }
  const out = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    const cleanKey = nfc(key);
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(cleanKey)) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    if (value[key] === undefined) continue;
    out[cleanKey] = sanitizeAndValidatePlain(value[key], `${label}.${cleanKey}`, depth + 1, opts);
  }
  return out;
}

function assertAllowedKeys(obj, allowedSet, label) {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    if (!allowedSet.has(key)) {
      throw makeError(400, `Unknown field "${key}" in ${label}`);
    }
  }
}

function validateFiniteNumber(raw, label, { min = -Infinity, max = Infinity } = {}) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw makeError(400, `${label} must be a finite number`);
  }
  if (raw < min || raw > max) {
    throw makeError(400, `${label} must be in [${min}, ${max}], got ${raw}`);
  }
  return Object.is(raw, -0) ? 0 : raw;
}

function validateInteger(raw, label, { min = -Infinity, max = Infinity } = {}) {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw makeError(400, `${label} must be an integer`);
  }
  if (raw < min || raw > max) {
    throw makeError(400, `${label} must be in [${min}, ${max}], got ${raw}`);
  }
  return Object.is(raw, -0) ? 0 : raw;
}

function validatePoints(rawPoints, label) {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    throw makeError(400, `${label}.points must be a non-empty array of [x, y] pairs`);
  }
  if (rawPoints.length > BOARD_MAX_POINTS) {
    throw makeError(400, `${label}.points exceeds maximum length (${BOARD_MAX_POINTS})`);
  }
  const out = new Array(rawPoints.length);
  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    if (!Array.isArray(pt) || pt.length < 2) {
      throw makeError(400, `${label}.points[${i}] must be a [x, y] pair`);
    }
    const px = validateFiniteNumber(pt[0], `${label}.points[${i}][0]`, { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });
    const py = validateFiniteNumber(pt[1], `${label}.points[${i}][1]`, { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });
    out[i] = [px, py];
  }
  return out;
}

function computePointsSpan(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  return {
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function validateBinding(rawBinding, label) {
  if (rawBinding === null || rawBinding === undefined) return null;
  if (!isPlainObject(rawBinding)) {
    throw makeError(400, `${label} must be a plain object or null`);
  }
  const clean = sanitizeAndValidatePlain(rawBinding, label, 1);
  if (typeof clean.elementId !== 'string' || !clean.elementId.trim()) {
    throw makeError(400, `${label}.elementId must be a non-empty string`);
  }
  return {
    elementId: clean.elementId.trim(),
    focus: clean.focus !== undefined ? validateFiniteNumber(clean.focus, `${label}.focus`) : 0,
    gap: clean.gap !== undefined ? validateFiniteNumber(clean.gap, `${label}.gap`, { min: 0 }) : 4,
  };
}

export function normalizeBoardMeta(rawMeta, defaults = {}) {
  const src = rawMeta === undefined || rawMeta === null ? {} : rawMeta;
  if (!isPlainObject(src)) {
    throw makeError(400, 'customData.fremionBoard must be a plain object');
  }
  const clean = sanitizeAndValidatePlain(src, 'customData.fremionBoard', 1);
  const defaultAuthor = defaults.author === 'agent' ? 'agent' : 'human';
  const defaultDraft = defaults.draft === true;
  const defaultAuthorName = truncateCodePoints(
    defaults.authorName ?? (defaultAuthor === 'agent' ? 'fremion-agent' : 'studio-user'),
    BOARD_MAX_NAME_LENGTH,
  );
  const defaultNote = truncateCodePoints(defaults.note ?? '', BOARD_MAX_NOTE_LENGTH);
  const defaultFrameIndex = defaults.frameIndex ?? null;

  if (clean.author !== undefined && typeof clean.author !== 'string') {
    throw makeError(400, 'customData.fremionBoard.author must be "agent" or "human"');
  }
  const author = clean.author !== undefined ? nfc(clean.author).trim() : defaultAuthor;
  if (author !== 'agent' && author !== 'human') {
    throw makeError(400, `customData.fremionBoard.author must be "agent" or "human", got "${author}"`);
  }

  const draft = clean.draft !== undefined ? clean.draft : defaultDraft;
  if (typeof draft !== 'boolean') {
    throw makeError(400, 'customData.fremionBoard.draft must be a boolean');
  }

  if (clean.authorName !== undefined && typeof clean.authorName !== 'string') {
    throw makeError(400, 'customData.fremionBoard.authorName must be a string');
  }
  const authorName = clean.authorName !== undefined ? nfc(clean.authorName) : defaultAuthorName;
  if (typeof authorName !== 'string' || authorName.length > BOARD_MAX_NAME_LENGTH) {
    throw makeError(400, `customData.fremionBoard.authorName must be a string <= ${BOARD_MAX_NAME_LENGTH} chars`);
  }

  if (clean.note !== undefined && typeof clean.note !== 'string') {
    throw makeError(400, 'customData.fremionBoard.note must be a string');
  }
  const note = clean.note !== undefined ? nfc(clean.note) : defaultNote;
  if (typeof note !== 'string' || note.length > BOARD_MAX_NOTE_LENGTH) {
    throw makeError(400, `customData.fremionBoard.note must be a string <= ${BOARD_MAX_NOTE_LENGTH} chars`);
  }

  let frameIndex = clean.frameIndex !== undefined ? clean.frameIndex : defaultFrameIndex;
  if (frameIndex !== null && frameIndex !== undefined) {
    if (typeof frameIndex !== 'number' || !Number.isInteger(frameIndex) || frameIndex < 0) {
      throw makeError(400, 'customData.fremionBoard.frameIndex must be a non-negative integer or null');
    }
  } else {
    frameIndex = null;
  }

  const out = {
    author,
    draft,
    authorName,
    note,
    frameIndex,
  };
  if (clean.accent !== undefined && clean.accent !== null) {
    if (typeof clean.accent !== 'string' || !ALLOWED_ACCENTS.has(nfc(clean.accent).trim())) {
      throw makeError(400, 'customData.fremionBoard.accent must be "blue" or "amber"');
    }
    out.accent = nfc(clean.accent).trim();
  }
  return out;
}

export function createEmptyBoardDocument({
  seq = 0,
  frameWidth = BOARD_DEFAULT_FRAME_WIDTH,
  frameHeight = BOARD_DEFAULT_FRAME_HEIGHT,
} = {}) {
  return {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements: [],
    appState: {
      viewBackgroundColor: '#060608',
      gridSize: 20,
      fremionBoard: {
        version: BOARD_FORMAT_VERSION,
        seq: Number.isInteger(seq) && seq >= 0 ? seq : 0,
        frameWidth: Number.isFinite(frameWidth) && frameWidth > 0 ? frameWidth : BOARD_DEFAULT_FRAME_WIDTH,
        frameHeight: Number.isFinite(frameHeight) && frameHeight > 0 ? frameHeight : BOARD_DEFAULT_FRAME_HEIGHT,
      },
    },
    files: {},
  };
}

function deterministicElementNumbers(baseSeed, key, version = 1) {
  const seed = deriveSeed(baseSeed, `el:${key}`);
  const prng = createPrng(deriveSeed(seed, `v:${version}`));
  const versionNonce = Math.max(1, prng.int(1, 2_000_000_000));
  return { seed, versionNonce };
}

function deterministicElementId(baseSeed, seq, type) {
  const token = deriveSeed(baseSeed, `id:${seq}:${type}`).toString(36).padStart(7, '0');
  return `bd_${seq}_${token}`;
}

export function validateBoardElement(rawEl, idx, opts = {}) {
  if (!isPlainObject(rawEl)) {
    throw makeError(400, `elements[${idx}] must be a plain object`);
  }
  const clean = sanitizeAndValidatePlain(rawEl, `elements[${idx}]`, 0);
  const type = clean.type;
  if (typeof type !== 'string' || !ELEMENT_TYPE_SET.has(type)) {
    throw makeError(400, `elements[${idx}].type "${String(type)}" is not one of: ${BOARD_ELEMENT_TYPES.join(', ')}`);
  }

  let id = clean.id;
  if (id !== undefined && id !== null) {
    if (typeof id !== 'string' || !id.trim()) {
      throw makeError(400, `elements[${idx}].id must be a non-empty string`);
    }
    id = id.trim();
    if (FORBIDDEN_KEYS.has(id)) {
      throw makeError(400, `Forbidden element id "${id}"`);
    }
    if (id.length > 128) {
      throw makeError(400, `elements[${idx}].id exceeds maximum length (128)`);
    }
  } else if (typeof opts.generateId === 'function') {
    id = opts.generateId(type, idx);
  } else {
    throw makeError(400, `elements[${idx}].id is required`);
  }

  const label = `element "${id}"`;
  const x = validateFiniteNumber(clean.x, `${label}.x`, { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });
  const y = validateFiniteNumber(clean.y, `${label}.y`, { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });

  let points;
  if (POINT_REQUIRED_TYPES.has(type)) {
    points = validatePoints(clean.points, label);
  } else if (clean.points !== undefined && clean.points !== null) {
    points = validatePoints(clean.points, label);
  }

  const defaultSpan = points ? computePointsSpan(points) : { width: 0, height: 0 };
  const width = clean.width !== undefined
    ? validateFiniteNumber(clean.width, `${label}.width`, { min: 0, max: BOARD_MAX_DIM })
    : validateFiniteNumber(defaultSpan.width, `${label}.width`, { min: 0, max: BOARD_MAX_DIM });
  const height = clean.height !== undefined
    ? validateFiniteNumber(clean.height, `${label}.height`, { min: 0, max: BOARD_MAX_DIM })
    : validateFiniteNumber(defaultSpan.height, `${label}.height`, { min: 0, max: BOARD_MAX_DIM });
  const angle = clean.angle !== undefined
    ? validateFiniteNumber(clean.angle, `${label}.angle`)
    : 0;
  const opacity = clean.opacity !== undefined
    ? validateFiniteNumber(clean.opacity, `${label}.opacity`, { min: 0, max: 100 })
    : 100;
  const strokeWidth = clean.strokeWidth !== undefined
    ? validateFiniteNumber(clean.strokeWidth, `${label}.strokeWidth`, { min: 0, max: 100 })
    : 2;
  const fontSize = clean.fontSize !== undefined
    ? validateFiniteNumber(clean.fontSize, `${label}.fontSize`, { min: 1, max: 512 })
    : 28;

  if (clean.name !== undefined && clean.name !== null) {
    if (typeof clean.name !== 'string' || clean.name.length > BOARD_MAX_TEXT_LENGTH) {
      throw makeError(400, `${label}.name must be a string <= ${BOARD_MAX_TEXT_LENGTH} chars`);
    }
  }
  if (clean.text !== undefined && clean.text !== null) {
    if (typeof clean.text !== 'string' || clean.text.length > BOARD_MAX_TEXT_LENGTH) {
      throw makeError(400, `${label}.text must be a string <= ${BOARD_MAX_TEXT_LENGTH} chars`);
    }
  }
  if (clean.originalText !== undefined && clean.originalText !== null) {
    if (typeof clean.originalText !== 'string' || clean.originalText.length > BOARD_MAX_TEXT_LENGTH) {
      throw makeError(400, `${label}.originalText must be a string <= ${BOARD_MAX_TEXT_LENGTH} chars`);
    }
  }

  const baseSeed = opts.baseSeed ?? BOARD_DEFAULT_SEED;
  const version = clean.version !== undefined
    ? assertSafeCounter(clean.version, `${label}.version`, 1)
    : 1;
  const detNums = deterministicElementNumbers(baseSeed, id, version);
  const seed = Number.isInteger(clean.seed) && clean.seed >= 0 ? clean.seed : detNums.seed;
  const versionNonce = Number.isInteger(clean.versionNonce) && clean.versionNonce >= 0
    ? clean.versionNonce
    : detNums.versionNonce;

  const rawCustomData = clean.customData !== undefined && clean.customData !== null ? clean.customData : {};
  if (!isPlainObject(rawCustomData)) {
    throw makeError(400, `${label}.customData must be a plain object`);
  }
  const nextCustomData = { ...rawCustomData };
  if (rawCustomData.fremion !== undefined && rawCustomData.fremion !== null && !isPlainObject(rawCustomData.fremion)) {
    throw makeError(400, `${label}.customData.fremion must be a plain object`);
  }
  nextCustomData.fremionBoard = normalizeBoardMeta(rawCustomData.fremionBoard, opts.metaDefaults);

  let groupIds = [];
  if (clean.groupIds !== undefined && clean.groupIds !== null) {
    if (!Array.isArray(clean.groupIds)) {
      throw makeError(400, `${label}.groupIds must be an array of strings`);
    }
    if (clean.groupIds.length > BOARD_MAX_GROUP_IDS) {
      throw makeError(400, `${label}.groupIds exceeds maximum length (${BOARD_MAX_GROUP_IDS})`);
    }
    groupIds = clean.groupIds.map((g, gIdx) => {
      if (typeof g !== 'string' || !g.trim()) {
        throw makeError(400, `${label}.groupIds[${gIdx}] must be a non-empty string`);
      }
      if (g.length > 128) {
        throw makeError(400, `${label}.groupIds[${gIdx}] exceeds maximum length (128)`);
      }
      return g.trim();
    });
  }

  let boundElements = null;
  if (clean.boundElements !== undefined && clean.boundElements !== null) {
    if (!Array.isArray(clean.boundElements)) {
      throw makeError(400, `${label}.boundElements must be an array or null`);
    }
    if (clean.boundElements.length > BOARD_MAX_BOUND_ELEMENTS) {
      throw makeError(400, `${label}.boundElements exceeds maximum length (${BOARD_MAX_BOUND_ELEMENTS})`);
    }
    boundElements = clean.boundElements.map((b, bIdx) => {
      if (!isPlainObject(b) || typeof b.id !== 'string' || !b.id.trim() || typeof b.type !== 'string' || !b.type.trim()) {
        throw makeError(400, `${label}.boundElements[${bIdx}] must be { id: string, type: string }`);
      }
      if (b.id.length > 128 || b.type.length > 64) {
        throw makeError(400, `${label}.boundElements[${bIdx}] field exceeds maximum length`);
      }
      return { id: b.id.trim(), type: b.type.trim() };
    });
  }

  const out = {
    ...clean,
    id,
    type,
    x,
    y,
    width,
    height,
    angle,
    opacity,
    strokeColor: typeof clean.strokeColor === 'string' && clean.strokeColor.trim() ? clean.strokeColor : '#F5F5F7',
    backgroundColor: typeof clean.backgroundColor === 'string' && clean.backgroundColor.trim() ? clean.backgroundColor : 'transparent',
    fillStyle: typeof clean.fillStyle === 'string' && clean.fillStyle.trim() ? clean.fillStyle : 'solid',
    strokeWidth,
    strokeStyle: typeof clean.strokeStyle === 'string' && clean.strokeStyle.trim() ? clean.strokeStyle : 'solid',
    roughness: clean.roughness !== undefined ? validateFiniteNumber(clean.roughness, `${label}.roughness`, { min: 0, max: 5 }) : 0,
    roundness: clean.roundness === undefined ? null : clean.roundness,
    seed,
    version,
    versionNonce,
    isDeleted: clean.isDeleted === true,
    groupIds,
    frameId: typeof clean.frameId === 'string' && clean.frameId.trim() ? clean.frameId.trim() : null,
    boundElements,
    updated: clean.updated !== undefined
      ? assertSafeCounter(clean.updated, `${label}.updated`, 0)
      : version,
    link: typeof clean.link === 'string' ? clean.link : null,
    locked: clean.locked === true,
    customData: nextCustomData,
  };

  if (points !== undefined) {
    out.points = points;
  }
  if (type === 'frame') {
    out.name = typeof clean.name === 'string' ? clean.name : `Frame ${idx + 1}`;
  } else if (clean.name !== undefined && clean.name !== null) {
    out.name = clean.name;
  }
  if (type === 'text') {
    const txt = typeof clean.text === 'string' ? clean.text : '';
    out.text = txt;
    out.originalText = typeof clean.originalText === 'string' ? clean.originalText : txt;
    out.fontSize = fontSize;
    out.fontFamily = Number.isInteger(clean.fontFamily) ? clean.fontFamily : 2;
    out.textAlign = typeof clean.textAlign === 'string' ? clean.textAlign : 'left';
    out.verticalAlign = typeof clean.verticalAlign === 'string' ? clean.verticalAlign : 'top';
    out.lineHeight = clean.lineHeight !== undefined
      ? validateFiniteNumber(clean.lineHeight, `${label}.lineHeight`, { min: 0.5, max: 4 })
      : 1.25;
    out.containerId = typeof clean.containerId === 'string' && clean.containerId.trim() ? clean.containerId.trim() : null;
  } else if (clean.fontSize !== undefined) {
    out.fontSize = fontSize;
  }
  if (type === 'line' || type === 'arrow') {
    out.startBinding = validateBinding(clean.startBinding, `${label}.startBinding`);
    out.endBinding = validateBinding(clean.endBinding, `${label}.endBinding`);
    out.startArrowhead = typeof clean.startArrowhead === 'string' ? clean.startArrowhead : null;
    out.endArrowhead = typeof clean.endArrowhead === 'string'
      ? clean.endArrowhead
      : (type === 'arrow' ? 'arrow' : null);
  }
  if (type === 'freedraw') {
    if (clean.pressures !== undefined) {
      if (!Array.isArray(clean.pressures)) {
        throw makeError(400, `${label}.pressures must be an array`);
      }
      if (clean.pressures.length > BOARD_MAX_PRESSURES) {
        throw makeError(400, `${label}.pressures exceeds maximum length (${BOARD_MAX_PRESSURES})`);
      }
      out.pressures = clean.pressures.map((p, pIdx) => validateFiniteNumber(p, `${label}.pressures[${pIdx}]`, { min: 0, max: 10 }));
    } else {
      out.pressures = [];
    }
    out.simulatePressure = clean.simulatePressure === true;
  }
  if (type === 'image') {
    out.fileId = typeof clean.fileId === 'string' && clean.fileId.trim() ? clean.fileId.trim() : null;
    out.status = typeof clean.status === 'string' ? clean.status : 'saved';
    out.scale = Array.isArray(clean.scale) && clean.scale.length === 2
      ? [
          validateFiniteNumber(clean.scale[0], `${label}.scale[0]`),
          validateFiniteNumber(clean.scale[1], `${label}.scale[1]`),
        ]
      : [1, 1];
  }

  return out;
}

export function validateBoardDocument(rawDoc, opts = {}) {
  let doc = rawDoc;
  if (typeof rawDoc === 'string') {
    try {
      doc = JSON.parse(rawDoc);
    } catch (err) {
      throw makeError(400, `Invalid board JSON: ${err.message}`);
    }
  }
  if (!isPlainObject(doc)) {
    throw makeError(400, 'Board document must be a plain JSON object');
  }
  // Validate doc.files separately so valid raster base64 dataURLs (up to 4MB) are not rejected by generic string caps
  const rawDocFiles = doc.files;
  const docWithoutFiles = {};
  for (const key of Object.getOwnPropertyNames(doc)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in board`);
    }
    if (key === 'files') continue;
    docWithoutFiles[key] = doc[key];
  }
  const clean = sanitizeAndValidatePlain(docWithoutFiles, 'board', 0);
  if (clean.type !== 'excalidraw') {
    throw makeError(400, `Board document type must be "excalidraw", got ${JSON.stringify(clean.type)}`);
  }
  if (clean.version !== 2) {
    throw makeError(400, `Board document version must be 2, got ${JSON.stringify(clean.version)}`);
  }
  if (!Array.isArray(clean.elements)) {
    throw makeError(400, 'Board document "elements" must be an array');
  }
  if (clean.elements.length > BOARD_MAX_ELEMENTS) {
    throw makeError(400, `Board exceeds maximum element count (${BOARD_MAX_ELEMENTS})`);
  }

  const elements = clean.elements.map((el, idx) => validateBoardElement(el, idx, opts));
  const seenIds = new Set();
  for (const el of elements) {
    if (seenIds.has(el.id)) {
      throw makeError(400, `Duplicate element id "${el.id}" in board document`);
    }
    seenIds.add(el.id);
  }

  const rawAppState = clean.appState !== undefined ? clean.appState : {};
  if (!isPlainObject(rawAppState)) {
    throw makeError(400, 'Board document "appState" must be a plain object');
  }
  const rawBoardState = rawAppState.fremionBoard !== undefined ? rawAppState.fremionBoard : {};
  if (!isPlainObject(rawBoardState)) {
    throw makeError(400, 'Board document "appState.fremionBoard" must be a plain object');
  }
  const seqVal = rawBoardState.seq !== undefined
    ? assertSafeCounter(rawBoardState.seq, 'appState.fremionBoard.seq', 0)
    : 0;
  const frameWidth = rawBoardState.frameWidth !== undefined
    ? validateFiniteNumber(rawBoardState.frameWidth, 'appState.fremionBoard.frameWidth', { min: 160, max: 7680 })
    : BOARD_DEFAULT_FRAME_WIDTH;
  const frameHeight = rawBoardState.frameHeight !== undefined
    ? validateFiniteNumber(rawBoardState.frameHeight, 'appState.fremionBoard.frameHeight', { min: 90, max: 4320 })
    : BOARD_DEFAULT_FRAME_HEIGHT;

  const appState = {
    ...rawAppState,
    viewBackgroundColor: typeof rawAppState.viewBackgroundColor === 'string' && rawAppState.viewBackgroundColor.trim()
      ? rawAppState.viewBackgroundColor
      : '#060608',
    gridSize: rawAppState.gridSize === null
      ? null
      : (rawAppState.gridSize !== undefined
          ? validateFiniteNumber(rawAppState.gridSize, 'appState.gridSize', { min: 4, max: 200 })
          : 20),
    fremionBoard: {
      version: BOARD_FORMAT_VERSION,
      seq: seqVal,
      frameWidth,
      frameHeight,
    },
  };

  const rawFiles = rawDocFiles !== undefined ? rawDocFiles : {};
  if (!isPlainObject(rawFiles)) {
    throw makeError(400, 'Board document "files" must be a plain object');
  }
  const fileKeys = Object.getOwnPropertyNames(rawFiles);
  if (fileKeys.length > BOARD_MAX_FILES) {
    throw makeError(400, `Board "files" exceeds maximum entry count (${BOARD_MAX_FILES})`);
  }
  const files = {};
  let totalFilesBytes = 0;
  for (const rawFid of fileKeys) {
    const cleanFid = nfc(rawFid);
    if (FORBIDDEN_KEYS.has(rawFid) || FORBIDDEN_KEYS.has(cleanFid)) {
      throw makeError(400, `Forbidden key "${rawFid}" in board.files`);
    }
    const rawEntry = rawFiles[rawFid];
    if (!isPlainObject(rawEntry)) {
      throw makeError(400, `Board files["${cleanFid}"] must be a plain object`);
    }
    // Sanitize all metadata fields except dataURL with normal string cap
    const entryMetaRaw = {};
    for (const ek of Object.getOwnPropertyNames(rawEntry)) {
      if (FORBIDDEN_KEYS.has(ek) || FORBIDDEN_KEYS.has(nfc(ek))) {
        throw makeError(400, `Forbidden key "${ek}" in board.files["${cleanFid}"]`);
      }
      if (ek === 'dataURL') continue;
      entryMetaRaw[ek] = rawEntry[ek];
    }
    const entryMeta = sanitizeAndValidatePlain(entryMetaRaw, `board.files["${cleanFid}"]`, 1);
    const mimeType = entryMeta.mimeType !== undefined ? nfc(entryMeta.mimeType).trim().toLowerCase() : '';
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      throw makeError(400, `Board files["${cleanFid}"].mimeType must be one of: ${[...ALLOWED_IMAGE_MIME_TYPES].join(', ')}`);
    }
    const dataURL = rawEntry.dataURL;
    if (typeof dataURL !== 'string' || !dataURL) {
      throw makeError(400, `Board files["${cleanFid}"].dataURL must be a non-empty base64 data URL`);
    }
    if (dataURL.length > BOARD_MAX_FILE_DATA_URL_LENGTH) {
      throw makeError(400, `Board files["${cleanFid}"].dataURL exceeds maximum length (${BOARD_MAX_FILE_DATA_URL_LENGTH})`);
    }
    const mimeMatch = BASE64_DATA_URL_RE.exec(dataURL);
    if (!mimeMatch || mimeMatch[1].toLowerCase() !== mimeType) {
      throw makeError(400, `Board files["${cleanFid}"].dataURL must be a valid base64 data URL matching mimeType "${mimeType}"`);
    }
    totalFilesBytes += dataURL.length;
    if (totalFilesBytes > BOARD_MAX_FILES_TOTAL_LENGTH) {
      throw makeError(400, `Board "files" exceeds total size limit (${BOARD_MAX_FILES_TOTAL_LENGTH} chars)`);
    }
    files[cleanFid] = {
      ...entryMeta,
      id: typeof entryMeta.id === 'string' && entryMeta.id.trim() ? entryMeta.id.trim() : cleanFid,
      mimeType,
      dataURL,
    };
  }

  return {
    type: 'excalidraw',
    version: 2,
    source: typeof clean.source === 'string' && clean.source.trim() ? clean.source : 'fremion-studio',
    elements,
    appState,
    files,
  };
}

export function resolveBoardPath(scenePath, fileName = BOARD_FILENAME) {
  if (scenePath === undefined || scenePath === null || scenePath === '') {
    return null;
  }
  if (typeof scenePath !== 'string' || !scenePath.trim() || scenePath.includes('\0')) {
    throw makeError(400, 'Invalid scenePath for board resolution');
  }
  if (hasNtfsAds(scenePath, { allowDrivePrefix: true })) {
    throw makeError(400, 'NTFS alternate data stream syntax is forbidden in scenePath');
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(scenePath)) {
    throw makeError(403, 'Path traversal is forbidden in scenePath');
  }
  if (typeof fileName !== 'string' || !fileName.trim() || fileName.includes('\0')) {
    throw makeError(400, 'Invalid board filename');
  }
  const cleanFileName = nfc(fileName).trim();
  if (
    cleanFileName === '.'
    || cleanFileName === '..'
    || cleanFileName.includes('/')
    || cleanFileName.includes('\\')
    || cleanFileName.includes('..')
    || /\s/.test(cleanFileName)
    || hasNtfsAds(cleanFileName, { allowDrivePrefix: false })
    || hasWindowsReservedSegment(cleanFileName)
    || !cleanFileName.toLowerCase().endsWith('.excalidraw')
  ) {
    throw makeError(400, `Invalid board filename "${fileName}"`);
  }

  const absScenePath = path.resolve(scenePath);
  const rawSceneDir = path.dirname(absScenePath);
  if (!fsSync.existsSync(rawSceneDir)) {
    throw makeError(404, `Scene directory not found: ${path.basename(rawSceneDir)}`);
  }
  let realSceneDir;
  try {
    realSceneDir = canonicalizePath(rawSceneDir);
    if (!fsSync.statSync(realSceneDir).isDirectory()) {
      throw makeError(400, `Scene path parent is not a directory: ${path.basename(rawSceneDir)}`);
    }
  } catch (err) {
    if (err?.statusCode) throw err;
    throw makeError(404, `Scene directory not found: ${path.basename(rawSceneDir)}`);
  }

  const candidate = path.join(realSceneDir, cleanFileName);
  if (!isUnderDir(candidate, realSceneDir)) {
    throw makeError(403, 'Board path escapes scene directory');
  }

  try {
    const lst = fsSync.lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      throw makeError(403, 'Forbidden symbolic link for board file');
    }
    if (lst.isDirectory()) {
      throw makeError(400, 'Board path cannot be a directory');
    }
    if (!lst.isFile()) {
      throw makeError(400, 'Board path must be a regular file');
    }
    if (lst.nlink > 1) {
      throw makeError(403, 'Forbidden hardlink for board file');
    }
    let realTarget;
    try {
      realTarget = canonicalizePath(candidate);
    } catch {
      throw makeError(403, 'Board file target is inaccessible');
    }
    if (!isUnderDir(realTarget, realSceneDir)) {
      throw makeError(403, 'Board file escapes scene directory');
    }
    if (!realTarget.toLowerCase().endsWith('.excalidraw')) {
      throw makeError(403, 'Resolved board file must end with ".excalidraw"');
    }
    return realTarget;
  } catch (err) {
    if (err?.statusCode) throw err;
    if (err?.code !== 'ENOENT') {
      throw makeError(403, 'Board path is inaccessible');
    }
  }

  return candidate;
}

function listFramesFromDoc(doc) {
  const frames = [];
  const els = Array.isArray(doc?.elements) ? doc.elements : [];
  for (const el of els) {
    if (!el || el.isDeleted === true || el.type !== 'frame') continue;
    frames.push({
      id: el.id,
      name: nfc(el.name || el.id),
      x: el.x,
      y: el.y,
      width: el.width ?? BOARD_DEFAULT_FRAME_WIDTH,
      height: el.height ?? BOARD_DEFAULT_FRAME_HEIGHT,
      draft: el.customData?.fremionBoard?.draft === true,
    });
  }
  frames.sort((a, b) => (a.y - b.y) || (a.x - b.x) || compareAsciiId(a.id, b.id));
  return frames.map((f, idx) => ({ ...f, index: idx }));
}

function countDrafts(doc) {
  const els = Array.isArray(doc?.elements) ? doc.elements : [];
  let count = 0;
  for (const el of els) {
    if (el && el.isDeleted !== true && el.customData?.fremionBoard?.draft === true) {
      count += 1;
    }
  }
  return count;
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

export class BoardStore {
  constructor(scenePath = null, opts = {}) {
    let resolvedScenePath = scenePath;
    let options = opts && typeof opts === 'object' ? opts : {};
    if (isPlainObject(scenePath)) {
      options = scenePath;
      resolvedScenePath = options.scenePath ?? null;
    }

    this.maxHistory = Number.isInteger(options.maxHistory) && options.maxHistory > 0
      ? options.maxHistory
      : BOARD_MAX_HISTORY;
    this.baseSeed = Number.isInteger(options.seed) && options.seed >= 0
      ? options.seed
      : BOARD_DEFAULT_SEED;
    this.boardFileName = typeof options.fileName === 'string' && options.fileName.trim()
      ? options.fileName.trim()
      : BOARD_FILENAME;
    this.repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : null;
    this.scenesRoot = options.scenesRoot
      ? path.resolve(options.scenesRoot)
      : (this.repoRoot ? path.join(this.repoRoot, 'scenes') : null);

    this.scenePath = resolvedScenePath ? path.resolve(resolvedScenePath) : null;
    this.boardPath = this.scenePath ? resolveBoardPath(this.scenePath, this.boardFileName) : null;

    this.seq = 0;
    this.doc = createEmptyBoardDocument({ seq: 0 });
    this.loadError = null;
    this._undoStack = [];
    this._redoStack = [];
    this._writeSeq = 0;
    this._saveQueue = Promise.resolve();
    this._opQueue = Promise.resolve();
  }

  _runExclusive(fn) {
    const run = this._opQueue.catch(() => {}).then(fn);
    this._opQueue = run;
    return run;
  }

  get canUndo() {
    return this._undoStack.length > 0;
  }

  get canRedo() {
    return this._redoStack.length > 0;
  }

  get isCorrupted() {
    return this.loadError !== null;
  }

  _assertNotCorrupted(allowRecover = false) {
    if (this.loadError !== null && !allowRecover) {
      throw makeError(409, `Storyboard board is corrupted and read-only: ${this.loadError}`);
    }
  }

  _resetState() {
    this.seq = 0;
    this.doc = createEmptyBoardDocument({ seq: 0 });
    this._undoStack = [];
    this._redoStack = [];
  }

  _pushHistorySnapshot(prevDoc) {
    this._undoStack.push(cloneJson(prevDoc));
    if (this._undoStack.length > this.maxHistory) {
      this._undoStack.splice(0, this._undoStack.length - this.maxHistory);
    }
    this._redoStack = [];
  }

  async _persistDoc(docToWrite) {
    if (!this.boardPath) {
      return null;
    }
    const targetPath = resolveBoardPath(this.scenePath, this.boardFileName);
    this.boardPath = targetPath;
    const jsonText = `${JSON.stringify(docToWrite, null, 2).normalize('NFC')}\n`;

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

  async switchScene(scenePath = null) {
    return await this._runExclusive(async () => {
      // Atomic resolution into locals before mutating instance state
      const nextScenePath = scenePath ? path.resolve(scenePath) : null;
      const nextBoardPath = nextScenePath ? resolveBoardPath(nextScenePath, this.boardFileName) : null;

      this.scenePath = nextScenePath;
      this.boardPath = nextBoardPath;
      this.loadError = null;
      this._resetState();
      try {
        return await this._loadUnlocked();
      } catch (err) {
        // Keep degraded read-only state without wiping the corrupt file on disk
        this.loadError = nfc(err?.message || 'Corrupted storyboard board');
        return {
          ...this.getSnapshot(),
          corrupted: true,
        };
      }
    });
  }

  async load() {
    return await this._runExclusive(async () => await this._loadUnlocked());
  }

  async _loadUnlocked() {
    if (!this.boardPath) {
      this.loadError = null;
      return this.getSnapshot();
    }
    this.boardPath = resolveBoardPath(this.scenePath, this.boardFileName);
    let raw;
    try {
      raw = await fs.readFile(this.boardPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        this.loadError = null;
        this._resetState();
        return this.getSnapshot();
      }
      const code = err?.code ? ` (${err.code})` : '';
      const msg = `Failed to read board file "${path.basename(this.boardPath)}"${code}`;
      this.loadError = nfc(msg);
      throw makeError(err?.statusCode || 500, msg);
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const msg = `Corrupted board JSON at "${path.basename(this.boardPath)}": ${err.message}`;
      this.loadError = nfc(msg);
      this._resetState();
      throw makeError(500, msg);
    }

    let validated;
    try {
      validated = validateBoardDocument(parsed, { baseSeed: this.baseSeed });
    } catch (err) {
      const msg = `Invalid board document at "${path.basename(this.boardPath)}": ${err.message}`;
      this.loadError = nfc(msg);
      this._resetState();
      throw makeError(500, msg);
    }
    this.loadError = null;
    this.doc = validated;
    this.seq = validated.appState.fremionBoard.seq;
    this._undoStack = [];
    this._redoStack = [];
    return this.getSnapshot();
  }

  getSnapshot() {
    const board = cloneJson(this.doc);
    return {
      path: this.boardPath ? path.basename(this.boardPath) : this.boardFileName,
      board,
      frames: listFramesFromDoc(board),
      draftCount: countDrafts(board),
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      seq: this.seq,
      loadError: this.loadError,
    };
  }

  async saveDocument(rawDoc, opts = {}) {
    return await this._runExclusive(async () => {
      if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
        throw makeError(400, 'saveDocument options must be a plain object');
      }
      const options = sanitizeAndValidatePlain(opts ?? {}, 'saveDocument.opts', 0);
      if (options.author !== undefined && options.author !== 'agent' && options.author !== 'human') {
        throw makeError(400, `author must be "agent" or "human", got "${options.author}"`);
      }
      if (options.draft !== undefined && typeof options.draft !== 'boolean') {
        throw makeError(400, 'draft must be a boolean');
      }
      if (options.recover !== undefined && typeof options.recover !== 'boolean') {
        throw makeError(400, 'recover must be a boolean');
      }
      if (options.recordHistory !== undefined && typeof options.recordHistory !== 'boolean') {
        throw makeError(400, 'recordHistory must be a boolean');
      }
      if (options.note !== undefined && typeof options.note !== 'string') {
        throw makeError(400, 'note must be a string');
      }
      if (options.authorName !== undefined && typeof options.authorName !== 'string') {
        throw makeError(400, 'authorName must be a string');
      }

      this._assertNotCorrupted(options.recover === true);

      let localSeq = this.seq;
      const validated = validateBoardDocument(rawDoc, {
        baseSeed: this.baseSeed,
        generateId: (type) => {
          localSeq = nextSafeCounter(localSeq, 'seq');
          return deterministicElementId(this.baseSeed, localSeq, type);
        },
        metaDefaults: {
          author: options.author === 'agent' ? 'agent' : 'human',
          draft: options.draft === true,
          authorName: options.authorName,
          note: options.note,
        },
      });
      const prevDoc = cloneJson(this.doc);
      const prevSeq = this.seq;
      const prevLoadError = this.loadError;
      const prevUndo = this._undoStack.slice();
      const prevRedo = this._redoStack.slice();

      const nextSeq = nextSafeCounter(Math.max(localSeq, validated.appState.fremionBoard.seq), 'seq');
      validated.appState.fremionBoard.seq = nextSeq;
      this.seq = nextSeq;
      this.doc = validated;
      if (options.recordHistory !== false && prevLoadError === null) {
        this._pushHistorySnapshot(prevDoc);
      } else if (prevLoadError !== null) {
        this._undoStack = [];
        this._redoStack = [];
      }

      try {
        await this._persistDoc(this.doc);
        this.loadError = null;
      } catch (err) {
        this.doc = prevDoc;
        this.seq = prevSeq;
        this.loadError = prevLoadError;
        this._undoStack = prevUndo;
        this._redoStack = prevRedo;
        throw err;
      }

      return this.getSnapshot();
    });
  }

  _buildFrameElement({
    id = null,
    name = null,
    x = null,
    y = null,
    width = BOARD_DEFAULT_FRAME_WIDTH,
    height = BOARD_DEFAULT_FRAME_HEIGHT,
    author = 'human',
    draft = false,
    authorName = null,
    note = '',
  } = {}, allocSeq = null, existingElements = null) {
    const baseElements = Array.isArray(existingElements) ? existingElements : this.doc.elements;
    const frames = listFramesFromDoc({ elements: baseElements });
    const nextIndex = frames.length;
    const fw = validateFiniteNumber(width, 'frame.width', { min: 160, max: 7680 });
    const fh = validateFiniteNumber(height, 'frame.height', { min: 90, max: 4320 });

    let fx = x;
    let fy = y;
    if (fx === null || fx === undefined) {
      if (frames.length === 0) {
        fx = 0;
      } else {
        const last = frames[frames.length - 1];
        fx = validateFiniteNumber(last.x + last.width + BOARD_DEFAULT_FRAME_GAP, 'frame.x', { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });
      }
    } else {
      fx = validateFiniteNumber(fx, 'frame.x', { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });
    }
    if (fy === null || fy === undefined) {
      fy = frames.length === 0 ? 0 : validateFiniteNumber(frames[0].y, 'frame.y', { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });
    } else {
      fy = validateFiniteNumber(fy, 'frame.y', { min: -BOARD_MAX_COORD, max: BOARD_MAX_COORD });
    }

    const seq = typeof allocSeq === 'function' ? allocSeq() : nextSafeCounter(this.seq, 'seq');
    const frameId = id !== null && id !== undefined
      ? nfc(id).trim()
      : deterministicElementId(this.baseSeed, seq, 'frame');
    if (!frameId || FORBIDDEN_KEYS.has(frameId)) {
      throw makeError(400, `Invalid frame id "${id}"`);
    }
    if (baseElements.some((el) => el && el.id === frameId)) {
      throw makeError(409, `Frame id "${frameId}" already exists on the storyboard board`);
    }

    const frameTitle = typeof name === 'string' && nfc(name).trim()
      ? nfc(name).trim()
      : `Frame ${nextIndex + 1}`;

    return validateBoardElement(
      {
        id: frameId,
        type: 'frame',
        name: frameTitle,
        x: fx,
        y: fy,
        width: fw,
        height: fh,
        angle: 0,
        opacity: 100,
        strokeColor: '#3F3F46',
        backgroundColor: '#0E0E12',
        strokeWidth: 2,
        customData: {
          fremionBoard: {
            author,
            draft: draft === true,
            authorName: authorName ?? (author === 'agent' ? 'fremion-agent' : 'studio-user'),
            note,
            frameIndex: nextIndex,
          },
        },
      },
      baseElements.length,
      { baseSeed: this.baseSeed },
    );
  }

  async addFrame16x9(opts = {}) {
    return await this._runExclusive(async () => {
      if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
        throw makeError(400, 'addFrame16x9 options must be a plain object');
      }
      this._assertNotCorrupted();
      const options = sanitizeAndValidatePlain(opts ?? {}, 'addFrame16x9', 0);
      if (options.forceAuthor === 'agent' && typeof options.author === 'string' && nfc(options.author).trim() === 'human') {
        throw makeError(403, 'Agent actor cannot create a human-authored frame');
      }
      if (options.author !== undefined && options.author !== 'agent' && options.author !== 'human') {
        throw makeError(400, `author must be "agent" or "human", got "${options.author}"`);
      }
      if (options.draft !== undefined && typeof options.draft !== 'boolean') {
        throw makeError(400, 'draft must be a boolean');
      }
      if (options.note !== undefined && typeof options.note !== 'string') {
        throw makeError(400, 'note must be a string');
      }
      if (options.authorName !== undefined && typeof options.authorName !== 'string') {
        throw makeError(400, 'authorName must be a string');
      }
      if (options.forceAuthor !== undefined && options.forceAuthor !== 'agent' && options.forceAuthor !== 'human') {
        throw makeError(400, 'forceAuthor must be "agent" or "human"');
      }
      if (options.forceDraft !== undefined && typeof options.forceDraft !== 'boolean') {
        throw makeError(400, 'forceDraft must be a boolean');
      }
      if (options.forceDraft === true && options.draft === false) {
        throw makeError(403, 'Agent actor cannot create a non-draft frame');
      }

      const prevDoc = cloneJson(this.doc);
      const prevSeq = this.seq;
      const prevUndo = this._undoStack.slice();
      const prevRedo = this._redoStack.slice();

      let localSeq = prevSeq;
      const effAuthor = options.forceAuthor ?? (options.author === 'agent' ? 'agent' : 'human');
      const effDraft = options.forceDraft ?? (options.draft === true);
      const frameEl = this._buildFrameElement({
        id: options.id ?? null,
        name: options.name ?? options.title ?? null,
        x: options.x ?? null,
        y: options.y ?? null,
        width: options.width ?? BOARD_DEFAULT_FRAME_WIDTH,
        height: options.height ?? BOARD_DEFAULT_FRAME_HEIGHT,
        author: effAuthor,
        draft: effDraft,
        authorName: options.authorName ?? null,
        note: options.note ?? '',
      }, () => {
        localSeq = nextSafeCounter(localSeq, 'seq');
        return localSeq;
      }, this.doc.elements);

      const nextElements = [...this.doc.elements, frameEl];
      if (nextElements.length > BOARD_MAX_ELEMENTS) {
        throw makeError(400, `Board exceeds maximum element count (${BOARD_MAX_ELEMENTS})`);
      }
      this.seq = localSeq;
      this.doc = {
        ...this.doc,
        elements: nextElements,
        appState: {
          ...this.doc.appState,
          fremionBoard: {
            ...this.doc.appState.fremionBoard,
            seq: this.seq,
          },
        },
      };
      this._pushHistorySnapshot(prevDoc);

      try {
        await this._persistDoc(this.doc);
      } catch (err) {
        this.doc = prevDoc;
        this.seq = prevSeq;
        this._undoStack = prevUndo;
        this._redoStack = prevRedo;
        throw err;
      }

      return {
        ...this.getSnapshot(),
        frame: cloneJson(frameEl),
      };
    });
  }

  async upsertElements(rawElements, opts = {}) {
    return await this._runExclusive(async () => {
      if (!Array.isArray(rawElements)) {
        throw makeError(400, 'elements must be an array');
      }
      if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
        throw makeError(400, 'upsertElements options must be a plain object');
      }
      this._assertNotCorrupted();

      const options = sanitizeAndValidatePlain(opts ?? {}, 'upsertElements.opts', 0);
      if (options.forceAuthor === 'agent' && typeof options.author === 'string' && nfc(options.author).trim() === 'human') {
        throw makeError(403, 'Agent actor cannot impersonate author "human"');
      }
      if (options.author !== undefined && options.author !== 'agent' && options.author !== 'human') {
        throw makeError(400, `author must be "agent" or "human", got "${options.author}"`);
      }
      if (options.draft !== undefined && typeof options.draft !== 'boolean') {
        throw makeError(400, 'draft must be a boolean');
      }
      if (options.note !== undefined && typeof options.note !== 'string') {
        throw makeError(400, 'note must be a string');
      }
      if (options.authorName !== undefined && typeof options.authorName !== 'string') {
        throw makeError(400, 'authorName must be a string');
      }
      if (options.deleteIds !== undefined && !Array.isArray(options.deleteIds)) {
        throw makeError(400, 'deleteIds must be an array of element ids');
      }
      if (options.forceAuthor !== undefined && options.forceAuthor !== 'agent' && options.forceAuthor !== 'human') {
        throw makeError(400, 'forceAuthor must be "agent" or "human"');
      }
      if (options.forceDraft !== undefined && typeof options.forceDraft !== 'boolean') {
        throw makeError(400, 'forceDraft must be a boolean');
      }
      if (options.forceDraft === true && options.draft === false) {
        throw makeError(403, 'Agent actor cannot set draft: false');
      }

      const prevDoc = cloneJson(this.doc);
      const prevSeq = this.seq;
      let localSeq = prevSeq;

      const effectiveAuthor = options.forceAuthor ?? (options.author === 'agent' ? 'agent' : 'human');
      const effectiveDraft = options.forceDraft !== undefined ? options.forceDraft : (options.draft === true);
      const metaDefaults = {
        author: effectiveAuthor,
        draft: effectiveDraft,
        authorName: options.authorName ?? (effectiveAuthor === 'agent' ? 'fremion-agent' : 'studio-user'),
        note: options.note ?? '',
      };

      const nextElements = cloneJson(this.doc.elements);
      const indexById = new Map();
      for (let i = 0; i < nextElements.length; i++) {
        indexById.set(nextElements[i].id, i);
      }

      const added = [];
      const updated = [];
      const deleted = [];
      const batchCreatedIds = new Set();
      let createdFrame = null;

      // Validate and apply deleteIds BEFORE creating new frame so duplicate-id checks see post-delete state
      const deleteSet = new Set(
        (options.deleteIds ?? []).map((rawId) => {
          if (typeof rawId !== 'string' || !rawId.trim()) {
            throw makeError(400, 'deleteIds entries must be non-empty strings');
          }
          return nfc(rawId).trim();
        }),
      );

      if (deleteSet.size > 0) {
        for (let i = nextElements.length - 1; i >= 0; i--) {
          if (deleteSet.has(nextElements[i].id)) {
            deleted.push(nextElements[i].id);
            nextElements.splice(i, 1);
          }
        }
        // Scrub dangling references to deleted elements on all surviving elements
        if (deleted.length > 0) {
          const deletedSet = new Set(deleted);
          for (const el of nextElements) {
            if (!el) continue;
            if (Array.isArray(el.boundElements)) {
              const filtered = el.boundElements.filter((b) => b && !deletedSet.has(b.id));
              el.boundElements = filtered.length > 0 ? filtered : null;
            }
            if (el.startBinding && deletedSet.has(el.startBinding.elementId)) {
              el.startBinding = null;
            }
            if (el.endBinding && deletedSet.has(el.endBinding.elementId)) {
              el.endBinding = null;
            }
            if (el.containerId && deletedSet.has(el.containerId)) {
              el.containerId = null;
            }
            if (el.frameId && deletedSet.has(el.frameId)) {
              el.frameId = null;
            }
          }
        }
        indexById.clear();
        for (let i = 0; i < nextElements.length; i++) {
          indexById.set(nextElements[i].id, i);
        }
      }

      if (options.addFrame !== undefined && options.addFrame !== false && options.addFrame !== null) {
        const frameOpts = options.addFrame === true ? {} : options.addFrame;
        if (!isPlainObject(frameOpts)) {
          throw makeError(400, 'addFrame must be a boolean or plain object');
        }
        if (options.forceAuthor === 'agent' && typeof frameOpts.author === 'string' && nfc(frameOpts.author).trim() === 'human') {
          throw makeError(403, 'Agent actor cannot set addFrame.author to "human"');
        }
        if (frameOpts.author !== undefined && frameOpts.author !== 'agent' && frameOpts.author !== 'human') {
          throw makeError(400, 'addFrame.author must be "agent" or "human"');
        }
        if (frameOpts.draft !== undefined && typeof frameOpts.draft !== 'boolean') {
          throw makeError(400, 'addFrame.draft must be a boolean');
        }
        if (frameOpts.note !== undefined && typeof frameOpts.note !== 'string') {
          throw makeError(400, 'addFrame.note must be a string');
        }
        if (options.forceDraft === true && frameOpts.draft === false) {
          throw makeError(403, 'Agent actor cannot set addFrame.draft to false');
        }
        createdFrame = this._buildFrameElement({
          id: frameOpts.id ?? null,
          name: frameOpts.name ?? frameOpts.title ?? null,
          x: frameOpts.x ?? null,
          y: frameOpts.y ?? null,
          width: frameOpts.width ?? BOARD_DEFAULT_FRAME_WIDTH,
          height: frameOpts.height ?? BOARD_DEFAULT_FRAME_HEIGHT,
          author: options.forceAuthor ?? frameOpts.author ?? metaDefaults.author,
          draft: options.forceDraft !== undefined
            ? options.forceDraft
            : (frameOpts.draft !== undefined ? frameOpts.draft : metaDefaults.draft),
          authorName: metaDefaults.authorName,
          note: frameOpts.note ?? metaDefaults.note,
        }, () => {
          localSeq = nextSafeCounter(localSeq, 'seq');
          return localSeq;
        }, nextElements);
        batchCreatedIds.add(createdFrame.id);
        indexById.set(createdFrame.id, nextElements.length);
        nextElements.push(createdFrame);
        added.push(createdFrame.id);
      }

      for (let i = 0; i < rawElements.length; i++) {
        const raw = rawElements[i];
        if (!isPlainObject(raw)) {
          throw makeError(400, `elements[${i}] must be a plain object`);
        }
        const rawIdTrim = typeof raw.id === 'string' && raw.id.trim() ? nfc(raw.id).trim() : null;
        if (rawIdTrim && batchCreatedIds.has(rawIdTrim)) {
          throw makeError(409, `Duplicate element id "${rawIdTrim}" in batch`);
        }
        const existingIdx = rawIdTrim && indexById.has(rawIdTrim)
          ? indexById.get(rawIdTrim)
          : -1;
        const existing = existingIdx >= 0 ? nextElements[existingIdx] : null;
        if (existing && raw.type !== undefined && raw.type !== existing.type) {
          throw makeError(400, `Cannot change element type for "${existing.id}" from "${existing.type}" to "${String(raw.type)}"`);
        }
        const nextVersion = existing ? nextSafeCounter(existing.version ?? 1, `element "${existing.id}".version`) : 1;

        const existingBoardMeta = isPlainObject(existing?.customData?.fremionBoard)
          ? existing.customData.fremionBoard
          : {};
        const rawBoardMeta = isPlainObject(raw.customData?.fremionBoard)
          ? raw.customData.fremionBoard
          : {};
        if (raw.customData?.fremionBoard !== undefined && raw.customData?.fremionBoard !== null && !isPlainObject(raw.customData.fremionBoard)) {
          throw makeError(400, `elements[${i}].customData.fremionBoard must be a plain object`);
        }
        if (options.forceAuthor === 'agent' && typeof rawBoardMeta.author === 'string' && nfc(rawBoardMeta.author).trim() === 'human') {
          throw makeError(403, `Agent actor cannot set customData.fremionBoard.author to "human" on elements[${i}]`);
        }
        if (options.forceDraft === true && rawBoardMeta.draft === false) {
          throw makeError(403, `Agent actor cannot set customData.fremionBoard.draft to false on elements[${i}]`);
        }

        const mergedBoardMeta = existing
          ? {
              ...existingBoardMeta,
              ...(options.author !== undefined ? { author: metaDefaults.author } : {}),
              ...(options.draft !== undefined ? { draft: options.draft } : {}),
              ...(options.authorName !== undefined ? { authorName: options.authorName } : {}),
              ...(options.note !== undefined ? { note: options.note } : {}),
              ...rawBoardMeta,
            }
          : { ...rawBoardMeta };
        if (options.forceAuthor !== undefined) {
          mergedBoardMeta.author = options.forceAuthor;
        }
        if (options.forceDraft !== undefined) {
          mergedBoardMeta.draft = options.forceDraft;
        }

        const mergedInput = existing
          ? {
              ...existing,
              ...raw,
              id: existing.id,
              version: nextVersion,
              customData: {
                ...(isPlainObject(existing.customData) ? existing.customData : {}),
                ...(isPlainObject(raw.customData) ? raw.customData : {}),
                fremionBoard: mergedBoardMeta,
              },
            }
          : {
              ...raw,
              version: raw.version !== undefined ? raw.version : 1,
              ...(options.forceAuthor !== undefined || options.forceDraft !== undefined
                ? {
                    customData: {
                      ...(isPlainObject(raw.customData) ? raw.customData : {}),
                      fremionBoard: mergedBoardMeta,
                    },
                  }
                : {}),
            };

        const normalized = validateBoardElement(mergedInput, existingIdx >= 0 ? existingIdx : nextElements.length, {
          baseSeed: this.baseSeed,
          generateId: (type) => {
            localSeq = nextSafeCounter(localSeq, 'seq');
            return deterministicElementId(this.baseSeed, localSeq, type);
          },
          metaDefaults: existing
            ? {
                author: metaDefaults.author,
                draft: options.forceDraft !== undefined
                  ? options.forceDraft
                  : (options.draft !== undefined ? options.draft : existingBoardMeta.draft === true),
                authorName: options.authorName ?? existingBoardMeta.authorName ?? metaDefaults.authorName,
                note: options.note ?? existingBoardMeta.note ?? '',
                frameIndex: existingBoardMeta.frameIndex ?? null,
              }
            : metaDefaults,
        });

        if (existingIdx >= 0) {
          const detNums = deterministicElementNumbers(this.baseSeed, normalized.id, normalized.version);
          normalized.versionNonce = detNums.versionNonce;
          normalized.updated = normalized.version;
          nextElements[existingIdx] = normalized;
          updated.push(normalized.id);
        } else {
          if (batchCreatedIds.has(normalized.id) || indexById.has(normalized.id)) {
            throw makeError(409, `Duplicate element id "${normalized.id}" in batch`);
          }
          batchCreatedIds.add(normalized.id);
          indexById.set(normalized.id, nextElements.length);
          nextElements.push(normalized);
          added.push(normalized.id);
        }
      }

      if (nextElements.length > BOARD_MAX_ELEMENTS) {
        throw makeError(400, `Board exceeds maximum element count (${BOARD_MAX_ELEMENTS})`);
      }

      const baseSeq = Math.max(prevSeq, localSeq);
      const nextSeq = (added.length > 0 || updated.length > 0 || deleted.length > 0)
        ? nextSafeCounter(baseSeq, 'seq')
        : assertSafeCounter(baseSeq, 'seq', 0);
      const nextDoc = {
        ...this.doc,
        elements: nextElements,
        appState: {
          ...this.doc.appState,
          fremionBoard: {
            ...this.doc.appState.fremionBoard,
            seq: nextSeq,
          },
        },
      };

      await this._persistDoc(nextDoc);

      this.seq = nextSeq;
      this.doc = nextDoc;
      if (added.length > 0 || updated.length > 0 || deleted.length > 0) {
        this._pushHistorySnapshot(prevDoc);
      }

      return {
        ...this.getSnapshot(),
        added,
        updated,
        deleted,
        ...(createdFrame ? { frame: cloneJson(createdFrame) } : {}),
      };
    });
  }

  async deleteElements(ids, opts = {}) {
    if (!Array.isArray(ids)) {
      throw makeError(400, 'ids must be an array of element ids');
    }
    return await this.upsertElements([], { ...opts, deleteIds: ids });
  }

  async acceptDrafts(ids = null, opts = {}) {
    return await this._runExclusive(async () => {
      if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
        throw makeError(400, 'acceptDrafts options must be a plain object');
      }
      this._assertNotCorrupted();
      const options = sanitizeAndValidatePlain(opts ?? {}, 'acceptDrafts.opts', 0);
      if (options.note !== undefined && typeof options.note !== 'string') {
        throw makeError(400, 'acceptDrafts note must be a string');
      }
      let filterSet = null;
      if (ids !== null && ids !== undefined) {
        if (!Array.isArray(ids)) {
          throw makeError(400, 'acceptDrafts ids must be an array or null');
        }
        filterSet = new Set(ids.map((rawId) => {
          if (typeof rawId !== 'string' || !rawId.trim()) {
            throw makeError(400, 'acceptDrafts ids entries must be non-empty strings');
          }
          return nfc(rawId).trim();
        }));
      }

      const prevDoc = cloneJson(this.doc);
      const prevSeq = this.seq;
      const prevUndo = this._undoStack.slice();
      const prevRedo = this._redoStack.slice();

      const acceptedIds = [];
      const nextElements = this.doc.elements.map((el) => {
        if (!el || el.isDeleted === true) return el;
        const isDraft = el.customData?.fremionBoard?.draft === true;
        if (!isDraft) return el;
        if (filterSet && !filterSet.has(el.id)) return el;
        acceptedIds.push(el.id);
        const nextVersion = nextSafeCounter(el.version ?? 1, `element "${el.id}".version`);
        const detNums = deterministicElementNumbers(this.baseSeed, el.id, nextVersion);
        return {
          ...el,
          version: nextVersion,
          versionNonce: detNums.versionNonce,
          updated: nextVersion,
          customData: {
            ...el.customData,
            fremionBoard: {
              ...normalizeBoardMeta(el.customData?.fremionBoard),
              draft: false,
              ...(options.note !== undefined ? { note: truncateCodePoints(options.note, BOARD_MAX_NOTE_LENGTH) } : {}),
            },
          },
        };
      });

      if (acceptedIds.length > 0) {
        this.seq = nextSafeCounter(this.seq, 'seq');
        this.doc = {
          ...this.doc,
          elements: nextElements,
          appState: {
            ...this.doc.appState,
            fremionBoard: {
              ...this.doc.appState.fremionBoard,
              seq: this.seq,
            },
          },
        };
        this._pushHistorySnapshot(prevDoc);
        try {
          await this._persistDoc(this.doc);
        } catch (err) {
          this.doc = prevDoc;
          this.seq = prevSeq;
          this._undoStack = prevUndo;
          this._redoStack = prevRedo;
          throw err;
        }
      }

      return {
        ...this.getSnapshot(),
        acceptedCount: acceptedIds.length,
        acceptedIds,
      };
    });
  }

  async undo() {
    return await this._runExclusive(async () => {
      this._assertNotCorrupted();
      if (this._undoStack.length === 0) {
        return null;
      }
      const prevDoc = cloneJson(this.doc);
      const prevSeq = this.seq;
      const prevUndo = this._undoStack.slice();
      const prevRedo = this._redoStack.slice();
      const targetDoc = this._undoStack[this._undoStack.length - 1];
      const nextSeq = Math.max(nextSafeCounter(prevSeq, 'seq'), assertSafeCounter(targetDoc.appState?.fremionBoard?.seq ?? 0, 'seq', 0));
      this._undoStack.pop();
      this._redoStack.push(prevDoc);
      if (this._redoStack.length > this.maxHistory) {
        this._redoStack.splice(0, this._redoStack.length - this.maxHistory);
      }
      this.doc = cloneJson(targetDoc);
      this.seq = nextSeq;
      this.doc.appState.fremionBoard.seq = this.seq;

      try {
        await this._persistDoc(this.doc);
      } catch (err) {
        this._undoStack = prevUndo;
        this._redoStack = prevRedo;
        this.doc = prevDoc;
        this.seq = prevSeq;
        throw err;
      }

      return this.getSnapshot();
    });
  }

  async redo() {
    return await this._runExclusive(async () => {
      this._assertNotCorrupted();
      if (this._redoStack.length === 0) {
        return null;
      }
      const prevDoc = cloneJson(this.doc);
      const prevSeq = this.seq;
      const prevUndo = this._undoStack.slice();
      const prevRedo = this._redoStack.slice();
      const targetDoc = this._redoStack[this._redoStack.length - 1];
      const nextSeq = Math.max(nextSafeCounter(prevSeq, 'seq'), assertSafeCounter(targetDoc.appState?.fremionBoard?.seq ?? 0, 'seq', 0));
      this._redoStack.pop();
      this._undoStack.push(prevDoc);
      if (this._undoStack.length > this.maxHistory) {
        this._undoStack.splice(0, this._undoStack.length - this.maxHistory);
      }
      this.doc = cloneJson(targetDoc);
      this.seq = nextSeq;
      this.doc.appState.fremionBoard.seq = this.seq;

      try {
        await this._persistDoc(this.doc);
      } catch (err) {
        this._undoStack = prevUndo;
        this._redoStack = prevRedo;
        this.doc = prevDoc;
        this.seq = prevSeq;
        throw err;
      }

      return this.getSnapshot();
    });
  }

  _resolveCompileTarget(rawOutPath, scenesRoot) {
    if (typeof rawOutPath !== 'string' || !rawOutPath.trim()) {
      throw makeError(400, 'compile outPath must be a non-empty string ending with .js');
    }
    const trimmed = nfc(rawOutPath).trim();
    if (trimmed.includes('\0') || /%00/i.test(trimmed)) {
      throw makeError(403, 'Null byte is forbidden in compile outPath');
    }
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed) || /%2e%2e/i.test(trimmed)) {
      throw makeError(403, 'Path traversal is forbidden in compile outPath');
    }
    if (/^(\\\\|\/\/)/.test(trimmed)) {
      throw makeError(400, 'UNC network paths are not allowed for compile outPath');
    }
    if (hasNtfsAds(trimmed, { allowDrivePrefix: path.isAbsolute(trimmed) })) {
      throw makeError(400, 'NTFS alternate data stream syntax is forbidden in compile outPath');
    }

    const resolvedScenesRoot = path.resolve(scenesRoot);
    const baseScenesDir = canonicalizePath(scenesRoot);
    const normalizedRel = trimmed.replace(/\\/g, '/').replace(/^scenes\//i, '');
    let candidate;
    if (path.isAbsolute(trimmed)) {
      const absTrimmed = path.resolve(trimmed);
      if (isUnderDir(absTrimmed, baseScenesDir)) {
        candidate = absTrimmed;
      } else if (isUnderDir(absTrimmed, resolvedScenesRoot)) {
        candidate = path.resolve(baseScenesDir, path.relative(resolvedScenesRoot, absTrimmed));
      } else {
        try {
          if (fsSync.lstatSync(absTrimmed).isSymbolicLink()) {
            throw makeError(403, 'Forbidden symbolic link at compile target path');
          }
        } catch (err) {
          if (err?.statusCode) throw err;
        }
        candidate = canonicalizePath(absTrimmed);
      }
    } else {
      candidate = path.resolve(baseScenesDir, normalizedRel);
    }

    if (!isUnderDir(candidate, baseScenesDir)) {
      throw makeError(403, 'compile outPath must reside strictly inside workspace scenes/');
    }
    if (path.extname(candidate).toLowerCase() !== '.js') {
      throw makeError(400, 'compile outPath must end with ".js"');
    }

    const relFromScenes = path.relative(baseScenesDir, candidate);
    if (/\s/.test(relFromScenes)) {
      throw makeError(400, `compile outPath must not contain whitespace: "${relFromScenes}"`);
    }
    if (hasWindowsReservedSegment(relFromScenes)) {
      throw makeError(400, `compile outPath must not use a Windows reserved filename: "${relFromScenes}"`);
    }
    if (hasBadNtfsSegment(relFromScenes)) {
      throw makeError(400, `compile outPath must not contain segments ending with "." or space: "${relFromScenes}"`);
    }

    // Reject symlinks on any existing ancestor inside scenes/
    const scenesCmp = normalizePathKey(baseScenesDir);
    let probe = path.dirname(candidate);
    while (true) {
      if (normalizePathKey(probe) === scenesCmp) break;
      if (!isUnderDir(probe, baseScenesDir)) {
        throw makeError(403, 'compile output directory escapes scenes/');
      }
      try {
        const lst = fsSync.lstatSync(probe);
        if (lst.isSymbolicLink()) {
          throw makeError(403, 'Forbidden symbolic link in compile output directory');
        }
        if (!lst.isDirectory()) {
          throw makeError(400, 'Compile output parent path is not a directory');
        }
        const realProbe = canonicalizePath(probe);
        if (normalizePathKey(realProbe) !== scenesCmp && !isUnderDir(realProbe, baseScenesDir)) {
          throw makeError(403, 'Compile output directory escapes scenes/ via symlink');
        }
      } catch (err) {
        if (err?.statusCode) throw err;
        if (err?.code !== 'ENOENT') {
          throw makeError(403, 'Compile output directory is inaccessible');
        }
      }
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }

    let existed = false;
    try {
      const targetLst = fsSync.lstatSync(candidate);
      if (targetLst.isSymbolicLink()) {
        throw makeError(403, 'Forbidden symbolic link at compile target path');
      }
      if (targetLst.isDirectory()) {
        throw makeError(400, 'Compile target path is a directory');
      }
      if (!targetLst.isFile()) {
        throw makeError(400, 'Compile target path must be a regular file');
      }
      if (targetLst.nlink > 1) {
        throw makeError(403, 'Forbidden hardlink at compile target path');
      }
      const realTarget = canonicalizePath(candidate);
      if (!isUnderDir(realTarget, baseScenesDir)) {
        throw makeError(403, 'Compile target path escapes scenes/');
      }
      if (!realTarget.toLowerCase().endsWith('.js')) {
        throw makeError(403, 'Resolved compile target path must end with ".js"');
      }
      existed = true;
    } catch (err) {
      if (err?.statusCode) throw err;
      if (err?.code !== 'ENOENT') {
        throw makeError(403, 'Compile target path is inaccessible');
      }
    }

    return { absOutPath: candidate, baseScenesDir, existed };
  }

  async compileBoardToScene(opts = {}) {
    return await this._runExclusive(async () => {
      if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
        throw makeError(400, 'compileBoardToScene options must be a plain object');
      }
      this._assertNotCorrupted();
      const options = sanitizeAndValidatePlain(opts ?? {}, 'compileBoardToScene', 0);
      assertAllowedKeys(
        options,
        new Set(['outPath', 'overwrite', 'includeDrafts', 'scenesRoot', 'repoRoot', 'id', 'title', 'fps', 'width', 'height', 'importFrom', 'durationInFrames']),
        'compileBoardToScene',
      );
      if (options.overwrite !== undefined && typeof options.overwrite !== 'boolean') {
        throw makeError(400, 'overwrite must be a boolean');
      }
      if (options.includeDrafts !== undefined && typeof options.includeDrafts !== 'boolean') {
        throw makeError(400, 'includeDrafts must be a boolean');
      }
      const includeDrafts = options.includeDrafts !== false;

      const rawScenesRoot = options.scenesRoot
        ? path.resolve(options.scenesRoot)
        : (this.scenesRoot || (this.repoRoot ? path.join(this.repoRoot, 'scenes') : null));
      if (!rawScenesRoot) {
        throw makeError(400, 'compileBoardToScene requires scenesRoot (or repoRoot) to enforce scenes/ containment');
      }
      const effectiveScenesRoot = canonicalizePath(rawScenesRoot);
      const rawRepoRoot = options.repoRoot
        ? path.resolve(options.repoRoot)
        : (this.repoRoot || path.dirname(effectiveScenesRoot));
      const effectiveRepoRoot = canonicalizePath(rawRepoRoot);

      const target = this._resolveCompileTarget(options.outPath, effectiveScenesRoot);
      if (target.existed && options.overwrite !== true) {
        throw makeError(409, `Refusing to overwrite existing scene "${toPosixRel(effectiveRepoRoot, target.absOutPath)}" without overwrite: true`);
      }

      const activeElements = (Array.isArray(this.doc.elements) ? this.doc.elements : [])
        .filter((el) => el && el.isDeleted !== true);
      if (activeElements.length === 0) {
        throw makeError(400, 'Cannot compile an empty storyboard board');
      }
      const compiledDraftIds = activeElements
        .filter((el) => el.customData?.fremionBoard?.draft === true)
        .map((el) => el.id);
      const draftCount = compiledDraftIds.length;
      if (!includeDrafts && draftCount > 0) {
        throw makeError(409, `Cannot compile storyboard board with ${draftCount} unapproved draft(s) when includeDrafts is false`);
      }

      const normalizedDoc = normalizeExcalidrawDocument(this.doc);
      const frameW = options.width !== undefined
        ? validateInteger(options.width, 'width', { min: 160, max: 7680 })
        : Math.round(normalizedDoc.appState?.fremionBoard?.frameWidth ?? BOARD_DEFAULT_FRAME_WIDTH);
      const frameH = options.height !== undefined
        ? validateInteger(options.height, 'height', { min: 90, max: 4320 })
        : Math.round(normalizedDoc.appState?.fremionBoard?.frameHeight ?? BOARD_DEFAULT_FRAME_HEIGHT);
      const fps = options.fps !== undefined
        ? validateInteger(options.fps, 'fps', { min: 1, max: 120 })
        : 60;

      const spec = excalidrawToSceneSpec(normalizedDoc, {
        width: frameW,
        height: frameH,
        fps,
      });
      if (options.id !== undefined) {
        if (typeof options.id !== 'string') {
          throw makeError(400, 'id must be a string');
        }
        spec.id = nfc(options.id).trim() || spec.id;
      } else if (!spec.id || spec.id === 'excalidraw_scene') {
        spec.id = path.basename(target.absOutPath, '.js');
      }
      if (options.durationInFrames !== undefined) {
        if (typeof options.durationInFrames !== 'number' || !Number.isInteger(options.durationInFrames) || options.durationInFrames < 1) {
          throw makeError(400, 'durationInFrames must be a positive integer');
        }
        spec.durationInFrames = options.durationInFrames;
      }

      let importFrom = options.importFrom;
      if (importFrom === undefined || importFrom === null) {
        const idxPath = canonicalizePath(path.join(effectiveRepoRoot, 'src', 'index.js'));
        if (!fsSync.existsSync(idxPath)) {
          throw makeError(500, `Cannot resolve Fremion barrel import: missing "${idxPath}"`);
        }
        const relImport = toPosixRel(path.dirname(target.absOutPath), idxPath);
        importFrom = relImport.startsWith('.') ? relImport : `./${relImport}`;
      }

      let sceneTitle = null;
      if (options.title !== undefined && options.title !== null) {
        if (typeof options.title !== 'string') {
          throw makeError(400, 'title must be a string');
        }
        const cleanTitle = nfc(options.title).trim();
        if (cleanTitle.length > 200) {
          throw makeError(400, 'title must be at most 200 characters');
        }
        if (cleanTitle) {
          sceneTitle = cleanTitle;
        }
      }

      let source = generateSceneModule(spec, { importFrom });
      if (sceneTitle) {
        const titleConst = `export const title = ${JSON.stringify(sceneTitle)};\n`;
        source = source.replace(
          /(\nexport default \{\n\s*id,)/,
          (match) => `\n${titleConst}${match}\n  title,`,
        );
      }

      await fs.mkdir(path.dirname(target.absOutPath), { recursive: true });
      const realParent = canonicalizePath(path.dirname(target.absOutPath));
      const scenesCmp = normalizePathKey(target.baseScenesDir);
      if (normalizePathKey(realParent) !== scenesCmp && !isUnderDir(realParent, target.baseScenesDir)) {
        throw makeError(403, 'Compile target parent directory escapes scenes/');
      }
      const finalPath = canonicalizePath(path.join(realParent, path.basename(target.absOutPath)));
      const tmpPath = path.join(realParent, `.${path.basename(finalPath)}.tmp.${process.pid}.${++this._writeSeq}`);
      try {
        await fs.writeFile(tmpPath, `${source.normalize('NFC')}\n`, 'utf8');
        await renameWithRetry(tmpPath, finalPath);
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }

      const relPath = isUnderDir(finalPath, effectiveRepoRoot)
        ? nfc(toPosixRel(effectiveRepoRoot, finalPath))
        : nfc(toPosixRel(target.baseScenesDir, finalPath));

      return {
        ok: true,
        outPath: finalPath,
        relPath,
        sceneId: nfc(spec.id),
        ...(sceneTitle ? { title: sceneTitle } : {}),
        elementCount: normalizedDoc.elements.length,
        frameCount: listFramesFromDoc(normalizedDoc).length,
        durationInFrames: spec.durationInFrames,
        draftCount,
        compiledDraftIds,
        warning: draftCount > 0 ? 'unapproved-drafts' : null,
      };
    });
  }
}

export default {
  BOARD_FILENAME,
  BOARD_ELEMENT_TYPES,
  BOARD_MAX_ELEMENTS,
  BOARD_MAX_HISTORY,
  canonicalizePath,
  createEmptyBoardDocument,
  resolveBoardPath,
  validateBoardElement,
  validateBoardDocument,
  normalizeBoardMeta,
  BoardStore,
};

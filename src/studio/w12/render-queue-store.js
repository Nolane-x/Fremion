/**
 * Fremion Studio — Wave 12 System 5: Render Manager Queue Store (`W12-M8`, `ADR-062`)
 *
 * Schema: `'fremion.render-queue/v1'` (`<projectDir>/render-queue.json` or `<sceneDir>/render-queue.json`)
 *
 * Pure Node ESM, zero new dependencies, zero Math.random/Date.now/performance.now,
 * zero module-global mutable counters. Atomic temp+rename persistence serialized via
 * `sharedStoreQueues` and strictly guarded by `path-guard.js`.
 */

import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  assertNoSymlinkOrHardlink,
  canonicalizePath,
  isUnderDir,
  normalizePathKey,
  resolveAuthorizedSceneDir,
  validateRawSegments,
  walkRejectSymlinksBelow,
} from './path-guard.js';

export const RENDER_QUEUE_SCHEMA = 'fremion.render-queue/v1';
export const RENDER_QUEUE_FILE = 'render-queue.json';
export const MAX_RENDER_HISTORY = 100;
export const MAX_CUSTOM_PRESETS = 64;
export const MAX_QUEUED_JOBS = 128;

export const ALLOWED_RENDER_FORMATS = Object.freeze([
  'mp4',
  'png-sequence',
  'png-thumbnail',
  'wav',
  'bundle',
]);

export const ALLOWED_RENDER_SCOPES = Object.freeze([
  'scene',
  'range',
  'section',
  'frame',
  'sequence',
]);

export const ALLOWED_NAMING_TOKENS = Object.freeze([
  'project',
  'scene',
  'preset',
  'format',
  'seq',
  'width',
  'height',
  'fps',
]);

const FORMAT_SET = new Set(ALLOWED_RENDER_FORMATS);
const SCOPE_SET = new Set(ALLOWED_RENDER_SCOPES);
const TOKEN_SET = new Set(ALLOWED_NAMING_TOKENS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const SECTION_FORBIDDEN_RE = /[\x00-\x1f;&|`$<>\\]/;

const DEFAULT_NAMING_TEMPLATE = '{scene}_{preset}_{seq}';
const DEFAULT_OUTPUT_SUBDIR = 'renders';
const EXTRA_FORBIDDEN_OUTPUT_SEGMENTS = Object.freeze([
  '.fremion-library',
  'render-queue.json',
  'workspace-layouts.json',
  'sequence.json',
]);
const ENCODED_TEMPLATE_FORBIDDEN_RE = /%2e%2e|%00|%2f|%5c/i;

const SETTINGS_KEYS = new Set(['namingTemplate', 'outputSubdir']);
const PRESET_CREATE_KEYS = new Set([
  'id', 'label', 'format', 'width', 'height', 'fps', 'crf', 'includeAudio', 'mastering', 'scope',
]);
const JOB_INPUT_KEYS = new Set([
  'presetId', 'format', 'scope', 'label', 'width', 'height', 'fps', 'crf',
  'includeAudio', 'mastering', 'startFrame', 'endFrame', 'frame', 'section',
  'namingTemplate', 'outputSubdir',
]);
const ENQUEUE_KEYS = new Set([
  ...JOB_INPUT_KEYS,
  'presetIds',
  'jobs',
]);
const REORDER_KEYS = new Set(['direction', 'toIndex']);

export const BUILTIN_RENDER_PRESETS = Object.freeze([
  Object.freeze({
    id: 'mp4-1080p60',
    label: 'MP4 1080p60',
    labelKey: 'w12.render.preset.mp4-1080p60',
    format: 'mp4',
    width: 1920,
    height: 1080,
    fps: 60,
    crf: 18,
    includeAudio: true,
    mastering: true,
    scope: 'scene',
    builtIn: true,
  }),
  Object.freeze({
    id: 'mp4-4k60',
    label: 'MP4 4K60',
    labelKey: 'w12.render.preset.mp4-4k60',
    format: 'mp4',
    width: 3840,
    height: 2160,
    fps: 60,
    crf: 16,
    includeAudio: true,
    mastering: true,
    scope: 'scene',
    builtIn: true,
  }),
  Object.freeze({
    id: 'mp4-shorts-9x16',
    label: 'Shorts 9:16',
    labelKey: 'w12.render.preset.mp4-shorts-9x16',
    format: 'mp4',
    width: 1080,
    height: 1920,
    fps: 60,
    crf: 18,
    includeAudio: true,
    mastering: true,
    scope: 'scene',
    builtIn: true,
  }),
  Object.freeze({
    id: 'mp4-square-1x1',
    label: 'Square 1:1',
    labelKey: 'w12.render.preset.mp4-square-1x1',
    format: 'mp4',
    width: 1080,
    height: 1080,
    fps: 60,
    crf: 18,
    includeAudio: true,
    mastering: true,
    scope: 'scene',
    builtIn: true,
  }),
  Object.freeze({
    id: 'png-sequence',
    label: 'PNG Sequence',
    labelKey: 'w12.render.preset.png-sequence',
    format: 'png-sequence',
    width: 1920,
    height: 1080,
    fps: 60,
    crf: null,
    includeAudio: false,
    mastering: false,
    scope: 'range',
    builtIn: true,
  }),
  Object.freeze({
    id: 'png-thumbnail',
    label: 'PNG Thumbnail',
    labelKey: 'w12.render.preset.png-thumbnail',
    format: 'png-thumbnail',
    width: 1920,
    height: 1080,
    fps: 60,
    crf: null,
    includeAudio: false,
    mastering: false,
    scope: 'frame',
    builtIn: true,
  }),
  Object.freeze({
    id: 'wav-audio',
    label: 'WAV Audio (-14 LUFS)',
    labelKey: 'w12.render.preset.wav-audio',
    format: 'wav',
    width: null,
    height: null,
    fps: 60,
    crf: null,
    includeAudio: true,
    mastering: true,
    scope: 'scene',
    builtIn: true,
  }),
  Object.freeze({
    id: 'project-bundle',
    label: 'Project Bundle (.tar.gz)',
    labelKey: 'w12.render.preset.project-bundle',
    format: 'bundle',
    width: null,
    height: null,
    fps: null,
    crf: null,
    includeAudio: true,
    mastering: false,
    scope: 'scene',
    builtIn: true,
  }),
]);

const BUILTIN_PRESET_MAP = new Map(BUILTIN_RENDER_PRESETS.map((p) => [p.id, p]));

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function makeError(statusCode, message, extra = {}) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(obj, allowedSet, label) {
  if (!isPlainObject(obj)) {
    throw makeError(400, `${label} must be a plain object`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    if (!allowedSet.has(key)) {
      throw makeError(400, `Unknown field "${key}" in ${label}`);
    }
  }
}

function assertNoForbiddenDeep(value, label = 'payload', depth = 0) {
  if (depth > 24) throw makeError(400, `${label} exceeds max depth`);
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenDeep(value[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) throw makeError(400, `${label} must contain only plain objects and arrays`);
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    assertNoForbiddenDeep(value[key], `${label}.${key}`, depth + 1);
  }
}

function toPosix(rel) {
  return String(rel || '').split(path.sep).join('/');
}

function sanitizeSegment(raw, fallback = 'item') {
  const cleaned = nfc(raw)
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 80);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  if (/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\.|$)/i.test(cleaned)) {
    return `${fallback}_${cleaned}`;
  }
  return cleaned;
}

export function validateNamingTemplate(raw) {
  if (typeof raw !== 'string') {
    throw makeError(400, 'namingTemplate must be a string');
  }
  const tpl = nfc(raw).trim();
  if (!tpl || tpl.length > 128) {
    throw makeError(400, 'namingTemplate must be 1..128 characters');
  }
  if (/[<>:"/\\|?*\x00-\x1f]/.test(tpl) || tpl.includes('..') || ENCODED_TEMPLATE_FORBIDDEN_RE.test(tpl)) {
    throw makeError(400, 'namingTemplate must not contain path separators, "..", encoded traversal, or illegal filename characters');
  }
  if (tpl.endsWith('.') || tpl.endsWith(' ')) {
    throw makeError(400, 'namingTemplate must not end with a dot or space');
  }
  const tokenRe = /\{([^}]*)\}/g;
  let match;
  while ((match = tokenRe.exec(tpl)) !== null) {
    const tok = match[1].trim();
    if (!TOKEN_SET.has(tok)) {
      throw makeError(
        400,
        `Unsupported namingTemplate token "{${tok}}". Allowed tokens: ${ALLOWED_NAMING_TOKENS.map((t) => `{${t}}`).join(', ')}`,
      );
    }
  }
  // Reject unmatched braces
  const stripped = tpl.replace(/\{[^}]*\}/g, '');
  if (stripped.includes('{') || stripped.includes('}')) {
    throw makeError(400, 'namingTemplate contains unmatched braces');
  }
  // Dry-run rendered segment validation to prevent reserved/protected filenames poisoning future enqueues
  const probe = tpl.replace(/\{[^}]*\}/g, 'sample');
  try {
    validateRawSegments(probe, 'namingTemplate', {
      rejectDotAndEmpty: true,
      extraForbiddenSegments: EXTRA_FORBIDDEN_OUTPUT_SEGMENTS,
    });
  } catch (err) {
    throw makeError(400, err?.message || 'Invalid namingTemplate segment');
  }
  return tpl;
}

export function validateOutputSubdir(raw) {
  if (typeof raw !== 'string') {
    throw makeError(400, 'outputSubdir must be a string');
  }
  const normalized = nfc(raw).trim().replace(/\\/g, '/');
  if (!normalized || normalized.length > 120) {
    throw makeError(400, 'outputSubdir must be 1..120 characters');
  }
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.endsWith('/')) {
    throw makeError(400, 'outputSubdir must be a relative directory path without leading or trailing slashes');
  }
  validateRawSegments(normalized, 'outputSubdir', {
    rejectDotAndEmpty: true,
    extraForbiddenSegments: EXTRA_FORBIDDEN_OUTPUT_SEGMENTS,
  });
  return normalized;
}

export function formatOutputBaseName(template, ctx = {}) {
  const safeTpl = validateNamingTemplate(template || DEFAULT_NAMING_TEMPLATE);
  const seqStr = String(Math.max(1, Number.isInteger(ctx.seq) ? ctx.seq : 1)).padStart(4, '0');
  const map = {
    project: sanitizeSegment(ctx.projectId || 'standalone', 'standalone'),
    scene: sanitizeSegment(ctx.sceneId || 'scene', 'scene'),
    preset: sanitizeSegment(ctx.presetId || ctx.format || 'custom', 'custom'),
    format: sanitizeSegment(ctx.format || 'mp4', 'mp4'),
    seq: seqStr,
    width: ctx.width ? String(ctx.width) : 'na',
    height: ctx.height ? String(ctx.height) : 'na',
    fps: ctx.fps ? String(ctx.fps) : 'na',
  };
  const hasSeqToken = /\{\s*seq\s*\}/.test(safeTpl);
  const rendered = safeTpl.replace(/\{([^}]+)\}/g, (_, tok) => map[tok.trim()] ?? '');
  const base = sanitizeSegment(rendered, `render_${seqStr}`);
  if (hasSeqToken) return base;
  const maxPrefix = Math.max(1, 80 - (seqStr.length + 1));
  return sanitizeSegment(`${base.slice(0, maxPrefix).replace(/_+$/g, '')}_${seqStr}`, `render_${seqStr}`);
}

function validateDimension(val, label, { allowNull = false } = {}) {
  if (val === null || val === undefined) {
    if (allowNull) return null;
    throw makeError(400, `${label} must be an even integer in [64, 7680]`);
  }
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 64 || val > 7680 || val % 2 !== 0) {
    throw makeError(400, `${label} must be an even integer in [64, 7680]`);
  }
  return val;
}

function validateFps(val, { allowNull = false } = {}) {
  if (val === null || val === undefined) {
    if (allowNull) return null;
    throw makeError(400, 'fps must be an integer in [1, 120]');
  }
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > 120) {
    throw makeError(400, 'fps must be an integer in [1, 120]');
  }
  return val;
}

function validateCrf(val, { allowNull = true } = {}) {
  if (val === null || val === undefined) {
    if (allowNull) return null;
    throw makeError(400, 'crf must be an integer in [0, 51]');
  }
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 51) {
    throw makeError(400, 'crf must be an integer in [0, 51]');
  }
  return val;
}

function validatePresetId(raw) {
  if (typeof raw !== 'string') throw makeError(400, 'Preset id must be a string');
  const id = nfc(raw).trim();
  if (!SAFE_ID_RE.test(id)) {
    throw makeError(400, 'Preset id must match [a-zA-Z0-9][a-zA-Z0-9._-]{0,79}');
  }
  return id;
}

function validateCustomPreset(input, existingIds = new Set()) {
  assertAllowedKeys(input, PRESET_CREATE_KEYS, 'preset');
  const id = validatePresetId(input.id);
  if (BUILTIN_PRESET_MAP.has(id)) {
    throw makeError(403, `Cannot overwrite built-in preset "${id}"`);
  }
  if (existingIds.has(id)) {
    throw makeError(409, `Custom preset "${id}" already exists`);
  }
  const label = nfc(input.label ?? '').trim();
  if (!label || label.length > 80) {
    throw makeError(400, 'Preset label must be 1..80 characters');
  }
  const format = nfc(input.format ?? '').trim();
  if (!FORMAT_SET.has(format)) {
    throw makeError(400, `Invalid format "${format}"`);
  }
  const scope = input.scope === undefined ? 'scene' : nfc(input.scope).trim();
  if (!SCOPE_SET.has(scope)) {
    throw makeError(400, `Invalid scope "${scope}"`);
  }
  const needsVideoDims = format === 'mp4' || format === 'png-sequence' || format === 'png-thumbnail';
  const width = needsVideoDims
    ? validateDimension(input.width ?? 1920, 'width')
    : validateDimension(input.width ?? null, 'width', { allowNull: true });
  const height = needsVideoDims
    ? validateDimension(input.height ?? 1080, 'height')
    : validateDimension(input.height ?? null, 'height', { allowNull: true });
  const fps = format === 'bundle'
    ? validateFps(input.fps ?? null, { allowNull: true })
    : validateFps(input.fps ?? 60);
  const crf = format === 'mp4'
    ? validateCrf(input.crf ?? 18, { allowNull: false })
    : validateCrf(null, { allowNull: true });
  const includeAudio = input.includeAudio === undefined ? (format === 'mp4' || format === 'wav' || format === 'bundle') : Boolean(input.includeAudio);
  const mastering = input.mastering === undefined ? (format === 'mp4' || format === 'wav') : Boolean(input.mastering);

  return {
    id,
    label,
    labelKey: null,
    format,
    width,
    height,
    fps,
    crf,
    includeAudio,
    mastering,
    scope,
    builtIn: false,
  };
}

function classifyDiagnosticHint(err) {
  const msg = String(err?.message || '').toLowerCase();
  if (err?.name === 'AbortError' || msg.includes('cancel') || msg.includes('abort')) {
    return 'hint.cancelled';
  }
  if (msg.includes('ffmpeg') || msg.includes('ffprobe')) {
    return 'hint.ffmpegMissing';
  }
  if (msg.includes('chrome') || msg.includes('chromium') || msg.includes('cdp')) {
    return 'hint.chromeMissing';
  }
  if (msg.includes('project')) {
    return 'hint.projectRequired';
  }
  if (msg.includes('enoent') || msg.includes('not found')) {
    return 'hint.fileMissing';
  }
  if (msg.includes('enospc') || msg.includes('permission') || msg.includes('eacces')) {
    return 'hint.diskOrPermission';
  }
  if (msg.includes('busy') || msg.includes('active')) {
    return 'hint.rendererBusy';
  }
  return 'hint.checkScene';
}

function createEmptyQueueDoc() {
  return {
    schema: RENDER_QUEUE_SCHEMA,
    seq: 0,
    nextJobSeq: 1,
    nextBatchSeq: 1,
    paused: false,
    namingTemplate: DEFAULT_NAMING_TEMPLATE,
    outputSubdir: DEFAULT_OUTPUT_SUBDIR,
    customPresets: [],
    jobs: [],
    history: [],
  };
}

function normalizeLoadedDoc(raw) {
  if (!isPlainObject(raw)) {
    throw makeError(400, 'Render queue file must be a JSON object');
  }
  if (raw.schema !== RENDER_QUEUE_SCHEMA) {
    throw makeError(400, `Unsupported render queue schema "${raw.schema}"`);
  }
  const doc = createEmptyQueueDoc();
  doc.seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;
  doc.nextJobSeq = Number.isInteger(raw.nextJobSeq) && raw.nextJobSeq >= 1 ? raw.nextJobSeq : 1;
  doc.nextBatchSeq = Number.isInteger(raw.nextBatchSeq) && raw.nextBatchSeq >= 1 ? raw.nextBatchSeq : 1;
  doc.paused = Boolean(raw.paused);
  doc.namingTemplate = raw.namingTemplate ? validateNamingTemplate(raw.namingTemplate) : DEFAULT_NAMING_TEMPLATE;
  doc.outputSubdir = raw.outputSubdir ? validateOutputSubdir(raw.outputSubdir) : DEFAULT_OUTPUT_SUBDIR;

  const seenPresetIds = new Set();
  if (Array.isArray(raw.customPresets)) {
    for (const p of raw.customPresets) {
      if (!isPlainObject(p)) continue;
      if (BUILTIN_PRESET_MAP.has(p.id) || seenPresetIds.has(p.id)) continue;
      try {
        const clean = validateCustomPreset({
          id: p.id,
          label: p.label,
          format: p.format,
          width: p.width,
          height: p.height,
          fps: p.fps,
          crf: p.crf,
          includeAudio: p.includeAudio,
          mastering: p.mastering,
          scope: p.scope,
        }, seenPresetIds);
        seenPresetIds.add(clean.id);
        doc.customPresets.push(clean);
      } catch {
        // skip corrupted custom preset entry on load without crashing queue recovery
      }
    }
  }
  doc.jobs = Array.isArray(raw.jobs) ? raw.jobs.filter((j) => isPlainObject(j) && typeof j.id === 'string') : [];
  doc.history = Array.isArray(raw.history) ? raw.history.filter((h) => isPlainObject(h) && typeof h.id === 'string') : [];
  if (doc.history.length > MAX_RENDER_HISTORY) {
    doc.history = doc.history.slice(0, MAX_RENDER_HISTORY);
  }
  return doc;
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function computeFileSha256(absPath) {
  const buf = await fs.readFile(absPath);
  return { byteSize: buf.byteLength, sha256: sha256Hex(buf) };
}

function getContentTypeForFormat(format, relPath = '') {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.gz' || format === 'bundle') return 'application/gzip';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (format === 'png-thumbnail') return 'image/png';
  if (format === 'mp4') return 'video/mp4';
  if (format === 'wav') return 'audio/wav';
  return 'application/octet-stream';
}

function sanitizeJobForClient(job) {
  const { scenePath: _absScenePath, ...rest } = job || {};
  return {
    ...rest,
    sceneRelPath: nfc(rest.sceneRelPath || rest.relScenePath || ''),
    config: { ...(rest.config || {}) },
  };
}

function serializeState(doc, { projectId, rootDir, storagePath, busy, activeJobId }) {
  return {
    schema: RENDER_QUEUE_SCHEMA,
    seq: doc.seq,
    nextJobSeq: doc.nextJobSeq,
    paused: doc.paused,
    busy: Boolean(busy),
    activeJobId: activeJobId || null,
    projectId: projectId || null,
    storageRelPath: path.basename(storagePath),
    namingTemplate: doc.namingTemplate,
    outputSubdir: doc.outputSubdir,
    allowedTokens: [...ALLOWED_NAMING_TOKENS],
    presets: [
      ...BUILTIN_RENDER_PRESETS.map((p) => ({ ...p })),
      ...doc.customPresets.map((p) => ({ ...p })),
    ],
    jobs: doc.jobs.map(sanitizeJobForClient),
    history: doc.history.map(sanitizeJobForClient),
    rootLabel: path.basename(rootDir),
  };
}

function checkExpectedSeq(doc, expectedSeq) {
  if (expectedSeq === undefined || expectedSeq === null) return;
  if (!Number.isInteger(expectedSeq) || expectedSeq < 0) {
    throw makeError(400, 'expectedSeq must be a non-negative integer');
  }
  if (doc.seq !== expectedSeq) {
    throw makeError(
      409,
      `Render queue conflict: expected seq ${expectedSeq}, current seq is ${doc.seq}`,
      { currentSeq: doc.seq },
    );
  }
}

function buildOutputSpec(namingTemplate, outputSubdir, ctx) {
  const baseName = formatOutputBaseName(namingTemplate, ctx);
  const normSubdir = validateOutputSubdir(outputSubdir || DEFAULT_OUTPUT_SUBDIR);
  if (ctx.format === 'mp4') {
    const outputName = `${baseName}.mp4`;
    return {
      outputName,
      outputRelPath: toPosix(path.posix.join(normSubdir, outputName)),
      previewRelPath: toPosix(path.posix.join(normSubdir, outputName)),
      isDirectoryOutput: false,
    };
  }
  if (ctx.format === 'png-thumbnail') {
    const outputName = `${baseName}.png`;
    return {
      outputName,
      outputRelPath: toPosix(path.posix.join(normSubdir, outputName)),
      previewRelPath: toPosix(path.posix.join(normSubdir, outputName)),
      isDirectoryOutput: false,
    };
  }
  if (ctx.format === 'png-sequence') {
    const dirName = `${baseName}_frames`;
    return {
      outputName: dirName,
      outputRelPath: toPosix(path.posix.join(normSubdir, dirName, 'manifest.json')),
      previewRelPath: toPosix(path.posix.join(normSubdir, dirName, 'frame_000000.png')),
      sequenceDirRelPath: toPosix(path.posix.join(normSubdir, dirName)),
      isDirectoryOutput: true,
    };
  }
  if (ctx.format === 'wav') {
    const outputName = `${baseName}.wav`;
    return {
      outputName,
      outputRelPath: toPosix(path.posix.join(normSubdir, outputName)),
      previewRelPath: null,
      isDirectoryOutput: false,
    };
  }
  const outputName = `${baseName}.tar.gz`;
  return {
    outputName,
    outputRelPath: toPosix(path.posix.join(normSubdir, outputName)),
    previewRelPath: null,
    isDirectoryOutput: false,
  };
}

function getAllPresetsMap(doc) {
  const map = new Map(BUILTIN_PRESET_MAP);
  for (const p of doc.customPresets) map.set(p.id, p);
  return map;
}

export class RenderQueueStore {
  constructor({
    workspaceRoot,
    projectsRoot = null,
    getAllowedRoots = null,
    queues = null,
    projectStore = null,
    sequenceStore = null,
    renderExecutor = null,
    canStartJob = null,
    onUpdate = null,
  } = {}) {
    if (!workspaceRoot || typeof workspaceRoot !== 'string') {
      throw new TypeError('RenderQueueStore requires workspaceRoot');
    }
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.projectsRoot = projectsRoot ? path.resolve(projectsRoot) : null;
    this.getAllowedRoots = typeof getAllowedRoots === 'function' ? getAllowedRoots : null;
    this.queues = queues instanceof Map ? queues : new Map();
    this.projectStore = projectStore || null;
    this.sequenceStore = sequenceStore || null;
    this.renderExecutor = typeof renderExecutor === 'function' ? renderExecutor : null;
    this.canStartJob = typeof canStartJob === 'function' ? canStartJob : null;
    this.onUpdate = typeof onUpdate === 'function' ? onUpdate : null;
    this._writeSeq = 0;
    this._active = null; // { jobId, rootDir, storagePath, controller, promise }
    this._workerPromise = null;
    this._pendingInfos = new Map(); // normalizePathKey(storagePath) -> info
    this._disposed = false;
  }

  _allowedRoots(extraRoot = null) {
    const roots = [this.workspaceRoot];
    if (this.projectsRoot) roots.push(this.projectsRoot);
    if (this.getAllowedRoots) {
      for (const r of this.getAllowedRoots() || []) {
        if (typeof r === 'string' && r.trim()) roots.push(r);
      }
    }
    if (extraRoot) roots.push(extraRoot);
    return [...new Set(roots.map((r) => path.resolve(r)))];
  }

  _resolveStorage(scenePath, projectIdHint = null) {
    const { absScenePath, realSceneDir } = resolveAuthorizedSceneDir(
      scenePath,
      this._allowedRoots(),
      { label: 'scenePath', requireDirExists: false },
    );

    let projectId = null;
    let rootDir = realSceneDir;

    if (this.projectsRoot) {
      try {
        const realProjects = canonicalizePath(this.projectsRoot);
        let cur = realSceneDir;
        for (let depth = 0; depth < 32; depth += 1) {
          if (!isUnderDir(cur, realProjects)) break;
          if (normalizePathKey(cur) === normalizePathKey(realProjects)) break;
          if (fsSync.existsSync(path.join(cur, 'fremion.project.json'))) {
            const slug = path.basename(cur);
            if (SAFE_ID_RE.test(slug)) {
              projectId = nfc(slug);
              rootDir = cur;
              break;
            }
          }
          const parent = path.dirname(cur);
          if (parent === cur) break;
          cur = parent;
        }
      } catch {
        // leave standalone
      }
    }

    if (!projectId && projectIdHint && this.projectsRoot && SAFE_ID_RE.test(String(projectIdHint))) {
      const candidate = path.join(canonicalizePath(this.projectsRoot), String(projectIdHint));
      if (isUnderDir(candidate, canonicalizePath(this.projectsRoot)) && fsSync.existsSync(path.join(candidate, 'fremion.project.json'))) {
        projectId = nfc(projectIdHint);
        rootDir = candidate;
      }
    }

    const storagePath = path.join(rootDir, RENDER_QUEUE_FILE);
    assertNoSymlinkOrHardlink(storagePath, rootDir, 'render-queue.json');
    return { absScenePath, sceneDir: realSceneDir, rootDir, projectId, storagePath };
  }

  async _enqueue(storagePath, fn) {
    const key = `render-queue:${normalizePathKey(storagePath)}`;
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.queues.set(key, next);
    try {
      return await next;
    } finally {
      if (this.queues.get(key) === next) {
        this.queues.delete(key);
      }
    }
  }

  async _readDoc(storagePath, rootDir) {
    assertNoSymlinkOrHardlink(storagePath, rootDir, 'render-queue.json');
    let raw;
    try {
      raw = await fs.readFile(storagePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return createEmptyQueueDoc();
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw makeError(500, `Corrupted render-queue.json: ${err.message}`);
    }
    let doc;
    try {
      assertNoForbiddenDeep(parsed, 'render-queue.json');
      doc = normalizeLoadedDoc(parsed);
    } catch (err) {
      throw makeError(500, `Corrupted render-queue.json: ${err.message}`);
    }
    // Recover any stale running jobs left behind by a prior crash
    const activeId = this._active?.jobId || null;
    let recovered = false;
    const stillActive = [];
    for (const job of doc.jobs) {
      if (job.status === 'running' && job.id !== activeId) {
        recovered = true;
        doc.history.unshift({
          ...job,
          status: 'failed',
          stage: 'failed',
          error: 'Interrupted by previous server restart',
          diagnosticHint: 'hint.interrupted',
          finishedSeq: doc.seq,
        });
      } else {
        stillActive.push(job);
      }
    }
    if (recovered) {
      doc.jobs = stillActive;
      doc.history = doc.history.slice(0, MAX_RENDER_HISTORY);
      await this._writeDoc(storagePath, rootDir, doc);
    }
    return doc;
  }

  async _writeDoc(storagePath, rootDir, doc) {
    assertNoSymlinkOrHardlink(storagePath, rootDir, 'render-queue.json');
    walkRejectSymlinksBelow(rootDir, rootDir, 'render queue root', { includeLeaf: true });
    await fs.mkdir(rootDir, { recursive: true });
    const tmpPath = path.join(rootDir, `.${RENDER_QUEUE_FILE}.${process.pid}.${++this._writeSeq}.tmp`);
    const text = `${JSON.stringify(doc, null, 2).normalize('NFC')}\n`;
    try {
      await fs.writeFile(tmpPath, text, 'utf8');
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          await fs.rename(tmpPath, storagePath);
          break;
        } catch (err) {
          const transient = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
          if (!transient || attempt === 7) throw err;
          await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        }
      }
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  _emit(action, storageInfo, doc, extra = {}) {
    if (!this.onUpdate) return;
    try {
      this.onUpdate({
        action,
        seq: doc.seq,
        ...extra,
        queue: serializeState(doc, {
          projectId: storageInfo.projectId,
          rootDir: storageInfo.rootDir,
          storagePath: storageInfo.storagePath,
          busy: Boolean(this._active),
          activeJobId: this._active?.jobId || null,
        }),
      });
    } catch {
      // listener errors must never break queue persistence
    }
  }

  _resolveContainedOutput(rootDir, relPath, label = 'output path') {
    validateRawSegments(relPath, label, {
      rejectDotAndEmpty: true,
      extraForbiddenSegments: EXTRA_FORBIDDEN_OUTPUT_SEGMENTS,
    });
    const normRel = nfc(relPath).replace(/\\/g, '/');
    if (normRel.startsWith('/') || /^[a-zA-Z]:/.test(normRel)) {
      throw makeError(403, `Absolute path forbidden for ${label}`);
    }
    const absTarget = path.resolve(rootDir, ...normRel.split('/'));
    if (!isUnderDir(absTarget, rootDir) || normalizePathKey(absTarget) === normalizePathKey(rootDir)) {
      throw makeError(403, `${label} escapes authorized root`);
    }
    walkRejectSymlinksBelow(absTarget, rootDir, label, { includeLeaf: true });
    return absTarget;
  }

  kickPending() {
    if (!this._disposed && this._pendingInfos.size > 0) {
      this._kickWorker(null);
    }
  }

  isBusy() {
    return Boolean(this._active || this._workerPromise);
  }

  async waitForIdle() {
    while (this._workerPromise) {
      await this._workerPromise.catch(() => {});
    }
  }

  async dispose() {
    this._disposed = true;
    if (this._active?.controller && !this._active.controller.signal.aborted) {
      this._active.controller.abort(makeError(499, 'Render queue shutting down'));
    }
    await this.waitForIdle();
  }

  async load(scenePath, { projectId = null } = {}) {
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
  }

  async updateSettings(scenePath, patch = {}, { expectedSeq = undefined, projectId = null } = {}) {
    assertAllowedKeys(patch, SETTINGS_KEYS, 'render queue settings');
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      if (Object.hasOwn(patch, 'namingTemplate')) {
        doc.namingTemplate = validateNamingTemplate(patch.namingTemplate);
      }
      if (Object.hasOwn(patch, 'outputSubdir')) {
        doc.outputSubdir = validateOutputSubdir(patch.outputSubdir);
      }
      doc.seq += 1;
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('settings-updated', info, doc);
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
  }

  async createPreset(scenePath, presetInput = {}, { expectedSeq = undefined, projectId = null } = {}) {
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      if (doc.customPresets.length >= MAX_CUSTOM_PRESETS) {
        throw makeError(400, `Maximum ${MAX_CUSTOM_PRESETS} custom presets reached`);
      }
      const existing = new Set(doc.customPresets.map((p) => p.id));
      const clean = validateCustomPreset(presetInput, existing);
      doc.customPresets.push(clean);
      doc.seq += 1;
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('preset-created', info, doc, { presetId: clean.id });
      return {
        preset: clean,
        queue: serializeState(doc, {
          projectId: info.projectId,
          rootDir: info.rootDir,
          storagePath: info.storagePath,
          busy: Boolean(this._active),
          activeJobId: this._active?.jobId || null,
        }),
      };
    });
  }

  async deletePreset(scenePath, presetId, { expectedSeq = undefined, projectId = null } = {}) {
    const cleanId = validatePresetId(presetId);
    if (BUILTIN_PRESET_MAP.has(cleanId)) {
      throw makeError(403, `Cannot delete built-in preset "${cleanId}"`);
    }
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      const idx = doc.customPresets.findIndex((p) => p.id === cleanId);
      if (idx === -1) {
        throw makeError(404, `Preset "${cleanId}" not found`);
      }
      doc.customPresets.splice(idx, 1);
      doc.seq += 1;
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('preset-deleted', info, doc, { presetId: cleanId });
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
  }

  _buildNormalizedJobSpec(rawSpec, presetsMap, doc, info, sceneMeta = {}) {
    assertAllowedKeys(rawSpec, JOB_INPUT_KEYS, 'render job');
    const presetId = rawSpec.presetId ? validatePresetId(rawSpec.presetId) : null;
    const preset = presetId ? presetsMap.get(presetId) : null;
    if (presetId && !preset) {
      throw makeError(404, `Export preset "${presetId}" not found`);
    }

    const format = rawSpec.format !== undefined ? nfc(rawSpec.format).trim() : (preset?.format || 'mp4');
    if (!FORMAT_SET.has(format)) {
      throw makeError(400, `Invalid export format "${format}"`);
    }

    const scope = rawSpec.scope !== undefined ? nfc(rawSpec.scope).trim() : (preset?.scope || 'scene');
    if (!SCOPE_SET.has(scope)) {
      throw makeError(400, `Invalid export scope "${scope}"`);
    }

    if (format === 'bundle' && !info.projectId) {
      throw makeError(400, 'Project bundle export requires a scene inside a managed project');
    }
    if (format === 'bundle' && scope !== 'scene') {
      throw makeError(400, `Project bundle export only supports scope "scene", got "${scope}"`);
    }
    if ((format === 'mp4' || format === 'wav') && scope === 'frame') {
      throw makeError(400, `Export format "${format}" does not support single-frame scope "frame"`);
    }
    if (format === 'png-thumbnail' && scope !== 'frame' && scope !== 'scene' && scope !== 'sequence') {
      throw makeError(400, `PNG thumbnail export does not support scope "${scope}"`);
    }
    if (scope === 'sequence' && !info.projectId) {
      throw makeError(400, 'Sequence export scope requires a scene inside a managed project');
    }

    const defaultW = Number.isInteger(sceneMeta?.width) && sceneMeta.width >= 64 ? sceneMeta.width : 1920;
    const defaultH = Number.isInteger(sceneMeta?.height) && sceneMeta.height >= 64 ? sceneMeta.height : 1080;
    const defaultFps = Number.isInteger(sceneMeta?.fps) && sceneMeta.fps >= 1 ? sceneMeta.fps : 60;
    const maxFrame = Number.isInteger(sceneMeta?.durationInFrames) && sceneMeta.durationInFrames > 0
      ? sceneMeta.durationInFrames - 1
      : null;

    const needsVideoDims = format === 'mp4' || format === 'png-sequence' || format === 'png-thumbnail';
    const width = needsVideoDims
      ? validateDimension(rawSpec.width ?? preset?.width ?? defaultW, 'width')
      : null;
    const height = needsVideoDims
      ? validateDimension(rawSpec.height ?? preset?.height ?? defaultH, 'height')
      : null;
    const fps = format === 'bundle'
      ? null
      : validateFps(rawSpec.fps ?? preset?.fps ?? defaultFps);
    const crf = format === 'mp4'
      ? validateCrf(rawSpec.crf ?? preset?.crf ?? 18, { allowNull: false })
      : null;
    const includeAudio = rawSpec.includeAudio !== undefined
      ? Boolean(rawSpec.includeAudio)
      : (preset ? Boolean(preset.includeAudio) : (format === 'mp4' || format === 'wav' || format === 'bundle'));
    const mastering = rawSpec.mastering !== undefined
      ? Boolean(rawSpec.mastering)
      : (preset ? Boolean(preset.mastering) : (format === 'mp4' || format === 'wav'));

    let startFrame = null;
    let endFrame = null;
    let frame = null;
    let section = null;

    if (scope === 'range') {
      const sRaw = rawSpec.startFrame ?? 0;
      const eRaw = rawSpec.endFrame ?? (maxFrame !== null ? maxFrame : 0);
      if (!Number.isInteger(sRaw) || sRaw < 0) throw makeError(400, 'startFrame must be a non-negative integer');
      if (!Number.isInteger(eRaw) || eRaw < 0) throw makeError(400, 'endFrame must be a non-negative integer');
      if (sRaw > eRaw) throw makeError(400, `startFrame (${sRaw}) must be <= endFrame (${eRaw})`);
      if (maxFrame !== null && eRaw > maxFrame) {
        throw makeError(400, `endFrame (${eRaw}) exceeds scene maxFrame (${maxFrame})`);
      }
      startFrame = sRaw;
      endFrame = eRaw;
    } else if (scope === 'frame') {
      const fRaw = rawSpec.frame ?? 0;
      if (!Number.isInteger(fRaw) || fRaw < 0) throw makeError(400, 'frame must be a non-negative integer');
      if (maxFrame !== null && fRaw > maxFrame) {
        throw makeError(400, `frame (${fRaw}) exceeds scene maxFrame (${maxFrame})`);
      }
      frame = fRaw;
    } else if (scope === 'section') {
      const cleanSec = nfc(rawSpec.section ?? '').trim();
      if (!cleanSec || cleanSec.length > 128 || cleanSec.startsWith('-') || SECTION_FORBIDDEN_RE.test(cleanSec)) {
        throw makeError(400, 'Invalid section identifier');
      }
      section = cleanSec;
    }

    const namingTemplate = rawSpec.namingTemplate !== undefined
      ? validateNamingTemplate(rawSpec.namingTemplate)
      : doc.namingTemplate;
    const outputSubdir = rawSpec.outputSubdir !== undefined
      ? validateOutputSubdir(rawSpec.outputSubdir)
      : doc.outputSubdir;
    const label = rawSpec.label ? nfc(rawSpec.label).trim().slice(0, 120) : (preset?.label || format);

    return {
      presetId: preset?.id || 'custom',
      format,
      scope,
      label,
      width,
      height,
      fps,
      crf,
      includeAudio,
      mastering,
      startFrame,
      endFrame,
      frame,
      section,
      namingTemplate,
      outputSubdir,
    };
  }

  async enqueue(scenePath, request = {}, { expectedSeq = undefined, projectId = null, sceneMeta = {}, autoStart = true } = {}) {
    assertAllowedKeys(request, ENQUEUE_KEYS, 'render queue enqueue');
    const info = this._resolveStorage(scenePath, projectId);
    let createdJobs = [];
    let state;

    await this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      const presetsMap = getAllPresetsMap(doc);

      let rawSpecs = [];
      if (Array.isArray(request.jobs) && Array.isArray(request.presetIds)) {
        throw makeError(400, 'Cannot combine "jobs" and "presetIds" in the same enqueue request');
      }
      if (Array.isArray(request.jobs)) {
        if (request.jobs.length === 0) throw makeError(400, 'jobs array must not be empty');
        rawSpecs = request.jobs;
      } else if (Array.isArray(request.presetIds)) {
        if (request.presetIds.length === 0) throw makeError(400, 'presetIds array must not be empty');
        const { presetIds, jobs: _ignoredJobs, ...sharedOverrides } = request;
        rawSpecs = presetIds.map((pid) => ({ ...sharedOverrides, presetId: pid }));
      } else {
        rawSpecs = [request];
      }

      if (doc.jobs.length + rawSpecs.length > MAX_QUEUED_JOBS) {
        throw makeError(400, `Render queue limit (${MAX_QUEUED_JOBS}) exceeded`);
      }

      const isBatch = rawSpecs.length > 1;
      const batchId = isBatch ? `batch_${String(doc.nextBatchSeq++).padStart(4, '0')}` : null;
      const sceneId = sanitizeSegment(sceneMeta?.id || path.basename(info.absScenePath, path.extname(info.absScenePath)), 'scene');
      const relScenePath = isUnderDir(info.absScenePath, info.rootDir)
        ? toPosix(path.relative(info.rootDir, info.absScenePath))
        : path.basename(info.absScenePath);

      const staged = [];
      for (const specRaw of rawSpecs) {
        const cfg = this._buildNormalizedJobSpec(specRaw, presetsMap, doc, info, sceneMeta);
        const jobNum = doc.nextJobSeq;
        doc.nextJobSeq += 1;
        doc.seq += 1;
        const outSpec = buildOutputSpec(cfg.namingTemplate, cfg.outputSubdir, {
          projectId: info.projectId,
          sceneId,
          presetId: cfg.presetId,
          format: cfg.format,
          seq: jobNum,
          width: cfg.width,
          height: cfg.height,
          fps: cfg.fps,
        });
        // Validate path safety strictly before persisting job
        this._resolveContainedOutput(info.rootDir, outSpec.outputRelPath, 'output path');
        if (outSpec.previewRelPath) {
          this._resolveContainedOutput(info.rootDir, outSpec.previewRelPath, 'preview path');
        }
        const job = {
          id: `job_${String(jobNum).padStart(4, '0')}`,
          batchId,
          retryOf: null,
          presetId: cfg.presetId,
          format: cfg.format,
          scope: cfg.scope,
          label: cfg.label,
          sceneId,
          scenePath: info.absScenePath,
          relScenePath: nfc(relScenePath),
          projectId: info.projectId,
          config: cfg,
          status: 'queued',
          stage: 'queued',
          progress: 0,
          outputName: outSpec.outputName,
          outputRelPath: outSpec.outputRelPath,
          previewRelPath: outSpec.previewRelPath,
          sequenceDirRelPath: outSpec.sequenceDirRelPath || null,
          byteSize: null,
          sha256: null,
          durationFrames: cfg.scope === 'range'
            ? (cfg.endFrame - cfg.startFrame + 1)
            : (cfg.scope === 'frame' ? 1 : (Number.isInteger(sceneMeta?.durationInFrames) ? sceneMeta.durationInFrames : null)),
          width: cfg.width,
          height: cfg.height,
          fps: cfg.fps,
          error: null,
          diagnosticHint: null,
          queuedSeq: doc.seq,
          startedSeq: null,
          finishedSeq: null,
        };
        staged.push(job);
      }

      doc.jobs.push(...staged);
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      createdJobs = staged.map(sanitizeJobForClient);
      state = serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
      this._emit('enqueued', info, doc, { jobIds: createdJobs.map((j) => j.id) });
    });

    if (autoStart && !this._disposed) {
      this._kickWorker(info);
    }

    return { createdJobs, queue: state };
  }

  async pause(scenePath, { expectedSeq = undefined, projectId = null } = {}) {
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      doc.paused = true;
      doc.seq += 1;
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('paused', info, doc);
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
  }

  async resume(scenePath, { expectedSeq = undefined, projectId = null, autoStart = true } = {}) {
    const info = this._resolveStorage(scenePath, projectId);
    const state = await this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      doc.paused = false;
      doc.seq += 1;
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('resumed', info, doc);
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
    if (autoStart && !this._disposed) {
      this._kickWorker(info);
    }
    return state;
  }

  async cancelJob(scenePath, jobId, { expectedSeq = undefined, projectId = null } = {}) {
    const cleanId = validatePresetId(jobId);
    const info = this._resolveStorage(scenePath, projectId);

    // Check if running active job
    let waitFinalized = null;
    const queuedResult = await this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      const idx = doc.jobs.findIndex((j) => j.id === cleanId);
      if (idx === -1) {
        throw makeError(404, `Job "${cleanId}" not found in active queue`);
      }
      const target = doc.jobs[idx];
      if (target.status === 'running' && this._active?.jobId === cleanId) {
        waitFinalized = this._active.finalizedPromise || null;
        this._active.controller.abort(makeError(499, 'Cancelled by user'));
        return null;
      }
      // Queued job — cancel immediately
      doc.jobs.splice(idx, 1);
      doc.seq += 1;
      const cancelled = {
        ...target,
        status: 'cancelled',
        stage: 'cancelled',
        error: 'Cancelled by user',
        diagnosticHint: 'hint.cancelled',
        finishedSeq: doc.seq,
      };
      doc.history.unshift(cancelled);
      doc.history = doc.history.slice(0, MAX_RENDER_HISTORY);
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('job-cancelled', info, doc, { jobId: cleanId });
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });

    if (queuedResult) return queuedResult;
    if (waitFinalized) {
      await waitFinalized.catch(() => {});
    }
    return this.load(scenePath, { projectId });
  }

  async retryJob(scenePath, jobId, { expectedSeq = undefined, projectId = null, autoStart = true } = {}) {
    const cleanId = validatePresetId(jobId);
    const info = this._resolveStorage(scenePath, projectId);
    let createdJob = null;
    let state;

    await this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      const source = doc.history.find((h) => h.id === cleanId);
      if (!source) {
        throw makeError(404, `History job "${cleanId}" not found`);
      }
      if (doc.jobs.length >= MAX_QUEUED_JOBS) {
        throw makeError(400, `Render queue limit (${MAX_QUEUED_JOBS}) exceeded`);
      }
      const cfg = { ...(source.config || {}) };
      const jobNum = doc.nextJobSeq;
      doc.nextJobSeq += 1;
      doc.seq += 1;
      const outSpec = buildOutputSpec(cfg.namingTemplate || doc.namingTemplate, cfg.outputSubdir || doc.outputSubdir, {
        projectId: source.projectId || info.projectId,
        sceneId: source.sceneId || 'scene',
        presetId: source.presetId || cfg.presetId || 'custom',
        format: source.format || cfg.format || 'mp4',
        seq: jobNum,
        width: source.width ?? cfg.width,
        height: source.height ?? cfg.height,
        fps: source.fps ?? cfg.fps,
      });
      const sourceScenePath = source.scenePath || info.absScenePath;
      const { absScenePath: authorizedScenePath } = resolveAuthorizedSceneDir(
        sourceScenePath,
        this._allowedRoots(info.rootDir),
        { label: 'scenePath', requireDirExists: false },
      );
      this._resolveContainedOutput(info.rootDir, outSpec.outputRelPath, 'output path');
      createdJob = {
        id: `job_${String(jobNum).padStart(4, '0')}`,
        batchId: null,
        retryOf: source.id,
        presetId: source.presetId,
        format: source.format,
        scope: source.scope,
        label: source.label,
        sceneId: source.sceneId,
        scenePath: authorizedScenePath,
        relScenePath: source.relScenePath,
        projectId: source.projectId || info.projectId,
        config: cfg,
        status: 'queued',
        stage: 'queued',
        progress: 0,
        outputName: outSpec.outputName,
        outputRelPath: outSpec.outputRelPath,
        previewRelPath: outSpec.previewRelPath,
        sequenceDirRelPath: outSpec.sequenceDirRelPath || null,
        byteSize: null,
        sha256: null,
        durationFrames: source.durationFrames ?? null,
        width: source.width ?? cfg.width ?? null,
        height: source.height ?? cfg.height ?? null,
        fps: source.fps ?? cfg.fps ?? null,
        error: null,
        diagnosticHint: null,
        queuedSeq: doc.seq,
        startedSeq: null,
        finishedSeq: null,
      };
      doc.jobs.push(createdJob);
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('job-retried', info, doc, { jobId: createdJob.id, retryOf: source.id });
      state = serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });

    if (autoStart && !this._disposed) {
      this._kickWorker(info);
    }
    return { createdJob: sanitizeJobForClient(createdJob), queue: state };
  }

  async reorderJob(scenePath, jobId, payload = {}, { expectedSeq = undefined, projectId = null } = {}) {
    assertAllowedKeys(payload, REORDER_KEYS, 'job reorder');
    const cleanId = validatePresetId(jobId);
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      const idx = doc.jobs.findIndex((j) => j.id === cleanId);
      if (idx === -1) throw makeError(404, `Job "${cleanId}" not found in active queue`);
      if (doc.jobs[idx].status === 'running') {
        throw makeError(409, 'Cannot reorder a currently running job');
      }
      const minIdx = doc.jobs.findIndex((j) => j.status === 'queued');
      const floorIdx = minIdx === -1 ? 0 : minIdx;
      let targetIdx = idx;
      if (payload.toIndex !== undefined) {
        if (!Number.isInteger(payload.toIndex) || payload.toIndex < floorIdx || payload.toIndex >= doc.jobs.length) {
          throw makeError(400, `toIndex must be an integer in [${floorIdx}, ${doc.jobs.length - 1}]`);
        }
        targetIdx = payload.toIndex;
      } else if (payload.direction === 'up') {
        targetIdx = Math.max(floorIdx, idx - 1);
      } else if (payload.direction === 'down') {
        targetIdx = Math.min(doc.jobs.length - 1, idx + 1);
      } else if (payload.direction === 'top') {
        targetIdx = floorIdx;
      } else if (payload.direction === 'bottom') {
        targetIdx = doc.jobs.length - 1;
      } else {
        throw makeError(400, 'direction must be up, down, top, or bottom (or provide toIndex)');
      }

      if (targetIdx !== idx) {
        const [item] = doc.jobs.splice(idx, 1);
        doc.jobs.splice(targetIdx, 0, item);
        doc.seq += 1;
        await this._writeDoc(info.storagePath, info.rootDir, doc);
        this._emit('job-reordered', info, doc, { jobId: cleanId, toIndex: targetIdx });
      }
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
  }

  async deleteJob(scenePath, jobId, { expectedSeq = undefined, projectId = null } = {}) {
    const cleanId = validatePresetId(jobId);
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      const qIdx = doc.jobs.findIndex((j) => j.id === cleanId);
      if (qIdx !== -1) {
        if (doc.jobs[qIdx].status === 'running') {
          throw makeError(409, 'Cannot delete a running job; cancel it first');
        }
        doc.jobs.splice(qIdx, 1);
      } else {
        const hIdx = doc.history.findIndex((h) => h.id === cleanId);
        if (hIdx === -1) throw makeError(404, `Job "${cleanId}" not found`);
        doc.history.splice(hIdx, 1);
      }
      doc.seq += 1;
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('job-deleted', info, doc, { jobId: cleanId });
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
  }

  async clearFinished(scenePath, { expectedSeq = undefined, projectId = null } = {}) {
    const info = this._resolveStorage(scenePath, projectId);
    return this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      checkExpectedSeq(doc, expectedSeq);
      doc.history = [];
      doc.seq += 1;
      await this._writeDoc(info.storagePath, info.rootDir, doc);
      this._emit('history-cleared', info, doc);
      return serializeState(doc, {
        projectId: info.projectId,
        rootDir: info.rootDir,
        storagePath: info.storagePath,
        busy: Boolean(this._active),
        activeJobId: this._active?.jobId || null,
      });
    });
  }

  async resolveOutputFile(scenePath, jobId, { variant = 'output', projectId = null } = {}) {
    const cleanId = validatePresetId(jobId);
    const info = this._resolveStorage(scenePath, projectId);
    const job = await this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      return doc.history.find((h) => h.id === cleanId) || null;
    });
    if (!job) throw makeError(404, `Completed job "${cleanId}" not found`);
    if (job.status !== 'completed') {
      throw makeError(409, `Job "${cleanId}" has no completed output (status=${job.status})`);
    }
    const relTarget = variant === 'preview' ? (job.previewRelPath || job.outputRelPath) : job.outputRelPath;
    if (!relTarget) {
      throw makeError(404, `Job "${cleanId}" has no ${variant} artifact`);
    }
    const absPath = this._resolveContainedOutput(info.rootDir, relTarget, 'render output');
    let st;
    try {
      st = await fs.lstat(absPath);
    } catch (err) {
      if (err?.code === 'ENOENT') throw makeError(404, `Render output file not found: ${relTarget}`);
      throw err;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) {
      throw makeError(403, 'Render output must be a regular non-symlink, non-hardlink file');
    }
    const realRoot = canonicalizePath(info.rootDir);
    const realFile = canonicalizePath(absPath);
    if (!isUnderDir(realFile, realRoot)) {
      throw makeError(403, 'Render output escapes authorized root');
    }
    return {
      absPath: realFile,
      relPath: relTarget,
      filename: path.basename(realFile),
      contentType: getContentTypeForFormat(job.format, realFile),
      byteSize: st.size,
      job,
    };
  }

  async compareJobs(scenePath, jobIdA, jobIdB, { projectId = null } = {}) {
    const idA = validatePresetId(jobIdA);
    const idB = validatePresetId(jobIdB);
    const info = this._resolveStorage(scenePath, projectId);
    const { a, b } = await this._enqueue(info.storagePath, async () => {
      const doc = await this._readDoc(info.storagePath, info.rootDir);
      return {
        a: doc.history.find((h) => h.id === idA) || doc.jobs.find((j) => j.id === idA) || null,
        b: doc.history.find((h) => h.id === idB) || doc.jobs.find((j) => j.id === idB) || null,
      };
    });
    if (!a) throw makeError(404, `Job "${idA}" not found`);
    if (!b) throw makeError(404, `Job "${idB}" not found`);

    const fields = [
      { key: 'format', label: 'Format', valA: a.format, valB: b.format },
      { key: 'scope', label: 'Scope', valA: a.scope, valB: b.scope },
      { key: 'presetId', label: 'Preset', valA: a.presetId, valB: b.presetId },
      { key: 'resolution', label: 'Resolution', valA: (a.width && a.height) ? `${a.width}x${a.height}` : 'n/a', valB: (b.width && b.height) ? `${b.width}x${b.height}` : 'n/a' },
      { key: 'fps', label: 'FPS', valA: a.fps ?? 'n/a', valB: b.fps ?? 'n/a' },
      { key: 'crf', label: 'CRF', valA: a.config?.crf ?? 'n/a', valB: b.config?.crf ?? 'n/a' },
      { key: 'includeAudio', label: 'Audio', valA: Boolean(a.config?.includeAudio), valB: Boolean(b.config?.includeAudio) },
      { key: 'mastering', label: 'Mastering', valA: Boolean(a.config?.mastering), valB: Boolean(b.config?.mastering) },
    ];
    const configDiffs = fields.map((f) => ({
      ...f,
      changed: String(f.valA) !== String(f.valB),
    }));

    const byteSizeA = Number.isFinite(a.byteSize) ? a.byteSize : null;
    const byteSizeB = Number.isFinite(b.byteSize) ? b.byteSize : null;
    const durationFramesA = Number.isFinite(a.durationFrames) ? a.durationFrames : null;
    const durationFramesB = Number.isFinite(b.durationFrames) ? b.durationFrames : null;
    const sha256Match = Boolean(a.sha256 && b.sha256 && a.sha256 === b.sha256);

    const checkArtifactExists = (rel) => {
      if (!rel) return false;
      try {
        const abs = this._resolveContainedOutput(info.rootDir, rel, 'compare output');
        return fsSync.existsSync(abs);
      } catch {
        return false;
      }
    };

    const summarize = (j) => {
      const hasPreview = j.status === 'completed' && Boolean(j.previewRelPath || j.outputRelPath);
      const outputExists = j.status === 'completed' && checkArtifactExists(j.outputRelPath);
      const previewExists = hasPreview && checkArtifactExists(j.previewRelPath || j.outputRelPath);
      const previewKind = j.format === 'mp4'
        ? 'video'
        : ((j.format === 'png-thumbnail' || j.format === 'png-sequence') ? 'image' : (j.format === 'wav' ? 'audio' : 'file'));
      return {
        id: j.id,
        label: j.label,
        presetId: j.presetId,
        format: j.format,
        scope: j.scope,
        status: j.status,
        outputRelPath: j.outputRelPath,
        outputExists,
        previewExists,
        width: j.width,
        height: j.height,
        fps: j.fps,
        durationFrames: j.durationFrames,
        byteSize: j.byteSize,
        sha256: j.sha256,
        previewKind,
        previewUrl: previewExists ? `/api/render-queue/output?jobId=${encodeURIComponent(j.id)}&variant=preview` : null,
        outputUrl: outputExists ? `/api/render-queue/output?jobId=${encodeURIComponent(j.id)}&variant=output` : null,
      };
    };

    return {
      jobA: summarize(a),
      jobB: summarize(b),
      configDiffs,
      artifactDiffs: {
        byteSizeA,
        byteSizeB,
        byteSizeDelta: (byteSizeA !== null && byteSizeB !== null) ? (byteSizeB - byteSizeA) : null,
        durationFramesA,
        durationFramesB,
        durationFramesDelta: (durationFramesA !== null && durationFramesB !== null) ? (durationFramesB - durationFramesA) : null,
        sha256A: a.sha256 || null,
        sha256B: b.sha256 || null,
        sha256Match,
      },
    };
  }

  _kickWorker(info) {
    if (this._disposed) return;
    if (info?.storagePath) {
      this._pendingInfos.set(normalizePathKey(info.storagePath), info);
    }
    if (this._workerPromise) return;
    const p = this._runWorkerLoop()
      .catch(() => {})
      .finally(() => {
        if (this._workerPromise === p) {
          this._workerPromise = null;
        }
        if (!this._disposed && this._pendingInfos.size > 0 && (!this.canStartJob || this.canStartJob())) {
          this._kickWorker(null);
        }
      });
    this._workerPromise = p;
  }

  async _runWorkerLoop() {
    while (!this._disposed && this._pendingInfos.size > 0) {
      if (this.canStartJob && !this.canStartJob()) {
        // Defer without failing or dequeuing; caller invokes kickPending() when renderer frees up
        return;
      }
      const [firstKey, info] = this._pendingInfos.entries().next().value;
      const controller = new AbortController();
      let resolveFinalized = () => {};
      const finalizedPromise = new Promise((resolve) => { resolveFinalized = resolve; });

      const nextJob = await this._enqueue(info.storagePath, async () => {
        const doc = await this._readDoc(info.storagePath, info.rootDir);
        if (doc.paused || this._disposed) return null;
        const idx = doc.jobs.findIndex((j) => j.status === 'queued');
        if (idx === -1) return null;
        const job = doc.jobs[idx];
        doc.seq += 1;
        job.status = 'running';
        job.stage = 'preparing';
        job.progress = 0;
        job.startedSeq = doc.seq;
        // Set _active BEFORE writing/emitting so concurrent _readDoc() never misclassifies this job as stale
        this._active = {
          jobId: job.id,
          rootDir: info.rootDir,
          storagePath: info.storagePath,
          controller,
          finalizedPromise,
        };
        try {
          await this._writeDoc(info.storagePath, info.rootDir, doc);
        } catch (err) {
          this._active = null;
          throw err;
        }
        this._emit('job-started', info, doc, { jobId: job.id });
        return { ...job, config: { ...(job.config || {}) } };
      });

      if (!nextJob) {
        resolveFinalized();
        this._pendingInfos.delete(firstKey);
        continue;
      }

      // Rotate key to back so multiple project/scene queues drain fairly
      this._pendingInfos.delete(firstKey);
      this._pendingInfos.set(firstKey, info);

      let lastProgressEmit = -1;
      let lastStageEmit = 'preparing';
      const reportProgress = async ({ progress = null, stage = null } = {}) => {
        const pct = progress !== null && Number.isFinite(progress) ? Math.max(0, Math.min(0.99, progress)) : null;
        const nextStage = typeof stage === 'string' && stage ? stage : lastStageEmit;
        const stageChanged = nextStage !== lastStageEmit;
        const progressJumped = pct !== null && (pct - lastProgressEmit >= 0.05 || lastProgressEmit < 0);
        if (!stageChanged && !progressJumped) return;
        if (pct !== null) lastProgressEmit = pct;
        lastStageEmit = nextStage;
        await this._enqueue(info.storagePath, async () => {
          const doc = await this._readDoc(info.storagePath, info.rootDir);
          const live = doc.jobs.find((j) => j.id === nextJob.id);
          if (!live || live.status !== 'running') return;
          if (pct !== null && pct >= live.progress) live.progress = Number(pct.toFixed(3));
          live.stage = nextStage;
          doc.seq += 1;
          await this._writeDoc(info.storagePath, info.rootDir, doc);
          this._emit('job-progress', info, doc, { jobId: nextJob.id, progress: live.progress, stage: live.stage });
        }).catch(() => {});
      };

      let outcome;
      let outputAbsPath = null;
      let sequenceDirAbsPath = null;
      try {
        if (!this.renderExecutor) {
          throw makeError(500, 'No renderExecutor configured on RenderQueueStore');
        }
        const { absScenePath: authorizedScenePath } = resolveAuthorizedSceneDir(
          nextJob.scenePath,
          this._allowedRoots(info.rootDir),
          { label: 'scenePath', requireDirExists: false },
        );
        outputAbsPath = this._resolveContainedOutput(info.rootDir, nextJob.outputRelPath, 'output path');
        const previewAbsPath = nextJob.previewRelPath
          ? this._resolveContainedOutput(info.rootDir, nextJob.previewRelPath, 'preview path')
          : null;
        sequenceDirAbsPath = nextJob.sequenceDirRelPath
          ? this._resolveContainedOutput(info.rootDir, nextJob.sequenceDirRelPath, 'sequence output dir')
          : null;
        await fs.mkdir(path.dirname(outputAbsPath), { recursive: true });
        walkRejectSymlinksBelow(path.dirname(outputAbsPath), info.rootDir, 'output parent directory', { includeLeaf: true });

        if (controller.signal.aborted) {
          throw makeError(499, 'Cancelled by user');
        }

        const execResult = await this.renderExecutor({
          job: nextJob,
          scenePath: authorizedScenePath,
          rootDir: info.rootDir,
          projectId: nextJob.projectId || info.projectId,
          outputAbsPath,
          outputRelPath: nextJob.outputRelPath,
          previewAbsPath,
          previewRelPath: nextJob.previewRelPath,
          sequenceDirAbsPath,
          signal: controller.signal,
          onProgress: reportProgress,
          projectStore: this.projectStore,
          sequenceStore: this.sequenceStore,
        });

        if (controller.signal.aborted) {
          throw makeError(499, 'Cancelled by user');
        }

        await reportProgress({ progress: 0.98, stage: 'verifying' });
        let byteSize = Number.isFinite(execResult?.byteSize) ? execResult.byteSize : null;
        let sha256 = typeof execResult?.sha256 === 'string' && execResult.sha256 ? execResult.sha256 : null;
        if (byteSize === null || !sha256) {
          const hashed = await computeFileSha256(outputAbsPath);
          byteSize = byteSize ?? hashed.byteSize;
          sha256 = sha256 || hashed.sha256;
        }
        outcome = {
          status: 'completed',
          stage: 'completed',
          progress: 1,
          byteSize,
          sha256,
          durationFrames: Number.isInteger(execResult?.durationFrames) ? execResult.durationFrames : nextJob.durationFrames,
          width: Number.isInteger(execResult?.width) ? execResult.width : nextJob.width,
          height: Number.isInteger(execResult?.height) ? execResult.height : nextJob.height,
          fps: Number.isInteger(execResult?.fps) ? execResult.fps : nextJob.fps,
          error: null,
          diagnosticHint: null,
        };
      } catch (err) {
        if (sequenceDirAbsPath) {
          await fs.rm(sequenceDirAbsPath, { recursive: true, force: true }).catch(() => {});
        } else if (outputAbsPath) {
          await fs.unlink(outputAbsPath).catch(() => {});
        }
        const isCancelled = controller.signal.aborted || err?.name === 'AbortError' || err?.statusCode === 499;
        outcome = {
          status: isCancelled ? 'cancelled' : 'failed',
          stage: isCancelled ? 'cancelled' : 'failed',
          error: nfc(err?.message || (isCancelled ? 'Cancelled by user' : 'Render failed')),
          diagnosticHint: isCancelled ? 'hint.cancelled' : classifyDiagnosticHint(err),
        };
      }

      // Keep this._active set until the finalized history write finishes so concurrent
      // _readDoc() never misclassifies the finishing job as a stale crash entry.
      await this._enqueue(info.storagePath, async () => {
        try {
          const doc = await this._readDoc(info.storagePath, info.rootDir);
          const idx = doc.jobs.findIndex((j) => j.id === nextJob.id);
          const base = idx !== -1 ? doc.jobs.splice(idx, 1)[0] : nextJob;
          doc.seq += 1;
          const finished = {
            ...base,
            ...outcome,
            finishedSeq: doc.seq,
          };
          doc.history.unshift(finished);
          doc.history = doc.history.slice(0, MAX_RENDER_HISTORY);
          await this._writeDoc(info.storagePath, info.rootDir, doc);
          this._active = null;
          this._emit(`job-${outcome.status}`, info, doc, { jobId: finished.id, status: finished.status });
        } finally {
          if (this._active?.jobId === nextJob.id) this._active = null;
        }
      }).finally(() => {
        resolveFinalized();
      });
    }
  }
}

export default {
  RENDER_QUEUE_SCHEMA,
  RENDER_QUEUE_FILE,
  BUILTIN_RENDER_PRESETS,
  ALLOWED_RENDER_FORMATS,
  ALLOWED_RENDER_SCOPES,
  ALLOWED_NAMING_TOKENS,
  validateNamingTemplate,
  validateOutputSubdir,
  formatOutputBaseName,
  RenderQueueStore,
};

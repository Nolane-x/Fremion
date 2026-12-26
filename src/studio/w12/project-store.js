/**
 * Fremion Studio — Wave 12 Project History & Management Store (`W12-M2`, `ADR-056`)
 *
 * Manages portable, self-contained projects under `projects/<slug>/` with schema
 * `'fremion.project/v1'`:
 * - Full CRUD (create from 5 templates, list incl. legacy `scenes/*`, update, clone, rename,
 *   archive/unarchive, confirmed delete, import legacy scene without deleting original)
 * - Autosave & crash-recovery journal (`.fremion/journal.json`) with monotonic `seq`
 * - Named checkpoints (`.fremion/checkpoints/<id>.json`), structured diff, and safe restore
 *   (automatically creates a pre-restore safety checkpoint before rollback)
 * - Project integrity auditor & containment-safe asset relink
 * - Deterministic pure-Node POSIX USTAR `.tar.gz` packager & strict archive validator
 *   (rejects typeflags '1' hardlink, '2' symlink, '3' char dev, '4' block dev, '6' FIFO,
 *   PAX headers, traversal, absolute paths, drive letters, NUL bytes, and symlinks/hardlinks)
 *
 * Zero external runtime dependencies, zero unseeded RNG, zero wall-clock calls.
 */

import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

import { canonicalizePath } from '../board-store.js';
import {
  PROJECT_TEMPLATES,
  PROJECT_TEMPLATE_META,
  buildTemplateSceneSource,
} from '../collab-helpers.js';

export const PROJECT_SCHEMA = 'fremion.project/v1';
export const PROJECT_MANIFEST_FILE = 'fremion.project.json';
const SEQUENCE_FILE = 'sequence.json';
const SEQUENCE_SCHEMA = 'fremion.sequence/v1';
export const PROJECT_META_DIR = '.fremion';
export const PROJECT_JOURNAL_FILE = 'journal.json';
export const PROJECT_CHECKPOINTS_DIR = 'checkpoints';
export const PROJECT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const CHECKPOINT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,95}$/;

export const ALLOWED_ASPECTS = Object.freeze(['16:9', '9:16', '1:1']);
export const ALLOWED_FPS = Object.freeze([30, 60]);
export const ALLOWED_LOCALES = Object.freeze(['vi', 'en']);
export const ALLOWED_AUTHORS = Object.freeze(['human', 'agent', 'system']);

export const ALLOWED_PROJECT_TOP_KEYS = Object.freeze([
  'schema',
  'seq',
  'projectId',
  'title',
  'description',
  'tags',
  'pinned',
  'archived',
  'template',
  'locale',
  'defaultScene',
  'scenes',
  'settings',
  'activePresetId',
  'designSystemPath',
  'sequencePath',
  'assetIndexPath',
  'renderQueuePath',
  'lastAuthor',
  'createdSeq',
  'updatedSeq',
  'createdAt',
  'updatedAt',
]);

const ALLOWED_PROJECT_TOP_KEY_SET = new Set(ALLOWED_PROJECT_TOP_KEYS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const FORBIDDEN_USTAR_TYPEFLAGS = new Set(['1', '2', '3', '4', '6', 'x', 'g', 'X', 'L', 'K', 'S']);
const ALLOWED_USTAR_TYPEFLAGS = new Set(['0', '\0', '5']);
const EXCLUDED_PACKAGE_DIRS = new Set(['dist', 'node_modules', '.git']);
const EXCLUDED_RUNTIME_ROOT_FILES = new Set(['render-queue.json', 'workspace-layouts.json']);
const ALLOWED_RELINK_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif',
  '.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac',
  '.json', '.geojson', '.topojson', '.vtt', '.srt', '.js', '.mjs', '.excalidraw',
]);
const CHECKPOINT_CAPTURE_EXTS = new Set(['.js', '.mjs', '.json', '.excalidraw', '.vtt', '.srt']);
const MAX_CHECKPOINT_FILE_BYTES = 2_000_000;
const MAX_CHECKPOINT_TOTAL_BYTES = 8_000_000;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 1024;
const MAX_ARCHIVE_ENTRY_BYTES = 32_000_000;
const MAX_ARCHIVE_TOTAL_BYTES = 128_000_000;
const MAX_JSON_DEPTH = 24;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 48;
const MAX_TITLE_LENGTH = 120;
const MAX_DESC_LENGTH = 1000;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function makeError(statusCode, message, code = null) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertNoForbiddenKeys(value, label = 'payload', depth = 0) {
  if (depth > MAX_JSON_DEPTH) {
    throw makeError(400, `${label} exceeds maximum nesting depth (${MAX_JSON_DEPTH})`);
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenKeys(value[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) {
    throw makeError(400, `${label} must be a plain JSON object`);
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
    }
    assertNoForbiddenKeys(value[key], `${label}.${key}`, depth + 1);
  }
}

export function parseSafeJson(rawText, label = 'JSON') {
  if (typeof rawText !== 'string') {
    throw makeError(400, `${label} must be a string`);
  }
  const clean = rawText.replace(/^\uFEFF/, '');
  // Fast raw scan so even "__proto__" keys stripped by JSON.parse reviver nuances are caught
  if (/"(?:__proto__|constructor|prototype)"\s*:/.test(clean)) {
    throw makeError(400, `Forbidden prototype-pollution key in ${label}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(clean, (key, val) => {
      if (key && FORBIDDEN_KEYS.has(key)) {
        throw makeError(400, `Forbidden prototype-pollution key "${key}" in ${label}`);
      }
      return val;
    });
  } catch (err) {
    if (err?.statusCode) throw err;
    throw makeError(400, `Invalid JSON in ${label}: ${err?.message || 'parse error'}`);
  }
  assertNoForbiddenKeys(parsed, label);
  return parsed;
}

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

function toPosix(relPath) {
  return String(relPath).split(path.sep).join('/');
}

function compareAscii(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isUnderDir(candidatePath, baseDir, { allowEqual = false } = {}) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCand = path.resolve(candidatePath);
  const cmpBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const cmpCand = process.platform === 'win32' ? resolvedCand.toLowerCase() : resolvedCand;
  if (cmpCand === cmpBase) return allowEqual;
  const rel = path.relative(cmpBase, cmpCand);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function normalizeSlug(raw) {
  const input = nfc(raw).trim();
  if (!input) {
    throw makeError(400, 'Project slug must be a non-empty string');
  }
  const lowered = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!PROJECT_SLUG_RE.test(lowered) || WINDOWS_RESERVED_RE.test(lowered)) {
    throw makeError(400, `Invalid project slug "${raw}": must match ${PROJECT_SLUG_RE}`);
  }
  return lowered;
}

export function assertValidSlug(raw, label = 'projectId') {
  const slug = nfc(raw).trim();
  if (
    !slug
    || slug.includes('\0')
    || /%00|%2e%2e|%2f|%5c/i.test(slug)
    || slug.includes('..')
    || slug.includes('/')
    || slug.includes('\\')
    || slug.includes(':')
    || !PROJECT_SLUG_RE.test(slug)
    || WINDOWS_RESERVED_RE.test(slug)
  ) {
    throw makeError(400, `Invalid ${label} "${slug}": expected lowercase slug matching ${PROJECT_SLUG_RE}`);
  }
  return slug;
}

function resolveTargetSlug(rawExplicit, fallbackTitle, label = 'slug') {
  if (rawExplicit !== undefined && rawExplicit !== null && String(rawExplicit).trim() !== '') {
    return assertValidSlug(String(rawExplicit), label);
  }
  return normalizeSlug(fallbackTitle);
}

export function assertValidRelPath(rawRel, label = 'path', { allowEmpty = false } = {}) {
  if (typeof rawRel !== 'string') {
    throw makeError(400, `${label} must be a string`);
  }
  const trimmed = nfc(rawRel).trim();
  if (!trimmed) {
    if (allowEmpty) return '';
    throw makeError(400, `${label} must be a non-empty relative path`);
  }
  if (trimmed.includes('\0') || /%00/i.test(trimmed)) {
    throw makeError(400, `${label} contains forbidden NUL byte`);
  }
  if (/%2e%2e/i.test(trimmed) || /%2f|%5c/i.test(trimmed)) {
    throw makeError(400, `${label} contains forbidden encoded traversal sequence`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || path.isAbsolute(trimmed)) {
    throw makeError(403, `${label} must be relative (absolute path forbidden)`);
  }
  if (/^[A-Za-z]:/.test(trimmed) || trimmed.includes(':')) {
    throw makeError(403, `${label} contains forbidden drive prefix or stream syntax`);
  }
  const normalized = trimmed.replace(/\\/g, '/');
  const rawSegs = normalized.split('/');
  const outSegs = [];
  for (const seg of rawSegs) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      throw makeError(403, `${label} contains forbidden path traversal ".."`);
    }
    if (WINDOWS_RESERVED_RE.test(seg)) {
      throw makeError(400, `${label} contains reserved device segment "${seg}"`);
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      throw makeError(400, `${label} contains invalid trailing dot or space in "${seg}"`);
    }
    outSegs.push(seg);
  }
  if (outSegs.length === 0) {
    if (allowEmpty) return '';
    throw makeError(400, `${label} resolved to empty relative path`);
  }
  return outSegs.join('/');
}

async function assertNoSymlinkOrHardlink(baseDir, relPath, { allowMissingLeaf = false, allowDir = false, allowHardlink = false } = {}) {
  const realBase = canonicalizePath(baseDir);
  const safeRel = assertValidRelPath(relPath, 'path');
  const segs = safeRel.split('/');
  let cur = realBase;
  for (let i = 0; i < segs.length; i++) {
    const isLeaf = i === segs.length - 1;
    cur = path.join(cur, segs[i]);
    let st;
    try {
      st = await fs.lstat(cur);
    } catch (err) {
      if (err?.code === 'ENOENT' && allowMissingLeaf) {
        if (!isUnderDir(cur, realBase)) {
          throw makeError(403, `Path escapes root: "${safeRel}"`);
        }
        return { absPath: cur, relPath: safeRel, exists: false, stat: null };
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw makeError(403, `Symbolic link rejected at "${safeRel}"`);
    }
    if (!isLeaf && !st.isDirectory()) {
      throw makeError(400, `Intermediate path segment is not a directory: "${safeRel}"`);
    }
    if (isLeaf) {
      if (st.isDirectory() && !allowDir) {
        throw makeError(400, `Expected regular file, got directory: "${safeRel}"`);
      }
      if (!st.isDirectory() && !st.isFile()) {
        throw makeError(403, `Special file rejected at "${safeRel}"`);
      }
      if (st.isFile() && !allowHardlink && st.nlink > 1) {
        throw makeError(403, `Hardlink rejected (nlink=${st.nlink}) at "${safeRel}"`);
      }
    }
    const realCur = canonicalizePath(cur);
    if (!isUnderDir(realCur, realBase)) {
      throw makeError(403, `Canonical path escapes root: "${safeRel}"`);
    }
  }
  return { absPath: cur, relPath: safeRel, exists: true, stat: await fs.lstat(cur) };
}

async function assertDirNoSymlink(dirPath, rootBase) {
  const realBase = canonicalizePath(rootBase);
  const rel = path.relative(realBase, path.resolve(dirPath));
  if (!rel || rel === '.') {
    const st = await fs.lstat(realBase).catch(() => null);
    if (st && st.isSymbolicLink()) {
      throw makeError(403, 'Root directory cannot be a symlink');
    }
    return realBase;
  }
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw makeError(403, 'Directory escapes containment root');
  }
  const segs = rel.split(path.sep);
  let cur = realBase;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    const st = await fs.lstat(cur).catch((e) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
    if (!st) break;
    if (st.isSymbolicLink()) {
      throw makeError(403, `Symbolic link directory rejected: "${seg}"`);
    }
    if (!st.isDirectory()) {
      throw makeError(400, `Expected directory, got non-directory: "${seg}"`);
    }
  }
  const realTarget = canonicalizePath(dirPath);
  if (!isUnderDir(realTarget, realBase, { allowEqual: true })) {
    throw makeError(403, 'Canonical directory escapes containment root');
  }
  return realTarget;
}

async function sleepMs(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeFileAtomic(filePath, content, seqHint = 0) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${seqHint}`;
  const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  await fs.writeFile(tempPath, data);
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rename(tempPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') {
        await sleepMs(20 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  await fs.unlink(tempPath).catch(() => {});
  throw lastErr;
}

function normalizeTags(rawTags) {
  if (rawTags === undefined || rawTags === null) return [];
  const arr = Array.isArray(rawTags)
    ? rawTags
    : typeof rawTags === 'string'
      ? rawTags.split(',')
      : null;
  if (!arr) {
    throw makeError(400, 'tags must be an array of strings or comma-separated string');
  }
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = nfc(item).trim().slice(0, MAX_TAG_LENGTH);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function aspectToDims(aspect) {
  if (aspect === '9:16') return { width: 1080, height: 1920 };
  if (aspect === '1:1') return { width: 1080, height: 1080 };
  return { width: 1920, height: 1080 };
}

function validateSettings(rawSettings) {
  if (rawSettings === undefined || rawSettings === null) {
    return { aspect: '16:9', width: 1920, height: 1080, fps: 60 };
  }
  if (!isPlainObject(rawSettings)) {
    throw makeError(400, 'settings must be a plain object');
  }
  assertNoForbiddenKeys(rawSettings, 'settings');
  const aspect = rawSettings.aspect !== undefined ? nfc(rawSettings.aspect).trim() : '16:9';
  if (!ALLOWED_ASPECTS.includes(aspect)) {
    throw makeError(400, `Unsupported aspect "${aspect}"; expected ${ALLOWED_ASPECTS.join(', ')}`);
  }
  const fps = rawSettings.fps !== undefined ? Number(rawSettings.fps) : 60;
  if (!ALLOWED_FPS.includes(fps)) {
    throw makeError(400, `Unsupported fps "${rawSettings.fps}"; expected ${ALLOWED_FPS.join(', ')}`);
  }
  const dims = aspectToDims(aspect);
  const width = rawSettings.width !== undefined ? Number(rawSettings.width) : dims.width;
  const height = rawSettings.height !== undefined ? Number(rawSettings.height) : dims.height;
  if (!Number.isInteger(width) || width < 320 || width > 7680) {
    throw makeError(400, 'settings.width must be an integer in [320, 7680]');
  }
  if (!Number.isInteger(height) || height < 320 || height > 7680) {
    throw makeError(400, 'settings.height must be an integer in [320, 7680]');
  }
  return { aspect, width, height, fps };
}

export function validateProjectManifest(raw) {
  if (!isPlainObject(raw)) {
    throw makeError(400, 'Project manifest must be a plain JSON object');
  }
  assertNoForbiddenKeys(raw, PROJECT_MANIFEST_FILE);
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_PROJECT_TOP_KEY_SET.has(key)) {
      throw makeError(400, `Unknown top-level key "${key}" in ${PROJECT_MANIFEST_FILE}`);
    }
  }
  if (raw.schema !== PROJECT_SCHEMA) {
    throw makeError(400, `Invalid project schema "${raw.schema}"; expected "${PROJECT_SCHEMA}"`);
  }
  const projectId = assertValidSlug(raw.projectId, 'projectId');
  const seq = Number(raw.seq);
  if (!Number.isInteger(seq) || seq < 0) {
    throw makeError(400, 'project.seq must be a non-negative integer');
  }
  const createdSeq = raw.createdSeq !== undefined ? Number(raw.createdSeq) : seq;
  const updatedSeq = raw.updatedSeq !== undefined ? Number(raw.updatedSeq) : seq;
  if (!Number.isInteger(createdSeq) || createdSeq < 0 || !Number.isInteger(updatedSeq) || updatedSeq < 0) {
    throw makeError(400, 'createdSeq and updatedSeq must be non-negative integers');
  }
  const title = nfc(raw.title ?? projectId).trim().slice(0, MAX_TITLE_LENGTH);
  if (!title) {
    throw makeError(400, 'project.title must be a non-empty string');
  }
  const description = nfc(raw.description ?? '').trim().slice(0, MAX_DESC_LENGTH);
  const tags = normalizeTags(raw.tags ?? []);
  const pinned = Boolean(raw.pinned);
  const archived = Boolean(raw.archived);
  const template = raw.template ? nfc(raw.template).trim() : 'blank';
  const locale = raw.locale !== undefined ? nfc(raw.locale).trim().toLowerCase() : 'vi';
  if (!ALLOWED_LOCALES.includes(locale)) {
    throw makeError(400, `Unsupported locale "${locale}"; expected vi or en`);
  }
  const defaultScene = assertValidRelPath(raw.defaultScene ?? 'scene.js', 'defaultScene');
  if (!Array.isArray(raw.scenes) || raw.scenes.length === 0) {
    throw makeError(400, 'project.scenes must be a non-empty array');
  }
  const scenes = raw.scenes.map((s, idx) => assertValidRelPath(s, `scenes[${idx}]`));
  const settings = validateSettings(raw.settings);
  const lastAuthor = raw.lastAuthor !== undefined ? nfc(raw.lastAuthor).trim().toLowerCase() : 'human';
  if (!ALLOWED_AUTHORS.includes(lastAuthor)) {
    throw makeError(400, `Unsupported lastAuthor "${lastAuthor}"`);
  }
  const activePresetId = raw.activePresetId ? nfc(raw.activePresetId).trim().slice(0, 64) : 'editorial-default';
  const designSystemPath = assertValidRelPath(raw.designSystemPath ?? 'design-system.json', 'designSystemPath');
  const sequencePath = assertValidRelPath(raw.sequencePath ?? 'sequence.json', 'sequencePath');
  const assetIndexPath = assertValidRelPath(raw.assetIndexPath ?? 'assets.index.json', 'assetIndexPath');
  const renderQueuePath = assertValidRelPath(raw.renderQueuePath ?? 'render-queue.json', 'renderQueuePath');

  return {
    schema: PROJECT_SCHEMA,
    seq,
    projectId,
    title,
    description,
    tags,
    pinned,
    archived,
    template,
    locale,
    defaultScene,
    scenes: [...new Set(scenes)],
    settings,
    activePresetId,
    designSystemPath,
    sequencePath,
    assetIndexPath,
    renderQueuePath,
    lastAuthor,
    createdSeq,
    updatedSeq,
    createdAt: typeof raw.createdAt === 'string' ? nfc(raw.createdAt) : null,
    updatedAt: typeof raw.updatedAt === 'string' ? nfc(raw.updatedAt) : null,
  };
}

function isMetaDirPath(safeRel) {
  const lower = String(safeRel).toLowerCase();
  return lower === PROJECT_META_DIR || lower.startsWith(`${PROJECT_META_DIR}/`);
}

function isManifestFilePath(safeRel) {
  return String(safeRel).toLowerCase() === PROJECT_MANIFEST_FILE;
}

function assertValidJournalFilePath(rawRel, label = 'snapshot file') {
  const safeRel = assertValidRelPath(rawRel, label);
  if (isMetaDirPath(safeRel)) {
    throw makeError(403, `${label} cannot target protected directory "${PROJECT_META_DIR}/"`);
  }
  const ext = path.extname(safeRel).toLowerCase();
  if (!CHECKPOINT_CAPTURE_EXTS.has(ext)) {
    throw makeError(400, `${label} has disallowed extension "${ext || '(none)'}": "${safeRel}"`);
  }
  return safeRel;
}

function assertNotMetaDirPath(safeRel, label = 'path') {
  if (isMetaDirPath(safeRel)) {
    throw makeError(403, `${label} cannot target protected directory "${PROJECT_META_DIR}/"`);
  }
}

function validatePendingSnapshot(snapshot) {
  if (snapshot === null || snapshot === undefined) return null;
  if (!isPlainObject(snapshot)) {
    throw makeError(400, 'pendingSnapshot must be a plain object');
  }
  assertNoForbiddenKeys(snapshot, 'pendingSnapshot');
  const serialized = JSON.stringify(snapshot);
  const byteLen = Buffer.byteLength(serialized, 'utf8');
  if (byteLen > MAX_SNAPSHOT_BYTES) {
    throw makeError(413, `pendingSnapshot exceeds maximum size (${byteLen} > ${MAX_SNAPSHOT_BYTES} bytes)`);
  }
  if (snapshot.manifestPatch !== undefined) {
    if (!isPlainObject(snapshot.manifestPatch)) {
      throw makeError(400, 'pendingSnapshot.manifestPatch must be a plain object');
    }
    assertNoForbiddenKeys(snapshot.manifestPatch, 'pendingSnapshot.manifestPatch');
  }
  if (snapshot.files !== undefined) {
    if (!isPlainObject(snapshot.files)) {
      throw makeError(400, 'pendingSnapshot.files must be a plain object');
    }
    for (const [relPath, content] of Object.entries(snapshot.files)) {
      const safeRel = assertValidJournalFilePath(relPath, 'pendingSnapshot.files');
      if (typeof content !== 'string') {
        throw makeError(400, `pendingSnapshot.files["${safeRel}"] must be a string`);
      }
      if (isManifestFilePath(safeRel)) {
        validateProjectManifest(parseSafeJson(content, `pendingSnapshot.files.${PROJECT_MANIFEST_FILE}`));
      }
    }
  }
  return structuredClone(snapshot);
}

function mergeSettings(curSettings, patchSettings) {
  const base = { ...curSettings };
  if (
    patchSettings.aspect !== undefined
    && nfc(patchSettings.aspect).trim() !== curSettings.aspect
    && patchSettings.width === undefined
    && patchSettings.height === undefined
  ) {
    delete base.width;
    delete base.height;
  }
  return validateSettings({ ...base, ...patchSettings });
}

function writeOctal(buf, offset, length, value) {
  const n = Math.floor(Number(value));
  const maxVal = (8 ** (length - 1)) - 1;
  if (!Number.isFinite(n) || n < 0 || n > maxVal) {
    throw makeError(400, `USTAR octal field overflow: value ${value} out of range [0, ${maxVal}]`);
  }
  const oct = n.toString(8).padStart(length - 1, '0');
  buf.write(oct, offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function encodeUstarHeader(entryPath, size, typeflag, mode) {
  const header = Buffer.alloc(512, 0);
  const cleanPath = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const isDir = typeflag === '5';
  const pathBytes = Buffer.from(cleanPath, 'utf8');
  if (pathBytes.length <= 100) {
    pathBytes.copy(header, 0);
  } else {
    // Search '/' boundaries right-to-left (ignoring trailing '/' on dirs) for prefix<=155 && name<=100
    const searchable = isDir ? cleanPath.replace(/\/+$/, '') : cleanPath;
    let splitPrefix = null;
    let splitName = null;
    let slashIdx = searchable.lastIndexOf('/');
    while (slashIdx > 0) {
      const candPrefix = cleanPath.slice(0, slashIdx);
      const candName = cleanPath.slice(slashIdx + 1);
      if (Buffer.byteLength(candPrefix, 'utf8') <= 155 && Buffer.byteLength(candName, 'utf8') <= 100) {
        splitPrefix = candPrefix;
        splitName = candName;
        break;
      }
      slashIdx = searchable.lastIndexOf('/', slashIdx - 1);
    }
    if (!splitPrefix || !splitName) {
      throw makeError(400, `Archive entry path exceeds POSIX USTAR prefix/name limit: "${cleanPath}"`);
    }
    Buffer.from(splitName, 'utf8').copy(header, 0);
    Buffer.from(splitPrefix, 'utf8').copy(header, 345);
  }

  writeOctal(header, 100, 8, mode); // mode
  writeOctal(header, 108, 8, 0); // uid = 0 (deterministic)
  writeOctal(header, 116, 8, 0); // gid = 0 (deterministic)
  writeOctal(header, 124, 12, size); // size
  writeOctal(header, 136, 12, 0); // mtime = 0 (deterministic)
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  // uname/gname empty (zeroed) for deterministic cross-host output
  writeOctal(header, 329, 8, 0); // devmajor
  writeOctal(header, 337, 8, 0); // devminor

  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i];
  const chkStr = checksum.toString(8).padStart(6, '0');
  header.write(chkStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

/**
 * Build a byte-for-byte deterministic POSIX USTAR `.tar.gz` Buffer.
 * - Sorted POSIX paths
 * - `mtime = 0`, `uid = 0`, `gid = 0`, empty `uname`/`gname`
 * - Normalized gzip header (`mtime = 0`, `OS = 0x03`)
 */
export function buildUstarArchiveBuffer(entries) {
  if (!Array.isArray(entries)) {
    throw makeError(400, 'Archive entries must be an array');
  }
  const normalized = entries.map((e) => {
    const type = e.type === 'dir' ? 'dir' : 'file';
    const cleanPath = assertValidRelPath(e.path, 'archive entry path');
    const data = type === 'dir'
      ? Buffer.alloc(0)
      : (Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8'));
    return {
      path: type === 'dir' && !cleanPath.endsWith('/') ? `${cleanPath}/` : cleanPath,
      type,
      data,
    };
  });
  normalized.sort((a, b) => compareAscii(a.path, b.path));

  const chunks = [];
  for (const item of normalized) {
    if (item.type === 'dir') {
      chunks.push(encodeUstarHeader(item.path, 0, '5', 0o755));
      continue;
    }
    chunks.push(encodeUstarHeader(item.path, item.data.length, '0', 0o644));
    if (item.data.length > 0) {
      chunks.push(item.data);
      const rem = item.data.length % 512;
      if (rem !== 0) {
        chunks.push(Buffer.alloc(512 - rem, 0));
      }
    }
  }
  // Two 512-byte zero EOF blocks
  chunks.push(Buffer.alloc(1024, 0));

  const tarBuf = Buffer.concat(chunks);
  const gzBuf = Buffer.from(zlib.gzipSync(tarBuf, { level: 9 }));
  // Force deterministic gzip header: bytes 4..7 = mtime (0), byte 9 = OS (0x03 Unix)
  if (gzBuf.length >= 10 && gzBuf[0] === 0x1f && gzBuf[1] === 0x8b) {
    gzBuf[4] = 0;
    gzBuf[5] = 0;
    gzBuf[6] = 0;
    gzBuf[7] = 0;
    gzBuf[9] = 0x03;
  }
  return gzBuf;
}

function parseOctal(buf, offset, length) {
  const slice = buf.subarray(offset, offset + length);
  const str = slice.toString('ascii').replace(/\0.*$/, '').trim();
  if (!str) return 0;
  if (!/^[0-7]+$/.test(str)) {
    throw makeError(400, `Invalid octal field in USTAR header: "${str}"`);
  }
  return Number.parseInt(str, 8);
}

/**
 * Strictly validate a POSIX USTAR `.tar.gz` archive Buffer.
 * Rejects typeflags '1' (hardlink), '2' (symlink), '3' (char dev), '4' (block dev),
 * '6' (FIFO), PAX/GNU extended headers, checksum mismatches, path traversal, and caps.
 */
export function validateUstarArchive(tgzBuffer, {
  maxEntries = MAX_ARCHIVE_ENTRIES,
  maxEntryBytes = MAX_ARCHIVE_ENTRY_BYTES,
  maxTotalBytes = MAX_ARCHIVE_TOTAL_BYTES,
} = {}) {
  if (!Buffer.isBuffer(tgzBuffer)) {
    throw makeError(400, 'Archive input must be a Buffer');
  }
  let tarBuf;
  try {
    tarBuf = zlib.gunzipSync(tgzBuffer, { maxOutputLength: maxTotalBytes + 2 * 1024 * 1024 });
  } catch (err) {
    throw makeError(400, `Invalid or oversized gzip archive: ${err?.message || 'gunzip error'}`);
  }
  if (tarBuf.length < 1024 || tarBuf.length % 512 !== 0) {
    throw makeError(400, 'Invalid TAR archive length (must be >= 1024 and multiple of 512)');
  }

  const entries = [];
  const seenFiles = new Set();
  const seenDirs = new Set();
  const seenImplicitDirs = new Set();
  let offset = 0;
  let totalBytes = 0;
  let foundEof = false;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    let isZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        isZero = false;
        break;
      }
    }
    if (isZero) {
      foundEof = true;
      if (offset + 1024 > tarBuf.length) {
        throw makeError(400, 'Archive is missing required two 512-byte zero EOF blocks');
      }
      for (let i = offset; i < tarBuf.length; i++) {
        if (tarBuf[i] !== 0) {
          throw makeError(400, `Archive contains non-zero trailing garbage at byte ${i}`);
        }
      }
      break;
    }

    // Verify USTAR checksum
    const storedChecksum = parseOctal(header, 148, 8);
    let computedChecksum = 0;
    for (let i = 0; i < 512; i++) {
      computedChecksum += (i >= 148 && i < 156) ? 0x20 : header[i];
    }
    if (storedChecksum !== computedChecksum) {
      throw makeError(400, `USTAR header checksum mismatch (expected ${computedChecksum}, got ${storedChecksum})`);
    }

    // Enforce POSIX USTAR magic & version
    const magic = header.subarray(257, 263).toString('ascii');
    if (magic !== 'ustar\0') {
      throw makeError(400, `Invalid POSIX USTAR magic header "${magic.replace(/\0/g, '\\0')}"`);
    }
    const version = header.subarray(263, 265).toString('ascii');
    if (version !== '00') {
      throw makeError(400, `Invalid POSIX USTAR version "${version}" (expected "00")`);
    }

    const typeflag = String.fromCharCode(header[156]);
    if (FORBIDDEN_USTAR_TYPEFLAGS.has(typeflag) || !ALLOWED_USTAR_TYPEFLAGS.has(typeflag)) {
      throw makeError(403, `Forbidden POSIX USTAR typeflag "${typeflag}" rejected`);
    }

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const isDir = typeflag === '5';
    if (!rawName || rawName.startsWith('/') || rawPrefix.startsWith('/') || rawPrefix.endsWith('/')) {
      throw makeError(400, `Invalid leading/trailing slash or empty name in USTAR header: prefix="${rawPrefix}" name="${rawName}"`);
    }
    if (!isDir && rawName.endsWith('/')) {
      throw makeError(400, `Non-directory archive entry cannot end with "/": "${rawName}"`);
    }
    const fullName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const trimmedName = isDir ? fullName.replace(/\/+$/, '') : fullName;
    const safePath = assertValidRelPath(trimmedName, 'archive entry');
    const lowerPath = safePath.toLowerCase();
    const parts = lowerPath.split('/');
    for (let i = 1; i < parts.length; i++) {
      const ancestor = parts.slice(0, i).join('/');
      if (seenFiles.has(ancestor)) {
        throw makeError(400, `Archive file/directory collision: "${safePath}" conflicts with file "${ancestor}"`);
      }
      seenImplicitDirs.add(ancestor);
    }
    if (isDir) {
      if (seenDirs.has(lowerPath)) {
        throw makeError(400, `Duplicate archive entry path "${safePath}/" rejected`);
      }
      if (seenFiles.has(lowerPath)) {
        throw makeError(400, `Archive file/directory collision: "${safePath}/" conflicts with file`);
      }
      seenDirs.add(lowerPath);
    } else {
      if (seenFiles.has(lowerPath)) {
        throw makeError(400, `Duplicate archive entry path "${safePath}" rejected`);
      }
      if (seenDirs.has(lowerPath) || seenImplicitDirs.has(lowerPath)) {
        throw makeError(400, `Archive file/directory collision: "${safePath}" conflicts with directory`);
      }
      seenFiles.add(lowerPath);
    }

    const size = parseOctal(header, 124, 12);
    if (!Number.isSafeInteger(size) || size < 0 || size > maxEntryBytes) {
      throw makeError(400, `Archive entry "${safePath}" exceeds size limit (${size})`);
    }
    if (isDir && size !== 0) {
      throw makeError(400, `Directory entry "${safePath}" must have size 0`);
    }
    totalBytes += size;
    if (totalBytes > maxTotalBytes) {
      throw makeError(400, `Archive exceeds maximum total uncompressed size (${maxTotalBytes})`);
    }
    if (entries.length >= maxEntries) {
      throw makeError(400, `Archive exceeds maximum entry count (${maxEntries})`);
    }

    offset += 512;
    const paddedSize = Math.ceil(size / 512) * 512;
    if (offset + paddedSize > tarBuf.length) {
      throw makeError(400, `Truncated archive entry payload for "${safePath}"`);
    }
    const data = size > 0 ? Buffer.from(tarBuf.subarray(offset, offset + size)) : Buffer.alloc(0);
    offset += paddedSize;

    entries.push({
      path: isDir ? `${safePath}/` : safePath,
      type: isDir ? 'dir' : 'file',
      typeflag: isDir ? '5' : '0',
      size,
      sha256: sha256Hex(data),
    });
  }

  if (!foundEof) {
    throw makeError(400, 'Archive is missing required two 512-byte zero EOF blocks');
  }

  return {
    ok: true,
    entryCount: entries.length,
    totalBytes,
    entries,
  };
}

function diffFlatObjects(a, b, prefix = '', out = []) {
  const keys = new Set([
    ...Object.keys(isPlainObject(a) ? a : {}),
    ...Object.keys(isPlainObject(b) ? b : {}),
  ]);
  const sorted = [...keys].sort(compareAscii);
  for (const k of sorted) {
    const field = prefix ? `${prefix}.${k}` : k;
    const hasA = isPlainObject(a) && Object.hasOwn(a, k);
    const hasB = isPlainObject(b) && Object.hasOwn(b, k);
    const va = hasA ? a[k] : undefined;
    const vb = hasB ? b[k] : undefined;
    if (!hasA && hasB) {
      out.push({ op: 'add', field, before: undefined, after: vb });
    } else if (hasA && !hasB) {
      out.push({ op: 'remove', field, before: va, after: undefined });
    } else if (isPlainObject(va) && isPlainObject(vb)) {
      diffFlatObjects(va, vb, field, out);
    } else if (JSON.stringify(va) !== JSON.stringify(vb)) {
      out.push({ op: 'change', field, before: va, after: vb });
    }
  }
  return out;
}

function computeLineDiffSummary(beforeText, afterText) {
  const aLines = String(beforeText ?? '').split(/\r?\n/);
  const bLines = String(afterText ?? '').split(/\r?\n/);
  const aSet = new Map();
  for (const line of aLines) aSet.set(line, (aSet.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of bLines) {
    const count = aSet.get(line) ?? 0;
    if (count > 0) {
      aSet.set(line, count - 1);
      common++;
    }
  }
  return {
    linesBefore: aLines.length,
    linesAfter: bLines.length,
    addedLines: Math.max(0, bLines.length - common),
    removedLines: Math.max(0, aLines.length - common),
  };
}

function extractAssetRefsFromText(text, ext) {
  const refs = new Set();
  const str = String(text ?? '');
  if (ext === '.json' || ext === '.excalidraw') {
    const re = /"(?:src|href|path|audio|audioPath|map|mapPath|svg|svgSrc|assetPath|file)"\s*:\s*"([^"\r\n]{1,260})"/g;
    let m;
    while ((m = re.exec(str)) !== null) {
      const val = nfc(m[1]).trim();
      if (isCandidateFileRef(val)) refs.add(val);
    }
  } else {
    // JS/MJS string literals referencing asset/media paths (exclude bare module imports like ../../src/index.js)
    const re = /(?:src|href|path|audio|audioPath|map|mapPath|svg|svgSrc|assetPath|file)\s*[:=]\s*(['"`])([^'"`\r\n]{1,260})\1/g;
    let m;
    while ((m = re.exec(str)) !== null) {
      if (m[1] === '`' && m[2].includes('${')) continue;
      const val = nfc(m[2]).trim();
      if (isCandidateFileRef(val)) refs.add(val);
    }
    const assetsRe = /(['"`])(\/assets\/[^'"`\r\n]{1,240})\1/g;
    let am;
    while ((am = assetsRe.exec(str)) !== null) {
      if (am[1] === '`' && am[2].includes('${')) continue;
      const val = nfc(am[2]).trim();
      if (isCandidateFileRef(val)) refs.add(val);
    }
  }
  return [...refs].sort(compareAscii);
}

function isCandidateFileRef(val) {
  if (!val) return false;
  if (/^(?:https?:|data:|blob:|mailto:|#|node:)/i.test(val)) return false;
  if (/^[A-Za-z0-9_-]+$/.test(val)) return false;
  if (val.endsWith('/')) return false;
  const ext = path.extname(val).toLowerCase();
  if (!ext || !ALLOWED_RELINK_EXTS.has(ext)) return false;
  // Ignore engine module imports such as ../../src/index.js
  if (val.includes('/src/index.js') || val.includes('src/index.js')) return false;
  return true;
}

export class ProjectStore {
  constructor(options = {}) {
    if (!options || !options.workspaceRoot) {
      throw new TypeError('ProjectStore requires options.workspaceRoot');
    }
    this.workspaceRoot = canonicalizePath(options.workspaceRoot);
    this.projectsRoot = options.projectsRoot
      ? canonicalizePath(options.projectsRoot)
      : path.join(this.workspaceRoot, 'projects');
    this.scenesRoot = options.scenesRoot
      ? canonicalizePath(options.scenesRoot)
      : path.join(this.workspaceRoot, 'scenes');
    this.packagesRoot = options.packagesRoot
      ? canonicalizePath(options.packagesRoot)
      : path.join(this.workspaceRoot, 'dist', 'packages');
    this.assetsRoot = options.assetsRoot
      ? canonicalizePath(options.assetsRoot)
      : path.join(this.workspaceRoot, 'assets');
    this.clock = typeof options.clock === 'function' ? options.clock : null;
    this._queues = options.queues instanceof Map ? options.queues : new Map();
    this._checkpointCache = new Map();
    this._integrityCache = new Map();
    this._globalSeq = 0;
  }

  _nowIso() {
    if (!this.clock) return null;
    const v = this.clock();
    return typeof v === 'string' && v.trim() ? nfc(v.trim()) : null;
  }

  _enqueue(key, fn) {
    const prev = this._queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this._queues.set(key, tail);
    tail.finally(() => {
      if (this._queues.get(key) === tail) {
        this._queues.delete(key);
      }
    });
    return next;
  }

  _enqueueMany(keys, fn) {
    const sorted = [...new Set(keys)].sort(compareAscii);
    const run = (idx) => (idx >= sorted.length ? fn() : this._enqueue(sorted[idx], () => run(idx + 1)));
    return run(0);
  }

  async _ensureDir(dirPath, rootBase) {
    await fs.mkdir(dirPath, { recursive: true });
    return await assertDirNoSymlink(dirPath, rootBase);
  }

  async _getProjectDir(projectId, { mustExist = true } = {}) {
    const slug = assertValidSlug(projectId, 'projectId');
    const dir = path.join(this.projectsRoot, slug);
    if (mustExist) {
      await assertNoSymlinkOrHardlink(this.projectsRoot, slug, { allowDir: true });
      const realDir = await assertDirNoSymlink(dir, this.projectsRoot);
      return { slug, dir: realDir };
    }
    if (!isUnderDir(dir, this.projectsRoot)) {
      throw makeError(403, `Project path escapes projects root: "${slug}"`);
    }
    return { slug, dir };
  }

  async _readManifest(projectDir) {
    const check = await assertNoSymlinkOrHardlink(projectDir, PROJECT_MANIFEST_FILE, { allowMissingLeaf: false });
    const raw = await fs.readFile(check.absPath, 'utf8');
    const parsed = parseSafeJson(raw, PROJECT_MANIFEST_FILE);
    return validateProjectManifest(parsed);
  }

  async _writeManifest(projectDir, manifest) {
    const validated = validateProjectManifest(manifest);
    this._globalSeq += 1;
    await writeFileAtomic(
      path.join(projectDir, PROJECT_MANIFEST_FILE),
      `${JSON.stringify(validated, null, 2)}\n`,
      this._globalSeq,
    );
    this._integrityCache.delete(projectDir);
    return validated;
  }

  async _readJournal(projectDir, projectId) {
    const rel = `${PROJECT_META_DIR}/${PROJECT_JOURNAL_FILE}`;
    try {
      const check = await assertNoSymlinkOrHardlink(projectDir, rel, { allowMissingLeaf: true });
      if (!check.exists) {
        return {
          schema: 'fremion.project-journal/v1',
          projectId,
          seq: 0,
          dirty: false,
          lastSavedSeq: 0,
          pendingSnapshot: null,
          entries: [],
        };
      }
      const parsed = parseSafeJson(await fs.readFile(check.absPath, 'utf8'), rel);
      if (!isPlainObject(parsed)) {
        throw makeError(400, `Journal must be a plain JSON object: ${rel}`);
      }
      return {
        schema: 'fremion.project-journal/v1',
        projectId,
        seq: Number.isInteger(parsed.seq) && parsed.seq >= 0 ? parsed.seq : 0,
        dirty: Boolean(parsed.dirty),
        corrupted: false,
        lastSavedSeq: Number.isInteger(parsed.lastSavedSeq) && parsed.lastSavedSeq >= 0 ? parsed.lastSavedSeq : 0,
        pendingSnapshot: isPlainObject(parsed.pendingSnapshot) ? parsed.pendingSnapshot : null,
        entries: Array.isArray(parsed.entries) ? parsed.entries.slice(-50) : [],
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          schema: 'fremion.project-journal/v1',
          projectId,
          seq: 0,
          dirty: false,
          corrupted: false,
          lastSavedSeq: 0,
          pendingSnapshot: null,
          entries: [],
        };
      }
      return {
        schema: 'fremion.project-journal/v1',
        projectId,
        seq: 0,
        dirty: true,
        corrupted: true,
        lastSavedSeq: 0,
        pendingSnapshot: null,
        entries: [],
        error: nfc(err?.message || 'Corrupted journal.json'),
      };
    }
  }

  async _writeJournal(projectDir, journal) {
    const metaDir = path.join(projectDir, PROJECT_META_DIR);
    await this._ensureDir(metaDir, projectDir);
    this._globalSeq += 1;
    await writeFileAtomic(
      path.join(metaDir, PROJECT_JOURNAL_FILE),
      `${JSON.stringify(journal, null, 2)}\n`,
      this._globalSeq,
    );
    return journal;
  }

  async _readExcludedRenderDirs(realProjectDir) {
    const excluded = new Set(['renders']);
    const rqPath = path.join(realProjectDir, 'render-queue.json');
    let st;
    try {
      st = await fs.lstat(rqPath);
    } catch {
      return excluded;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1 || st.size > 4_000_000) {
      return excluded;
    }
    let parsed;
    try {
      parsed = JSON.parse(await fs.readFile(rqPath, 'utf8'));
    } catch {
      return excluded;
    }
    const PROTECTED_PROJECT_ROOT_DIRS = new Set(['scenes', 'assets']);
    const addSubdir = (raw) => {
      if (typeof raw !== 'string') return;
      const norm = nfc(raw).trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (!norm || norm === '.' || norm.includes('..') || /^[a-zA-Z]:/.test(norm)) return;
      const lower = norm.toLowerCase();
      if (PROTECTED_PROJECT_ROOT_DIRS.has(lower)) return;
      excluded.add(lower);
    };
    if (parsed && typeof parsed === 'object') {
      addSubdir(parsed.outputSubdir);
      for (const list of [parsed.jobs, parsed.history]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          addSubdir(item?.config?.outputSubdir);
        }
      }
    }
    return excluded;
  }

  async _collectProjectFiles(projectDir, {
    includeMeta = false,
    includeHidden = false,
    exts = null,
    skipped = null,
  } = {}) {
    const realProjectDir = canonicalizePath(projectDir);
    const excludedRelDirs = await this._readExcludedRenderDirs(realProjectDir);
    const out = [];

    const walk = async (curDir, relPrefix) => {
      let entries;
      try {
        entries = await fs.readdir(curDir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => compareAscii(a.name, b.name));
      for (const entry of entries) {
        const name = entry.name;
        if (EXCLUDED_PACKAGE_DIRS.has(name)) continue;
        if (name.includes('.tmp-')) continue;
        if (!relPrefix && EXCLUDED_RUNTIME_ROOT_FILES.has(name.toLowerCase())) continue;
        if (!includeMeta && name.toLowerCase() === PROJECT_META_DIR) continue;
        if (!includeHidden && name.startsWith('.') && name !== PROJECT_META_DIR) continue;

        const rel = relPrefix ? `${relPrefix}/${name}` : name;
        const abs = path.join(curDir, name);
        let st;
        try {
          st = await fs.lstat(abs);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) {
          if (skipped) skipped.push({ relPath: nfc(rel), reason: 'symlink' });
          continue;
        }
        if (st.isDirectory()) {
          if (excludedRelDirs.has(rel.toLowerCase())) continue;
          await walk(abs, rel);
          continue;
        }
        if (!st.isFile()) {
          if (skipped) skipped.push({ relPath: nfc(rel), reason: 'special-file' });
          continue;
        }
        if (st.nlink > 1) {
          if (skipped) skipped.push({ relPath: nfc(rel), reason: 'hardlink', nlink: st.nlink });
          continue;
        }
        if (exts && !exts.has(path.extname(name).toLowerCase())) continue;
        const realAbs = canonicalizePath(abs);
        if (!isUnderDir(realAbs, realProjectDir)) {
          if (skipped) skipped.push({ relPath: nfc(rel), reason: 'outside-root' });
          continue;
        }
        out.push({ relPath: nfc(rel), absPath: realAbs, size: st.size, mtimeMs: st.mtimeMs });
      }
    };

    await walk(realProjectDir, '');
    out.sort((a, b) => compareAscii(a.relPath, b.relPath));
    return out;
  }

  async _listLegacyScenes() {
    const scenes = [];
    const exists = await fs.lstat(this.scenesRoot).catch(() => null);
    if (!exists || !exists.isDirectory() || exists.isSymbolicLink()) {
      return scenes;
    }
    const realScenesRoot = canonicalizePath(this.scenesRoot);
    const walk = async (curDir, depth) => {
      if (depth > 3) return;
      let entries;
      try {
        entries = await fs.readdir(curDir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => compareAscii(a.name, b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const abs = path.join(curDir, entry.name);
        const st = await fs.lstat(abs).catch(() => null);
        if (!st || st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          await walk(abs, depth + 1);
          continue;
        }
        if (!st.isFile() || st.nlink > 1) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (ext !== '.js' && ext !== '.mjs') continue;
        const isSceneEntry = entry.name === 'scene.js' || (depth >= 2 && curDir.includes(`${path.sep}examples${path.sep}`));
        if (!isSceneEntry) continue;
        const relFromRepo = toPosix(path.relative(this.workspaceRoot, abs));
        const parentRel = toPosix(path.relative(realScenesRoot, curDir));
        const sceneSlug = entry.name === 'scene.js'
          ? parentRel.replace(/\//g, '-')
          : `${parentRel}-${path.basename(entry.name, ext)}`.replace(/\//g, '-');
        scenes.push({
          source: 'scene',
          readOnly: true,
          projectId: nfc(sceneSlug),
          title: nfc(entry.name === 'scene.js' ? path.basename(curDir) : path.basename(entry.name, ext)),
          description: '',
          tags: ['legacy-scene'],
          pinned: false,
          archived: false,
          template: 'legacy',
          locale: 'vi',
          defaultScene: nfc(relFromRepo),
          sceneRelPath: nfc(relFromRepo),
          sceneCount: 1,
          scenes: [nfc(relFromRepo)],
          settings: { aspect: '16:9', width: 1920, height: 1080, fps: 60 },
          lastAuthor: 'human',
          seq: 0,
          createdSeq: 0,
          updatedSeq: 0,
          dirty: false,
          checkpointCount: 0,
          healthy: true,
        });
      }
    };
    await walk(realScenesRoot, 0);
    return scenes;
  }

  async _buildProjectSummary(slug, projectDir) {
    const manifest = await this._readManifest(projectDir);
    const journal = await this._readJournal(projectDir, slug);
    const checkpoints = await this._listCheckpointsInDir(projectDir);
    const integrity = await this.auditIntegrity(slug).catch(() => ({ healthy: false, score: 0 }));
    const healthy = Boolean(integrity.healthy);
    const pendingCount = journal.corrupted
      ? 0
      : (journal.dirty ? Math.max(1, journal.seq - journal.lastSavedSeq) : 0);
    const defaultSceneAbs = path.join(projectDir, manifest.defaultScene);
    const defaultSceneRelFromRepo = isUnderDir(defaultSceneAbs, this.workspaceRoot)
      ? toPosix(path.relative(this.workspaceRoot, defaultSceneAbs))
      : `projects/${slug}/${manifest.defaultScene}`;
    return {
      source: 'project',
      readOnly: false,
      ...manifest,
      sceneCount: manifest.scenes.length,
      sceneRelPath: nfc(defaultSceneRelFromRepo),
      dirty: journal.dirty,
      journalCorrupted: Boolean(journal.corrupted),
      journalSeq: journal.seq,
      journalLastSavedSeq: journal.lastSavedSeq,
      pendingCount,
      checkpointCount: checkpoints.length,
      lastCheckpoint: checkpoints[0] ?? null,
      healthy,
    };
  }

  async _listCheckpointsInDir(projectDir) {
    const cpDir = path.join(projectDir, PROJECT_META_DIR, PROJECT_CHECKPOINTS_DIR);
    const st = await fs.lstat(cpDir).catch(() => null);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) {
      this._checkpointCache.delete(projectDir);
      return [];
    }
    const entries = await fs.readdir(cpDir, { withFileTypes: true }).catch(() => []);
    const candidates = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const id = entry.name.slice(0, -5);
      if (!CHECKPOINT_ID_RE.test(id)) continue;
      const rel = `${PROJECT_META_DIR}/${PROJECT_CHECKPOINTS_DIR}/${entry.name}`;
      try {
        const check = await assertNoSymlinkOrHardlink(projectDir, rel);
        candidates.push({
          id,
          name: entry.name,
          rel,
          absPath: check.absPath,
          mtimeMs: check.stat.mtimeMs,
          size: check.stat.size,
        });
      } catch {
        // skip symlink/hardlink checkpoint entry in summary list; caught by integrity audit
      }
    }
    candidates.sort((a, b) => compareAscii(a.name, b.name));
    const sig = candidates.map((c) => `${c.name}:${c.mtimeMs}:${c.size}`).join('|');
    const cached = this._checkpointCache.get(projectDir);
    if (cached && cached.sig === sig) {
      return cached.list.map((item) => ({ ...item }));
    }
    const list = [];
    for (const cand of candidates) {
      try {
        const parsed = parseSafeJson(await fs.readFile(cand.absPath, 'utf8'), cand.rel);
        list.push({
          id: nfc(parsed.id || cand.id),
          name: nfc(parsed.name || cand.id),
          note: nfc(parsed.note || ''),
          seq: Number.isInteger(parsed.seq) ? parsed.seq : 0,
          author: nfc(parsed.author || 'human'),
          isAutoPreRestore: Boolean(parsed.isAutoPreRestore),
          fileCount: parsed.files ? Object.keys(parsed.files).length : 0,
          digest: nfc(parsed.digest || ''),
          createdAt: typeof parsed.createdAt === 'string' ? nfc(parsed.createdAt) : null,
        });
      } catch {
        // skip corrupted checkpoint entry in summary list; caught by integrity audit
      }
    }
    list.sort((a, b) => (b.seq - a.seq) || compareAscii(b.id, a.id));
    this._checkpointCache.set(projectDir, { sig, list });
    return list.map((item) => ({ ...item }));
  }

  async listProjects({ includeArchived = true, includeLegacyScenes = true } = {}) {
    const projects = [];
    const errors = [];
    const rootStat = await fs.lstat(this.projectsRoot).catch(() => null);
    if (rootStat && rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
      const entries = await fs.readdir(this.projectsRoot, { withFileTypes: true }).catch(() => []);
      entries.sort((a, b) => compareAscii(a.name, b.name));
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (!PROJECT_SLUG_RE.test(entry.name)) continue;
        const projDir = path.join(this.projectsRoot, entry.name);
        const st = await fs.lstat(projDir).catch(() => null);
        if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
        const manifestExists = await fs.lstat(path.join(projDir, PROJECT_MANIFEST_FILE)).catch(() => null);
        if (!manifestExists || !manifestExists.isFile()) continue;
        try {
          const summary = await this._buildProjectSummary(entry.name, projDir);
          if (!includeArchived && summary.archived) continue;
          projects.push(summary);
        } catch (err) {
          const msg = nfc(err?.message || 'Unreadable project manifest');
          errors.push({
            projectId: entry.name,
            path: `${entry.name}/${PROJECT_MANIFEST_FILE}`,
            error: msg,
          });
          projects.push({
            source: 'project',
            readOnly: true,
            corrupted: true,
            error: msg,
            projectId: entry.name,
            title: entry.name,
            description: msg,
            tags: ['corrupted'],
            pinned: false,
            archived: false,
            template: 'corrupted',
            locale: 'vi',
            defaultScene: 'scene.js',
            sceneRelPath: '',
            sceneCount: 0,
            scenes: [],
            settings: { aspect: '16:9', width: 1920, height: 1080, fps: 60 },
            lastAuthor: 'system',
            seq: 0,
            createdSeq: 0,
            updatedSeq: 0,
            dirty: false,
            journalCorrupted: false,
            pendingCount: 0,
            checkpointCount: 0,
            lastCheckpoint: null,
            healthy: false,
          });
        }
      }
    }
    projects.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.updatedSeq !== a.updatedSeq) return b.updatedSeq - a.updatedSeq;
      return compareAscii(a.projectId, b.projectId);
    });
    const legacyScenes = includeLegacyScenes ? await this._listLegacyScenes() : [];
    const healthyCount = projects.filter((p) => p.healthy).length;
    const dirtyCount = projects.filter((p) => p.dirty).length;
    return {
      schema: PROJECT_SCHEMA,
      projects,
      legacyScenes,
      errors,
      templates: PROJECT_TEMPLATE_META.map((t) => ({ ...t })),
      counts: {
        projects: projects.length,
        archived: projects.filter((p) => p.archived).length,
        pinned: projects.filter((p) => p.pinned).length,
        healthy: healthyCount,
        dirty: dirtyCount,
        errors: errors.length,
        legacyScenes: legacyScenes.length,
      },
    };
  }

  async getProject(projectId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const summary = await this._buildProjectSummary(slug, dir);
    const recovery = await this._readJournal(dir, slug);
    const checkpoints = await this._listCheckpointsInDir(dir);
    return {
      ...summary,
      projectDir: dir,
      recovery: {
        dirty: recovery.dirty,
        corrupted: Boolean(recovery.corrupted),
        seq: recovery.seq,
        lastSavedSeq: recovery.lastSavedSeq,
        pendingCount: recovery.corrupted ? 0 : (recovery.dirty ? Math.max(1, recovery.seq - recovery.lastSavedSeq) : 0),
        pendingSnapshot: recovery.pendingSnapshot,
        entries: recovery.entries,
      },
      checkpoints,
    };
  }

  async resolveProjectScenePath(projectId, sceneRel = null) {
    const { dir } = await this._getProjectDir(projectId);
    const manifest = await this._readManifest(dir);
    const rel = sceneRel ? assertValidRelPath(sceneRel, 'scenePath') : manifest.defaultScene;
    const check = await assertNoSymlinkOrHardlink(dir, rel, { allowMissingLeaf: false });
    return {
      absPath: check.absPath,
      relPath: rel,
      repoRelPath: isUnderDir(check.absPath, this.workspaceRoot)
        ? toPosix(path.relative(this.workspaceRoot, check.absPath))
        : `projects/${manifest.projectId}/${rel}`,
      manifest,
    };
  }

  async createProject(payload = {}) {
    if (!isPlainObject(payload)) {
      throw makeError(400, 'Project creation payload must be a plain object');
    }
    assertNoForbiddenKeys(payload, 'createProject');
    const explicitSlug = payload.slug ?? payload.projectId ?? payload.id;
    const slug = resolveTargetSlug(explicitSlug, payload.title, 'slug');
    return this._enqueue(slug, async () => {
      await fs.mkdir(this.projectsRoot, { recursive: true });
      await assertDirNoSymlink(this.projectsRoot, this.projectsRoot);

      const { dir } = await this._getProjectDir(slug, { mustExist: false });
      const existing = await fs.lstat(dir).catch(() => null);
      if (existing) {
        throw makeError(409, `Project "${slug}" already exists`);
      }

      const template = nfc(payload.template ?? 'blank').trim();
      if (!PROJECT_TEMPLATES.includes(template)) {
        throw makeError(400, `Unknown template "${template}"; expected ${PROJECT_TEMPLATES.join(', ')}`);
      }
      const title = nfc(payload.title ?? slug).trim().slice(0, MAX_TITLE_LENGTH) || slug;
      const description = nfc(payload.description ?? '').trim().slice(0, MAX_DESC_LENGTH);
      const tags = normalizeTags(payload.tags ?? []);
      const locale = nfc(payload.locale ?? 'vi').trim().toLowerCase();
      if (!ALLOWED_LOCALES.includes(locale)) {
        throw makeError(400, `Unsupported locale "${locale}"`);
      }
      const aspect = nfc(payload.aspect ?? payload.settings?.aspect ?? '16:9').trim();
      const fps = Number(payload.fps ?? payload.settings?.fps ?? 60);
      const settings = validateSettings({ aspect, fps });
      const lastAuthor = ALLOWED_AUTHORS.includes(nfc(payload.author ?? 'human').toLowerCase())
        ? nfc(payload.author ?? 'human').toLowerCase()
        : 'human';

      let createdDir = false;
      try {
        await fs.mkdir(dir, { recursive: true });
        createdDir = true;
        await this._ensureDir(path.join(dir, PROJECT_META_DIR, PROJECT_CHECKPOINTS_DIR), dir);

        const rawSceneSource = buildTemplateSceneSource({
          template,
          id: slug,
          title,
          importFrom: '../../src/index.js',
        });
        const sceneSource = rawSceneSource.replace(
          /export default defineScene\(([^,]+),\s*\{([\s\S]*?)\}\);/,
          `export default defineScene($1, {\n  id: ${JSON.stringify(slug)},\n  width: ${settings.width},\n  height: ${settings.height},\n  fps: ${settings.fps},\n});`,
        );
        await writeFileAtomic(path.join(dir, 'scene.js'), `${sceneSource.normalize('NFC')}\n`, ++this._globalSeq);

        const now = this._nowIso();
        const manifest = await this._writeManifest(dir, {
          schema: PROJECT_SCHEMA,
          seq: 1,
          projectId: slug,
          title,
          description,
          tags,
          pinned: Boolean(payload.pinned),
          archived: false,
          template,
          locale,
          defaultScene: 'scene.js',
          scenes: ['scene.js'],
          settings,
          activePresetId: 'editorial-default',
          designSystemPath: 'design-system.json',
          sequencePath: 'sequence.json',
          assetIndexPath: 'assets.index.json',
          renderQueuePath: 'render-queue.json',
          lastAuthor,
          createdSeq: 1,
          updatedSeq: 1,
          createdAt: now,
          updatedAt: now,
        });

        await this._writeJournal(dir, {
          schema: 'fremion.project-journal/v1',
          projectId: slug,
          seq: 1,
          dirty: false,
          lastSavedSeq: 1,
          pendingSnapshot: null,
          entries: [{ seq: 1, action: 'created', target: 'fremion.project.json', summary: `Created from ${template}`, author: lastAuthor, at: now }],
        });

        return await this._buildProjectSummary(manifest.projectId, dir);
      } catch (err) {
        if (createdDir) {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
        throw err;
      }
    });
  }

  async importSceneToProject({ scenePath, slug, title, description = '', tags = [], author = 'human' } = {}) {
    const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
    const relScene = assertValidRelPath(scenePath, 'scenePath');
    const check = await assertNoSymlinkOrHardlink(this.workspaceRoot, relScene, { allowMissingLeaf: false });
    if (!isUnderDir(check.absPath, this.scenesRoot)) {
      throw makeError(403, `Legacy scene import must originate inside scenes/: "${relScene}"`);
    }
    const ext = path.extname(check.absPath).toLowerCase();
    if (ext !== '.js' && ext !== '.mjs') {
      throw makeError(400, 'Legacy scene import requires a .js or .mjs scene file');
    }
    const targetSlug = resolveTargetSlug(slug, path.basename(path.dirname(check.absPath)), 'slug');
    return this._enqueue(targetSlug, async () => {
      await fs.mkdir(this.projectsRoot, { recursive: true });
      await assertDirNoSymlink(this.projectsRoot, this.projectsRoot);
      const { dir } = await this._getProjectDir(targetSlug, { mustExist: false });
      const exists = await fs.lstat(dir).catch(() => null);
      if (exists) {
        throw makeError(409, `Project "${targetSlug}" already exists`);
      }

      const rawScene = await fs.readFile(check.absPath, 'utf8');
      // If imported from nested directory like scenes/examples/manim/foo.js, normalize engine barrel import depth
      const normalizedScene = rawScene.replace(
        /from\s+(['"])(?:\.\.\/)+src\/index\.js\1/g,
        "from '../../src/index.js'",
      );

      let createdDir = false;
      try {
        await fs.mkdir(dir, { recursive: true });
        createdDir = true;
        await this._ensureDir(path.join(dir, PROJECT_META_DIR, PROJECT_CHECKPOINTS_DIR), dir);
        await writeFileAtomic(path.join(dir, 'scene.js'), normalizedScene.normalize('NFC'), ++this._globalSeq);

        // Copy safe adjacent sidecars (non-destructive: original scenes/* untouched)
        const srcDir = path.dirname(check.absPath);
        const stem = path.basename(check.absPath, ext);
        const sidecarCandidates = [
          `${stem}.layout.json`,
          `${stem}.timings.json`,
          `${stem}.content.json`,
          'board.excalidraw',
          'captions.vtt',
          'director-brief.json',
        ];
        for (const scName of sidecarCandidates) {
          const scAbs = path.join(srcDir, scName);
          const st = await fs.lstat(scAbs).catch(() => null);
          if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink > 1) continue;
          const buf = await fs.readFile(scAbs);
          await writeFileAtomic(path.join(dir, scName), buf, ++this._globalSeq);
        }

        const now = this._nowIso();
        const safeTitle = nfc(title || path.basename(srcDir)).trim().slice(0, MAX_TITLE_LENGTH) || targetSlug;
        const manifest = await this._writeManifest(dir, {
          schema: PROJECT_SCHEMA,
          seq: 1,
          projectId: targetSlug,
          title: safeTitle,
          description: nfc(description).trim().slice(0, MAX_DESC_LENGTH),
          tags: normalizeTags(['imported', ...normalizeTags(tags)]),
          pinned: false,
          archived: false,
          template: 'imported',
          locale: 'vi',
          defaultScene: 'scene.js',
          scenes: ['scene.js'],
          settings: { aspect: '16:9', width: 1920, height: 1080, fps: 60 },
          activePresetId: 'editorial-default',
          designSystemPath: 'design-system.json',
          sequencePath: 'sequence.json',
          assetIndexPath: 'assets.index.json',
          renderQueuePath: 'render-queue.json',
          lastAuthor: safeAuthor,
          createdSeq: 1,
          updatedSeq: 1,
          createdAt: now,
          updatedAt: now,
        });

        await this._writeJournal(dir, {
          schema: 'fremion.project-journal/v1',
          projectId: targetSlug,
          seq: 1,
          dirty: false,
          lastSavedSeq: 1,
          pendingSnapshot: null,
          entries: [{ seq: 1, action: 'imported', target: relScene, summary: `Imported from ${relScene}`, author: safeAuthor, at: now }],
        });

        return await this._buildProjectSummary(manifest.projectId, dir);
      } catch (err) {
        if (createdDir) {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
        throw err;
      }
    });
  }

  async updateProject(projectId, patch = {}) {
    if (!isPlainObject(patch)) {
      throw makeError(400, 'Project update patch must be a plain object');
    }
    assertNoForbiddenKeys(patch, 'updateProject');
    const slug = assertValidSlug(projectId);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      const cur = await this._readManifest(dir);
      const nextSeq = cur.seq + 1;
      const now = this._nowIso();
      if (patch.settings !== undefined && !isPlainObject(patch.settings)) {
        throw makeError(400, 'settings must be a plain object');
      }
      const nextManifest = {
        ...cur,
        ...(patch.title !== undefined ? { title: nfc(patch.title).trim().slice(0, MAX_TITLE_LENGTH) } : {}),
        ...(patch.description !== undefined ? { description: nfc(patch.description).trim().slice(0, MAX_DESC_LENGTH) } : {}),
        ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
        ...(patch.pinned !== undefined ? { pinned: Boolean(patch.pinned) } : {}),
        ...(patch.archived !== undefined ? { archived: Boolean(patch.archived) } : {}),
        ...(patch.locale !== undefined ? { locale: nfc(patch.locale).trim().toLowerCase() } : {}),
        ...(patch.activePresetId !== undefined ? { activePresetId: nfc(patch.activePresetId).trim().slice(0, 64) } : {}),
        ...(patch.settings !== undefined ? { settings: mergeSettings(cur.settings, patch.settings) } : {}),
        ...(patch.author !== undefined ? { lastAuthor: nfc(patch.author).trim().toLowerCase() } : {}),
        seq: nextSeq,
        updatedSeq: nextSeq,
        updatedAt: now,
      };
      await this._writeManifest(dir, nextManifest);
      return await this._buildProjectSummary(slug, dir);
    });
  }

  async archiveProject(projectId, { archived = true, author = 'human' } = {}) {
    return await this.updateProject(projectId, { archived: Boolean(archived), author });
  }

  async cloneProject(projectId, { slug: nextRawSlug, title = null, author = 'human' } = {}) {
    const srcSlug = assertValidSlug(projectId);
    const dstSlug = resolveTargetSlug(nextRawSlug, `${srcSlug}-copy`, 'slug');
    if (dstSlug === srcSlug) {
      throw makeError(409, 'Clone target slug must differ from source slug');
    }
    return this._enqueueMany([srcSlug, dstSlug], async () => {
      const { dir: srcDir } = await this._getProjectDir(srcSlug);
      const { dir: dstDir } = await this._getProjectDir(dstSlug, { mustExist: false });
      const exists = await fs.lstat(dstDir).catch(() => null);
      if (exists) {
        throw makeError(409, `Project "${dstSlug}" already exists`);
      }
      const srcManifest = await this._readManifest(srcDir);
      let createdDir = false;
      try {
        await fs.mkdir(dstDir, { recursive: true });
        createdDir = true;
        await this._ensureDir(path.join(dstDir, PROJECT_META_DIR, PROJECT_CHECKPOINTS_DIR), dstDir);

        const files = await this._collectProjectFiles(srcDir, { includeMeta: false });
        for (const f of files) {
          if (f.relPath === PROJECT_MANIFEST_FILE) continue;
          const dstPath = path.join(dstDir, f.relPath);
          await fs.mkdir(path.dirname(dstPath), { recursive: true });
          const buf = await fs.readFile(f.absPath);
          await writeFileAtomic(dstPath, buf, ++this._globalSeq);
        }

        const now = this._nowIso();
        const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
        await this._writeManifest(dstDir, {
          ...srcManifest,
          projectId: dstSlug,
          title: nfc(title || `${srcManifest.title} (Bản sao)`).trim().slice(0, MAX_TITLE_LENGTH),
          pinned: false,
          archived: false,
          lastAuthor: safeAuthor,
          seq: 1,
          createdSeq: 1,
          updatedSeq: 1,
          createdAt: now,
          updatedAt: now,
        });

        await this._writeJournal(dstDir, {
          schema: 'fremion.project-journal/v1',
          projectId: dstSlug,
          seq: 1,
          dirty: false,
          lastSavedSeq: 1,
          pendingSnapshot: null,
          entries: [{ seq: 1, action: 'cloned', target: srcSlug, summary: `Cloned from ${srcSlug}`, author: safeAuthor, at: now }],
        });

        const dstSeqCheck = await assertNoSymlinkOrHardlink(dstDir, SEQUENCE_FILE, { allowMissingLeaf: true });
        if (dstSeqCheck.exists && dstSeqCheck.stat?.isFile() && dstSeqCheck.stat.nlink === 1) {
          const seqRaw = await fs.readFile(dstSeqCheck.absPath, 'utf8');
          const parsedSeq = parseSafeJson(seqRaw, SEQUENCE_FILE);
          if (isPlainObject(parsedSeq) && (parsedSeq.schema === SEQUENCE_SCHEMA || parsedSeq.projectId === srcSlug)) {
            await writeFileAtomic(
              dstSeqCheck.absPath,
              `${JSON.stringify({ ...parsedSeq, projectId: dstSlug, seq: 1 }, null, 2)}\n`,
              ++this._globalSeq,
            );
          }
        }

        return await this._buildProjectSummary(dstSlug, dstDir);
      } catch (err) {
        if (createdDir) {
          await fs.rm(dstDir, { recursive: true, force: true }).catch(() => {});
        }
        throw err;
      }
    });
  }

  async renameProject(projectId, { slug: nextRawSlug, title = null, description = undefined, tags = undefined, author = 'human' } = {}) {
    const srcSlug = assertValidSlug(projectId);
    const dstSlug = nextRawSlug !== undefined && nextRawSlug !== null && String(nextRawSlug).trim()
      ? assertValidSlug(String(nextRawSlug), 'slug')
      : srcSlug;
    if (dstSlug === srcSlug) {
      return await this.updateProject(srcSlug, {
        ...(title !== null && title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(tags !== undefined ? { tags } : {}),
        author,
      });
    }
    return this._enqueueMany([srcSlug, dstSlug], async () => {
      const { dir: srcDir } = await this._getProjectDir(srcSlug);
      await assertDirNoSymlink(this.projectsRoot, this.projectsRoot);
      const { dir: dstDir } = await this._getProjectDir(dstSlug, { mustExist: false });
      const exists = await fs.lstat(dstDir).catch(() => null);
      if (exists) {
        throw makeError(409, `Project "${dstSlug}" already exists`);
      }
      const cur = await this._readManifest(srcDir);
      const origManifestRaw = await fs.readFile(path.join(srcDir, PROJECT_MANIFEST_FILE), 'utf8');
      const journalPath = path.join(srcDir, PROJECT_META_DIR, PROJECT_JOURNAL_FILE);
      const origJournalRaw = await fs.readFile(journalPath, 'utf8').catch(() => null);
      const srcSeqCheck = await assertNoSymlinkOrHardlink(srcDir, SEQUENCE_FILE, { allowMissingLeaf: true });
      const origSequenceRaw = (srcSeqCheck.exists && srcSeqCheck.stat?.isFile() && srcSeqCheck.stat.nlink === 1)
        ? await fs.readFile(srcSeqCheck.absPath, 'utf8')
        : null;

      let renamed = false;
      let manifestWritten = false;
      let journalWritten = false;
      let sequenceWritten = false;
      try {
        await fs.rename(srcDir, dstDir);
        renamed = true;
        this._checkpointCache.delete(srcDir);
        this._integrityCache.delete(srcDir);

        const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
        const nextSeq = cur.seq + 1;
        const now = this._nowIso();
        await this._writeManifest(dstDir, {
          ...cur,
          projectId: dstSlug,
          title: title !== null && title !== undefined ? nfc(title).trim().slice(0, MAX_TITLE_LENGTH) : cur.title,
          ...(description !== undefined ? { description: nfc(description).trim().slice(0, MAX_DESC_LENGTH) } : {}),
          ...(tags !== undefined ? { tags: normalizeTags(tags) } : {}),
          lastAuthor: safeAuthor,
          seq: nextSeq,
          updatedSeq: nextSeq,
          updatedAt: now,
        });
        manifestWritten = true;
        const journal = await this._readJournal(dstDir, srcSlug);
        await this._writeJournal(dstDir, {
          ...journal,
          projectId: dstSlug,
          seq: journal.seq + 1,
        });
        journalWritten = true;
        if (origSequenceRaw !== null) {
          const parsedSeq = parseSafeJson(origSequenceRaw, SEQUENCE_FILE);
          if (isPlainObject(parsedSeq) && (parsedSeq.schema === SEQUENCE_SCHEMA || parsedSeq.projectId === srcSlug)) {
            const dstSeqCheck = await assertNoSymlinkOrHardlink(dstDir, SEQUENCE_FILE, { allowMissingLeaf: false });
            await writeFileAtomic(
              dstSeqCheck.absPath,
              `${JSON.stringify({ ...parsedSeq, projectId: dstSlug }, null, 2)}\n`,
              ++this._globalSeq,
            );
            sequenceWritten = true;
          }
        }
        return await this._buildProjectSummary(dstSlug, dstDir);
      } catch (err) {
        if (renamed) {
          if (sequenceWritten && origSequenceRaw !== null) {
            await writeFileAtomic(path.join(dstDir, SEQUENCE_FILE), origSequenceRaw, ++this._globalSeq).catch(() => {});
          }
          if (manifestWritten) {
            await writeFileAtomic(path.join(dstDir, PROJECT_MANIFEST_FILE), origManifestRaw, ++this._globalSeq).catch(() => {});
          }
          if (journalWritten) {
            if (origJournalRaw !== null) {
              await writeFileAtomic(path.join(dstDir, PROJECT_META_DIR, PROJECT_JOURNAL_FILE), origJournalRaw, ++this._globalSeq).catch(() => {});
            } else {
              await fs.unlink(path.join(dstDir, PROJECT_META_DIR, PROJECT_JOURNAL_FILE)).catch(() => {});
            }
          }
          await fs.rename(dstDir, srcDir).catch(() => {});
          this._checkpointCache.delete(dstDir);
          this._integrityCache.delete(dstDir);
        }
        throw err;
      }
    });
  }

  async deleteProject(projectId, { confirm = false, confirmSlug = null } = {}) {
    const slug = assertValidSlug(projectId);
    if (confirm !== true && nfc(confirmSlug).trim() !== slug) {
      throw makeError(400, `Deletion requires explicit confirm: true or confirmSlug: "${slug}"`);
    }
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      await fs.rm(dir, { recursive: true, force: false });
      this._checkpointCache.delete(dir);
      this._integrityCache.delete(dir);
      return { ok: true, deleted: slug };
    });
  }

  async markDirty(projectId, { target = 'fremion.project.json', summary = 'Unsaved edit', snapshot = null, author = 'human' } = {}) {
    const slug = assertValidSlug(projectId);
    const safeTarget = target === 'journal' ? 'journal' : assertValidJournalFilePath(String(target), 'dirty target');
    const safeSnapshotInput = validatePendingSnapshot(snapshot);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      const journal = await this._readJournal(dir, slug);
      const nextSeq = journal.seq + 1;
      const safeSnapshot = safeSnapshotInput !== null
        ? safeSnapshotInput
        : journal.pendingSnapshot;
      const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
      const entry = {
        seq: nextSeq,
        action: 'dirty',
        target: nfc(safeTarget).slice(0, 180),
        summary: nfc(summary).slice(0, 240),
        author: safeAuthor,
        at: this._nowIso(),
      };
      const next = {
        ...journal,
        seq: nextSeq,
        dirty: true,
        corrupted: false,
        pendingSnapshot: safeSnapshot,
        entries: [...journal.entries.slice(-49), entry],
      };
      return await this._writeJournal(dir, next);
    });
  }

  async commitAutosave(projectId, { summary = 'Autosaved', author = 'human', patch = null } = {}) {
    const slug = assertValidSlug(projectId);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      if (isPlainObject(patch)) {
        const cur = await this._readManifest(dir);
        assertNoForbiddenKeys(patch, 'autosave.patch');
        if (patch.settings !== undefined && !isPlainObject(patch.settings)) {
          throw makeError(400, 'autosave.patch.settings must be a plain object');
        }
        const nextSeq = cur.seq + 1;
        await this._writeManifest(dir, {
          ...cur,
          ...(patch.title !== undefined ? { title: nfc(patch.title).trim().slice(0, MAX_TITLE_LENGTH) } : {}),
          ...(patch.description !== undefined ? { description: nfc(patch.description).trim().slice(0, MAX_DESC_LENGTH) } : {}),
          ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
          ...(patch.settings !== undefined ? { settings: mergeSettings(cur.settings, patch.settings) } : {}),
          seq: nextSeq,
          updatedSeq: nextSeq,
          updatedAt: this._nowIso(),
        });
      }
      const journal = await this._readJournal(dir, slug);
      const nextSeq = journal.seq + 1;
      const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
      const entry = {
        seq: nextSeq,
        action: 'autosave',
        target: PROJECT_MANIFEST_FILE,
        summary: nfc(summary).slice(0, 240),
        author: safeAuthor,
        at: this._nowIso(),
      };
      return await this._writeJournal(dir, {
        ...journal,
        seq: nextSeq,
        dirty: false,
        lastSavedSeq: nextSeq,
        pendingSnapshot: null,
        entries: [...journal.entries.slice(-49), entry],
      });
    });
  }

  async getRecoveryState(projectId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const journal = await this._readJournal(dir, slug);
    return {
      ok: true,
      projectId: slug,
      dirty: journal.dirty,
      corrupted: Boolean(journal.corrupted),
      seq: journal.seq,
      lastSavedSeq: journal.lastSavedSeq,
      pendingCount: journal.corrupted ? 0 : (journal.dirty ? Math.max(1, journal.seq - journal.lastSavedSeq) : 0),
      pendingSnapshot: journal.pendingSnapshot,
      entries: journal.entries,
    };
  }

  async recoverFromJournal(projectId, { author = 'human' } = {}) {
    const slug = assertValidSlug(projectId);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      const journal = await this._readJournal(dir, slug);
      if (journal.corrupted) {
        throw makeError(400, 'Corrupted journal.json cannot be auto-recovered; inspect or dismiss it explicitly');
      }
      if (!journal.dirty) {
        return { ok: true, recovered: false, projectId: slug, recovery: journal };
      }
      const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
      const snap = journal.pendingSnapshot;
      if (snap !== null && snap !== undefined) {
        const validatedSnap = validatePendingSnapshot(snap);
        const manifestWrites = [];
        const fileWrites = [];
        let writesManifestFile = false;
        let curManifest = null;
        const getCurManifest = async () => {
          if (!curManifest) curManifest = await this._readManifest(dir);
          return curManifest;
        };
        if (validatedSnap.files !== undefined) {
          for (const [relPath, content] of Object.entries(validatedSnap.files)) {
            const safeRel = assertValidJournalFilePath(relPath, 'recovery file');
            const check = await assertNoSymlinkOrHardlink(dir, safeRel, { allowMissingLeaf: true });
            if (isManifestFilePath(safeRel)) {
              const parsedManifest = validateProjectManifest(parseSafeJson(content, PROJECT_MANIFEST_FILE));
              if (parsedManifest.projectId !== slug) {
                throw makeError(400, `Recovery manifest projectId "${parsedManifest.projectId}" does not match "${slug}"`);
              }
              const cur = await getCurManifest();
              if (safeAuthor === 'agent' && parsedManifest.archived !== cur.archived) {
                throw makeError(403, 'Agent authorization cannot modify project archived state via journal recovery');
              }
              writesManifestFile = true;
            }
            fileWrites.push({ safeRel, absPath: check.absPath, content: content.normalize('NFC') });
          }
        }
        if (validatedSnap.manifestPatch !== undefined && !writesManifestFile) {
          const cur = await getCurManifest();
          const nextSeq = cur.seq + 1;
          const nextManifestCandidate = validateProjectManifest({
            ...cur,
            ...(validatedSnap.manifestPatch.title !== undefined ? { title: nfc(validatedSnap.manifestPatch.title).trim().slice(0, MAX_TITLE_LENGTH) } : {}),
            ...(validatedSnap.manifestPatch.description !== undefined ? { description: nfc(validatedSnap.manifestPatch.description).trim().slice(0, MAX_DESC_LENGTH) } : {}),
            ...(validatedSnap.manifestPatch.tags !== undefined ? { tags: normalizeTags(validatedSnap.manifestPatch.tags) } : {}),
            seq: nextSeq,
            updatedSeq: nextSeq,
            updatedAt: this._nowIso(),
          });
          manifestWrites.push(nextManifestCandidate);
        }
        // Commit only after ALL validations succeed
        for (const m of manifestWrites) {
          await this._writeManifest(dir, m);
        }
        for (const fw of fileWrites) {
          await writeFileAtomic(fw.absPath, fw.content, ++this._globalSeq);
        }
        this._integrityCache.delete(dir);
      }
      const nextSeq = journal.seq + 1;
      const updated = await this._writeJournal(dir, {
        ...journal,
        seq: nextSeq,
        dirty: false,
        lastSavedSeq: nextSeq,
        pendingSnapshot: null,
        entries: [...journal.entries.slice(-49), {
          seq: nextSeq,
          action: 'recovered',
          target: 'journal',
          summary: 'Recovered uncommitted snapshot',
          author: safeAuthor,
          at: this._nowIso(),
        }],
      });
      return { ok: true, recovered: true, projectId: slug, recovery: updated };
    });
  }

  async dismissRecovery(projectId, { author = 'human' } = {}) {
    const slug = assertValidSlug(projectId);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      const journal = await this._readJournal(dir, slug);
      const nextSeq = journal.seq + 1;
      const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
      const updated = await this._writeJournal(dir, {
        ...journal,
        seq: nextSeq,
        dirty: false,
        lastSavedSeq: nextSeq,
        pendingSnapshot: null,
        entries: [...journal.entries.slice(-49), {
          seq: nextSeq,
          action: 'dismissed',
          target: 'journal',
          summary: 'Dismissed uncommitted recovery snapshot',
          author: safeAuthor,
          at: this._nowIso(),
        }],
      });
      return { ok: true, dismissed: true, projectId: slug, recovery: updated };
    });
  }

  async _captureWorkingTree(projectDir) {
    const files = await this._collectProjectFiles(projectDir, {
      includeMeta: false,
      exts: CHECKPOINT_CAPTURE_EXTS,
    });
    const captured = {};
    let totalBytes = 0;
    const hashParts = [];
    for (const f of files) {
      if (f.size > MAX_CHECKPOINT_FILE_BYTES) {
        throw makeError(413, `File "${f.relPath}" exceeds checkpoint per-file cap (${MAX_CHECKPOINT_FILE_BYTES} bytes)`);
      }
      totalBytes += f.size;
      if (totalBytes > MAX_CHECKPOINT_TOTAL_BYTES) {
        throw makeError(413, `Project exceeds checkpoint total size cap (${MAX_CHECKPOINT_TOTAL_BYTES} bytes)`);
      }
      const content = await fs.readFile(f.absPath, 'utf8');
      const digest = sha256Hex(Buffer.from(content, 'utf8'));
      captured[f.relPath] = { sha256: digest, bytes: f.size, content };
      hashParts.push(`${f.relPath}:${digest}`);
    }
    return {
      files: captured,
      digest: sha256Hex(hashParts.join('\n')),
    };
  }

  async _createCheckpointUnlocked(slug, dir, { name, note = '', author = 'human', isAutoPreRestore = false } = {}) {
    const manifest = await this._readManifest(dir);
    const existing = await this._listCheckpointsInDir(dir);
    const nextCpSeq = existing.reduce((max, c) => Math.max(max, c.seq), 0) + 1;
    const safeName = nfc(name || (isAutoPreRestore ? `pre-restore-${nextCpSeq}` : `checkpoint-${nextCpSeq}`)).trim().slice(0, 80);
    const slugPart = safeName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'cp';
    const id = `cp-${String(nextCpSeq).padStart(4, '0')}-${slugPart}`;
    if (!CHECKPOINT_ID_RE.test(id)) {
      throw makeError(400, `Invalid checkpoint id generated: "${id}"`);
    }

    const snap = await this._captureWorkingTree(dir);
    const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
    const cpDoc = {
      schema: 'fremion.project-checkpoint/v1',
      id,
      projectId: slug,
      seq: nextCpSeq,
      projectSeq: manifest.seq,
      name: safeName,
      note: nfc(note).trim().slice(0, 500),
      author: safeAuthor,
      isAutoPreRestore: Boolean(isAutoPreRestore),
      digest: snap.digest,
      createdAt: this._nowIso(),
      files: snap.files,
    };

    const cpDir = path.join(dir, PROJECT_META_DIR, PROJECT_CHECKPOINTS_DIR);
    await this._ensureDir(cpDir, dir);
    await writeFileAtomic(path.join(cpDir, `${id}.json`), `${JSON.stringify(cpDoc, null, 2)}\n`, ++this._globalSeq);
    this._checkpointCache.delete(dir);

    return {
      id: cpDoc.id,
      projectId: slug,
      seq: cpDoc.seq,
      projectSeq: cpDoc.projectSeq,
      name: cpDoc.name,
      note: cpDoc.note,
      author: cpDoc.author,
      isAutoPreRestore: cpDoc.isAutoPreRestore,
      fileCount: Object.keys(cpDoc.files).length,
      digest: cpDoc.digest,
      createdAt: cpDoc.createdAt,
    };
  }

  async createCheckpoint(projectId, opts = {}) {
    const slug = assertValidSlug(projectId);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      return await this._createCheckpointUnlocked(slug, dir, opts);
    });
  }

  async listCheckpoints(projectId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const checkpoints = await this._listCheckpointsInDir(dir);
    return { ok: true, projectId: slug, checkpoints };
  }

  async _readCheckpoint(dir, checkpointId) {
    const id = nfc(checkpointId).trim();
    if (!CHECKPOINT_ID_RE.test(id)) {
      throw makeError(400, `Invalid checkpoint id "${checkpointId}"`);
    }
    const rel = `${PROJECT_META_DIR}/${PROJECT_CHECKPOINTS_DIR}/${id}.json`;
    const check = await assertNoSymlinkOrHardlink(dir, rel, { allowMissingLeaf: false });
    const doc = parseSafeJson(await fs.readFile(check.absPath, 'utf8'), rel);
    if (!isPlainObject(doc.files)) {
      throw makeError(400, `Corrupted checkpoint "${id}": missing files map`);
    }
    return doc;
  }

  async diffCheckpoints(projectId, { fromId, toId = 'working' } = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const fromDoc = await this._readCheckpoint(dir, fromId);
    const isWorking = !toId || toId === 'working';
    const toSnap = isWorking
      ? await this._captureWorkingTree(dir)
      : await this._readCheckpoint(dir, toId);

    const fromFiles = fromDoc.files || {};
    const toFiles = toSnap.files || {};
    const allPaths = [...new Set([...Object.keys(fromFiles), ...Object.keys(toFiles)])].sort(compareAscii);

    const added = [];
    const removed = [];
    const modified = [];
    const unchanged = [];
    let fieldDiffs = [];

    for (const relPath of allPaths) {
      const fA = Object.hasOwn(fromFiles, relPath) ? fromFiles[relPath] : null;
      const fB = Object.hasOwn(toFiles, relPath) ? toFiles[relPath] : null;
      if (!fA && fB) {
        added.push({ path: relPath, sha256: fB.sha256, bytes: fB.bytes });
      } else if (fA && !fB) {
        removed.push({ path: relPath, sha256: fA.sha256, bytes: fA.bytes });
      } else if (fA.sha256 !== fB.sha256) {
        const lineStats = computeLineDiffSummary(fA.content, fB.content);
        modified.push({
          path: relPath,
          sha256Before: fA.sha256,
          sha256After: fB.sha256,
          ...lineStats,
        });
        if (relPath === PROJECT_MANIFEST_FILE) {
          try {
            const objA = parseSafeJson(fA.content, `${fromId}:${relPath}`);
            const objB = parseSafeJson(fB.content, `${isWorking ? 'working' : toId}:${relPath}`);
            fieldDiffs = diffFlatObjects(objA, objB);
          } catch {
            // fallback to line summary if manifest malformed
          }
        }
      } else {
        unchanged.push(relPath);
      }
    }

    return {
      ok: true,
      projectId: slug,
      from: fromDoc.id,
      to: isWorking ? 'working' : toSnap.id,
      added,
      removed,
      modified,
      unchanged,
      fieldDiffs,
      hasChanges: added.length > 0 || removed.length > 0 || modified.length > 0,
    };
  }

  async restoreCheckpoint(projectId, { checkpointId, author = 'human' } = {}) {
    const slug = assertValidSlug(projectId);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      const target = await this._readCheckpoint(dir, checkpointId);
      const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';

      // Pre-validate ALL checkpoint file entries, .fremion protection & SHA-256 digests BEFORE creating backup or mutating disk
      const restorePlan = [];
      const hashParts = [];
      const seenLowerKeys = new Set();
      const sortedEntries = Object.entries(target.files).map(([relPath, fileEntry]) => {
        const safeRel = assertValidRelPath(relPath, 'checkpoint file');
        assertNotMetaDirPath(safeRel, 'checkpoint file');
        const lowerRel = safeRel.toLowerCase();
        if (seenLowerKeys.has(lowerRel)) {
          throw makeError(400, `Duplicate checkpoint file entry "${safeRel}"`);
        }
        seenLowerKeys.add(lowerRel);
        return { safeRel, fileEntry };
      });
      sortedEntries.sort((a, b) => compareAscii(a.safeRel, b.safeRel));
      const targetKeySet = new Set(sortedEntries.map((e) => e.safeRel));

      for (const { safeRel, fileEntry } of sortedEntries) {
        if (!fileEntry || typeof fileEntry.content !== 'string') {
          throw makeError(400, `Invalid checkpoint file content for "${safeRel}"`);
        }
        const computedSha = sha256Hex(Buffer.from(fileEntry.content, 'utf8'));
        if (typeof fileEntry.sha256 !== 'string' || fileEntry.sha256 !== computedSha) {
          throw makeError(400, `Checkpoint file SHA-256 mismatch for "${safeRel}"`);
        }
        hashParts.push(`${safeRel}:${computedSha}`);
        const check = await assertNoSymlinkOrHardlink(dir, safeRel, { allowMissingLeaf: true });
        restorePlan.push({ safeRel, absPath: check.absPath, content: fileEntry.content });
      }
      const expectedAggregateDigest = sha256Hex(hashParts.join('\n'));
      if (typeof target.digest !== 'string' || target.digest !== expectedAggregateDigest) {
        throw makeError(400, `Checkpoint aggregate digest mismatch for "${target.id}"`);
      }
      if (!Object.hasOwn(target.files, PROJECT_MANIFEST_FILE)) {
        throw makeError(400, `Checkpoint "${target.id}" is missing ${PROJECT_MANIFEST_FILE}`);
      }
      const targetManifestEntry = target.files[PROJECT_MANIFEST_FILE];
      const parsedTargetManifest = validateProjectManifest(parseSafeJson(targetManifestEntry.content, `${target.id}:${PROJECT_MANIFEST_FILE}`));
      if (parsedTargetManifest.projectId !== slug) {
        throw makeError(400, `Checkpoint manifest projectId "${parsedTargetManifest.projectId}" does not match "${slug}"`);
      }

      // Capture exact pre-restore file contents in memory for rollback if mid-restore fails
      const currentFiles = await this._collectProjectFiles(dir, {
        includeMeta: false,
        exts: CHECKPOINT_CAPTURE_EXTS,
      });
      const rollbackOriginals = new Map();
      for (const curFile of currentFiles) {
        rollbackOriginals.set(curFile.relPath, {
          absPath: curFile.absPath,
          data: await fs.readFile(curFile.absPath),
        });
      }
      const origJournalPath = path.join(dir, PROJECT_META_DIR, PROJECT_JOURNAL_FILE);
      const origJournalBuf = await fs.readFile(origJournalPath).catch(() => null);

      // Mandatory pre-restore safety checkpoint so rollback is always reversible!
      const safetyCheckpoint = await this._createCheckpointUnlocked(slug, dir, {
        name: `pre-restore-${target.id}`,
        note: `Automatic safety checkpoint before restoring "${target.name}" (${target.id})`,
        author: safeAuthor,
        isAutoPreRestore: true,
      });

      const createdPaths = [];
      try {
        // Remove captured-extension working files not present in target snapshot
        for (const curFile of currentFiles) {
          if (!targetKeySet.has(curFile.relPath)) {
            const check = await assertNoSymlinkOrHardlink(dir, curFile.relPath);
            await fs.unlink(check.absPath);
          }
        }

        // Restore all pre-validated files from target snapshot
        for (const item of restorePlan) {
          if (!rollbackOriginals.has(item.safeRel)) {
            createdPaths.push(item.absPath);
          }
          await writeFileAtomic(item.absPath, item.content, ++this._globalSeq);
        }

        // Bump project seq so clients observe the restore monotonically
        const restoredManifest = await this._readManifest(dir);
        const nextSeq = Math.max(restoredManifest.seq, safetyCheckpoint.projectSeq) + 1;
        await this._writeManifest(dir, {
          ...restoredManifest,
          projectId: slug,
          seq: nextSeq,
          updatedSeq: nextSeq,
          lastAuthor: safeAuthor,
          updatedAt: this._nowIso(),
        });

        const journal = await this._readJournal(dir, slug);
        await this._writeJournal(dir, {
          ...journal,
          seq: journal.seq + 1,
          dirty: false,
          corrupted: false,
          lastSavedSeq: journal.seq + 1,
          pendingSnapshot: null,
          entries: [...journal.entries.slice(-49), {
            seq: journal.seq + 1,
            action: 'restored',
            target: target.id,
            summary: `Restored "${target.name}" (safety: ${safetyCheckpoint.id})`,
            author: safeAuthor,
            at: this._nowIso(),
          }],
        });
      } catch (err) {
        // Roll back modified/deleted/created files from pre-restore snapshot
        for (const createdAbs of createdPaths) {
          await fs.unlink(createdAbs).catch(() => {});
        }
        for (const orig of rollbackOriginals.values()) {
          await writeFileAtomic(orig.absPath, orig.data, ++this._globalSeq).catch(() => {});
        }
        if (origJournalBuf !== null) {
          await writeFileAtomic(origJournalPath, origJournalBuf, ++this._globalSeq).catch(() => {});
        }
        this._checkpointCache.delete(dir);
        this._integrityCache.delete(dir);
        throw err;
      }

      return {
        ok: true,
        projectId: slug,
        restoredFrom: { id: target.id, name: target.name, seq: target.seq },
        safetyCheckpoint,
        project: await this._buildProjectSummary(slug, dir),
      };
    });
  }

  async auditIntegrity(projectId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const skippedLinks = [];
    const allFiles = await this._collectProjectFiles(dir, { includeMeta: false, skipped: skippedLinks });
    const sigParts = allFiles.map((f) => `${f.relPath}:${f.mtimeMs}:${f.size}`);
    for (const sk of skippedLinks) {
      sigParts.push(`SKIP:${sk.relPath}:${sk.reason}:${sk.nlink ?? ''}`);
    }
    const sig = sigParts.join('|');
    const cached = this._integrityCache.get(dir);
    if (cached && cached.sig === sig) {
      let assetsStable = true;
      for (const ref of cached.assetRefs) {
        const sub = ref.slice('/assets/'.length);
        const exists = await assertNoSymlinkOrHardlink(this.assetsRoot, sub, { allowMissingLeaf: true })
          .then((r) => r.exists)
          .catch(() => false);
        if (exists !== cached.assetState.get(ref)) {
          assetsStable = false;
          break;
        }
      }
      if (assetsStable) {
        return structuredClone(cached.report);
      }
    }

    const issues = [];
    const missingFiles = [];
    const invalidJson = [];
    const missingAssets = [];
    const referencedFiles = new Set([PROJECT_MANIFEST_FILE]);
    const assetState = new Map();

    for (const sk of skippedLinks) {
      issues.push({
        severity: 'warning',
        kind: 'skipped-link',
        path: sk.relPath,
        reason: sk.reason,
        message: `Skipped unsafe ${sk.reason}: ${sk.relPath}`,
      });
    }

    let manifest = null;
    try {
      manifest = await this._readManifest(dir);
    } catch (err) {
      invalidJson.push({ path: PROJECT_MANIFEST_FILE, error: nfc(err?.message || 'Invalid manifest') });
      issues.push({ severity: 'error', kind: 'invalid-manifest', path: PROJECT_MANIFEST_FILE, message: nfc(err?.message) });
    }

    if (manifest) {
      for (const sceneRel of [...new Set([manifest.defaultScene, ...manifest.scenes])]) {
        referencedFiles.add(sceneRel);
        const ok = await assertNoSymlinkOrHardlink(dir, sceneRel, { allowMissingLeaf: true })
          .then((r) => r.exists)
          .catch((err) => {
            issues.push({ severity: 'error', kind: 'unsafe-path', path: sceneRel, message: nfc(err?.message) });
            return false;
          });
        if (!ok) {
          missingFiles.push(sceneRel);
          issues.push({ severity: 'error', kind: 'missing-scene', path: sceneRel, message: `Missing scene file: ${sceneRel}` });
        }
      }
    }

    const fileSet = new Set(allFiles.map((f) => f.relPath));

    for (const file of allFiles) {
      const ext = path.extname(file.relPath).toLowerCase();
      if (ext === '.json' || ext === '.excalidraw') {
        if (file.relPath !== PROJECT_MANIFEST_FILE) {
          try {
            const raw = await fs.readFile(file.absPath, 'utf8');
            parseSafeJson(raw, file.relPath);
          } catch (err) {
            invalidJson.push({ path: file.relPath, error: nfc(err?.message || 'Invalid JSON') });
            issues.push({ severity: 'error', kind: 'invalid-json', path: file.relPath, message: nfc(err?.message) });
          }
        }
      }
      if (CHECKPOINT_CAPTURE_EXTS.has(ext)) {
        const text = await fs.readFile(file.absPath, 'utf8').catch(() => '');
        const refs = extractAssetRefsFromText(text, ext);
        for (const ref of refs) {
          if (ref.startsWith('/assets/')) {
            const sub = ref.slice('/assets/'.length);
            const exists = await assertNoSymlinkOrHardlink(this.assetsRoot, sub, { allowMissingLeaf: true })
              .then((r) => r.exists)
              .catch(() => false);
            assetState.set(ref, exists);
            if (!exists) {
              missingAssets.push({ sourceFile: file.relPath, ref });
              issues.push({ severity: 'error', kind: 'missing-asset', path: file.relPath, ref, message: `Missing offline asset: ${ref}` });
            }
            continue;
          }
          const cleanRef = ref.replace(/^\.\//, '');
          const isUnsafe = cleanRef.includes('..') || cleanRef.startsWith('/') || /^[A-Za-z]:/.test(cleanRef);
          if (isUnsafe) {
            missingAssets.push({ sourceFile: file.relPath, ref });
            issues.push({ severity: 'error', kind: 'unsafe-ref', path: file.relPath, ref, message: `Unsafe asset reference: ${ref}` });
            continue;
          }
          const refResolved = path.posix.normalize(
            path.posix.join(path.posix.dirname(file.relPath), ref),
          );
          if (fileSet.has(refResolved)) {
            referencedFiles.add(refResolved);
          } else {
            missingAssets.push({ sourceFile: file.relPath, ref });
            issues.push({ severity: 'warning', kind: 'missing-asset', path: file.relPath, ref, message: `Missing project asset: ${ref}` });
          }
        }
      }
    }

    // Track known sidecar conventions as used even when not explicitly referenced in JS
    const knownSidecarRe = /(?:^|\/)(?:board\.excalidraw|captions\.vtt|director-brief\.json|[^/]+\.(?:layout|timings|content|workspace|camera|motion)\.json)$/;
    const unusedFiles = allFiles
      .map((f) => f.relPath)
      .filter((rel) => !referencedFiles.has(rel) && !knownSidecarRe.test(rel));

    const errorCount = issues.filter((i) => i.severity === 'error').length;
    const warningCount = issues.filter((i) => i.severity === 'warning').length;
    const healthy = errorCount === 0 && missingAssets.length === 0;
    const score = Math.max(0, Math.min(100, 100 - errorCount * 25 - warningCount * 10 - unusedFiles.length * 2));

    const report = {
      ok: true,
      projectId: slug,
      healthy,
      score,
      checkedFiles: allFiles.length,
      errorCount,
      warningCount,
      missingFiles,
      invalidJson,
      missingAssets,
      unusedFiles,
      skippedLinks,
      issues,
    };
    this._integrityCache.set(dir, {
      sig,
      assetRefs: [...assetState.keys()],
      assetState,
      report: structuredClone(report),
    });
    return report;
  }

  async relinkAsset(projectId, { brokenRef, newTarget, sourceFile = null, author = 'human' } = {}) {
    const slug = assertValidSlug(projectId);
    const broken = nfc(brokenRef).trim();
    const targetRaw = nfc(newTarget).trim();
    if (!broken || !targetRaw) {
      throw makeError(400, 'relinkAsset requires non-empty brokenRef and newTarget');
    }
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      let isGlobalAsset = false;
      let targetRel = null;
      if (targetRaw.startsWith('/assets/')) {
        const sub = assertValidRelPath(targetRaw.slice('/assets/'.length), 'newTarget');
        const ext = path.extname(sub).toLowerCase();
        if (!ALLOWED_RELINK_EXTS.has(ext)) {
          throw makeError(400, `Unsupported target extension "${ext}"`);
        }
        const check = await assertNoSymlinkOrHardlink(this.assetsRoot, sub, { allowMissingLeaf: false });
        if (!check.exists) throw makeError(404, `Relink target not found: "${targetRaw}"`);
        isGlobalAsset = true;
        targetRel = `/assets/${sub}`;
      } else {
        const rel = assertValidRelPath(targetRaw, 'newTarget');
        assertNotMetaDirPath(rel, 'newTarget');
        const ext = path.extname(rel).toLowerCase();
        if (!ALLOWED_RELINK_EXTS.has(ext)) {
          throw makeError(400, `Unsupported target extension "${ext}"`);
        }
        const check = await assertNoSymlinkOrHardlink(dir, rel, { allowMissingLeaf: false });
        if (!check.exists) throw makeError(404, `Relink target not found: "${rel}"`);
        targetRel = rel;
      }

      let candidates;
      if (sourceFile) {
        const safeSource = assertValidRelPath(sourceFile, 'sourceFile');
        assertNotMetaDirPath(safeSource, 'sourceFile');
        if (isManifestFilePath(safeSource)) {
          throw makeError(403, `Cannot relink references inside protected manifest "${PROJECT_MANIFEST_FILE}"`);
        }
        const r = await assertNoSymlinkOrHardlink(dir, safeSource, { allowMissingLeaf: false });
        candidates = [{ relPath: r.relPath, absPath: r.absPath }];
      } else {
        const collected = await this._collectProjectFiles(dir, { includeMeta: false, exts: CHECKPOINT_CAPTURE_EXTS });
        candidates = collected.filter(
          (f) => !isManifestFilePath(f.relPath) && !isMetaDirPath(f.relPath),
        );
      }

      const escapedBroken = broken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const jsQuotedRefRe = new RegExp(`(['"\`])${escapedBroken}\\1`, 'g');
      const jsonQuotedRefRe = new RegExp(`(")${escapedBroken}\\1`, 'g');
      const pendingWrites = [];
      let replacedCount = 0;
      let lastReplacement = isGlobalAsset ? targetRel : `./${targetRel}`;

      for (const file of candidates) {
        const raw = await fs.readFile(file.absPath, 'utf8');
        const ext = path.extname(file.relPath).toLowerCase();
        const isJson = ext === '.json' || ext === '.excalidraw';
        let replacementForFile;
        if (isGlobalAsset) {
          replacementForFile = targetRel;
        } else {
          const fileDir = path.posix.dirname(file.relPath);
          let rel = path.posix.relative(fileDir === '.' ? '' : fileDir, targetRel);
          if (!rel.startsWith('./') && !rel.startsWith('../')) {
            rel = `./${rel}`;
          }
          replacementForFile = rel;
        }
        let fileMatches = 0;
        const re = isJson ? jsonQuotedRefRe : jsQuotedRefRe;
        const updated = raw.replace(re, (match, q) => {
          if (q === '`' && broken.includes('${')) return match;
          fileMatches += 1;
          return `${q}${replacementForFile}${q}`;
        });
        if (fileMatches === 0) continue;
        if (isJson) {
          parseSafeJson(updated, file.relPath);
        }
        replacedCount += fileMatches;
        lastReplacement = replacementForFile;
        pendingWrites.push({ relPath: file.relPath, absPath: file.absPath, updated });
      }

      if (replacedCount === 0) {
        throw makeError(404, `Reference "${broken}" was not found in project "${slug}"`);
      }

      const modifiedFiles = [];
      for (const pw of pendingWrites) {
        await writeFileAtomic(pw.absPath, pw.updated, ++this._globalSeq);
        modifiedFiles.push(pw.relPath);
      }

      const cur = await this._readManifest(dir);
      const nextSeq = cur.seq + 1;
      const safeAuthor = ALLOWED_AUTHORS.includes(nfc(author).toLowerCase()) ? nfc(author).toLowerCase() : 'human';
      await this._writeManifest(dir, {
        ...cur,
        seq: nextSeq,
        updatedSeq: nextSeq,
        lastAuthor: safeAuthor,
        updatedAt: this._nowIso(),
      });

      this._integrityCache.delete(dir);
      const integrity = await this.auditIntegrity(slug);
      return {
        ok: true,
        projectId: slug,
        brokenRef: broken,
        newTarget: lastReplacement,
        replacedCount,
        modifiedFiles,
        integrity,
      };
    });
  }

  async packageProject(projectId, { dryRun = false, outPath = null } = {}) {
    const slug = assertValidSlug(projectId);
    return this._enqueue(slug, async () => {
      const { dir } = await this._getProjectDir(slug);
      const manifest = await this._readManifest(dir);
      const integrity = await this.auditIntegrity(slug);

      const files = await this._collectProjectFiles(dir, { includeMeta: false });
      const entries = [];
      const seenDirs = new Set();
      let totalBytes = 0;

      for (const f of files) {
        const archiveRel = `${slug}/${f.relPath}`;
        const dirPart = path.posix.dirname(archiveRel);
        if (dirPart && dirPart !== '.' && !seenDirs.has(dirPart)) {
          const segs = dirPart.split('/');
          let acc = '';
          for (const s of segs) {
            acc = acc ? `${acc}/${s}` : s;
            if (!seenDirs.has(acc)) {
              seenDirs.add(acc);
              entries.push({ path: acc, type: 'dir' });
            }
          }
        }
        const data = await fs.readFile(f.absPath);
        totalBytes += data.length;
        entries.push({ path: archiveRel, type: 'file', data });
      }

      const fileManifest = files.map((f) => ({ path: f.relPath, size: f.size }));
      const report = {
        ok: true,
        projectId: slug,
        version: manifest.seq,
        dryRun: Boolean(dryRun),
        preflightOk: integrity.healthy,
        integrity,
        fileCount: files.length,
        totalBytes,
        files: fileManifest,
      };

      if (dryRun) {
        return report;
      }

      const archiveBuf = buildUstarArchiveBuffer(entries);
      const archiveSha256 = sha256Hex(archiveBuf);
      // Self-verify generated archive strictly
      validateUstarArchive(archiveBuf);

      await fs.mkdir(this.packagesRoot, { recursive: true });
      await assertDirNoSymlink(this.packagesRoot, this.packagesRoot);
      let safeOut;
      if (outPath) {
        safeOut = assertValidRelPath(outPath, 'outPath');
        if (!safeOut.endsWith('.tar.gz')) {
          throw makeError(400, 'outPath must end with .tar.gz');
        }
      } else {
        safeOut = `${slug}-v${manifest.seq}.tar.gz`;
      }
      const outCheck = await assertNoSymlinkOrHardlink(this.packagesRoot, safeOut, { allowMissingLeaf: true });
      const absOut = outCheck.absPath;
      if (!isUnderDir(absOut, this.packagesRoot)) {
        throw makeError(403, 'Package output path escapes packages root');
      }
      await fs.mkdir(path.dirname(absOut), { recursive: true });
      await assertDirNoSymlink(path.dirname(absOut), this.packagesRoot);
      await writeFileAtomic(absOut, archiveBuf, ++this._globalSeq);

      const outRelPath = isUnderDir(absOut, this.workspaceRoot)
        ? toPosix(path.relative(this.workspaceRoot, absOut))
        : path.basename(absOut);

      return {
        ...report,
        archivePath: absOut,
        outRelPath: nfc(outRelPath),
        archiveBytes: archiveBuf.length,
        sha256: archiveSha256,
        deterministic: true,
      };
    });
  }
}

export default {
  PROJECT_SCHEMA,
  PROJECT_MANIFEST_FILE,
  ProjectStore,
  parseSafeJson,
  normalizeSlug,
  assertValidSlug,
  assertValidRelPath,
  validateProjectManifest,
  buildUstarArchiveBuffer,
  validateUstarArchive,
};

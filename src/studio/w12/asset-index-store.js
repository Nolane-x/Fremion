/**
 * Fremion Studio — Wave 12 System 2: Asset & Media Manager Store (`W12-M5`, `ADR-059`)
 *
 * Schema: `'fremion.assets-index/v1'` persisted at `<projectDir>/assets.index.json`
 * (or `<sceneDir>/assets.index.json` for standalone scenes).
 *
 * Unifies:
 * - Shared Offline Assets (`assets/manifest.json` — verified offline catalog)
 * - Project-Local Media (`projects/<slug>/media/*` or active scene folder media)
 *
 * Security:
 * - Reuses `canonicalizePath()` from `board-store.js`
 * - Validates raw path segments BEFORE `path.resolve()` (blocks `..`, NUL, `.fremion`, `fremion.project.json`, ADS, reserved names)
 * - Rejects symlinks & hardlinks (`nlink > 1`) BEFORE canonicalizing targets
 * - Prototype-safe JSON parsing via `parseSafeJson()`
 * - Strict magic-byte / extension check, SVG sanitization via `sanitizeSvgXml()`, `MAX_IMPORT_BYTES = 10 MB`
 * - Windows rename retry in `_writeAtomic`, serialized on shared `queues` Map
 * - Deterministic monotonic seq & LRU order (zero unseeded PRNG or wall-clock calls)
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

import { canonicalizePath } from '../board-store.js';
import { sanitizeSvgXml } from '../../primitives/svg-mobject.js';
import { parseSafeJson } from './project-store.js';

export const ASSETS_INDEX_SCHEMA = 'fremion.assets-index/v1';
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_RECENT_IDS = 32;
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json']);
const ENGINE_FILE_BASENAMES = new Set([
  'assets.index.json',
  'components.json',
  'design-system.json',
  'sequence.json',
  'render-queue.json',
  'workspace-layouts.json',
  'fremion.project.json',
]);
const ENGINE_SIDECAR_RE = /\.(?:layout|timings|content|workspace|camera|motion|design-system|collab)\.json$/i;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\s*\.|\s*$)/i;
const JS_META_RE = /['"`;()+{}$\\\r\n]/;
const MAX_MEDIA_DIMENSION = 32768;
const MAX_INDEX_FOLDERS = 200;
const MAX_INDEX_COLLECTIONS = 200;
const MAX_INDEX_FAVORITES = 500;
const MAX_ASSET_TAGS = 24;

function isSafeAssetId(rawId) {
  if (typeof rawId !== 'string') return false;
  const id = nfc(rawId).trim();
  if (!id || id.length > 240) return false;
  if (FORBIDDEN_KEYS.has(id)) return false;
  if (/[\x00-\x1f\x7f\\]/.test(id)) return false;
  if (id.includes('..')) return false;
  const withoutPrefix = id.startsWith('project:') ? id.slice('project:'.length) : id;
  if (!withoutPrefix || withoutPrefix.includes(':')) return false;
  return true;
}

function normalizeKey(p) {
  const abs = path.resolve(p);
  return (process.platform === 'win32' || process.platform === 'darwin') ? abs.toLowerCase() : abs;
}

function toPosixRel(baseDir, targetPath) {
  return path.relative(baseDir, targetPath).split(path.sep).join('/');
}

function isUnderDir(target, baseDir) {
  const nt = normalizeKey(target);
  const nb = normalizeKey(baseDir);
  if (nt === nb) return true;
  const sep = nb.endsWith(path.sep) ? '' : path.sep;
  return nt.startsWith(nb + sep);
}

function isStrictlyUnderDir(target, baseDir) {
  const nt = normalizeKey(target);
  const nb = normalizeKey(baseDir);
  if (nt === nb) return false;
  const sep = nb.endsWith(path.sep) ? '' : path.sep;
  return nt.startsWith(nb + sep);
}

function assertMutableMediaRelPath(relPath, { requireImportable = false } = {}) {
  const normalized = path.posix.normalize(String(relPath || '').replace(/\\/g, '/'));
  if (!normalized || normalized === '.' || normalized.startsWith('/') || normalized.startsWith('..')) {
    throw makeError(403, `Forbidden media path "${relPath}"`);
  }
  const segs = normalized.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) {
    throw makeError(403, `Forbidden media path segment in "${relPath}"`);
  }
  const lower = normalized.toLowerCase();
  if (lower.startsWith('assets/')) {
    throw makeError(403, 'Cannot mutate shared offline assets');
  }
  if (!lower.startsWith('media/')) {
    throw makeError(403, `Refusing to mutate path outside media/ directory: "${relPath}"`);
  }
  const base = path.posix.basename(lower);
  if (ENGINE_FILE_BASENAMES.has(base) || ENGINE_SIDECAR_RE.test(base)) {
    throw makeError(403, `Cannot mutate protected engine file "${relPath}"`);
  }
  const ext = path.posix.extname(lower);
  if (requireImportable ? !IMPORTABLE_EXTS.has(ext) : !EXT_TO_KIND_MIME[ext]) {
    throw makeError(403, `Refusing to mutate non-media file "${relPath}"`);
  }
  return ext;
}

const EXT_TO_KIND_MIME = Object.freeze({
  '.png': { kind: 'image', mime: 'image/png' },
  '.jpg': { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.webp': { kind: 'image', mime: 'image/webp' },
  '.svg': { kind: 'svg', mime: 'image/svg+xml' },
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.ogg': { kind: 'audio', mime: 'audio/ogg' },
  '.woff2': { kind: 'font', mime: 'font/woff2' },
  '.woff': { kind: 'font', mime: 'font/woff' },
  '.ttf': { kind: 'font', mime: 'font/ttf' },
  '.geojson': { kind: 'map', mime: 'application/geo+json' },
  '.topojson': { kind: 'map', mime: 'application/json' },
  '.json': { kind: 'pose', mime: 'application/json' },
});

const IMPORTABLE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.svg',
  '.mp4', '.webm', '.wav', '.mp3', '.woff2',
  '.json', '.geojson', '.topojson',
]);

const SCANNABLE_EXTS = new Set(['.js', '.mjs', '.json', '.excalidraw']);

function nfc(v) {
  return v === undefined || v === null ? '' : String(v).normalize('NFC');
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

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function validateRawSegments(rawPath, label = 'path', { allowProtected = false, rejectDotAndEmpty = false } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw makeError(400, `Invalid ${label}`);
  }
  if (/^[a-zA-Z]:(?![\\/])/.test(rawPath)) {
    throw makeError(403, `Forbidden drive-relative ${label}`);
  }
  if (/%2e%2e|%00/i.test(rawPath)) {
    throw makeError(403, `Forbidden encoded traversal in ${label}`);
  }
  const stripped = rawPath.replace(/^[a-zA-Z]:[\\/]/, '').replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '');
  for (const seg of stripped.split(/[\\/]/)) {
    if (!seg) {
      if (rejectDotAndEmpty) throw makeError(403, `Forbidden empty path segment in ${label}`);
      continue;
    }
    if (seg === '.') {
      if (rejectDotAndEmpty) throw makeError(403, `Forbidden dot path segment in ${label}`);
      continue;
    }
    if (seg === '..') throw makeError(403, `Forbidden path traversal in ${label}`);
    if (seg.includes(':')) throw makeError(403, `Forbidden NTFS alternate data stream in ${label}`);
    if (WINDOWS_RESERVED_RE.test(seg)) throw makeError(403, `Forbidden reserved filename "${seg}" in ${label}`);
    if (!allowProtected && FORBIDDEN_CASE_SEGMENTS.has(seg.toLowerCase())) {
      throw makeError(403, `Forbidden protected path segment "${seg}" in ${label}`);
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      throw makeError(403, `Forbidden trailing dot or space in "${seg}"`);
    }
  }
}

function assertNoSymlinkOrHardlink(absPath, stopDir = null) {
  const normStop = stopDir ? normalizeKey(stopDir) : null;
  const chain = [];
  let cur = path.resolve(absPath);
  while (true) {
    chain.push(cur);
    if (normStop && normalizeKey(cur) === normStop) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  chain.reverse();
  for (let i = 0; i < chain.length; i += 1) {
    const segPath = chain[i];
    let st;
    try {
      st = fsSync.lstatSync(segPath);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw makeError(403, `Symlinks are forbidden for asset path: ${path.basename(segPath)}`);
    }
    if (i === chain.length - 1 && st.isFile() && st.nlink > 1) {
      throw makeError(403, `Hardlinks are forbidden for asset file: ${path.basename(segPath)}`);
    }
  }
}

function assertCleanRelName(rawName, label = 'filename') {
  const name = nfc(rawName).trim();
  if (!name || name.length > 160) throw makeError(400, `${label} must be 1..160 characters`);
  if (name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) {
    throw makeError(403, `Invalid ${label}: "${name}"`);
  }
  if (JS_META_RE.test(name)) {
    throw makeError(400, `Disallowed metacharacter in ${label}: "${name}"`);
  }
  if (/[<>:"|?*\x00-\x1f]/.test(name) || WINDOWS_RESERVED_RE.test(name)) {
    throw makeError(400, `Illegal characters in ${label}: "${name}"`);
  }
  if (FORBIDDEN_CASE_SEGMENTS.has(name.toLowerCase())) {
    throw makeError(403, `Forbidden protected ${label}: "${name}"`);
  }
  if (name.endsWith('.') || name.endsWith(' ')) {
    throw makeError(400, `${label} must not end with dot or space`);
  }
  return name;
}

function assertCleanRelSubpath(rawRel, label = 'relPath') {
  const cleanedRaw = nfc(rawRel).trim();
  if (!cleanedRaw) throw makeError(400, `${label} is required`);
  if (JS_META_RE.test(cleanedRaw)) {
    throw makeError(400, `Disallowed metacharacter in ${label}: "${cleanedRaw}"`);
  }
  const cleaned = cleanedRaw.replace(/\\/g, '/');
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    throw makeError(403, `${label} must be relative`);
  }
  validateRawSegments(cleaned, label, { rejectDotAndEmpty: true });
  const normalized = path.posix.normalize(cleaned);
  if (!normalized || normalized === '.' || normalized.startsWith('/') || normalized.startsWith('..')) {
    throw makeError(403, `Invalid normalized ${label}: "${cleaned}"`);
  }
  return normalized;
}

/**
 * Pure-JS zero-dependency binary/text metadata parser for PNG, JPEG, SVG, and WAV.
 */
export function parseMediaMetadata(buffer, extOrName = '') {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  const rawExt = String(extOrName || '').trim().toLowerCase();
  const ext = rawExt.startsWith('.') && !rawExt.slice(1).includes('.') && !rawExt.includes('/') && !rawExt.includes('\\')
    ? rawExt
    : path.extname(rawExt).toLowerCase();
  const meta = {
    bytes: buf.length,
    width: null,
    height: null,
    aspectRatio: null,
    sampleRate: null,
    channels: null,
    durationSec: null,
    format: ext ? ext.slice(1) : 'bin',
  };

  // PNG: signature + IHDR chunk (offset 16 = width uint32be, offset 20 = height uint32be)
  if (
    ext === '.png'
    && buf.length >= 24
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[12] === 0x49 && buf[13] === 0x48 && buf[14] === 0x44 && buf[15] === 0x52
  ) {
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    if (w > 0 && h > 0 && w <= MAX_MEDIA_DIMENSION && h <= MAX_MEDIA_DIMENSION) {
      meta.width = w;
      meta.height = h;
      meta.aspectRatio = Math.round((w / h) * 1000) / 1000;
      meta.format = 'png';
    }
    return meta;
  }

  // JPEG: scan SOF0..SOF3/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15 markers
  if ((ext === '.jpg' || ext === '.jpeg') && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    meta.format = 'jpeg';
    let pos = 2;
    while (pos + 9 < buf.length) {
      if (buf[pos] !== 0xff) {
        pos += 1;
        continue;
      }
      const marker = buf[pos + 1];
      if (marker === 0xff) {
        pos += 1;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const segLen = buf.readUInt16BE(pos + 2);
      if (segLen < 2 || pos + 2 + segLen > buf.length) break;
      const isSof = (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const h = buf.readUInt16BE(pos + 5);
        const w = buf.readUInt16BE(pos + 7);
        if (w > 0 && h > 0 && w <= MAX_MEDIA_DIMENSION && h <= MAX_MEDIA_DIMENSION) {
          meta.width = w;
          meta.height = h;
          meta.aspectRatio = Math.round((w / h) * 1000) / 1000;
        }
        break;
      }
      pos += 2 + segLen;
    }
    return meta;
  }

  // SVG: extract viewBox or width/height attributes
  if (ext === '.svg') {
    meta.format = 'svg';
    const text = buf.toString('utf8').slice(0, 16384);
    const vbMatch = /viewBox\s*=\s*["']\s*[-+\d.]+\s+[-+\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(text);
    if (vbMatch) {
      const w = Number(vbMatch[1]);
      const h = Number(vbMatch[2]);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= MAX_MEDIA_DIMENSION && h <= MAX_MEDIA_DIMENSION) {
        meta.width = Math.round(w * 100) / 100;
        meta.height = Math.round(h * 100) / 100;
        meta.aspectRatio = Math.round((w / h) * 1000) / 1000;
        return meta;
      }
    }
    const wMatch = /\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(text);
    const hMatch = /\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(text);
    if (wMatch && hMatch) {
      const w = Number(wMatch[1]);
      const h = Number(hMatch[1]);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= MAX_MEDIA_DIMENSION && h <= MAX_MEDIA_DIMENSION) {
        meta.width = Math.round(w * 100) / 100;
        meta.height = Math.round(h * 100) / 100;
        meta.aspectRatio = Math.round((w / h) * 1000) / 1000;
      }
    }
    return meta;
  }

  // WAV: RIFF/WAVE fmt & data chunks
  if (
    ext === '.wav'
    && buf.length >= 44
    && buf.toString('ascii', 0, 4) === 'RIFF'
    && buf.toString('ascii', 8, 12) === 'WAVE'
  ) {
    meta.format = 'wav';
    let offset = 12;
    let byteRate = 0;
    let dataSize = 0;
    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const payloadStart = offset + 8;
      if (chunkId === 'fmt ' && payloadStart + 16 <= buf.length) {
        meta.channels = buf.readUInt16LE(payloadStart + 2);
        meta.sampleRate = buf.readUInt32LE(payloadStart + 4);
        byteRate = buf.readUInt32LE(payloadStart + 8);
      } else if (chunkId === 'data') {
        dataSize = Math.min(chunkSize, Math.max(0, buf.length - payloadStart));
      }
      offset = payloadStart + chunkSize + (chunkSize % 2);
      if (offset <= payloadStart) break;
    }
    if (byteRate > 0 && dataSize > 0) {
      meta.durationSec = Math.round((dataSize / byteRate) * 1000) / 1000;
    }
    return meta;
  }

  return meta;
}

function validateMagicBytes(ext, buffer) {
  if (!buffer || buffer.length === 0) {
    throw makeError(400, 'Asset file payload is empty');
  }
  if (ext === '.png') {
    if (buffer.length < 8 || buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4e || buffer[3] !== 0x47) {
      throw makeError(400, 'Invalid PNG magic bytes');
    }
  } else if (ext === '.jpg' || ext === '.jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw makeError(400, 'Invalid JPEG magic bytes');
    }
  } else if (ext === '.webp') {
    if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') {
      throw makeError(400, 'Invalid WebP magic bytes');
    }
  } else if (ext === '.wav') {
    if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
      throw makeError(400, 'Invalid WAV magic bytes');
    }
  } else if (ext === '.mp4') {
    if (buffer.length < 12 || buffer.toString('ascii', 4, 8) !== 'ftyp') {
      throw makeError(400, 'Invalid MP4 magic bytes');
    }
  } else if (ext === '.webm') {
    if (buffer.length < 4 || buffer[0] !== 0x1a || buffer[1] !== 0x45 || buffer[2] !== 0xdf || buffer[3] !== 0xa3) {
      throw makeError(400, 'Invalid WebM magic bytes');
    }
  } else if (ext === '.mp3') {
    const isId3 = buffer.length >= 3 && buffer.toString('ascii', 0, 3) === 'ID3';
    const isMpegSync = buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    if (!isId3 && !isMpegSync) {
      throw makeError(400, 'Invalid MP3 magic bytes');
    }
  } else if (ext === '.woff2') {
    if (buffer.length < 4 || buffer[0] !== 0x77 || buffer[1] !== 0x4f || buffer[2] !== 0x46 || buffer[3] !== 0x32) {
      throw makeError(400, 'Invalid WOFF2 magic bytes');
    }
  } else if (ext === '.svg') {
    const rawText = buffer.toString('utf8');
    // Throws on dangerous markup/scripts/external refs
    const sanitized = sanitizeSvgXml(rawText, { maxBytes: MAX_IMPORT_BYTES });
    return Buffer.from(sanitized, 'utf8');
  } else if (ext === '.json' || ext === '.geojson' || ext === '.topojson') {
    parseSafeJson(buffer.toString('utf8'), `imported ${ext} asset`);
  }
  return buffer;
}

function classifyKindAndMime(ext, manifestCategory = null) {
  if (manifestCategory === 'map') return { kind: 'map', mime: 'application/geo+json' };
  if (manifestCategory === 'pose') return { kind: 'pose', mime: 'application/json' };
  if (manifestCategory === 'action') return { kind: 'action', mime: 'application/json' };
  if (manifestCategory === 'sfx' || manifestCategory === 'audio') return { kind: 'audio', mime: EXT_TO_KIND_MIME[ext]?.mime || 'audio/wav' };
  if (manifestCategory === 'font') return { kind: 'font', mime: EXT_TO_KIND_MIME[ext]?.mime || 'font/woff2' };
  if (manifestCategory === 'icon' || manifestCategory === 'svg') return { kind: ext === '.svg' ? 'svg' : 'image', mime: EXT_TO_KIND_MIME[ext]?.mime || 'image/svg+xml' };
  return EXT_TO_KIND_MIME[ext] || { kind: 'media', mime: 'application/octet-stream' };
}

function createDefaultIndex(seq = 0) {
  return {
    schema: ASSETS_INDEX_SCHEMA,
    seq,
    folders: [],
    collections: [],
    entries: {},
    favorites: [],
    recentIds: [],
  };
}

function validateIndexDoc(raw) {
  if (!isPlainObject(raw)) throw makeError(400, 'assets.index.json must be an object');
  for (const k of Object.keys(raw)) {
    if (FORBIDDEN_KEYS.has(k)) throw makeError(400, `Forbidden key "${k}" in assets.index.json`);
  }
  if (raw.schema !== undefined && raw.schema !== ASSETS_INDEX_SCHEMA) {
    throw makeError(400, `Unsupported assets index schema "${raw.schema}"`);
  }
  const seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;
  const rawFolders = Array.isArray(raw.folders)
    ? [...new Set(raw.folders.map((f) => nfc(f).trim()).filter(Boolean))]
    : [];
  if (rawFolders.length > MAX_INDEX_FOLDERS) {
    throw makeError(400, `assets.index.json exceeds maximum folder count (${MAX_INDEX_FOLDERS})`);
  }
  const rawCollections = Array.isArray(raw.collections)
    ? [...new Set(raw.collections.map((c) => nfc(c).trim()).filter(Boolean))]
    : [];
  if (rawCollections.length > MAX_INDEX_COLLECTIONS) {
    throw makeError(400, `assets.index.json exceeds maximum collection count (${MAX_INDEX_COLLECTIONS})`);
  }
  const entries = {};
  if (isPlainObject(raw.entries)) {
    for (const [id, meta] of Object.entries(raw.entries)) {
      if (FORBIDDEN_KEYS.has(id) || !isPlainObject(meta)) continue;
      const tags = Array.isArray(meta.tags)
        ? [...new Set(meta.tags.map((t) => nfc(t).trim().slice(0, 48)).filter(Boolean))]
        : [];
      if (tags.length > MAX_ASSET_TAGS) {
        throw makeError(400, `Asset "${id}" exceeds maximum tag count (${MAX_ASSET_TAGS})`);
      }
      entries[nfc(id)] = {
        folder: typeof meta.folder === 'string' ? nfc(meta.folder).trim().slice(0, 120) : '',
        collection: typeof meta.collection === 'string' ? nfc(meta.collection).trim().slice(0, 120) : '',
        tags,
        notes: typeof meta.notes === 'string' ? nfc(meta.notes).slice(0, 400) : '',
      };
    }
  }
  const rawFavorites = Array.isArray(raw.favorites)
    ? [...new Set(raw.favorites.map((id) => nfc(id).trim()).filter(Boolean))]
    : [];
  if (rawFavorites.length > MAX_INDEX_FAVORITES) {
    throw makeError(400, `assets.index.json exceeds maximum favorites count (${MAX_INDEX_FAVORITES})`);
  }
  const recentIds = Array.isArray(raw.recentIds)
    ? [...new Set(raw.recentIds.map((id) => nfc(id).trim()).filter(Boolean))].slice(0, MAX_RECENT_IDS)
    : [];
  return { schema: ASSETS_INDEX_SCHEMA, seq, folders: rawFolders, collections: rawCollections, entries, favorites: rawFavorites, recentIds };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeJsLiteral(value, quote) {
  let s = String(value).replace(/\\/g, '\\\\').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  if (quote === "'") s = s.replace(/'/g, "\\'");
  else if (quote === '"') s = s.replace(/"/g, '\\"');
  else if (quote === '`') s = s.replace(/`/g, '\\`').replace(/\$/g, '\\$');
  return s;
}

function replaceReferenceInText(content, oldRef, newRef, isJson) {
  if (JS_META_RE.test(newRef)) {
    throw makeError(400, `Unsafe target reference "${newRef}" contains disallowed metacharacters`);
  }
  if (!oldRef || !content.includes(oldRef)) return { changed: false, content, count: 0 };
  const exactVariants = [oldRef];
  if (!oldRef.startsWith('/')) {
    exactVariants.push(`/__scene_dir/${oldRef}`);
    exactVariants.push(`/${oldRef}`);
  }
  const replacementFor = (val) => {
    if (val === oldRef) return newRef;
    if (!oldRef.startsWith('/')) {
      if (val === `/__scene_dir/${oldRef}`) return `/__scene_dir/${newRef}`;
      if (val === `/${oldRef}`) return `/${newRef}`;
    }
    return null;
  };
  if (isJson) {
    // Parse and rewrite only exact matching JSON string values (including /__scene_dir/ & / URL prefixes)
    // so JSON validity & quote boundaries are preserved
    const parsed = parseSafeJson(content, 'JSON reference file');
    let count = 0;
    const visit = (node) => {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          if (typeof node[i] === 'string') {
            const nextVal = replacementFor(node[i]);
            if (nextVal !== null) {
              node[i] = nextVal;
              count += 1;
            }
          } else if (node[i] && typeof node[i] === 'object') {
            visit(node[i]);
          }
        }
      } else if (node && typeof node === 'object') {
        for (const k of Object.keys(node)) {
          if (FORBIDDEN_KEYS.has(k)) continue;
          if (typeof node[k] === 'string') {
            const nextVal = replacementFor(node[k]);
            if (nextVal !== null) {
              node[k] = nextVal;
              count += 1;
            }
          } else if (node[k] && typeof node[k] === 'object') {
            visit(node[k]);
          }
        }
      }
    };
    visit(parsed);
    if (count === 0) return { changed: false, content, count: 0 };
    return { changed: true, content: `${JSON.stringify(parsed, null, 2)}\n`, count };
  }

  // JS scene files: replace only inside matching single/double/backtick quotes (including /__scene_dir/ & / prefixes)
  let updated = content;
  let count = 0;
  // Longest prefix first so `/__scene_dir/old` matches cleanly before `old`
  for (const variant of [...exactVariants].sort((a, b) => b.length - a.length)) {
    const nextVariant = replacementFor(variant);
    const rx = new RegExp(`(['"\`])${escapeRegExp(variant)}\\1`, 'g');
    updated = updated.replace(rx, (full, quote) => {
      count += 1;
      return `${quote}${escapeJsLiteral(nextVariant, quote)}${quote}`;
    });
  }
  return { changed: count > 0, content: updated, count };
}

export class AssetIndexStore {
  constructor(opts = {}) {
    if (!opts.workspaceRoot) throw new TypeError('AssetIndexStore requires workspaceRoot');
    this.workspaceRoot = canonicalizePath(path.resolve(opts.workspaceRoot));
    this.projectsRoot = canonicalizePath(path.resolve(opts.projectsRoot ?? path.join(this.workspaceRoot, 'projects')));
    this.assetsRoot = canonicalizePath(path.resolve(opts.assetsRoot ?? path.join(this.workspaceRoot, 'assets')));
    this.getAllowedRoots = typeof opts.getAllowedRoots === 'function' ? opts.getAllowedRoots : null;
    this.queues = opts.queues instanceof Map ? opts.queues : new Map();
    this._tempCounter = 0;
  }

  _getSceneAllowedRoots() {
    const base = [this.workspaceRoot, this.projectsRoot];
    if (this.getAllowedRoots) {
      for (const r of this.getAllowedRoots() || []) {
        if (typeof r === 'string' && r.trim()) {
          try { base.push(canonicalizePath(path.resolve(r))); } catch { /* ignore */ }
        }
      }
    }
    return base;
  }

  _enqueue(key, task) {
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.queues.set(key, next);
    return next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
  }

  _resolveScopeDir(scope = {}) {
    const projectId = scope.projectId ? nfc(scope.projectId).trim() : '';
    const scenePath = scope.scenePath ? nfc(scope.scenePath).trim() : '';

    if (projectId) {
      assertCleanRelName(projectId, 'projectId');
      const rawDir = path.join(this.projectsRoot, projectId);
      assertNoSymlinkOrHardlink(rawDir, this.projectsRoot);
      const realDir = canonicalizePath(rawDir);
      if (!isUnderDir(realDir, this.projectsRoot)) {
        throw makeError(403, 'Project directory escapes projectsRoot');
      }
      if (!fsSync.existsSync(realDir)) {
        throw makeError(404, `Project "${projectId}" not found`);
      }
      return { rootDir: realDir, mediaDir: path.join(realDir, 'media'), indexPath: path.join(realDir, 'assets.index.json'), projectId };
    }

    if (scenePath) {
      validateRawSegments(scenePath, 'scenePath');
      const absScene = path.resolve(scenePath);
      const rawSceneDir = path.dirname(absScene);
      const allowedRoots = this._getSceneAllowedRoots();
      const matchedRoot = allowedRoots.find((r) => isUnderDir(rawSceneDir, r));
      if (!matchedRoot) {
        throw makeError(403, 'Scene directory escapes authorized root');
      }
      assertNoSymlinkOrHardlink(rawSceneDir, matchedRoot);
      const realSceneDir = canonicalizePath(rawSceneDir);
      if (!allowedRoots.some((r) => isUnderDir(realSceneDir, r))) {
        throw makeError(403, 'Scene directory escapes authorized root');
      }
      // If parent directory has fremion.project.json, prefer project root!
      const parentDir = path.dirname(realSceneDir);
      if (
        parentDir !== realSceneDir
        && (isStrictlyUnderDir(parentDir, this.projectsRoot) || isStrictlyUnderDir(parentDir, this.workspaceRoot))
        && fsSync.existsSync(path.join(parentDir, 'fremion.project.json'))
      ) {
        assertNoSymlinkOrHardlink(parentDir, matchedRoot);
        return { rootDir: parentDir, mediaDir: path.join(parentDir, 'media'), indexPath: path.join(parentDir, 'assets.index.json'), projectId: path.basename(parentDir) };
      }
      return { rootDir: realSceneDir, mediaDir: path.join(realSceneDir, 'media'), indexPath: path.join(realSceneDir, 'assets.index.json'), projectId: null };
    }

    throw makeError(400, 'Either projectId or active scenePath is required');
  }

  async _writeAtomic(filePath, data) {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    assertNoSymlinkOrHardlink(filePath, dir);
    this._tempCounter += 1;
    const tmpPath = path.join(dir, `.tmp.${path.basename(filePath)}.${process.pid}.${this._tempCounter}`);
    const payload = typeof data === 'string' || Buffer.isBuffer(data) ? data : `${JSON.stringify(data, null, 2)}\n`;
    await fs.writeFile(tmpPath, payload);
    const maxRetries = 5;
    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      try {
        await fs.rename(tmpPath, filePath);
        return;
      } catch (err) {
        const retryable = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
        if (!retryable || attempt === maxRetries - 1) {
          await fs.unlink(tmpPath).catch(() => {});
          throw err;
        }
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
      }
    }
  }

  async _readIndexUnlocked(indexPath) {
    assertNoSymlinkOrHardlink(indexPath, path.dirname(indexPath));
    let raw;
    try {
      const st = await fs.lstat(indexPath);
      if (st.isSymbolicLink()) throw makeError(403, 'assets.index.json must not be a symlink');
      if (st.nlink > 1) throw makeError(403, 'assets.index.json must not be a hardlink');
      if (st.size > MAX_INDEX_BYTES) throw makeError(413, 'assets.index.json exceeds maximum size');
      raw = await fs.readFile(indexPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return createDefaultIndex(0);
      throw err;
    }
    return validateIndexDoc(parseSafeJson(raw, 'assets.index.json'));
  }

  async _loadSharedAssets() {
    const manifestPath = path.join(this.assetsRoot, 'manifest.json');
    let raw;
    try {
      raw = await fs.readFile(manifestPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
    const manifest = parseSafeJson(raw, 'assets/manifest.json');
    const items = Array.isArray(manifest?.assets) ? manifest.assets : [];
    const out = [];
    for (const item of items) {
      if (!item || typeof item.path !== 'string') continue;
      const relPath = item.path.replace(/\\/g, '/');
      const ext = path.extname(relPath).toLowerCase();
      const { kind, mime } = classifyKindAndMime(ext, item.category);
      const id = nfc(item.id || relPath);
      out.push({
        id,
        name: nfc(item.name || path.basename(relPath)),
        relPath,
        url: `/${relPath}`,
        scope: 'shared',
        kind,
        category: nfc(item.category || kind),
        mime: nfc(item.mimeType || mime),
        bytes: Number.isFinite(item.bytes) ? item.bytes : 0,
        sha256: typeof item.sha256 === 'string' ? item.sha256 : null,
        width: Number.isFinite(item.width) ? item.width : null,
        height: Number.isFinite(item.height) ? item.height : null,
        aspectRatio: Number.isFinite(item.width) && Number.isFinite(item.height) && item.height > 0
          ? Math.round((item.width / item.height) * 1000) / 1000
          : null,
        durationSec: Number.isFinite(item.durationSec) ? item.durationSec : null,
        sampleRate: Number.isFinite(item.sampleRate) ? item.sampleRate : null,
        channels: Number.isFinite(item.channels) ? item.channels : null,
        tags: Array.isArray(item.tags) ? item.tags.map((t) => nfc(t)) : [],
        folder: '',
        collection: '',
        favorite: false,
        notes: '',
        exists: true,
      });
    }
    return out;
  }

  async _scanProjectMedia(rootDir) {
    const out = [];
    const mediaDir = path.join(rootDir, 'media');
    const seen = new Set();
    const isStandaloneWorkspaceRoot = normalizeKey(rootDir) === normalizeKey(this.workspaceRoot)
      || normalizeKey(path.join(rootDir, 'assets')) === normalizeKey(this.assetsRoot);

    const walk = async (dir, maxDepth, depth = 0) => {
      if (depth > maxDepth) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (err?.code === 'ENOENT') return;
        throw err;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        const lower = ent.name.toLowerCase();
        if (FORBIDDEN_CASE_SEGMENTS.has(lower) || lower.startsWith('.tmp.')) continue;
        if (lower === 'node_modules' || lower === '.fremion-library') continue;
        const full = path.join(dir, ent.name);
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) {
          if (depth === 0 && dir === rootDir) {
            if (lower === 'assets' && isStandaloneWorkspaceRoot) continue;
            if (lower !== 'media' && lower !== 'assets') continue;
          }
          await walk(full, maxDepth, depth + 1);
          continue;
        }
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!EXT_TO_KIND_MIME[ext]) continue;
        // Skip engine JSON sidecars in scene root
        if (depth === 0 && dir === rootDir && /\.(layout|timings|content|workspace|camera|motion|design-system|collab)\.json$/i.test(ent.name)) continue;
        if (depth === 0 && dir === rootDir && (lower === 'assets.index.json' || lower === 'components.json' || lower === 'design-system.json' || lower === 'sequence.json' || lower === 'render-queue.json' || lower === 'workspace-layouts.json')) continue;
        const relPath = toPosixRel(rootDir, full);
        if (seen.has(relPath)) continue;
        seen.add(relPath);
        const st = await fs.lstat(full);
        if (st.nlink > 1) continue;
        const buf = st.size <= MAX_IMPORT_BYTES ? await fs.readFile(full) : Buffer.alloc(0);
        const sha256 = buf.length > 0 ? sha256Hex(buf) : null;
        const meta = buf.length > 0 ? parseMediaMetadata(buf, ext) : { bytes: st.size, width: null, height: null, aspectRatio: null, sampleRate: null, channels: null, durationSec: null, format: ext.slice(1) };
        const { kind, mime } = classifyKindAndMime(ext);
        const id = `project:${relPath}`;
        out.push({
          id,
          name: nfc(ent.name),
          relPath,
          url: `/__scene_dir/${relPath}`,
          scope: 'project',
          kind,
          category: kind,
          mime,
          bytes: st.size,
          sha256,
          width: meta.width,
          height: meta.height,
          aspectRatio: meta.aspectRatio,
          durationSec: meta.durationSec,
          sampleRate: meta.sampleRate,
          channels: meta.channels,
          format: meta.format,
          tags: [],
          folder: (() => {
            const rawDir = path.dirname(relPath) === '.' ? '' : path.dirname(relPath).split(path.sep).join('/');
            if (rawDir.toLowerCase() === 'media') return '';
            if (rawDir.toLowerCase().startsWith('media/')) return rawDir.slice('media/'.length);
            return rawDir;
          })(),
          collection: '',
          favorite: false,
          notes: '',
          exists: true,
        });
      }
    };

    await walk(mediaDir, 4, 0);
    await walk(rootDir, 1, 0);
    return out;
  }

  _mergeWithIndex(assets, indexDoc) {
    const favSet = new Set(indexDoc.favorites || []);
    const recentOrder = new Map();
    (indexDoc.recentIds || []).forEach((id, idx) => recentOrder.set(id, idx));
    return assets.map((asset) => {
      const ov = Object.hasOwn(indexDoc.entries, asset.id) ? indexDoc.entries[asset.id] : null;
      return {
        ...asset,
        folder: ov?.folder ?? asset.folder ?? '',
        collection: ov?.collection ?? asset.collection ?? '',
        tags: [...new Set([...(asset.tags || []), ...(ov?.tags || [])])],
        notes: ov?.notes ?? asset.notes ?? '',
        favorite: favSet.has(asset.id),
        recentRank: recentOrder.has(asset.id) ? recentOrder.get(asset.id) : null,
      };
    });
  }

  async _collectProjectScannableFiles(rootDir) {
    const files = [];
    const walk = async (dir, depth = 0) => {
      if (depth > 4) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (err?.code === 'ENOENT') return;
        throw err;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        const lower = ent.name.toLowerCase();
        if (
          FORBIDDEN_CASE_SEGMENTS.has(lower)
          || lower === 'node_modules'
          || lower === 'media'
          || lower === 'assets'
          || lower === '.fremion-library'
          || lower.startsWith('.tmp.')
        ) continue;
        if (lower === 'assets.index.json') continue;
        const full = path.join(dir, ent.name);
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) {
          await walk(full, depth + 1);
        } else if (ent.isFile() && SCANNABLE_EXTS.has(path.extname(lower))) {
          files.push(full);
        }
      }
    };
    await walk(rootDir, 0);
    return files;
  }

  async _scanUsageUnlocked(rootDir) {
    const files = await this._collectProjectScannableFiles(rootDir);
    const refsByPath = new Map();
    const allRefs = [];
    const refPatterns = [
      /(assets\/[a-zA-Z0-9._/\-]+)/g,
      /(media\/[a-zA-Z0-9._/\-]+)/g,
      /\/__scene_dir\/([a-zA-Z0-9._/\-]+)/g,
    ];

    for (const filePath of files) {
      let st;
      try {
        st = await fs.lstat(filePath);
      } catch {
        continue;
      }
      if (!st.isFile() || st.size > MAX_SCAN_FILE_BYTES) continue;
      let text;
      try {
        text = await fs.readFile(filePath, 'utf8');
      } catch {
        continue;
      }
      const sceneRelPath = toPosixRel(rootDir, filePath);
      const lines = text.split(/\r?\n/);
      let currentNodeId = null;

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const idMatch = /["']?id["']?\s*[:=]\s*["']([^"']{1,100})["']/.exec(line);
        if (idMatch) currentNodeId = nfc(idMatch[1]);
        const seenOnLine = new Set();
        for (const rx of refPatterns) {
          rx.lastIndex = 0;
          let m;
          while ((m = rx.exec(line)) !== null) {
            const rawRef = m[1].replace(/[),;'"`]+$/, '');
            if (!rawRef) continue;
            const matchCol = m.index + m[0].indexOf(rawRef);
            const dedupKey = `${rawRef}@${matchCol}`;
            if (seenOnLine.has(dedupKey)) continue;
            seenOnLine.add(dedupKey);
            const entry = { sceneRelPath, nodeId: currentNodeId, line: i + 1, ref: rawRef };
            if (!refsByPath.has(rawRef)) refsByPath.set(rawRef, []);
            refsByPath.get(rawRef).push(entry);
            allRefs.push(entry);
          }
        }
      }
    }
    return { refsByPath, allRefs };
  }

  async listAssets(scope = {}, filter = {}) {
    const { rootDir, indexPath } = this._resolveScopeDir(scope);
    const [indexDoc, shared, project] = await Promise.all([
      this._readIndexUnlocked(indexPath),
      this._loadSharedAssets(),
      this._scanProjectMedia(rootDir),
    ]);
    let merged = this._mergeWithIndex([...project, ...shared], indexDoc);

    if (filter.scope === 'shared' || filter.scope === 'project') {
      merged = merged.filter((a) => a.scope === filter.scope);
    }
    if (filter.kind && filter.kind !== 'all') {
      merged = merged.filter((a) => a.kind === filter.kind);
    }
    if (filter.folder) {
      merged = merged.filter((a) => a.folder === nfc(filter.folder).trim());
    }
    if (filter.collection) {
      merged = merged.filter((a) => a.collection === nfc(filter.collection).trim());
    }
    if (filter.tag) {
      const needle = nfc(filter.tag).trim().toLowerCase();
      merged = merged.filter((a) => a.tags.some((t) => t.toLowerCase() === needle));
    }
    if (filter.favoritesOnly) {
      merged = merged.filter((a) => a.favorite);
    }
    if (filter.recentOnly) {
      merged = merged.filter((a) => a.recentRank !== null).sort((a, b) => a.recentRank - b.recentRank);
    }
    if (filter.query) {
      const q = nfc(filter.query).trim().toLowerCase();
      if (q) {
        merged = merged.filter((a) => (
          a.name.toLowerCase().includes(q)
          || a.relPath.toLowerCase().includes(q)
          || a.id.toLowerCase().includes(q)
          || a.tags.some((t) => t.toLowerCase().includes(q))
        ));
      }
    }

    const sortBy = filter.sort || 'name';
    if (!filter.recentOnly) {
      merged.sort((a, b) => {
        if (sortBy === 'size') return (b.bytes || 0) - (a.bytes || 0) || a.name.localeCompare(b.name);
        if (sortBy === 'kind') return a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);
        if (sortBy === 'recent') {
          const ra = a.recentRank === null ? 9999 : a.recentRank;
          const rb = b.recentRank === null ? 9999 : b.recentRank;
          return ra - rb || a.name.localeCompare(b.name);
        }
        return a.name.localeCompare(b.name);
      });
    }

    return {
      schema: ASSETS_INDEX_SCHEMA,
      seq: indexDoc.seq,
      folders: indexDoc.folders,
      collections: indexDoc.collections,
      favorites: indexDoc.favorites,
      recentIds: indexDoc.recentIds,
      assets: merged,
      counts: {
        total: shared.length + project.length,
        shared: shared.length,
        project: project.length,
      },
    };
  }

  async getAsset(scope, assetId) {
    const res = await this.listAssets(scope);
    const id = nfc(assetId).trim();
    const asset = res.assets.find((a) => a.id === id || a.relPath === id);
    if (!asset) throw makeError(404, `Asset "${id}" not found`);
    return { asset, seq: res.seq };
  }

  async importAsset(scope = {}, payload = {}) {
    const { rootDir, mediaDir, indexPath } = this._resolveScopeDir(scope);
    return this._enqueue(indexPath, async () => {
      if (!isPlainObject(payload)) throw makeError(400, 'Import payload must be an object');
      const rawName = assertCleanRelName(payload.filename || payload.name || '', 'filename');
      const ext = path.extname(rawName).toLowerCase();
      if (!IMPORTABLE_EXTS.has(ext)) {
        throw makeError(400, `Unsupported import extension "${ext}"`);
      }

      let buffer;
      if (typeof payload.dataBase64 === 'string') {
        const cleanB64 = payload.dataBase64.replace(/^data:[^;]+;base64,/i, '').trim();
        const maxB64Len = Math.ceil((MAX_IMPORT_BYTES * 4) / 3) + 64;
        if (cleanB64.length > maxB64Len) {
          throw makeError(413, `Asset exceeds maximum import size (${MAX_IMPORT_BYTES} bytes)`);
        }
        buffer = Buffer.from(cleanB64, 'base64');
      } else if (typeof payload.text === 'string') {
        buffer = Buffer.from(payload.text, 'utf8');
      } else {
        throw makeError(400, 'Import requires dataBase64 or text payload');
      }
      if (buffer.length > MAX_IMPORT_BYTES) {
        throw makeError(413, `Asset exceeds maximum import size (${MAX_IMPORT_BYTES} bytes)`);
      }

      // Validate magic bytes & sanitize SVG before touching disk
      buffer = validateMagicBytes(ext, buffer);
      const digest = sha256Hex(buffer);

      // Dedup check against existing shared + project assets unless forceCopy === true
      const forceCopy = payload.forceCopy === true;
      const [shared, project, indexDoc] = await Promise.all([
        this._loadSharedAssets(),
        this._scanProjectMedia(rootDir),
        this._readIndexUnlocked(indexPath),
      ]);
      if (!forceCopy) {
        const existing = [...project, ...shared].find((a) => a.sha256 && a.sha256 === digest);
        if (existing) {
          indexDoc.seq += 1;
          indexDoc.recentIds = [existing.id, ...indexDoc.recentIds.filter((i) => i !== existing.id)].slice(0, MAX_RECENT_IDS);
          await this._writeAtomic(indexPath, indexDoc);
          return {
            deduplicated: true,
            asset: this._mergeWithIndex([existing], indexDoc)[0],
            seq: indexDoc.seq,
          };
        }
      }

      const folder = typeof payload.folder === 'string' && payload.folder.trim()
        ? assertCleanRelSubpath(payload.folder, 'folder')
        : '';
      const destDir = folder ? path.join(mediaDir, folder) : mediaDir;
      assertNoSymlinkOrHardlink(destDir, rootDir);
      await fs.mkdir(destDir, { recursive: true });

      const baseStem = path.basename(rawName, ext);
      let finalName = rawName;
      let destPath = path.join(destDir, finalName);
      let suffix = 1;
      while (fsSync.existsSync(destPath)) {
        finalName = `${baseStem}_${suffix}${ext}`;
        destPath = path.join(destDir, finalName);
        suffix += 1;
      }
      assertNoSymlinkOrHardlink(destPath, rootDir);
      if (!isUnderDir(destPath, mediaDir)) {
        throw makeError(403, 'Imported asset escapes media directory');
      }
      await this._writeAtomic(destPath, buffer);

      const relPath = toPosixRel(rootDir, destPath);
      const id = `project:${relPath}`;
      const meta = parseMediaMetadata(buffer, ext);
      const { kind, mime } = classifyKindAndMime(ext);

      indexDoc.seq += 1;
      if (folder && !indexDoc.folders.includes(folder)) {
        if (indexDoc.folders.length >= MAX_INDEX_FOLDERS) throw makeError(400, `Maximum folder count (${MAX_INDEX_FOLDERS}) reached`);
        indexDoc.folders.push(folder);
      }
      const collection = typeof payload.collection === 'string' ? nfc(payload.collection).trim().slice(0, 120) : '';
      if (collection && !indexDoc.collections.includes(collection)) {
        if (indexDoc.collections.length >= MAX_INDEX_COLLECTIONS) throw makeError(400, `Maximum collection count (${MAX_INDEX_COLLECTIONS}) reached`);
        indexDoc.collections.push(collection);
      }
      const tags = Array.isArray(payload.tags)
        ? [...new Set(payload.tags.map((t) => nfc(t).trim().slice(0, 48)).filter(Boolean))]
        : [];
      if (tags.length > MAX_ASSET_TAGS) throw makeError(400, `Maximum tag count (${MAX_ASSET_TAGS}) exceeded`);
      indexDoc.entries[id] = { folder, collection, tags, notes: nfc(payload.notes || '').slice(0, 400) };
      indexDoc.recentIds = [id, ...indexDoc.recentIds.filter((i) => i !== id)].slice(0, MAX_RECENT_IDS);
      await this._writeAtomic(indexPath, indexDoc);

      return {
        deduplicated: false,
        seq: indexDoc.seq,
        asset: {
          id,
          name: finalName,
          relPath,
          url: `/__scene_dir/${relPath}`,
          scope: 'project',
          kind,
          category: kind,
          mime,
          bytes: buffer.length,
          sha256: digest,
          width: meta.width,
          height: meta.height,
          aspectRatio: meta.aspectRatio,
          durationSec: meta.durationSec,
          sampleRate: meta.sampleRate,
          channels: meta.channels,
          format: meta.format,
          tags,
          folder,
          collection,
          favorite: false,
          notes: indexDoc.entries[id].notes,
          exists: true,
        },
      };
    });
  }

  async updateAsset(scope = {}, assetId, patch = {}, opts = {}) {
    const { indexPath } = this._resolveScopeDir(scope);
    return this._enqueue(indexPath, async () => {
      const id = nfc(assetId).trim();
      if (!isSafeAssetId(id)) {
        throw makeError(400, `Invalid asset id "${id}"`);
      }
      const indexDoc = await this._readIndexUnlocked(indexPath);
      if (opts.expectedSeq !== undefined && indexDoc.seq !== opts.expectedSeq) {
        const err = makeError(409, `Asset index sequence conflict: expected ${opts.expectedSeq}, current ${indexDoc.seq}`);
        err.currentSeq = indexDoc.seq;
        throw err;
      }
      if (!isPlainObject(patch)) throw makeError(400, 'Patch must be an object');
      const cur = indexDoc.entries[id] || { folder: '', collection: '', tags: [], notes: '' };
      if (typeof patch.folder === 'string') {
        const f = nfc(patch.folder).trim();
        cur.folder = f ? assertCleanRelSubpath(f, 'folder') : '';
        if (cur.folder && !indexDoc.folders.includes(cur.folder)) {
          if (indexDoc.folders.length >= MAX_INDEX_FOLDERS) throw makeError(400, `Maximum folder count (${MAX_INDEX_FOLDERS}) reached`);
          indexDoc.folders.push(cur.folder);
        }
      }
      if (typeof patch.collection === 'string') {
        const c = nfc(patch.collection).trim().slice(0, 120);
        cur.collection = c;
        if (c && !indexDoc.collections.includes(c)) {
          if (indexDoc.collections.length >= MAX_INDEX_COLLECTIONS) throw makeError(400, `Maximum collection count (${MAX_INDEX_COLLECTIONS}) reached`);
          indexDoc.collections.push(c);
        }
      }
      if (Array.isArray(patch.tags)) {
        const nextTags = [...new Set(patch.tags.map((t) => nfc(t).trim().slice(0, 48)).filter(Boolean))];
        if (nextTags.length > MAX_ASSET_TAGS) throw makeError(400, `Maximum tag count (${MAX_ASSET_TAGS}) exceeded`);
        cur.tags = nextTags;
      }
      if (typeof patch.notes === 'string') {
        cur.notes = nfc(patch.notes).slice(0, 400);
      }
      indexDoc.entries[id] = cur;
      if (typeof patch.favorite === 'boolean') {
        const nextFavs = new Set(indexDoc.favorites);
        if (patch.favorite) {
          if (!nextFavs.has(id) && nextFavs.size >= MAX_INDEX_FAVORITES) {
            throw makeError(400, `Maximum favorites count (${MAX_INDEX_FAVORITES}) reached`);
          }
          nextFavs.add(id);
        } else {
          nextFavs.delete(id);
        }
        indexDoc.favorites = [...nextFavs];
      }
      if (patch.touchRecent === true) {
        indexDoc.recentIds = [id, ...indexDoc.recentIds.filter((i) => i !== id)].slice(0, MAX_RECENT_IDS);
      }
      indexDoc.seq += 1;
      await this._writeAtomic(indexPath, indexDoc);
      return { seq: indexDoc.seq, entry: cur, favorite: indexDoc.favorites.includes(id), recentIds: indexDoc.recentIds };
    });
  }

  async addFolder(scope = {}, folderName) {
    const { indexPath } = this._resolveScopeDir(scope);
    const cleaned = assertCleanRelSubpath(folderName, 'folder');
    return this._enqueue(indexPath, async () => {
      const indexDoc = await this._readIndexUnlocked(indexPath);
      if (!indexDoc.folders.includes(cleaned)) {
        if (indexDoc.folders.length >= MAX_INDEX_FOLDERS) throw makeError(400, `Maximum folder count (${MAX_INDEX_FOLDERS}) reached`);
        indexDoc.folders.push(cleaned);
        indexDoc.seq += 1;
        await this._writeAtomic(indexPath, indexDoc);
      }
      return { seq: indexDoc.seq, folders: indexDoc.folders };
    });
  }

  async addCollection(scope = {}, name) {
    const { indexPath } = this._resolveScopeDir(scope);
    const cleaned = nfc(name).trim().slice(0, 120);
    if (!cleaned) throw makeError(400, 'Collection name is required');
    return this._enqueue(indexPath, async () => {
      const indexDoc = await this._readIndexUnlocked(indexPath);
      if (!indexDoc.collections.includes(cleaned)) {
        if (indexDoc.collections.length >= MAX_INDEX_COLLECTIONS) throw makeError(400, `Maximum collection count (${MAX_INDEX_COLLECTIONS}) reached`);
        indexDoc.collections.push(cleaned);
        indexDoc.seq += 1;
        await this._writeAtomic(indexPath, indexDoc);
      }
      return { seq: indexDoc.seq, collections: indexDoc.collections };
    });
  }

  async trackUsage(scope = {}) {
    const { rootDir } = this._resolveScopeDir(scope);
    const { refsByPath, allRefs } = await this._scanUsageUnlocked(rootDir);
    const usage = {};
    for (const [ref, list] of refsByPath.entries()) {
      usage[ref] = list;
    }
    return { usage, totalRefs: allRefs.length };
  }

  async auditHealth(scope = {}) {
    const { rootDir } = this._resolveScopeDir(scope);
    const [shared, project, { refsByPath }] = await Promise.all([
      this._loadSharedAssets(),
      this._scanProjectMedia(rootDir),
      this._scanUsageUnlocked(rootDir),
    ]);

    const sharedByPath = new Map(shared.map((a) => [a.relPath, a]));
    const projectByPath = new Map(project.map((a) => [a.relPath, a]));

    const missing = [];
    const invalidPath = [];
    for (const [ref, refs] of refsByPath.entries()) {
      if (ref.includes('..') || ref.includes('\0') || /^[a-zA-Z]:/.test(ref)) {
        invalidPath.push({ ref, refs });
        continue;
      }
      if (ref.startsWith('assets/')) {
        if (!sharedByPath.has(ref) && !fsSync.existsSync(path.join(this.workspaceRoot, ref))) {
          missing.push({ ref, scope: 'shared', refs });
        }
      } else if (!projectByPath.has(ref) && !fsSync.existsSync(path.join(rootDir, ref))) {
        missing.push({ ref, scope: 'project', refs });
      }
    }

    const byHash = new Map();
    for (const asset of [...project, ...shared]) {
      if (!asset.sha256) continue;
      if (!byHash.has(asset.sha256)) byHash.set(asset.sha256, []);
      byHash.get(asset.sha256).push({ id: asset.id, relPath: asset.relPath, scope: asset.scope, bytes: asset.bytes });
    }
    const duplicates = [];
    for (const [sha256, items] of byHash.entries()) {
      if (items.length > 1 && items.some((i) => i.scope === 'project')) {
        duplicates.push({ sha256, items });
      }
    }

    const unused = [];
    for (const asset of project) {
      if (!refsByPath.has(asset.relPath)) {
        unused.push({ id: asset.id, relPath: asset.relPath, bytes: asset.bytes, kind: asset.kind });
      }
    }

    return {
      ok: missing.length === 0 && invalidPath.length === 0,
      missing,
      duplicates,
      unused,
      invalidPath,
      summary: {
        missingCount: missing.length,
        duplicateGroups: duplicates.length,
        unusedCount: unused.length,
        invalidPathCount: invalidPath.length,
      },
    };
  }

  async _renameWithRetry(oldPath, newPath) {
    const maxRetries = 5;
    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      try {
        await fs.rename(oldPath, newPath);
        return;
      } catch (err) {
        const retryable = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
        if (!retryable || attempt === maxRetries - 1) throw err;
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
      }
    }
  }

  async replaceAsset(scope = {}, payload = {}) {
    const { rootDir, mediaDir, indexPath } = this._resolveScopeDir(scope);
    return this._enqueue(indexPath, async () => {
      const relPath = assertCleanRelSubpath(payload.relPath || '', 'relPath');
      const ext = assertMutableMediaRelPath(relPath, { requireImportable: true });
      assertNoSymlinkOrHardlink(mediaDir, rootDir);
      const realMediaDir = canonicalizePath(mediaDir);
      const targetPath = path.join(rootDir, relPath);
      assertNoSymlinkOrHardlink(targetPath, rootDir);
      const realTarget = canonicalizePath(targetPath);
      if (!isStrictlyUnderDir(realTarget, realMediaDir)) throw makeError(403, 'Target escapes media directory');
      if (!fsSync.existsSync(realTarget)) throw makeError(404, `Asset "${relPath}" not found`);

      let buffer;
      if (typeof payload.dataBase64 === 'string') {
        const cleanB64 = payload.dataBase64.replace(/^data:[^;]+;base64,/i, '').trim();
        const maxB64Len = Math.ceil((MAX_IMPORT_BYTES * 4) / 3) + 64;
        if (cleanB64.length > maxB64Len) throw makeError(413, 'Replacement file exceeds maximum size');
        buffer = Buffer.from(cleanB64, 'base64');
      } else if (typeof payload.text === 'string') {
        buffer = Buffer.from(payload.text, 'utf8');
      } else {
        throw makeError(400, 'Replace requires dataBase64 or text');
      }
      if (buffer.length > MAX_IMPORT_BYTES) throw makeError(413, 'Replacement file exceeds maximum size');
      buffer = validateMagicBytes(ext, buffer);
      await this._writeAtomic(realTarget, buffer);

      const indexDoc = await this._readIndexUnlocked(indexPath);
      indexDoc.seq += 1;
      await this._writeAtomic(indexPath, indexDoc);
      return {
        seq: indexDoc.seq,
        relPath,
        sha256: sha256Hex(buffer),
        bytes: buffer.length,
        metadata: parseMediaMetadata(buffer, ext),
      };
    });
  }

  async _prevalidateScannableFilesUnlocked(rootDir, oldRef, newRef) {
    const files = await this._collectProjectScannableFiles(rootDir);
    const plan = [];
    for (const filePath of files) {
      const lowerBase = path.basename(filePath).toLowerCase();
      if (FORBIDDEN_CASE_SEGMENTS.has(lowerBase)) continue;
      if (filePath.toLowerCase().includes(`${path.sep}.fremion${path.sep}`)) continue;
      assertNoSymlinkOrHardlink(filePath, rootDir);
      const st = await fs.lstat(filePath);
      if (!st.isFile() || st.size > MAX_SCAN_FILE_BYTES) continue;
      const content = await fs.readFile(filePath, 'utf8');
      const isJson = path.extname(lowerBase) === '.json' || path.extname(lowerBase) === '.excalidraw';
      const result = replaceReferenceInText(content, oldRef, newRef, isJson);
      if (result.changed) {
        plan.push({ filePath, prevContent: content, content: result.content, count: result.count });
      }
    }
    return plan;
  }

  async _rollbackReferenceFiles(snapshots = []) {
    for (let i = snapshots.length - 1; i >= 0; i -= 1) {
      const snap = snapshots[i];
      await this._writeAtomic(snap.filePath, snap.prevContent).catch(() => {});
    }
  }

  async _rewriteReferencesUnlocked(rootDir, oldRef, newRef, outSnapshots = null) {
    const plan = await this._prevalidateScannableFilesUnlocked(rootDir, oldRef, newRef);
    const updatedFiles = [];
    let totalReplacements = 0;
    for (const item of plan) {
      await this._writeAtomic(item.filePath, item.content);
      if (Array.isArray(outSnapshots)) outSnapshots.push(item);
      updatedFiles.push({ file: toPosixRel(rootDir, item.filePath), count: item.count });
      totalReplacements += item.count;
    }
    return { updatedFiles, totalReplacements };
  }

  async relinkAsset(scope = {}, payload = {}) {
    const { rootDir, indexPath } = this._resolveScopeDir(scope);
    return this._enqueue(indexPath, async () => {
      const oldRef = assertCleanRelSubpath(payload.oldRef || '', 'oldRef');
      const newRef = assertCleanRelSubpath(payload.newRef || '', 'newRef');
      if (oldRef === newRef) throw makeError(400, 'oldRef and newRef must differ');
      const newLower = newRef.toLowerCase();
      const newBase = path.posix.basename(newLower);
      if (ENGINE_FILE_BASENAMES.has(newBase) || ENGINE_SIDECAR_RE.test(newBase)) {
        throw makeError(403, `Cannot relink to protected engine file "${newRef}"`);
      }
      const newExt = path.posix.extname(newLower);
      if (!EXT_TO_KIND_MIME[newExt]) {
        throw makeError(400, `Unsupported relink target extension "${newExt}"`);
      }
      if (newLower.startsWith('assets/')) {
        const shared = await this._loadSharedAssets();
        const found = shared.some((a) => a.relPath === newRef);
        if (!found) throw makeError(404, `Shared asset "${newRef}" not found in assets/manifest.json`);
      }
      const res = await this._rewriteReferencesUnlocked(rootDir, oldRef, newRef);
      const indexDoc = await this._readIndexUnlocked(indexPath);
      const oldId = `project:${oldRef}`;
      const newId = `project:${newRef}`;
      if (Object.hasOwn(indexDoc.entries, oldId)) {
        indexDoc.entries[newId] = indexDoc.entries[oldId];
        delete indexDoc.entries[oldId];
      }
      indexDoc.favorites = indexDoc.favorites.map((id) => (id === oldId ? newId : id));
      indexDoc.recentIds = indexDoc.recentIds.map((id) => (id === oldId ? newId : id));
      indexDoc.seq += 1;
      await this._writeAtomic(indexPath, indexDoc);
      return { seq: indexDoc.seq, oldRef, newRef, ...res };
    });
  }

  async renameAsset(scope = {}, payload = {}) {
    const { rootDir, mediaDir, indexPath } = this._resolveScopeDir(scope);
    return this._enqueue(indexPath, async () => {
      const relPath = assertCleanRelSubpath(payload.relPath || '', 'relPath');
      const oldExt = assertMutableMediaRelPath(relPath, { requireImportable: false });
      const newName = assertCleanRelName(payload.newName || '', 'newName');
      const newExt = path.extname(newName).toLowerCase();
      if (newExt !== oldExt) {
        throw makeError(400, `Cannot change asset extension from "${oldExt}" to "${newExt}"`);
      }
      const lowerNew = newName.toLowerCase();
      if (ENGINE_FILE_BASENAMES.has(lowerNew) || ENGINE_SIDECAR_RE.test(lowerNew)) {
        throw makeError(403, `Cannot rename asset to protected filename "${newName}"`);
      }
      assertNoSymlinkOrHardlink(mediaDir, rootDir);
      const realMediaDir = canonicalizePath(mediaDir);
      const oldFull = path.join(rootDir, relPath);
      assertNoSymlinkOrHardlink(oldFull, rootDir);
      const realOldFull = canonicalizePath(oldFull);
      if (!isStrictlyUnderDir(realOldFull, realMediaDir)) throw makeError(403, 'Source asset escapes media directory');
      if (!fsSync.existsSync(realOldFull)) throw makeError(404, `Asset "${relPath}" not found`);
      const newFull = path.join(path.dirname(realOldFull), newName);
      assertNoSymlinkOrHardlink(newFull, rootDir);
      const realNewFull = canonicalizePath(newFull);
      if (!isStrictlyUnderDir(realNewFull, realMediaDir)) throw makeError(403, 'Renamed asset escapes media directory');
      if (fsSync.existsSync(realNewFull)) throw makeError(409, `Target "${newName}" already exists`);
      const newRel = toPosixRel(rootDir, realNewFull);
      // Pre-validate all reference files before moving bytes on disk
      await this._prevalidateScannableFilesUnlocked(rootDir, relPath, newRel);
      const indexDoc = await this._readIndexUnlocked(indexPath);
      await this._renameWithRetry(realOldFull, realNewFull);
      const writtenSnapshots = [];
      let refs;
      try {
        refs = await this._rewriteReferencesUnlocked(rootDir, relPath, newRel, writtenSnapshots);
        const oldId = `project:${relPath}`;
        const newId = `project:${newRel}`;
        if (Object.hasOwn(indexDoc.entries, oldId)) {
          indexDoc.entries[newId] = indexDoc.entries[oldId];
          delete indexDoc.entries[oldId];
        }
        indexDoc.favorites = indexDoc.favorites.map((id) => (id === oldId ? newId : id));
        indexDoc.recentIds = indexDoc.recentIds.map((id) => (id === oldId ? newId : id));
        indexDoc.seq += 1;
        await this._writeAtomic(indexPath, indexDoc);
        return { seq: indexDoc.seq, oldRelPath: relPath, newRelPath: newRel, newId, ...refs };
      } catch (err) {
        await this._rollbackReferenceFiles(writtenSnapshots);
        await this._renameWithRetry(realNewFull, realOldFull).catch(() => {});
        throw err;
      }
    });
  }

  async moveAsset(scope = {}, payload = {}) {
    const { rootDir, mediaDir, indexPath } = this._resolveScopeDir(scope);
    return this._enqueue(indexPath, async () => {
      const relPath = assertCleanRelSubpath(payload.relPath || '', 'relPath');
      assertMutableMediaRelPath(relPath, { requireImportable: false });
      const targetFolder = typeof payload.targetFolder === 'string' && payload.targetFolder.trim()
        ? assertCleanRelSubpath(payload.targetFolder, 'targetFolder')
        : '';
      assertNoSymlinkOrHardlink(mediaDir, rootDir);
      const realMediaDir = canonicalizePath(mediaDir);
      const oldFull = path.join(rootDir, relPath);
      assertNoSymlinkOrHardlink(oldFull, rootDir);
      const realOldFull = canonicalizePath(oldFull);
      if (!isStrictlyUnderDir(realOldFull, realMediaDir)) throw makeError(403, 'Source asset escapes media directory');
      if (!fsSync.existsSync(realOldFull)) throw makeError(404, `Asset "${relPath}" not found`);
      const targetDir = targetFolder ? path.join(realMediaDir, targetFolder) : realMediaDir;
      assertNoSymlinkOrHardlink(targetDir, rootDir);
      const realTargetDirPre = canonicalizePath(targetDir);
      if (targetFolder && !isStrictlyUnderDir(realTargetDirPre, realMediaDir)) {
        throw makeError(403, 'Destination folder escapes media directory');
      }
      if (!isUnderDir(realTargetDirPre, realMediaDir)) {
        throw makeError(403, 'Destination folder escapes media directory');
      }
      await fs.mkdir(realTargetDirPre, { recursive: true });
      const realTargetDir = canonicalizePath(realTargetDirPre);
      const newFull = path.join(realTargetDir, path.basename(realOldFull));
      assertNoSymlinkOrHardlink(newFull, rootDir);
      const realNewFull = canonicalizePath(newFull);
      if (!isStrictlyUnderDir(realNewFull, realMediaDir)) throw makeError(403, 'Moved asset escapes media directory');
      if (fsSync.existsSync(realNewFull)) throw makeError(409, 'Destination asset already exists');
      const newRel = toPosixRel(rootDir, realNewFull);
      await this._prevalidateScannableFilesUnlocked(rootDir, relPath, newRel);
      const indexDoc = await this._readIndexUnlocked(indexPath);
      if (targetFolder && !indexDoc.folders.includes(targetFolder)) {
        if (indexDoc.folders.length >= MAX_INDEX_FOLDERS) throw makeError(400, `Maximum folder count (${MAX_INDEX_FOLDERS}) reached`);
        indexDoc.folders.push(targetFolder);
      }
      await this._renameWithRetry(realOldFull, realNewFull);
      const writtenSnapshots = [];
      try {
        const refs = await this._rewriteReferencesUnlocked(rootDir, relPath, newRel, writtenSnapshots);
        const oldId = `project:${relPath}`;
        const newId = `project:${newRel}`;
        indexDoc.entries[newId] = {
          ...(indexDoc.entries[oldId] || { collection: '', tags: [], notes: '' }),
          folder: targetFolder,
        };
        if (oldId !== newId) delete indexDoc.entries[oldId];
        indexDoc.favorites = indexDoc.favorites.map((id) => (id === oldId ? newId : id));
        indexDoc.recentIds = indexDoc.recentIds.map((id) => (id === oldId ? newId : id));
        indexDoc.seq += 1;
        await this._writeAtomic(indexPath, indexDoc);
        return { seq: indexDoc.seq, oldRelPath: relPath, newRelPath: newRel, newId, folder: targetFolder, ...refs };
      } catch (err) {
        await this._rollbackReferenceFiles(writtenSnapshots);
        await this._renameWithRetry(realNewFull, realOldFull).catch(() => {});
        throw err;
      }
    });
  }

  async deleteAsset(scope = {}, payload = {}) {
    const { rootDir, mediaDir, indexPath } = this._resolveScopeDir(scope);
    return this._enqueue(indexPath, async () => {
      const relPath = assertCleanRelSubpath(payload.relPath || '', 'relPath');
      assertMutableMediaRelPath(relPath, { requireImportable: false });
      assertNoSymlinkOrHardlink(mediaDir, rootDir);
      const realMediaDir = canonicalizePath(mediaDir);
      const full = path.join(rootDir, relPath);
      assertNoSymlinkOrHardlink(full, rootDir);
      const realFull = canonicalizePath(full);
      if (!isStrictlyUnderDir(realFull, realMediaDir)) throw makeError(403, 'Delete target escapes media directory');
      if (!fsSync.existsSync(realFull)) throw makeError(404, `Asset "${relPath}" not found`);

      const { refsByPath } = await this._scanUsageUnlocked(rootDir);
      const refs = refsByPath.get(relPath) || [];
      if (refs.length > 0 && payload.force !== true) {
        const err = makeError(409, `Asset "${relPath}" is currently referenced by ${refs.length} place(s); pass force: true to delete.`);
        err.refs = refs;
        throw err;
      }

      await fs.unlink(realFull);
      const indexDoc = await this._readIndexUnlocked(indexPath);
      const id = `project:${relPath}`;
      delete indexDoc.entries[id];
      indexDoc.favorites = indexDoc.favorites.filter((f) => f !== id);
      indexDoc.recentIds = indexDoc.recentIds.filter((r) => r !== id);
      indexDoc.seq += 1;
      await this._writeAtomic(indexPath, indexDoc);
      return { seq: indexDoc.seq, deleted: true, relPath, id, brokenRefs: refs.length };
    });
  }
}

export default AssetIndexStore;

/**
 * Node-Only Asset Manifest Generator, SHA-256 Disk Verifier & Vietnamese Font Coverage Checker
 * (W5-M4 Track 4A — intentionally outside src/index.js static graph)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { validateAssetManifest } from '../core/asset-registry.js';
import { isTopoJson, decodeTopoJson } from '../primitives/geo-topo.js';

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

const MIME_MAP = Object.freeze({
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.geojson': 'application/geo+json',
  '.topojson': 'application/topo+json',
  '.json': 'application/json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
});

// All 134 non-ASCII Vietnamese NFC letters (lower + upper) + ASCII base vowels + Vietnamese Dong sign (U+20AB)
export const VIETNAMESE_NFC_CHARS = (
  'aáàảãạăắằẳẵặâấầẩẫậ'
  + 'eéèẻẽẹêếềểễệ'
  + 'iíìỉĩị'
  + 'oóòỏõọôốồổỗộơớờởỡợ'
  + 'uúùủũụưứừửữự'
  + 'yýỳỷỹỵ'
  + 'đ'
  + 'AÁÀẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬ'
  + 'EÉÈẺẼẸÊẾỀỂỄỆ'
  + 'IÍÌỈĨỊ'
  + 'OÓÒỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢ'
  + 'UÚÙỦŨỤƯỨỪỬỮỰ'
  + 'YÝỲỶỸỴ'
  + 'Đ'
  + '₫'
).normalize('NFC');

export const BUNDLED_EDITORIAL_FONT_FAMILIES = Object.freeze([
  'Be Vietnam Pro',
  'Inter',
  'JetBrains Mono',
  'Newsreader',
  'Playpen Sans',
]);

const ICON_TAG_MAP = Object.freeze({
  // Editorial & Documentary
  quote: ['editorial', 'documentary', 'citation'],
  'book-open': ['editorial', 'documentary', 'literature'],
  scroll: ['editorial', 'history', 'manuscript'],
  newspaper: ['editorial', 'documentary', 'press'],
  bookmark: ['editorial', 'reference'],
  archive: ['editorial', 'history', 'storage'],
  feather: ['editorial', 'writing'],
  award: ['editorial', 'achievement'],
  calendar: ['editorial', 'time', 'history'],
  clock: ['editorial', 'time'],
  hourglass: ['editorial', 'time', 'history'],
  eye: ['editorial', 'observation'],
  // Math & Geometry
  sigma: ['math', 'calculus', 'summation'],
  integral: ['math', 'calculus'],
  infinity: ['math', 'limit'],
  'function-fx': ['math', 'algebra', 'calculus'],
  angle: ['math', 'geometry'],
  'compass-tool': ['math', 'geometry', 'drafting'],
  triangle: ['math', 'geometry'],
  cube: ['math', 'geometry', '3d'],
  sphere: ['math', 'geometry', '3d'],
  grid: ['math', 'coordinates'],
  'axis-xy': ['math', 'coordinates', 'plot'],
  delta: ['math', 'calculus', 'difference'],
  // Physics & Chemistry
  atom: ['physics', 'chemistry', 'quantum'],
  wave: ['physics', 'optics', 'acoustics'],
  magnet: ['physics', 'electromagnetism'],
  prism: ['physics', 'optics'],
  pendulum: ['physics', 'mechanics'],
  beaker: ['chemistry', 'experiment'],
  molecule: ['chemistry', 'biology'],
  bolt: ['physics', 'energy'],
  thermometer: ['physics', 'thermodynamics'],
  orbit: ['physics', 'astronomy'],
  lens: ['physics', 'optics'],
  scale: ['physics', 'measurement'],
  // CS, Systems & AI
  cpu: ['cs', 'hardware', 'systems'],
  database: ['cs', 'storage', 'systems'],
  network: ['cs', 'systems', 'graph'],
  server: ['cs', 'infrastructure', 'systems'],
  terminal: ['cs', 'cli', 'code'],
  'code-brackets': ['cs', 'code'],
  'git-branch': ['cs', 'vcs', 'graph'],
  lock: ['cs', 'security'],
  layers: ['cs', 'architecture', 'ai'],
  'neural-net': ['cs', 'ai', 'ml'],
  packet: ['cs', 'networking'],
  bug: ['cs', 'debugging'],
  // Finance & Cartography
  candlestick: ['finance', 'markets'],
  'trending-up': ['finance', 'analytics'],
  'trending-down': ['finance', 'analytics'],
  coins: ['finance', 'currency'],
  bank: ['finance', 'economics'],
  'balance-scale': ['finance', 'law', 'equilibrium'],
  compass: ['cartography', 'navigation', 'history'],
  globe: ['cartography', 'geography'],
  'map-pin': ['cartography', 'location'],
  route: ['cartography', 'navigation'],
  flag: ['cartography', 'milestone'],
  landmark: ['cartography', 'history'],
  // Media, Sound & Direction
  play: ['media', 'playback'],
  pause: ['media', 'playback'],
  'volume-high': ['media', 'audio'],
  waveform: ['media', 'audio', 'sound'],
  mic: ['media', 'voiceover'],
  headphones: ['media', 'audio'],
  camera: ['media', 'cinema'],
  aperture: ['media', 'optics', 'cinema'],
  target: ['direction', 'focus'],
  sparkles: ['direction', 'emphasis'],
  'alert-triangle': ['direction', 'warning'],
  'check-circle': ['direction', 'verified'],
});

function toPosix(p) {
  return p.replace(/\\/g, '/');
}

function parsePngHeaderDims(buf) {
  if (!buf || buf.length < 24) return null;
  if (
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47
    || buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
  ) {
    return null;
  }
  if (buf[12] !== 0x49 || buf[13] !== 0x48 || buf[14] !== 0x44 || buf[15] !== 0x52) {
    return null;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width > 0 && height > 0) return { width, height };
  return null;
}

function parseSvgMetadata(svgText) {
  const vbMatch = svgText.match(/\bviewBox\s*=\s*(['"])(.*?)\1/i);
  const swMatch = svgText.match(/\bstroke-width\s*=\s*(['"])(.*?)\1/i);
  const wMatch = svgText.match(/\bwidth\s*=\s*(['"])(\d+(?:\.\d+)?)\1/i);
  const hMatch = svgText.match(/\bheight\s*=\s*(['"])(\d+(?:\.\d+)?)\1/i);
  const viewBox = vbMatch ? vbMatch[2].trim() : null;
  const strokeWidth = swMatch ? Number(swMatch[2]) : null;
  let width = wMatch ? Number(wMatch[2]) : null;
  let height = hMatch ? Number(hMatch[2]) : null;
  if ((!width || !height) && viewBox) {
    const parts = viewBox.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      width = width || parts[2];
      height = height || parts[3];
    }
  }
  return {
    viewBox,
    strokeWidth: Number.isFinite(strokeWidth) ? strokeWidth : null,
    width: Number.isFinite(width) ? width : null,
    height: Number.isFinite(height) ? height : null,
  };
}

async function walkFilesRecursive(dirPath) {
  const results = [];
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return results;
    throw err;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = await walkFilesRecursive(full);
      results.push(...sub);
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

export async function computeFileSha256(filePath) {
  const buf = await fs.readFile(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { sha256, bytes: buf.byteLength, buffer: buf };
}

function classifyCategory(relAssetPath) {
  const parts = relAssetPath.split('/');
  const top = parts[1];
  if (top === 'fonts') return 'font';
  if (top === 'icons') return 'icon';
  if (top === 'archival') return 'archival';
  if (top === 'maps') return 'map';
  if (top === 'sfx') return 'sfx';
  if (top === 'katex') return 'katex';
  if (top === 'poses') return 'pose';
  if (top === 'actions') return 'action';
  return null;
}

function buildAssetId(category, relAssetPath) {
  const posix = toPosix(relAssetPath);
  if (category === 'icon') {
    const base = path.posix.basename(posix, path.posix.extname(posix));
    return `icon/${base}`;
  }
  if (category === 'archival') {
    const ext = path.posix.extname(posix);
    const stem = path.posix.basename(posix, ext);
    return ext === '.svg' && stem === 'archival-plate' ? `archival/${stem}-svg` : `archival/${stem}`;
  }
  if (category === 'map') {
    const stem = path.posix.basename(posix, path.posix.extname(posix));
    return `map/${stem}`;
  }
  if (category === 'sfx') {
    const stem = path.posix.basename(posix, path.posix.extname(posix));
    return `sfx/${stem}`;
  }
  if (category === 'font') {
    const under = posix.replace(/^assets\/fonts\//, '');
    if (under === 'fonts.css') return 'font/fonts.css';
    const stem = path.posix.basename(under, path.posix.extname(under));
    return `font/${stem}`;
  }
  if (category === 'katex') {
    const under = posix.replace(/^assets\/katex\//, '');
    return `katex/${under}`;
  }
  if (category === 'pose') {
    const stem = path.posix.basename(posix, path.posix.extname(posix));
    return `pose/${stem}`;
  }
  if (category === 'action') {
    const stem = path.posix.basename(posix, path.posix.extname(posix));
    return `action/${stem}`;
  }
  return posix;
}

export async function generateAssetManifest(repoRoot = DEFAULT_REPO_ROOT, opts = {}) {
  const absRoot = path.resolve(repoRoot);
  const assetsRoot = path.join(absRoot, 'assets');
  const files = await walkFilesRecursive(assetsRoot);

  const entries = [];
  for (const fullPath of files) {
    const relFromRoot = toPosix(path.relative(absRoot, fullPath)).normalize('NFC');
    if (relFromRoot === 'assets/manifest.json') continue;

    const category = classifyCategory(relFromRoot);
    if (!category) continue;

    const ext = path.posix.extname(relFromRoot).toLowerCase();
    const mimeType = MIME_MAP[ext] ?? 'application/octet-stream';
    const id = buildAssetId(category, relFromRoot).normalize('NFC');
    const { sha256, bytes, buffer } = await computeFileSha256(fullPath);

    const entry = {
      id,
      path: relFromRoot,
      category,
      mimeType,
      sha256,
      bytes,
    };

    if (category === 'icon' && ext === '.svg') {
      const svgText = buffer.toString('utf8');
      const meta = parseSvgMetadata(svgText);
      entry.license = 'MIT';
      const stem = path.posix.basename(relFromRoot, '.svg');
      entry.tags = ICON_TAG_MAP[stem] ?? ['editorial'];
      if (meta.viewBox) entry.viewBox = meta.viewBox;
      if (meta.strokeWidth !== null) entry.strokeWidth = meta.strokeWidth;
    } else if (category === 'archival') {
      entry.license = 'MIT';
      if (ext === '.png') {
        const dims = parsePngHeaderDims(buffer);
        if (dims) {
          entry.width = dims.width;
          entry.height = dims.height;
        }
      } else if (ext === '.svg') {
        const meta = parseSvgMetadata(buffer.toString('utf8'));
        if (meta.width) entry.width = meta.width;
        if (meta.height) entry.height = meta.height;
      }
    } else if (category === 'font') {
      entry.license = 'OFL-1.1';
    } else if (category === 'map') {
      entry.license = 'MIT';
      if (ext === '.topojson' || ext === '.geojson' || ext === '.json') {
        try {
          const parsed = JSON.parse(buffer.toString('utf8'));
          if (typeof parsed?.license === 'string' && parsed.license.trim()) {
            entry.license = parsed.license.trim().normalize('NFC');
          }
          if (typeof parsed?.source === 'string' && parsed.source.trim()) {
            entry.source = parsed.source.trim().normalize('NFC');
          }
          if (isTopoJson(parsed)) {
            const decoded = decodeTopoJson(parsed);
            entry.featureCount = decoded.features.length;
          } else if (Array.isArray(parsed?.features)) {
            entry.featureCount = parsed.features.length;
          }
        } catch {
          // leave without featureCount if non-standard
        }
      }
    } else if (category === 'katex') {
      entry.license = 'MIT';
    } else if (category === 'sfx') {
      entry.license = 'MIT';
    } else if (category === 'pose') {
      entry.license = 'MIT';
      if (ext === '.json') {
        try {
          const parsed = JSON.parse(buffer.toString('utf8'));
          if (typeof parsed?.license === 'string' && parsed.license.trim()) {
            entry.license = parsed.license.trim().normalize('NFC');
          }
          if (typeof parsed?.name === 'string' && parsed.name.trim()) {
            entry.name = parsed.name.trim().normalize('NFC');
          }
          if (typeof parsed?.category === 'string' && parsed.category.trim()) {
            entry.poseCategory = parsed.category.trim().normalize('NFC');
          }
          if (Array.isArray(parsed?.tags)) {
            entry.tags = parsed.tags.map((t) => String(t).normalize('NFC'));
          }
        } catch {
          // leave minimal metadata if JSON invalid
        }
      }
    } else if (category === 'action') {
      entry.license = 'MIT';
      if (ext === '.json') {
        try {
          const parsed = JSON.parse(buffer.toString('utf8'));
          if (typeof parsed?.license === 'string' && parsed.license.trim()) {
            entry.license = parsed.license.trim().normalize('NFC');
          }
          if (typeof parsed?.name === 'string' && parsed.name.trim()) {
            entry.name = parsed.name.trim().normalize('NFC');
          }
          if (typeof parsed?.category === 'string' && parsed.category.trim()) {
            entry.actionCategory = parsed.category.trim().normalize('NFC');
          }
          if (Array.isArray(parsed?.tags)) {
            entry.tags = parsed.tags.map((t) => String(t).normalize('NFC'));
          }
          if (typeof parsed?.defaultFps === 'number' && Number.isFinite(parsed.defaultFps)) {
            entry.defaultFps = parsed.defaultFps;
          }
          if (typeof parsed?.durationSec === 'number' && Number.isFinite(parsed.durationSec)) {
            entry.durationSec = parsed.durationSec;
          }
        } catch {
          // leave minimal metadata if JSON invalid
        }
      }
    }

    entries.push(entry);
  }

  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const manifest = validateAssetManifest({
    version: 1,
    generatedBy: 'fremion-manifest-v1',
    assets: entries,
  });

  if (opts.write === true) {
    const outPath = path.join(assetsRoot, 'manifest.json');
    await fs.writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  return manifest;
}

export async function verifyAssetManifestDisk(repoRoot = DEFAULT_REPO_ROOT, opts = {}) {
  const absRoot = path.resolve(repoRoot);
  const manifestRel = opts.manifestPath ?? 'assets/manifest.json';
  const manifestFull = path.isAbsolute(manifestRel) ? manifestRel : path.join(absRoot, manifestRel);

  const rawText = await fs.readFile(manifestFull, 'utf8');
  const manifest = validateAssetManifest(JSON.parse(rawText));

  const missing = [];
  const mismatched = [];
  const manifestPathSet = new Set();

  for (const entry of manifest.assets) {
    manifestPathSet.add(entry.path);
    const full = path.join(absRoot, entry.path);
    let stat;
    try {
      stat = await fs.stat(full);
    } catch {
      missing.push({ id: entry.id, path: entry.path });
      continue;
    }
    if (!stat.isFile()) {
      missing.push({ id: entry.id, path: entry.path });
      continue;
    }

    const { sha256, bytes } = await computeFileSha256(full);
    if (bytes !== entry.bytes || sha256 !== entry.sha256) {
      mismatched.push({
        id: entry.id,
        path: entry.path,
        expectedBytes: entry.bytes,
        actualBytes: bytes,
        expectedSha256: entry.sha256,
        actualSha256: sha256,
      });
    }
  }

  const assetsRoot = path.join(absRoot, 'assets');
  const diskFiles = await walkFilesRecursive(assetsRoot);
  const extra = [];
  for (const full of diskFiles) {
    const rel = toPosix(path.relative(absRoot, full)).normalize('NFC');
    if (rel === 'assets/manifest.json') continue;
    const cat = classifyCategory(rel);
    if (!cat) continue;
    if (!manifestPathSet.has(rel)) {
      extra.push(rel);
    }
  }

  return {
    valid: missing.length === 0 && mismatched.length === 0 && extra.length === 0,
    checked: manifest.assets.length,
    missing,
    mismatched,
    extra,
  };
}

const WOFF2_KNOWN_TAGS = Object.freeze([
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep',
  'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE',
  'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt',
  'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar',
  'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
]);

function readUIntBase128(buf, startOff) {
  let accum = 0;
  let off = startOff;
  for (let i = 0; i < 5; i++) {
    if (off >= buf.length) throw new Error('Truncated WOFF2 UIntBase128');
    const b = buf[off++];
    if (i === 0 && b === 0x80) throw new Error('Invalid WOFF2 UIntBase128 leading zero');
    if (accum & 0xfe000000) throw new Error('WOFF2 UIntBase128 overflow');
    accum = (accum << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) return { val: accum, off };
  }
  throw new Error('Malformed WOFF2 UIntBase128');
}

export function parseWoff2CmapCodepoints(buf) {
  if (!Buffer.isBuffer(buf) && !(buf instanceof Uint8Array)) {
    throw new TypeError('parseWoff2CmapCodepoints requires a Buffer or Uint8Array');
  }
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 48) throw new Error('WOFF2 file shorter than 48-byte header');
  const magic = b.subarray(0, 4).toString('ascii');
  if (magic !== 'wOF2') throw new Error(`Invalid WOFF2 magic "${magic}"`);
  const flavor = b.readUInt32BE(4);
  const validFlavor = flavor === 0x00010000 || flavor === 0x4f54544f || flavor === 0x74746366;
  if (!validFlavor) throw new Error(`Invalid WOFF2 flavor 0x${flavor.toString(16)}`);
  const declaredLen = b.readUInt32BE(8);
  const numTables = b.readUInt16BE(12);
  const totalSfntSize = b.readUInt32BE(16);
  const totalCompressedSize = b.readUInt32BE(20);
  if (numTables === 0 || declaredLen !== b.length || totalSfntSize < 12 + numTables * 16) {
    throw new Error(`Invalid WOFF2 header (len=${b.length}, declared=${declaredLen}, numTables=${numTables})`);
  }

  let off = 48;
  const tables = [];
  let streamOff = 0;
  for (let i = 0; i < numTables; i++) {
    if (off >= b.length) throw new Error('Truncated WOFF2 table directory');
    const flags = b[off++];
    const tagIdx = flags & 0x3f;
    const xformVer = (flags >> 6) & 0x03;
    let tag;
    if (tagIdx === 63) {
      if (off + 4 > b.length) throw new Error('Truncated WOFF2 custom table tag');
      tag = b.subarray(off, off + 4).toString('ascii');
      off += 4;
    } else {
      tag = WOFF2_KNOWN_TAGS[tagIdx];
      if (!tag) throw new Error(`Unknown WOFF2 table index ${tagIdx}`);
    }
    const r1 = readUIntBase128(b, off);
    off = r1.off;
    const origLen = r1.val;
    let compLen = origLen;
    const hasTransform = (tag === 'glyf' || tag === 'loca') ? (xformVer !== 3) : (xformVer !== 0);
    if (hasTransform) {
      const r2 = readUIntBase128(b, off);
      off = r2.off;
      compLen = r2.val;
    }
    tables.push({ tag, origLen, compLen, streamOff });
    streamOff += compLen;
  }

  if (off + totalCompressedSize > b.length) {
    throw new Error('Truncated WOFF2 compressed table stream');
  }
  const rawTables = zlib.brotliDecompressSync(b.subarray(off, off + totalCompressedSize));
  const cmapEntry = tables.find((t) => t.tag === 'cmap');
  if (!cmapEntry || cmapEntry.streamOff + cmapEntry.origLen > rawTables.length) {
    throw new Error('WOFF2 font missing OpenType cmap table');
  }

  const cmap = rawTables.subarray(cmapEntry.streamOff, cmapEntry.streamOff + cmapEntry.origLen);
  if (cmap.length < 4) throw new Error('Truncated OpenType cmap header');
  const numSubtables = cmap.readUInt16BE(2);
  const codepoints = new Set();

  for (let i = 0; i < numSubtables; i++) {
    const recOff = 4 + i * 8;
    if (recOff + 8 > cmap.length) break;
    const subOff = cmap.readUInt32BE(recOff + 4);
    if (subOff + 2 > cmap.length) continue;
    const format = cmap.readUInt16BE(subOff);

    if (format === 0 && subOff + 262 <= cmap.length) {
      for (let c = 0; c < 256; c++) {
        if (cmap[subOff + 6 + c] !== 0) codepoints.add(c);
      }
    } else if (format === 4 && subOff + 14 <= cmap.length) {
      const segCount = cmap.readUInt16BE(subOff + 6) >> 1;
      const endCodesOff = subOff + 14;
      const startCodesOff = endCodesOff + segCount * 2 + 2;
      const idDeltaOff = startCodesOff + segCount * 2;
      const idRangeOff = idDeltaOff + segCount * 2;
      if (idRangeOff + segCount * 2 > cmap.length) continue;

      for (let s = 0; s < segCount; s++) {
        const endC = cmap.readUInt16BE(endCodesOff + s * 2);
        const startC = cmap.readUInt16BE(startCodesOff + s * 2);
        if (startC === 0xffff && endC === 0xffff) continue;
        const delta = cmap.readInt16BE(idDeltaOff + s * 2);
        const rangeOffset = cmap.readUInt16BE(idRangeOff + s * 2);
        for (let c = startC; c <= endC; c++) {
          let gid = 0;
          if (rangeOffset === 0) {
            gid = (c + delta) & 0xffff;
          } else {
            const gOff = idRangeOff + s * 2 + rangeOffset + (c - startC) * 2;
            if (gOff + 2 <= cmap.length) {
              const gVal = cmap.readUInt16BE(gOff);
              if (gVal !== 0) gid = (gVal + delta) & 0xffff;
            }
          }
          if (gid !== 0) codepoints.add(c);
        }
      }
    } else if (format === 6 && subOff + 10 <= cmap.length) {
      const firstCode = cmap.readUInt16BE(subOff + 6);
      const entryCount = cmap.readUInt16BE(subOff + 8);
      for (let k = 0; k < entryCount; k++) {
        const gOff = subOff + 10 + k * 2;
        if (gOff + 2 <= cmap.length && cmap.readUInt16BE(gOff) !== 0) {
          codepoints.add(firstCode + k);
        }
      }
    } else if (format === 12 && subOff + 16 <= cmap.length) {
      const numGroups = cmap.readUInt32BE(subOff + 12);
      for (let g = 0; g < numGroups; g++) {
        const gOff = subOff + 16 + g * 12;
        if (gOff + 12 > cmap.length) break;
        const startC = cmap.readUInt32BE(gOff);
        const endC = cmap.readUInt32BE(gOff + 4);
        for (let c = startC; c <= endC; c++) codepoints.add(c);
      }
    }
  }

  return codepoints;
}

function parseUnicodeRangeSpec(rangeStr) {
  const ranges = [];
  for (const part of String(rangeStr ?? '').split(',')) {
    const token = part.trim();
    if (!token) continue;
    const wildcard = token.match(/^U\+([0-9a-fA-F?]+)$/i);
    if (wildcard && wildcard[1].includes('?')) {
      const start = Number.parseInt(wildcard[1].replace(/\?/g, '0'), 16);
      const end = Number.parseInt(wildcard[1].replace(/\?/g, 'f'), 16);
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        ranges.push([start, end]);
      }
      continue;
    }
    const m = token.match(/^U\+([0-9a-fA-F]+)(?:-([0-9a-fA-F]+))?$/i);
    if (!m) continue;
    const start = Number.parseInt(m[1], 16);
    const end = m[2] ? Number.parseInt(m[2], 16) : start;
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      ranges.push([start, end]);
    }
  }
  return ranges;
}

export async function verifyFontVietnameseNfcCoverage(
  fontCssPath = path.join(DEFAULT_REPO_ROOT, 'assets', 'fonts', 'fonts.css'),
  woff2Dir = path.dirname(fontCssPath),
  opts = {},
) {
  const css = await fs.readFile(fontCssPath, 'utf8');
  const hasGeorgia = /georgia/i.test(css);
  const hasRemoteUrl = /(?:https?|wss?|ftp):\/\//i.test(css);

  const requiredFamilies = Array.isArray(opts.families) && opts.families.length > 0
    ? opts.families
    : BUNDLED_EDITORIAL_FONT_FAMILIES;

  const faceRe = /@font-face\s*\{([\s\S]*?)\}/gi;
  const familyFaces = new Map();
  const invalidFiles = [];
  const fileCmapCache = new Map();

  let m;
  while ((m = faceRe.exec(css)) !== null) {
    const body = m[1];
    const famMatch = body.match(/font-family\s*:\s*['"]?([^'";]+)['"]?/i);
    const srcMatch = body.match(/src\s*:\s*url\(([^)]+)\)/i);
    const urMatch = body.match(/unicode-range\s*:\s*([^;]+)/i);
    if (!famMatch || !srcMatch || !urMatch) continue;

    const family = famMatch[1].trim();
    const relUrl = srcMatch[1].replace(/['"]/g, '').trim();
    const fullWoff2 = path.resolve(woff2Dir, relUrl);

    if (!fileCmapCache.has(fullWoff2)) {
      try {
        const buf = await fs.readFile(fullWoff2);
        const cmap = parseWoff2CmapCodepoints(buf);
        if (cmap.size === 0) {
          invalidFiles.push({ path: relUrl, reason: 'WOFF2 cmap table contains 0 codepoints' });
          fileCmapCache.set(fullWoff2, null);
        } else {
          fileCmapCache.set(fullWoff2, cmap);
        }
      } catch (err) {
        invalidFiles.push({ path: relUrl, reason: err?.message ?? 'missing or invalid WOFF2 file' });
        fileCmapCache.set(fullWoff2, null);
      }
    }

    const cmap = fileCmapCache.get(fullWoff2);
    if (cmap) {
      const parsedRanges = parseUnicodeRangeSpec(urMatch[1]);
      if (!familyFaces.has(family)) familyFaces.set(family, []);
      familyFaces.get(family).push({ ranges: parsedRanges, cmap });
    }
  }

  const requiredChars = Array.from(VIETNAMESE_NFC_CHARS);
  const missingByFamily = {};
  const missingCmapByFamily = {};

  for (const fam of requiredFamilies) {
    const faces = familyFaces.get(fam) ?? [];
    const missingRangeOrBoth = [];
    const missingCmap = [];
    for (const ch of requiredChars) {
      const cp = ch.codePointAt(0);
      const hasInAnyCmap = faces.some((f) => f.cmap.has(cp));
      if (!hasInAnyCmap) {
        missingCmap.push({ char: ch, codePoint: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}` });
      }
      const covered = faces.some(
        (f) => f.cmap.has(cp) && f.ranges.some(([lo, hi]) => cp >= lo && cp <= hi),
      );
      if (!covered) {
        missingRangeOrBoth.push({ char: ch, codePoint: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}` });
      }
    }
    if (missingRangeOrBoth.length > 0) {
      missingByFamily[fam] = missingRangeOrBoth;
    }
    if (missingCmap.length > 0) {
      missingCmapByFamily[fam] = missingCmap;
    }
  }

  const errors = [];
  if (hasGeorgia) errors.push('fonts.css contains banned Georgia reference');
  if (hasRemoteUrl) errors.push('fonts.css contains remote network URL');
  for (const bad of invalidFiles) {
    errors.push(`Invalid WOFF2 ${bad.path}: ${bad.reason}`);
  }
  for (const [fam, list] of Object.entries(missingCmapByFamily)) {
    errors.push(`Font family "${fam}" WOFF2 cmap missing ${list.length} Vietnamese NFC codepoints (first: ${list[0].char} ${list[0].codePoint})`);
  }
  for (const [fam, list] of Object.entries(missingByFamily)) {
    if (missingCmapByFamily[fam]) continue;
    errors.push(`Font family "${fam}" unicode-range/cmap mismatch for ${list.length} Vietnamese NFC codepoints (first: ${list[0].char} ${list[0].codePoint})`);
  }

  return {
    valid: errors.length === 0,
    familiesChecked: [...requiredFamilies],
    woff2Count: fileCmapCache.size,
    codepointsChecked: requiredChars.length,
    missingByFamily,
    missingCmapByFamily,
    invalidFiles,
    hasGeorgia,
    hasRemoteUrl,
    errors,
  };
}

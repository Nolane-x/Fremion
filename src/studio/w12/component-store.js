/**
 * Fremion Studio — Wave 12 System 9: Reusable Components & Templates Store (`W12-M5`, `ADR-059`)
 *
 * Schema: `'fremion.components/v1'`
 * Scopes:
 * - `'builtin'`  — 8 editorial Obsidian starter presets (read-only)
 * - `'project'`  — `<projectDir>/components.json` (or `<sceneDir>/components.json`)
 * - `'personal'` — `<workspaceRoot>/.fremion-library/components.json`
 *
 * Supports:
 * - Versioned component CRUD & variants
 * - Master <-> Instance tracking (`meta.componentRef = { componentId, version, variantId, localOverrides }`)
 * - Safe master update propagation strictly preserving every instance's `localOverrides`
 * - Detach instance
 * - Dependency & compatibility check (assets + design-system styles)
 * - Deterministic monotonic seq, prototype-safe parsing, containment checks
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

import { canonicalizePath } from '../board-store.js';
import { CONTENT_NODE_KINDS, assertSafeFontFamily, validateContentSidecar } from '../content-sidecar.js';
import { parseSafeJson } from './project-store.js';

export const COMPONENTS_SCHEMA = 'fremion.components/v1';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json']);
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\s*\.|\s*$)/i;
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const MAX_COMPONENTS_BYTES = 4 * 1024 * 1024;
const ALLOWED_SCOPES = new Set(['builtin', 'project', 'personal']);
const ALLOWED_NODE_KINDS = new Set(CONTENT_NODE_KINDS);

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

function cloneSafe(val) {
  if (Array.isArray(val)) return val.map(cloneSafe);
  if (isPlainObject(val)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = cloneSafe(v);
    }
    return out;
  }
  return val;
}

function normalizeKey(p) {
  const abs = path.resolve(p);
  return (process.platform === 'win32' || process.platform === 'darwin') ? abs.toLowerCase() : abs;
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

function assertSafeProjectId(rawProjectId) {
  if (typeof rawProjectId !== 'string') throw makeError(400, 'projectId must be a string');
  const nfcRaw = nfc(rawProjectId);
  if (!nfcRaw || nfcRaw !== nfcRaw.trim() || nfcRaw.endsWith('.') || nfcRaw.endsWith(' ')) {
    throw makeError(400, 'projectId must not have leading/trailing spaces or trailing dot');
  }
  const projectId = nfcRaw;
  if (projectId === '.' || projectId === '..') {
    throw makeError(403, 'Invalid projectId');
  }
  if (projectId.includes('/') || projectId.includes('\\') || projectId.includes('\0')) {
    throw makeError(403, 'Invalid projectId');
  }
  if (/[<>:"|?*\x00-\x1f]/.test(projectId)) {
    throw makeError(400, `Illegal characters in projectId "${projectId}"`);
  }
  if (WINDOWS_RESERVED_RE.test(projectId) || FORBIDDEN_CASE_SEGMENTS.has(projectId.toLowerCase())) {
    throw makeError(403, 'Forbidden projectId');
  }
  return projectId;
}

function validateSpecWithContentSchema(spec, label, { allowPartialOverrides = null } = {}) {
  if (!isPlainObject(spec)) throw makeError(400, `${label} must be an object`);
  const kind = nfc(spec.kind).trim();
  if (!ALLOWED_NODE_KINDS.has(kind)) {
    throw makeError(400, `Unknown node kind "${kind}" in ${label}`);
  }
  if (spec.fontFamily !== undefined) {
    assertSafeFontFamily(spec.fontFamily, `${label}.fontFamily`);
  }
  if (allowPartialOverrides !== null) {
    for (const [k, v] of Object.entries(allowPartialOverrides)) {
      if (FORBIDDEN_KEYS.has(k)) throw makeError(400, `Forbidden override key "${k}" in ${label}`);
      if (k === 'fontFamily' && v !== undefined) {
        assertSafeFontFamily(v, `${label}.fontFamily`);
      }
    }
  }
  const probe = cloneSafe(spec);
  probe.id = '__cmp_validate__';
  delete probe.meta;
  validateContentSidecar({ version: 1, addedNodes: [probe] });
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
      throw makeError(403, `Symlinks are forbidden for component store path: ${path.basename(segPath)}`);
    }
    if (i === chain.length - 1 && st.isFile() && st.nlink > 1) {
      throw makeError(403, `Hardlinks are forbidden for component store file: ${path.basename(segPath)}`);
    }
  }
}

function validateRawSegments(rawPath, label = 'path') {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw makeError(400, `Invalid ${label}`);
  }
  if (/^[a-zA-Z]:(?![\\/])/.test(rawPath)) throw makeError(403, `Forbidden drive-relative ${label}`);
  if (/%2e%2e|%00/i.test(rawPath)) throw makeError(403, `Forbidden encoded traversal in ${label}`);
  const stripped = rawPath.replace(/^[a-zA-Z]:[\\/]/, '').replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '');
  for (const seg of stripped.split(/[\\/]+/)) {
    if (!seg) continue;
    if (seg === '..') throw makeError(403, `Forbidden traversal in ${label}`);
    if (seg.includes(':')) throw makeError(403, `Forbidden NTFS ADS in ${label}`);
    if (WINDOWS_RESERVED_RE.test(seg)) throw makeError(403, `Forbidden reserved filename "${seg}"`);
    if (FORBIDDEN_CASE_SEGMENTS.has(seg.toLowerCase())) throw makeError(403, `Forbidden protected segment "${seg}"`);
  }
}

function assertCleanId(raw, label = 'id') {
  const s = nfc(raw).trim();
  if (!SAFE_ID_RE.test(s)) throw makeError(400, `Invalid ${label} "${s}"`);
  if (FORBIDDEN_KEYS.has(s)) throw makeError(400, `Forbidden ${label} "${s}"`);
  return s;
}

export const BUILTIN_COMPONENTS = Object.freeze([
  Object.freeze({
    id: 'editorial_title',
    name: 'Tiêu đề Biên tập',
    category: 'title',
    scope: 'builtin',
    version: 1,
    tags: ['title', 'obsidian', 'opener'],
    description: 'Obsidian editorial hero title with amber hairline accent.',
    thumbnailKind: 'title',
    rootSpec: {
      kind: 'text',
      text: 'Định lý Cốt lõi',
      fontSize: 64,
      fontFamily: 'Be Vietnam Pro',
      color: '#F5F5F7',
      align: 'center',
      x: 0,
      y: -40,
      enterAt: 0,
    },
    overridableProps: ['text', 'color', 'fontSize', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'default', name: 'Mặc định (Trắng)', propOverrides: { color: '#F5F5F7', fontSize: 64 } },
      { id: 'amber', name: 'Điểm nhấn Vàng', propOverrides: { color: '#EAB308', fontSize: 68 } },
    ],
    dependencies: { assets: [], styles: ['display'] },
  }),
  Object.freeze({
    id: 'lower_third',
    name: 'Lower Third',
    category: 'overlay',
    scope: 'builtin',
    version: 1,
    tags: ['lower-third', 'label', 'speaker'],
    description: 'Minimal horizontal lower-third caption anchored safe-left.',
    thumbnailKind: 'lower_third',
    rootSpec: {
      kind: 'text',
      text: 'Chương I · Khởi nguyên',
      fontSize: 28,
      fontFamily: 'Be Vietnam Pro',
      color: '#A1A1AA',
      align: 'left',
      x: -540,
      y: 340,
      enterAt: 0.2,
    },
    overridableProps: ['text', 'color', 'fontSize', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'default', name: 'Trái (Subtle)', propOverrides: { color: '#A1A1AA' } },
      { id: 'accent', name: 'Xanh Cobalt', propOverrides: { color: '#60A5FA' } },
    ],
    dependencies: { assets: [], styles: ['label'] },
  }),
  Object.freeze({
    id: 'math_callout',
    name: 'Khung Công thức',
    category: 'math',
    scope: 'builtin',
    version: 1,
    tags: ['math', 'katex', 'equation'],
    description: 'KaTeX equation callout with clean spacing and accent color.',
    thumbnailKind: 'math',
    rootSpec: {
      kind: 'math',
      latex: '\\int_{a}^{b} f(x)\\,dx = F(b) - F(a)',
      fontSize: 48,
      color: '#F5F5F7',
      x: 0,
      y: 0,
      enterAt: 0,
    },
    overridableProps: ['latex', 'color', 'fontSize', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'default', name: 'Monochrome', propOverrides: { color: '#F5F5F7' } },
      { id: 'highlight', name: 'Amber Formula', propOverrides: { color: '#EAB308' } },
    ],
    dependencies: { assets: [], styles: ['body'] },
  }),
  Object.freeze({
    id: 'infographic_stat',
    name: 'Chỉ số Nổi bật',
    category: 'data',
    scope: 'builtin',
    version: 1,
    tags: ['stat', 'metric', 'kpi'],
    description: 'High-contrast tabular metric figure for data storytelling.',
    thumbnailKind: 'stat',
    rootSpec: {
      kind: 'text',
      text: '98.4%',
      fontSize: 84,
      fontFamily: 'JetBrains Mono',
      color: '#EAB308',
      align: 'center',
      x: 0,
      y: -10,
      enterAt: 0,
    },
    overridableProps: ['text', 'color', 'fontSize', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'amber', name: 'Amber', propOverrides: { color: '#EAB308' } },
      { id: 'teal', name: 'Emerald', propOverrides: { color: '#14B8A6' } },
    ],
    dependencies: { assets: [], styles: ['metric'] },
  }),
  Object.freeze({
    id: 'comparison_table',
    name: 'Khung So sánh',
    category: 'layout',
    scope: 'builtin',
    version: 1,
    tags: ['comparison', 'table', 'frame'],
    description: 'Crisp hairline rectangle framing a side-by-side comparison.',
    thumbnailKind: 'table',
    rootSpec: {
      kind: 'rect',
      width: 680,
      height: 300,
      fill: '#18181F',
      stroke: '#27272A',
      strokeWidth: 2,
      x: 0,
      y: 0,
      enterAt: 0,
    },
    overridableProps: ['width', 'height', 'fill', 'stroke', 'strokeWidth', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'neutral', name: 'Neutral Hairline', propOverrides: { stroke: '#27272A' } },
      { id: 'blue', name: 'Cobalt Focus', propOverrides: { stroke: '#60A5FA' } },
    ],
    dependencies: { assets: [], styles: ['card'] },
  }),
  Object.freeze({
    id: 'chapter_intro',
    name: 'Mở đầu Chương',
    category: 'title',
    scope: 'builtin',
    version: 1,
    tags: ['chapter', 'section', 'transition'],
    description: 'Editorial section divider heading with clean negative space.',
    thumbnailKind: 'chapter',
    rootSpec: {
      kind: 'text',
      text: 'PHẦN 02 · CHỨNG MINH',
      fontSize: 44,
      fontFamily: 'Be Vietnam Pro',
      color: '#F5F5F7',
      align: 'center',
      x: 0,
      y: 0,
      enterAt: 0,
    },
    overridableProps: ['text', 'color', 'fontSize', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'default', name: 'Centered', propOverrides: { align: 'center' } },
      { id: 'left', name: 'Safe Left', propOverrides: { align: 'left', x: -420 } },
    ],
    dependencies: { assets: [], styles: ['title'] },
  }),
  Object.freeze({
    id: 'video_outro',
    name: 'Kết thúc Video',
    category: 'title',
    scope: 'builtin',
    version: 1,
    tags: ['outro', 'end', 'closing'],
    description: 'Clean closing slate summary prompt respecting safe zones.',
    thumbnailKind: 'outro',
    rootSpec: {
      kind: 'text',
      text: 'Cảm ơn bạn đã theo dõi',
      fontSize: 42,
      fontFamily: 'Be Vietnam Pro',
      color: '#F5F5F7',
      align: 'center',
      x: 0,
      y: 0,
      enterAt: 0,
    },
    overridableProps: ['text', 'color', 'fontSize', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'default', name: 'Minimal', propOverrides: { color: '#F5F5F7' } },
      { id: 'muted', name: 'Soft Ink', propOverrides: { color: '#A1A1AA' } },
    ],
    dependencies: { assets: [], styles: ['subtitle'] },
  }),
  Object.freeze({
    id: 'proof_frame',
    name: 'Khung Chứng minh',
    category: 'math',
    scope: 'builtin',
    version: 1,
    tags: ['proof', 'highlight', 'callout'],
    description: 'Amber-stroked obsidian frame isolating a key theorem proof step.',
    thumbnailKind: 'proof',
    rootSpec: {
      kind: 'rect',
      width: 560,
      height: 180,
      fill: '#060608',
      stroke: '#EAB308',
      strokeWidth: 2.5,
      x: 0,
      y: 0,
      enterAt: 0,
    },
    overridableProps: ['width', 'height', 'fill', 'stroke', 'strokeWidth', 'x', 'y', 'enterAt'],
    variants: [
      { id: 'amber', name: 'Amber Theorem', propOverrides: { stroke: '#EAB308' } },
      { id: 'danger', name: 'Counterexample', propOverrides: { stroke: '#F87171' } },
    ],
    dependencies: { assets: [], styles: ['callout'] },
  }),
]);

function createDefaultDoc(scope, seq = 0) {
  return {
    schema: COMPONENTS_SCHEMA,
    scope,
    seq,
    components: [],
  };
}

function normalizeComponentRecord(raw, forcedScope = null) {
  if (!isPlainObject(raw)) throw makeError(400, 'Component entry must be an object');
  const id = assertCleanId(raw.id || '', 'component id');
  const scope = forcedScope || (ALLOWED_SCOPES.has(raw.scope) ? raw.scope : 'project');
  const name = nfc(raw.name || id).trim().slice(0, 100) || id;
  const category = nfc(raw.category || 'custom').trim().slice(0, 48) || 'custom';
  const version = raw.version === undefined ? 1 : raw.version;
  if (!Number.isInteger(version) || version < 1) {
    throw makeError(400, `Component "${id}" version must be a positive integer`);
  }
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => nfc(t).trim().slice(0, 48)).filter(Boolean))].slice(0, 24)
    : [];
  const description = nfc(raw.description || '').slice(0, 400);
  const thumbnailKind = nfc(raw.thumbnailKind || category || 'custom').slice(0, 32);
  const rootSpec = isPlainObject(raw.rootSpec) ? cloneSafe(raw.rootSpec) : { kind: 'text', text: name };
  if (rootSpec.fontFamily !== undefined) {
    rootSpec.fontFamily = assertSafeFontFamily(rootSpec.fontFamily, `component "${id}".rootSpec.fontFamily`);
  }
  validateSpecWithContentSchema(rootSpec, `component "${id}".rootSpec`);
  const overridableProps = Array.isArray(raw.overridableProps)
    ? [...new Set(raw.overridableProps.map((p) => String(p).trim()).filter((p) => p && !FORBIDDEN_KEYS.has(p)))].slice(0, 32)
    : ['text', 'latex', 'color', 'fill', 'stroke', 'fontSize', 'x', 'y', 'enterAt'];
  const variants = Array.isArray(raw.variants)
    ? raw.variants
      .filter((v) => isPlainObject(v) && typeof v.id === 'string' && SAFE_ID_RE.test(v.id))
      .map((v) => {
        const propOverrides = isPlainObject(v.propOverrides) ? cloneSafe(v.propOverrides) : {};
        for (const [ok, ov] of Object.entries(propOverrides)) {
          if (FORBIDDEN_KEYS.has(ok)) throw makeError(400, `Forbidden key "${ok}" in variant "${v.id}"`);
          if (ok === 'fontFamily' && ov !== undefined) {
            propOverrides.fontFamily = assertSafeFontFamily(ov, `component "${id}".variants.${v.id}.fontFamily`);
          }
        }
        if (Object.keys(propOverrides).length > 0) {
          validateSpecWithContentSchema(
            applyPropsWithOverrides(rootSpec, propOverrides, null, null),
            `component "${id}".variants.${v.id}`,
            { allowPartialOverrides: propOverrides },
          );
        }
        return {
          id: v.id,
          name: nfc(v.name || v.id).trim().slice(0, 80),
          propOverrides,
        };
      })
      .slice(0, 24)
    : [];
  const dependencies = {
    assets: Array.isArray(raw.dependencies?.assets) ? [...new Set(raw.dependencies.assets.map((a) => nfc(a)).filter(Boolean))] : [],
    styles: Array.isArray(raw.dependencies?.styles) ? [...new Set(raw.dependencies.styles.map((s) => nfc(s)).filter(Boolean))] : [],
  };
  return {
    id,
    name,
    category,
    scope,
    version,
    tags,
    description,
    thumbnailKind,
    rootSpec,
    overridableProps,
    variants,
    dependencies,
  };
}

function validateDoc(raw, scope) {
  if (!isPlainObject(raw)) throw makeError(400, 'components.json must be an object');
  if (raw.schema !== undefined && raw.schema !== COMPONENTS_SCHEMA) {
    throw makeError(400, `Unsupported components schema "${raw.schema}"`);
  }
  const seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;
  const list = Array.isArray(raw.components) ? raw.components.map((c) => normalizeComponentRecord(c, scope)) : [];
  return { schema: COMPONENTS_SCHEMA, scope, seq, components: list };
}

function applyPropsWithOverrides(baseSpec, variantOverrides, insertOverrides, localOverrides) {
  const out = cloneSafe(baseSpec);
  for (const layer of [variantOverrides, insertOverrides, localOverrides]) {
    if (!isPlainObject(layer)) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (FORBIDDEN_KEYS.has(k) || v === undefined) continue;
      out[k] = cloneSafe(v);
    }
  }
  return out;
}

export class ComponentStore {
  constructor(opts = {}) {
    if (!opts.workspaceRoot) throw new TypeError('ComponentStore requires workspaceRoot');
    this.workspaceRoot = canonicalizePath(path.resolve(opts.workspaceRoot));
    this.projectsRoot = canonicalizePath(path.resolve(opts.projectsRoot ?? path.join(this.workspaceRoot, 'projects')));
    this.assetsRoot = canonicalizePath(path.resolve(opts.assetsRoot ?? path.join(this.workspaceRoot, 'assets')));
    this.personalLibraryPath = path.join(this.workspaceRoot, '.fremion-library', 'components.json');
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

  _resolveProjectFile(scope = {}) {
    const rawProjectId = scope.projectId;
    const projectId = rawProjectId !== undefined && rawProjectId !== null ? nfc(rawProjectId) : '';
    const scenePath = scope.scenePath ? nfc(scope.scenePath).trim() : '';
    if (projectId) {
      const safeProjectId = assertSafeProjectId(projectId);
      const rawDir = path.join(this.projectsRoot, safeProjectId);
      assertNoSymlinkOrHardlink(rawDir, this.projectsRoot);
      const realDir = canonicalizePath(rawDir);
      if (!isStrictlyUnderDir(realDir, this.projectsRoot)) throw makeError(403, 'Project directory escapes projectsRoot');
      if (!fsSync.existsSync(realDir)) throw makeError(404, `Project "${safeProjectId}" not found`);
      return { rootDir: realDir, filePath: path.join(realDir, 'components.json') };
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
      const realDir = canonicalizePath(rawSceneDir);
      if (!allowedRoots.some((r) => isUnderDir(realDir, r))) {
        throw makeError(403, 'Scene directory escapes authorized root');
      }
      const parentDir = path.dirname(realDir);
      if (
        parentDir !== realDir
        && (isStrictlyUnderDir(parentDir, this.projectsRoot) || isStrictlyUnderDir(parentDir, this.workspaceRoot))
        && fsSync.existsSync(path.join(parentDir, 'fremion.project.json'))
      ) {
        assertNoSymlinkOrHardlink(parentDir, matchedRoot);
        return { rootDir: parentDir, filePath: path.join(parentDir, 'components.json') };
      }
      return { rootDir: realDir, filePath: path.join(realDir, 'components.json') };
    }
    throw makeError(400, 'Either projectId or scenePath is required');
  }

  _resolveLibraryFile(libScope, scope = {}) {
    if (libScope === 'personal') {
      assertNoSymlinkOrHardlink(this.personalLibraryPath, this.workspaceRoot);
      if (!isUnderDir(this.personalLibraryPath, this.workspaceRoot)) {
        throw makeError(403, 'Personal library escapes workspaceRoot');
      }
      return { rootDir: this.workspaceRoot, filePath: this.personalLibraryPath, scope: 'personal' };
    }
    const proj = this._resolveProjectFile(scope);
    return { ...proj, scope: 'project' };
  }

  async _readDocUnlocked(filePath, scope) {
    assertNoSymlinkOrHardlink(filePath, path.dirname(filePath));
    let raw;
    try {
      const st = await fs.lstat(filePath);
      if (st.isSymbolicLink()) throw makeError(403, 'Component store file must not be a symlink');
      if (st.nlink > 1) throw makeError(403, 'Component store file must not be a hardlink');
      if (st.size > MAX_COMPONENTS_BYTES) throw makeError(413, 'Component store file exceeds maximum size');
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return createDefaultDoc(scope, 0);
      throw err;
    }
    return validateDoc(parseSafeJson(raw, 'components.json'), scope);
  }

  async _writeAtomic(filePath, doc) {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    assertNoSymlinkOrHardlink(filePath, dir);
    this._tempCounter += 1;
    const tmpPath = path.join(dir, `.tmp.${path.basename(filePath)}.${process.pid}.${this._tempCounter}`);
    await fs.writeFile(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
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

  async listComponents(scope = {}, filter = {}) {
    const proj = this._resolveProjectFile(scope);
    const [projDoc, personalDoc] = await Promise.all([
      this._readDocUnlocked(proj.filePath, 'project'),
      this._readDocUnlocked(this.personalLibraryPath, 'personal'),
    ]);
    const builtins = BUILTIN_COMPONENTS.map((c) => cloneSafe(c));
    let all = [...builtins, ...projDoc.components, ...personalDoc.components];

    if (filter.scope && ALLOWED_SCOPES.has(filter.scope)) {
      all = all.filter((c) => c.scope === filter.scope);
    }
    if (filter.category && filter.category !== 'all') {
      all = all.filter((c) => c.category === filter.category);
    }
    if (filter.tag) {
      const needle = nfc(filter.tag).trim().toLowerCase();
      all = all.filter((c) => c.tags.some((t) => t.toLowerCase() === needle));
    }
    if (filter.query) {
      const q = nfc(filter.query).trim().toLowerCase();
      if (q) {
        all = all.filter((c) => (
          c.name.toLowerCase().includes(q)
          || c.id.toLowerCase().includes(q)
          || c.description.toLowerCase().includes(q)
          || c.tags.some((t) => t.toLowerCase().includes(q))
        ));
      }
    }

    return {
      schema: COMPONENTS_SCHEMA,
      projectSeq: projDoc.seq,
      personalSeq: personalDoc.seq,
      components: all,
      counts: {
        total: builtins.length + projDoc.components.length + personalDoc.components.length,
        builtin: builtins.length,
        project: projDoc.components.length,
        personal: personalDoc.components.length,
      },
    };
  }

  async getComponent(scope = {}, componentId, preferredScope = null) {
    const id = assertCleanId(componentId, 'componentId');
    const res = await this.listComponents(scope);
    const found = preferredScope
      ? res.components.find((c) => c.id === id && c.scope === preferredScope)
      : res.components.find((c) => c.id === id);
    if (!found) throw makeError(404, `Component "${id}" not found`);
    return { component: found, projectSeq: res.projectSeq, personalSeq: res.personalSeq };
  }

  async saveComponent(scope = {}, payload = {}) {
    const targetScope = payload.scope === 'personal' ? 'personal' : 'project';
    const { filePath } = this._resolveLibraryFile(targetScope, scope);
    return this._enqueue(filePath, async () => {
      const doc = await this._readDocUnlocked(filePath, targetScope);
      const id = payload.id
        ? assertCleanId(payload.id, 'component id')
        : `cmp_${doc.seq + 1}_${doc.components.length + 1}`;
      if (BUILTIN_COMPONENTS.some((b) => b.id === id)) {
        throw makeError(409, `Component id "${id}" conflicts with a built-in preset`);
      }
      if (doc.components.some((c) => c.id === id)) {
        throw makeError(409, `Component "${id}" already exists in ${targetScope} library`);
      }
      const record = normalizeComponentRecord({ ...payload, id, version: 1 }, targetScope);
      doc.components.push(record);
      doc.seq += 1;
      await this._writeAtomic(filePath, doc);
      return { component: record, seq: doc.seq };
    });
  }

  async updateComponent(scope = {}, componentId, patch = {}, opts = {}) {
    const id = assertCleanId(componentId, 'componentId');
    if (BUILTIN_COMPONENTS.some((b) => b.id === id)) {
      throw makeError(403, `Built-in component "${id}" is read-only`);
    }
    const targetScope = patch.scope === 'personal' || opts.scope === 'personal' ? 'personal' : 'project';
    const { filePath } = this._resolveLibraryFile(targetScope, scope);
    return this._enqueue(filePath, async () => {
      const doc = await this._readDocUnlocked(filePath, targetScope);
      if (opts.expectedSeq !== undefined && doc.seq !== opts.expectedSeq) {
        const err = makeError(409, `Component store seq conflict: expected ${opts.expectedSeq}, current ${doc.seq}`);
        err.currentSeq = doc.seq;
        throw err;
      }
      const idx = doc.components.findIndex((c) => c.id === id);
      if (idx === -1) throw makeError(404, `Component "${id}" not found in ${targetScope} library`);
      const prev = doc.components[idx];
      const merged = normalizeComponentRecord({
        ...prev,
        ...cloneSafe(patch),
        id: prev.id,
        scope: targetScope,
        version: prev.version + 1,
      }, targetScope);
      doc.components[idx] = merged;
      doc.seq += 1;
      await this._writeAtomic(filePath, doc);
      return { component: merged, seq: doc.seq };
    });
  }

  async createVariant(scope = {}, componentId, variantPayload = {}, opts = {}) {
    const id = assertCleanId(componentId, 'componentId');
    if (BUILTIN_COMPONENTS.some((b) => b.id === id)) {
      throw makeError(403, 'Cannot mutate variants on a built-in component; duplicate to project library first');
    }
    const targetScope = variantPayload.scope === 'personal' || opts.scope === 'personal' ? 'personal' : 'project';
    const { filePath } = this._resolveLibraryFile(targetScope, scope);
    return this._enqueue(filePath, async () => {
      const doc = await this._readDocUnlocked(filePath, targetScope);
      const idx = doc.components.findIndex((c) => c.id === id);
      if (idx === -1) throw makeError(404, `Component "${id}" not found`);
      const comp = doc.components[idx];
      const vid = assertCleanId(variantPayload.id || `var_${comp.variants.length + 1}`, 'variant id');
      if (comp.variants.some((v) => v.id === vid)) {
        throw makeError(409, `Variant "${vid}" already exists on "${id}"`);
      }
      const propOverrides = isPlainObject(variantPayload.propOverrides) ? cloneSafe(variantPayload.propOverrides) : {};
      for (const [ok, ov] of Object.entries(propOverrides)) {
        if (FORBIDDEN_KEYS.has(ok)) throw makeError(400, `Forbidden key "${ok}" in variant "${vid}"`);
        if (ok === 'fontFamily' && ov !== undefined) {
          propOverrides.fontFamily = assertSafeFontFamily(ov, `component "${id}".variants.${vid}.fontFamily`);
        }
      }
      if (Object.keys(propOverrides).length > 0) {
        validateSpecWithContentSchema(
          applyPropsWithOverrides(comp.rootSpec, propOverrides, null, null),
          `component "${id}".variants.${vid}`,
          { allowPartialOverrides: propOverrides },
        );
      }
      const variant = {
        id: vid,
        name: nfc(variantPayload.name || vid).trim().slice(0, 80),
        propOverrides,
      };
      comp.variants.push(variant);
      comp.version += 1;
      doc.seq += 1;
      await this._writeAtomic(filePath, doc);
      return { component: comp, variant, seq: doc.seq };
    });
  }

  async deleteComponent(scope = {}, componentId, targetScope = 'project') {
    const id = assertCleanId(componentId, 'componentId');
    if (BUILTIN_COMPONENTS.some((b) => b.id === id)) {
      throw makeError(403, `Cannot delete built-in component "${id}"`);
    }
    const cleanScope = targetScope === 'personal' ? 'personal' : 'project';
    const { filePath } = this._resolveLibraryFile(cleanScope, scope);
    return this._enqueue(filePath, async () => {
      const doc = await this._readDocUnlocked(filePath, cleanScope);
      const idx = doc.components.findIndex((c) => c.id === id);
      if (idx === -1) throw makeError(404, `Component "${id}" not found in ${cleanScope} library`);
      doc.components.splice(idx, 1);
      doc.seq += 1;
      await this._writeAtomic(filePath, doc);
      return { deleted: true, id, scope: cleanScope, seq: doc.seq };
    });
  }

  async checkComponentDependencies(scope = {}, componentId, context = {}) {
    const { component } = await this.getComponent(scope, componentId);
    const { rootDir } = this._resolveProjectFile(scope);
    const missingAssets = [];
    for (const assetRef of component.dependencies?.assets || []) {
      try {
        validateRawSegments(assetRef, 'component dependency assetRef');
      } catch {
        missingAssets.push(assetRef);
        continue;
      }
      if (assetRef.startsWith('/') || /^[a-zA-Z]:/.test(assetRef)) {
        missingAssets.push(assetRef);
        continue;
      }
      const isShared = assetRef.toLowerCase().startsWith('assets/');
      const baseDir = isShared ? this.workspaceRoot : rootDir;
      const fullPath = path.resolve(baseDir, assetRef);
      if (!isUnderDir(fullPath, baseDir)) {
        missingAssets.push(assetRef);
        continue;
      }
      if (!fsSync.existsSync(fullPath)) missingAssets.push(assetRef);
    }
    const knownStyles = new Set(Array.isArray(context.styleIds) ? context.styleIds : []);
    const missingStyles = [];
    if (knownStyles.size > 0) {
      for (const stId of component.dependencies?.styles || []) {
        if (!knownStyles.has(stId)) missingStyles.push(stId);
      }
    }
    return {
      ok: missingAssets.length === 0 && missingStyles.length === 0,
      componentId: component.id,
      version: component.version,
      missingAssets,
      missingStyles,
    };
  }

  /**
   * Builds a content-sidecar-ready node spec tagged with `meta.componentRef`.
   */
  async buildInstanceNodeSpec(scope = {}, componentId, opts = {}) {
    const { component } = await this.getComponent(scope, componentId, opts.scope || null);
    const variant = opts.variantId
      ? component.variants.find((v) => v.id === opts.variantId) || null
      : null;
    if (opts.variantId && !variant) {
      throw makeError(404, `Variant "${opts.variantId}" not found on component "${component.id}"`);
    }
    const localOverrides = {};
    if (isPlainObject(opts.overrides)) {
      const hasOverrideAllowlist = Array.isArray(component.overridableProps);
      const allowedProps = new Set(hasOverrideAllowlist ? component.overridableProps : []);
      for (const [k, v] of Object.entries(opts.overrides)) {
        if (FORBIDDEN_KEYS.has(k)) throw makeError(400, `Forbidden override key "${k}"`);
        if (v === undefined) continue;
        if (hasOverrideAllowlist && !allowedProps.has(k)) {
          throw makeError(400, `Override key "${k}" is not overridable on component "${component.id}"`);
        }
        localOverrides[k] = k === 'fontFamily'
          ? assertSafeFontFamily(v, `component "${component.id}".overrides.fontFamily`)
          : cloneSafe(v);
      }
    }
    const merged = applyPropsWithOverrides(component.rootSpec, variant?.propOverrides, null, localOverrides);
    validateSpecWithContentSchema(merged, `component "${component.id}" instance`, { allowPartialOverrides: localOverrides });
    const nodeId = opts.nodeId ? assertCleanId(opts.nodeId, 'nodeId') : `inst_${component.id}_${component.version}`;
    merged.id = nodeId;
    merged.meta = {
      ...(isPlainObject(merged.meta) ? merged.meta : {}),
      componentRef: {
        componentId: component.id,
        version: component.version,
        variantId: variant ? variant.id : null,
        localOverrides,
      },
    };
    return { component, variant, nodeSpec: merged };
  }

  /**
   * Propagate master component updates to matching instances inside a `nodes[]` array
   * (e.g. `<stem>.content.json` `addedNodes`), strictly preserving every instance's `localOverrides`.
   */
  propagateToNodes(component, nodes = []) {
    if (!Array.isArray(nodes)) return { updatedCount: 0, preservedOverrides: [], nodes: [] };
    let updatedCount = 0;
    const preservedOverrides = [];
    const nextNodes = nodes.map((node) => {
      const ref = node?.meta?.componentRef;
      if (!ref || ref.componentId !== component.id) return node;
      const variant = ref.variantId
        ? component.variants.find((v) => v.id === ref.variantId) || null
        : null;
      const localOverrides = isPlainObject(ref.localOverrides) ? cloneSafe(ref.localOverrides) : {};
      const updated = applyPropsWithOverrides(component.rootSpec, variant?.propOverrides, null, localOverrides);
      updated.id = node.id;
      updated.meta = {
        ...(isPlainObject(node.meta) ? cloneSafe(node.meta) : {}),
        componentRef: {
          componentId: component.id,
          version: component.version,
          variantId: ref.variantId || null,
          localOverrides,
        },
      };
      updatedCount += 1;
      preservedOverrides.push({ nodeId: node.id, keys: Object.keys(localOverrides) });
      return updated;
    });
    return { updatedCount, preservedOverrides, nodes: nextNodes };
  }

  detachNode(node) {
    if (!isPlainObject(node)) throw makeError(400, 'Node must be an object');
    const copy = cloneSafe(node);
    const hadRef = Boolean(copy.meta?.componentRef);
    if (isPlainObject(copy.meta)) {
      delete copy.meta.componentRef;
    }
    return { detached: hadRef, node: copy };
  }
}

export default ComponentStore;

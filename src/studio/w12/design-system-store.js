/**
 * Fremion Studio — Wave 12 System 10: Design System & Style Manager Store (`W12-M5`, `ADR-059`)
 *
 * Schema: `'fremion.design-system/v1'`
 * Persists at `<projectDir>/design-system.json` (project scope)
 * OR `<stem>.design-system.json` (standalone scene scope).
 *
 * Reuses browser-safe validator/evaluator `./sidecars/design-tokens-eval.js`
 * which delegates banned-font rejection to allowlisted `src/studio/content-sidecar.js`.
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

import { canonicalizePath } from '../board-store.js';
import { parseSafeJson } from './project-store.js';
import {
  DESIGN_SYSTEM_SCHEMA,
  createDefaultDesignSystem,
  validateDesignSystemDoc,
  cloneValue,
  auditPaletteRestraint,
} from './sidecars/design-tokens-eval.js';

export { DESIGN_SYSTEM_SCHEMA };

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json']);
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\s*\.|\s*$)/i;
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const MAX_DS_BYTES = 2 * 1024 * 1024;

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

function validateRawSegments(rawPath, label = 'path') {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw makeError(400, `Invalid ${label}`);
  }
  if (/^[a-zA-Z]:(?![\\/])/.test(rawPath)) throw makeError(403, `Forbidden drive-relative ${label}`);
  if (/%2e%2e|%00/i.test(rawPath)) throw makeError(403, `Forbidden encoded traversal in ${label}`);
  const stripped = rawPath.replace(/^[a-zA-Z]:[\\/]/, '').replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '');
  for (const seg of stripped.split(/[\\/]+/)) {
    if (!seg) continue;
    if (seg === '..') throw makeError(403, `Forbidden path traversal in ${label}`);
    if (seg.includes(':')) throw makeError(403, `Forbidden NTFS ADS in ${label}`);
    if (WINDOWS_RESERVED_RE.test(seg)) throw makeError(403, `Forbidden reserved segment "${seg}"`);
    if (FORBIDDEN_CASE_SEGMENTS.has(seg.toLowerCase())) throw makeError(403, `Forbidden protected segment "${seg}"`);
    if (seg !== '.' && (seg.endsWith('.') || seg.endsWith(' '))) {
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
      throw makeError(403, `Symlinks are forbidden for design system path: ${path.basename(segPath)}`);
    }
    if (i === chain.length - 1 && st.isFile() && st.nlink > 1) {
      throw makeError(403, `Hardlinks are forbidden for design system file: ${path.basename(segPath)}`);
    }
  }
}

export class DesignSystemStore {
  constructor(opts = {}) {
    if (!opts.workspaceRoot) throw new TypeError('DesignSystemStore requires workspaceRoot');
    this.workspaceRoot = canonicalizePath(path.resolve(opts.workspaceRoot));
    this.projectsRoot = canonicalizePath(path.resolve(opts.projectsRoot ?? path.join(this.workspaceRoot, 'projects')));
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

  _resolveFile(scope = {}) {
    const rawProjectId = scope.projectId;
    const projectId = rawProjectId !== undefined && rawProjectId !== null ? nfc(rawProjectId) : '';
    const scenePath = scope.scenePath ? nfc(scope.scenePath).trim() : '';

    if (projectId) {
      const safeProjectId = assertSafeProjectId(projectId);
      const rawDir = path.join(this.projectsRoot, safeProjectId);
      assertNoSymlinkOrHardlink(rawDir, this.projectsRoot);
      const realDir = canonicalizePath(rawDir);
      if (!isStrictlyUnderDir(realDir, this.projectsRoot)) throw makeError(403, 'Project escapes projectsRoot');
      if (!fsSync.existsSync(realDir)) throw makeError(404, `Project "${safeProjectId}" not found`);
      return path.join(realDir, 'design-system.json');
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
      // Align with AssetIndexStore & ComponentStore: when parentDir has fremion.project.json, prefer project-level design-system.json
      const parentDir = path.dirname(realSceneDir);
      if (
        parentDir !== realSceneDir
        && (isStrictlyUnderDir(parentDir, this.projectsRoot) || isStrictlyUnderDir(parentDir, this.workspaceRoot))
        && fsSync.existsSync(path.join(parentDir, 'fremion.project.json'))
      ) {
        assertNoSymlinkOrHardlink(parentDir, matchedRoot);
        const realParent = canonicalizePath(parentDir);
        const projSidecar = path.join(realParent, 'design-system.json');
        assertNoSymlinkOrHardlink(projSidecar, realParent);
        return projSidecar;
      }
      const ext = path.extname(absScene);
      const stem = path.basename(absScene, ext);
      if (!stem || stem === '.' || stem === '..' || FORBIDDEN_CASE_SEGMENTS.has(stem.toLowerCase())) {
        throw makeError(400, `Invalid scene stem "${stem}"`);
      }
      const sceneSidecar = path.join(realSceneDir, `${stem}.design-system.json`);
      assertNoSymlinkOrHardlink(sceneSidecar, realSceneDir);
      return sceneSidecar;
    }

    throw makeError(400, 'Either projectId or scenePath is required');
  }

  async _readUnlocked(filePath) {
    assertNoSymlinkOrHardlink(filePath, path.dirname(filePath));
    let raw;
    try {
      const st = await fs.lstat(filePath);
      if (st.isSymbolicLink()) throw makeError(403, 'Design system file must not be a symlink');
      if (st.nlink > 1) throw makeError(403, 'Design system file must not be a hardlink');
      if (st.size > MAX_DS_BYTES) throw makeError(413, 'Design system file exceeds maximum size');
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return createDefaultDesignSystem(0);
      throw err;
    }
    return validateDesignSystemDoc(parseSafeJson(raw, 'design-system.json'));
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

  _checkExpectedSeq(currentDoc, expectedSeq) {
    if (expectedSeq !== undefined && currentDoc.seq !== expectedSeq) {
      const err = makeError(409, `Design system seq conflict: expected ${expectedSeq}, current ${currentDoc.seq}`);
      err.currentSeq = currentDoc.seq;
      throw err;
    }
  }

  async load(scope = {}) {
    const filePath = this._resolveFile(scope);
    const designSystem = await this._readUnlocked(filePath);
    return { designSystem, filePath, audit: auditPaletteRestraint(designSystem) };
  }

  async save(scope = {}, rawDoc, opts = {}) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const current = await this._readUnlocked(filePath);
      this._checkExpectedSeq(current, opts.expectedSeq);
      const validated = validateDesignSystemDoc({ ...rawDoc, seq: current.seq + 1 });
      await this._writeAtomic(filePath, validated);
      return { designSystem: validated, audit: auditPaletteRestraint(validated) };
    });
  }

  async patch(scope = {}, patchObj, opts = {}) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      if (!isPlainObject(patchObj)) throw makeError(400, 'Patch must be an object');
      const current = await this._readUnlocked(filePath);
      this._checkExpectedSeq(current, opts.expectedSeq);
      const merged = cloneValue(current);
      if (typeof patchObj.name === 'string') merged.name = nfc(patchObj.name).trim();
      if (typeof patchObj.activeThemeId === 'string') merged.activeThemeId = patchObj.activeThemeId.trim();
      let forkedTheme = null;
      if (isPlainObject(patchObj.palette)) {
        merged.palette = { ...merged.palette, ...cloneValue(patchObj.palette) };
        const activeTheme = merged.themes.find((t) => t.id === merged.activeThemeId);
        if (activeTheme && !activeTheme.builtIn) {
          activeTheme.palette = cloneValue(merged.palette);
        } else if (activeTheme && activeTheme.builtIn) {
          // Auto-fork built-in preset so palette edits never silently vanish on theme switch
          const baseForkId = `${activeTheme.id}-custom`;
          let forkId = baseForkId;
          let idx = 2;
          while (merged.themes.some((t) => t.id === forkId)) {
            forkId = `${baseForkId}-${idx}`;
            idx += 1;
          }
          forkedTheme = {
            id: forkId,
            name: nfc(`${activeTheme.name} (Custom)`).slice(0, 80),
            builtIn: false,
            palette: cloneValue(merged.palette),
          };
          merged.themes.push(forkedTheme);
          merged.activeThemeId = forkId;
        }
      }
      if (isPlainObject(patchObj.textStyles)) {
        for (const [id, st] of Object.entries(patchObj.textStyles)) {
          if (FORBIDDEN_KEYS.has(id)) throw makeError(400, `Forbidden key "${id}"`);
          if (st === null) delete merged.textStyles[id];
          else merged.textStyles[id] = { ...(merged.textStyles[id] || {}), ...cloneValue(st), id };
        }
      }
      if (isPlainObject(patchObj.shapeStyles)) {
        for (const [id, st] of Object.entries(patchObj.shapeStyles)) {
          if (FORBIDDEN_KEYS.has(id)) throw makeError(400, `Forbidden key "${id}"`);
          if (st === null) delete merged.shapeStyles[id];
          else merged.shapeStyles[id] = { ...(merged.shapeStyles[id] || {}), ...cloneValue(st), id };
        }
      }
      if (isPlainObject(patchObj.styleBindings)) {
        for (const [nid, bind] of Object.entries(patchObj.styleBindings)) {
          if (FORBIDDEN_KEYS.has(nid)) throw makeError(400, `Forbidden key "${nid}"`);
          if (bind === null) delete merged.styleBindings[nid];
          else merged.styleBindings[nid] = cloneValue(bind);
        }
      }
      merged.seq = current.seq + 1;
      const validated = validateDesignSystemDoc(merged);
      await this._writeAtomic(filePath, validated);
      return {
        designSystem: validated,
        audit: auditPaletteRestraint(validated),
        ...(forkedTheme ? { forkedTheme: validated.themes.find((t) => t.id === forkedTheme.id) } : {}),
      };
    });
  }

  async createTheme(scope = {}, payload = {}) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const current = await this._readUnlocked(filePath);
      const id = payload.id ? String(payload.id).trim() : `theme_${current.themes.length + 1}`;
      if (!SAFE_ID_RE.test(id)) throw makeError(400, `Invalid theme id "${id}"`);
      if (current.themes.some((t) => t.id === id)) throw makeError(409, `Theme "${id}" already exists`);
      const next = cloneValue(current);
      const basePalette = isPlainObject(payload.palette) ? { ...next.palette, ...cloneValue(payload.palette) } : cloneValue(next.palette);
      next.themes.push({
        id,
        name: nfc(payload.name || id).trim().slice(0, 80) || id,
        builtIn: false,
        palette: basePalette,
      });
      if (payload.activate === true) {
        next.activeThemeId = id;
        next.palette = cloneValue(basePalette);
      }
      next.seq = current.seq + 1;
      const validated = validateDesignSystemDoc(next);
      await this._writeAtomic(filePath, validated);
      return { designSystem: validated, theme: validated.themes.find((t) => t.id === id), audit: auditPaletteRestraint(validated) };
    });
  }

  async duplicateTheme(scope = {}, themeId, payload = {}) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const current = await this._readUnlocked(filePath);
      const src = current.themes.find((t) => t.id === themeId);
      if (!src) throw makeError(404, `Theme "${themeId}" not found`);
      const newId = payload.id ? String(payload.id).trim() : `${src.id}_copy_${current.themes.length + 1}`;
      if (!SAFE_ID_RE.test(newId)) throw makeError(400, `Invalid theme id "${newId}"`);
      if (current.themes.some((t) => t.id === newId)) throw makeError(409, `Theme "${newId}" already exists`);
      const next = cloneValue(current);
      next.themes.push({
        id: newId,
        name: nfc(payload.name || `${src.name} Copy`).trim().slice(0, 80),
        builtIn: false,
        palette: cloneValue(src.palette),
      });
      next.seq = current.seq + 1;
      const validated = validateDesignSystemDoc(next);
      await this._writeAtomic(filePath, validated);
      return { designSystem: validated, theme: validated.themes.find((t) => t.id === newId) };
    });
  }

  async activateTheme(scope = {}, themeId) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const current = await this._readUnlocked(filePath);
      const target = current.themes.find((t) => t.id === themeId);
      if (!target) throw makeError(404, `Theme "${themeId}" not found`);
      const next = cloneValue(current);
      next.activeThemeId = target.id;
      next.palette = cloneValue(target.palette);
      next.seq = current.seq + 1;
      const validated = validateDesignSystemDoc(next);
      await this._writeAtomic(filePath, validated);
      return { designSystem: validated, audit: auditPaletteRestraint(validated) };
    });
  }

  async deleteTheme(scope = {}, themeId) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const current = await this._readUnlocked(filePath);
      const target = current.themes.find((t) => t.id === themeId);
      if (!target) throw makeError(404, `Theme "${themeId}" not found`);
      if (target.builtIn) throw makeError(403, `Cannot delete built-in theme "${themeId}"`);
      const next = cloneValue(current);
      next.themes = next.themes.filter((t) => t.id !== themeId);
      if (next.activeThemeId === themeId) {
        next.activeThemeId = next.themes[0].id;
        next.palette = cloneValue(next.themes[0].palette);
      }
      next.seq = current.seq + 1;
      const validated = validateDesignSystemDoc(next);
      await this._writeAtomic(filePath, validated);
      return { designSystem: validated, deleted: true };
    });
  }

  async exportThemeToProject(sourceScope = {}, targetProjectId, themeId) {
    const src = await this.load(sourceScope);
    const theme = src.designSystem.themes.find((t) => t.id === themeId);
    if (!theme) throw makeError(404, `Theme "${themeId}" not found`);
    const dstPath = this._resolveFile({ projectId: targetProjectId });
    return this._enqueue(dstPath, async () => {
      const dstDoc = await this._readUnlocked(dstPath);
      const next = cloneValue(dstDoc);
      const existingIdx = next.themes.findIndex((t) => t.id === theme.id);
      const exported = { ...cloneValue(theme), builtIn: false };
      if (existingIdx >= 0) next.themes[existingIdx] = exported;
      else next.themes.push(exported);
      next.seq = dstDoc.seq + 1;
      const validated = validateDesignSystemDoc(next);
      await this._writeAtomic(dstPath, validated);
      return { targetProjectId, theme: exported, seq: validated.seq };
    });
  }

  async bindNodes(scope = {}, payload = {}) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const current = await this._readUnlocked(filePath);
      const nodeIds = Array.isArray(payload.nodeIds)
        ? payload.nodeIds.map((n) => nfc(n).trim()).filter(Boolean)
        : (payload.nodeId ? [nfc(payload.nodeId).trim()] : []);
      if (nodeIds.length === 0) throw makeError(400, 'At least one nodeId is required');
      const kind = payload.kind === 'shape' ? 'shape' : 'text';
      const styleId = String(payload.styleId || '').trim();
      const map = kind === 'shape' ? current.shapeStyles : current.textStyles;
      if (!Object.hasOwn(map, styleId)) {
        throw makeError(404, `Style "${styleId}" not found in ${kind}Styles`);
      }
      const next = cloneValue(current);
      for (const nid of nodeIds) {
        if (FORBIDDEN_KEYS.has(nid)) throw makeError(400, `Forbidden nodeId "${nid}"`);
        const prev = next.styleBindings[nid];
        const nextOverrides = payload.preserveOverrides === false
          ? (isPlainObject(payload.localOverrides) ? cloneValue(payload.localOverrides) : {})
          : { ...(prev?.localOverrides || {}), ...(isPlainObject(payload.localOverrides) ? cloneValue(payload.localOverrides) : {}) };
        next.styleBindings[nid] = { styleId, kind, localOverrides: nextOverrides };
      }
      next.seq = current.seq + 1;
      const validated = validateDesignSystemDoc(next);
      await this._writeAtomic(filePath, validated);
      return { designSystem: validated, boundCount: nodeIds.length };
    });
  }

  async unbindNode(scope = {}, nodeId) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const cleanId = nfc(nodeId).trim();
      if (!cleanId || FORBIDDEN_KEYS.has(cleanId)) throw makeError(400, 'Invalid nodeId');
      const current = await this._readUnlocked(filePath);
      if (!Object.hasOwn(current.styleBindings, cleanId)) {
        return { designSystem: current, unbound: false };
      }
      const next = cloneValue(current);
      delete next.styleBindings[cleanId];
      next.seq = current.seq + 1;
      const validated = validateDesignSystemDoc(next);
      await this._writeAtomic(filePath, validated);
      return { designSystem: validated, unbound: true };
    });
  }

  async reset(scope = {}, opts = {}) {
    const filePath = this._resolveFile(scope);
    return this._enqueue(filePath, async () => {
      const current = await this._readUnlocked(filePath);
      this._checkExpectedSeq(current, opts.expectedSeq);
      const fresh = createDefaultDesignSystem(current.seq + 1);
      await this._writeAtomic(filePath, fresh);
      return { designSystem: fresh, audit: auditPaletteRestraint(fresh) };
    });
  }
}

export default DesignSystemStore;

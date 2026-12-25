/**
 * Fremion Studio — Wave 12 Workspace Sidecar Store (`W12-M4`, `ADR-058`)
 *
 * Persists additive `<stem>.workspace.json` (`schema: 'fremion.workspace/v1'`)
 * strictly beside the active scene file without modifying `<stem>.layout.json`
 * (`validateLayoutSidecar` `allowedTop` stays 100% untouched!).
 *
 * Security:
 * - Reuses `canonicalizePath()` from `board-store.js`
 * - Rejects traversal, null bytes, drive-relative paths, NTFS ADS, Windows reserved names
 * - Rejects case-insensitive `.fremion/` and manifest collisions (`fremion.project.json`, `sequence.json`)
 * - Rejects ANY symbolic link (intermediate or final) and hardlink (`nlink > 1`)
 * - Prototype-safe JSON parsing via `parseSafeJson()`
 * - Atomic temp-file write + rename serialized on shared `queues` Map
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

import { canonicalizePath } from '../board-store.js';
import { parseSafeJson } from './project-store.js';
import {
  WORKSPACE_SCHEMA,
  createDefaultWorkspaceSidecar,
  cloneWorkspaceSidecar,
  validateWorkspaceSidecar,
  mergeWorkspacePatch,
} from './sidecars/layout-guides-eval.js';

export { WORKSPACE_SCHEMA };

const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\s*\.|\s*$)/i;
const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json', 'sequence.json']);
const MAX_WORKSPACE_BYTES = 4_000_000;

function makeError(statusCode, message) {
  const err = new Error(String(message ?? 'Workspace store error').normalize('NFC'));
  err.statusCode = statusCode;
  return err;
}

function normalizeKey(p) {
  const abs = path.resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function isUnderDir(target, baseDir) {
  const normTarget = normalizeKey(target);
  const normBase = normalizeKey(baseDir);
  if (normTarget === normBase) return true;
  const sep = normBase.endsWith(path.sep) ? '' : path.sep;
  return normTarget.startsWith(normBase + sep);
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
    let stat;
    try {
      stat = fsSync.lstatSync(segPath);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }
    if (stat.isSymbolicLink()) {
      throw makeError(403, `Symlinks are forbidden for workspace sidecar path: ${path.basename(segPath)}`);
    }
    if (i === chain.length - 1 && stat.isFile() && stat.nlink > 1) {
      throw makeError(403, `Hardlinks are forbidden for workspace sidecar file: ${path.basename(segPath)}`);
    }
  }
}

function validateRawSegments(rawPath, label = 'scenePath') {
  const stripped = rawPath.replace(/^[a-zA-Z]:[\\/]/, '').replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '');
  const parts = stripped.split(/[\\/]+/);
  for (const seg of parts) {
    if (!seg) continue;
    if (seg === '..') {
      throw makeError(403, `Forbidden path traversal in ${label}`);
    }
    if (seg.includes(':')) {
      throw makeError(403, `Forbidden NTFS alternate data stream in ${label}`);
    }
    if (WINDOWS_RESERVED_BASENAME_RE.test(seg)) {
      throw makeError(403, `Forbidden reserved filename segment "${seg}"`);
    }
    if (FORBIDDEN_CASE_SEGMENTS.has(seg.toLowerCase())) {
      throw makeError(403, `Forbidden protected segment "${seg}" in workspace sidecar path`);
    }
    if (seg !== '.' && (seg.endsWith('.') || seg.endsWith(' '))) {
      throw makeError(403, `Forbidden trailing dot or space in path segment "${seg}"`);
    }
  }
}

export function resolveWorkspaceSidecarPath(scenePath, customRootOrRoots = null) {
  if (typeof scenePath !== 'string' || !scenePath.trim() || scenePath.includes('\0')) {
    throw makeError(400, 'Invalid scenePath for workspace sidecar');
  }
  if (/^[a-zA-Z]:(?![\\/])/.test(scenePath)) {
    throw makeError(403, 'Forbidden drive-relative scenePath');
  }
  // Check raw segments BEFORE path.resolve() so `.fremion/../scene.js` and `a/../b` are rejected!
  validateRawSegments(scenePath, 'scenePath');

  const absScenePath = path.resolve(scenePath);
  validateRawSegments(absScenePath, 'scenePath');

  const rawSceneDir = path.dirname(absScenePath);
  let dirStat;
  try {
    dirStat = fsSync.lstatSync(rawSceneDir);
  } catch (err) {
    throw makeError(404, `Scene directory not found: ${err?.message || rawSceneDir}`);
  }
  if (dirStat.isSymbolicLink()) {
    throw makeError(403, 'Scene directory must not be a symbolic link');
  }
  if (!dirStat.isDirectory()) {
    throw makeError(404, `Scene directory is not a directory: ${rawSceneDir}`);
  }

  const rootList = Array.isArray(customRootOrRoots)
    ? customRootOrRoots.filter((r) => typeof r === 'string' && r.trim())
    : (typeof customRootOrRoots === 'string' && customRootOrRoots.trim() ? [customRootOrRoots] : []);

  // Reject symlinks/hardlinks on rawSceneDir BEFORE canonicalizing so a symlinked dir
  // pointing to another directory *inside* realRoot is strictly rejected!
  let matchedRealRoot = null;
  if (rootList.length > 0) {
    let rawMatchedRoot = null;
    for (const rootEntry of rootList) {
      const resolvedRoot = path.resolve(rootEntry);
      const realRoot = canonicalizePath(resolvedRoot);
      if (isUnderDir(rawSceneDir, realRoot)) {
        rawMatchedRoot = realRoot;
        matchedRealRoot = realRoot;
        break;
      }
      if (isUnderDir(rawSceneDir, resolvedRoot)) {
        rawMatchedRoot = resolvedRoot;
        matchedRealRoot = realRoot;
        break;
      }
    }
    if (rawMatchedRoot) {
      assertNoSymlinkOrHardlink(rawSceneDir, rawMatchedRoot);
    }
  }

  const realSceneDir = canonicalizePath(rawSceneDir);

  if (rootList.length > 0) {
    const realRoots = rootList.map((r) => canonicalizePath(r));
    const finalRoot = matchedRealRoot && isUnderDir(realSceneDir, matchedRealRoot)
      ? matchedRealRoot
      : realRoots.find((rr) => isUnderDir(realSceneDir, rr));
    if (!finalRoot) {
      throw makeError(403, 'Scene directory escapes authorized workspace root');
    }
    assertNoSymlinkOrHardlink(realSceneDir, finalRoot);
  }

  const ext = path.extname(absScenePath);
  const stem = path.basename(absScenePath, ext);
  if (!stem || stem === '.' || stem === '..' || FORBIDDEN_CASE_SEGMENTS.has(stem.toLowerCase())) {
    throw makeError(400, `Invalid scene stem "${stem}" for workspace sidecar`);
  }
  const sidecarPath = path.join(realSceneDir, `${stem}.workspace.json`);
  if (!isUnderDir(sidecarPath, realSceneDir)) {
    throw makeError(403, 'Resolved workspace sidecar escapes scene directory');
  }
  assertNoSymlinkOrHardlink(sidecarPath, realSceneDir);
  return sidecarPath;
}

export class WorkspaceSidecarStore {
  constructor(opts = {}) {
    this.workspaceRoot = opts.workspaceRoot ? path.resolve(opts.workspaceRoot) : null;
    this.allowedRoots = Array.isArray(opts.allowedRoots) ? opts.allowedRoots.map((r) => path.resolve(r)) : null;
    this.getAllowedRoots = typeof opts.getAllowedRoots === 'function' ? opts.getAllowedRoots : null;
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
        return resolveWorkspaceSidecarPath(scenePath, roots);
      }
    }
    if (this.allowedRoots && this.allowedRoots.length > 0) {
      return resolveWorkspaceSidecarPath(scenePath, this.allowedRoots);
    }
    return resolveWorkspaceSidecarPath(scenePath, this.workspaceRoot);
  }

  async _readUnlocked(sidecarPath) {
    assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
    let raw;
    try {
      const stat = await fs.lstat(sidecarPath);
      if (stat.isSymbolicLink()) {
        throw makeError(403, 'Workspace sidecar must not be a symlink');
      }
      if (!stat.isFile()) {
        throw makeError(400, 'Workspace sidecar must be a regular file');
      }
      if (stat.nlink > 1) {
        throw makeError(403, 'Workspace sidecar must not be a hardlink');
      }
      if (stat.size > MAX_WORKSPACE_BYTES) {
        throw makeError(413, 'Workspace sidecar exceeds maximum size');
      }
      raw = await fs.readFile(sidecarPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return createDefaultWorkspaceSidecar(0);
      }
      throw err;
    }
    const parsed = parseSafeJson(raw, 'workspace sidecar');
    return validateWorkspaceSidecar(parsed);
  }

  async _writeAtomic(sidecarPath, data) {
    assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
    const dir = path.dirname(sidecarPath);
    const base = path.basename(sidecarPath);
    this._tempCounter += 1;
    const tmpPath = path.join(dir, `.${base}.${process.pid}.${this._tempCounter}.tmp`);
    const json = `${JSON.stringify(data, null, 2)}\n`;
    if (Buffer.byteLength(json, 'utf8') > MAX_WORKSPACE_BYTES) {
      throw makeError(413, 'Serialized workspace sidecar exceeds maximum size');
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
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  async load(scenePath) {
    const sidecarPath = this._resolve(scenePath);
    const data = await this._readUnlocked(sidecarPath);
    return { sidecarPath, workspace: cloneWorkspaceSidecar(data) };
  }

  async save(scenePath, payload, { expectedSeq } = {}) {
    const sidecarPath = this._resolve(scenePath);
    const key = `workspace:${normalizeKey(sidecarPath)}`;
    return this._enqueue(key, async () => {
      const current = await this._readUnlocked(sidecarPath);
      if (expectedSeq !== undefined && expectedSeq !== null && current.seq !== expectedSeq) {
        const err = makeError(409, `Workspace conflict: expected seq ${expectedSeq}, current seq is ${current.seq}`);
        err.currentSeq = current.seq;
        throw err;
      }
      const validated = validateWorkspaceSidecar(payload);
      const next = cloneWorkspaceSidecar(validated);
      next.seq = current.seq + 1;
      await this._writeAtomic(sidecarPath, next);
      return { sidecarPath, workspace: next };
    });
  }

  async patch(scenePath, patchPayload, { expectedSeq } = {}) {
    const sidecarPath = this._resolve(scenePath);
    const key = `workspace:${normalizeKey(sidecarPath)}`;
    return this._enqueue(key, async () => {
      const current = await this._readUnlocked(sidecarPath);
      if (expectedSeq !== undefined && expectedSeq !== null && current.seq !== expectedSeq) {
        const err = makeError(409, `Workspace conflict: expected seq ${expectedSeq}, current seq is ${current.seq}`);
        err.currentSeq = current.seq;
        throw err;
      }
      const next = mergeWorkspacePatch(current, patchPayload);
      const cloned = cloneWorkspaceSidecar(next);
      await this._writeAtomic(sidecarPath, cloned);
      return { sidecarPath, workspace: cloned };
    });
  }

  async reset(scenePath, { expectedSeq } = {}) {
    const sidecarPath = this._resolve(scenePath);
    const key = `workspace:${normalizeKey(sidecarPath)}`;
    return this._enqueue(key, async () => {
      const current = await this._readUnlocked(sidecarPath);
      if (expectedSeq !== undefined && expectedSeq !== null && current.seq !== expectedSeq) {
        const err = makeError(409, `Workspace conflict: expected seq ${expectedSeq}, current seq is ${current.seq}`);
        err.currentSeq = current.seq;
        throw err;
      }
      const next = cloneWorkspaceSidecar(createDefaultWorkspaceSidecar(current.seq + 1));
      await this._writeAtomic(sidecarPath, next);
      return { sidecarPath, workspace: next };
    });
  }
}

export default WorkspaceSidecarStore;

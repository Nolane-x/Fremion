/**
 * Fremion Studio — Shared Cross-OS Path Containment & Symlink Guard (`W12-M6`)
 *
 * Pure Node helper with zero external dependencies, reused across:
 * - `src/studio/w12/camera-sidecar-store.js`
 * - `src/studio/w12/asset-index-store.js`
 * - `src/studio/w12/design-system-store.js`
 * - `src/studio/w12/component-store.js`
 * - (and future `W12-M7` `motion-sidecar-store.js`)
 *
 * Guarantees:
 * - Rejects Windows extended/device prefixes (`\\?\`, `\\.\`, `//?/`, `//./`) with 403
 * - Rejects NUL bytes, `%00`, raw `..`, `%2e%2e`, drive-relative paths (`C:foo`),
 *   NTFS ADS (`:`), illegal chars `<>:"|?*`, trailing dots/spaces, Windows reserved
 *   names (`CON`, `PRN`, `AUX`, `NUL`, `COM0..9`, `LPT0..9`, `CONIN$`, `CONOUT$`, `CLOCK$`),
 *   and case-insensitive `.fremion` / `fremion.project.json` (plus optional extras)
 * - Uses `win32` + `darwin` case-folding on containment keys
 * - Handles uncanonicalized root aliases (macOS `/var` -> `/private/var`, Windows `8.3`
 *   short names, NTFS junctions `aliasRoot -> realRoot`) by canonicalizing only the
 *   outermost existing ancestor matching an authorized root, then walking EVERY
 *   remaining segment below that anchor via `lstatSync()` rejecting symlinks and
 *   hardlinks (`nlink > 1`) BEFORE canonicalizing the leaf
 * - Re-runs `validateRawSegments()` on the canonicalized path so symlinks targeting
 *   protected segments (`.fremion`, `fremion.project.json`, etc.) are always rejected 403
 */

import fsSync from 'node:fs';
import path from 'node:path';

import { canonicalizePath } from '../board-store.js';

export const ILLEGAL_SEGMENT_CHARS_RE = /[<>:"|?*]/;
export const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\s*\.|\s*$)/i;
export const DEFAULT_FORBIDDEN_SEGMENTS = Object.freeze(['.fremion', 'fremion.project.json']);

const EXTENDED_OR_DEVICE_PREFIX_RE = /^(?:\\\\[?.]|\/\/[?.])(?:[\\/]|$)/;
const DRIVE_RELATIVE_RE = /^[a-zA-Z]:(?![\\/])/;
const ENCODED_TRAVERSAL_RE = /%2e%2e|%00/i;
const DARWIN_SYSTEM_FIRMLINKS = new Set(['/var', '/tmp', '/etc']);

function makeError(statusCode, message) {
  const err = new Error(String(message ?? 'Invalid path').normalize('NFC'));
  err.statusCode = statusCode;
  return err;
}

export function normalizePathKey(p) {
  const abs = path.resolve(p);
  return (process.platform === 'win32' || process.platform === 'darwin') ? abs.toLowerCase() : abs;
}

export function isUnderDir(target, baseDir) {
  const nt = normalizePathKey(target);
  const nb = normalizePathKey(baseDir);
  if (nt === nb) return true;
  const sep = nb.endsWith(path.sep) ? '' : path.sep;
  return nt.startsWith(nb + sep);
}

export function isStrictlyUnderDir(target, baseDir) {
  const nt = normalizePathKey(target);
  const nb = normalizePathKey(baseDir);
  if (nt === nb) return false;
  const sep = nb.endsWith(path.sep) ? '' : path.sep;
  return nt.startsWith(nb + sep);
}

export function assertNoExtendedOrDevicePrefix(rawPath, label = 'path') {
  if (typeof rawPath === 'string' && EXTENDED_OR_DEVICE_PREFIX_RE.test(rawPath)) {
    throw makeError(403, `Forbidden extended or device path prefix in ${label}`);
  }
}

export function validateRawSegments(rawPath, label = 'path', opts = {}) {
  const {
    allowProtected = false,
    rejectDotAndEmpty = false,
    extraForbiddenSegments = null,
  } = opts;

  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw makeError(400, `Invalid ${label}`);
  }
  assertNoExtendedOrDevicePrefix(rawPath, label);
  if (DRIVE_RELATIVE_RE.test(rawPath)) {
    throw makeError(403, `Forbidden drive-relative ${label} or illegal character ":"`);
  }
  if (ENCODED_TRAVERSAL_RE.test(rawPath)) {
    throw makeError(403, `Forbidden encoded traversal in ${label}`);
  }

  const forbidden = new Set(DEFAULT_FORBIDDEN_SEGMENTS);
  if (extraForbiddenSegments) {
    for (const item of extraForbiddenSegments) {
      if (typeof item === 'string' && item) forbidden.add(item.toLowerCase());
    }
  }

  const stripped = rawPath.replace(/^[a-zA-Z]:[\\/]/, '').replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '');
  const parts = stripped.split(/[\\/]/);
  for (const seg of parts) {
    if (!seg) {
      if (rejectDotAndEmpty) {
        throw makeError(403, `Forbidden empty path segment in ${label}`);
      }
      continue;
    }
    if (seg === '.') {
      if (rejectDotAndEmpty) {
        throw makeError(403, `Forbidden dot path segment in ${label}`);
      }
      continue;
    }
    if (seg === '..') {
      throw makeError(403, `Forbidden path traversal in ${label}`);
    }
    if (ILLEGAL_SEGMENT_CHARS_RE.test(seg)) {
      if (seg.includes(':')) {
        throw makeError(403, `Forbidden NTFS alternate data stream or illegal character ":" in segment "${seg}" (${label})`);
      }
      throw makeError(403, `Forbidden illegal character in path segment "${seg}" (${label})`);
    }
    if (WINDOWS_RESERVED_BASENAME_RE.test(seg)) {
      throw makeError(403, `Forbidden reserved filename segment "${seg}" in ${label}`);
    }
    if (!allowProtected && forbidden.has(seg.toLowerCase())) {
      throw makeError(403, `Forbidden protected segment "${seg}" in ${label}`);
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      throw makeError(403, `Forbidden trailing dot or space in path segment "${seg}"`);
    }
  }
}

export function assertNoSymlinkOrHardlink(absPath, stopDir = null, label = 'sidecar path') {
  const normStop = stopDir ? normalizePathKey(stopDir) : null;
  const chain = [];
  let cur = path.resolve(absPath);
  while (true) {
    chain.push(cur);
    if (normStop && normalizePathKey(cur) === normStop) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  chain.reverse();

  for (let i = 0; i < chain.length; i += 1) {
    const segPath = chain[i];
    // Skip checking the stopDir itself when caller explicitly passed an already-authorized root alias
    if (i === 0 && normStop && normalizePathKey(segPath) === normStop) {
      continue;
    }
    if (!normStop && process.platform === 'darwin' && DARWIN_SYSTEM_FIRMLINKS.has(segPath)) {
      continue;
    }
    let st;
    try {
      st = fsSync.lstatSync(segPath);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') continue;
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw makeError(403, `Symlinks are forbidden for ${label}: ${path.basename(segPath)}`);
    }
    if (i === chain.length - 1 && statIsHardlink(st)) {
      throw makeError(403, `Hardlinks are forbidden for ${label}: ${path.basename(segPath)}`);
    }
  }
}

function statIsHardlink(st) {
  return Boolean(st && st.isFile() && st.nlink > 1);
}

/**
 * Walk every existing segment strictly below `anchorDir` (or from filesystem root when `anchorDir` is null)
 * rejecting symlinks (and hardlinks on regular files).
 */
export function walkRejectSymlinksBelow(targetPath, anchorDir = null, label = 'path', { includeLeaf = true } = {}) {
  const resolvedTarget = path.resolve(targetPath);
  if (anchorDir) {
    const resolvedAnchor = path.resolve(anchorDir);
    const rel = path.relative(resolvedAnchor, resolvedTarget);
    if (!rel) return;
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw makeError(403, `Path escapes anchor directory for ${label}`);
    }
    const segs = rel.split(path.sep).filter(Boolean);
    const limit = includeLeaf ? segs.length : Math.max(0, segs.length - 1);
    let cur = resolvedAnchor;
    for (let i = 0; i < limit; i += 1) {
      cur = path.join(cur, segs[i]);
      let st;
      try {
        st = fsSync.lstatSync(cur);
      } catch (err) {
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') break;
        throw err;
      }
      if (st.isSymbolicLink()) {
        throw makeError(403, `Symlinks are forbidden for ${label}: ${segs[i]}`);
      }
      if (i === segs.length - 1 && includeLeaf && statIsHardlink(st)) {
        throw makeError(403, `Hardlinks are forbidden for ${label}: ${segs[i]}`);
      }
    }
    return;
  }

  const chain = [];
  let cur = resolvedTarget;
  while (true) {
    chain.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  chain.reverse();
  const limit = includeLeaf ? chain.length : Math.max(0, chain.length - 1);
  for (let i = 0; i < limit; i += 1) {
    const segPath = chain[i];
    if (process.platform === 'darwin' && DARWIN_SYSTEM_FIRMLINKS.has(segPath)) {
      continue;
    }
    let st;
    try {
      st = fsSync.lstatSync(segPath);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') break;
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw makeError(403, `Symlinks are forbidden for ${label}: ${path.basename(segPath)}`);
    }
    if (i === chain.length - 1 && includeLeaf && statIsHardlink(st)) {
      throw makeError(403, `Hardlinks are forbidden for ${label}: ${path.basename(segPath)}`);
    }
  }
}

function buildAncestorsTopDown(absDir) {
  const out = [];
  let cur = path.resolve(absDir);
  while (true) {
    out.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  out.reverse();
  return out;
}

/**
 * Resolve & authorize `path.dirname(rawScenePath)` across OS root aliases
 * (macOS `/var` -> `/private/var`, Windows `8.3` short paths, NTFS junctions/symlinks)
 * WITHOUT collapsing symlinks nested strictly inside the authorized root!
 */
export function resolveAuthorizedSceneDir(rawScenePath, customRootOrRoots = null, opts = {}) {
  const {
    label = 'scenePath',
    extraForbiddenSegments = null,
    requireDirExists = false,
  } = opts;

  validateRawSegments(rawScenePath, label, { extraForbiddenSegments });
  const absScenePath = path.resolve(rawScenePath);
  validateRawSegments(absScenePath, label, { extraForbiddenSegments });

  const rawSceneDir = path.dirname(absScenePath);
  const rootList = Array.isArray(customRootOrRoots)
    ? customRootOrRoots.filter((r) => typeof r === 'string' && r.trim())
    : (typeof customRootOrRoots === 'string' && customRootOrRoots.trim() ? [customRootOrRoots] : []);

  let matchedAnchor = null;
  let matchedRealRoot = null;

  if (rootList.length > 0) {
    const rootEntries = rootList.map((r) => {
      const resolvedRoot = path.resolve(r);
      const realRoot = canonicalizePath(resolvedRoot);
      return {
        resolvedKey: normalizePathKey(resolvedRoot),
        realKey: normalizePathKey(realRoot),
        realRoot,
      };
    });

    // Walk ancestors from OUTERMOST (shallowest) to INNERMOST (leaf) so an internal
    // symlink looping back to `realRoot` or a nested tainted root never wins over the real root!
    const ancestors = buildAncestorsTopDown(rawSceneDir);
    for (const anc of ancestors) {
      const ancKey = normalizePathKey(anc);
      let ancCanonKey = null;
      const hit = rootEntries.find((entry) => {
        if (ancKey === entry.resolvedKey || ancKey === entry.realKey) return true;
        if (ancCanonKey === null) {
          ancCanonKey = normalizePathKey(canonicalizePath(anc));
        }
        return ancCanonKey === entry.realKey;
      });
      if (hit) {
        matchedAnchor = anc;
        matchedRealRoot = hit.realRoot;
        break;
      }
    }

    if (!matchedAnchor || !matchedRealRoot) {
      throw makeError(403, 'Scene directory escapes authorized workspace root');
    }

    // Walk every segment STRICTLY BELOW the matched root alias anchor BEFORE canonicalizing leaf!
    walkRejectSymlinksBelow(rawSceneDir, matchedAnchor, label, { includeLeaf: true });
  } else {
    // Null/empty root: walk every existing segment from filesystem root rejecting symlinks
    walkRejectSymlinksBelow(rawSceneDir, null, label, { includeLeaf: true });
  }

  if (requireDirExists) {
    let dirStat;
    try {
      dirStat = fsSync.lstatSync(rawSceneDir);
    } catch (err) {
      throw makeError(404, `Scene directory not found: ${err?.message || rawSceneDir}`);
    }
    if (dirStat.isSymbolicLink() && (!matchedAnchor || normalizePathKey(rawSceneDir) !== normalizePathKey(matchedAnchor))) {
      throw makeError(403, 'Scene directory must not be a symbolic link');
    }
    if (!dirStat.isDirectory()) {
      // Allow an authorized root alias symlink/junction that targets a real directory
      let targetStat;
      try {
        targetStat = fsSync.statSync(rawSceneDir);
      } catch (err) {
        throw makeError(404, `Scene directory not found: ${err?.message || rawSceneDir}`);
      }
      if (!targetStat.isDirectory()) {
        throw makeError(404, `Scene directory is not a directory: ${rawSceneDir}`);
      }
    }
  }

  const realSceneDir = canonicalizePath(rawSceneDir);
  // Re-validate segments AFTER canonicalization so symlinks/aliases targeting `.fremion`,
  // `fremion.project.json`, or `sequence.json` are ALWAYS rejected 403!
  validateRawSegments(realSceneDir, label, { extraForbiddenSegments });

  if (matchedRealRoot) {
    if (!isUnderDir(realSceneDir, matchedRealRoot)) {
      throw makeError(403, 'Scene directory escapes authorized workspace root');
    }
    walkRejectSymlinksBelow(realSceneDir, matchedRealRoot, label, { includeLeaf: true });
  }

  if (requireDirExists) {
    let realStat;
    try {
      realStat = fsSync.lstatSync(realSceneDir);
    } catch (err) {
      throw makeError(404, `Scene directory not found: ${err?.message || realSceneDir}`);
    }
    if (realStat.isSymbolicLink()) {
      throw makeError(403, 'Scene directory must not be a symbolic link');
    }
    if (!realStat.isDirectory()) {
      throw makeError(404, `Scene directory is not a directory: ${realSceneDir}`);
    }
  }

  return {
    absScenePath,
    rawSceneDir,
    realSceneDir,
    matchedAnchor,
    matchedRealRoot,
  };
}

export {
  canonicalizePath,
};

export default {
  ILLEGAL_SEGMENT_CHARS_RE,
  WINDOWS_RESERVED_BASENAME_RE,
  DEFAULT_FORBIDDEN_SEGMENTS,
  canonicalizePath,
  normalizePathKey,
  isUnderDir,
  isStrictlyUnderDir,
  assertNoExtendedOrDevicePrefix,
  validateRawSegments,
  assertNoSymlinkOrHardlink,
  walkRejectSymlinksBelow,
  resolveAuthorizedSceneDir,
};

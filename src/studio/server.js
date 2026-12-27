/**
 * Fremion Browser Studio — Local-First HTTP Server (`127.0.0.1`)
 *
 * Pre-validates scene existence, ESM syntax, and Composition contract BEFORE binding port.
 * Serves offline bundled fonts/KaTeX/SFX, `/src/*`, `/__scene_dir/*`, `/api/local-audio`,
 * `/api/scene`, `/api/scene-module`, `/api/excalidraw/{export,import}`, and `/api/events` SSE.
 */

import http from 'node:http';
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { LAYOUT } from '../core/palette.js';
import { resolveEasing } from '../core/easing.js';
import { mulMatrix, transformPoint } from '../core/node.js';
import { createDefaultAssetRegistry } from '../core/asset-registry.js';
import { Composition, normalizeSceneModule, resolveSceneMetadata } from '../core/composition.js';
import { Timeline } from '../core/timeline.js';
import { applyTruePeakLimiter, DEFAULT_TRUE_PEAK_DB, masterAudioBuffer } from '../audio/loudness.js';
import { createTimelineAudioBridge, OfflineMixer } from '../audio/offline-mixer.js';
import { SampleBank } from '../audio/sample-bank.js';
import { encodeWav } from '../audio/wav-encoder.js';
import { killPidTreeAsync } from '../render/cdp-client.js';
import { discoverFfmpegBinary } from '../render/ffmpeg-muxer.js';
import {
  applySidecarsToScene,
  captureSceneFrames,
  loadSceneDefinition,
  renderSceneThumbnail,
  resolveRenderRangeAndSection,
  resolveSceneSidecars,
} from '../render/headless-renderer.js';
import { auditSceneGeometry, runVisualAudit } from '../qa/visual-auditor.js';
import { auditAudioGraph, auditAudioMix } from '../qa/audio-auditor.js';
import { auditSimulations } from '../qa/sim-auditor.js';
import { auditAssets } from '../qa/asset-auditor.js';
import { computeWaveformPeaks } from './ui/waveform.js';
import { CollabStore } from './collab-store.js';
import { BoardStore, canonicalizePath, resolveBoardPath } from './board-store.js';
import {
  analyzeNodeEditability,
  applyContentSidecar,
  createEmptyContentSidecar,
  isOverrideKeyBlocked,
  validateContentSidecar,
} from './content-sidecar.js';
import { computeFrameBounds } from './ui/board-renderer.js';
import { registerStudioSession, unregisterStudioSession } from './session-discovery.js';
import { ProjectStore } from './w12/project-store.js';
import { createProjectRoutes } from './w12/project-routes.js';
import { SequenceStore } from './w12/sequence-store.js';
import { createSequenceRoutes } from './w12/sequence-routes.js';
import { WorkspaceSidecarStore } from './w12/workspace-sidecar-store.js';
import { createWorkspaceRoutes } from './w12/workspace-routes.js';
import { AssetIndexStore } from './w12/asset-index-store.js';
import { ComponentStore } from './w12/component-store.js';
import { DesignSystemStore } from './w12/design-system-store.js';
import { createLibraryRoutes } from './w12/library-routes.js';
import { CameraSidecarStore } from './w12/camera-sidecar-store.js';
import { createCameraRoutes } from './w12/camera-routes.js';
import { MotionSidecarStore } from './w12/motion-sidecar-store.js';
import { createMotionRoutes } from './w12/motion-routes.js';
import { RenderQueueStore } from './w12/render-queue-store.js';
import { createRenderQueueRoutes } from './w12/render-routes.js';
import { WorkspaceLayoutStore } from './w12/workspace-layout-store.js';
import { createWorkspaceLayoutRoutes } from './w12/workspace-layout-routes.js';
import { CompositorSidecarStore } from './w12/compositor-sidecar-store.js';
import { createCompositorRoutes } from './w12/compositor-routes.js';
import { GraphSidecarStore } from './w12/graph-sidecar-store.js';
import { createGraphRoutes } from './w12/graph-routes.js';
import { applyCompositorSidecar } from './w12/sidecars/compositor-sidecar.js';
import { applyGraphSidecar } from './w12/sidecars/graph-sidecar.js';
import { evaluateSidecarsAtFrame } from './w12/sidecars/sidecar-pipeline.js';
import {
  PROJECT_TEMPLATES,
  buildTemplateSceneSource,
  generateGeometryRepairProposals,
  scanWorkspaceAssets,
} from './collab-helpers.js';
import {
  ExcalidrawCodecError,
  excalidrawToSceneSpec,
  generateSceneModule,
  sceneToExcalidraw,
} from '../bridge/excalidraw-codec.js';

const STUDIO_DIR = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(STUDIO_DIR, 'ui');
const REPO_ROOT = path.resolve(STUDIO_DIR, '..', '..');
const MCP_ENTRY_PATH = path.join(REPO_ROOT, 'bin', 'fremion-mcp.js');

const CLIENT_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
function readClientId(req) {
  const raw = req?.headers?.['x-fremion-client-id'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return CLIENT_ID_RE.test(trimmed) ? trimmed : null;
}

const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
const MAX_COLLAB_BYTES = 1024 * 1024;
const SIDECAR_DEBOUNCE_MS = 80;
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const DATA_EXTS = new Set(['.json', '.geojson', '.topojson', '.srt', '.vtt']);
const JS_EXTS = new Set(['.js', '.mjs']);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DESKTOP_TOKEN_RE = /^[A-Za-z0-9._-]{8,256}$/;

function escapeHtmlAttr(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.topojson': 'application/topo+json; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function normalizePathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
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

function resolveContainedPath(baseDir, rawSubpath) {
  if (typeof rawSubpath !== 'string') return { error: 400 };
  if (rawSubpath.includes('\0') || /%00/i.test(rawSubpath)) return { error: 403 };
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawSubpath) || /%2e%2e/i.test(rawSubpath)) {
    return { error: 403 };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawSubpath);
  } catch {
    return { error: 400 };
  }

  if (decoded.includes('\0')) return { error: 403 };
  const normalizedSlashes = decoded.replace(/\\/g, '/');
  if (normalizedSlashes.startsWith('/') || /^[a-zA-Z]:/.test(normalizedSlashes)) {
    return { error: 403 };
  }

  const segments = normalizedSlashes.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return { error: 404 };
  if (segments.some((s) => s === '..' || s === '.')) {
    return { error: 403 };
  }

  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, ...segments);
  if (!isUnderDir(candidate, resolvedBase)) {
    return { error: 403 };
  }

  return { path: candidate, baseDir: resolvedBase };
}

async function assertRealContainment(filePath, baseDir, cachedRealBase = null) {
  const realBase = cachedRealBase || await fs.realpath(baseDir);
  const realFile = await fs.realpath(filePath);
  if (!isUnderDir(realFile, realBase)) {
    return null;
  }
  const st = await fs.stat(realFile);
  if (!st.isFile()) return null;
  return realFile;
}

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertAllowedObjectKeys(obj, allowedSet, label) {
  if (!isPlainObject(obj)) {
    throw makeHttpError(400, `${label} must be a JSON object`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_SIDECAR_KEYS.has(key) || FORBIDDEN_SIDECAR_KEYS.has(nfc(key))) {
      throw makeHttpError(400, `Forbidden key "${key}" in ${label}`);
    }
    if (!allowedSet.has(key)) {
      throw makeHttpError(400, `Unknown field "${key}" in ${label}`);
    }
  }
}

function assertNoForbiddenObjectKeys(value, label = 'payload', depth = 0) {
  if (depth > 32) {
    throw makeHttpError(400, `${label} exceeds maximum nesting depth`);
  }
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenObjectKeys(value[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) {
    throw makeHttpError(400, `${label} must contain only plain objects and arrays`);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_SIDECAR_KEYS.has(key) || FORBIDDEN_SIDECAR_KEYS.has(nfc(key))) {
      throw makeHttpError(400, `Forbidden key "${key}" in ${label}`);
    }
    assertNoForbiddenObjectKeys(value[key], `${label}.${key}`, depth + 1);
  }
}

function safeDecodePathParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw makeHttpError(400, 'Malformed URL parameter encoding');
  }
}

const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)(?:\s*\.|\s*$)/i;
const ILLEGAL_SEGMENT_CHARS_RE = /[<>:"|?*]/;

function isDefaultSidecarPath(sidecarPath, scenePath, kind) {
  return normalizePathKey(sidecarPath) === normalizePathKey(resolveSidecarPath(scenePath, kind));
}

/**
 * Canonical same-directory sidecar resolver for `<scene>.layout.json`, `<scene>.timings.json` & `<scene>.content.json`.
 * Rejects null bytes, `..` traversal, Windows reserved names in any segment, trailing dot/space segments,
 * drive-relative paths, NTFS ADS, cross-kind/non-`.<kind>.json` names, untrusted paths outside `sceneDir`,
 * any symbolic link (intermediate or final, default or custom), and hardlinks (`nlink > 1`).
 */
export function resolveSidecarPath(scenePath, kind, customPath = null) {
  if (typeof scenePath !== 'string' || !scenePath.trim() || scenePath.includes('\0')) {
    throw makeHttpError(400, 'Invalid scenePath for sidecar resolution');
  }
  if (kind !== 'layout' && kind !== 'timings' && kind !== 'content' && kind !== 'workspace' && kind !== 'design-system' && kind !== 'camera' && kind !== 'motion' && kind !== 'graph' && kind !== 'compositor') {
    throw new RangeError(`Sidecar kind must be "layout", "timings", "content", "workspace", "design-system", "camera", "motion", "graph", or "compositor", got ${String(kind)}`);
  }

  const requiredSuffix = `.${kind}.json`;
  const absScenePath = path.resolve(scenePath);
  const rawSceneDir = path.dirname(absScenePath);
  try {
    const dirStat = fsSync.statSync(rawSceneDir);
    if (!dirStat.isDirectory()) {
      throw makeHttpError(404, `Scene directory is not a directory: ${rawSceneDir}`);
    }
  } catch (err) {
    if (err?.statusCode) throw err;
    throw makeHttpError(404, `Scene directory not found: ${err?.message || rawSceneDir}`);
  }
  const realSceneDir = canonicalizePath(rawSceneDir);

  const ext = path.extname(absScenePath);
  const stem = path.basename(absScenePath, ext);
  const defaultPath = path.join(realSceneDir, `${stem}${requiredSuffix}`);

  let candidate = defaultPath;
  if (customPath !== undefined && customPath !== null && customPath !== '') {
    if (typeof customPath !== 'string' || customPath.includes('\0') || /%00/i.test(customPath)) {
      throw makeHttpError(403, 'Invalid sidecar path');
    }
    let decoded = customPath;
    try {
      decoded = decodeURIComponent(customPath);
    } catch {
      throw makeHttpError(400, 'Malformed sidecar path encoding');
    }
    if (
      decoded.includes('\0')
      || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decoded)
      || /%(?:2e|252e)/i.test(customPath)
      || /%(?:2e|2f|5c|00)/i.test(decoded)
    ) {
      throw makeHttpError(403, 'Forbidden path traversal in sidecar path');
    }
    if (decoded.endsWith('/') || decoded.endsWith('\\')) {
      throw makeHttpError(400, `Sidecar path for "${kind}" must not end with a directory separator`);
    }

    // Reject extended/device prefixes, drive-relative paths, and inspect every segment for illegal chars
    if (/^(?:\\\\[?.]|\/\/[?.])(?:[\\/]|$)/.test(decoded)) {
      throw makeHttpError(403, 'Forbidden extended or device path prefix in sidecar path');
    }
    if (/^[a-zA-Z]:(?![\\/])/.test(decoded)) {
      throw makeHttpError(403, `Forbidden drive-relative sidecar path or illegal character ":" in segment "${decoded}"`);
    }
    const withoutDriveRoot = decoded.replace(/^[a-zA-Z]:[\\/]/, '').replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '');

    // Inspect EVERY path segment (intermediate AND final) for illegal chars, Windows reserved names, or trailing dot/space
    const rawSegments = withoutDriveRoot.split(/[\\/]+/);
    for (const seg of rawSegments) {
      if (!seg) continue;
      if (seg === '..') {
        throw makeHttpError(403, 'Forbidden path traversal in sidecar path');
      }
      if (ILLEGAL_SEGMENT_CHARS_RE.test(seg)) {
        throw makeHttpError(403, `Forbidden illegal character in sidecar path segment "${seg}"`);
      }
      if (WINDOWS_RESERVED_BASENAME_RE.test(seg)) {
        throw makeHttpError(403, `Forbidden reserved filename segment "${seg}" in sidecar path`);
      }
      if (seg !== '.' && (seg.endsWith('.') || seg.endsWith(' '))) {
        throw makeHttpError(403, `Forbidden trailing dot or space in path segment "${seg}"`);
      }
    }

    const isWinDriveAbs = /^[a-zA-Z]:[\\/]/.test(decoded);
    if (isWinDriveAbs && process.platform !== 'win32') {
      throw makeHttpError(403, 'Sidecar path must reside inside active scene directory');
    }
    let resolvedCustom;
    if (path.isAbsolute(decoded)) {
      const absDecoded = path.resolve(decoded);
      // Canonicalize ancestor directory aliases (e.g. /var -> /private/var, Windows 8.3 short paths)
      // without resolving symlinks nested inside realSceneDir so the segment lstatSync check below
      // still rejects any symlink inside the scene directory.
      let matchedRealPrefix = null;
      let cur = absDecoded;
      const tail = [];
      const realSceneKey = normalizePathKey(realSceneDir);
      // Walk all the way up so we match the outermost ancestor alias (never collapsing an
      // internal symlink inside realSceneDir that loops back to realSceneDir itself).
      while (true) {
        if (normalizePathKey(canonicalizePath(cur)) === realSceneKey) {
          matchedRealPrefix = tail.length > 0 ? path.join(realSceneDir, ...[...tail].reverse()) : realSceneDir;
        }
        const parent = path.dirname(cur);
        if (parent === cur) break;
        tail.push(path.basename(cur));
        cur = parent;
      }
      resolvedCustom = matchedRealPrefix || absDecoded;
    } else {
      resolvedCustom = path.resolve(realSceneDir, decoded);
    }
    if (!isUnderDir(resolvedCustom, realSceneDir)) {
      throw makeHttpError(403, 'Sidecar path must reside inside active scene directory');
    }
    const baseName = path.basename(resolvedCustom).toLowerCase();
    if (!baseName.endsWith(requiredSuffix) || baseName.length <= requiredSuffix.length) {
      throw makeHttpError(400, `Sidecar path for "${kind}" must end with "${requiredSuffix}"`);
    }
    candidate = resolvedCustom;
  }

  if (!isUnderDir(candidate, realSceneDir)) {
    throw makeHttpError(403, 'Sidecar path escapes scene directory');
  }

  // Reject ANY symbolic link on intermediate directories OR the final target (default AND custom paths),
  // and reject hardlinked target files (`nlink > 1`) as defense-in-depth.
  const relToScene = path.relative(realSceneDir, candidate);
  const relSegments = relToScene.split(path.sep).filter(Boolean);
  let walkPath = realSceneDir;
  for (let i = 0; i < relSegments.length; i++) {
    walkPath = path.join(walkPath, relSegments[i]);
    let lst;
    try {
      lst = fsSync.lstatSync(walkPath);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') break;
      throw err;
    }
    if (lst.isSymbolicLink()) {
      throw makeHttpError(403, `Forbidden symbolic link in sidecar path: "${relSegments[i]}"`);
    }
    if (i === relSegments.length - 1 && lst.isFile() && lst.nlink > 1) {
      throw makeHttpError(403, 'Forbidden hardlinked sidecar file (nlink > 1)');
    }
  }

  const canonicalCandidate = canonicalizePath(candidate);
  if (!isUnderDir(canonicalCandidate, realSceneDir)) {
    throw makeHttpError(403, 'Sidecar canonical path escapes scene directory');
  }
  const canonicalBase = path.basename(canonicalCandidate).toLowerCase();
  if (!canonicalBase.endsWith(requiredSuffix) || canonicalBase.length <= requiredSuffix.length) {
    throw makeHttpError(400, `Sidecar path for "${kind}" must end with "${requiredSuffix}"`);
  }

  return canonicalCandidate;
}

const FORBIDDEN_SIDECAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SIDECAR_CAMERA3D_UPDATER_ID = '__fm_sidecar_camera3d';

function assertNoForbiddenLayoutOwnKeys(obj, label) {
  for (const rawKey of Object.getOwnPropertyNames(obj)) {
    const normKey = nfc(rawKey).trim();
    if (FORBIDDEN_SIDECAR_KEYS.has(rawKey) || FORBIDDEN_SIDECAR_KEYS.has(normKey)) {
      throw makeHttpError(400, `Forbidden ${label} "${rawKey}" in layout sidecar`);
    }
    if (!Object.prototype.propertyIsEnumerable.call(obj, rawKey)) {
      throw makeHttpError(400, `Non-enumerable ${label} "${rawKey}" is not allowed in layout sidecar`);
    }
  }
}

function collectStageMaxNearClipById(stage) {
  const maxNear = new Map();
  if (!stage) return maxNear;
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const nc = node.camera3d && typeof node.camera3d === 'object' && Number.isFinite(node.camera3d.nearClip)
      ? node.camera3d.nearClip
      : null;
    if (nc !== null) {
      for (const id of [nfc(node.id).trim(), nfc(node.meta?.fremion?.nodeId).trim()]) {
        if (!id) continue;
        const prev = maxNear.get(id);
        if (prev === undefined || nc > prev) maxNear.set(id, nc);
      }
    }
    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) walk(pNode);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return maxNear;
}

function buildNormalizedLayoutPatchMap(rawMap) {
  const norm = new Map();
  if (!rawMap || typeof rawMap !== 'object') return norm;
  for (const [rawKey, val] of Object.entries(rawMap)) {
    const key = nfc(rawKey).trim();
    if (!key || FORBIDDEN_SIDECAR_KEYS.has(rawKey) || FORBIDDEN_SIDECAR_KEYS.has(key)) continue;
    norm.set(key, val);
  }
  return norm;
}

export function validateLayoutSidecar(payload, opts = {}) {
  if (!isPlainObject(payload)) {
    throw makeHttpError(400, 'Layout sidecar must be a JSON object');
  }
  assertNoForbiddenLayoutOwnKeys(payload, 'top-level key');
  const allowedTop = new Set(['version', 'nodes', 'waypoints']);
  for (const key of Object.getOwnPropertyNames(payload)) {
    if (!allowedTop.has(key)) {
      throw makeHttpError(400, `Unknown top-level field in layout sidecar: "${key}"`);
    }
  }
  if (payload.version !== undefined && payload.version !== 1) {
    throw makeHttpError(400, `Layout sidecar version must be 1, got ${payload.version}`);
  }

  const maxNearClipById = opts?.stage ? collectStageMaxNearClipById(opts.stage) : null;
  const outNodes = {};
  if (payload.nodes !== undefined) {
    if (!isPlainObject(payload.nodes)) {
      throw makeHttpError(400, 'Layout sidecar "nodes" must be an object');
    }
    assertNoForbiddenLayoutOwnKeys(payload.nodes, 'node id');
    const allowedNodeProps = new Set(['x', 'y', 'scaleX', 'scaleY', 'rotation', 'camera3d']);
    const allowedCamera3dProps = new Set(['phi', 'theta', 'gamma', 'zoom', 'distance']);
    for (const [rawId, val] of Object.entries(payload.nodes)) {
      const id = nfc(rawId).trim();
      if (FORBIDDEN_SIDECAR_KEYS.has(rawId) || FORBIDDEN_SIDECAR_KEYS.has(id)) {
        throw makeHttpError(400, `Forbidden node id "${rawId}" in layout sidecar`);
      }
      if (!id || !isPlainObject(val)) {
        throw makeHttpError(400, `Invalid node transform entry "${rawId}"`);
      }
      assertNoForbiddenLayoutOwnKeys(val, `node transform property on "${id}"`);
      const clean = {};
      for (const [prop, num] of Object.entries(val)) {
        if (!allowedNodeProps.has(prop)) {
          throw makeHttpError(400, `Unknown node transform property "${prop}" on "${id}"`);
        }
        if (prop === 'camera3d') {
          if (!isPlainObject(num)) {
            throw makeHttpError(400, `Node "${id}".camera3d must be a plain object`);
          }
          assertNoForbiddenLayoutOwnKeys(num, `camera3d property on "${id}"`);
          const nearClip = maxNearClipById?.has(id) ? maxNearClipById.get(id) : 0.25;
          const cleanCam = {};
          for (const [cProp, cVal] of Object.entries(num)) {
            if (!allowedCamera3dProps.has(cProp)) {
              throw makeHttpError(400, `Unknown camera3d property "${cProp}" on "${id}"`);
            }
            if (typeof cVal !== 'number' || !Number.isFinite(cVal)) {
              throw makeHttpError(400, `Node "${id}".camera3d.${cProp} must be a finite number`);
            }
            if (cProp === 'zoom' && cVal <= 0) {
              throw makeHttpError(400, `Node "${id}".camera3d.zoom must be > 0, got ${cVal}`);
            }
            if (cProp === 'distance') {
              if (!opts?.stage && opts?.deferNearClip === true) {
                if (cVal <= 0) {
                  throw makeHttpError(400, `Node "${id}".camera3d.distance must be > 0, got ${cVal}`);
                }
              } else if (cVal <= nearClip) {
                throw makeHttpError(400, `Node "${id}".camera3d.distance (${cVal}) must be > nearClip (${nearClip})`);
              }
            }
            cleanCam[cProp] = cVal;
          }
          clean.camera3d = cleanCam;
          continue;
        }
        if (typeof num !== 'number' || !Number.isFinite(num)) {
          throw makeHttpError(400, `Node "${id}".${prop} must be a finite number`);
        }
        clean[prop] = num;
      }
      outNodes[id] = clean;
    }
  }

  const outWaypoints = {};
  if (payload.waypoints !== undefined) {
    if (!isPlainObject(payload.waypoints)) {
      throw makeHttpError(400, 'Layout sidecar "waypoints" must be an object');
    }
    assertNoForbiddenLayoutOwnKeys(payload.waypoints, 'waypoint id');
    const allowedWpProps = new Set(['x', 'y', 'zoom', 'rotation']);
    for (const [rawId, val] of Object.entries(payload.waypoints)) {
      const id = nfc(rawId).trim();
      if (FORBIDDEN_SIDECAR_KEYS.has(rawId) || FORBIDDEN_SIDECAR_KEYS.has(id)) {
        throw makeHttpError(400, `Forbidden waypoint id "${rawId}" in layout sidecar`);
      }
      if (!id || !isPlainObject(val)) {
        throw makeHttpError(400, `Invalid waypoint entry "${rawId}"`);
      }
      assertNoForbiddenLayoutOwnKeys(val, `waypoint property on "${id}"`);
      const clean = {};
      for (const [prop, num] of Object.entries(val)) {
        if (!allowedWpProps.has(prop)) {
          throw makeHttpError(400, `Unknown waypoint property "${prop}" on "${id}"`);
        }
        if (typeof num !== 'number' || !Number.isFinite(num)) {
          throw makeHttpError(400, `Waypoint "${id}".${prop} must be a finite number`);
        }
        if (prop === 'zoom' && (num <= 0.05 || num > 10)) {
          throw makeHttpError(400, `Waypoint "${id}".zoom must be in (0.05, 10], got ${num}`);
        }
        clean[prop] = num;
      }
      outWaypoints[id] = clean;
    }
  }

  return {
    version: 1,
    nodes: outNodes,
    waypoints: outWaypoints,
  };
}

export function validateTimingsSidecar(payload) {
  if (!isPlainObject(payload)) {
    throw makeHttpError(400, 'Timings sidecar must be a JSON object');
  }
  assertNoForbiddenObjectKeys(payload, 'timings sidecar');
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
  for (const key of Object.keys(payload)) {
    if (!allowedTop.has(key)) {
      throw makeHttpError(400, `Unknown top-level field in timings sidecar: "${key}"`);
    }
  }
  if (payload.version !== undefined && payload.version !== 1) {
    throw makeHttpError(400, `Timings sidecar version must be 1, got ${payload.version}`);
  }
  if (payload.fps !== undefined && (typeof payload.fps !== 'number' || !Number.isFinite(payload.fps) || payload.fps <= 0)) {
    throw makeHttpError(400, `Timings sidecar fps must be a positive finite number, got ${payload.fps}`);
  }
  for (const flag of ['replaceMarkers', 'replaceBeats', 'replaceChapters']) {
    if (payload[flag] !== undefined && typeof payload[flag] !== 'boolean') {
      throw makeHttpError(400, `Timings sidecar "${flag}" must be a boolean`);
    }
  }
  const MAX_TIMING_DELETE_IDS = 500;
  for (const delKey of ['deletedMarkers', 'deletedBeats', 'deletedChapters']) {
    if (payload[delKey] !== undefined) {
      if (!Array.isArray(payload[delKey])) {
        throw makeHttpError(400, `Timings sidecar "${delKey}" must be an array`);
      }
      if (payload[delKey].length > MAX_TIMING_DELETE_IDS) {
        throw makeHttpError(400, `Timings sidecar "${delKey}" exceeds maximum of ${MAX_TIMING_DELETE_IDS} entries`);
      }
      for (const item of payload[delKey]) {
        if (typeof item !== 'string' || !item.trim()) {
          throw makeHttpError(400, `Invalid entry in timings sidecar "${delKey}"`);
        }
      }
    }
  }

  const effectiveFps = typeof payload.fps === 'number' && Number.isFinite(payload.fps) && payload.fps > 0
    ? payload.fps
    : 60;

  if (payload.markers !== undefined) {
    if (Array.isArray(payload.markers)) {
      for (const m of payload.markers) {
        const nameOk = isPlainObject(m) && (
          (typeof m.name === 'string' && m.name.trim())
          || (typeof m.label === 'string' && m.label.trim())
        );
        const tVal = m?.time ?? m?.timeSec;
        const hasTime = (typeof tVal === 'number' && Number.isFinite(tVal) && tVal >= 0)
          || (typeof m?.frame === 'number' && Number.isFinite(m.frame) && m.frame >= 0);
        if (!nameOk || !hasTime) {
          throw makeHttpError(400, 'Invalid marker entry in timings sidecar');
        }
        if (m.previousName !== undefined && (typeof m.previousName !== 'string' || !m.previousName.trim())) {
          throw makeHttpError(400, 'Invalid marker previousName in timings sidecar');
        }
      }
    } else if (isPlainObject(payload.markers)) {
      for (const [k, v] of Object.entries(payload.markers)) {
        const isObj = isPlainObject(v);
        const t = typeof v === 'number' ? v : (isObj ? (v.time ?? v.timeSec) : undefined);
        const fr = isObj ? v.frame : undefined;
        const hasTime = (typeof t === 'number' && Number.isFinite(t) && t >= 0)
          || (typeof fr === 'number' && Number.isFinite(fr) && fr >= 0);
        if (!k.trim() || !hasTime) {
          throw makeHttpError(400, `Invalid marker entry "${k}" in timings sidecar`);
        }
      }
    } else {
      throw makeHttpError(400, 'Timings sidecar "markers" must be an array or object');
    }
  }

  if (payload.beats !== undefined) {
    if (!Array.isArray(payload.beats)) {
      throw makeHttpError(400, 'Timings sidecar "beats" must be an array');
    }
    for (const b of payload.beats) {
      if (!isPlainObject(b)) {
        throw makeHttpError(400, 'Invalid beat entry in timings sidecar');
      }
      const rawId = b.id !== undefined && b.id !== null
        ? b.id
        : (typeof b.name === 'string' && b.name.trim() ? b.name : null);
      const idOk = (typeof rawId === 'string' && rawId.trim().length > 0)
        || (typeof rawId === 'number' && Number.isFinite(rawId));
      if (!idOk) {
        throw makeHttpError(400, 'Invalid beat entry in timings sidecar');
      }
      const startVal = b.start ?? b.startSec;
      const endVal = b.end ?? b.endSec;
      const durVal = b.duration ?? b.durationSec;
      if (startVal !== undefined && (typeof startVal !== 'number' || !Number.isFinite(startVal) || startVal < 0)) {
        throw makeHttpError(400, `Invalid beat start on "${rawId}"`);
      }
      if (b.startFrame !== undefined && (typeof b.startFrame !== 'number' || !Number.isFinite(b.startFrame) || b.startFrame < 0)) {
        throw makeHttpError(400, `Invalid beat startFrame on "${rawId}"`);
      }
      if (endVal !== undefined && (typeof endVal !== 'number' || !Number.isFinite(endVal) || endVal < 0)) {
        throw makeHttpError(400, `Invalid beat end on "${rawId}"`);
      }
      if (durVal !== undefined && (typeof durVal !== 'number' || !Number.isFinite(durVal) || durVal <= 0)) {
        throw makeHttpError(400, `Invalid beat duration on "${rawId}": must be > 0`);
      }
      const resolvedStart = startVal !== undefined
        ? startVal
        : (b.startFrame !== undefined ? b.startFrame / effectiveFps : undefined);
      if (resolvedStart !== undefined && endVal !== undefined && endVal <= resolvedStart) {
        throw makeHttpError(400, `Beat "${rawId}" end (${endVal}) must be > start (${resolvedStart})`);
      }
      if (b.ease !== undefined && b.ease !== null) {
        try {
          resolveEasing(b.ease);
        } catch (err) {
          throw makeHttpError(400, `Invalid beat ease on "${rawId}": ${err?.message || String(b.ease)}`);
        }
      }
      if (b.previousId !== undefined && (typeof b.previousId !== 'string' || !b.previousId.trim())) {
        throw makeHttpError(400, 'Invalid beat previousId in timings sidecar');
      }
    }
  }

  if (payload.chapters !== undefined) {
    if (!Array.isArray(payload.chapters)) {
      throw makeHttpError(400, 'Timings sidecar "chapters" must be an array');
    }
    for (const ch of payload.chapters) {
      const titleOk = isPlainObject(ch) && (
        (typeof ch.title === 'string' && ch.title.trim())
        || (typeof ch.label === 'string' && ch.label.trim())
      );
      const tVal = ch?.time ?? ch?.startSec;
      const hasTime = (typeof tVal === 'number' && Number.isFinite(tVal) && tVal >= 0)
        || (typeof ch?.startFrame === 'number' && Number.isFinite(ch.startFrame) && ch.startFrame >= 0);
      if (!titleOk || !hasTime) {
        throw makeHttpError(400, 'Invalid chapter entry in timings sidecar');
      }
      const endVal = ch.end ?? ch.endSec;
      const durVal = ch.duration ?? ch.durationSec;
      if (endVal !== undefined && (typeof endVal !== 'number' || !Number.isFinite(endVal) || endVal < 0)) {
        throw makeHttpError(400, 'Invalid chapter end in timings sidecar');
      }
      if (durVal !== undefined && (typeof durVal !== 'number' || !Number.isFinite(durVal) || durVal <= 0)) {
        throw makeHttpError(400, 'Invalid chapter duration in timings sidecar: must be > 0');
      }
      const resolvedStart = typeof tVal === 'number' ? tVal : ch.startFrame / effectiveFps;
      if (endVal !== undefined && endVal <= resolvedStart) {
        throw makeHttpError(400, `Chapter "${ch.title ?? ch.label}" end (${endVal}) must be > start (${resolvedStart})`);
      }
      if (ch.previousTitle !== undefined && (typeof ch.previousTitle !== 'string' || !ch.previousTitle.trim())) {
        throw makeHttpError(400, 'Invalid chapter previousTitle in timings sidecar');
      }
    }
  }

  if (payload.tweens !== undefined) {
    if (!Array.isArray(payload.tweens)) {
      throw makeHttpError(400, 'Timings sidecar "tweens" must be an array');
    }
    for (const tw of payload.tweens) {
      if (!isPlainObject(tw)) {
        throw makeHttpError(400, 'Invalid tween entry in timings sidecar');
      }
    }
  }

  if (payload.voiceTracks !== undefined) {
    if (!Array.isArray(payload.voiceTracks)) {
      throw makeHttpError(400, 'Timings sidecar "voiceTracks" must be an array');
    }
    for (const vt of payload.voiceTracks) {
      if (!isPlainObject(vt)) {
        throw makeHttpError(400, 'Invalid voiceTrack entry in timings sidecar');
      }
      if (vt.time !== undefined && (typeof vt.time !== 'number' || !Number.isFinite(vt.time) || vt.time < 0)) {
        throw makeHttpError(400, 'Invalid voiceTrack time in timings sidecar');
      }
      if (vt.start !== undefined && (typeof vt.start !== 'number' || !Number.isFinite(vt.start) || vt.start < 0)) {
        throw makeHttpError(400, 'Invalid voiceTrack start in timings sidecar');
      }
      if (vt.durationSec !== undefined && (typeof vt.durationSec !== 'number' || !Number.isFinite(vt.durationSec) || vt.durationSec < 0)) {
        throw makeHttpError(400, 'Invalid voiceTrack durationSec in timings sidecar');
      }
      if (vt.volume !== undefined && (typeof vt.volume !== 'number' || !Number.isFinite(vt.volume) || vt.volume < 0)) {
        throw makeHttpError(400, 'Invalid voiceTrack volume in timings sidecar');
      }
      if (vt.index !== undefined && (!Number.isInteger(vt.index) || vt.index < 0)) {
        throw makeHttpError(400, 'Invalid voiceTrack index in timings sidecar');
      }
    }
  }

  return {
    ...payload,
    version: 1,
  };
}

export function extractSpatialContext(stage, timeline, sceneDef = null) {
  const swMeta = stage?.meta?.fremionSpatialWorld ?? stage?.meta?.spatialWorld ?? sceneDef?.spatialWorld ?? null;
  const zones = [];
  if (Array.isArray(swMeta?.zones) && swMeta.zones.length > 0) {
    for (const z of swMeta.zones) {
      if (!z) continue;
      zones.push({
        id: nfc(z.id || 'zone'),
        label: nfc(z.label || z.id || 'zone'),
        x: Number.isFinite(z.x) ? z.x : 0,
        y: Number.isFinite(z.y) ? z.y : 0,
        width: Number.isFinite(z.width) && z.width > 0 ? z.width : LAYOUT.width,
        height: Number.isFinite(z.height) && z.height > 0 ? z.height : LAYOUT.height,
        zoom: Number.isFinite(z.zoom) && z.zoom > 0 ? z.zoom : 1,
        accentColor: z.accentColor ?? null,
      });
    }
  } else if (stage?.root?.children) {
    for (const child of stage.root.children) {
      if (!child?.meta?.spatialZone && !child?.meta?.worldFrame) continue;
      zones.push({
        id: nfc(child.id),
        label: nfc(child.meta?.label || child.id),
        x: Number.isFinite(child.x) ? child.x : 0,
        y: Number.isFinite(child.y) ? child.y : 0,
        width: Number.isFinite(child.meta?.width) && child.meta.width > 0 ? child.meta.width : LAYOUT.width,
        height: Number.isFinite(child.meta?.height) && child.meta.height > 0 ? child.meta.height : LAYOUT.height,
        zoom: Number.isFinite(child.meta?.zoom) && child.meta.zoom > 0 ? child.meta.zoom : 1,
        accentColor: child.meta?.accentColor ?? null,
      });
    }
  }

  let waypoints = [];
  const rawWps = stage?.meta?.cameraJourney?.waypoints
    ?? swMeta?.waypoints
    ?? sceneDef?.waypoints
    ?? null;
  if (Array.isArray(rawWps) && rawWps.length > 0) {
    waypoints = rawWps.map((wp, idx) => ({
      id: nfc(wp.id || `wp_${String(idx + 1).padStart(2, '0')}`),
      zoneId: wp.zoneId != null ? nfc(wp.zoneId) : null,
      at: Number.isFinite(wp.at) ? wp.at : 0,
      flightDuration: Number.isFinite(wp.flightDuration) ? wp.flightDuration : 0,
      dwellDuration: Number.isFinite(wp.dwellDuration) ? wp.dwellDuration : 0,
      x: Number.isFinite(wp.x) ? wp.x : 0,
      y: Number.isFinite(wp.y) ? wp.y : 0,
      zoom: Number.isFinite(wp.zoom) && wp.zoom > 0 ? wp.zoom : 1,
      rotation: Number.isFinite(wp.rotation) ? wp.rotation : 0,
      pathArc: Number.isFinite(wp.pathArc) ? wp.pathArc : 0,
    }));
  } else if (timeline && stage?.camera && Array.isArray(timeline.tweens)) {
    const camTweens = timeline.tweens.filter((tw) => tw.target === stage.camera && (
      tw.props?.x !== undefined || tw.props?.y !== undefined || tw.props?.zoom !== undefined
    ));
    camTweens.forEach((tw, idx) => {
      waypoints.push({
        id: nfc(tw.label || `wp_${String(idx + 1).padStart(2, '0')}`),
        zoneId: null,
        at: Number.isFinite(tw.start) ? tw.start : 0,
        flightDuration: Number.isFinite(tw.duration) ? tw.duration : 0,
        dwellDuration: 0,
        x: Number.isFinite(tw.props?.x) ? tw.props.x : stage.camera.x,
        y: Number.isFinite(tw.props?.y) ? tw.props.y : stage.camera.y,
        zoom: Number.isFinite(tw.props?.zoom) ? tw.props.zoom : stage.camera.zoom,
        rotation: Number.isFinite(tw.props?.rotation) ? tw.props.rotation : stage.camera.rotation,
        pathArc: 0,
      });
    });
  }

  return {
    zones,
    waypoints,
    overviewCamera: swMeta?.overviewCamera ?? null,
  };
}

export function applyLayoutSidecar(stage, timeline, layout) {
  if (!layout || typeof layout !== 'object') return;

  const nodesMap = layout.nodes && typeof layout.nodes === 'object' ? layout.nodes : {};
  const wpMap = layout.waypoints && typeof layout.waypoints === 'object' ? layout.waypoints : {};
  const normNodesMap = buildNormalizedLayoutPatchMap(nodesMap);
  const normWpMap = buildNormalizedLayoutPatchMap(wpMap);

  if (stage) {
    const maxNearClipById = collectStageMaxNearClipById(stage);
    for (const [rawNodeId, rawPatch] of Object.entries(nodesMap)) {
      if (!rawPatch || typeof rawPatch !== 'object' || !rawPatch.camera3d || typeof rawPatch.camera3d !== 'object') {
        continue;
      }
      const nid = nfc(rawNodeId).trim();
      const nearClip = maxNearClipById.has(nid) ? maxNearClipById.get(nid) : 0.25;
      for (const cProp of ['phi', 'theta', 'gamma', 'zoom', 'distance']) {
        if (rawPatch.camera3d[cProp] === undefined) continue;
        const cVal = rawPatch.camera3d[cProp];
        if (typeof cVal !== 'number' || !Number.isFinite(cVal)) {
          throw makeHttpError(400, `Node "${nid}".camera3d.${cProp} must be a finite number`);
        }
        if (cProp === 'zoom' && cVal <= 0) {
          throw makeHttpError(400, `Node "${nid}".camera3d.zoom must be > 0, got ${cVal}`);
        }
        if (cProp === 'distance' && cVal <= nearClip) {
          throw makeHttpError(400, `Node "${nid}".camera3d.distance (${cVal}) must be > nearClip (${nearClip})`);
        }
      }
    }
  }

  const visited = new WeakSet();
  const walkAndApply = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const candidates = [nfc(node.id).trim(), nfc(node.meta?.fremion?.nodeId).trim()].filter(Boolean);
    let patch = null;
    for (const key of candidates) {
      if (normNodesMap.has(key)) {
        patch = normNodesMap.get(key);
        break;
      }
    }
    if (patch && typeof patch === 'object') {
      for (const prop of ['x', 'y', 'scaleX', 'scaleY', 'rotation']) {
        if (Number.isFinite(patch[prop])) {
          node[prop] = patch[prop];
          if (node._initialState && typeof node._initialState === 'object') {
            node._initialState[prop] = patch[prop];
          }
        }
      }
      if (node.camera3d && typeof node.camera3d === 'object') {
        if (patch.camera3d && typeof patch.camera3d === 'object') {
          const nearClip = Number.isFinite(node.camera3d.nearClip) ? node.camera3d.nearClip : 0.25;
          const camEntries = [];
          for (const cProp of ['phi', 'theta', 'gamma', 'zoom', 'distance']) {
            if (patch.camera3d[cProp] !== undefined) {
              const cVal = patch.camera3d[cProp];
              if (typeof cVal !== 'number' || !Number.isFinite(cVal)) {
                throw makeHttpError(400, `Node "${node.id}".camera3d.${cProp} must be a finite number`);
              }
              if (cProp === 'zoom' && cVal <= 0) {
                throw makeHttpError(400, `Node "${node.id}".camera3d.zoom must be > 0, got ${cVal}`);
              }
              if (cProp === 'distance' && cVal <= nearClip) {
                throw makeHttpError(400, `Node "${node.id}".camera3d.distance (${cVal}) must be > nearClip (${nearClip})`);
              }
              node.camera3d[cProp] = cVal;
              if (node.camera3d._initialState && typeof node.camera3d._initialState === 'object') {
                node.camera3d._initialState[cProp] = cVal;
              }
              if (node._initialCamera3d && typeof node._initialCamera3d === 'object') {
                node._initialCamera3d[cProp] = cVal;
              }
              if (node._initialState && typeof node._initialState === 'object') {
                node._initialState[cProp] = cVal;
              }
              camEntries.push([cProp, cVal]);
            }
          }
          if (camEntries.length > 0 && typeof node.addUpdater === 'function') {
            node.addUpdater((n) => {
              if (!n?.camera3d) return;
              for (let i = 0; i < camEntries.length; i++) {
                n.camera3d[camEntries[i][0]] = camEntries[i][1];
              }
            }, { priority: -1e9, id: SIDECAR_CAMERA3D_UPDATER_ID });
          } else if (typeof node.removeUpdater === 'function') {
            node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
          }
        } else if (typeof node.removeUpdater === 'function') {
          node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
        }
      }
      if (typeof node.invalidateBounds === 'function') {
        node.invalidateBounds();
      }
    } else if (node.camera3d && typeof node.removeUpdater === 'function') {
      node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
    }
    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) {
        walkAndApply(pNode);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walkAndApply(child);
      }
    }
  };

  if (stage) {
    walkAndApply(stage.root);
    walkAndApply(stage.hud);
    if (timeline && typeof timeline.registerRoot === 'function') {
      if (stage.root && !timeline._rootNodes?.has(stage.root)) {
        timeline.registerRoot(stage.root);
      }
      if (stage.hud && !timeline._rootNodes?.has(stage.hud)) {
        timeline.registerRoot(stage.hud);
      }
    }
  }

  const wpLists = [
    stage?.meta?.cameraJourney?.waypoints,
    stage?.meta?.fremionSpatialWorld?.waypoints,
    stage?.meta?.spatialWorld?.waypoints,
  ];
  for (const list of wpLists) {
    if (!Array.isArray(list)) continue;
    for (const wp of list) {
      if (!wp || !wp.id) continue;
      const wpKey = nfc(wp.id).trim();
      const patch = normWpMap.get(wpKey) ?? null;
      if (!patch || typeof patch !== 'object') continue;
      if (Number.isFinite(patch.x)) wp.x = patch.x;
      if (Number.isFinite(patch.y)) wp.y = patch.y;
      if (Number.isFinite(patch.zoom) && patch.zoom > 0.05 && patch.zoom <= 10) wp.zoom = patch.zoom;
      if (Number.isFinite(patch.rotation)) wp.rotation = patch.rotation;
    }
  }

  if (timeline && stage?.camera && Array.isArray(timeline.tweens)) {
    const camTweens = timeline.tweens.filter((tw) => tw.target === stage.camera);
    camTweens.forEach((tw, idx) => {
      const key = nfc(tw.label || `wp_${String(idx + 1).padStart(2, '0')}`).trim();
      const patch = normWpMap.get(key) ?? null;
      if (!patch || typeof patch !== 'object') return;
      if (Number.isFinite(patch.x) && tw.props.x !== undefined) tw.props.x = patch.x;
      if (Number.isFinite(patch.y) && tw.props.y !== undefined) tw.props.y = patch.y;
      if (Number.isFinite(patch.zoom) && tw.props.zoom !== undefined) tw.props.zoom = patch.zoom;
      if (Number.isFinite(patch.rotation) && tw.props.rotation !== undefined) tw.props.rotation = patch.rotation;
    });
  }

  if (timeline && typeof timeline.bake === 'function') {
    timeline.bake();
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.byteLength,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': body.byteLength,
    ...extraHeaders,
  });
  res.end(body);
}

async function readRequestBody(req, maxBytes = MAX_IMPORT_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error(`Request body exceeded ${maxBytes} bytes`);
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function normalizeSceneModuleExports(mod, fallbackId, opts = {}) {
  if (!mod || typeof mod !== 'object') {
    throw new Error('Invalid scene contract: module must export an object');
  }
  const rawDef = normalizeSceneModule(mod);

  if (!rawDef || typeof rawDef.setup !== 'function') {
    throw new Error('Invalid scene contract: missing setup(ctx) function');
  }

  const meta = await resolveSceneMetadata(rawDef, {
    props: opts.props,
    scenePath: opts.scenePath,
    fallbackId: fallbackId || 'fremion_scene',
  });

  return {
    ...rawDef,
    id: nfc(meta.id || fallbackId || 'fremion_scene'),
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationInFrames: meta.durationInFrames,
    defaultProps: meta.defaultProps,
    props: meta.props,
    _resolvedProps: meta.props,
    sections: meta.sections ?? [],
    hasDynamicMetadata: meta.hasDynamicMetadata,
  };
}

/**
 * Pre-bind scene validation: verifies file existence, ESM syntax/imports, and Composition contract.
 */
export async function validateStudioScene(scenePath, opts = {}) {
  if (typeof scenePath !== 'string' || !scenePath.trim()) {
    throw new TypeError('Scene path must be a non-empty string');
  }

  const absScenePath = path.resolve(scenePath);
  let st;
  try {
    st = await fs.stat(absScenePath);
  } catch (err) {
    throw new Error(`Scene file not found (${err.code || 'ENOENT'}): "${absScenePath}"`, { cause: err });
  }
  if (!st.isFile()) {
    throw new Error(`Scene path is not a file: "${absScenePath}"`);
  }

  const bust = `${process.hrtime.bigint()}`;
  const fileUrl = `${pathToFileURL(absScenePath).href}?fm_validate=${bust}`;
  const mod = await import(fileUrl);
  const fallbackId = path.basename(absScenePath, path.extname(absScenePath));
  const sceneDef = await normalizeSceneModuleExports(mod, fallbackId, {
    scenePath: absScenePath,
    props: opts?.props,
  });

  return {
    absScenePath,
    sceneDir: path.dirname(absScenePath),
    sceneDef,
  };
}

function mapResolvedLocalPath(fsPath, { repoRoot, sceneDir, allowedSceneDeps, allowedLocalAudio }) {
  let realFsPath = fsPath;
  try {
    realFsPath = canonicalizePath(fsPath);
  } catch {
    realFsPath = fsPath;
  }
  const srcRoot = canonicalizePath(path.join(repoRoot, 'src'));
  const assetsRoot = canonicalizePath(path.join(repoRoot, 'assets'));

  if (isUnderDir(realFsPath, srcRoot)) {
    return `/src/${toPosixRel(srcRoot, realFsPath)}`;
  }
  if (isUnderDir(realFsPath, assetsRoot)) {
    return `/assets/${toPosixRel(assetsRoot, realFsPath)}`;
  }
  if (sceneDir && isUnderDir(fsPath, sceneDir)) {
    return `/__scene_dir/${toPosixRel(sceneDir, fsPath)}`;
  }

  const ext = path.extname(fsPath).toLowerCase();
  if (AUDIO_EXTS.has(ext)) {
    allowedLocalAudio.add(normalizePathKey(fsPath));
    return `/api/local-audio?path=${encodeURIComponent(fsPath)}`;
  }
  if (JS_EXTS.has(ext)) {
    const hash = createHash('sha256').update(normalizePathKey(fsPath)).digest('hex').slice(0, 12);
    allowedSceneDeps.set(hash, path.resolve(fsPath));
    return `/api/scene-dep/${hash}/${path.basename(fsPath)}`;
  }
  return null;
}

function rewriteStringValue(val, ctx) {
  if (!val || typeof val !== 'string') return null;

  if (/^file:\/\/\//i.test(val)) {
    try {
      const fsPath = path.resolve(fileURLToPath(val));
      return mapResolvedLocalPath(fsPath, ctx);
    } catch {
      return null;
    }
  }

  if (val.startsWith('./') || val.startsWith('../')) {
    if (!ctx.sceneDir) return null;
    const ext = path.extname(val.split('?')[0].split('#')[0]).toLowerCase();
    if (JS_EXTS.has(ext) || AUDIO_EXTS.has(ext) || IMAGE_EXTS.has(ext) || DATA_EXTS.has(ext)) {
      const fsPath = path.resolve(ctx.sceneDir, val);
      return mapResolvedLocalPath(fsPath, ctx);
    }
    return null;
  }

  const ext = path.extname(val.split('?')[0].split('#')[0]).toLowerCase();
  const isAbsWin = /^[a-zA-Z]:[\\/]/.test(val);
  const isAbsPosix = val.startsWith('/') && !val.startsWith('/src/') && !val.startsWith('/assets/') && !val.startsWith('/api/') && !val.startsWith('/__scene_dir/');
  if ((isAbsWin || isAbsPosix) && (AUDIO_EXTS.has(ext) || IMAGE_EXTS.has(ext) || DATA_EXTS.has(ext))) {
    const fsPath = path.resolve(val);
    return mapResolvedLocalPath(fsPath, ctx);
  }

  return null;
}

function parseJsStringToken(source, startIdx) {
  const quote = source[startIdx];
  let i = startIdx + 1;
  let value = '';
  while (i < source.length) {
    const ch = source[i];
    if (ch === quote) {
      return { endIdx: i + 1, value, closed: true };
    }
    if (ch === '\n' || ch === '\r') {
      return { endIdx: i, value, closed: false };
    }
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === 'n') value += '\n';
      else if (next === 'r') value += '\r';
      else if (next === 't') value += '\t';
      else if (next === 'b') value += '\b';
      else if (next === 'f') value += '\f';
      else if (next === '0') value += '\0';
      else if (next === 'x' && i + 3 < source.length) {
        const hex = source.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          value += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          continue;
        }
        value += next;
      } else if (next === 'u' && i + 5 < source.length) {
        const hex = source.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          value += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
        value += next;
      } else {
        value += next;
      }
      i += 2;
      continue;
    }
    value += ch;
    i += 1;
  }
  return { endIdx: i, value, closed: false };
}

function rewriteModuleForBrowser(rawSource, ctx) {
  let out = '';
  let i = 0;

  while (i < rawSource.length) {
    const ch = rawSource[i];

    // Skip single-line comments
    if (ch === '/' && rawSource[i + 1] === '/') {
      const nl = rawSource.indexOf('\n', i);
      if (nl === -1) {
        out += rawSource.slice(i);
        break;
      }
      out += rawSource.slice(i, nl + 1);
      i = nl + 1;
      continue;
    }

    // Skip block comments
    if (ch === '/' && rawSource[i + 1] === '*') {
      const end = rawSource.indexOf('*/', i + 2);
      if (end === -1) {
        out += rawSource.slice(i);
        break;
      }
      out += rawSource.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const tok = parseJsStringToken(rawSource, i);
      if (tok.closed) {
        const rewritten = rewriteStringValue(tok.value, ctx);
        if (rewritten !== null) {
          out += JSON.stringify(rewritten);
          i = tok.endIdx;
          continue;
        }
      }
      out += rawSource.slice(i, tok.endIdx);
      i = tok.endIdx;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Also rewrite any bare file:/// URLs inside template literals
  out = out.replace(/file:\/\/\/[^'"`\s)$]+/gi, (match) => {
    const rewritten = rewriteStringValue(match, ctx);
    return rewritten ?? match;
  });

  return out;
}

function collectAudioWhitelistFromTimeline(timeline, allowedLocalAudio) {
  if (!timeline) return;
  for (const ev of timeline.sfxEvents || []) {
    if (typeof ev?.sampleId === 'string' && ev.sampleId.trim()) {
      const s = ev.sampleId.trim();
      if (!/^(https?:|data:|blob:|\/)/i.test(s)) {
        allowedLocalAudio.add(normalizePathKey(s));
      }
    }
  }
  for (const v of timeline.voiceTracks || []) {
    const p = v?.audioPath ?? v?.adapterResult?.audioPath ?? v?.src;
    if (typeof p === 'string' && p.trim() && !/^(https?:|data:|blob:|\/)/i.test(p.trim())) {
      allowedLocalAudio.add(normalizePathKey(p.trim()));
    }
  }
  for (const b of timeline.bgmTracks || []) {
    const p = b?.audioPath ?? b?.src;
    if (typeof p === 'string' && p.trim() && !/^(https?:|data:|blob:|\/)/i.test(p.trim())) {
      allowedLocalAudio.add(normalizePathKey(p.trim()));
    }
  }
}

function serializeStageNodes(stage, camera, width, height, t) {
  const nodes = [];
  if (!stage) return nodes;
  const visited = new WeakSet();

  const computeHostedBounds = (node, hostMat, hostParallax) => {
    if (!hostMat) {
      return typeof node.getScreenBounds === 'function'
        ? node.getScreenBounds(camera, width, height, t)
        : { x: 0, y: 0, width: 0, height: 0 };
    }
    const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
    const camMat = camera
      ? camera.getTransformMatrix(width, height, t, effParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const worldMat = typeof node.getWorldMatrix === 'function'
      ? mulMatrix(hostMat, node.getWorldMatrix())
      : hostMat;
    const screenMat = mulMatrix(camMat, worldMat);
    const lb = typeof node.getLocalBounds === 'function'
      ? node.getLocalBounds(t, camera ? { camera } : stage)
      : { x: 0, y: 0, width: 0, height: 0 };
    const lx = lb?.x ?? 0;
    const ly = lb?.y ?? 0;
    const lw = lb?.width ?? 0;
    const lh = lb?.height ?? 0;
    const p1 = transformPoint(screenMat, lx, ly);
    const p2 = transformPoint(screenMat, lx + lw, ly);
    const p3 = transformPoint(screenMat, lx + lw, ly + lh);
    const p4 = transformPoint(screenMat, lx, ly + lh);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
    return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
  };

  const walk = (node, layer, hostMat = null, hostParallax = null) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    if (node.id !== 'stage_root' && node.id !== 'stage_hud') {
      let bounds = { x: 0, y: 0, width: 0, height: 0 };
      try {
        bounds = computeHostedBounds(node, hostMat, hostParallax);
      } catch {
        bounds = { x: 0, y: 0, width: 0, height: 0 };
      }
      nodes.push({
        id: nfc(node.id),
        nodeId: nfc(node.meta?.fremion?.nodeId ?? node.id),
        type: nfc(node.constructor?.name || node.type || 'Node'),
        layer,
        x: Number.isFinite(node.x) ? node.x : 0,
        y: Number.isFinite(node.y) ? node.y : 0,
        opacity: Number.isFinite(node.opacity) ? node.opacity : 1,
        visible: node.visible !== false,
        ...(typeof node.text === 'string' ? { text: nfc(node.text) } : {}),
        ...(typeof node.latex === 'string' ? { latex: nfc(node.latex) } : {}),
        bounds: {
          x: Number.isFinite(bounds?.x) ? bounds.x : 0,
          y: Number.isFinite(bounds?.y) ? bounds.y : 0,
          width: Number.isFinite(bounds?.width) ? bounds.width : 0,
          height: Number.isFinite(bounds?.height) ? bounds.height : 0,
        },
      });
    }
    if (node._planeNodes instanceof Map) {
      const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
      const mpmMat = typeof node.getWorldMatrix === 'function'
        ? node.getWorldMatrix()
        : [1, 0, 0, 1, node.x ?? 0, node.y ?? 0];
      const baseHostMat = hostMat ? mulMatrix(hostMat, mpmMat) : mpmMat;
      const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
      for (const [pId, pNode] of node._planeNodes.entries()) {
        const planeSpec = planeMap?.get(pId);
        let dx = 0;
        let dy = 0;
        if (planeSpec && typeof node._computePlaneParallaxOffset === 'function') {
          const off = node._computePlaneParallaxOffset(planeSpec, stage, t);
          dx = Number.isFinite(off?.dx) ? off.dx : 0;
          dy = Number.isFinite(off?.dy) ? off.dy : 0;
        }
        const px = (Number.isFinite(planeSpec?.x) ? planeSpec.x : 0) + dx;
        const py = (Number.isFinite(planeSpec?.y) ? planeSpec.y : 0) + dy;
        const nextHostMat = mulMatrix(baseHostMat, [1, 0, 0, 1, px, py]);
        walk(pNode, layer, nextHostMat, effParallax);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child, layer, hostMat, hostParallax);
      }
    }
  };

  walk(stage.root, 'world');
  walk(stage.hud, 'hud');
  return nodes;
}

function captureStageLayoutSnapshot(stage, timeline) {
  const nodes = [];
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const existingCamUpdater = Array.isArray(node._updaters)
      ? (node._updaters.find((u) => u && u.id === SIDECAR_CAMERA3D_UPDATER_ID)?.fn ?? null)
      : null;
    nodes.push({
      node,
      x: node.x,
      y: node.y,
      scaleX: node.scaleX,
      scaleY: node.scaleY,
      rotation: node.rotation,
      camera3d: node.camera3d && typeof node.camera3d === 'object'
        ? {
            phi: node.camera3d.phi,
            theta: node.camera3d.theta,
            gamma: node.camera3d.gamma,
            zoom: node.camera3d.zoom,
            distance: node.camera3d.distance,
          }
        : null,
      sidecarCamera3dUpdaterFn: existingCamUpdater,
      initialState: node._initialState && typeof node._initialState === 'object'
        ? {
            x: node._initialState.x,
            y: node._initialState.y,
            scaleX: node._initialState.scaleX,
            scaleY: node._initialState.scaleY,
            rotation: node._initialState.rotation,
            ...(node.camera3d && typeof node.camera3d === 'object'
              ? {
                  phi: node._initialState.phi,
                  theta: node._initialState.theta,
                  gamma: node._initialState.gamma,
                  zoom: node._initialState.zoom,
                  distance: node._initialState.distance,
                }
              : {}),
          }
        : null,
    });
    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) walk(pNode);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  if (stage) {
    walk(stage.root);
    walk(stage.hud);
  }
  const wpLists = [
    stage?.meta?.cameraJourney?.waypoints,
    stage?.meta?.fremionSpatialWorld?.waypoints,
    stage?.meta?.spatialWorld?.waypoints,
  ].filter(Array.isArray);
  const waypoints = [];
  for (const list of wpLists) {
    for (const wp of list) {
      if (wp && typeof wp === 'object') {
        waypoints.push({ wp, x: wp.x, y: wp.y, zoom: wp.zoom, rotation: wp.rotation });
      }
    }
  }
  const camTweens = [];
  if (timeline && stage?.camera && Array.isArray(timeline.tweens)) {
    for (const tw of timeline.tweens) {
      if (tw && tw.target === stage.camera && tw.props) {
        camTweens.push({
          props: tw.props,
          x: tw.props.x,
          y: tw.props.y,
          zoom: tw.props.zoom,
          rotation: tw.props.rotation,
        });
      }
    }
  }
  return { nodes, waypoints, camTweens };
}

function restoreStageLayoutSnapshot(snap, timeline) {
  if (!snap) return;
  for (const item of snap.nodes) {
    const { node, initialState } = item;
    node.x = item.x;
    node.y = item.y;
    node.scaleX = item.scaleX;
    node.scaleY = item.scaleY;
    node.rotation = item.rotation;
    if (initialState && node._initialState && typeof node._initialState === 'object') {
      node._initialState.x = initialState.x;
      node._initialState.y = initialState.y;
      node._initialState.scaleX = initialState.scaleX;
      node._initialState.scaleY = initialState.scaleY;
      node._initialState.rotation = initialState.rotation;
    }
    if (item.camera3d && node.camera3d && typeof node.camera3d === 'object') {
      for (const cProp of ['phi', 'theta', 'gamma', 'zoom', 'distance']) {
        if (Number.isFinite(item.camera3d[cProp])) {
          node.camera3d[cProp] = item.camera3d[cProp];
          if (node.camera3d._initialState && typeof node.camera3d._initialState === 'object') {
            node.camera3d._initialState[cProp] = item.camera3d[cProp];
          }
          if (node._initialCamera3d && typeof node._initialCamera3d === 'object') {
            node._initialCamera3d[cProp] = item.camera3d[cProp];
          }
          if (node._initialState && typeof node._initialState === 'object') {
            node._initialState[cProp] = Number.isFinite(initialState?.[cProp]) ? initialState[cProp] : item.camera3d[cProp];
          }
        }
      }
      if (typeof item.sidecarCamera3dUpdaterFn === 'function' && typeof node.addUpdater === 'function') {
        node.addUpdater(item.sidecarCamera3dUpdaterFn, { priority: -1e9, id: SIDECAR_CAMERA3D_UPDATER_ID });
      } else if (typeof node.removeUpdater === 'function') {
        node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
      }
    }
    if (typeof node.invalidateBounds === 'function') {
      node.invalidateBounds();
    }
  }
  for (const item of snap.waypoints) {
    item.wp.x = item.x;
    item.wp.y = item.y;
    item.wp.zoom = item.zoom;
    item.wp.rotation = item.rotation;
  }
  for (const item of snap.camTweens) {
    item.props.x = item.x;
    item.props.y = item.y;
    item.props.zoom = item.zoom;
    item.props.rotation = item.rotation;
  }
  timeline?.bake?.();
}

async function evaluateSceneInNode(sceneDef) {
  const comp = new Composition(sceneDef);
  const timeline = new Timeline({
    fps: comp.fps,
    seed: 1337,
    duration: comp.durationInFrames / comp.fps,
  });
  const audio = createTimelineAudioBridge(timeline);
  const compCtx = await comp.setup(sceneDef.props ?? sceneDef.defaultProps ?? {}, {
    timeline,
    audio,
    readyOptions: { checkFonts: false, checkMedia: false },
  });
  comp.evaluate(0, compCtx);
  return { comp, compCtx };
}

/**
 * Start the Fremion Browser Studio HTTP server bound strictly to `127.0.0.1`.
 */
export async function startStudioServer(scenePath, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const port = options.port ?? 4173;
  const rawHost = options.host ?? '127.0.0.1';
  const hostStr = String(rawHost).trim();
  const listenHost = hostStr === '[::1]' ? '::1' : hostStr;
  const urlHost = listenHost.includes(':') && !listenHost.startsWith('[') ? `[${listenHost}]` : listenHost;

  const desktopMode = options.desktopMode !== undefined
    ? Boolean(options.desktopMode)
    : Boolean(options.desktopToken);

  if (desktopMode && !LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
    throw new RangeError(`Desktop Studio host must be loopback, got "${rawHost}"`);
  }

  let desktopToken = null;
  if (options.desktopToken !== undefined && options.desktopToken !== null) {
    if (typeof options.desktopToken !== 'string' || !options.desktopToken.trim()) {
      throw new TypeError('Studio desktopToken must be a non-empty string');
    }
    if (!DESKTOP_TOKEN_RE.test(options.desktopToken)) {
      throw new RangeError('Invalid Studio desktopToken: expected 8..256 characters matching [A-Za-z0-9._-]');
    }
    desktopToken = options.desktopToken;
  } else if (desktopMode) {
    desktopToken = randomBytes(32).toString('hex');
  }

  let agentToken = null;
  if (options.agentToken !== undefined && options.agentToken !== null) {
    if (typeof options.agentToken !== 'string' || !options.agentToken.trim()) {
      throw new TypeError('Studio agentToken must be a non-empty string');
    }
    if (!DESKTOP_TOKEN_RE.test(options.agentToken)) {
      throw new RangeError('Invalid Studio agentToken: expected 8..256 characters matching [A-Za-z0-9._-]');
    }
    agentToken = options.agentToken;
  } else {
    agentToken = randomBytes(32).toString('hex');
  }

  if (options.openScenePicker !== undefined && options.openScenePicker !== null && typeof options.openScenePicker !== 'function') {
    throw new TypeError('Studio openScenePicker option must be a function');
  }
  if (options.onShutdown !== undefined && options.onShutdown !== null && typeof options.onShutdown !== 'function') {
    throw new TypeError('Studio onShutdown option must be a function');
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Studio port must be an integer between 0 and 65535, got ${port}`);
  }

  let resolvedInitialPath = scenePath;
  if ((resolvedInitialPath === undefined || resolvedInitialPath === null || resolvedInitialPath === '') && (desktopMode || options.allowDefaultScene)) {
    const fallbackCandidates = [
      path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js'),
      path.join(REPO_ROOT, 'scenes', 'wave5-living-explainer', 'scene.js'),
    ];
    for (const cand of fallbackCandidates) {
      if (fsSync.existsSync(cand)) {
        resolvedInitialPath = cand;
        break;
      }
    }
    if (!resolvedInitialPath) {
      throw new Error(
        `Cannot start Desktop Studio without a scenePath: neither ${fallbackCandidates[0]} nor ${fallbackCandidates[1]} exists`,
      );
    }
  }

  const initial = await validateStudioScene(resolvedInitialPath, { props: options.props });
  const realRepoRoot = await fs.realpath(REPO_ROOT).catch(() => path.resolve(REPO_ROOT));
  const realAssetsDir = await fs.realpath(path.join(REPO_ROOT, 'assets')).catch(() => path.join(REPO_ROOT, 'assets'));
  const realSrcDir = await fs.realpath(path.join(REPO_ROOT, 'src')).catch(() => path.join(REPO_ROOT, 'src'));
  const realScenesDir = await fs.realpath(path.join(REPO_ROOT, 'scenes')).catch(() => path.join(REPO_ROOT, 'scenes'));
  const sseClients = new Set();
  const csrfToken = randomBytes(24).toString('hex');
  const suppressedSidecarWrites = new Map();
  const sidecarWriteQueues = new Map();
  const suppressionTimers = new Set();
  const watchers = new Set();
  let watchDebounceTimer = null;
  let reloadGeneration = 0;
  let sceneEpoch = 0;
  let openSceneSeq = 0;
  let renderJobSeq = 0;
  let activeRenderJob = null;
  let lastRenderJob = null;
  let renderStarting = false;
  let renderCancelling = false;
  let activeCancelPromise = null;
  const legacyRenderIdleWaiters = new Set();
  const isLegacyRenderBusy = () => Boolean(
    renderStarting || renderCancelling || (activeRenderJob && activeRenderJob.status === 'running'),
  );
  const notifyLegacyRenderIdle = () => {
    if (isLegacyRenderBusy()) return;
    for (const wake of [...legacyRenderIdleWaiters]) {
      legacyRenderIdleWaiters.delete(wake);
      wake();
    }
  };
  const waitForLegacyRenderIdle = async (signal = null) => {
    while (isLegacyRenderBusy()) {
      if (signal?.aborted) {
        const abortErr = new Error('Cancelled by user');
        abortErr.statusCode = 499;
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      await new Promise((resolve, reject) => {
        const wake = () => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          legacyRenderIdleWaiters.delete(wake);
          const abortErr = new Error('Cancelled by user');
          abortErr.statusCode = 499;
          abortErr.name = 'AbortError';
          reject(abortErr);
        };
        legacyRenderIdleWaiters.add(wake);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        if (!isLegacyRenderBusy()) {
          legacyRenderIdleWaiters.delete(wake);
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve();
        }
      });
    }
  };
  let activeAuditRunning = false;
  let activeAuditController = null;
  let activeAuditPromise = null;
  let isClosed = false;
  let writeSeq = 0;

  let stateVersion = 1;
  let activeState = null;
  const collabStore = new CollabStore(initial.absScenePath);
  await collabStore.load();
  const boardStore = new BoardStore(initial.absScenePath, {
    repoRoot: realRepoRoot,
    scenesRoot: realScenesDir,
  });
  await boardStore.load();
  const sharedStoreQueues = new Map();
  const projectStore = new ProjectStore({
    workspaceRoot: realRepoRoot,
    projectsRoot: options.projectsRoot ?? path.join(realRepoRoot, 'projects'),
    scenesRoot: options.scenesRoot ?? realScenesDir,
    packagesRoot: options.packagesRoot ?? path.join(realRepoRoot, 'dist', 'packages'),
    assetsRoot: realAssetsDir,
    clock: options.projectClock ?? null,
    queues: sharedStoreQueues,
  });
  const sequenceStore = new SequenceStore({
    workspaceRoot: realRepoRoot,
    projectsRoot: options.projectsRoot ?? path.join(realRepoRoot, 'projects'),
    assetsRoot: realAssetsDir,
    queues: sharedStoreQueues,
  });
  const workspaceStore = new WorkspaceSidecarStore({
    workspaceRoot: realRepoRoot,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
  });
  const assetIndexStore = new AssetIndexStore({
    workspaceRoot: realRepoRoot,
    projectsRoot: options.projectsRoot ?? path.join(realRepoRoot, 'projects'),
    assetsRoot: realAssetsDir,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
  });
  const componentStore = new ComponentStore({
    workspaceRoot: realRepoRoot,
    projectsRoot: options.projectsRoot ?? path.join(realRepoRoot, 'projects'),
    assetsRoot: realAssetsDir,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
  });
  const designSystemStore = new DesignSystemStore({
    workspaceRoot: realRepoRoot,
    projectsRoot: options.projectsRoot ?? path.join(realRepoRoot, 'projects'),
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
  });
  const cameraStore = new CameraSidecarStore({
    workspaceRoot: realRepoRoot,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
    withSuppressedSidecarWrite: runSuppressedSidecarWrite,
  });
  const motionStore = new MotionSidecarStore({
    workspaceRoot: realRepoRoot,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
    withSuppressedSidecarWrite: runSuppressedSidecarWrite,
  });
  const compositorStore = new CompositorSidecarStore({
    workspaceRoot: realRepoRoot,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
    withSuppressedSidecarWrite: runSuppressedSidecarWrite,
  });
  const graphStore = new GraphSidecarStore({
    workspaceRoot: realRepoRoot,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
    withSuppressedSidecarWrite: runSuppressedSidecarWrite,
  });
  const workspaceLayoutStore = new WorkspaceLayoutStore({
    workspaceRoot: options.userLibraryRoot ?? options.workspaceRoot ?? realRepoRoot,
    projectsRoot: projectStore.projectsRoot,
    queues: sharedStoreQueues,
  });

  async function spawnTrackedProcess(binPath, args, { env = process.env, signal = null, onStdout = null, onStderr = null } = {}) {
    if (signal?.aborted) {
      const abortErr = new Error('Cancelled by user');
      abortErr.statusCode = 499;
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const child = spawn(binPath, args, {
      cwd: REPO_ROOT,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderrBuf = '';
    let killedByAbort = false;
    const onAbort = () => {
      killedByAbort = true;
      if (child.pid) {
        killPidTreeAsync(child.pid).catch(() => {});
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk) => {
      if (onStdout) onStdout(chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderrBuf = (stderrBuf + text).slice(-4096);
      if (onStderr) onStderr(text);
    });
    try {
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (exitCode) => resolve(exitCode ?? 1));
      });
      if (killedByAbort || signal?.aborted) {
        const abortErr = new Error('Cancelled by user');
        abortErr.statusCode = 499;
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (code !== 0) {
        throw new Error(stderrBuf.trim() || `Process exited with code ${code}`);
      }
      return { code, stderr: stderrBuf };
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  async function executeRenderQueueJob({
    job,
    scenePath,
    projectId,
    outputAbsPath,
    sequenceDirAbsPath,
    signal,
    onProgress,
  }) {
    const throwIfAborted = () => {
      if (signal?.aborted) {
        const abortErr = new Error('Cancelled by user');
        abortErr.statusCode = 499;
        abortErr.name = 'AbortError';
        throw abortErr;
      }
    };
    await waitForLegacyRenderIdle(signal);
    throwIfAborted();

    const cfg = job.config || {};
    const cliBin = path.join(REPO_ROOT, 'bin', 'fremion.js');

    if (job.format === 'bundle') {
      if (!projectId) throw makeHttpError(400, 'Project bundle export requires a managed project');
      await onProgress({ progress: 0.2, stage: 'preparing' });
      throwIfAborted();
      const pkg = await projectStore.packageProject(projectId, {
        dryRun: false,
        outPath: `${job.id}.tar.gz`,
      });
      try {
        throwIfAborted();
        await onProgress({ progress: 0.85, stage: 'encoding' });
        await fs.copyFile(pkg.archivePath, outputAbsPath);
      } finally {
        if (pkg?.archivePath && path.resolve(pkg.archivePath) !== path.resolve(outputAbsPath)) {
          await fs.unlink(pkg.archivePath).catch(() => {});
        }
      }
      return {
        byteSize: pkg.archiveBytes,
        sha256: pkg.sha256,
        durationFrames: job.durationFrames,
        width: null,
        height: null,
        fps: null,
      };
    }

    const resolveShotAbsPath = async (projId, sceneRelPath) => {
      const resolved = await projectStore.resolveProjectScenePath(projId, sceneRelPath);
      const absPath = typeof resolved === 'string' ? resolved : resolved?.absPath;
      if (!absPath || typeof absPath !== 'string') {
        throw makeHttpError(404, `Could not resolve shot scene "${sceneRelPath}"`);
      }
      return absPath;
    };

    const createRenderSampleBank = (sceneDir) => new class extends SampleBank {
      async _decodeNodeFile(filePath) {
        try {
          return await super._decodeNodeFile(filePath);
        } catch (err) {
          if (typeof filePath === 'string' && !path.isAbsolute(filePath) && !/^file:/i.test(filePath) && err?.code === 'ENOENT') {
            const origBase = this.baseDir;
            try {
              for (const base of [REPO_ROOT, path.join(REPO_ROOT, 'assets', 'sfx')]) {
                if (!base || base === origBase) continue;
                this.baseDir = base;
                try {
                  return await super._decodeNodeFile(filePath);
                } catch (innerErr) {
                  if (innerErr?.code !== 'ENOENT') throw innerErr;
                }
              }
            } finally {
              this.baseDir = origBase;
            }
          }
          throw err;
        }
      }
    }({ sampleRate: 48000, baseDir: sceneDir });

    const mixSceneSegmentPcm = async (targetScenePath, { startFrame = null, endFrame = null, section = null, fpsOverride = null, mastering = false }) => {
      const sceneDef = await loadSceneDefinition(targetScenePath, { fps: fpsOverride ?? undefined });
      const sidecars = await resolveSceneSidecars(sceneDef.scenePath, {
        deferNearClip: true,
        repoRoot: REPO_ROOT,
      });
      throwIfAborted();
      const timeline = new Timeline({
        fps: sceneDef.fps,
        duration: sceneDef.durationInFrames / sceneDef.fps,
      });
      const audioBridge = createTimelineAudioBridge(timeline);
      const comp = new Composition(sceneDef);
      const ctx = await comp.setup(sceneDef.props || {}, { timeline, audio: audioBridge });
      applySidecarsToScene(ctx.stage, ctx.timeline, { ...sidecars, skipDynamic: true });
      comp.evaluate(0, ctx);
      if (sidecars.motion || sidecars.camera || sidecars.graph || sidecars.compositor) {
        evaluateSidecarsAtFrame(ctx.stage, ctx.timeline, sidecars, 0, {
          sceneFps: sceneDef.fps,
          comp,
          compCtx: ctx,
          applyGraph: applyGraphSidecar,
          applyCompositor: applyCompositorSidecar,
          validate: false,
        });
      }

      const sampleBank = createRenderSampleBank(sceneDef.sceneDir);
      const mixer = new OfflineMixer({ sampleRate: 48000, sampleBank, peakSafe: true });
      const durationSec = sceneDef.durationInFrames / sceneDef.fps;
      const mixed = await mixer.mix(timeline, {
        durationSec,
        mastering: mastering ? { targetLufs: -14, truePeakDb: -1.0 } : false,
        peakSafe: true,
      });
      throwIfAborted();

      let { left, right } = mixed;
      let rangeInfo = { start: 0, end: sceneDef.durationInFrames - 1 };
      if (section) {
        rangeInfo = resolveRenderRangeAndSection(sceneDef, { section }).range;
      } else if (startFrame !== null || endFrame !== null) {
        rangeInfo = {
          start: Math.max(0, startFrame ?? 0),
          end: Math.min(sceneDef.durationInFrames - 1, endFrame ?? (sceneDef.durationInFrames - 1)),
        };
      }
      if (rangeInfo.start > 0 || rangeInfo.end < sceneDef.durationInFrames - 1) {
        const startSample = Math.max(0, Math.round((rangeInfo.start / sceneDef.fps) * 48000));
        const countFrames = Math.max(1, rangeInfo.end - rangeInfo.start + 1);
        const targetSamples = Math.max(1, Math.round((countFrames / sceneDef.fps) * 48000));
        const sl = new Float32Array(targetSamples);
        const sr = new Float32Array(targetSamples);
        const copyLen = Math.min(targetSamples, Math.max(0, left.length - startSample));
        if (copyLen > 0) {
          sl.set(left.subarray(startSample, startSample + copyLen));
          sr.set(right.subarray(startSample, startSample + copyLen));
        }
        left = sl;
        right = sr;
      }
      return {
        left,
        right,
        durationFrames: Math.max(1, rangeInfo.end - rangeInfo.start + 1),
        fps: sceneDef.fps,
      };
    };

    if (job.format === 'wav') {
      await onProgress({ progress: 0.15, stage: 'preparing' });
      throwIfAborted();
      let left;
      let right;
      let durationFrames = 0;
      let outFps = cfg.fps ?? 60;

      if (cfg.scope === 'sequence') {
        if (!projectId) throw makeHttpError(400, 'Sequence scope requires a managed project');
        const plan = await sequenceStore.buildSequenceRenderPlan(projectId);
        const shots = (plan.shots || []).filter((s) => s.trimLength > 0);
        if (shots.length === 0) throw makeHttpError(400, 'Sequence has no playable shots');
        const segs = [];
        let totalSamples = 0;
        for (let i = 0; i < shots.length; i += 1) {
          throwIfAborted();
          const shot = shots[i];
          const shotScenePath = await resolveShotAbsPath(projectId, shot.sceneRelPath);
          const seg = await mixSceneSegmentPcm(shotScenePath, {
            startFrame: shot.inFrame,
            endFrame: Math.max(shot.inFrame, shot.outFrame - 1),
            fpsOverride: shot.fps ?? cfg.fps ?? undefined,
            mastering: false,
          });
          segs.push(seg);
          totalSamples += seg.left.length;
          durationFrames += seg.durationFrames;
          outFps = seg.fps;
          await onProgress({ progress: 0.2 + ((i + 1) / shots.length) * 0.55, stage: 'rendering' });
        }
        left = new Float32Array(Math.max(1, totalSamples));
        right = new Float32Array(Math.max(1, totalSamples));
        let offset = 0;
        for (const seg of segs) {
          left.set(seg.left, offset);
          right.set(seg.right, offset);
          offset += seg.left.length;
        }
        outFps = Number.isInteger(cfg.fps) && cfg.fps > 0
          ? cfg.fps
          : (Number.isInteger(shots[0]?.fps) && shots[0].fps > 0 ? shots[0].fps : outFps);
        durationFrames = Math.max(1, Math.round((totalSamples / 48000) * outFps));
        if (cfg.mastering) {
          masterAudioBuffer({ left, right, sampleRate: 48000 }, { targetLufs: -14, truePeakDb: -1.0, inPlace: true });
        } else {
          applyTruePeakLimiter({ left, right, sampleRate: 48000 }, { truePeakDb: DEFAULT_TRUE_PEAK_DB, inPlace: true });
        }
      } else {
        await onProgress({ progress: 0.4, stage: 'rendering' });
        const seg = await mixSceneSegmentPcm(scenePath, {
          startFrame: cfg.scope === 'range' ? cfg.startFrame : null,
          endFrame: cfg.scope === 'range' ? cfg.endFrame : null,
          section: cfg.scope === 'section' ? cfg.section : null,
          fpsOverride: cfg.fps ?? undefined,
          mastering: Boolean(cfg.mastering),
        });
        left = seg.left;
        right = seg.right;
        durationFrames = seg.durationFrames;
        outFps = seg.fps;
      }

      throwIfAborted();
      await onProgress({ progress: 0.85, stage: 'encoding' });
      const wavBytes = encodeWav({ left, right, sampleRate: 48000 }, { sampleRate: 48000, applyLimiter: false });
      const tmpWav = `${outputAbsPath}.${process.pid}.tmp`;
      try {
        await fs.writeFile(tmpWav, wavBytes);
        await fs.rename(tmpWav, outputAbsPath);
      } catch (err) {
        await fs.unlink(tmpWav).catch(() => {});
        throw err;
      }
      return {
        byteSize: wavBytes.byteLength,
        sha256: createHash('sha256').update(wavBytes).digest('hex'),
        durationFrames,
        width: null,
        height: null,
        fps: outFps,
      };
    }

    if (job.format === 'png-thumbnail') {
      await onProgress({ progress: 0.15, stage: 'preparing' });
      throwIfAborted();
      let targetScene = scenePath;
      let frame = Number.isInteger(cfg.frame) ? cfg.frame : 0;
      if (cfg.scope === 'sequence') {
        if (!projectId) throw makeHttpError(400, 'Sequence scope requires a managed project');
        const plan = await sequenceStore.buildSequenceRenderPlan(projectId);
        const firstShot = (plan.shots || []).find((s) => s.trimLength > 0);
        if (!firstShot) throw makeHttpError(400, 'Sequence has no playable shots');
        targetScene = await resolveShotAbsPath(projectId, firstShot.sceneRelPath);
        frame = firstShot.inFrame;
      }
      await onProgress({ progress: 0.45, stage: 'rendering' });
      try {
        const res = await renderSceneThumbnail(targetScene, {
          frame,
          width: cfg.width ?? undefined,
          height: cfg.height ?? undefined,
          fps: cfg.fps ?? undefined,
          outPath: outputAbsPath,
          signal,
        });
        throwIfAborted();
        return {
          byteSize: res.bytes,
          durationFrames: 1,
          width: res.width,
          height: res.height,
          fps: cfg.fps ?? 60,
        };
      } catch (err) {
        await fs.unlink(outputAbsPath).catch(() => {});
        throw err;
      }
    }

    if (job.format === 'png-sequence') {
      await onProgress({ progress: 0.1, stage: 'preparing' });
      throwIfAborted();
      if (!sequenceDirAbsPath) throw makeHttpError(500, 'Missing sequence output directory');
      await fs.mkdir(sequenceDirAbsPath, { recursive: true });
      const manifestFrames = [];
      let totalBytes = 0;
      let outW = cfg.width ?? 1920;
      let outH = cfg.height ?? 1080;
      let outFps = cfg.fps ?? 60;

      try {
        if (cfg.scope === 'sequence') {
          if (!projectId) throw makeHttpError(400, 'Sequence scope requires a managed project');
          const plan = await sequenceStore.buildSequenceRenderPlan(projectId);
          const shots = (plan.shots || []).filter((s) => s.trimLength > 0);
          if (shots.length === 0) throw makeHttpError(400, 'Sequence has no playable shots');
          let seqIdx = 0;
          for (let si = 0; si < shots.length; si += 1) {
            throwIfAborted();
            const shot = shots[si];
            const shotScenePath = await resolveShotAbsPath(projectId, shot.sceneRelPath);
            const shotFps = Number.isFinite(shot.fps) && shot.fps > 0 ? shot.fps : 60;
            const shotDef = await loadSceneDefinition(shotScenePath, {
              width: cfg.width ?? undefined,
              height: cfg.height ?? undefined,
              fps: shotFps,
            });
            outW = shotDef.width;
            outH = shotDef.height;
            outFps = cfg.fps ?? shotFps;
            const endF = Math.min(shotDef.durationInFrames - 1, Math.max(shot.inFrame, shot.outFrame - 1));
            const nativeLen = Math.max(1, endF - shot.inFrame + 1);
            const sampleFrames = [];
            if (cfg.fps && cfg.fps !== shotFps) {
              const targetCount = Math.max(1, Math.round(nativeLen * (cfg.fps / shotFps)));
              for (let k = 0; k < targetCount; k += 1) {
                sampleFrames.push(Math.min(endF, shot.inFrame + Math.floor((k * shotFps) / cfg.fps)));
              }
            } else {
              for (let f = shot.inFrame; f <= endF; f += 1) sampleFrames.push(f);
            }
            const uniqueFrames = [...new Set(sampleFrames)];
            const captured = await captureSceneFrames(shotScenePath, {
              frames: uniqueFrames,
              width: cfg.width ?? undefined,
              height: cfg.height ?? undefined,
              fps: shotFps,
              signal,
            });
            const frameBufMap = new Map(captured.map((item) => [item.frame, item.buffer]));
            for (const fIdx of sampleFrames) {
              throwIfAborted();
              const buf = frameBufMap.get(fIdx);
              if (!buf) continue;
              const fileName = `frame_${String(seqIdx).padStart(6, '0')}.png`;
              await fs.writeFile(path.join(sequenceDirAbsPath, fileName), buf);
              const h = createHash('sha256').update(buf).digest('hex');
              totalBytes += buf.byteLength;
              manifestFrames.push({ index: seqIdx, shotId: shot.id, frame: fIdx, file: fileName, bytes: buf.byteLength, sha256: h });
              seqIdx += 1;
            }
            await onProgress({ progress: 0.15 + ((si + 1) / shots.length) * 0.75, stage: 'rendering' });
          }
        } else {
          const sceneDef = await loadSceneDefinition(scenePath, {
            width: cfg.width ?? undefined,
            height: cfg.height ?? undefined,
            fps: cfg.fps ?? undefined,
          });
          outW = sceneDef.width;
          outH = sceneDef.height;
          outFps = sceneDef.fps;
          let rangeInfo;
          if (cfg.scope === 'section' && cfg.section) {
            rangeInfo = resolveRenderRangeAndSection(sceneDef, { section: cfg.section }).range;
          } else if (cfg.scope === 'range') {
            rangeInfo = {
              start: cfg.startFrame ?? 0,
              end: Math.min(sceneDef.durationInFrames - 1, cfg.endFrame ?? (sceneDef.durationInFrames - 1)),
            };
          } else if (cfg.scope === 'frame') {
            const f = Math.min(sceneDef.durationInFrames - 1, cfg.frame ?? 0);
            rangeInfo = { start: f, end: f };
          } else {
            rangeInfo = { start: 0, end: sceneDef.durationInFrames - 1 };
          }
          const frames = [];
          for (let f = rangeInfo.start; f <= rangeInfo.end; f += 1) frames.push(f);
          await onProgress({ progress: 0.3, stage: 'rendering' });
          const captured = await captureSceneFrames(scenePath, {
            frames,
            width: cfg.width ?? undefined,
            height: cfg.height ?? undefined,
            fps: cfg.fps ?? undefined,
            signal,
          });
          throwIfAborted();
          for (let i = 0; i < captured.length; i += 1) {
            throwIfAborted();
            const fileName = `frame_${String(i).padStart(6, '0')}.png`;
            const absFrame = path.join(sequenceDirAbsPath, fileName);
            await fs.writeFile(absFrame, captured[i].buffer);
            const h = createHash('sha256').update(captured[i].buffer).digest('hex');
            totalBytes += captured[i].buffer.byteLength;
            manifestFrames.push({ index: i, frame: captured[i].frame, file: fileName, bytes: captured[i].buffer.byteLength, sha256: h });
            if (captured.length > 1) {
              await onProgress({ progress: 0.3 + ((i + 1) / captured.length) * 0.6, stage: 'encoding' });
            }
          }
        }
        const manifestJson = Buffer.from(JSON.stringify({
          schema: 'fremion.png-sequence/v1',
          sceneId: job.sceneId,
          width: outW,
          height: outH,
          fps: outFps,
          frameCount: manifestFrames.length,
          frames: manifestFrames,
        }, null, 2), 'utf8');
        throwIfAborted();
        await fs.writeFile(outputAbsPath, manifestJson);
        totalBytes += manifestJson.byteLength;
        return {
          byteSize: totalBytes,
          sha256: createHash('sha256').update(manifestJson).digest('hex'),
          durationFrames: manifestFrames.length,
          width: outW,
          height: outH,
          fps: outFps,
        };
      } catch (err) {
        await fs.rm(sequenceDirAbsPath, { recursive: true, force: true }).catch(() => {});
        throw err;
      }
    }

    // format === 'mp4'
    const trackStdoutProgress = (baseFrac, spanFrac) => {
      let buf = '';
      return (text) => {
        buf = (buf + text).slice(-2048);
        const re = /FREMION_PROGRESS\s+(\d{1,3})%/g;
        let latest = null;
        let m;
        while ((m = re.exec(buf)) !== null) latest = Number(m[1]);
        const nl = buf.lastIndexOf('\n');
        if (nl >= 0) buf = buf.slice(nl + 1);
        if (latest !== null && Number.isFinite(latest)) {
          const mapped = baseFrac + (Math.max(0, Math.min(99, latest)) / 100) * spanFrac;
          onProgress({ progress: mapped, stage: latest >= 90 ? 'encoding' : 'rendering' }).catch(() => {});
        }
      };
    };

    const stripAudioIfNeeded = async (mp4File) => {
      if (cfg.includeAudio !== false) return;
      const ffmpegPath = await discoverFfmpegBinary();
      const tmpNoAud = `${mp4File}.${process.pid}.noaud.mp4`;
      try {
        await spawnTrackedProcess(ffmpegPath, [
          '-y', '-hide_banner', '-loglevel', 'error', '-i', mp4File, '-c:v', 'copy', '-an', tmpNoAud,
        ], { signal });
        await fs.rename(tmpNoAud, mp4File);
      } catch (err) {
        await fs.unlink(tmpNoAud).catch(() => {});
        throw err;
      }
    };

    if (cfg.scope === 'sequence') {
      if (!projectId) throw makeHttpError(400, 'Sequence scope requires a managed project');
      const plan = await sequenceStore.buildSequenceRenderPlan(projectId);
      const shots = (plan.shots || []).filter((s) => s.trimLength > 0);
      if (shots.length === 0) throw makeHttpError(400, 'Sequence has no playable shots');
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-seq-render-'));
      try {
        const chunkFiles = [];
        let totalFrames = 0;
        for (let i = 0; i < shots.length; i += 1) {
          throwIfAborted();
          const shot = shots[i];
          const shotFps = Number.isFinite(shot.fps) && shot.fps > 0 ? shot.fps : 60;
          const shotScenePath = await resolveShotAbsPath(projectId, shot.sceneRelPath);
          const shotOut = path.join(tempDir, `shot_${String(i).padStart(4, '0')}.mp4`);
          const baseFrac = i / shots.length;
          const spanFrac = 0.85 / shots.length;
          const cliArgs = [
            cliBin, 'render', shotScenePath, '--out', shotOut,
            '--start-frame', String(shot.inFrame),
            '--end-frame', String(Math.max(shot.inFrame, shot.outFrame - 1)),
            ...(cfg.width ? ['--width', String(cfg.width)] : []),
            ...(cfg.height ? ['--height', String(cfg.height)] : []),
            '--fps', String(shotFps),
            ...(Number.isInteger(cfg.crf) ? ['--crf', String(cfg.crf)] : []),
            ...(cfg.mastering === false ? ['--no-mastering'] : ['--mastering']),
          ];
          await spawnTrackedProcess(process.execPath, cliArgs, {
            env: { ...process.env, FREMION_PROGRESS_LINES: '1' },
            signal,
            onStdout: trackStdoutProgress(baseFrac, spanFrac),
          });
          if (cfg.fps && cfg.fps !== shotFps) {
            const ffmpegPath = await discoverFfmpegBinary();
            const conformed = `${shotOut}.fps.mp4`;
            await spawnTrackedProcess(ffmpegPath, [
              '-y', '-hide_banner', '-loglevel', 'error',
              '-i', shotOut,
              '-vf', `fps=${cfg.fps}`,
              '-c:v', 'libx264',
              '-crf', String(Number.isInteger(cfg.crf) ? cfg.crf : 18),
              '-pix_fmt', 'yuv420p',
              ...(cfg.includeAudio === false ? ['-an'] : ['-c:a', 'copy']),
              conformed,
            ], { signal });
            await fs.rename(conformed, shotOut);
            totalFrames += Math.max(1, Math.round(shot.trimLength * (cfg.fps / shotFps)));
          } else {
            await stripAudioIfNeeded(shotOut);
            totalFrames += shot.trimLength;
          }
          chunkFiles.push(shotOut);
        }
        throwIfAborted();
        await onProgress({ progress: 0.9, stage: 'encoding' });
        try {
          if (chunkFiles.length === 1) {
            await fs.copyFile(chunkFiles[0], outputAbsPath);
          } else {
            const ffmpegPath = await discoverFfmpegBinary();
            const listPath = path.join(tempDir, 'concat.txt');
            const listBody = chunkFiles.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
            await fs.writeFile(listPath, `${listBody}\n`, 'utf8');
            const tmpOut = `${outputAbsPath}.${process.pid}.tmp.mp4`;
            try {
              await spawnTrackedProcess(ffmpegPath, [
                '-y', '-hide_banner', '-loglevel', 'error',
                '-f', 'concat', '-safe', '0', '-i', listPath,
                '-c', 'copy',
                tmpOut,
              ], { signal });
              await fs.rename(tmpOut, outputAbsPath);
            } catch (err) {
              await fs.unlink(tmpOut).catch(() => {});
              throw err;
            }
          }
          throwIfAborted();
        } catch (err) {
          await fs.unlink(outputAbsPath).catch(() => {});
          throw err;
        }
        return {
          durationFrames: totalFrames,
          width: cfg.width ?? 1920,
          height: cfg.height ?? 1080,
          fps: cfg.fps ?? 60,
        };
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    await onProgress({ progress: 0.05, stage: 'preparing' });
    let resolvedDurationFrames = job.durationFrames;
    if (cfg.scope === 'section' && cfg.section) {
      const secDef = await loadSceneDefinition(scenePath, {
        width: cfg.width ?? undefined,
        height: cfg.height ?? undefined,
        fps: cfg.fps ?? undefined,
      });
      const secRange = resolveRenderRangeAndSection(secDef, { section: cfg.section }).range;
      resolvedDurationFrames = secRange.end - secRange.start + 1;
    }
    const cliArgs = [
      cliBin, 'render', scenePath, '--out', outputAbsPath,
      ...(Number.isInteger(cfg.crf) ? ['--crf', String(cfg.crf)] : []),
      ...(cfg.width ? ['--width', String(cfg.width)] : []),
      ...(cfg.height ? ['--height', String(cfg.height)] : []),
      ...(cfg.fps ? ['--fps', String(cfg.fps)] : []),
      ...(cfg.mastering === false ? ['--no-mastering'] : ['--mastering']),
      ...(cfg.scope === 'section' && cfg.section ? ['--section', cfg.section] : []),
      ...(cfg.scope === 'range' && Number.isInteger(cfg.startFrame) ? ['--start-frame', String(cfg.startFrame)] : []),
      ...(cfg.scope === 'range' && Number.isInteger(cfg.endFrame) ? ['--end-frame', String(cfg.endFrame)] : []),
    ];
    try {
      await spawnTrackedProcess(process.execPath, cliArgs, {
        env: { ...process.env, FREMION_PROGRESS_LINES: '1' },
        signal,
        onStdout: trackStdoutProgress(0.05, 0.85),
      });
      await stripAudioIfNeeded(outputAbsPath);
    } catch (err) {
      await fs.unlink(outputAbsPath).catch(() => {});
      throw err;
    }
    return {
      durationFrames: resolvedDurationFrames,
      width: cfg.width ?? 1920,
      height: cfg.height ?? 1080,
      fps: cfg.fps ?? 60,
    };
  }

  const renderQueueStore = new RenderQueueStore({
    workspaceRoot: realRepoRoot,
    projectsRoot: projectStore.projectsRoot,
    getAllowedRoots: () => (activeState?.scenePath
      ? [realRepoRoot, path.dirname(path.resolve(activeState.scenePath))]
      : [realRepoRoot]),
    queues: sharedStoreQueues,
    projectStore,
    sequenceStore,
    renderExecutor: options.renderExecutor ?? executeRenderQueueJob,
    canStartJob: () => !isLegacyRenderBusy(),
    onUpdate: (evt) => {
      if (!isClosed) {
        broadcastSse('render-queue-updated', evt);
      }
    },
  });
  let sessionRegistered = false;
  let registeredUrl = null;
  let sessionStartedAt = null;
  async function syncRegisteredSession(overrideUrl = null) {
    if (options.disableSessionRegistry === true || isClosed) return;
    const targetUrl = overrideUrl || registeredUrl;
    if (!targetUrl) return;
    registeredUrl = targetUrl;
    const saved = await registerStudioSession(
      {
        pid: process.pid,
        url: targetUrl,
        host: listenHost,
        port: actualPort,
        workspaceRoot: realRepoRoot,
        scenePath: activeState?.scenePath ?? null,
        desktopMode,
        agentToken,
        csrfToken,
        ...(sessionStartedAt !== null ? { startedAt: sessionStartedAt } : {}),
      },
      { registryPath: options.sessionRegistryPath },
    );
    sessionStartedAt = saved.startedAt;
    sessionRegistered = true;
  }

  const MAX_CONTENT_SVG_BYTES = 200_000;

  async function preloadContentSvgXmlMap(contentSidecar, sceneDir) {
    const out = {};
    if (!contentSidecar || !Array.isArray(contentSidecar.addedNodes)) return out;
    const assetsRoot = path.join(REPO_ROOT, 'assets');
    for (const nodeSpec of contentSidecar.addedNodes) {
      if (!nodeSpec || nodeSpec.kind !== 'svg' || !nodeSpec.src || nodeSpec.svgXml) continue;
      if (Object.hasOwn(out, nodeSpec.src)) continue;
      let resolved = null;
      let baseDir = null;
      if (nodeSpec.src.startsWith('/assets/')) {
        resolved = resolveContainedPath(assetsRoot, nodeSpec.src.slice('/assets/'.length));
        baseDir = assetsRoot;
      } else if (nodeSpec.src.startsWith('/__scene_dir/') && sceneDir) {
        resolved = resolveContainedPath(sceneDir, nodeSpec.src.slice('/__scene_dir/'.length));
        baseDir = sceneDir;
      }
      if (!resolved || resolved.error || !baseDir) {
        throw makeHttpError(403, `Forbidden or invalid SVG src "${nodeSpec.src}" on node "${nodeSpec.id}"`);
      }
      const realBase = canonicalizePath(baseDir);
      const realFile = canonicalizePath(resolved.path);
      if (!isUnderDir(realFile, realBase) || path.extname(realFile).toLowerCase() !== '.svg') {
        throw makeHttpError(403, `Invalid or escaping SVG asset "${nodeSpec.src}" on node "${nodeSpec.id}"`);
      }
      let st;
      try {
        st = await fs.stat(realFile);
      } catch (err) {
        throw makeHttpError(
          err?.code === 'ENOENT' ? 404 : 400,
          `Local SVG asset not found (${err?.code || 'ENOENT'}): "${nodeSpec.src}" on node "${nodeSpec.id}"`,
        );
      }
      if (!st.isFile()) {
        throw makeHttpError(400, `SVG asset "${nodeSpec.src}" is not a regular file`);
      }
      if (st.size > MAX_CONTENT_SVG_BYTES) {
        throw makeHttpError(
          400,
          `SVG asset "${nodeSpec.src}" (${st.size} bytes) exceeds maximum allowed size (${MAX_CONTENT_SVG_BYTES} bytes)`,
        );
      }
      out[nodeSpec.src] = await fs.readFile(realFile, 'utf8');
    }
    return out;
  }

  function buildEditabilityMap(stage, contentSidecar) {
    const map = {};
    if (!stage) return map;
    const visited = new WeakSet();
    const walk = (node) => {
      if (!node || visited.has(node)) return;
      visited.add(node);
      if (node.id && node.id !== 'stage_root' && node.id !== 'stage_hud') {
        const key = nfc(node.meta?.fremion?.nodeId ?? node.id);
        if (key && !Object.hasOwn(map, key)) {
          map[key] = analyzeNodeEditability(node, contentSidecar);
        }
      }
      if (node._planeNodes instanceof Map) {
        for (const pn of node._planeNodes.values()) walk(pn);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) walk(ch);
      }
    };
    walk(stage.root);
    walk(stage.hud);
    return map;
  }

  function assertNoBlockedImperativeOverrides(stage, contentSidecar) {
    if (!stage || !contentSidecar?.nodeOverrides) return;
    const entries = Object.entries(contentSidecar.nodeOverrides);
    if (entries.length === 0) return;
    const visited = new WeakSet();
    const byId = new Map();
    const walk = (node) => {
      if (!node || visited.has(node)) return;
      visited.add(node);
      const ids = [
        nfc(node.id).trim(),
        nfc(node.meta?.fremion?.nodeId).trim(),
        nfc(node.meta?.contentNodeId).trim(),
      ].filter(Boolean);
      for (const key of ids) {
        if (!byId.has(key)) byId.set(key, []);
        byId.get(key).push(node);
      }
      if (node._planeNodes instanceof Map) {
        for (const pn of node._planeNodes.values()) walk(pn);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) walk(ch);
      }
    };
    walk(stage.root);
    walk(stage.hud);
    for (const [nodeId, ov] of entries) {
      if (!ov || typeof ov !== 'object') continue;
      const targets = byId.get(nodeId);
      if (!targets) continue;
      const ovKeys = Object.keys(ov);
      for (const node of targets) {
        const ed = analyzeNodeEditability(node, contentSidecar);
        if (ed.tier !== 'imperative-guarded') continue;
        const blocked = new Set(ed.blockedFields || []);
        for (const k of ovKeys) {
          if (isOverrideKeyBlocked(k, blocked, node)) {
            throw makeHttpError(
              400,
              `Override field "${k}" is blocked on imperative-guarded node "${nodeId}"`,
            );
          }
        }
      }
    }
  }

  async function readSidecarIfExists(absScenePath, kind, opts = {}) {
    const filePath = resolveSidecarPath(absScenePath, kind);
    let raw;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
    const parsed = JSON.parse(raw);
    if (kind === 'layout') return validateLayoutSidecar(parsed, opts);
    if (kind === 'content') return validateContentSidecar(parsed, opts);
    return validateTimingsSidecar(parsed);
  }

  async function runSuppressedSidecarWrite(filePath, fn) {
    const key = normalizePathKey(filePath);
    suppressedSidecarWrites.set(key, (suppressedSidecarWrites.get(key) ?? 0) + 1);
    let result;
    try {
      result = await fn();
    } catch (err) {
      const cur = suppressedSidecarWrites.get(key) ?? 0;
      if (cur <= 1) suppressedSidecarWrites.delete(key);
      else suppressedSidecarWrites.set(key, cur - 1);
      throw err;
    }
    const t = setTimeout(() => {
      suppressionTimers.delete(t);
      const cur = suppressedSidecarWrites.get(key) ?? 0;
      if (cur <= 1) suppressedSidecarWrites.delete(key);
      else suppressedSidecarWrites.set(key, cur - 1);
    }, 300);
    t.unref?.();
    suppressionTimers.add(t);
    return result;
  }

  async function writeSidecarAtomic(filePath, dataObj) {
    const key = normalizePathKey(filePath);
    const prevQueue = sidecarWriteQueues.get(key) ?? Promise.resolve();
    const run = prevQueue
      .catch(() => {})
      .then(() => runSuppressedSidecarWrite(filePath, async () => {
        const dir = path.dirname(filePath);
        const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${++writeSeq}`);
        const json = `${JSON.stringify(dataObj, null, 2)}\n`;
        try {
          await fs.writeFile(tmpPath, json, 'utf8');
          const maxAttempts = 8;
          for (let attempt = 0; attempt < maxAttempts; attempt++) {
            try {
              await fs.rename(tmpPath, filePath);
              break;
            } catch (err) {
              const transient = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
              if (!transient || attempt === maxAttempts - 1 || isClosed) {
                throw err;
              }
              await new Promise((resolve) => {
                const rt = setTimeout(resolve, 15 * (attempt + 1));
                rt.unref?.();
              });
            }
          }
        } catch (err) {
          await fs.unlink(tmpPath).catch(() => {});
          throw err;
        }
      }));

    sidecarWriteQueues.set(key, run);
    try {
      await run;
    } finally {
      if (sidecarWriteQueues.get(key) === run) {
        sidecarWriteQueues.delete(key);
      }
    }
  }

  async function buildStateFromFile(validated) {
    const rawSource = await fs.readFile(validated.absScenePath, 'utf8');
    const allowedSceneDeps = new Map();
    const allowedLocalAudio = new Set();
    const rewrittenSource = rewriteModuleForBrowser(rawSource, {
      repoRoot: REPO_ROOT,
      sceneDir: validated.sceneDir,
      allowedSceneDeps,
      allowedLocalAudio,
    });

    const timingsSidecar = await readSidecarIfExists(validated.absScenePath, 'timings');
    const contentSidecar = await readSidecarIfExists(validated.absScenePath, 'content');
    const contentSvgXmlBySrc = contentSidecar
      ? await preloadContentSvgXmlMap(contentSidecar, validated.sceneDir)
      : {};

    let comp = null;
    let compCtx = null;
    let baseLayoutSnapshot = null;
    let baseTimingsSnapshot = null;
    let nodeEvalError = null;
    try {
      const evaluated = await evaluateSceneInNode(validated.sceneDef);
      comp = evaluated.comp;
      compCtx = evaluated.compCtx;
      if (compCtx?.timeline) {
        baseTimingsSnapshot = compCtx.timeline.captureTimingSnapshot();
      }
      if (timingsSidecar && compCtx?.timeline) {
        compCtx.timeline.loadTimings(timingsSidecar);
      }
      // Capture pristine baseLayoutSnapshot BEFORE applyContentSidecar (canonical order: timings -> content -> layout)
      if (compCtx?.stage) {
        baseLayoutSnapshot = captureStageLayoutSnapshot(compCtx.stage, compCtx.timeline);
      }
      if (contentSidecar && compCtx?.stage) {
        applyContentSidecar(compCtx.stage, compCtx.timeline, contentSidecar, {
          svgXmlBySrc: contentSvgXmlBySrc,
        });
      }
    } catch (err) {
      nodeEvalError = err;
    }

    const layoutSidecar = await readSidecarIfExists(validated.absScenePath, 'layout', {
      stage: compCtx?.stage ?? null,
    });

    if (!nodeEvalError && comp && compCtx) {
      try {
        if (layoutSidecar && compCtx.stage) {
          applyLayoutSidecar(compCtx.stage, compCtx.timeline, layoutSidecar);
        }
        comp.evaluate(0, compCtx);
        collectAudioWhitelistFromTimeline(compCtx.timeline, allowedLocalAudio);
      } catch (err) {
        nodeEvalError = err;
      }
    }

    return {
      mode: 'file',
      version: stateVersion++,
      scenePath: validated.absScenePath,
      sceneDir: validated.sceneDir,
      sceneDef: validated.sceneDef,
      rawSource,
      rewrittenSource,
      comp,
      compCtx,
      baseLayoutSnapshot,
      baseTimingsSnapshot,
      nodeEvalError,
      allowedSceneDeps,
      allowedLocalAudio,
      layoutSidecar,
      timingsSidecar,
      contentSidecar,
      contentSvgXmlBySrc,
      peakCache: new Map(),
    };
  }

  async function buildStateFromGeneratedSource(generatedSource, spec) {
    const indexHref = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
    const nodeSource = generatedSource.replace(
      /from\s+["']\/src\/index\.js["']/g,
      `from ${JSON.stringify(indexHref)}`,
    );
    const dataUrl = `data:text/javascript;base64,${Buffer.from(nodeSource, 'utf8').toString('base64')}`;
    const mod = await import(dataUrl);
    const sceneDef = await normalizeSceneModuleExports(mod, spec.id);
    const evaluated = await evaluateSceneInNode(sceneDef);

    const allowedSceneDeps = new Map();
    const allowedLocalAudio = new Set();
    collectAudioWhitelistFromTimeline(evaluated.compCtx.timeline, allowedLocalAudio);
    const rewrittenSource = rewriteModuleForBrowser(generatedSource, {
      repoRoot: REPO_ROOT,
      sceneDir: activeState?.sceneDir ?? null,
      allowedSceneDeps,
      allowedLocalAudio,
    });

    const baseLayoutSnapshot = evaluated.compCtx?.stage
      ? captureStageLayoutSnapshot(evaluated.compCtx.stage, evaluated.compCtx.timeline)
      : null;

    return {
      mode: 'memory',
      version: stateVersion++,
      scenePath: activeState?.scenePath ?? initial.absScenePath,
      sceneDir: activeState?.sceneDir ?? initial.sceneDir,
      sceneDef,
      rawSource: generatedSource,
      rewrittenSource,
      comp: evaluated.comp,
      compCtx: evaluated.compCtx,
      baseLayoutSnapshot,
      nodeEvalError: null,
      allowedSceneDeps,
      allowedLocalAudio,
      peakCache: new Map(),
    };
  }

  activeState = await buildStateFromFile(initial);

  function broadcastSse(eventName, data) {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function resolveActiveProjectId(scenePath) {
    if (!scenePath || typeof scenePath !== 'string') return null;
    try {
      const realProjectsRoot = canonicalizePath(projectStore.projectsRoot);
      let dir = path.dirname(path.resolve(scenePath));
      for (let depth = 0; depth < 32; depth += 1) {
        if (!isUnderDir(dir, projectStore.projectsRoot)) break;
        if (canonicalizePath(dir) === realProjectsRoot) break;
        if (fsSync.existsSync(path.join(dir, 'fremion.project.json'))) {
          const base = path.basename(dir);
          if (base && base !== '.' && base !== '..' && !base.includes('/')) return nfc(base);
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    } catch { /* ignore */ }
    return null;
  }

  function buildScenePayload() {
    const s = activeState;
    const tl = s.compCtx?.timeline ?? null;
    const chapters = Array.isArray(tl?.chapters)
      ? tl.chapters.map((c) => {
          const out = { title: nfc(c.title), time: Number.isFinite(c.time) ? c.time : 0 };
          if (typeof c.id === 'string') out.id = nfc(c.id);
          if (Number.isFinite(c.duration)) out.duration = c.duration;
          if (Number.isFinite(c.end)) out.end = c.end;
          return out;
        })
      : [];
    const beats = tl?.beats instanceof Map
      ? Array.from(tl.beats.values()).map((b) => {
          const out = {
            id: nfc(b.id),
            start: Number.isFinite(b.start) ? b.start : 0,
            end: Number.isFinite(b.end) ? b.end : 0,
            duration: Number.isFinite(b.duration) ? b.duration : 0,
            text: nfc(b.text),
            chapter: b.chapter != null ? nfc(b.chapter) : null,
          };
          if (typeof b.label === 'string') out.label = nfc(b.label);
          if (b.ease !== undefined && b.ease !== null) out.ease = b.ease;
          return out;
        })
      : [];
    const markers = tl && typeof tl.listMarkers === 'function' ? tl.listMarkers() : [];
    const wordTimings = [];
    for (let ti = 0; ti < (tl?.voiceTracks?.length ?? 0); ti++) {
      const vt = tl.voiceTracks[ti];
      const wtList = vt.wordTimings ?? vt.adapterResult?.wordTimings ?? [];
      const trackOffset = Number.isFinite(vt.time) ? vt.time : 0;
      for (const wt of wtList) {
        if (!wt || typeof wt.word !== 'string') continue;
        wordTimings.push({
          trackIndex: ti,
          beatId: vt.beatId != null ? nfc(vt.beatId) : null,
          word: nfc(wt.word),
          start: trackOffset + (Number.isFinite(wt.start) ? wt.start : 0),
          end: trackOffset + (Number.isFinite(wt.end) ? wt.end : (Number.isFinite(wt.start) ? wt.start : 0)),
        });
      }
    }
    const timingsPatch = tl && typeof tl.exportTimings === 'function' ? tl.exportTimings() : null;
    const tweens = timingsPatch?.tweens ?? [];
    const durationSec = tl ? Math.max(1 / s.sceneDef.fps, tl.getDuration()) : (s.sceneDef.durationInFrames / s.sceneDef.fps);
    const durationInFrames = Math.max(1, Math.round(durationSec * s.sceneDef.fps));
    const nodes = s.compCtx
      ? serializeStageNodes(s.compCtx.stage, s.compCtx.stage?.camera ?? s.compCtx.camera, s.sceneDef.width, s.sceneDef.height, 0)
      : [];
    const spatialWorld = extractSpatialContext(s.compCtx?.stage, tl, s.sceneDef);

    return {
      id: nfc(s.sceneDef.id),
      width: s.sceneDef.width,
      height: s.sceneDef.height,
      fps: s.sceneDef.fps,
      durationInFrames,
      durationSec,
      defaultProps: s.sceneDef.defaultProps ?? {},
      props: s.sceneDef.props ?? s.sceneDef.defaultProps ?? {},
      sections: Array.isArray(s.sceneDef.sections) ? s.sceneDef.sections.map((sec) => ({ ...sec })) : [],
      hasDynamicMetadata: Boolean(s.sceneDef.hasDynamicMetadata),
      chapters,
      beats,
      markers,
      wordTimings,
      tweens,
      sfxEvents: tl ? tl.toAudioEventGraph().sfxEvents : [],
      voiceTracks: tl?.voiceTracks ?? [],
      bgmTracks: tl?.bgmTracks ?? [],
      ambientScores: tl?.ambientScores ?? [],
      nodes,
      spatialWorld,
      layoutSidecar: s.layoutSidecar ?? null,
      timingsSidecar: s.timingsSidecar ?? null,
      contentSidecar: s.contentSidecar ?? null,
      editability: buildEditabilityMap(s.compCtx?.stage, s.contentSidecar ?? null),
      projectId: resolveActiveProjectId(s.scenePath),
      boardError: boardStore.loadError ?? null,
      csrfToken,
      desktopMode,
      sceneEpoch,
      mcpEntryPath: MCP_ENTRY_PATH,
      relPath: isUnderDir(s.scenePath, realRepoRoot) ? toPosixRel(realRepoRoot, s.scenePath) : path.basename(s.scenePath),
      moduleUrl: `/api/scene-module?v=${s.version}`,
      version: s.version,
      source: s.rawSource,
    };
  }

  function makeZeroPeaksPayload(buckets, durationSec) {
    const zeros = new Array(buckets).fill(0);
    return {
      ok: true,
      hasAudio: false,
      buckets,
      durationSec,
      sampleRate: 48000,
      min: zeros.slice(),
      max: zeros.slice(),
      rms: zeros.slice(),
      voiceRms: zeros.slice(),
    };
  }

  async function computeActiveAudioPeaks(buckets, mode) {
    const s = activeState;
    const cacheKey = `${s.version}:${buckets}:${mode}`;
    if (s.peakCache?.has(cacheKey)) {
      return s.peakCache.get(cacheKey);
    }

    const tl = s.compCtx?.timeline ?? null;
    const durationSec = tl
      ? Math.max(1 / s.sceneDef.fps, tl.getDuration())
      : Math.max(1 / s.sceneDef.fps, s.sceneDef.durationInFrames / s.sceneDef.fps);

    if (!tl) {
      const zero = makeZeroPeaksPayload(buckets, durationSec);
      s.peakCache?.set(cacheKey, zero);
      return zero;
    }

    const graph = tl.toAudioEventGraph();
    const sfxEvents = Array.isArray(graph.sfxEvents) ? graph.sfxEvents : [];
    const bgmTracks = Array.isArray(graph.bgmTracks) ? graph.bgmTracks : [];
    const ambientScores = Array.isArray(graph.ambientScores) ? graph.ambientScores : [];
    const voiceTracks = Array.isArray(graph.voiceTracks) ? graph.voiceTracks : [];
    const playableVoiceTracks = voiceTracks.filter((vt) => Boolean(
      vt && (vt.audioPath || vt.adapterResult?.audioPath || vt.src || vt.pcm || vt.adapterResult?.pcm),
    ));

    if (sfxEvents.length === 0 && bgmTracks.length === 0 && ambientScores.length === 0 && playableVoiceTracks.length === 0) {
      const zero = makeZeroPeaksPayload(buckets, durationSec);
      s.peakCache?.set(cacheKey, zero);
      return zero;
    }

    const sampleRate = 24000;
    try {
      const mixer = new OfflineMixer({
        sampleRate,
        baseDir: s.sceneDir ?? REPO_ROOT,
        mastering: false,
      });
      const mixGraph = {
        ...graph,
        durationSec,
        sampleRate,
        voiceTracks: playableVoiceTracks,
      };
      const mixed = await mixer.mix(mixGraph, { durationSec, sampleRate, mastering: false });
      const peaks = computeWaveformPeaks(mixed, buckets);

      let voiceRms = new Array(buckets).fill(0);
      if (mode === 'split' && playableVoiceTracks.length > 0) {
        try {
          const voiceMixed = await mixer.mix(
            { durationSec, sampleRate, sfxEvents: [], voiceTracks: playableVoiceTracks, bgmTracks: [] },
            { durationSec, sampleRate, mastering: false },
          );
          voiceRms = computeWaveformPeaks(voiceMixed, buckets).rms;
        } catch {
          voiceRms = new Array(buckets).fill(0);
        }
      }

      const payload = {
        ok: true,
        hasAudio: true,
        buckets,
        durationSec,
        sampleRate: peaks.sampleRate,
        min: peaks.min,
        max: peaks.max,
        rms: peaks.rms,
        voiceRms,
      };
      s.peakCache?.set(cacheKey, payload);
      return payload;
    } catch {
      const zero = makeZeroPeaksPayload(buckets, durationSec);
      s.peakCache?.set(cacheKey, zero);
      return zero;
    }
  }

  async function serveStaticFile(res, filePath, cacheControl = 'no-store') {
    const data = await fs.readFile(filePath);
    const contentType = getMimeType(filePath);
    const headers = {
      'Content-Type': contentType,
      'Content-Length': data.byteLength,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    };
    if (/^image\/svg\+xml\b/i.test(contentType)) {
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
    }
    res.writeHead(200, headers);
    res.end(data);
  }

  let actualPort = port;

  function _verifyHostAndOrigin(req) {
    const rawHost = req.headers?.host;
    if (!rawHost || typeof rawHost !== 'string') {
      return { ok: false, status: 403, error: 'Missing Host header' };
    }
    if (rawHost.includes('@') || /\s/.test(rawHost)) {
      return { ok: false, status: 403, error: 'Invalid Host header' };
    }
    try {
      const parsedHost = new URL(`http://${rawHost}`);
      if (
        parsedHost.username
        || parsedHost.password
        || parsedHost.pathname !== '/'
        || parsedHost.search
        || parsedHost.hash
      ) {
        return { ok: false, status: 403, error: 'Invalid Host header' };
      }
      const hName = parsedHost.hostname.toLowerCase();
      if (!LOOPBACK_HOSTS.has(hName)) {
        return { ok: false, status: 403, error: 'Forbidden non-loopback Host header' };
      }
      const hPort = parsedHost.port ? Number(parsedHost.port) : 80;
      if (!Number.isInteger(hPort) || hPort !== actualPort) {
        return { ok: false, status: 403, error: 'Host port mismatch' };
      }
    } catch {
      return { ok: false, status: 403, error: 'Invalid Host header' };
    }

    const rawOrigin = req.headers?.origin;
    if (rawOrigin !== undefined) {
      const originStr = String(rawOrigin);
      if (originStr.includes('@')) {
        return { ok: false, status: 403, error: 'Invalid Origin header' };
      }
      try {
        const parsedOrigin = new URL(originStr);
        if (parsedOrigin.username || parsedOrigin.password) {
          return { ok: false, status: 403, error: 'Cross-origin request rejected' };
        }
        if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
          return { ok: false, status: 403, error: 'Cross-origin request rejected' };
        }
        const oHost = parsedOrigin.hostname.toLowerCase();
        const oPort = parsedOrigin.port
          ? Number(parsedOrigin.port)
          : (parsedOrigin.protocol === 'https:' ? 443 : 80);
        if (!LOOPBACK_HOSTS.has(oHost) || oPort !== actualPort) {
          return { ok: false, status: 403, error: 'Cross-origin request rejected' };
        }
      } catch {
        return { ok: false, status: 403, error: 'Invalid Origin header' };
      }
    }

    return { ok: true };
  }

  function _verifyMutationRequest(req, { requireCsrf = false } = {}) {
    const hostOriginCheck = _verifyHostAndOrigin(req);
    if (!hostOriginCheck.ok) {
      return hostOriginCheck;
    }

    const rawOrigin = req.headers?.origin;
    const providedRaw = req.headers?.['x-fremion-token'];
    const mustCheckToken = requireCsrf || rawOrigin !== undefined || providedRaw !== undefined;
    if (mustCheckToken) {
      if (typeof providedRaw !== 'string' || !providedRaw) {
        return { ok: false, status: 403, error: 'Invalid or missing CSRF token' };
      }
      const a = Buffer.from(providedRaw, 'utf8');
      const b = Buffer.from(csrfToken, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return { ok: false, status: 403, error: 'Invalid or missing CSRF token' };
      }
    }

    return { ok: true };
  }

  function _verifyDesktopRequest(req) {
    if (!desktopMode || !desktopToken) {
      return { ok: false, status: 403, error: 'Desktop mode is disabled' };
    }
    const hostOriginCheck = _verifyHostAndOrigin(req);
    if (!hostOriginCheck.ok) {
      return hostOriginCheck;
    }

    const providedDesktopRaw = req.headers?.['x-fremion-desktop-token'];
    if (typeof providedDesktopRaw !== 'string' || !providedDesktopRaw) {
      return { ok: false, status: 403, error: 'Invalid or missing desktop token' };
    }
    const da = Buffer.from(providedDesktopRaw, 'utf8');
    const db = Buffer.from(desktopToken, 'utf8');
    if (da.length !== db.length || !timingSafeEqual(da, db)) {
      return { ok: false, status: 403, error: 'Invalid or missing desktop token' };
    }

    const providedCsrfRaw = req.headers?.['x-fremion-token'];
    if (providedCsrfRaw !== undefined) {
      if (typeof providedCsrfRaw !== 'string' || !providedCsrfRaw) {
        return { ok: false, status: 403, error: 'Invalid CSRF token' };
      }
      const ca = Buffer.from(providedCsrfRaw, 'utf8');
      const cb = Buffer.from(csrfToken, 'utf8');
      if (ca.length !== cb.length || !timingSafeEqual(ca, cb)) {
        return { ok: false, status: 403, error: 'Invalid CSRF token' };
      }
    }

    return { ok: true };
  }

  function _verifyAgentTokenHeader(req) {
    const providedAgentRaw = req.headers?.['x-fremion-agent-token'];
    if (providedAgentRaw === undefined) {
      return { present: false, ok: false };
    }
    if (typeof providedAgentRaw !== 'string' || !providedAgentRaw) {
      return { present: true, ok: false, status: 403, error: 'Invalid agent token' };
    }
    const aa = Buffer.from(providedAgentRaw, 'utf8');
    const ab = Buffer.from(agentToken, 'utf8');
    if (aa.length !== ab.length || !timingSafeEqual(aa, ab)) {
      return { present: true, ok: false, status: 403, error: 'Invalid agent token' };
    }
    return { present: true, ok: true };
  }

  function _verifyCreatorMutation(req) {
    const hostOriginCheck = _verifyHostAndOrigin(req);
    if (!hostOriginCheck.ok) {
      return hostOriginCheck;
    }
    const agentCheck = _verifyAgentTokenHeader(req);
    if (agentCheck.present) {
      if (!agentCheck.ok) {
        return { ok: false, status: agentCheck.status, error: agentCheck.error };
      }
      return { ok: true, actorType: 'agent' };
    }
    const csrfCheck = _verifyMutationRequest(req, { requireCsrf: true });
    if (!csrfCheck.ok) {
      return csrfCheck;
    }
    if (desktopMode) {
      const desktopCheck = _verifyDesktopRequest(req);
      if (!desktopCheck.ok) return desktopCheck;
    }
    return { ok: true, actorType: 'human' };
  }

  function _verifyHumanMutation(req) {
    const check = _verifyCreatorMutation(req);
    if (!check.ok) {
      return check;
    }
    if (check.actorType === 'agent') {
      return { ok: false, status: 403, error: 'This action requires human Studio authorization' };
    }
    return check;
  }

  let activeBoardCaptures = 0;

  function _verifyCollabRead(req) {
    const hostOriginCheck = _verifyHostAndOrigin(req);
    if (!hostOriginCheck.ok) {
      return hostOriginCheck;
    }
    const agentCheck = _verifyAgentTokenHeader(req);
    if (agentCheck.present && !agentCheck.ok) {
      return { ok: false, status: agentCheck.status, error: agentCheck.error };
    }
    return { ok: true, actorType: agentCheck.present ? 'agent' : 'human' };
  }

  function mergeLayoutSidecar(baseLayout, patch) {
    const baseNodes = isPlainObject(baseLayout?.nodes) ? baseLayout.nodes : {};
    const baseWaypoints = isPlainObject(baseLayout?.waypoints) ? baseLayout.waypoints : {};
    const patchNodes = isPlainObject(patch?.nodes) ? patch.nodes : {};
    const patchWaypoints = isPlainObject(patch?.waypoints) ? patch.waypoints : {};

    const mergedNodes = structuredClone(baseNodes);
    for (const [rawId, val] of Object.entries(patchNodes)) {
      const id = nfc(rawId).trim();
      if (!id || FORBIDDEN_SIDECAR_KEYS.has(id) || !isPlainObject(val)) continue;
      const prev = Object.hasOwn(mergedNodes, id) && isPlainObject(mergedNodes[id]) ? mergedNodes[id] : {};
      const nextNode = { ...prev, ...val };
      if (isPlainObject(prev.camera3d) || isPlainObject(val.camera3d)) {
        nextNode.camera3d = {
          ...(isPlainObject(prev.camera3d) ? prev.camera3d : {}),
          ...(isPlainObject(val.camera3d) ? val.camera3d : {}),
        };
      }
      mergedNodes[id] = nextNode;
    }

    const mergedWaypoints = structuredClone(baseWaypoints);
    for (const [rawId, val] of Object.entries(patchWaypoints)) {
      const id = nfc(rawId).trim();
      if (!id || FORBIDDEN_SIDECAR_KEYS.has(id) || !isPlainObject(val)) continue;
      const prev = Object.hasOwn(mergedWaypoints, id) && isPlainObject(mergedWaypoints[id]) ? mergedWaypoints[id] : {};
      mergedWaypoints[id] = { ...prev, ...val };
    }

    return {
      version: 1,
      nodes: mergedNodes,
      waypoints: mergedWaypoints,
    };
  }

  function mergeTimingsSidecar(baseTimings, patch) {
    const base = isPlainObject(baseTimings) ? structuredClone(baseTimings) : { version: 1 };
    const p = isPlainObject(patch) ? structuredClone(patch) : {};
    const merged = { ...base, ...p, version: 1 };
    if (isPlainObject(base.markers) && isPlainObject(p.markers)) {
      merged.markers = { ...base.markers, ...p.markers };
    }
    return merged;
  }

  async function applyLayoutSidecarAtomically(validatedLayout, customPath = null) {
    const sidecarPath = resolveSidecarPath(activeState.scenePath, 'layout', customPath);
    const layoutSnapshot = captureStageLayoutSnapshot(activeState.compCtx?.stage, activeState.compCtx?.timeline);
    const prevLayoutSidecar = activeState.layoutSidecar;
    try {
      if (activeState.compCtx?.stage) {
        if (activeState.baseLayoutSnapshot) {
          restoreStageLayoutSnapshot(activeState.baseLayoutSnapshot, activeState.compCtx.timeline);
        }
        if (activeState.contentSidecar) {
          applyContentSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, activeState.contentSidecar, {
            svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
          });
        }
        applyLayoutSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, validatedLayout);
        activeState.comp?.evaluate(0, activeState.compCtx);
      }
      await writeSidecarAtomic(sidecarPath, validatedLayout);
      activeState.layoutSidecar = validatedLayout;
      activeState.version = stateVersion++;
      const spatialWorld = extractSpatialContext(
        activeState.compCtx?.stage,
        activeState.compCtx?.timeline,
        activeState.sceneDef,
      );
      return { sidecarPath, prevLayoutSidecar, layoutSnapshot, spatialWorld };
    } catch (err) {
      if (activeState.compCtx?.stage) {
        if (activeState.baseLayoutSnapshot) {
          restoreStageLayoutSnapshot(activeState.baseLayoutSnapshot, activeState.compCtx.timeline);
          if (activeState.contentSidecar) {
            try {
              applyContentSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, activeState.contentSidecar, {
                svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
              });
            } catch { /* ignore rollback content re-apply error */ }
          }
          if (prevLayoutSidecar) {
            try {
              applyLayoutSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, prevLayoutSidecar);
            } catch { /* ignore rollback layout re-apply error */ }
          }
        } else {
          restoreStageLayoutSnapshot(layoutSnapshot, activeState.compCtx?.timeline);
        }
      }
      activeState.layoutSidecar = prevLayoutSidecar;
      if (activeState.compCtx) {
        try { activeState.comp?.evaluate(0, activeState.compCtx); } catch { /* ignore */ }
      }
      throw err;
    }
  }

  async function applyTimingsSidecarAtomically(validatedTimings, customPath = null) {
    const tl = activeState?.compCtx?.timeline;
    if (!tl) {
      throw makeHttpError(404, 'Active scene timeline is unavailable');
    }
    const sidecarPath = resolveSidecarPath(activeState.scenePath, 'timings', customPath);
    const snapshot = tl.captureTimingSnapshot();
    const prevTimingsSidecar = activeState.timingsSidecar;
    try {
      if (activeState.baseTimingsSnapshot) {
        tl.restoreTimingSnapshot(activeState.baseTimingsSnapshot);
      }
      tl.loadTimings(validatedTimings);
      if (activeState.contentSidecar && activeState.compCtx?.stage) {
        applyContentSidecar(activeState.compCtx.stage, tl, activeState.contentSidecar, {
          svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
        });
      }
      if (activeState.layoutSidecar && activeState.compCtx?.stage) {
        applyLayoutSidecar(activeState.compCtx.stage, tl, activeState.layoutSidecar);
      }
      activeState.comp?.evaluate(0, activeState.compCtx);
      await writeSidecarAtomic(sidecarPath, validatedTimings);
    } catch (err) {
      tl.restoreTimingSnapshot(snapshot);
      if (activeState.contentSidecar && activeState.compCtx?.stage) {
        try {
          applyContentSidecar(activeState.compCtx.stage, tl, activeState.contentSidecar, {
            svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
          });
        } catch { /* ignore */ }
      }
      if (activeState.layoutSidecar && activeState.compCtx?.stage) {
        try {
          applyLayoutSidecar(activeState.compCtx.stage, tl, activeState.layoutSidecar);
        } catch { /* ignore */ }
      }
      tl.bake();
      activeState.comp?.evaluate(0, activeState.compCtx);
      activeState.timingsSidecar = prevTimingsSidecar;
      throw err;
    }
    activeState.timingsSidecar = validatedTimings;
    activeState.peakCache?.clear();
    activeState.version = stateVersion++;
    const patch = tl.exportTimings();
    const effFps = tl.fps > 0 ? tl.fps : activeState.sceneDef.fps;
    const nextDurationSec = Math.max(1 / effFps, tl.getDuration());
    const nextDurationInFrames = Math.max(1, Math.round(nextDurationSec * effFps));
    return { sidecarPath, prevTimingsSidecar, tlSnapshot: snapshot, patch, nextDurationSec, nextDurationInFrames };
  }

  async function applyContentSidecarAtomically(validatedContent, customPath = null) {
    const sidecarPath = resolveSidecarPath(activeState.scenePath, 'content', customPath);
    const prevContentSidecar = activeState.contentSidecar
      ? structuredClone(activeState.contentSidecar)
      : null;
    const prevSvgXmlBySrc = activeState.contentSvgXmlBySrc ?? {};
    const nextSvgXmlBySrc = await preloadContentSvgXmlMap(validatedContent, activeState.sceneDir);
    const stage = activeState.compCtx?.stage;
    const tl = activeState.compCtx?.timeline;
    try {
      if (stage) {
        applyContentSidecar(stage, tl, validatedContent, { svgXmlBySrc: nextSvgXmlBySrc });
        if (activeState.layoutSidecar) {
          applyLayoutSidecar(stage, tl, activeState.layoutSidecar);
        }
        activeState.comp?.evaluate(0, activeState.compCtx);
      }
      await writeSidecarAtomic(sidecarPath, validatedContent);
    } catch (err) {
      if (stage) {
        try {
          applyContentSidecar(stage, tl, prevContentSidecar ?? createEmptyContentSidecar(), {
            svgXmlBySrc: prevSvgXmlBySrc,
          });
          if (activeState.layoutSidecar) {
            applyLayoutSidecar(stage, tl, activeState.layoutSidecar);
          }
          activeState.comp?.evaluate(0, activeState.compCtx);
        } catch { /* ignore */ }
      }
      activeState.contentSidecar = prevContentSidecar;
      activeState.contentSvgXmlBySrc = prevSvgXmlBySrc;
      throw err;
    }
    activeState.contentSidecar = validatedContent;
    activeState.contentSvgXmlBySrc = nextSvgXmlBySrc;
    activeState.peakCache?.clear();
    activeState.version = stateVersion++;
    const editability = buildEditabilityMap(stage, validatedContent);
    return { sidecarPath, prevContentSidecar, editability, svgXmlBySrc: nextSvgXmlBySrc };
  }

  async function applyHistoryRestorePayload(restorePayload, entry) {
    if (!restorePayload || !isPlainObject(restorePayload)) {
      return { kind: entry?.target || 'collab', broadcasts: [] };
    }
    if (Object.hasOwn(restorePayload, 'layout')) {
      const targetLayout = restorePayload.layout
        ? validateLayoutSidecar(restorePayload.layout, { stage: activeState.compCtx?.stage })
        : { version: 1, nodes: {}, waypoints: {} };
      const applied = await applyLayoutSidecarAtomically(targetLayout);
      const prevForRollback = applied.prevLayoutSidecar
        ? structuredClone(applied.prevLayoutSidecar)
        : { version: 1, nodes: {}, waypoints: {} };
      return {
        kind: 'layout',
        layout: targetLayout,
        spatialWorld: applied.spatialWorld,
        rollback: async () => {
          await applyLayoutSidecarAtomically(prevForRollback);
        },
        broadcasts: [
          ['sidecar-updated', {
            kind: 'layout',
            version: activeState.version,
            layout: targetLayout,
            spatialWorld: applied.spatialWorld,
          }],
        ],
      };
    }
    if (Object.hasOwn(restorePayload, 'timings')) {
      const tl = activeState?.compCtx?.timeline;
      const prevTimingsBefore = validateTimingsSidecar(tl ? tl.exportTimings() : { version: 1 });
      const targetTimings = restorePayload.timings
        ? validateTimingsSidecar(restorePayload.timings)
        : prevTimingsBefore;
      const applied = await applyTimingsSidecarAtomically(targetTimings);
      const prevForRollback = applied.prevTimingsSidecar
        ? structuredClone(applied.prevTimingsSidecar)
        : prevTimingsBefore;
      return {
        kind: 'timings',
        timings: targetTimings,
        rollback: async () => {
          await applyTimingsSidecarAtomically(prevForRollback);
        },
        broadcasts: [
          ['sidecar-updated', {
            kind: 'timings',
            version: activeState.version,
            fps: applied.patch.fps,
            timings: targetTimings,
            durationSec: applied.nextDurationSec,
            durationInFrames: applied.nextDurationInFrames,
            markers: applied.patch.markers,
            beats: applied.patch.beats,
            chapters: applied.patch.chapters,
            tweens: applied.patch.tweens,
            voiceTracks: applied.patch.voiceTracks,
          }],
        ],
      };
    }
    if (Object.hasOwn(restorePayload, 'content')) {
      const targetCustomPath = typeof restorePayload.path === 'string' && restorePayload.path.length > 0
        ? restorePayload.path
        : null;
      const targetSidecarPath = resolveSidecarPath(activeState.scenePath, 'content', targetCustomPath);
      const isDefaultTarget = isDefaultSidecarPath(targetSidecarPath, activeState.scenePath, 'content');
      const relTargetPath = toPosixRel(canonicalizePath(activeState.sceneDir), targetSidecarPath);
      const targetExisted = restorePayload.existed !== false;
      const prevDiskExists = fsSync.existsSync(targetSidecarPath);
      let prevDiskContent = createEmptyContentSidecar();
      if (isDefaultTarget) {
        prevDiskContent = activeState.contentSidecar
          ? structuredClone(activeState.contentSidecar)
          : createEmptyContentSidecar();
      } else if (prevDiskExists) {
        try {
          prevDiskContent = validateContentSidecar(JSON.parse(await fs.readFile(targetSidecarPath, 'utf8')));
        } catch {
          prevDiskContent = createEmptyContentSidecar();
        }
      }

      if (!targetExisted) {
        if (isDefaultTarget) {
          await applyContentSidecarAtomically(createEmptyContentSidecar());
          await fs.unlink(targetSidecarPath).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
          activeState.contentSidecar = null;
          const editability = buildEditabilityMap(activeState.compCtx?.stage, null);
          return {
            kind: 'content',
            content: createEmptyContentSidecar(),
            editability,
            rollback: async () => {
              if (prevDiskExists) await applyContentSidecarAtomically(prevDiskContent);
            },
            broadcasts: [
              ['sidecar-updated', {
                kind: 'content',
                version: activeState.version,
                content: createEmptyContentSidecar(),
                editability,
              }],
            ],
          };
        }
        await fs.unlink(targetSidecarPath).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
        return {
          kind: 'content',
          path: relTargetPath,
          content: null,
          rollback: async () => {
            if (prevDiskExists) await writeSidecarAtomic(targetSidecarPath, prevDiskContent);
          },
          broadcasts: [],
        };
      }

      const targetContent = restorePayload.content
        ? validateContentSidecar(restorePayload.content)
        : createEmptyContentSidecar();
      if (isDefaultTarget) {
        const applied = await applyContentSidecarAtomically(targetContent);
        const prevForRollback = prevDiskContent;
        return {
          kind: 'content',
          content: targetContent,
          editability: applied.editability,
          rollback: async () => {
            if (prevDiskExists) {
              await applyContentSidecarAtomically(prevForRollback);
            } else {
              await applyContentSidecarAtomically(createEmptyContentSidecar());
              await fs.unlink(targetSidecarPath).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
              activeState.contentSidecar = null;
            }
          },
          broadcasts: [
            ['sidecar-updated', {
              kind: 'content',
              version: activeState.version,
              content: targetContent,
              editability: applied.editability,
            }],
          ],
        };
      }
      await writeSidecarAtomic(targetSidecarPath, targetContent);
      return {
        kind: 'content',
        path: relTargetPath,
        content: targetContent,
        rollback: async () => {
          if (prevDiskExists) {
            await writeSidecarAtomic(targetSidecarPath, prevDiskContent);
          } else {
            await fs.unlink(targetSidecarPath).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
          }
        },
        broadcasts: [],
      };
    }
    if (Object.hasOwn(restorePayload, 'annotation')) {
      const annSnap = restorePayload.annotation;
      if (annSnap === null) {
        const createdId = entry?.after?.annotation?.id;
        if (createdId && collabStore.getAnnotation(createdId)) {
          const removed = collabStore.deleteAnnotation(createdId);
          return {
            kind: 'annotation',
            broadcasts: [
              ['collab-annotation', { action: 'deleted', id: removed.id, annotation: removed }],
            ],
          };
        }
        return { kind: 'annotation', broadcasts: [] };
      }
      if (isPlainObject(annSnap) && annSnap.id) {
        if (collabStore.getAnnotation(annSnap.id)) {
          const updated = collabStore.updateAnnotation(annSnap.id, {
            status: annSnap.status,
            text: annSnap.text,
            category: annSnap.category,
            frame: annSnap.frame,
            worldX: annSnap.worldX,
            worldY: annSnap.worldY,
            nodeId: annSnap.nodeId,
          });
          return {
            kind: 'annotation',
            broadcasts: [
              ['collab-annotation', { action: 'updated', annotation: updated }],
            ],
          };
        }
        const restored = collabStore.restoreAnnotation(annSnap);
        return {
          kind: 'annotation',
          broadcasts: [
            ['collab-annotation', { action: 'created', annotation: restored }],
          ],
        };
      }
      return { kind: 'annotation', broadcasts: [] };
    }
    return { kind: entry?.target || 'collab', broadcasts: [] };
  }

  async function approveProposalAtomically(proposalId, { decidedBy, note } = {}) {
    const existing = collabStore.getProposal(proposalId);
    if (!existing) {
      throw makeHttpError(404, `Proposal "${proposalId}" not found`);
    }
    if (existing.status !== 'pending') {
      throw makeHttpError(409, `Invalid proposal state transition: "${existing.id}" is already "${existing.status}"`);
    }
    if (decidedBy !== undefined) {
      assertAllowedObjectKeys(decidedBy, new Set(['role', 'name']), 'decidedBy');
      const dRole = nfc(decidedBy.role).trim();
      if (!['human', 'agent', 'system'].includes(dRole)) {
        throw makeHttpError(400, 'decidedBy.role must be one of human, agent, system');
      }
      if (typeof decidedBy.name !== 'string' || !nfc(decidedBy.name).trim() || nfc(decidedBy.name).trim().length > 120) {
        throw makeHttpError(400, 'decidedBy.name must be a non-empty string <= 120 characters');
      }
    }
    if (note !== undefined && note !== null && typeof note !== 'string') {
      throw makeHttpError(400, 'decisionNote must be a string');
    }

    const prevCollabSnapshot = collabStore.toJSON();
    let beforeSnapshot;
    let afterSnapshot;
    let sidecarApplied = null;
    let rollbackSidecar = null;
    let resolvedAnnotation = null;
    let prevAnnotationState = null;

    if (existing.target === 'layout') {
      const prevLayout = activeState.layoutSidecar
        ? structuredClone(activeState.layoutSidecar)
        : { version: 1, nodes: {}, waypoints: {} };
      const mergedLayout = mergeLayoutSidecar(prevLayout, existing.patch);
      const validatedLayout = validateLayoutSidecar(mergedLayout, { stage: activeState.compCtx?.stage });
      const prevLayoutFile = resolveSidecarPath(activeState.scenePath, 'layout');
      const hadPrevLayoutFile = fsSync.existsSync(prevLayoutFile);
      const applied = await applyLayoutSidecarAtomically(validatedLayout);
      beforeSnapshot = { layout: prevLayout };
      afterSnapshot = { layout: validatedLayout };
      sidecarApplied = { kind: 'layout', ...applied, layout: validatedLayout };
      rollbackSidecar = async () => {
        if (hadPrevLayoutFile) {
          await applyLayoutSidecarAtomically(prevLayout).catch(() => {});
        } else {
          await applyLayoutSidecarAtomically({ version: 1, nodes: {}, waypoints: {} }).catch(() => {});
          await fs.unlink(prevLayoutFile).catch(() => {});
          activeState.layoutSidecar = null;
        }
      };
    } else if (existing.target === 'timings') {
      const tl = activeState?.compCtx?.timeline;
      if (!tl) {
        throw makeHttpError(404, 'Active scene timeline is unavailable');
      }
      const prevTimings = activeState.timingsSidecar
        ? structuredClone(activeState.timingsSidecar)
        : validateTimingsSidecar(tl.exportTimings());
      const mergedTimings = mergeTimingsSidecar(prevTimings, existing.patch);
      const validatedTimings = validateTimingsSidecar(mergedTimings);
      const applied = await applyTimingsSidecarAtomically(validatedTimings);
      beforeSnapshot = { timings: prevTimings };
      afterSnapshot = { timings: validatedTimings };
      sidecarApplied = { kind: 'timings', ...applied, timings: validatedTimings };
      rollbackSidecar = async () => {
        await applyTimingsSidecarAtomically(prevTimings).catch(() => {});
      };
    } else if (existing.target === 'content') {
      const prevContent = activeState.contentSidecar
        ? structuredClone(activeState.contentSidecar)
        : createEmptyContentSidecar();
      const validatedContent = validateContentSidecar(existing.patch);
      const prevContentFile = resolveSidecarPath(activeState.scenePath, 'content');
      const hadPrevContentFile = fsSync.existsSync(prevContentFile);
      const applied = await applyContentSidecarAtomically(validatedContent);
      beforeSnapshot = { content: prevContent };
      afterSnapshot = { content: validatedContent };
      sidecarApplied = { kind: 'content', ...applied, content: validatedContent };
      rollbackSidecar = async () => {
        if (hadPrevContentFile) {
          await applyContentSidecarAtomically(prevContent).catch(() => {});
        } else {
          await applyContentSidecarAtomically(createEmptyContentSidecar()).catch(() => {});
          await fs.unlink(prevContentFile).catch(() => {});
          activeState.contentSidecar = null;
        }
      };
    } else if (existing.target === 'annotation') {
      const targetAnnId = existing.patch?.annotationId || existing.annotationId;
      if (targetAnnId && collabStore.getAnnotation(targetAnnId)) {
        prevAnnotationState = collabStore.getAnnotation(targetAnnId);
        const annPatch = {};
        for (const k of ['status', 'text', 'category', 'frame', 'worldX', 'worldY', 'nodeId']) {
          if (existing.patch[k] !== undefined) annPatch[k] = existing.patch[k];
        }
        if (Object.keys(annPatch).length === 0) annPatch.status = 'resolved';
        const updatedAnn = collabStore.updateAnnotation(targetAnnId, annPatch);
        beforeSnapshot = { annotation: prevAnnotationState };
        afterSnapshot = { annotation: updatedAnn };
        resolvedAnnotation = updatedAnn;
      } else if (existing.patch?.action === 'create' && existing.patch?.text) {
        const created = collabStore.addAnnotation({
          author: existing.author,
          frame: existing.patch.frame ?? 0,
          worldX: existing.patch.worldX ?? null,
          worldY: existing.patch.worldY ?? null,
          nodeId: existing.patch.nodeId ?? null,
          category: existing.patch.category ?? 'general',
          text: existing.patch.text,
        });
        beforeSnapshot = { annotation: null };
        afterSnapshot = { annotation: created };
        resolvedAnnotation = created;
      } else {
        beforeSnapshot = { annotation: null };
        afterSnapshot = { annotation: null };
      }
    }

    try {
      const decidedProposal = collabStore.markProposalStatus(existing.id, 'approved', { decidedBy, note });
      const histEntry = collabStore.recordHistory({
        actor: decidedBy ?? { role: 'human', name: 'studio-user' },
        summary: `Approve proposal: ${existing.title}`,
        target: existing.target,
        before: beforeSnapshot,
        after: afterSnapshot,
      });

      if (existing.target !== 'annotation' && existing.annotationId) {
        const linked = collabStore.getAnnotation(existing.annotationId);
        if (linked && linked.status !== 'resolved') {
          resolvedAnnotation = collabStore.updateAnnotation(existing.annotationId, { status: 'resolved' });
        }
      }

      await collabStore.save();

      if (sidecarApplied?.kind === 'layout') {
        broadcastSse('sidecar-updated', {
          kind: 'layout',
          version: activeState.version,
          layout: sidecarApplied.layout,
          spatialWorld: sidecarApplied.spatialWorld,
        });
      } else if (sidecarApplied?.kind === 'timings') {
        broadcastSse('sidecar-updated', {
          kind: 'timings',
          version: activeState.version,
          fps: sidecarApplied.patch.fps,
          timings: sidecarApplied.timings,
          durationSec: sidecarApplied.nextDurationSec,
          durationInFrames: sidecarApplied.nextDurationInFrames,
          markers: sidecarApplied.patch.markers,
          beats: sidecarApplied.patch.beats,
          chapters: sidecarApplied.patch.chapters,
          tweens: sidecarApplied.patch.tweens,
          voiceTracks: sidecarApplied.patch.voiceTracks,
        });
      } else if (sidecarApplied?.kind === 'content') {
        broadcastSse('sidecar-updated', {
          kind: 'content',
          version: activeState.version,
          content: sidecarApplied.content,
          editability: sidecarApplied.editability,
        });
      }

      if (resolvedAnnotation) {
        broadcastSse('collab-annotation', { action: 'updated', annotation: resolvedAnnotation });
      }
      broadcastSse('collab-proposal', { action: 'approved', proposal: decidedProposal });
      broadcastSse('collab-history', { action: 'recorded', entry: histEntry, history: collabStore.getHistory() });

      return {
        proposal: decidedProposal,
        historyEntry: histEntry,
        resolvedAnnotation,
      };
    } catch (err) {
      if (rollbackSidecar) {
        await rollbackSidecar();
      }
      // Restore collabStore in-memory state if save failed
      collabStore.seq = prevCollabSnapshot.seq;
      collabStore.historyCursor = prevCollabSnapshot.historyCursor;
      collabStore.history = structuredClone(prevCollabSnapshot.history);
      collabStore.annotations = structuredClone(prevCollabSnapshot.annotations);
      collabStore.proposals = structuredClone(prevCollabSnapshot.proposals);
      collabStore.messages = structuredClone(prevCollabSnapshot.messages);
      throw err;
    }
  }

  async function listWorkspaceScenes() {
    const results = [];
    const visitedDirs = new Set();
    const seenRelPaths = new Set();
    const activeKey = activeState?.scenePath ? normalizePathKey(activeState.scenePath) : '';

    const pushSceneFile = (realFile) => {
      const relPath = nfc(toPosixRel(realRepoRoot, realFile));
      const relKey = process.platform === 'win32' ? relPath.toLowerCase() : relPath;
      if (seenRelPaths.has(relKey)) return;
      seenRelPaths.add(relKey);
      results.push({
        relPath,
        name: nfc(path.basename(path.dirname(realFile)) === 'scenes'
          ? path.basename(realFile, path.extname(realFile))
          : `${path.basename(path.dirname(realFile))}/${path.basename(realFile)}`),
        active: normalizePathKey(realFile) === activeKey,
      });
    };

    const walk = async (dirPath, depth = 0) => {
      if (depth > 4) return;
      let realDir;
      try {
        realDir = await fs.realpath(dirPath);
      } catch {
        return;
      }
      const dirKey = normalizePathKey(realDir);
      if (visitedDirs.has(dirKey)) return;
      const realScenesKey = normalizePathKey(realScenesDir);
      if (dirKey !== realScenesKey && !isUnderDir(realDir, realScenesDir)) {
        return;
      }
      visitedDirs.add(dirKey);

      let entries;
      try {
        entries = await fs.readdir(realDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (!entry || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = path.join(realDir, entry.name);
        let lstat;
        try {
          lstat = await fs.lstat(full);
        } catch {
          continue;
        }
        if (lstat.isSymbolicLink()) {
          let targetReal;
          try {
            targetReal = await fs.realpath(full);
          } catch {
            continue;
          }
          if (!isUnderDir(targetReal, realScenesDir)) continue;
          const st = await fs.stat(targetReal).catch(() => null);
          if (!st) continue;
          if (st.isDirectory()) {
            await walk(targetReal, depth + 1);
          } else if (st.isFile() && JS_EXTS.has(path.extname(targetReal).toLowerCase())) {
            pushSceneFile(targetReal);
          }
          continue;
        }
        if (lstat.isDirectory()) {
          await walk(full, depth + 1);
        } else if (lstat.isFile() && JS_EXTS.has(path.extname(entry.name).toLowerCase())) {
          if (!isUnderDir(full, realScenesDir)) continue;
          pushSceneFile(full);
        }
      }
    };

    await walk(realScenesDir, 0);
    results.sort((a, b) => a.relPath.localeCompare(b.relPath));
    return results;
  }

  const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

  function hasWindowsReservedSegment(relOrName) {
    const clean = nfc(relOrName || '').trim();
    if (!clean) return false;
    return clean.split(/[\\/]+/).some((seg) => seg && WINDOWS_RESERVED_BASENAME_RE.test(seg));
  }

  function resolveSafeRenderOutPath(rawOutPath, mode, sceneId, frame) {
    const requiredExt = mode === 'thumbnail' ? '.png' : '.mp4';
    const rendersRoot = path.resolve(realRepoRoot, 'renders');
    let realRendersDir = rendersRoot;
    let rendersRootExists = false;
    try {
      const rLst = fsSync.lstatSync(rendersRoot);
      if (rLst.isSymbolicLink()) {
        throw makeHttpError(403, 'Render output root renders/ cannot be a symbolic link');
      }
      if (!rLst.isDirectory()) {
        throw makeHttpError(403, 'Render output root renders/ must be a directory');
      }
      realRendersDir = fsSync.realpathSync(rendersRoot);
      if (!isUnderDir(realRendersDir, realRepoRoot)) {
        throw makeHttpError(403, 'Render output root escapes workspace root');
      }
      rendersRootExists = true;
    } catch (err) {
      if (err?.statusCode) throw err;
      if (err?.code !== 'ENOENT') {
        throw makeHttpError(403, 'Render output root is inaccessible');
      }
    }

    let candidate;
    if (rawOutPath === undefined || rawOutPath === null || (typeof rawOutPath === 'string' && rawOutPath.trim() === '')) {
      const safeStem = nfc(sceneId || 'scene').replace(/[^a-zA-Z0-9._-]/g, '_') || 'scene';
      const fileName = mode === 'thumbnail' ? `${safeStem}-f${frame}.png` : `${safeStem}.mp4`;
      candidate = path.resolve(realRendersDir, fileName);
    } else {
      if (typeof rawOutPath !== 'string') {
        throw makeHttpError(400, 'outPath must be a string');
      }
      const trimmed = rawOutPath.trim();
      if (!trimmed) {
        throw makeHttpError(400, 'outPath must be a non-empty string');
      }
      if (trimmed.includes('\0') || /%00/i.test(trimmed)) {
        throw makeHttpError(403, 'Invalid null byte in outPath');
      }
      if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed) || /%2e%2e/i.test(trimmed)) {
        throw makeHttpError(403, 'Forbidden path traversal in outPath');
      }
      if (/^(\\\\|\/\/)/.test(trimmed)) {
        throw makeHttpError(400, 'UNC network paths are not allowed for outPath');
      }
      candidate = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(realRepoRoot, trimmed);
      if (!isUnderDir(candidate, realRendersDir)) {
        throw makeHttpError(403, 'outPath must reside strictly inside renders/');
      }
    }

    // Walk every existing ancestor inside renders/ and reject any symlink, non-dir, or escape
    const realRendersCmp = normalizePathKey(realRendersDir);
    let probe = path.dirname(candidate);
    while (true) {
      const probeCmp = normalizePathKey(probe);
      if (probeCmp === realRendersCmp) {
        break;
      }
      if (!isUnderDir(probe, realRendersDir)) {
        throw makeHttpError(403, 'Render output directory must reside inside renders/');
      }
      let probeLstat = null;
      try {
        probeLstat = fsSync.lstatSync(probe);
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          throw makeHttpError(403, 'Render output directory is inaccessible');
        }
      }
      if (probeLstat) {
        if (probeLstat.isSymbolicLink()) {
          throw makeHttpError(403, 'Forbidden symlink in render output directory');
        }
        if (!probeLstat.isDirectory()) {
          throw makeHttpError(400, 'Render output parent path is not a directory');
        }
        let realProbe;
        try {
          realProbe = fsSync.realpathSync(probe);
        } catch {
          throw makeHttpError(403, 'Forbidden dangling symlink in render output directory');
        }
        if (normalizePathKey(realProbe) !== realRendersCmp && !isUnderDir(realProbe, realRendersDir)) {
          throw makeHttpError(403, 'Render output directory escapes renders/ via symlink');
        }
      }
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }

    // Check target itself: reject ANY symlink (403) and ANY existing directory (400)
    let realTarget = candidate;
    try {
      const lst = fsSync.lstatSync(candidate);
      if (lst.isSymbolicLink()) {
        throw makeHttpError(403, 'Forbidden symbolic link for render outPath');
      }
      if (lst.isDirectory()) {
        throw makeHttpError(400, 'Render outPath cannot be an existing directory');
      }
      realTarget = fsSync.realpathSync(candidate);
      if (!isUnderDir(realTarget, realRendersDir)) {
        throw makeHttpError(403, 'Render outPath escapes renders/ directory');
      }
    } catch (err) {
      if (err?.statusCode) throw err;
      if (err?.code !== 'ENOENT') {
        throw makeHttpError(403, 'Render outPath is inaccessible');
      }
      // Target does not exist yet: resolve its nearest existing parent if renders/ exists
      if (rendersRootExists) {
        const relFromRenders = path.relative(realRendersDir, candidate);
        realTarget = path.resolve(realRendersDir, relFromRenders);
      }
    }

    // Validate required extension strictly AFTER resolving real paths
    if (path.extname(realTarget).toLowerCase() !== requiredExt) {
      throw makeHttpError(400, `outPath for mode="${mode}" must end with "${requiredExt}"`);
    }

    // Reject Windows reserved device basenames anywhere inside renders/
    const relInsideRenders = path.relative(realRendersDir, realTarget);
    if (hasWindowsReservedSegment(relInsideRenders)) {
      throw makeHttpError(400, `outPath must not use a Windows reserved filename: "${relInsideRenders}"`);
    }

    return {
      absOutPath: realTarget,
      relOutPath: nfc(toPosixRel(realRepoRoot, realTarget)),
      realRendersDir,
    };
  }

  function serializeRenderJob(job) {
    if (!job) return null;
    return {
      id: job.id,
      pid: job.child?.pid ?? null,
      mode: job.mode,
      status: job.status,
      sceneId: job.sceneId,
      relScenePath: job.relScenePath,
      outPath: job.relOutPath,
      frame: job.frame,
      section: job.section ?? null,
      startFrame: job.startFrame ?? null,
      endFrame: job.endFrame ?? null,
      progress: job.progress,
      error: job.error,
      startedEpoch: job.startedEpoch,
    };
  }

  async function runServerFullAudit(auditMode = 'full', { signal = null } = {}) {
    const s = activeState;
    if (!s?.scenePath || !s?.sceneDef) {
      throw makeHttpError(404, 'No active scene available to audit');
    }
    if (s.mode === 'memory') {
      throw makeHttpError(409, 'Cannot audit an unsaved in-memory scene; save or select a file-backed scene first');
    }

    const sceneDef = s.sceneDef;
    const expectedDurationSec = sceneDef.durationInFrames / sceneDef.fps;
    const timeline = new Timeline({
      fps: sceneDef.fps,
      seed: 1337,
      duration: expectedDurationSec,
    });
    const audioBridge = createTimelineAudioBridge(timeline);
    let registry = null;
    try {
      registry = createDefaultAssetRegistry({ baseUrl: REPO_ROOT });
      await registry.load();
    } catch {
      registry = null;
    }

    const comp = new Composition(sceneDef);
    const compCtx = await comp.setup(sceneDef.props ?? sceneDef.defaultProps ?? {}, {
      timeline,
      audio: audioBridge,
      assets: registry,
      readyOptions: { checkFonts: false, checkMedia: false },
    });
    if (s.timingsSidecar && compCtx.timeline) {
      compCtx.timeline.loadTimings(s.timingsSidecar);
    }
    if (s.contentSidecar && compCtx.stage) {
      applyContentSidecar(compCtx.stage, compCtx.timeline, s.contentSidecar, {
        svgXmlBySrc: s.contentSvgXmlBySrc ?? {},
      });
    }
    if (s.layoutSidecar && compCtx.stage) {
      applyLayoutSidecar(compCtx.stage, compCtx.timeline, s.layoutSidecar);
    }
    comp.evaluate(0, compCtx);

    // 1. Visual Auditor
    let visual;
    try {
      const visualRaw = auditMode === 'geometry'
        ? auditSceneGeometry(compCtx.stage, compCtx.timeline, [0, Math.max(0, Math.floor((sceneDef.durationInFrames - 1) * 0.5)), Math.max(0, sceneDef.durationInFrames - 1)], {
            evaluateFrame: (f) => comp.evaluate(f, compCtx),
            includeSpatialPan: true,
          })
        : await runVisualAudit(s.scenePath, {
            layoutSidecar: s.layoutSidecar,
            timingsSidecar: s.timingsSidecar,
            contentSidecar: s.contentSidecar,
            includeSpatialPan: true,
            signal,
          });
      const vList = Array.isArray(visualRaw.violations) ? visualRaw.violations : [];
      visual = {
        auditor: 'visual',
        passed: Boolean(visualRaw.passed),
        sampledFrames: visualRaw.sampledFrames ?? [],
        errors: vList.filter((v) => v.severity === 'error'),
        warnings: vList.filter((v) => v.severity === 'warning'),
        violations: vList,
        metrics: visualRaw.metrics ?? {},
      };
    } catch (visErr) {
      if (signal?.aborted || visErr?.name === 'AbortError' || visErr?.code === 'ABORT_ERR') {
        throw makeHttpError(503, 'Audit aborted because Studio server is closing');
      }
      const errItem = {
        frame: 0,
        severity: 'error',
        rule: 'visual-runtime-error',
        nodeIds: [],
        message: nfc(`VisualAudit failed: ${visErr?.message || visErr}`),
        details: { error: visErr?.message || String(visErr) },
      };
      visual = {
        auditor: 'visual',
        passed: false,
        sampledFrames: [],
        errors: [errItem],
        warnings: [],
        violations: [errItem],
        metrics: {},
      };
    }

    // 2. Sim Auditor
    const sim = auditSimulations(compCtx.stage);

    // 3. Asset Auditor (includes Vietnam Sovereignty QA)
    const asset = await auditAssets({
      stage: compCtx.stage,
      timeline: compCtx.timeline,
      registry,
      rootDir: REPO_ROOT,
      sceneDir: s.sceneDir,
      checkDisk: true,
      checkFonts: true,
    });

    // 4. Audio Auditor
    let audio;
    try {
      const audioGraph = compCtx.timeline.toAudioEventGraph();
      const mixDurationSec = Math.max(expectedDurationSec, compCtx.timeline.getDuration());
      const sampleBank = new SampleBank({
        sampleRate: 48000,
        baseDir: s.sceneDir ?? REPO_ROOT,
      });
      const mixer = new OfflineMixer({
        sampleRate: 48000,
        baseDir: s.sceneDir ?? REPO_ROOT,
        sampleBank,
        mastering: true,
      });
      const mixed = await mixer.mix(
        { ...audioGraph, durationSec: mixDurationSec, sampleRate: 48000 },
        { durationSec: mixDurationSec, sampleRate: 48000, mastering: true },
      );
      audio = auditAudioMix(mixed, compCtx.timeline, {
        expectedDurationSec: mixDurationSec,
        strictLoudness: true,
      });
    } catch {
      audio = auditAudioGraph(compCtx.timeline);
    }

    const totalErrors =
      (visual.errors?.length ?? 0)
      + (audio.errors?.length ?? 0)
      + (sim.errors?.length ?? 0)
      + (asset.errors?.length ?? 0);
    const totalWarnings =
      (visual.warnings?.length ?? 0)
      + (audio.warnings?.length ?? 0)
      + (sim.warnings?.length ?? 0)
      + (asset.warnings?.length ?? 0);

    return {
      ok: true,
      passed: Boolean(visual.passed && audio.passed && sim.passed && asset.passed),
      sceneId: nfc(sceneDef.id),
      relPath: isUnderDir(s.scenePath, realRepoRoot) ? nfc(toPosixRel(realRepoRoot, s.scenePath)) : nfc(path.basename(s.scenePath)),
      auditors: { visual, audio, sim, asset },
      summary: { totalErrors, totalWarnings },
    };
  }

  async function switchActiveSceneFile(absTarget) {
    const myOpenSeq = ++openSceneSeq;
    let validated;
    let nextState;
    try {
      validated = await validateStudioScene(absTarget, { props: options.props });
      nextState = await buildStateFromFile(validated);
      if (nextState.nodeEvalError) {
        throw nextState.nodeEvalError;
      }
    } catch (err) {
      throw makeHttpError(422, err?.message || 'Invalid scene module');
    }

    if (myOpenSeq !== openSceneSeq || isClosed) {
      throw makeHttpError(409, 'Scene switch superseded by a newer request');
    }

    try {
      resolveBoardPath(nextState.scenePath, boardStore.boardFileName);
    } catch (err) {
      throw makeHttpError(err?.statusCode || 403, err?.message || 'Invalid storyboard board path');
    }

    sceneEpoch += 1;
    activeState = nextState;
    await collabStore.switchScene(activeState.scenePath).catch(() => {});
    const boardSwitch = await boardStore.switchScene(activeState.scenePath);
    const boardError = boardSwitch?.loadError ?? boardStore.loadError ?? null;
    await syncRegisteredSession().catch(() => {});
    armWatchersForScene(validated);

    broadcastSse('scene-updated', {
      version: activeState.version,
      id: activeState.sceneDef.id,
      durationInFrames: activeState.sceneDef.durationInFrames,
      scenePath: activeState.scenePath,
      boardError,
    });

    return {
      cancelled: false,
      scenePath: activeState.scenePath,
      id: nfc(activeState.sceneDef.id),
      durationInFrames: activeState.sceneDef.durationInFrames,
      version: activeState.version,
      boardError,
    };
  }

  const handleSequenceRoute = createSequenceRoutes({
    sequenceStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveSceneInfo: () => {
      let relPath = 'scene.js';
      if (activeState?.scenePath) {
        if (isUnderDir(activeState.scenePath, realRepoRoot)) {
          relPath = toPosixRel(realRepoRoot, activeState.scenePath);
        } else if (isUnderDir(activeState.scenePath, projectStore.projectsRoot)) {
          relPath = `projects/${toPosixRel(projectStore.projectsRoot, activeState.scenePath)}`;
        } else {
          relPath = path.basename(activeState.scenePath);
        }
      }
      return {
        scenePath: activeState?.scenePath ?? null,
        meta: {
          id: activeState?.sceneDef?.id ?? 'Active Scene',
          relPath,
          fps: activeState?.sceneDef?.fps ?? activeState?.compCtx?.stage?.fps ?? 60,
          durationInFrames: activeState?.comp?.durationInFrames ?? activeState?.sceneDef?.durationInFrames ?? 300,
        },
      };
    },
    broadcastSse,
  });

  const handleProjectRoute = createProjectRoutes({
    projectStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    openSceneFile: switchActiveSceneFile,
    broadcastSse,
  });

  const handleWorkspaceRoute = createWorkspaceRoutes({
    workspaceStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    broadcastSse,
  });

  const handleCameraRoute = createCameraRoutes({
    cameraStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    broadcastSse,
  });

  const handleMotionRoute = createMotionRoutes({
    motionStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    getActiveSceneState: () => activeState,
    broadcastSse,
  });

  const handleCompositorRoute = createCompositorRoutes({
    compositorStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    broadcastSse,
  });

  const handleGraphRoute = createGraphRoutes({
    graphStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    broadcastSse,
  });

  const handleRenderQueueRoute = createRenderQueueRoutes({
    renderQueueStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    getActiveSceneMode: () => activeState?.mode ?? null,
    getActiveSceneMeta: () => ({
      id: nfc(activeState?.sceneDef?.id || ''),
      width: activeState?.sceneDef?.width ?? 1920,
      height: activeState?.sceneDef?.height ?? 1080,
      fps: activeState?.sceneDef?.fps ?? 60,
      durationInFrames: activeState?.sceneDef?.durationInFrames ?? 1,
      sections: Array.isArray(activeState?.sceneDef?.sections) ? activeState.sceneDef.sections : [],
    }),
    getActiveProjectId: (sp) => resolveActiveProjectId(sp),
  });

  const handleWorkspaceLayoutRoute = createWorkspaceLayoutRoutes({
    workspaceLayoutStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    getActiveProjectId: (sp) => resolveActiveProjectId(sp),
    broadcastSse,
  });

  function enqueueActiveContentMutation(task) {
    const key = activeState?.scenePath
      ? `content:${resolveSidecarPath(activeState.scenePath, 'content', null)}`
      : 'content:__none__';
    const prev = sharedStoreQueues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    sharedStoreQueues.set(key, next);
    return next.finally(() => {
      if (sharedStoreQueues.get(key) === next) sharedStoreQueues.delete(key);
    });
  }

  const handleLibraryRoute = createLibraryRoutes({
    assetIndexStore,
    componentStore,
    designSystemStore,
    sendJson,
    readRequestBody,
    verifyCollabRead: _verifyCollabRead,
    verifyCreatorMutation: _verifyCreatorMutation,
    verifyHumanMutation: _verifyHumanMutation,
    getActiveScenePath: () => activeState?.scenePath ?? null,
    mutateActiveContentSidecar: async (mutator) => enqueueActiveContentMutation(async () => {
      const current = activeState?.contentSidecar ? structuredClone(activeState.contentSidecar) : createEmptyContentSidecar();
      const outcome = await mutator(current);
      if (outcome && outcome.content) {
        const validated = validateContentSidecar(outcome.content);
        const applied = await applyContentSidecarAtomically(validated, null);
        broadcastSse('sidecar-updated', {
          kind: 'content',
          version: activeState.version,
          content: validated,
          editability: applied.editability,
        });
        return { ...outcome, applied };
      }
      return outcome;
    }),
    readActiveContentSidecar: async () => (activeState?.contentSidecar ? structuredClone(activeState.contentSidecar) : createEmptyContentSidecar()),
    writeActiveContentSidecar: async (nextContent) => enqueueActiveContentMutation(async () => {
      const validated = validateContentSidecar(nextContent);
      const applied = await applyContentSidecarAtomically(validated, null);
      broadcastSse('sidecar-updated', {
        kind: 'content',
        version: activeState.version,
        content: validated,
        editability: applied.editability,
      });
      return applied;
    }),
    broadcastSse,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      if (rawUrl.includes('\0') || /%00/i.test(rawUrl) || /\.\.|%2e%2e/i.test(rawUrl)) {
        sendJson(res, 403, { error: 'Forbidden path traversal' });
        return;
      }

      const parsedUrl = new URL(rawUrl, `http://${urlHost}`);
      const pathname = parsedUrl.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        const rawHtml = await fs.readFile(path.join(UI_DIR, 'index.html'), 'utf8');
        const metaTags = [`<meta name="fremion-csrf-token" content="${escapeHtmlAttr(csrfToken)}">`];
        if (desktopMode && desktopToken) {
          metaTags.push(`<meta name="fremion-desktop-token" content="${escapeHtmlAttr(desktopToken)}">`);
        }
        const metaBlock = metaTags.join('\n  ');
        const injectedHtml = rawHtml.includes('</head>')
          ? rawHtml.replace('</head>', `  ${metaBlock}\n</head>`)
          : `${metaBlock}\n${rawHtml}`;
        sendText(res, 200, injectedHtml, 'text/html; charset=utf-8', {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return;
      }

      if (method === 'GET' && pathname === '/content-sidecar.js') {
        const shim = "export * from '/src/studio/content-sidecar.js';\nexport { default } from '/src/studio/content-sidecar.js';\n";
        sendText(res, 200, shim, 'application/javascript; charset=utf-8', {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return;
      }

      if (method === 'GET' && (
        pathname === '/studio.js'
        || pathname === '/studio.css'
        || pathname === '/w12.css'
        || pathname === '/i18n.js'
        || pathname === '/command-palette.js'
        || pathname === '/panel-registry.js'
        || pathname === '/waveform.js'
        || pathname === '/curve-editor.js'
        || pathname === '/qa-overlay.js'
        || pathname === '/stage-gizmo.js'
        || pathname === '/dope-sheet.js'
        || pathname === '/spatial-minimap.js'
        || pathname === '/character-panel.js'
        || pathname === '/collab-panel.js'
        || pathname === '/project-hub.js'
        || pathname === '/board-renderer.js'
        || pathname === '/board-canvas.js'
        || pathname === '/timeline-editor.js'
        || pathname === '/content-editor.js'
        || pathname === '/manifest.webmanifest'
        || pathname === '/icon.svg'
        || pathname === '/app-icon-192.png'
        || pathname === '/app-icon-512.png'
      )) {
        await serveStaticFile(res, path.join(UI_DIR, pathname.slice(1)), 'no-store');
        return;
      }

      if (method === 'GET' && pathname.startsWith('/w12/')) {
        const sub = pathname.slice('/w12/'.length);
        const w12Dir = path.join(UI_DIR, 'w12');
        const resolved = resolveContainedPath(w12Dir, sub);
        if (resolved.error) {
          sendJson(res, resolved.error, { error: 'Invalid W12 UI asset path' });
          return;
        }
        const ext = path.extname(resolved.path).toLowerCase();
        if (ext !== '.js' && ext !== '.css') {
          sendJson(res, 403, { error: 'Forbidden W12 asset extension' });
          return;
        }
        try {
          const realW12Dir = await fs.realpath(w12Dir);
          const realFile = await assertRealContainment(resolved.path, resolved.baseDir, realW12Dir);
          if (!realFile) {
            sendJson(res, 403, { error: 'Forbidden W12 UI asset path' });
            return;
          }
          await serveStaticFile(res, realFile, 'no-store');
        } catch (err) {
          sendJson(res, err?.statusCode || (err?.code === 'ENOENT' ? 404 : 403), { error: 'W12 UI asset not found' });
        }
        return;
      }

      if (method === 'GET' && pathname.startsWith('/assets/')) {
        const sub = pathname.slice('/assets/'.length);
        const resolved = resolveContainedPath(path.join(REPO_ROOT, 'assets'), sub);
        if (resolved.error) {
          sendJson(res, resolved.error, { error: 'Invalid asset path' });
          return;
        }
        try {
          const realFile = await assertRealContainment(resolved.path, resolved.baseDir, realAssetsDir);
          if (!realFile) {
            sendJson(res, 404, { error: 'Asset not found' });
            return;
          }
          await serveStaticFile(res, realFile, 'public, max-age=3600');
        } catch (err) {
          sendJson(res, err?.code === 'ENOENT' ? 404 : 403, { error: 'Asset unavailable' });
        }
        return;
      }

      if (method === 'GET' && pathname.startsWith('/src/')) {
        const sub = pathname.slice('/src/'.length);
        const resolved = resolveContainedPath(path.join(REPO_ROOT, 'src'), sub);
        if (resolved.error) {
          sendJson(res, resolved.error, { error: 'Invalid source path' });
          return;
        }
        try {
          const realFile = await assertRealContainment(resolved.path, resolved.baseDir, realSrcDir);
          if (!realFile) {
            sendJson(res, 404, { error: 'Source file not found' });
            return;
          }
          await serveStaticFile(res, realFile, 'no-store');
        } catch (err) {
          sendJson(res, err?.code === 'ENOENT' ? 404 : 403, { error: 'Source file unavailable' });
        }
        return;
      }

      if (method === 'GET' && pathname.startsWith('/__scene_dir/')) {
        const sceneDir = activeState?.sceneDir;
        if (!sceneDir) {
          sendJson(res, 404, { error: 'No active scene directory' });
          return;
        }
        const sub = pathname.slice('/__scene_dir/'.length);
        const resolved = resolveContainedPath(sceneDir, sub);
        if (resolved.error) {
          sendJson(res, resolved.error, { error: 'Invalid scene dependency path' });
          return;
        }
        const ext = path.extname(resolved.path).toLowerCase();
        if (!JS_EXTS.has(ext) && !AUDIO_EXTS.has(ext) && !IMAGE_EXTS.has(ext) && !DATA_EXTS.has(ext)) {
          sendJson(res, 403, { error: 'Unsupported scene asset extension' });
          return;
        }
        try {
          const realFile = await assertRealContainment(resolved.path, resolved.baseDir);
          if (!realFile) {
            sendJson(res, 404, { error: 'Scene asset not found' });
            return;
          }
          if (JS_EXTS.has(ext)) {
            const rawDep = await fs.readFile(realFile, 'utf8');
            const rewritten = rewriteModuleForBrowser(rawDep, {
              repoRoot: REPO_ROOT,
              sceneDir: path.dirname(realFile),
              allowedSceneDeps: activeState.allowedSceneDeps,
              allowedLocalAudio: activeState.allowedLocalAudio,
            });
            sendText(res, 200, rewritten, 'application/javascript; charset=utf-8', {
              'Cache-Control': 'no-store',
            });
          } else {
            await serveStaticFile(res, realFile, 'no-store');
          }
        } catch (err) {
          sendJson(res, err?.code === 'ENOENT' ? 404 : 403, { error: 'Scene asset unavailable' });
        }
        return;
      }

      if (method === 'GET' && pathname.startsWith('/api/scene-dep/')) {
        const rest = pathname.slice('/api/scene-dep/'.length);
        const token = rest.split('/')[0];
        const targetFile = activeState?.allowedSceneDeps?.get(token);
        if (!targetFile) {
          sendJson(res, 404, { error: 'Unknown scene dependency token' });
          return;
        }
        const rawDep = await fs.readFile(targetFile, 'utf8');
        const rewritten = rewriteModuleForBrowser(rawDep, {
          repoRoot: REPO_ROOT,
          sceneDir: path.dirname(targetFile),
          allowedSceneDeps: activeState.allowedSceneDeps,
          allowedLocalAudio: activeState.allowedLocalAudio,
        });
        sendText(res, 200, rewritten, 'application/javascript; charset=utf-8', {
          'Cache-Control': 'no-store',
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/local-audio') {
        const rawAudioParam = parsedUrl.searchParams.get('path') || '';
        if (!rawAudioParam || rawAudioParam.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawAudioParam)) {
          sendJson(res, 403, { error: 'Invalid audio path' });
          return;
        }
        const ext = path.extname(rawAudioParam).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) {
          sendJson(res, 403, { error: 'Unsupported audio extension' });
          return;
        }
        const resolvedAudio = path.resolve(rawAudioParam);
        const isWhitelisted = activeState.allowedLocalAudio.has(normalizePathKey(resolvedAudio));
        const sfxDir = path.join(REPO_ROOT, 'assets', 'sfx');
        const inSfxDir = isUnderDir(resolvedAudio, sfxDir);
        const inSceneDir = Boolean(activeState.sceneDir && isUnderDir(resolvedAudio, activeState.sceneDir));

        if (!isWhitelisted && !inSfxDir && !inSceneDir) {
          sendJson(res, 403, { error: 'Audio path is not whitelisted for the active scene' });
          return;
        }

        try {
          if (!isWhitelisted) {
            const container = inSfxDir ? sfxDir : activeState.sceneDir;
            const realFile = await assertRealContainment(resolvedAudio, container);
            if (!realFile) {
              sendJson(res, 404, { error: 'Audio file not found' });
              return;
            }
            await serveStaticFile(res, realFile, 'no-store');
          } else {
            const st = await fs.stat(resolvedAudio);
            if (!st.isFile()) {
              sendJson(res, 404, { error: 'Audio file not found' });
              return;
            }
            await serveStaticFile(res, resolvedAudio, 'no-store');
          }
        } catch (err) {
          sendJson(res, err?.code === 'ENOENT' ? 404 : 403, { error: 'Audio file unavailable' });
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/scene-module') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        sendText(res, 200, activeState.rewrittenSource, 'application/javascript; charset=utf-8', {
          'Cache-Control': 'no-store',
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/scene') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        sendJson(res, 200, buildScenePayload());
        return;
      }

      if (method === 'GET' && pathname === '/api/audio-peaks') {
        const rawBuckets = parsedUrl.searchParams.get('buckets');
        let buckets = 480;
        if (rawBuckets !== null && rawBuckets !== '') {
          if (!/^\d+$/.test(rawBuckets)) {
            sendJson(res, 400, { error: `Invalid buckets query parameter: "${rawBuckets}"` });
            return;
          }
          buckets = Number(rawBuckets);
          if (!Number.isInteger(buckets) || buckets < 16 || buckets > 4096) {
            sendJson(res, 400, { error: `buckets must be an integer in [16, 4096], got ${rawBuckets}` });
            return;
          }
        }

        const mode = parsedUrl.searchParams.get('mode') || 'split';
        if (mode !== 'mix' && mode !== 'split') {
          sendJson(res, 400, { error: `Invalid mode query parameter: "${mode}"` });
          return;
        }

        const payload = await computeActiveAudioPeaks(buckets, mode);
        sendJson(res, 200, payload);
        return;
      }

      if (method === 'GET' && pathname === '/api/timeline/patch') {
        const tl = activeState?.compCtx?.timeline;
        if (!tl) {
          sendJson(res, 404, { error: 'Active scene timeline is unavailable' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          sceneId: nfc(activeState.sceneDef.id),
          patch: tl.exportTimings(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/timeline/markers') {
        const authCheck = _verifyMutationRequest(req, { requireCsrf: false });
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        const tl = activeState?.compCtx?.timeline;
        if (!tl) {
          sendJson(res, 404, { error: 'Active scene timeline is unavailable' });
          return;
        }

        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }

        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { error: `Invalid JSON body: ${err.message}` });
          return;
        }

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { error: 'Request body must be a JSON object' });
          return;
        }

        try {
          if (body.markers && typeof body.markers === 'object' && !Array.isArray(body.markers)) {
            const entries = Object.entries(body.markers);
            if (entries.length === 0) {
              sendJson(res, 400, { error: 'markers map must not be empty' });
              return;
            }
            for (const [mName, mVal] of entries) {
              const t = typeof mVal === 'number' ? mVal : mVal?.time;
              if (typeof mName !== 'string' || !mName.trim() || typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
                sendJson(res, 400, { error: `Invalid marker entry "${mName}": time must be finite >= 0` });
                return;
              }
            }
            for (const [mName, mVal] of entries) {
              const t = typeof mVal === 'number' ? mVal : mVal?.time;
              tl.updateMarker(mName, t, { upsert: true, ripple: false, recompile: false });
            }
            if (tl._choreographies.length > 0) {
              tl.recompileChoreographies();
            }
          } else {
            const { markerName, time, ripple = false, durationSec } = body;
            if (typeof markerName !== 'string' || !markerName.trim()) {
              sendJson(res, 400, { error: 'markerName must be a non-empty string' });
              return;
            }
            if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
              sendJson(res, 400, { error: `Marker time must be a finite number >= 0, got ${time}` });
              return;
            }
            tl.updateMarker(markerName, time, { ripple: Boolean(ripple), upsert: true });
            if (durationSec !== undefined && durationSec !== null) {
              if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
                sendJson(res, 400, { error: `durationSec must be a positive finite number, got ${durationSec}` });
                return;
              }
              tl.durationOverride = Math.max(tl.durationOverride ?? 0, durationSec);
            }
          }

          tl.bake();
          activeState.comp?.evaluate(0, activeState.compCtx);
        } catch (err) {
          sendJson(res, err instanceof RangeError || err instanceof TypeError ? 400 : 422, {
            error: err?.message || 'Failed to update timeline markers',
          });
          return;
        }

        activeState.peakCache?.clear();
        activeState.version = stateVersion++;
        const patch = tl.exportTimings();
        const effFps = tl.fps > 0 ? tl.fps : activeState.sceneDef.fps;
        const nextDurationSec = Math.max(1 / effFps, tl.getDuration());
        const nextDurationInFrames = Math.max(1, Math.round(nextDurationSec * effFps));

        const upsertedMarkerNames = new Set(
          body.markers && typeof body.markers === 'object' && !Array.isArray(body.markers)
            ? Object.keys(body.markers).map((k) => nfc(k).trim()).filter(Boolean)
            : (typeof body.markerName === 'string' && body.markerName.trim() ? [nfc(body.markerName).trim()] : []),
        );
        const rippleActive = !body.markers && Boolean(body.ripple);
        const nextSidecar = activeState.timingsSidecar && typeof activeState.timingsSidecar === 'object'
          ? structuredClone(activeState.timingsSidecar)
          : { version: 1, fps: patch.fps };
        nextSidecar.version = 1;
        nextSidecar.fps = patch.fps;
        nextSidecar.markers = structuredClone(patch.markers);
        if (rippleActive) {
          nextSidecar.beats = structuredClone(patch.beats);
          nextSidecar.chapters = structuredClone(patch.chapters);
          nextSidecar.tweens = structuredClone(patch.tweens);
          nextSidecar.voiceTracks = structuredClone(patch.voiceTracks);
        }
        if (Array.isArray(nextSidecar.deletedMarkers) && upsertedMarkerNames.size > 0) {
          const remainingDeleted = nextSidecar.deletedMarkers.filter(
            (name) => !upsertedMarkerNames.has(nfc(name).trim()),
          );
          if (remainingDeleted.length > 0) nextSidecar.deletedMarkers = remainingDeleted;
          else delete nextSidecar.deletedMarkers;
        }
        activeState.timingsSidecar = nextSidecar;

        const markerOp = !body.markers
          ? { markerName: body.markerName, time: body.time, ripple: Boolean(body.ripple) }
          : null;

        broadcastSse('timeline-updated', {
          version: activeState.version,
          reason: 'markers',
          fps: patch.fps,
          durationSec: nextDurationSec,
          durationInFrames: nextDurationInFrames,
          markerOp,
          timings: nextSidecar,
          timingsSidecar: nextSidecar,
          markers: patch.markers,
          beats: patch.beats,
          chapters: patch.chapters,
          tweens: patch.tweens,
          voiceTracks: patch.voiceTracks,
        });

        sendJson(res, 200, {
          ok: true,
          version: activeState.version,
          fps: patch.fps,
          durationSec: nextDurationSec,
          durationInFrames: nextDurationInFrames,
          timings: nextSidecar,
          timingsSidecar: nextSidecar,
          markers: patch.markers,
          beats: patch.beats,
          chapters: patch.chapters,
          tweens: patch.tweens,
          voiceTracks: patch.voiceTracks,
          patch,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/timeline/easing') {
        const authCheck = _verifyMutationRequest(req, { requireCsrf: false });
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        const tl = activeState?.compCtx?.timeline;
        if (!tl) {
          sendJson(res, 404, { error: 'Active scene timeline is unavailable' });
          return;
        }

        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }

        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { error: `Invalid JSON body: ${err.message}` });
          return;
        }

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { error: 'Request body must be a JSON object' });
          return;
        }

        const hasKey = typeof body.choreoKey === 'string' && body.choreoKey.trim().length > 0;
        const hasOrder = typeof body.order === 'number' && Number.isInteger(body.order);
        if (!hasKey && !hasOrder) {
          sendJson(res, 400, { error: 'Request body requires integer order or non-empty choreoKey' });
          return;
        }
        if (body.ease === undefined || body.ease === null || typeof body.ease === 'function') {
          sendJson(res, 400, { error: 'Request body requires ease preset string or descriptor object' });
          return;
        }

        const targetKey = hasKey ? body.choreoKey.trim() : body.order;
        try {
          tl.setTweenEasing(targetKey, body.ease);
          tl.bake();
          activeState.comp?.evaluate(0, activeState.compCtx);
        } catch (err) {
          const msg = String(err?.message || '');
          const status = msg.startsWith('Unknown tween') ? 404 : 400;
          sendJson(res, status, { error: msg || 'Invalid easing update' });
          return;
        }

        activeState.version = stateVersion++;
        const patch = tl.exportTimings();
        const nextSidecar = activeState.timingsSidecar && typeof activeState.timingsSidecar === 'object'
          ? structuredClone(activeState.timingsSidecar)
          : { version: 1, fps: patch.fps };
        nextSidecar.version = 1;
        nextSidecar.fps = patch.fps;
        nextSidecar.tweens = structuredClone(patch.tweens);
        activeState.timingsSidecar = nextSidecar;
        const updatedTween = patch.tweens.find((tw) =>
          (hasKey ? tw.choreoKey === targetKey : tw.order === targetKey),
        ) ?? null;

        broadcastSse('timeline-updated', {
          version: activeState.version,
          reason: 'easing',
          timings: nextSidecar,
          timingsSidecar: nextSidecar,
          tweens: patch.tweens,
        });

        sendJson(res, 200, {
          ok: true,
          version: activeState.version,
          timings: nextSidecar,
          timingsSidecar: nextSidecar,
          tween: updatedTween,
          tweens: patch.tweens,
          patch,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/excalidraw/export') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        if (!activeState.compCtx || !activeState.comp) {
          sendJson(res, 500, { error: 'Active scene stage is unavailable for Excalidraw export' });
          return;
        }
        const frameParam = parsedUrl.searchParams.get('frame');
        const rawFrame = frameParam !== null ? Number(frameParam) : 0;
        const frame = Number.isInteger(rawFrame) && rawFrame >= 0
          ? Math.min(rawFrame, activeState.sceneDef.durationInFrames - 1)
          : 0;
        activeState.comp.evaluate(frame, activeState.compCtx);
        const exported = sceneToExcalidraw(activeState.compCtx.stage, activeState.compCtx.timeline, {
          frame,
          includeMeta: true,
        });
        sendJson(res, 200, exported);
        return;
      }

      if (method === 'POST' && pathname === '/api/excalidraw/import') {
        const authCheck = _verifyMutationRequest(req, { requireCsrf: false });
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }

        let parsedJson;
        try {
          parsedJson = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { error: `Invalid JSON body: ${err.message}` });
          return;
        }

        let spec;
        let generatedSource;
        try {
          spec = excalidrawToSceneSpec(parsedJson, {
            width: activeState.sceneDef.width,
            height: activeState.sceneDef.height,
            fps: activeState.sceneDef.fps,
          });
          generatedSource = generateSceneModule(spec, { importFrom: '/src/index.js' });
        } catch (err) {
          const status = err instanceof ExcalidrawCodecError ? 422 : 400;
          sendJson(res, status, { error: err.message || 'Invalid Excalidraw scene payload' });
          return;
        }

        try {
          activeState = await buildStateFromGeneratedSource(generatedSource, spec);
        } catch (err) {
          sendJson(res, 422, { error: `Failed to evaluate imported scene: ${err.message}` });
          return;
        }

        broadcastSse('scene-updated', {
          version: activeState.version,
          id: activeState.sceneDef.id,
          durationInFrames: activeState.sceneDef.durationInFrames,
        });

        sendJson(res, 200, {
          ok: true,
          id: activeState.sceneDef.id,
          durationInFrames: activeState.sceneDef.durationInFrames,
          version: activeState.version,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/layout') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        const customPath = parsedUrl.searchParams.get('path');
        let sidecarPath;
        try {
          sidecarPath = resolveSidecarPath(activeState.scenePath, 'layout', customPath);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let layout = activeState.layoutSidecar ?? { version: 1, nodes: {}, waypoints: {} };
        try {
          const raw = await fs.readFile(sidecarPath, 'utf8');
          layout = validateLayoutSidecar(JSON.parse(raw), { stage: activeState.compCtx?.stage });
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
            return;
          }
        }
        sendJson(res, 200, { ok: true, path: path.basename(sidecarPath), layout });
        return;
      }

      if (method === 'POST' && (pathname === '/api/layout' || pathname === '/api/sidecar')) {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        const queryPath = parsedUrl.searchParams.get('path');
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let parsedBody;
        try {
          parsedBody = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        if (!isPlainObject(parsedBody)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
          return;
        }

        let bodyPath = null;
        if (parsedBody.path !== undefined && parsedBody.path !== null) {
          if (typeof parsedBody.path !== 'string') {
            sendJson(res, 400, { ok: false, error: 'Sidecar path must be a string' });
            return;
          }
          bodyPath = parsedBody.path;
        }
        if (parsedBody.path !== undefined) {
          delete parsedBody.path;
        }

        let sidecarPath;
        let validatedLayout;
        let layoutPayload;
        if (pathname === '/api/sidecar' && Object.hasOwn(parsedBody, 'layout')) {
          const extraKeys = Object.keys(parsedBody).filter((k) => k !== 'layout');
          if (extraKeys.length > 0) {
            sendJson(res, 400, {
              ok: false,
              error: `Unknown top-level field(s) alongside "layout" in /api/sidecar request: ${extraKeys.join(', ')}`,
            });
            return;
          }
          layoutPayload = parsedBody.layout;
        } else {
          layoutPayload = parsedBody;
        }
        try {
          sidecarPath = resolveSidecarPath(
            activeState.scenePath,
            'layout',
            queryPath && queryPath.length > 0 ? queryPath : bodyPath,
          );
          validatedLayout = validateLayoutSidecar(layoutPayload, { stage: activeState.compCtx?.stage });
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }

        const layoutSnapshot = captureStageLayoutSnapshot(activeState.compCtx?.stage, activeState.compCtx?.timeline);
        const prevLayoutSidecar = activeState.layoutSidecar;
        const prevLayoutForHistory = prevLayoutSidecar
          ? structuredClone(prevLayoutSidecar)
          : { version: 1, nodes: {}, waypoints: {} };
        try {
          if (activeState.compCtx?.stage) {
            if (activeState.baseLayoutSnapshot) {
              restoreStageLayoutSnapshot(activeState.baseLayoutSnapshot, activeState.compCtx.timeline);
            }
            if (activeState.contentSidecar) {
              applyContentSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, activeState.contentSidecar, {
                svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
              });
            }
            applyLayoutSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, validatedLayout);
            activeState.comp?.evaluate(0, activeState.compCtx);
          }
          await writeSidecarAtomic(sidecarPath, validatedLayout);
          activeState.layoutSidecar = validatedLayout;
          activeState.version = stateVersion++;
        } catch (err) {
          if (activeState.compCtx?.stage) {
            if (activeState.baseLayoutSnapshot) {
              restoreStageLayoutSnapshot(activeState.baseLayoutSnapshot, activeState.compCtx.timeline);
              if (activeState.contentSidecar) {
                try {
                  applyContentSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, activeState.contentSidecar, {
                    svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
                  });
                } catch { /* ignore rollback content re-apply error */ }
              }
              if (prevLayoutSidecar) {
                try {
                  applyLayoutSidecar(activeState.compCtx.stage, activeState.compCtx.timeline, prevLayoutSidecar);
                } catch { /* ignore rollback layout re-apply error */ }
              }
            } else {
              restoreStageLayoutSnapshot(layoutSnapshot, activeState.compCtx?.timeline);
            }
          }
          activeState.layoutSidecar = prevLayoutSidecar;
          if (activeState.compCtx) {
            try { activeState.comp?.evaluate(0, activeState.compCtx); } catch { /* ignore */ }
          }
          sendJson(res, err.statusCode || 500, { ok: false, error: err?.message || 'Failed to persist layout sidecar' });
          return;
        }

        const clientId = readClientId(req);
        let historyEntry = null;
        const prevLayoutHistSnap = collabStore.captureHistorySnapshot();
        try {
          const histEntry = collabStore.recordHistory({
            actor: {
              role: authCheck.actorType === 'agent' ? 'agent' : 'human',
              name: authCheck.actorType === 'agent' ? 'mcp-agent' : 'studio-user',
            },
            summary: 'Update layout sidecar',
            target: 'layout',
            before: { layout: prevLayoutForHistory },
            after: { layout: validatedLayout },
          });
          await collabStore.save();
          historyEntry = histEntry;
          broadcastSse('collab-history', { action: 'recorded', clientId, entry: histEntry, history: collabStore.getHistory() });
        } catch {
          collabStore.restoreHistorySnapshot(prevLayoutHistSnap);
          // Do not fail primary /api/layout response if collab sidecar save encounters an error
        }

        const spatialWorld = extractSpatialContext(
          activeState.compCtx?.stage,
          activeState.compCtx?.timeline,
          activeState.sceneDef,
        );
        broadcastSse('sidecar-updated', {
          kind: 'layout',
          version: activeState.version,
          layout: validatedLayout,
          spatialWorld,
        });
        sendJson(res, 200, {
          ok: true,
          version: activeState.version,
          path: path.basename(sidecarPath),
          layout: validatedLayout,
          spatialWorld,
          historyEntry,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/timings') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        const customPath = parsedUrl.searchParams.get('path');
        let sidecarPath;
        try {
          sidecarPath = resolveSidecarPath(activeState.scenePath, 'timings', customPath);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let timings = activeState.timingsSidecar
          ?? (activeState.compCtx?.timeline ? activeState.compCtx.timeline.exportTimings() : { version: 1 });
        try {
          const raw = await fs.readFile(sidecarPath, 'utf8');
          timings = validateTimingsSidecar(JSON.parse(raw));
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
            return;
          }
        }
        sendJson(res, 200, { ok: true, path: path.basename(sidecarPath), timings });
        return;
      }

      if (method === 'POST' && pathname === '/api/timings') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        const tl = activeState?.compCtx?.timeline;
        if (!tl) {
          sendJson(res, 404, { ok: false, error: 'Active scene timeline is unavailable' });
          return;
        }
        const queryPath = parsedUrl.searchParams.get('path');
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let parsedBody;
        try {
          parsedBody = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        if (!isPlainObject(parsedBody)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
          return;
        }

        let bodyPath = null;
        if (parsedBody.path !== undefined && parsedBody.path !== null) {
          if (typeof parsedBody.path !== 'string') {
            sendJson(res, 400, { ok: false, error: 'Sidecar path must be a string' });
            return;
          }
          bodyPath = parsedBody.path;
        }
        if (parsedBody.path !== undefined) {
          delete parsedBody.path;
        }

        let sidecarPath;
        let validatedTimings;
        try {
          sidecarPath = resolveSidecarPath(
            activeState.scenePath,
            'timings',
            queryPath && queryPath.length > 0 ? queryPath : bodyPath,
          );
          validatedTimings = validateTimingsSidecar(parsedBody);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }

        const snapshot = tl.captureTimingSnapshot();
        const prevTimingsForHistory = activeState.timingsSidecar
          ? structuredClone(activeState.timingsSidecar)
          : validateTimingsSidecar(tl.exportTimings());
        try {
          if (activeState.baseTimingsSnapshot) {
            tl.restoreTimingSnapshot(activeState.baseTimingsSnapshot);
          }
          tl.loadTimings(validatedTimings);
          if (activeState.contentSidecar && activeState.compCtx?.stage) {
            applyContentSidecar(activeState.compCtx.stage, tl, activeState.contentSidecar, {
              svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
            });
          }
          if (activeState.layoutSidecar && activeState.compCtx?.stage) {
            applyLayoutSidecar(activeState.compCtx.stage, tl, activeState.layoutSidecar);
          }
          activeState.comp?.evaluate(0, activeState.compCtx);
          await writeSidecarAtomic(sidecarPath, validatedTimings);
        } catch (err) {
          tl.restoreTimingSnapshot(snapshot);
          if (activeState.contentSidecar && activeState.compCtx?.stage) {
            try {
              applyContentSidecar(activeState.compCtx.stage, tl, activeState.contentSidecar, {
                svgXmlBySrc: activeState.contentSvgXmlBySrc ?? {},
              });
            } catch { /* ignore */ }
          }
          if (activeState.layoutSidecar && activeState.compCtx?.stage) {
            try {
              applyLayoutSidecar(activeState.compCtx.stage, tl, activeState.layoutSidecar);
            } catch { /* ignore */ }
          }
          tl.bake();
          activeState.comp?.evaluate(0, activeState.compCtx);
          sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || 'Invalid timings payload' });
          return;
        }
        activeState.timingsSidecar = validatedTimings;
        activeState.peakCache?.clear();
        activeState.version = stateVersion++;
        const clientId = readClientId(req);
        let historyEntry = null;
        const prevTimingsHistSnap = collabStore.captureHistorySnapshot();
        try {
          const histEntry = collabStore.recordHistory({
            actor: {
              role: authCheck.actorType === 'agent' ? 'agent' : 'human',
              name: authCheck.actorType === 'agent' ? 'mcp-agent' : 'studio-user',
            },
            summary: 'Update timings sidecar',
            target: 'timings',
            before: { timings: prevTimingsForHistory },
            after: { timings: validatedTimings },
          });
          await collabStore.save();
          historyEntry = histEntry;
          broadcastSse('collab-history', { action: 'recorded', clientId, entry: histEntry, history: collabStore.getHistory() });
        } catch {
          collabStore.restoreHistorySnapshot(prevTimingsHistSnap);
          // Do not fail primary /api/timings response if collab sidecar save encounters an error
        }
        const patch = tl.exportTimings();
        const effFps = tl.fps > 0 ? tl.fps : activeState.sceneDef.fps;
        const nextDurationSec = Math.max(1 / effFps, tl.getDuration());
        const nextDurationInFrames = Math.max(1, Math.round(nextDurationSec * effFps));

        broadcastSse('sidecar-updated', {
          kind: 'timings',
          version: activeState.version,
          fps: patch.fps,
          timings: validatedTimings,
          durationSec: nextDurationSec,
          durationInFrames: nextDurationInFrames,
          markers: patch.markers,
          beats: patch.beats,
          chapters: patch.chapters,
          tweens: patch.tweens,
          voiceTracks: patch.voiceTracks,
        });

        sendJson(res, 200, {
          ok: true,
          version: activeState.version,
          path: path.basename(sidecarPath),
          fps: patch.fps,
          timings: validatedTimings,
          durationSec: nextDurationSec,
          durationInFrames: nextDurationInFrames,
          markers: patch.markers,
          beats: patch.beats,
          chapters: patch.chapters,
          tweens: patch.tweens,
          voiceTracks: patch.voiceTracks,
          patch,
          historyEntry,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/content') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        const customPath = parsedUrl.searchParams.get('path');
        let sidecarPath;
        try {
          sidecarPath = resolveSidecarPath(activeState.scenePath, 'content', customPath);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        const isDefaultContent = isDefaultSidecarPath(sidecarPath, activeState.scenePath, 'content');
        let content = isDefaultContent
          ? (activeState.contentSidecar ?? createEmptyContentSidecar())
          : createEmptyContentSidecar();
        try {
          const raw = await fs.readFile(sidecarPath, 'utf8');
          content = validateContentSidecar(JSON.parse(raw));
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
            return;
          }
        }
        const editability = buildEditabilityMap(activeState.compCtx?.stage, content);
        sendJson(res, 200, { ok: true, path: path.basename(sidecarPath), content, editability });
        return;
      }

      if (method === 'POST' && pathname === '/api/content') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        const queryPath = parsedUrl.searchParams.get('path');
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let parsedBody;
        try {
          parsedBody = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        if (!isPlainObject(parsedBody)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
          return;
        }

        let bodyPath = null;
        if (parsedBody.path !== undefined && parsedBody.path !== null) {
          if (typeof parsedBody.path !== 'string') {
            sendJson(res, 400, { ok: false, error: 'Sidecar path must be a string' });
            return;
          }
          bodyPath = parsedBody.path;
        }
        const payloadCopy = { ...parsedBody };
        delete payloadCopy.path;
        const contentPayload = Object.hasOwn(payloadCopy, 'content') && Object.keys(payloadCopy).length === 1
          ? payloadCopy.content
          : payloadCopy;

        let sidecarPath;
        let validatedContent;
        const customPath = queryPath && queryPath.length > 0 ? queryPath : bodyPath;
        try {
          sidecarPath = resolveSidecarPath(activeState.scenePath, 'content', customPath);
          validatedContent = validateContentSidecar(contentPayload);
          assertNoBlockedImperativeOverrides(activeState.compCtx?.stage, validatedContent);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }

        const isDefaultContent = isDefaultSidecarPath(sidecarPath, activeState.scenePath, 'content');
        const relSidecarPath = toPosixRel(canonicalizePath(activeState.sceneDir), sidecarPath);
        const hadPrevFile = fsSync.existsSync(sidecarPath);
        let prevContentForHistory = createEmptyContentSidecar();
        if (isDefaultContent) {
          prevContentForHistory = activeState.contentSidecar
            ? structuredClone(activeState.contentSidecar)
            : createEmptyContentSidecar();
        } else if (hadPrevFile) {
          try {
            prevContentForHistory = validateContentSidecar(JSON.parse(await fs.readFile(sidecarPath, 'utf8')));
          } catch {
            prevContentForHistory = createEmptyContentSidecar();
          }
        }

        let editability;
        try {
          if (isDefaultContent) {
            const applied = await enqueueActiveContentMutation(() => (
              applyContentSidecarAtomically(validatedContent, customPath)
            ));
            editability = applied.editability;
          } else {
            // Custom draft sidecar: validate referenced SVGs and persist to disk ONLY
            // without mutating live Studio state or broadcasting sidecar-updated.
            await preloadContentSvgXmlMap(validatedContent, activeState.sceneDir);
            await writeSidecarAtomic(sidecarPath, validatedContent);
            editability = buildEditabilityMap(activeState.compCtx?.stage, activeState.contentSidecar);
          }
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to persist content sidecar' });
          return;
        }

        const clientId = readClientId(req);
        let historyEntry = null;
        const prevContentHistSnap = collabStore.captureHistorySnapshot();
        try {
          const histEntry = collabStore.recordHistory({
            actor: {
              role: authCheck.actorType === 'agent' ? 'agent' : 'human',
              name: authCheck.actorType === 'agent' ? 'mcp-agent' : 'studio-user',
            },
            summary: isDefaultContent ? 'Update content sidecar' : `Update content sidecar (${relSidecarPath})`,
            target: 'content',
            before: { content: prevContentForHistory, path: relSidecarPath, existed: hadPrevFile },
            after: { content: validatedContent, path: relSidecarPath, existed: true },
          });
          await collabStore.save();
          historyEntry = histEntry;
          broadcastSse('collab-history', { action: 'recorded', clientId, entry: histEntry, history: collabStore.getHistory() });
        } catch {
          collabStore.restoreHistorySnapshot(prevContentHistSnap);
          // Do not fail primary /api/content response if collab sidecar save encounters an error
        }

        if (isDefaultContent) {
          broadcastSse('sidecar-updated', {
            kind: 'content',
            version: activeState.version,
            content: validatedContent,
            editability,
          });
        }

        sendJson(res, 200, {
          ok: true,
          version: activeState.version,
          path: path.basename(sidecarPath),
          content: validatedContent,
          editability,
          historyEntry,
        });
        return;
      }

      if (method === 'GET' && (pathname === '/api/health' || pathname === '/api/desktop/health')) {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        sendJson(res, 200, {
          ok: true,
          mode: desktopMode ? 'desktop' : 'browser',
          desktopEnabled: desktopMode,
          scenePath: activeState?.scenePath ?? null,
          sceneId: nfc(activeState?.sceneDef?.id || ''),
          version: activeState?.version ?? 0,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/desktop/open-scene') {
        const authCheck = _verifyDesktopRequest(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }

        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }

        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
        }

        let targetScenePath = null;
        if (body.scenePath !== undefined && body.scenePath !== null) {
          if (typeof body.scenePath !== 'string' || !body.scenePath.trim()) {
            sendJson(res, 400, { ok: false, error: 'scenePath must be a non-empty string' });
            return;
          }
          targetScenePath = body.scenePath.trim();
        } else {
          let picked;
          try {
            if (typeof options.openScenePicker === 'function') {
              picked = await options.openScenePicker({
                currentScenePath: activeState?.scenePath ?? null,
                sceneDir: activeState?.sceneDir ?? null,
              });
            } else {
              const { pickSceneFileNative } = await import('./desktop-launcher.js');
              picked = await pickSceneFileNative({
                initialDir: activeState?.sceneDir ?? REPO_ROOT,
              });
            }
          } catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || 'Scene picker failed' });
            return;
          }
          if (!picked || picked.cancelled) {
            sendJson(res, 200, { ok: true, cancelled: true });
            return;
          }
          targetScenePath = typeof picked === 'string' ? picked.trim() : String(picked.scenePath || '').trim();
          if (!targetScenePath) {
            sendJson(res, 400, { ok: false, error: 'Scene picker returned an empty path' });
            return;
          }
        }

        if (targetScenePath.includes('\0') || /%00/i.test(targetScenePath) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(targetScenePath)) {
          sendJson(res, 403, { ok: false, error: 'Forbidden path traversal in scenePath' });
          return;
        }
        if (/^(\\\\|\/\/)/.test(targetScenePath)) {
          sendJson(res, 400, { ok: false, error: 'UNC network paths are not allowed for scenePath' });
          return;
        }

        const absTarget = path.resolve(targetScenePath);
        const ext = path.extname(absTarget).toLowerCase();
        if (!JS_EXTS.has(ext)) {
          sendJson(res, 400, { ok: false, error: `Scene file must have .js or .mjs extension, got "${ext || '(none)'}"` });
          return;
        }

        try {
          const st = await fs.stat(absTarget);
          if (!st.isFile()) {
            sendJson(res, 400, { ok: false, error: `Scene path is not a regular file: "${absTarget}"` });
            return;
          }
        } catch (err) {
          sendJson(res, err?.code === 'ENOENT' ? 404 : 400, { ok: false, error: `Scene file not found: "${absTarget}"` });
          return;
        }

        const myOpenSeq = ++openSceneSeq;
        let validated;
        let nextState;
        try {
          validated = await validateStudioScene(absTarget, { props: options.props });
          nextState = await buildStateFromFile(validated);
          if (nextState.nodeEvalError) {
            throw nextState.nodeEvalError;
          }
        } catch (err) {
          sendJson(res, 422, { ok: false, error: err?.message || 'Invalid scene module' });
          return;
        }

        if (myOpenSeq !== openSceneSeq || isClosed) {
          sendJson(res, 409, { ok: false, error: 'Scene switch superseded by a newer request' });
          return;
        }

        try {
          resolveBoardPath(nextState.scenePath, boardStore.boardFileName);
        } catch (err) {
          sendJson(res, err?.statusCode || 403, { ok: false, error: err?.message || 'Invalid storyboard board path' });
          return;
        }

        sceneEpoch += 1;
        activeState = nextState;
        await collabStore.switchScene(activeState.scenePath).catch(() => {});
        const boardSwitch = await boardStore.switchScene(activeState.scenePath);
        const boardError = boardSwitch?.loadError ?? boardStore.loadError ?? null;
        await syncRegisteredSession().catch(() => {});
        armWatchersForScene(validated);

        broadcastSse('scene-updated', {
          version: activeState.version,
          id: activeState.sceneDef.id,
          durationInFrames: activeState.sceneDef.durationInFrames,
          scenePath: activeState.scenePath,
          boardError,
        });

        sendJson(res, 200, {
          ok: true,
          cancelled: false,
          scenePath: activeState.scenePath,
          id: nfc(activeState.sceneDef.id),
          durationInFrames: activeState.sceneDef.durationInFrames,
          version: activeState.version,
          boardError,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/desktop/shutdown') {
        const authCheck = _verifyDesktopRequest(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        res.once('finish', () => {
          setImmediate(() => {
            Promise.resolve()
              .then(() => close())
              .then(() => options.onShutdown?.())
              .catch(() => {});
          });
        });
        sendJson(res, 200, { ok: true, shuttingDown: true });
        return;
      }

      if (method === 'GET' && pathname === '/api/scenes') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        const scenes = await listWorkspaceScenes();
        const activeRelPath = activeState?.scenePath && isUnderDir(activeState.scenePath, realRepoRoot)
          ? nfc(toPosixRel(realRepoRoot, activeState.scenePath))
          : null;
        sendJson(res, 200, {
          ok: true,
          activeSceneRelPath: activeRelPath,
          sceneEpoch,
          scenes,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/scene/select') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }

        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }

        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        if (!isPlainObject(body)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
          return;
        }

        const rawTarget = body.scenePath ?? body.relPath ?? body.path;
        if (typeof rawTarget !== 'string' || !rawTarget.trim()) {
          sendJson(res, 400, { ok: false, error: 'scenePath must be a non-empty string' });
          return;
        }
        const trimmedTarget = rawTarget.trim();
        if (
          trimmedTarget.includes('\0')
          || /%00/i.test(trimmedTarget)
          || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmedTarget)
          || /%2e%2e/i.test(trimmedTarget)
        ) {
          sendJson(res, 403, { ok: false, error: 'Forbidden path traversal in scenePath' });
          return;
        }
        if (/^(\\\\|\/\/)/.test(trimmedTarget)) {
          sendJson(res, 400, { ok: false, error: 'UNC network paths are not allowed for scenePath' });
          return;
        }

        const absTarget = path.isAbsolute(trimmedTarget)
          ? path.resolve(trimmedTarget)
          : path.resolve(realRepoRoot, trimmedTarget);
        const ext = path.extname(absTarget).toLowerCase();
        if (!JS_EXTS.has(ext)) {
          sendJson(res, 400, { ok: false, error: `Scene file must have .js or .mjs extension, got "${ext || '(none)'}"` });
          return;
        }
        if (!isUnderDir(absTarget, realScenesDir)) {
          sendJson(res, 403, { ok: false, error: 'Selected scene must reside inside scenes/' });
          return;
        }

        let realFile;
        try {
          realFile = await assertRealContainment(absTarget, realScenesDir, realScenesDir);
        } catch (err) {
          sendJson(res, err?.code === 'ENOENT' ? 404 : 403, { ok: false, error: 'Scene file not found or forbidden' });
          return;
        }
        if (!realFile) {
          sendJson(res, 403, { ok: false, error: 'Selected scene escapes scenes/ containment' });
          return;
        }
        const realExt = path.extname(realFile).toLowerCase();
        if (!JS_EXTS.has(realExt)) {
          sendJson(res, 400, { ok: false, error: `Resolved scene file must have .js or .mjs extension, got "${realExt || '(none)'}"` });
          return;
        }

        const myOpenSeq = ++openSceneSeq;
        let validated;
        let nextState;
        try {
          validated = await validateStudioScene(realFile, { props: options.props });
          nextState = await buildStateFromFile(validated);
          if (nextState.nodeEvalError) {
            throw nextState.nodeEvalError;
          }
        } catch (err) {
          sendJson(res, 422, { ok: false, error: err?.message || 'Invalid scene module' });
          return;
        }

        if (myOpenSeq !== openSceneSeq || isClosed) {
          sendJson(res, 409, { ok: false, error: 'Scene switch superseded by a newer request' });
          return;
        }

        try {
          resolveBoardPath(nextState.scenePath, boardStore.boardFileName);
        } catch (err) {
          sendJson(res, err?.statusCode || 403, { ok: false, error: err?.message || 'Invalid storyboard board path' });
          return;
        }

        sceneEpoch += 1;
        activeState = nextState;
        await collabStore.switchScene(activeState.scenePath).catch(() => {});
        const boardSwitch = await boardStore.switchScene(activeState.scenePath);
        const boardError = boardSwitch?.loadError ?? boardStore.loadError ?? null;
        await syncRegisteredSession().catch(() => {});
        armWatchersForScene(validated);

        const relPath = nfc(toPosixRel(realRepoRoot, activeState.scenePath));
        const switchPayload = {
          version: activeState.version,
          id: nfc(activeState.sceneDef.id),
          durationInFrames: activeState.sceneDef.durationInFrames,
          scenePath: activeState.scenePath,
          relPath,
          sceneEpoch,
          boardError,
        };
        broadcastSse('scene-switched', switchPayload);
        sendJson(res, 200, { ok: true, ...switchPayload });
        return;
      }

      if (method === 'GET' && pathname === '/api/render/status') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        sendJson(res, 200, {
          ok: true,
          busy: Boolean(renderStarting || renderCancelling || renderQueueStore.isBusy() || (activeRenderJob && activeRenderJob.status === 'running')),
          job: serializeRenderJob(activeRenderJob ?? lastRenderJob),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/render') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (activeState?.mode === 'memory') {
          sendJson(res, 409, {
            ok: false,
            error: 'Cannot render an unsaved in-memory scene; save or select a file-backed scene first',
          });
          return;
        }
        if (renderStarting || renderCancelling || renderQueueStore.isBusy() || (activeRenderJob && activeRenderJob.status === 'running')) {
          sendJson(res, 409, {
            ok: false,
            error: 'A render job is already active',
            job: serializeRenderJob(activeRenderJob),
          });
          return;
        }

        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }

        // Re-check synchronously after async body read to close TOCTOU double-spawn race
        if (activeState?.mode === 'memory') {
          sendJson(res, 409, {
            ok: false,
            error: 'Cannot render an unsaved in-memory scene; save or select a file-backed scene first',
          });
          return;
        }
        if (renderStarting || renderCancelling || renderQueueStore.isBusy() || (activeRenderJob && activeRenderJob.status === 'running')) {
          sendJson(res, 409, {
            ok: false,
            error: 'A render job is already active',
            job: serializeRenderJob(activeRenderJob),
          });
          return;
        }

        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
          try {
            assertAllowedObjectKeys(
              body,
              new Set([
                'mode',
                'frame',
                'outPath',
                'chunks',
                'crf',
                'proxy',
                'chunkFrames',
                'recycleEvery',
                'section',
                'startFrame',
                'endFrame',
                'width',
                'height',
                'fps',
              ]),
              'render request',
            );
          } catch (err) {
            sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
            return;
          }
        }

        const mode = body.mode ?? 'thumbnail';
        if (mode !== 'thumbnail' && mode !== 'mp4') {
          sendJson(res, 400, { ok: false, error: `Invalid render mode "${mode}": expected "thumbnail" or "mp4"` });
          return;
        }

        const maxFrame = Math.max(0, (activeState?.sceneDef?.durationInFrames ?? 1) - 1);
        let frame = 0;
        if (body.frame !== undefined && body.frame !== null) {
          if (typeof body.frame !== 'number' || !Number.isInteger(body.frame)) {
            sendJson(res, 400, { ok: false, error: `Invalid frame ${JSON.stringify(body.frame)}: expected integer number` });
            return;
          }
          frame = body.frame;
        }
        if (frame < 0 || (mode === 'thumbnail' && frame > maxFrame)) {
          sendJson(res, 400, { ok: false, error: `Invalid frame ${body.frame}: expected integer in [0, ${maxFrame}]` });
          return;
        }

        if (body.chunks !== undefined && body.chunks !== null) {
          if (typeof body.chunks !== 'boolean') {
            sendJson(res, 400, { ok: false, error: `Invalid chunks ${JSON.stringify(body.chunks)}: expected boolean` });
            return;
          }
        }
        if (body.crf !== undefined && body.crf !== null) {
          if (typeof body.crf !== 'number' || !Number.isInteger(body.crf) || body.crf < 0 || body.crf > 51) {
            sendJson(res, 400, { ok: false, error: `Invalid crf "${body.crf}": expected integer in [0, 51]` });
            return;
          }
        }
        if (body.proxy !== undefined && body.proxy !== null) {
          if (typeof body.proxy !== 'number' || !Number.isFinite(body.proxy) || body.proxy < 0.1 || body.proxy > 1.0) {
            sendJson(res, 400, { ok: false, error: `Invalid proxy "${body.proxy}": expected finite number in [0.1, 1.0]` });
            return;
          }
        }
        if (body.chunkFrames !== undefined && body.chunkFrames !== null) {
          if (typeof body.chunkFrames !== 'number' || !Number.isInteger(body.chunkFrames) || body.chunkFrames < 1) {
            sendJson(res, 400, { ok: false, error: `Invalid chunkFrames "${body.chunkFrames}": expected integer >= 1` });
            return;
          }
        }
        if (body.recycleEvery !== undefined && body.recycleEvery !== null) {
          if (typeof body.recycleEvery !== 'number' || !Number.isInteger(body.recycleEvery) || body.recycleEvery < 0) {
            sendJson(res, 400, { ok: false, error: `Invalid recycleEvery "${body.recycleEvery}": expected integer >= 0` });
            return;
          }
        }

        let section = null;
        if (body.section !== undefined && body.section !== null) {
          if (mode !== 'mp4') {
            sendJson(res, 400, { ok: false, error: 'section is only supported for mp4 renders' });
            return;
          }
          if (typeof body.section !== 'string') {
            sendJson(res, 400, { ok: false, error: 'Invalid section: expected non-empty string' });
            return;
          }
          const cleanSection = nfc(body.section).trim();
          if (
            !cleanSection
            || cleanSection.length > 128
            || cleanSection.startsWith('-')
            || /[\x00-\x1f;&|`$<>\\]/.test(cleanSection)
          ) {
            sendJson(res, 400, { ok: false, error: `Invalid section "${body.section}"` });
            return;
          }
          const sceneSections = Array.isArray(activeState?.sceneDef?.sections) ? activeState.sceneDef.sections : [];
          if (sceneSections.length === 0) {
            sendJson(res, 400, { ok: false, error: 'Active scene does not define any sections' });
            return;
          }
          const matchesSection = sceneSections.some((sec, idx) => (
            nfc(sec?.name ?? '') === cleanSection
            || String(sec?.index ?? idx) === cleanSection
          ));
          if (!matchesSection) {
            sendJson(res, 400, { ok: false, error: `Unknown section "${cleanSection}"` });
            return;
          }
          section = cleanSection;
        }

        let startFrame = null;
        let endFrame = null;
        if (body.startFrame !== undefined && body.startFrame !== null) {
          if (mode !== 'mp4') {
            sendJson(res, 400, { ok: false, error: 'startFrame is only supported for mp4 renders' });
            return;
          }
          if (typeof body.startFrame !== 'number' || !Number.isInteger(body.startFrame) || body.startFrame < 0 || body.startFrame > maxFrame) {
            sendJson(res, 400, { ok: false, error: `Invalid startFrame ${JSON.stringify(body.startFrame)}: expected integer in [0, ${maxFrame}]` });
            return;
          }
          startFrame = body.startFrame;
        }
        if (body.endFrame !== undefined && body.endFrame !== null) {
          if (mode !== 'mp4') {
            sendJson(res, 400, { ok: false, error: 'endFrame is only supported for mp4 renders' });
            return;
          }
          if (typeof body.endFrame !== 'number' || !Number.isInteger(body.endFrame) || body.endFrame < 0 || body.endFrame > maxFrame) {
            sendJson(res, 400, { ok: false, error: `Invalid endFrame ${JSON.stringify(body.endFrame)}: expected integer in [0, ${maxFrame}]` });
            return;
          }
          endFrame = body.endFrame;
        }
        if (section !== null && (startFrame !== null || endFrame !== null)) {
          sendJson(res, 400, { ok: false, error: 'Cannot combine section with startFrame or endFrame' });
          return;
        }
        if (startFrame !== null && endFrame !== null && startFrame > endFrame) {
          sendJson(res, 400, { ok: false, error: `Invalid frame range: startFrame (${startFrame}) must be <= endFrame (${endFrame})` });
          return;
        }

        let renderWidth = null;
        let renderHeight = null;
        let renderFps = null;
        if (body.width !== undefined && body.width !== null) {
          if (mode !== 'mp4') {
            sendJson(res, 400, { ok: false, error: 'width is only supported for mp4 renders' });
            return;
          }
          if (typeof body.width !== 'number' || !Number.isInteger(body.width) || body.width < 64 || body.width > 7680 || body.width % 2 !== 0) {
            sendJson(res, 400, { ok: false, error: `Invalid width ${JSON.stringify(body.width)}: expected even integer in [64, 7680]` });
            return;
          }
          renderWidth = body.width;
        }
        if (body.height !== undefined && body.height !== null) {
          if (mode !== 'mp4') {
            sendJson(res, 400, { ok: false, error: 'height is only supported for mp4 renders' });
            return;
          }
          if (typeof body.height !== 'number' || !Number.isInteger(body.height) || body.height < 64 || body.height > 7680 || body.height % 2 !== 0) {
            sendJson(res, 400, { ok: false, error: `Invalid height ${JSON.stringify(body.height)}: expected even integer in [64, 7680]` });
            return;
          }
          renderHeight = body.height;
        }
        if (body.fps !== undefined && body.fps !== null) {
          if (mode !== 'mp4') {
            sendJson(res, 400, { ok: false, error: 'fps is only supported for mp4 renders' });
            return;
          }
          if (typeof body.fps !== 'number' || !Number.isInteger(body.fps) || body.fps < 1 || body.fps > 120) {
            sendJson(res, 400, { ok: false, error: `Invalid fps ${JSON.stringify(body.fps)}: expected integer in [1, 120]` });
            return;
          }
          renderFps = body.fps;
        }

        let resolvedOut;
        try {
          resolvedOut = resolveSafeRenderOutPath(body.outPath, mode, activeState.sceneDef.id, frame);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }

        renderStarting = true;
        let child;
        let job;
        try {
          await fs.mkdir(path.dirname(resolvedOut.absOutPath), { recursive: true });
          const realOutParent = await fs.realpath(path.dirname(resolvedOut.absOutPath));
          const realRendersAfterMkdir = await fs.realpath(path.resolve(realRepoRoot, 'renders'));
          if (
            normalizePathKey(realOutParent) !== normalizePathKey(realRendersAfterMkdir)
            && !isUnderDir(realOutParent, realRendersAfterMkdir)
          ) {
            sendJson(res, 403, { ok: false, error: 'Render output directory escapes renders/ containment' });
            return;
          }
          if (isClosed) {
            sendJson(res, 503, { ok: false, error: 'Studio server is closing' });
            return;
          }

          const cliBin = path.join(REPO_ROOT, 'bin', 'fremion.js');
          const cliArgs = mode === 'thumbnail'
            ? [cliBin, 'thumbnail', activeState.scenePath, '--frame', String(frame), '--out', resolvedOut.absOutPath]
            : [
                cliBin,
                'render',
                activeState.scenePath,
                '--out',
                resolvedOut.absOutPath,
                ...(body.crf !== undefined && body.crf !== null ? ['--crf', String(body.crf)] : []),
                ...(body.proxy !== undefined && body.proxy !== null ? ['--proxy', String(body.proxy)] : []),
                ...(renderWidth !== null ? ['--width', String(renderWidth)] : []),
                ...(renderHeight !== null ? ['--height', String(renderHeight)] : []),
                ...(renderFps !== null ? ['--fps', String(renderFps)] : []),
                ...(section !== null ? ['--section', section] : []),
                ...(startFrame !== null ? ['--start-frame', String(startFrame)] : []),
                ...(endFrame !== null ? ['--end-frame', String(endFrame)] : []),
                ...(body.chunks === true ? ['--chunks'] : []),
                ...(body.chunkFrames !== undefined && body.chunkFrames !== null ? ['--chunk-frames', String(body.chunkFrames)] : []),
                ...(body.recycleEvery !== undefined && body.recycleEvery !== null ? ['--recycle-every', String(body.recycleEvery)] : []),
              ];

          const jobId = `render_${++renderJobSeq}`;
          child = spawn(process.execPath, cliArgs, {
            cwd: REPO_ROOT,
            env: { ...process.env, FREMION_PROGRESS_LINES: '1' },
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
          });

          job = {
            id: jobId,
            mode,
            status: 'running',
            sceneId: nfc(activeState.sceneDef.id),
            scenePath: activeState.scenePath,
            relScenePath: isUnderDir(activeState.scenePath, realRepoRoot)
              ? nfc(toPosixRel(realRepoRoot, activeState.scenePath))
              : nfc(path.basename(activeState.scenePath)),
            outPath: resolvedOut.absOutPath,
            relOutPath: resolvedOut.relOutPath,
            frame,
            section,
            startFrame,
            endFrame,
            progress: 0,
            error: null,
            cancelled: false,
            startedEpoch: sceneEpoch,
            child,
            stderrBuf: '',
          };
          activeRenderJob = job;
          lastRenderJob = job;
        } finally {
          renderStarting = false;
          if (!isLegacyRenderBusy()) {
            notifyLegacyRenderIdle();
            renderQueueStore.kickPending();
          }
        }

        const buildRenderSsePayload = (statusOverride = null, progressOverride = null, extra = {}) => ({
          jobId: job.id,
          mode: job.mode,
          status: statusOverride ?? job.status,
          progress: progressOverride ?? job.progress,
          outPath: job.relOutPath,
          frame: job.frame ?? null,
          section: job.section ?? null,
          startFrame: job.startFrame ?? null,
          endFrame: job.endFrame ?? null,
          ...extra,
        });

        broadcastSse('render-progress', buildRenderSsePayload('running', 0));

        let stdoutLineBuf = '';
        child.stdout?.on('data', (chunk) => {
          if (job.status !== 'running' || job.cancelled || isClosed) return;
          stdoutLineBuf = (stdoutLineBuf + chunk.toString('utf8')).slice(-4096);
          const re = /FREMION_PROGRESS\s+(\d{1,3})%/g;
          let latestPct = null;
          let match;
          while ((match = re.exec(stdoutLineBuf)) !== null) {
            latestPct = Number(match[1]);
          }
          const lastNl = stdoutLineBuf.lastIndexOf('\n');
          if (lastNl >= 0) {
            stdoutLineBuf = stdoutLineBuf.slice(lastNl + 1);
          }
          if (latestPct !== null && Number.isFinite(latestPct)) {
            const pct = Math.max(0, Math.min(99, latestPct)) / 100;
            if (pct > job.progress) {
              job.progress = pct;
              broadcastSse('render-progress', buildRenderSsePayload('running', job.progress));
            }
          }
        });

        child.stderr?.on('data', (chunk) => {
          job.stderrBuf = (job.stderrBuf + chunk.toString('utf8')).slice(-4096);
        });

        const finalizeJob = (code, errObj = null) => {
          if (job.status !== 'running') return;
          if (activeRenderJob === job && !renderCancelling) {
            activeRenderJob = null;
            notifyLegacyRenderIdle();
            renderQueueStore.kickPending();
          }
          if (job.cancelled) {
            job.status = 'cancelled';
            broadcastSse('render-cancelled', buildRenderSsePayload('cancelled'));
            return;
          }
          if (code === 0 && !errObj) {
            job.status = 'completed';
            job.progress = 1;
            broadcastSse('render-complete', buildRenderSsePayload('completed', 1));
          } else {
            job.status = 'error';
            job.error = nfc(errObj?.message || job.stderrBuf.trim() || `Render exited with code ${code}`);
            broadcastSse('render-error', buildRenderSsePayload('error', job.progress, { error: job.error }));
          }
        };

        child.once('error', (err) => finalizeJob(1, err));
        child.once('close', (code) => finalizeJob(code ?? 1));

        sendJson(res, 202, {
          ok: true,
          started: true,
          job: serializeRenderJob(job),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/render/cancel') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (renderCancelling && activeCancelPromise) {
          await activeCancelPromise;
          sendJson(res, 200, {
            ok: true,
            cancelled: true,
            job: serializeRenderJob(lastRenderJob),
          });
          return;
        }
        const job = activeRenderJob;
        if (!job || job.status !== 'running') {
          sendJson(res, 200, {
            ok: true,
            cancelled: false,
            job: serializeRenderJob(lastRenderJob),
          });
          return;
        }
        job.cancelled = true;
        job.status = 'cancelled';
        renderCancelling = true;
        const pid = job.child?.pid;
        activeCancelPromise = (async () => {
          try {
            if (pid) {
              await killPidTreeAsync(pid).catch(() => {});
            }
          } finally {
            if (activeRenderJob === job) {
              activeRenderJob = null;
            }
            renderCancelling = false;
            activeCancelPromise = null;
            notifyLegacyRenderIdle();
            renderQueueStore.kickPending();
          }
        })();
        await activeCancelPromise;
        broadcastSse('render-cancelled', {
          jobId: job.id,
          mode: job.mode,
          status: 'cancelled',
          outPath: job.relOutPath,
        });
        sendJson(res, 200, {
          ok: true,
          cancelled: true,
          job: serializeRenderJob(job),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/audit') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (activeState?.mode === 'memory') {
          sendJson(res, 409, {
            ok: false,
            error: 'Cannot audit an unsaved in-memory scene; save or select a file-backed scene first',
          });
          return;
        }
        if (activeAuditRunning) {
          sendJson(res, 409, { ok: false, error: 'A full QA audit is already running' });
          return;
        }

        let rawBody = '';
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
        }
        const auditMode = body.mode === 'geometry' ? 'geometry' : 'full';

        // Re-check synchronously after async body read to prevent concurrent audits
        if (activeState?.mode === 'memory') {
          sendJson(res, 409, {
            ok: false,
            error: 'Cannot audit an unsaved in-memory scene; save or select a file-backed scene first',
          });
          return;
        }
        if (activeAuditRunning || isClosed) {
          sendJson(res, isClosed ? 503 : 409, { ok: false, error: isClosed ? 'Studio server is closing' : 'A full QA audit is already running' });
          return;
        }
        activeAuditRunning = true;
        const auditAc = new AbortController();
        activeAuditController = auditAc;
        const auditRun = runServerFullAudit(auditMode, { signal: auditAc.signal });
        activeAuditPromise = auditRun;
        try {
          const report = await auditRun;
          if (!res.writableEnded) {
            sendJson(res, 200, report);
          }
        } catch (err) {
          if (!res.writableEnded) {
            sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Audit failed' });
          }
        } finally {
          if (activeAuditController === auditAc) {
            activeAuditController = null;
          }
          if (activeAuditPromise === auditRun) {
            activeAuditPromise = null;
          }
          activeAuditRunning = false;
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/desktop/platform') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          desktopMode,
          workspaceRoot: realRepoRoot,
          scenePath: activeState?.scenePath ?? null,
          sessionRegistered,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/assets') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        const assets = await scanWorkspaceAssets({
          repoRoot: realRepoRoot,
          sceneDir: activeState?.sceneDir ?? null,
        });
        sendJson(res, 200, {
          ok: true,
          ...assets,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/project/create') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        if (!isPlainObject(body)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
          return;
        }
        try {
          assertAllowedObjectKeys(
            body,
            new Set(['template', 'name', 'title', 'subdir', 'relPath', 'overwrite', 'select']),
            'project create request',
          );
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        if (body.overwrite !== undefined && body.overwrite !== null && typeof body.overwrite !== 'boolean') {
          sendJson(res, 400, { ok: false, error: 'overwrite must be a boolean' });
          return;
        }
        if (body.select !== undefined && body.select !== null && typeof body.select !== 'boolean') {
          sendJson(res, 400, { ok: false, error: 'select must be a boolean' });
          return;
        }
        if (body.title !== undefined && body.title !== null && typeof body.title !== 'string') {
          sendJson(res, 400, { ok: false, error: 'title must be a string' });
          return;
        }
        const template = body.template === undefined || body.template === null ? 'blank' : nfc(body.template).trim();
        if (!PROJECT_TEMPLATES.includes(template)) {
          sendJson(res, 400, { ok: false, error: `Unknown template "${template}"; expected one of ${PROJECT_TEMPLATES.join(', ')}` });
          return;
        }
        const rawName = body.name;
        if (typeof rawName !== 'string' || !nfc(rawName).trim()) {
          sendJson(res, 400, { ok: false, error: 'Project name must be a non-empty string' });
          return;
        }
        const cleanName = nfc(rawName).trim();
        if (
          cleanName === '.' || cleanName === '..'
          || cleanName.startsWith('.')
          || cleanName.includes('..') || cleanName.includes('\0')
          || /[<>:"/\\|?*\x00-\x1f]/.test(cleanName)
        ) {
          sendJson(res, 403, { ok: false, error: `Invalid project name "${rawName}"` });
          return;
        }
        if (/\s/.test(cleanName) || WINDOWS_RESERVED_BASENAME_RE.test(cleanName)) {
          sendJson(res, 400, { ok: false, error: `Invalid project name "${rawName}"` });
          return;
        }

        let targetSceneFile;
        if (body.relPath !== undefined && body.relPath !== null) {
          if (typeof body.relPath !== 'string' || !body.relPath.trim()) {
            sendJson(res, 400, { ok: false, error: 'relPath must be a non-empty string' });
            return;
          }
          const rawRel = body.relPath.trim().replace(/\\/g, '/').replace(/^scenes\//i, '');
          const resolvedRel = resolveContainedPath(realScenesDir, rawRel);
          if (resolvedRel.error) {
            sendJson(res, resolvedRel.error, { ok: false, error: 'Forbidden relPath outside scenes/' });
            return;
          }
          if (!JS_EXTS.has(path.extname(resolvedRel.path).toLowerCase())) {
            sendJson(res, 400, { ok: false, error: 'Scene relPath must end with .js or .mjs' });
            return;
          }
          const relFromScenes = path.relative(realScenesDir, resolvedRel.path);
          if (/\s/.test(relFromScenes) || hasWindowsReservedSegment(relFromScenes)) {
            sendJson(res, 400, { ok: false, error: `Invalid scene relPath "${body.relPath}"` });
            return;
          }
          targetSceneFile = resolvedRel.path;
        } else if (body.subdir !== undefined && body.subdir !== null && String(body.subdir).trim() !== '') {
          if (typeof body.subdir !== 'string') {
            sendJson(res, 400, { ok: false, error: 'subdir must be a string' });
            return;
          }
          const subRes = resolveContainedPath(realScenesDir, `${body.subdir.trim()}/${cleanName}/scene.js`);
          if (subRes.error) {
            sendJson(res, subRes.error, { ok: false, error: 'Forbidden subdir outside scenes/' });
            return;
          }
          const relFromScenes = path.relative(realScenesDir, subRes.path);
          if (/\s/.test(relFromScenes) || hasWindowsReservedSegment(relFromScenes)) {
            sendJson(res, 400, { ok: false, error: `Invalid subdir "${body.subdir}"` });
            return;
          }
          targetSceneFile = subRes.path;
        } else {
          const baseRes = resolveContainedPath(realScenesDir, `${cleanName}/scene.js`);
          if (baseRes.error) {
            sendJson(res, baseRes.error, { ok: false, error: 'Forbidden project target outside scenes/' });
            return;
          }
          targetSceneFile = baseRes.path;
        }

        if (!isUnderDir(targetSceneFile, realScenesDir)) {
          sendJson(res, 403, { ok: false, error: 'Created scene must reside inside scenes/' });
          return;
        }

        // Verify no existing ancestor is a symlink escaping realScenesDir
        const realScenesCmp = normalizePathKey(realScenesDir);
        let probeDir = path.dirname(targetSceneFile);
        while (true) {
          const probeCmp = normalizePathKey(probeDir);
          if (probeCmp === realScenesCmp) break;
          if (!isUnderDir(probeDir, realScenesDir)) {
            sendJson(res, 403, { ok: false, error: 'Target directory escapes scenes/' });
            return;
          }
          try {
            const lst = fsSync.lstatSync(probeDir);
            if (lst.isSymbolicLink()) {
              sendJson(res, 403, { ok: false, error: 'Forbidden symlink in target scene directory' });
              return;
            }
            if (!lst.isDirectory()) {
              sendJson(res, 400, { ok: false, error: 'Target parent path is not a directory' });
              return;
            }
          } catch (err) {
            if (err?.code !== 'ENOENT') {
              sendJson(res, 403, { ok: false, error: 'Target directory inaccessible' });
              return;
            }
          }
          const parent = path.dirname(probeDir);
          if (parent === probeDir) break;
          probeDir = parent;
        }

        const overwrite = body.overwrite === true;
        let existedBefore = false;
        try {
          const targetLst = fsSync.lstatSync(targetSceneFile);
          if (targetLst.isSymbolicLink()) {
            sendJson(res, 403, { ok: false, error: 'Forbidden symbolic link at target scene path' });
            return;
          }
          if (targetLst.isDirectory()) {
            sendJson(res, 400, { ok: false, error: 'Target scene path is a directory' });
            return;
          }
          existedBefore = true;
          if (!overwrite) {
            sendJson(res, 409, { ok: false, error: `Scene already exists at "${toPosixRel(realRepoRoot, targetSceneFile)}"` });
            return;
          }
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            sendJson(res, 403, { ok: false, error: 'Target scene path inaccessible' });
            return;
          }
        }

        const title = body.title !== undefined && body.title !== null ? nfc(body.title).trim().slice(0, 200) : null;
        const importFrom = toPosixRel(path.dirname(targetSceneFile), path.join(realRepoRoot, 'src', 'index.js'));
        const sourceCode = buildTemplateSceneSource({
          template,
          id: cleanName,
          title: title || `Fremion — ${cleanName}`,
          importFrom: importFrom.startsWith('.') ? importFrom : `./${importFrom}`,
        });

        await fs.mkdir(path.dirname(targetSceneFile), { recursive: true });
        const realCreatedDir = await fs.realpath(path.dirname(targetSceneFile));
        if (normalizePathKey(realCreatedDir) !== realScenesCmp && !isUnderDir(realCreatedDir, realScenesDir)) {
          sendJson(res, 403, { ok: false, error: 'Created directory escapes scenes/' });
          return;
        }

        const safeTargetFile = path.join(realCreatedDir, path.basename(targetSceneFile));
        const prevContent = existedBefore ? await fs.readFile(safeTargetFile, 'utf8').catch(() => null) : null;
        const tmpCreatePath = path.join(realCreatedDir, `.${path.basename(safeTargetFile)}.tmp.${process.pid}.${++writeSeq}`);
        try {
          await fs.writeFile(tmpCreatePath, sourceCode, 'utf8');
          await fs.rename(tmpCreatePath, safeTargetFile);
        } catch (err) {
          await fs.unlink(tmpCreatePath).catch(() => {});
          sendJson(res, 500, { ok: false, error: err?.message || 'Failed to write new scene file' });
          return;
        }

        let validated;
        let nextState;
        try {
          validated = await validateStudioScene(safeTargetFile, { props: options.props });
          nextState = await buildStateFromFile(validated);
          if (nextState.nodeEvalError) {
            throw nextState.nodeEvalError;
          }
        } catch (err) {
          if (!existedBefore) {
            await fs.unlink(safeTargetFile).catch(() => {});
          } else if (prevContent !== null) {
            await fs.writeFile(safeTargetFile, prevContent, 'utf8').catch(() => {});
          }
          sendJson(res, 422, { ok: false, error: `Generated template scene failed validation: ${err?.message || err}` });
          return;
        }
        targetSceneFile = safeTargetFile;

        const relPath = nfc(toPosixRel(realRepoRoot, targetSceneFile));
        const shouldSelect = body.select === true;
        let boardError = null;
        if (shouldSelect) {
          try {
            resolveBoardPath(nextState.scenePath, boardStore.boardFileName);
          } catch (err) {
            sendJson(res, err?.statusCode || 403, { ok: false, error: err?.message || 'Invalid storyboard board path' });
            return;
          }
          sceneEpoch += 1;
          activeState = nextState;
          await collabStore.switchScene(activeState.scenePath).catch(() => {});
          const boardSwitch = await boardStore.switchScene(activeState.scenePath);
          boardError = boardSwitch?.loadError ?? boardStore.loadError ?? null;
          await syncRegisteredSession().catch(() => {});
          armWatchersForScene(validated);
          broadcastSse('scene-switched', {
            version: activeState.version,
            id: nfc(activeState.sceneDef.id),
            durationInFrames: activeState.sceneDef.durationInFrames,
            scenePath: activeState.scenePath,
            relPath,
            sceneEpoch,
            boardError,
          });
        }

        const createdPayload = {
          template,
          id: nfc(validated.sceneDef.id),
          relPath,
          scenePath: targetSceneFile,
          selected: shouldSelect,
          ...(shouldSelect ? { version: activeState.version, boardError } : {}),
        };
        broadcastSse('scene-created', createdPayload);
        sendJson(res, 201, { ok: true, ...createdPayload });
        return;
      }

      if (method === 'GET' && pathname === '/api/collab/state') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          scenePath: activeState?.scenePath ?? null,
          sceneName: nfc(activeState?.sceneDef?.id || ''),
          mcpEntryPath: MCP_ENTRY_PATH,
          ...collabStore.getState(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/collab/history') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        sendJson(res, 200, { ok: true, ...collabStore.getHistory() });
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/undo') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (!collabStore.getHistory().canUndo) {
          sendJson(res, 409, { ok: false, error: 'Nothing to undo' });
          return;
        }
        try {
          let pendingBroadcasts = [];
          const resUndo = await collabStore.undo(async (restorePayload, entry) => {
            const outcome = await applyHistoryRestorePayload(restorePayload, entry);
            pendingBroadcasts = outcome?.broadcasts ?? [];
            return outcome;
          });
          if (!resUndo) {
            sendJson(res, 409, { ok: false, error: 'Nothing to undo' });
            return;
          }
          const clientId = readClientId(req);
          for (const [evName, evPayload] of pendingBroadcasts) {
            broadcastSse(evName, evPayload);
          }
          broadcastSse('collab-history', { action: 'undo', clientId, entry: resUndo.entry, history: collabStore.getHistory() });
          sendJson(res, 200, {
            ok: true,
            action: 'undo',
            entry: resUndo.entry,
            history: collabStore.getHistory(),
            layoutSidecar: activeState.layoutSidecar ?? null,
            timingsSidecar: activeState.timingsSidecar ?? null,
            contentSidecar: activeState.contentSidecar ?? null,
          });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Undo failed' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/redo') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (!collabStore.getHistory().canRedo) {
          sendJson(res, 409, { ok: false, error: 'Nothing to redo' });
          return;
        }
        try {
          let pendingBroadcasts = [];
          const resRedo = await collabStore.redo(async (restorePayload, entry) => {
            const outcome = await applyHistoryRestorePayload(restorePayload, entry);
            pendingBroadcasts = outcome?.broadcasts ?? [];
            return outcome;
          });
          if (!resRedo) {
            sendJson(res, 409, { ok: false, error: 'Nothing to redo' });
            return;
          }
          const clientId = readClientId(req);
          for (const [evName, evPayload] of pendingBroadcasts) {
            broadcastSse(evName, evPayload);
          }
          broadcastSse('collab-history', { action: 'redo', clientId, entry: resRedo.entry, history: collabStore.getHistory() });
          sendJson(res, 200, {
            ok: true,
            action: 'redo',
            entry: resRedo.entry,
            history: collabStore.getHistory(),
            layoutSidecar: activeState.layoutSidecar ?? null,
            timingsSidecar: activeState.timingsSidecar ?? null,
            contentSidecar: activeState.contentSidecar ?? null,
          });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Redo failed' });
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/collab/annotations') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        try {
          const annotations = collabStore.listAnnotations({
            status: parsedUrl.searchParams.get('status') ?? undefined,
            category: parsedUrl.searchParams.get('category') ?? undefined,
            nodeId: parsedUrl.searchParams.get('nodeId') ?? undefined,
            frame: parsedUrl.searchParams.get('frame') ?? undefined,
          });
          sendJson(res, 200, { ok: true, annotations });
        } catch (err) {
          sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || 'Invalid query' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/annotations') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        try {
          const annotation = collabStore.addAnnotation(body);
          await collabStore.save();
          broadcastSse('collab-annotation', { action: 'created', annotation });
          sendJson(res, 201, { ok: true, annotation });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to add annotation' });
        }
        return;
      }

      const annReplyMatch = pathname.match(/^\/api\/collab\/annotations\/([^/]+)\/reply$/);
      if (method === 'POST' && annReplyMatch) {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        try {
          const annId = safeDecodePathParam(annReplyMatch[1]);
          const reply = collabStore.replyAnnotation(annId, body);
          await collabStore.save();
          const annotation = collabStore.getAnnotation(annId);
          broadcastSse('collab-annotation', { action: 'replied', annotationId: annId, reply, annotation });
          sendJson(res, 201, { ok: true, reply, annotation });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to reply to annotation' });
        }
        return;
      }

      const annItemMatch = pathname.match(/^\/api\/collab\/annotations\/([^/]+)$/);
      if (annItemMatch && (method === 'PATCH' || method === 'DELETE')) {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let annId;
        try {
          annId = safeDecodePathParam(annItemMatch[1]);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        if (method === 'DELETE') {
          try {
            const removed = collabStore.deleteAnnotation(annId);
            await collabStore.save();
            broadcastSse('collab-annotation', { action: 'deleted', id: removed.id, annotation: removed });
            sendJson(res, 200, { ok: true, deleted: true, id: removed.id });
          } catch (err) {
            sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Annotation not found' });
          }
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        try {
          const annotation = collabStore.updateAnnotation(annId, body);
          await collabStore.save();
          broadcastSse('collab-annotation', { action: 'updated', annotation });
          sendJson(res, 200, { ok: true, annotation });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to update annotation' });
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/collab/proposals') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        try {
          const proposals = collabStore.listProposals({
            status: parsedUrl.searchParams.get('status') ?? undefined,
            target: parsedUrl.searchParams.get('target') ?? undefined,
          });
          sendJson(res, 200, { ok: true, proposals });
        } catch (err) {
          sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || 'Invalid query' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/proposals') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        try {
          if (isPlainObject(body) && body.target === 'layout' && isPlainObject(body.patch)) {
            validateLayoutSidecar(body.patch, { stage: activeState.compCtx?.stage });
          } else if (isPlainObject(body) && body.target === 'timings' && isPlainObject(body.patch)) {
            validateTimingsSidecar(body.patch);
          }
          const proposal = collabStore.createProposal(body);
          await collabStore.save();
          broadcastSse('collab-proposal', { action: 'created', proposal });
          sendJson(res, 201, { ok: true, proposal });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to create proposal' });
        }
        return;
      }

      const propApproveMatch = pathname.match(/^\/api\/collab\/proposals\/([^/]+)\/approve$/);
      if (method === 'POST' && propApproveMatch) {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody = '';
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
        }
        try {
          assertAllowedObjectKeys(body, new Set(['decidedBy', 'note']), 'proposal approve request');
          assertNoForbiddenObjectKeys(body, 'proposal approve request');
          const propId = safeDecodePathParam(propApproveMatch[1]);
          const decidedBy = body.decidedBy ?? {
            role: authCheck.actorType === 'agent' ? 'agent' : 'human',
            name: authCheck.actorType === 'agent' ? 'mcp-agent' : 'studio-user',
          };
          const approved = await approveProposalAtomically(propId, { decidedBy, note: body.note });
          sendJson(res, 200, {
            ok: true,
            proposal: approved.proposal,
            history: collabStore.getHistory(),
            resolvedAnnotation: approved.resolvedAnnotation,
            layoutSidecar: activeState.layoutSidecar ?? null,
            timingsSidecar: activeState.timingsSidecar ?? null,
          });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to approve proposal' });
        }
        return;
      }

      const propRejectMatch = pathname.match(/^\/api\/collab\/proposals\/([^/]+)\/reject$/);
      if (method === 'POST' && propRejectMatch) {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody = '';
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
        }
        try {
          assertAllowedObjectKeys(body, new Set(['decidedBy', 'note']), 'proposal reject request');
          assertNoForbiddenObjectKeys(body, 'proposal reject request');
          const propId = safeDecodePathParam(propRejectMatch[1]);
          const decidedBy = body.decidedBy ?? {
            role: authCheck.actorType === 'agent' ? 'agent' : 'human',
            name: authCheck.actorType === 'agent' ? 'mcp-agent' : 'studio-user',
          };
          const proposal = collabStore.markProposalStatus(propId, 'rejected', { decidedBy, note: body.note });
          await collabStore.save();
          broadcastSse('collab-proposal', { action: 'rejected', proposal });
          sendJson(res, 200, { ok: true, proposal });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to reject proposal' });
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/collab/messages') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        try {
          const limitParam = parsedUrl.searchParams.get('limit');
          const sinceParam = parsedUrl.searchParams.get('sinceSeq');
          if (limitParam !== null && !/^\d+$/.test(limitParam.trim())) {
            throw makeHttpError(400, `Invalid messages limit "${limitParam}"`);
          }
          if (sinceParam !== null && !/^\d+$/.test(sinceParam.trim())) {
            throw makeHttpError(400, `Invalid messages sinceSeq "${sinceParam}"`);
          }
          const messages = collabStore.listMessages({
            ...(limitParam !== null ? { limit: Number(limitParam.trim()) } : {}),
            ...(sinceParam !== null ? { sinceSeq: Number(sinceParam.trim()) } : {}),
          });
          sendJson(res, 200, { ok: true, messages });
        } catch (err) {
          sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || 'Invalid query' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/messages') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        try {
          const message = collabStore.postMessage(body);
          await collabStore.save();
          broadcastSse('collab-message', { message });
          sendJson(res, 201, { ok: true, message });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to post message' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/presence') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        try {
          const presence = collabStore.updatePresence(body);
          const active = collabStore.getActivePresence();
          broadcastSse('collab-presence', { action: 'updated', presence, active });
          sendJson(res, 200, { ok: true, presence, active });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to update presence' });
        }
        return;
      }

      const presenceDeleteMatch = pathname.match(/^\/api\/collab\/presence\/([^/]+)$/);
      if (method === 'DELETE' && presenceDeleteMatch) {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let targetId;
        try {
          targetId = safeDecodePathParam(presenceDeleteMatch[1]);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        const removed = collabStore.removePresence(targetId);
        const active = collabStore.getActivePresence();
        broadcastSse('collab-presence', { action: 'removed', id: targetId, active });
        sendJson(res, 200, { ok: true, removed, active });
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/auto-repair') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (!activeState?.compCtx?.stage || !activeState?.compCtx?.timeline) {
          sendJson(res, 409, { ok: false, error: 'Active scene stage/timeline unavailable for auto-repair' });
          return;
        }
        let rawBody = '';
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
        }
        try {
          assertAllowedObjectKeys(body, new Set(['frames', 'autoApply', 'author']), 'auto-repair request');
          assertNoForbiddenObjectKeys(body, 'auto-repair request');
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        if (body.frames !== undefined) {
          if (!Array.isArray(body.frames) || body.frames.some((f) => typeof f !== 'number' || !Number.isInteger(f) || f < 0)) {
            sendJson(res, 400, { ok: false, error: 'frames must be an array of integers >= 0' });
            return;
          }
        }
        if (body.autoApply !== undefined && body.autoApply !== null && typeof body.autoApply !== 'boolean') {
          sendJson(res, 400, { ok: false, error: 'autoApply must be a boolean' });
          return;
        }
        const author = body.author ?? { role: 'agent', name: 'fremion-auto-repair' };
        const autoApply = body.autoApply === true;

        let generated;
        try {
          generated = generateGeometryRepairProposals({
            stage: activeState.compCtx.stage,
            timeline: activeState.compCtx.timeline,
            comp: activeState.comp,
            compCtx: activeState.compCtx,
            currentLayout: activeState.layoutSidecar,
            frames: body.frames,
          });
        } catch (err) {
          try {
            activeState.comp?.evaluate(0, activeState.compCtx);
          } catch { /* ignore */ }
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Auto-repair geometry scan failed' });
          return;
        }
        try {
          activeState.comp?.evaluate(0, activeState.compCtx);
        } catch { /* ignore */ }

        const createdProposals = [];
        let appliedCount = 0;
        try {
          for (const draft of generated.proposals) {
            const prop = collabStore.createProposal({
              author,
              title: draft.title,
              rationale: draft.rationale,
              target: draft.target,
              patch: draft.patch,
              previewSummary: draft.previewSummary,
            });
            broadcastSse('collab-proposal', { action: 'created', proposal: prop });
            if (autoApply) {
              const applied = await approveProposalAtomically(prop.id, {
                decidedBy: author,
                note: 'Auto-applied via /api/collab/auto-repair',
              });
              createdProposals.push(applied.proposal);
              appliedCount += 1;
            } else {
              createdProposals.push(prop);
            }
          }
          if (!autoApply && createdProposals.length > 0) {
            await collabStore.save();
          }
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to record auto-repair proposals' });
          return;
        }

        sendJson(res, 200, {
          ok: true,
          auditSummary: generated.auditSummary,
          proposals: createdProposals,
          appliedCount,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/collab/seek') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        try {
          assertAllowedObjectKeys(body, new Set(['frame', 'note', 'author']), 'collab seek request');
          assertNoForbiddenObjectKeys(body, 'collab seek request');
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
          sendJson(res, 400, { ok: false, error: 'note must be a string' });
          return;
        }
        if (body.author !== undefined && body.author !== null) {
          try {
            assertAllowedObjectKeys(body.author, new Set(['role', 'name']), 'seek.author');
            const sRole = nfc(body.author.role).trim();
            if (!['human', 'agent'].includes(sRole)) {
              throw makeHttpError(400, 'seek.author.role must be "human" or "agent"');
            }
            if (typeof body.author.name !== 'string' || !nfc(body.author.name).trim() || nfc(body.author.name).trim().length > 120) {
              throw makeHttpError(400, 'seek.author.name must be a non-empty string <= 120 characters');
            }
          } catch (err) {
            sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
            return;
          }
        }
        const tl = activeState?.compCtx?.timeline;
        const fps = tl?.fps > 0 ? tl.fps : (activeState?.sceneDef?.fps || 60);
        const durationSec = tl ? Math.max(1 / fps, tl.getDuration()) : (activeState.sceneDef.durationInFrames / fps);
        const totalFrames = Math.max(1, Math.round(durationSec * fps));
        const maxFrame = totalFrames - 1;
        if (typeof body.frame !== 'number' || !Number.isInteger(body.frame) || body.frame < 0 || body.frame > maxFrame) {
          sendJson(res, 400, { ok: false, error: `Invalid seek frame ${JSON.stringify(body.frame)}: expected integer in [0, ${maxFrame}]` });
          return;
        }
        const note = body.note !== undefined && body.note !== null ? nfc(body.note).trim().slice(0, 500) : null;
        const author = body.author
          ? { role: nfc(body.author.role).trim(), name: nfc(body.author.name).trim() }
          : {
              role: authCheck.actorType === 'agent' ? 'agent' : 'human',
              name: authCheck.actorType === 'agent' ? 'mcp-agent' : 'studio-user',
            };
        const timeSec = Number((body.frame / fps).toFixed(6));
        broadcastSse('collab-seek', {
          frame: body.frame,
          timeSec,
          author,
          note,
        });
        sendJson(res, 200, { ok: true, frame: body.frame, timeSec });
        return;
      }

      if (method === 'GET' && pathname === '/api/collab/frame.png') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (activeState?.mode === 'memory' || !activeState?.scenePath) {
          sendJson(res, 409, { ok: false, error: 'Cannot capture frame PNG for an unsaved in-memory scene' });
          return;
        }
        const rawFrame = parsedUrl.searchParams.get('frame') ?? '0';
        if (!/^\d+$/.test(rawFrame)) {
          sendJson(res, 400, { ok: false, error: `Invalid frame parameter "${rawFrame}"` });
          return;
        }
        const frame = Number(rawFrame);
        const maxFrame = Math.max(0, (activeState?.sceneDef?.durationInFrames ?? 1) - 1);
        if (!Number.isInteger(frame) || frame < 0 || frame > maxFrame) {
          sendJson(res, 400, { ok: false, error: `Frame ${frame} out of range [0, ${maxFrame}]` });
          return;
        }

        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-collab-frame-'));
        const tmpPng = path.join(tmpDir, `frame-${frame}.png`);
        try {
          const { renderSceneThumbnail } = await import('../render/headless-renderer.js');
          await renderSceneThumbnail(activeState.scenePath, {
            frame,
            outPath: tmpPng,
            layoutSidecar: activeState.layoutSidecar ?? null,
            timingsSidecar: activeState.timingsSidecar ?? null,
          });
          const pngBytes = await fs.readFile(tmpPng);
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': pngBytes.byteLength,
            'Cache-Control': 'no-store',
          });
          res.end(pngBytes);
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to capture frame PNG' });
        } finally {
          await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
        }
        return;
      }

      if (method === 'GET' && pathname === '/__board-capture.html') {
        const hostCheck = _verifyHostAndOrigin(req);
        if (!hostCheck.ok) {
          sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
          return;
        }
        const captureHtml = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>Fremion Board Capture</title>
<link rel="stylesheet" href="/assets/fonts/fonts.css">
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #060608; }
  canvas { display: block; }
</style>
</head>
<body>
<canvas id="fm-board-capture"></canvas>
<script type="module">
  import { renderBoardCanvas } from '/board-renderer.js';
  window.__fmBoardReady = (async () => {
    await document.fonts.ready;
    return true;
  })();
  window.__renderFremionBoard = async (doc, opts) => {
    await document.fonts.ready;
    const canvas = document.getElementById('fm-board-capture');
    const w = Math.max(1, Math.round(Number(opts?.width) || 1280));
    const h = Math.max(1, Math.round(Number(opts?.height) || 720));
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const ctx = canvas.getContext('2d');
    const info = renderBoardCanvas(ctx, doc, { ...opts, width: w, height: h });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return info;
  };
</script>
</body>
</html>`;
        sendText(res, 200, captureHtml, 'text/html; charset=utf-8', {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'",
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/board') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (boardStore.loadError !== null) {
          sendJson(res, 500, { ok: false, error: boardStore.loadError, corrupted: true });
          return;
        }
        try {
          sendJson(res, 200, { ok: true, ...boardStore.getSnapshot() });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to read storyboard board' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/board/reload') {
        const authCheck = _verifyHumanMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        try {
          const recovered = await boardStore.load();
          broadcastSse('board-updated', {
            reason: 'reload',
            boardError: null,
            seq: recovered.seq,
            draftCount: recovered.draftCount,
            frameCount: recovered.frames.length,
            canUndo: recovered.canUndo,
            canRedo: recovered.canRedo,
          });
          sendJson(res, 200, { ok: true, ...recovered });
        } catch (err) {
          const errMsg = boardStore.loadError || err?.message || 'Failed to reload storyboard board';
          broadcastSse('board-updated', {
            reason: 'reload',
            boardError: errMsg,
            seq: boardStore.seq,
            draftCount: 0,
            frameCount: 0,
            canUndo: false,
            canRedo: false,
          });
          sendJson(res, err?.statusCode || 500, {
            ok: false,
            error: errMsg,
            corrupted: true,
          });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/board/save') {
        const authCheck = _verifyHumanMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        if (!isPlainObject(body)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
          return;
        }
        try {
          let docPayload = body;
          let recover = false;
          if (Object.hasOwn(body, 'board')) {
            assertAllowedObjectKeys(body, new Set(['board', 'recover']), 'board save request');
            if (body.recover !== undefined && typeof body.recover !== 'boolean') {
              throw makeHttpError(400, 'recover must be a boolean');
            }
            docPayload = body.board;
            recover = body.recover === true;
          }
          const snap = await boardStore.saveDocument(docPayload, {
            author: 'human',
            recover,
          });
          broadcastSse('board-updated', {
            reason: 'save',
            seq: snap.seq,
            draftCount: snap.draftCount,
            frameCount: snap.frames.length,
            canUndo: snap.canUndo,
            canRedo: snap.canRedo,
          });
          sendJson(res, 200, { ok: true, ...snap });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to save storyboard board' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/board/draw') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody;
        try {
          rawBody = await readRequestBody(req, MAX_IMPORT_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
          return;
        }
        if (!isPlainObject(body)) {
          sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
          return;
        }
        try {
          assertAllowedObjectKeys(
            body,
            new Set(['elements', 'deleteIds', 'addFrame', 'draft', 'author', 'authorName', 'note']),
            'board draw request',
          );
          const isAgentActor = authCheck.actorType === 'agent';
          let authorRole = isAgentActor ? 'agent' : 'human';
          let authorName = isAgentActor ? 'fremion-agent' : 'studio-user';
          if (body.author !== undefined && body.author !== null) {
            if (typeof body.author === 'string') {
              const roleStr = nfc(body.author).trim();
              if (roleStr !== 'agent' && roleStr !== 'human') {
                throw makeHttpError(400, 'author must be "agent" or "human"');
              }
              if (isAgentActor && roleStr === 'human') {
                throw makeHttpError(403, 'Agent token cannot impersonate author role "human"');
              }
              authorRole = roleStr;
            } else if (isPlainObject(body.author)) {
              assertAllowedObjectKeys(body.author, new Set(['role', 'name']), 'board draw author');
              if (body.author.role !== undefined) {
                if (typeof body.author.role !== 'string') {
                  throw makeHttpError(400, 'author.role must be "agent" or "human"');
                }
                const roleStr = nfc(body.author.role).trim();
                if (roleStr !== 'agent' && roleStr !== 'human') {
                  throw makeHttpError(400, 'author.role must be "agent" or "human"');
                }
                if (isAgentActor && roleStr === 'human') {
                  throw makeHttpError(403, 'Agent token cannot impersonate author role "human"');
                }
                authorRole = roleStr;
              }
              if (body.author.name !== undefined) {
                if (typeof body.author.name !== 'string') {
                  throw makeHttpError(400, 'author.name must be a string');
                }
                authorName = nfc(body.author.name).trim() || authorName;
              }
            } else {
              throw makeHttpError(400, 'author must be "agent", "human", or { role, name }');
            }
          }
          if (body.authorName !== undefined && body.authorName !== null) {
            if (typeof body.authorName !== 'string') {
              throw makeHttpError(400, 'authorName must be a string');
            }
            authorName = nfc(body.authorName).trim() || authorName;
          }
          if (body.note !== undefined && typeof body.note !== 'string') {
            throw makeHttpError(400, 'note must be a string');
          }
          const elements = body.elements === undefined ? [] : body.elements;
          if (!Array.isArray(elements)) {
            throw makeHttpError(400, 'elements must be an array');
          }
          const draft = body.draft !== undefined ? body.draft : (isAgentActor || authorRole === 'agent');
          if (typeof draft !== 'boolean') {
            throw makeHttpError(400, 'draft must be a boolean');
          }
          if (isAgentActor) {
            if (body.draft === false) {
              throw makeHttpError(403, 'Agent token cannot set draft: false');
            }
            if (isPlainObject(body.addFrame)) {
              if (body.addFrame.draft === false) {
                throw makeHttpError(403, 'Agent token cannot set addFrame.draft: false');
              }
              if (typeof body.addFrame.author === 'string' && nfc(body.addFrame.author).trim() === 'human') {
                throw makeHttpError(403, 'Agent token cannot set addFrame.author to "human"');
              }
            }
            for (let i = 0; i < elements.length; i++) {
              const elMeta = elements[i]?.customData?.fremionBoard;
              if (isPlainObject(elMeta)) {
                if (typeof elMeta.author === 'string' && nfc(elMeta.author).trim() === 'human') {
                  throw makeHttpError(403, `Agent token cannot set customData.fremionBoard.author to "human" on elements[${i}]`);
                }
                if (elMeta.draft === false) {
                  throw makeHttpError(403, `Agent token cannot set customData.fremionBoard.draft to false on elements[${i}]`);
                }
              }
            }
          }
          const snap = await boardStore.upsertElements(elements, {
            deleteIds: body.deleteIds,
            addFrame: body.addFrame,
            draft: isAgentActor ? true : draft,
            author: isAgentActor ? 'agent' : authorRole,
            authorName,
            note: body.note ?? '',
            ...(isAgentActor ? { forceAuthor: 'agent', forceDraft: true } : {}),
          });
          broadcastSse('board-updated', {
            reason: 'draw',
            seq: snap.seq,
            added: snap.added,
            updated: snap.updated,
            deleted: snap.deleted,
            draftCount: snap.draftCount,
            frameCount: snap.frames.length,
            canUndo: snap.canUndo,
            canRedo: snap.canRedo,
          });
          sendJson(res, 200, { ok: true, ...snap });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to update storyboard board' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/board/undo') {
        const authCheck = _verifyHumanMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (boardStore.loadError !== null) {
          sendJson(res, 409, { ok: false, error: `Storyboard board is corrupted and read-only: ${boardStore.loadError}`, corrupted: true });
          return;
        }
        if (!boardStore.canUndo) {
          sendJson(res, 409, { ok: false, error: 'Nothing to undo on storyboard board' });
          return;
        }
        try {
          const snap = await boardStore.undo();
          if (!snap) {
            sendJson(res, 409, { ok: false, error: 'Nothing to undo on storyboard board' });
            return;
          }
          broadcastSse('board-updated', {
            reason: 'undo',
            seq: snap.seq,
            draftCount: snap.draftCount,
            frameCount: snap.frames.length,
            canUndo: snap.canUndo,
            canRedo: snap.canRedo,
          });
          sendJson(res, 200, { ok: true, ...snap });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to undo storyboard board' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/board/redo') {
        const authCheck = _verifyHumanMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (boardStore.loadError !== null) {
          sendJson(res, 409, { ok: false, error: `Storyboard board is corrupted and read-only: ${boardStore.loadError}`, corrupted: true });
          return;
        }
        if (!boardStore.canRedo) {
          sendJson(res, 409, { ok: false, error: 'Nothing to redo on storyboard board' });
          return;
        }
        try {
          const snap = await boardStore.redo();
          if (!snap) {
            sendJson(res, 409, { ok: false, error: 'Nothing to redo on storyboard board' });
            return;
          }
          broadcastSse('board-updated', {
            reason: 'redo',
            seq: snap.seq,
            draftCount: snap.draftCount,
            frameCount: snap.frames.length,
            canUndo: snap.canUndo,
            canRedo: snap.canRedo,
          });
          sendJson(res, 200, { ok: true, ...snap });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to redo storyboard board' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/board/accept-drafts') {
        const authCheck = _verifyHumanMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody = '';
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
        }
        try {
          assertAllowedObjectKeys(body, new Set(['ids', 'note']), 'accept-drafts request');
          const snap = await boardStore.acceptDrafts(body.ids ?? null, {
            ...(body.note !== undefined ? { note: body.note } : {}),
          });
          broadcastSse('board-updated', {
            reason: 'accept-drafts',
            seq: snap.seq,
            acceptedCount: snap.acceptedCount,
            acceptedIds: snap.acceptedIds,
            draftCount: snap.draftCount,
            frameCount: snap.frames.length,
            canUndo: snap.canUndo,
            canRedo: snap.canRedo,
          });
          sendJson(res, 200, { ok: true, ...snap });
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to accept drafts' });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/board/compile') {
        const authCheck = _verifyCreatorMutation(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        let rawBody = '';
        try {
          rawBody = await readRequestBody(req, MAX_COLLAB_BYTES);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          return;
        }
        let body = {};
        if (rawBody && rawBody.trim()) {
          try {
            body = JSON.parse(rawBody);
          } catch (err) {
            sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
            return;
          }
          if (!isPlainObject(body)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
        }
        try {
          assertAllowedObjectKeys(
            body,
            new Set(['outPath', 'overwrite', 'includeDrafts', 'id', 'title', 'fps', 'width', 'height', 'durationInFrames']),
            'board compile request',
          );
          if (body.overwrite !== undefined && typeof body.overwrite !== 'boolean') {
            throw makeHttpError(400, 'overwrite must be a boolean');
          }
          if (authCheck.actorType === 'agent' && body.overwrite === true) {
            throw makeHttpError(403, 'Agent token cannot overwrite an existing scene during board compile');
          }
          const result = await boardStore.compileBoardToScene({
            outPath: body.outPath,
            ...(body.overwrite !== undefined ? { overwrite: body.overwrite } : {}),
            ...(body.includeDrafts !== undefined ? { includeDrafts: body.includeDrafts } : {}),
            ...(body.id !== undefined ? { id: body.id } : {}),
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.fps !== undefined ? { fps: body.fps } : {}),
            ...(body.width !== undefined ? { width: body.width } : {}),
            ...(body.height !== undefined ? { height: body.height } : {}),
            ...(body.durationInFrames !== undefined ? { durationInFrames: body.durationInFrames } : {}),
            repoRoot: realRepoRoot,
            scenesRoot: realScenesDir,
          });
          broadcastSse('board-updated', {
            reason: 'compile',
            seq: boardStore.seq,
            relPath: result.relPath,
            sceneId: result.sceneId,
            elementCount: result.elementCount,
            frameCount: result.frameCount,
            durationInFrames: result.durationInFrames,
            draftCount: result.draftCount,
            compiledDraftIds: result.compiledDraftIds,
            warning: result.warning,
          });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Failed to compile board to scene' });
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/board/capture.png') {
        const authCheck = _verifyCollabRead(req);
        if (!authCheck.ok) {
          sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
          return;
        }
        if (boardStore.loadError !== null) {
          sendJson(res, 500, { ok: false, error: boardStore.loadError, corrupted: true });
          return;
        }
        const rawFrame = parsedUrl.searchParams.get('frame');
        const frameRef = rawFrame === null || rawFrame === '' ? 'all' : nfc(rawFrame).trim();
        const rawWidth = parsedUrl.searchParams.get('width');
        const rawHeight = parsedUrl.searchParams.get('height');

        let width = 1280;
        let height = 720;
        if (rawWidth !== null && rawWidth !== '') {
          if (!/^\d+$/.test(rawWidth)) {
            sendJson(res, 400, { ok: false, error: `Invalid width parameter "${rawWidth}"` });
            return;
          }
          width = Number(rawWidth);
          if (!Number.isInteger(width) || width < 160 || width > 3840) {
            sendJson(res, 400, { ok: false, error: `width must be an integer in [160, 3840], got ${rawWidth}` });
            return;
          }
        }
        if (rawHeight !== null && rawHeight !== '') {
          if (!/^\d+$/.test(rawHeight)) {
            sendJson(res, 400, { ok: false, error: `Invalid height parameter "${rawHeight}"` });
            return;
          }
          height = Number(rawHeight);
          if (!Number.isInteger(height) || height < 90 || height > 2160) {
            sendJson(res, 400, { ok: false, error: `height must be an integer in [90, 2160], got ${rawHeight}` });
            return;
          }
        }

        const snap = boardStore.getSnapshot();
        if (frameRef !== 'all') {
          const fb = computeFrameBounds(snap.board, frameRef);
          if (!fb) {
            sendJson(res, 404, { ok: false, error: `Storyboard frame "${frameRef}" not found` });
            return;
          }
        }

        if (activeBoardCaptures >= 1) {
          res.setHeader('Retry-After', '1');
          sendJson(res, 503, { ok: false, error: 'Storyboard capture already in progress; retry shortly' });
          return;
        }
        activeBoardCaptures += 1;

        let clientAborted = false;
        let activeClient = null;
        const onClientClose = () => {
          if (!res.writableEnded) {
            clientAborted = true;
            if (activeClient) {
              activeClient.close().catch(() => {});
            }
          }
        };
        res.on('close', onClientClose);

        try {
          const { launchCdpBrowser } = await import('../render/cdp-client.js');
          const captureHost = listenHost === '0.0.0.0'
            ? '127.0.0.1'
            : ((listenHost === '::' || listenHost === '[::]') ? '[::1]' : urlHost);
          const captureUrl = `http://${captureHost}:${actualPort}/__board-capture.html`;
          // Strip binary files payload before sending to CDP (not rendered directly until image loading is enabled)
          const captureDoc = { ...snap.board, files: {} };

          const client = await launchCdpBrowser({
            width,
            height,
            deviceScaleFactor: 1,
            workspacePrefix: 'fremion-board-capture-',
            slotWaitTimeoutMs: 15_000,
          });
          activeClient = client;
          if (clientAborted) {
            await client.close().catch(() => {});
            return;
          }
          let pngBytes;
          try {
            await client.navigate(captureUrl);
            if (clientAborted) return;
            await client.evaluate('window.__fmBoardReady');
            if (clientAborted) return;
            const padding = Math.min(40, Math.floor(Math.min(width, height) * 0.08));
            const renderOpts = {
              width,
              height,
              frameRef,
              padding,
              showGrid: true,
              showSafeMargins: true,
              showDraftBadges: true,
              showSelectionOverlay: false,
            };
            const expr = `window.__renderFremionBoard(${JSON.stringify(captureDoc)}, ${JSON.stringify(renderOpts)})`;
            await client.evaluate(expr);
            if (clientAborted) return;
            pngBytes = await client.captureScreenshot({ format: 'png' });
          } finally {
            activeClient = null;
            await client.close().catch(() => {});
          }
          if (clientAborted || res.writableEnded || res.destroyed) return;
          if (!pngBytes || pngBytes.byteLength < 8) {
            throw makeHttpError(500, 'Board capture returned empty PNG data');
          }
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': pngBytes.byteLength,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(pngBytes);
        } catch (err) {
          if (!clientAborted && !res.writableEnded && !res.destroyed) {
            sendJson(res, err?.statusCode || 500, {
              ok: false,
              error: err?.message || 'Failed to capture storyboard PNG',
            });
          }
        } finally {
          res.off('close', onClientClose);
          activeBoardCaptures = Math.max(0, activeBoardCaptures - 1);
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/events') {
        if (desktopMode || LOOPBACK_HOSTS.has(listenHost.toLowerCase())) {
          const hostCheck = _verifyHostAndOrigin(req);
          if (!hostCheck.ok) {
            sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
            return;
          }
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ version: activeState.version })}\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (await handleSequenceRoute(req, res, pathname)) {
        return;
      }

      if (await handleProjectRoute(req, res, pathname, parsedUrl)) {
        return;
      }

      if (await handleWorkspaceRoute(req, res, pathname)) {
        return;
      }

      if (await handleCameraRoute(req, res, pathname)) {
        return;
      }

      if (await handleMotionRoute(req, res, pathname)) {
        return;
      }

      if (await handleCompositorRoute(req, res, pathname)) {
        return;
      }

      if (await handleGraphRoute(req, res, pathname)) {
        return;
      }

      if (await handleRenderQueueRoute(req, res, pathname, parsedUrl)) {
        return;
      }

      if (await handleWorkspaceLayoutRoute(req, res, pathname, parsedUrl)) {
        return;
      }

      if (await handleLibraryRoute(req, res, pathname, parsedUrl)) {
        return;
      }

      sendJson(res, 404, { error: `Not found: ${pathname}` });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || 'Internal Studio server error' });
      }
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ port, host: listenHost });
  });

  const addr = server.address();
  actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${urlHost}:${actualPort}`;
  await syncRegisteredSession(url);

  const reload = async ({ emitEvent = 'scene-updated', reason = 'manual', file = null, generation = null } = {}) => {
    const startEpoch = sceneEpoch;
    const targetPath = activeState?.scenePath ?? initial.absScenePath;
    const validated = await validateStudioScene(targetPath, { props: options.props });
    if (startEpoch !== sceneEpoch || isClosed) {
      return buildScenePayload();
    }
    const nextState = await buildStateFromFile(validated);
    if (startEpoch !== sceneEpoch || isClosed) {
      return buildScenePayload();
    }
    activeState = nextState;
    const eventData = {
      version: activeState.version,
      id: activeState.sceneDef.id,
      durationInFrames: activeState.sceneDef.durationInFrames,
      ...(emitEvent === 'scene-reloaded' ? { reason, file, timestamp: null, generation } : {}),
    };
    broadcastSse(emitEvent, eventData);
    return buildScenePayload();
  };

  function armWatchersForScene(sceneInfo) {
    if (watchDebounceTimer !== null) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = null;
    }
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    watchers.clear();

    if (options.watch === false || isClosed || !sceneInfo?.sceneDir || !sceneInfo?.absScenePath) {
      return;
    }

    try {
      const watchDir = fsSync.realpathSync(sceneInfo.sceneDir);
      const sceneBase = path.basename(sceneInfo.absScenePath);
      const layoutBase = path.basename(resolveSidecarPath(sceneInfo.absScenePath, 'layout'));
      const timingsBase = path.basename(resolveSidecarPath(sceneInfo.absScenePath, 'timings'));
      const contentBase = path.basename(resolveSidecarPath(sceneInfo.absScenePath, 'content'));
      const cameraBase = path.basename(resolveSidecarPath(sceneInfo.absScenePath, 'camera'));
      const motionBase = path.basename(resolveSidecarPath(sceneInfo.absScenePath, 'motion'));
      const graphBase = path.basename(resolveSidecarPath(sceneInfo.absScenePath, 'graph'));
      const compositorBase = path.basename(resolveSidecarPath(sceneInfo.absScenePath, 'compositor'));
      const isCaseInsensitiveFs = process.platform === 'win32' || process.platform === 'darwin';
      const watchNames = new Set(
        [sceneBase, layoutBase, timingsBase, contentBase, cameraBase, motionBase, graphBase, compositorBase].map((n) => (isCaseInsensitiveFs ? n.toLowerCase() : n)),
      );

      const watcher = fsSync.watch(watchDir, { persistent: false }, (_eventType, rawFilename) => {
        if (isClosed) return;
        const fname = rawFilename ? String(rawFilename) : '';
        const cmpName = isCaseInsensitiveFs ? fname.toLowerCase() : fname;
        if (fname && !watchNames.has(cmpName)) return;

        if (fname) {
          const fullChangedPath = path.join(watchDir, fname);
          if ((suppressedSidecarWrites.get(normalizePathKey(fullChangedPath)) ?? 0) > 0) {
            return;
          }
        }

        if (watchDebounceTimer !== null) {
          clearTimeout(watchDebounceTimer);
          watchDebounceTimer = null;
        }
        watchDebounceTimer = setTimeout(() => {
          watchDebounceTimer = null;
          if (isClosed) return;
          reloadGeneration += 1;
          const gen = reloadGeneration;
          reload({
            emitEvent: 'scene-reloaded',
            reason: 'fs-watch',
            file: nfc(fname || sceneBase),
            generation: gen,
          }).catch((err) => {
            if (!isClosed) {
              broadcastSse('scene-reload-error', {
                reason: 'fs-watch',
                file: nfc(fname || sceneBase),
                generation: gen,
                error: nfc(err?.message || 'Reload failed'),
              });
            }
          });
        }, SIDECAR_DEBOUNCE_MS);
        watchDebounceTimer.unref?.();
      });
      watcher.on?.('error', () => {
        // ignore transient watcher errors during shutdown/dir removal
      });
      watchers.add(watcher);
    } catch {
      // ignore if directory watch unavailable
    }
  }

  armWatchersForScene(initial);

  let closePromise = null;
  const close = () => {
    if (closePromise) return closePromise;
    isClosed = true;
    if (watchDebounceTimer !== null) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = null;
    }
    for (const t of suppressionTimers) {
      clearTimeout(t);
    }
    suppressionTimers.clear();
    suppressedSidecarWrites.clear();
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    watchers.clear();
    const renderJobToKill = activeRenderJob;
    const cancelToAwait = activeCancelPromise;
    const auditToAwait = activeAuditPromise;
    if (activeAuditController) {
      try {
        activeAuditController.abort(new Error('Studio server closing'));
      } catch {
        // ignore
      }
    }
    closePromise = (async () => {
      if (cancelToAwait) {
        await cancelToAwait.catch(() => {});
      }
      await renderQueueStore.dispose().catch(() => {});
      if (renderJobToKill && renderJobToKill.status === 'running') {
        renderJobToKill.cancelled = true;
        renderJobToKill.status = 'cancelled';
        const pid = renderJobToKill.child?.pid;
        if (pid) {
          await killPidTreeAsync(pid).catch(() => {});
        }
        if (activeRenderJob === renderJobToKill) {
          activeRenderJob = null;
        }
      }
      notifyLegacyRenderIdle();
      if (auditToAwait) {
        await auditToAwait.catch(() => {});
      }
      await unregisterStudioSession(url, { registryPath: options.sessionRegistryPath }).catch(() => {});
      sessionRegistered = false;
      await new Promise((resolve) => {
        for (const client of sseClients) {
          try {
            client.end();
          } catch {
            // ignore
          }
        }
        sseClients.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    })();
    return closePromise;
  };

  return {
    server,
    port: actualPort,
    url,
    csrfToken,
    agentToken,
    collabStore,
    boardStore,
    projectStore,
    sequenceStore,
    desktopMode,
    desktopToken,
    close,
    reload,
  };
}

export default {
  validateStudioScene,
  startStudioServer,
};

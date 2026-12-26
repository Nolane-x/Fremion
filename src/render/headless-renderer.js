/**
 * Fremion Studio — Headless Chrome CDP + FFmpeg Renderer
 *
 * Node-only module orchestrating:
 * 1. Scene loading & upfront parameter validation (yuv420p even dims, positive fps).
 * 2. Local 127.0.0.1:0 HTTP harness server with offline assets & import rewriting.
 * 3. Deterministic 48kHz stereo WAV audio mixing via Timeline + OfflineMixer + encodeWav.
 * 4. Queue-depth-1 Dual-Layer Chrome CDP PNG capture piped into FFmpeg H.264/AAC muxer.
 * 5. Single-frame thumbnail capture and multi-frame capture for visual auditing.
 */

import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { OfflineMixer, createTimelineAudioBridge } from '../audio/offline-mixer.js';
import { REVERB_PRESETS } from '../audio/reverb.js';
import { SampleBank } from '../audio/sample-bank.js';
import { encodeWav } from '../audio/wav-encoder.js';
import { Composition, normalizeSceneModule, resolveSceneMetadata } from '../core/composition.js';
import { resolveSceneSection } from '../core/scene.js';
import { LAYOUT } from '../core/palette.js';
import { Timeline } from '../core/timeline.js';
import {
  applyLayoutSidecar,
  resolveSidecarPath,
  validateLayoutSidecar,
  validateTimingsSidecar,
} from '../studio/server.js';
import {
  applyContentSidecar,
  validateContentSidecar,
} from '../studio/content-sidecar.js';
import {
  applyWorkspaceSidecar,
  validateWorkspaceSidecar,
} from '../studio/w12/sidecars/layout-guides-eval.js';
import {
  applyDesignSystemSidecar,
  validateDesignSystemDoc,
} from '../studio/w12/sidecars/design-tokens-eval.js';
import {
  applyCameraSidecar,
  applyCameraSidecarWithSampling,
  validateCameraSidecar,
} from '../studio/w12/sidecars/camera-sidecar.js';
import {
  applyMotionSidecar,
  validateMotionSidecar,
} from '../studio/w12/sidecars/motion-sidecar.js';
import {
  assertNoExtendedOrDevicePrefix,
  normalizePathKey,
  walkRejectSymlinksBelow,
} from '../studio/w12/path-guard.js';
import { canonicalizePath } from '../studio/board-store.js';
import { parseSafeJson } from '../studio/w12/project-store.js';
import {
  CHROME_SLOT_PORTS,
  DEFAULT_CDP_COMMAND_TIMEOUT_MS,
  launchCdpBrowser,
  validateCdpTimeoutMs,
} from './cdp-client.js';
import {
  concatMp4Chunks,
  startFfmpegMux,
  startFfmpegVideoOnlyMux,
  validateImageFormat,
  validateMuxVideoParams,
  verifyMuxedMp4,
} from './ffmpeg-muxer.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const DATA_EXTS = new Set(['.json', '.geojson', '.topojson', '.srt', '.vtt']);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.topojson': 'application/topo+json; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
});

function toPosix(p) {
  return String(p ?? '').replace(/\\/g, '/');
}

function isPathInside(parentDir, targetPath) {
  if (!parentDir || !targetPath) return false;
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetPath);
  const pNorm = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const tNorm = process.platform === 'win32' ? target.toLowerCase() : target;
  const rel = path.relative(pNorm, tNorm);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveSafeChildPath(baseDir, rawRel) {
  if (!baseDir || typeof rawRel !== 'string') return null;
  const cleanRel = rawRel.replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('\0')) return null;
  const segments = cleanRel.split(/[\\/]+/);
  if (segments.some((s) => s === '..')) return null;
  const fullPath = path.resolve(baseDir, cleanRel);
  if (!isPathInside(baseDir, fullPath)) return null;
  return fullPath;
}

async function assertRealContainment(filePath, baseDir) {
  const realBase = canonicalizePath(baseDir);
  const realFile = canonicalizePath(filePath);
  if (!isPathInside(realBase, realFile)) {
    return null;
  }
  const st = await fs.stat(realFile);
  if (!st.isFile()) return null;
  return realFile;
}

async function removeDirWithRetries(dirPath) {
  if (!dirPath) return;
  const maxAttempts = 6;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
      return;
    } catch (err) {
      const retryable = err && ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(err.code);
      if (!retryable || attempt === maxAttempts - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
}

async function renameWithRetry(srcPath, dstPath, maxAttempts = 5) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(srcPath, dstPath);
      return;
    } catch (err) {
      const retryable = err && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);
      if (!retryable || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

class FallbackSampleBank extends SampleBank {
  constructor({ sampleRate = 48000, baseDir = null, fallbackDirs = [] } = {}) {
    super({ sampleRate, baseDir });
    this.fallbackDirs = Array.isArray(fallbackDirs) ? fallbackDirs.filter(Boolean) : [];
  }

  async _decodeNodeFile(filePath) {
    try {
      return await super._decodeNodeFile(filePath);
    } catch (err) {
      if (
        typeof filePath === 'string' &&
        !path.isAbsolute(filePath) &&
        !/^file:/i.test(filePath) &&
        err?.code === 'ENOENT'
      ) {
        const origBase = this.baseDir;
        try {
          for (const candidateBase of this.fallbackDirs) {
            if (!candidateBase || candidateBase === origBase) continue;
            this.baseDir = candidateBase;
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
}

export function validateProxyScale(rawProxy) {
  if (rawProxy === undefined || rawProxy === null) return 1;
  if (typeof rawProxy !== 'number' || !Number.isFinite(rawProxy) || rawProxy < 0.1 || rawProxy > 1.0) {
    throw new RangeError(`Invalid proxy scale "${rawProxy}": expected finite number in [0.1, 1.0]`);
  }
  return rawProxy;
}

export function computeProxyDimensions(logicalWidth, logicalHeight, rawProxy = 1) {
  const proxy = validateProxyScale(rawProxy);
  if (typeof logicalWidth !== 'number' || !Number.isInteger(logicalWidth) || logicalWidth <= 0) {
    throw new RangeError(`Invalid logicalWidth=${logicalWidth}: expected positive integer`);
  }
  if (typeof logicalHeight !== 'number' || !Number.isInteger(logicalHeight) || logicalHeight <= 0) {
    throw new RangeError(`Invalid logicalHeight=${logicalHeight}: expected positive integer`);
  }
  if (proxy === 1) {
    return {
      width: logicalWidth,
      height: logicalHeight,
      logicalWidth,
      logicalHeight,
      proxy: 1,
      deviceScaleFactor: 1,
      needsExactScaleFilter: false,
    };
  }
  const width = Math.max(2, Math.round((logicalWidth * proxy) / 2) * 2);
  const height = Math.max(2, Math.round((logicalHeight * proxy) / 2) * 2);
  const deviceScaleFactor = width / logicalWidth;
  const expectedCaptureHeight = Math.round(logicalHeight * deviceScaleFactor);
  const needsExactScaleFilter = expectedCaptureHeight !== height;
  return {
    width,
    height,
    logicalWidth,
    logicalHeight,
    proxy,
    deviceScaleFactor,
    needsExactScaleFilter,
  };
}

/**
 * Load and validate a Fremion scene ESM module before creating files or launching Chrome/FFmpeg.
 * Supports both named exports and default-export-only wrappers.
 */
export async function loadSceneDefinition(scenePath, opts = {}) {
  if (!scenePath || typeof scenePath !== 'string' || !scenePath.trim()) {
    throw new TypeError('loadSceneDefinition requires a non-empty string scenePath');
  }

  const resolvedPath = path.resolve(scenePath);
  await fs.access(resolvedPath);
  const st = await fs.stat(resolvedPath);
  if (!st.isFile()) {
    throw new Error(`Scene path "${resolvedPath}" exists but is not a regular file`);
  }

  const importUrl = `${pathToFileURL(resolvedPath).href}?mtime=${Math.trunc(st.mtimeMs)}-${st.size}`;
  const mod = await import(importUrl);
  const def = normalizeSceneModule(mod);

  if (!def || typeof def.setup !== 'function') {
    throw new TypeError(`Scene "${resolvedPath}" must export a setup(ctx) function`);
  }

  const options = opts && typeof opts === 'object' ? opts : {};
  const fallbackId = path.basename(resolvedPath, path.extname(resolvedPath)) || 'fremion-scene';
  const meta = await resolveSceneMetadata(def, {
    props: options.props,
    scenePath: resolvedPath,
    fallbackId,
  });

  const width = options.width !== undefined ? options.width : meta.width;
  const height = options.height !== undefined ? options.height : meta.height;
  const fps = options.fps !== undefined ? options.fps : meta.fps;

  validateMuxVideoParams({ width, height, fps });

  const id = String(meta.id || fallbackId).normalize('NFC');

  return {
    ...def,
    id,
    width,
    height,
    fps,
    durationInFrames: meta.durationInFrames,
    defaultProps: meta.defaultProps,
    props: meta.props,
    _resolvedProps: meta.props,
    sections: meta.sections ?? [],
    hasDynamicMetadata: meta.hasDynamicMetadata,
    scenePath: resolvedPath,
    sceneDir: path.dirname(resolvedPath),
  };
}

function splitUrlSuffix(spec) {
  const idx = spec.search(/[?#]/);
  if (idx === -1) return { base: spec, suffix: '' };
  return { base: spec.slice(0, idx), suffix: spec.slice(idx) };
}

function mapResolvedPathToHttp(fsPath, suffix, { repoRoot, sceneDir, whitelistedDeps, onFileResolved }) {
  if (typeof onFileResolved === 'function') {
    onFileResolved(fsPath);
  }
  const srcRoot = path.join(repoRoot, 'src');
  const assetsRoot = path.join(repoRoot, 'assets');

  if (isPathInside(srcRoot, fsPath)) {
    return `/src/${toPosix(path.relative(srcRoot, fsPath))}${suffix}`;
  }
  if (isPathInside(assetsRoot, fsPath)) {
    return `/assets/${toPosix(path.relative(assetsRoot, fsPath))}${suffix}`;
  }
  let realFs = null;
  try {
    realFs = fsSync.realpathSync(fsPath);
  } catch {
    realFs = null;
  }
  if (realFs) {
    try {
      const realSrcRoot = fsSync.realpathSync(srcRoot);
      if (isPathInside(realSrcRoot, realFs)) {
        return `/src/${toPosix(path.relative(realSrcRoot, realFs))}${suffix}`;
      }
    } catch {
      // Non-existent or inaccessible srcRoot; fall through cleanly.
    }
    try {
      const realAssetsRoot = fsSync.realpathSync(assetsRoot);
      if (isPathInside(realAssetsRoot, realFs)) {
        return `/assets/${toPosix(path.relative(realAssetsRoot, realFs))}${suffix}`;
      }
    } catch {
      // Non-existent or inaccessible assetsRoot; fall through cleanly.
    }
  }
  if (sceneDir && isPathInside(sceneDir, fsPath)) {
    return `/__scene_dir/${toPosix(path.relative(sceneDir, fsPath))}${suffix}`;
  }

  const ext = path.extname(fsPath).toLowerCase();
  if (ext === '.js' || ext === '.mjs') {
    const resolved = path.resolve(fsPath);
    const token = crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 16);
    whitelistedDeps.set(token, resolved);
    return `/__render_dep/${token}/${encodeURIComponent(path.basename(resolved))}${suffix}`;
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

function isEsmSpecifierContext(nonCommentPrefix) {
  const tail = nonCommentPrefix.slice(-512);
  if (/(?:^|[^.\w$])import\s*\(\s*$/.test(tail)) return true;
  if (/(?:^|[;\n\r{}])\s*import\s*$/.test(tail)) return true;
  if (/(?:^|[;\n\r{}])\s*(?:import|export)\b[^;'"`]*?\bfrom\s*$/.test(tail)) return true;
  return false;
}

function rewriteSceneModuleSource(source, fileDir, ctx) {
  const raw = String(source ?? '');
  let out = '';
  let nonCommentTail = '';
  let i = 0;

  const appendNonComment = (str) => {
    out += str;
    nonCommentTail = (nonCommentTail + str).slice(-512);
  };

  const tryMapFileUrl = (rawUrl) => {
    const { base, suffix } = splitUrlSuffix(rawUrl);
    try {
      const fsPath = fileURLToPath(base);
      return mapResolvedPathToHttp(fsPath, suffix, ctx);
    } catch {
      return null;
    }
  };

  while (i < raw.length) {
    const ch = raw[i];

    // Skip single-line comments verbatim
    if (ch === '/' && raw[i + 1] === '/') {
      const nl = raw.indexOf('\n', i);
      if (nl === -1) {
        out += raw.slice(i);
        break;
      }
      out += raw.slice(i, nl + 1);
      i = nl + 1;
      continue;
    }

    // Skip block comments verbatim
    if (ch === '/' && raw[i + 1] === '*') {
      const end = raw.indexOf('*/', i + 2);
      if (end === -1) {
        out += raw.slice(i);
        break;
      }
      out += raw.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const tok = parseJsStringToken(raw, i);
      if (tok.closed) {
        let rewritten = null;
        if (/^file:\/\/\//i.test(tok.value)) {
          rewritten = tryMapFileUrl(tok.value);
        } else if (tok.value.startsWith('./') || tok.value.startsWith('../')) {
          const { base, suffix } = splitUrlSuffix(tok.value);
          const ext = path.extname(base).toLowerCase();
          if (IMAGE_EXTS.has(ext) || DATA_EXTS.has(ext) || isEsmSpecifierContext(nonCommentTail)) {
            const fsPath = path.resolve(fileDir, base);
            rewritten = mapResolvedPathToHttp(fsPath, suffix, ctx);
          }
        }
        if (rewritten !== null) {
          appendNonComment(JSON.stringify(rewritten));
          i = tok.endIdx;
          continue;
        }
      }
      appendNonComment(raw.slice(i, tok.endIdx));
      i = tok.endIdx;
      continue;
    }

    // Also rewrite bare file:/// URLs (e.g. inside template literals)
    if ((ch === 'f' || ch === 'F') && raw.slice(i, i + 8).toLowerCase() === 'file:///') {
      const match = /^file:\/\/\/[^'"`\s)$]+/i.exec(raw.slice(i));
      if (match) {
        const mapped = tryMapFileUrl(match[0]);
        appendNonComment(mapped ?? match[0]);
        i += match[0].length;
        continue;
      }
    }

    appendNonComment(ch);
    i += 1;
  }

  return out;
}

function buildRenderHarnessHtml(width, height) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <link rel="stylesheet" href="/assets/katex/katex.min.css">
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: #060608;
      overflow: hidden;
      width: ${width}px;
      height: ${height}px;
    }
    #stage-wrap {
      position: relative;
      width: ${width}px;
      height: ${height}px;
      background: #060608;
      overflow: hidden;
    }
    #fm-stage {
      position: absolute;
      left: 0;
      top: 0;
      width: ${width}px;
      height: ${height}px;
      display: block;
    }
    #fm-math-layer {
      position: absolute;
      left: 0;
      top: 0;
      width: ${width}px;
      height: ${height}px;
      pointer-events: none;
      overflow: hidden;
    }
  </style>
</head>
<body>
  <div id="stage-wrap">
    <canvas id="fm-stage" width="${width}" height="${height}"></canvas>
    <div id="fm-math-layer"></div>
  </div>
</body>
</html>`;
}

/**
 * Start a local 127.0.0.1:0 HTTP harness server for Headless Chrome rendering.
 */
export async function startRenderHarnessServer({ sceneDef, rawSource, repoRoot = REPO_ROOT }) {
  if (!sceneDef || !sceneDef.scenePath) {
    throw new TypeError('startRenderHarnessServer requires a loaded sceneDef');
  }

  const sceneDir = sceneDef.sceneDir || path.dirname(sceneDef.scenePath);
  const assetsRoot = path.join(repoRoot, 'assets');
  const srcRoot = path.join(repoRoot, 'src');
  const whitelistedDeps = new Map();

  const sourceText = rawSource ?? (await fs.readFile(sceneDef.scenePath, 'utf8'));
  const rewrittenSceneSource = rewriteSceneModuleSource(sourceText, sceneDir, {
    repoRoot,
    sceneDir,
    whitelistedDeps,
  });
  const harnessHtml = buildRenderHarnessHtml(sceneDef.width, sceneDef.height);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }

      if (pathname.includes('\0') || pathname.split(/[\\/]+/).some((seg) => seg === '..')) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/__render_harness.html') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(harnessHtml, 'utf8'),
          'Cache-Control': 'no-store',
        });
        res.end(harnessHtml);
        return;
      }

      if (pathname === '/__render_scene.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Length': Buffer.byteLength(rewrittenSceneSource, 'utf8'),
          'Cache-Control': 'no-store',
        });
        res.end(rewrittenSceneSource);
        return;
      }

      if (pathname === '/content-sidecar.js') {
        const shim = "export * from '/src/studio/content-sidecar.js';\nexport { default } from '/src/studio/content-sidecar.js';\n";
        const scData = Buffer.from(shim, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Length': scData.byteLength,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(scData);
        return;
      }

      if (pathname.startsWith('/__render_dep/')) {
        const rest = pathname.slice('/__render_dep/'.length);
        const slashIdx = rest.indexOf('/');
        const token = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
        const depPath = whitelistedDeps.get(token);
        if (!depPath) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const depSource = await fs.readFile(depPath, 'utf8');
        const rewrittenDep = rewriteSceneModuleSource(depSource, path.dirname(depPath), {
          repoRoot,
          sceneDir,
          whitelistedDeps,
        });
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Length': Buffer.byteLength(rewrittenDep, 'utf8'),
          'Cache-Control': 'no-store',
        });
        res.end(rewrittenDep);
        return;
      }

      let fullPath = null;
      let containmentBase = null;
      let isSceneModule = false;

      if (pathname.startsWith('/assets/')) {
        containmentBase = assetsRoot;
        fullPath = resolveSafeChildPath(assetsRoot, pathname.slice('/assets/'.length));
        if (!fullPath) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
      } else if (pathname.startsWith('/src/')) {
        containmentBase = srcRoot;
        fullPath = resolveSafeChildPath(srcRoot, pathname.slice('/src/'.length));
        if (!fullPath) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
      } else if (pathname.startsWith('/__scene_dir/')) {
        containmentBase = sceneDir;
        fullPath = resolveSafeChildPath(sceneDir, pathname.slice('/__scene_dir/'.length));
        if (!fullPath) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        isSceneModule = ext === '.js' || ext === '.mjs';
      } else {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      const realFile = await assertRealContainment(fullPath, containmentBase);
      if (!realFile) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const ext = path.extname(realFile).toLowerCase();
      if (isSceneModule) {
        const raw = await fs.readFile(realFile, 'utf8');
        const rewritten = rewriteSceneModuleSource(raw, path.dirname(realFile), {
          repoRoot,
          sceneDir,
          whitelistedDeps,
        });
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Length': Buffer.byteLength(rewritten, 'utf8'),
          'Cache-Control': 'no-store',
        });
        res.end(rewritten);
        return;
      }

      const data = await fs.readFile(realFile);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': data.byteLength,
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;
  server.requestTimeout = 0;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const close = () =>
    new Promise((resolve) => {
      try {
        server.closeAllConnections?.();
      } catch {
        // ignore
      }
      server.close(() => resolve());
    });

  return { server, port: addr.port, baseUrl, close };
}

const MAX_CONTENT_SVG_BYTES = 200_000;

async function preloadContentSvgXmlMap(contentSidecar, { sceneDir, repoRoot = REPO_ROOT } = {}) {
  const out = {};
  if (!contentSidecar || !Array.isArray(contentSidecar.addedNodes)) return out;
  const assetsRoot = path.join(repoRoot, 'assets');
  for (const nodeSpec of contentSidecar.addedNodes) {
    if (!nodeSpec || nodeSpec.kind !== 'svg' || !nodeSpec.src || nodeSpec.svgXml) continue;
    if (Object.hasOwn(out, nodeSpec.src)) continue;
    let baseDir = null;
    let rel = null;
    if (nodeSpec.src.startsWith('/assets/')) {
      baseDir = assetsRoot;
      rel = nodeSpec.src.slice('/assets/'.length);
    } else if (nodeSpec.src.startsWith('/__scene_dir/') && sceneDir) {
      baseDir = sceneDir;
      rel = nodeSpec.src.slice('/__scene_dir/'.length);
    }
    if (!baseDir || !rel) {
      throw new Error(`Invalid local SVG src "${nodeSpec.src}" on node "${nodeSpec.id}"`);
    }
    if (rel.includes('\0') || /%(?:00|2f|5c)/i.test(rel)) {
      throw new Error(`Forbidden encoded character in SVG src "${nodeSpec.src}" on node "${nodeSpec.id}"`);
    }
    let decodedRel;
    try {
      decodedRel = decodeURIComponent(rel);
    } catch {
      throw new Error(`Malformed URI encoding in SVG src "${nodeSpec.src}" on node "${nodeSpec.id}"`);
    }
    if (
      decodedRel.includes('\0')
      || decodedRel.includes('\\')
      || decodedRel.includes('//')
      || /(?:^|\/)\.\.(?:\/|$)/.test(decodedRel)
      || /(?:^|\/)\.(?:\/|$)/.test(decodedRel)
    ) {
      throw new Error(`Forbidden path traversal in SVG src "${nodeSpec.src}" on node "${nodeSpec.id}"`);
    }
    const candidate = resolveSafeChildPath(baseDir, decodedRel);
    if (!candidate) {
      throw new Error(`SVG src "${nodeSpec.src}" escapes allowed directory on node "${nodeSpec.id}"`);
    }
    let realFile;
    try {
      realFile = await assertRealContainment(candidate, baseDir);
    } catch (err) {
      throw new Error(
        `Local SVG asset not found (${err?.code || 'ENOENT'}): "${nodeSpec.src}" on node "${nodeSpec.id}"`,
        { cause: err },
      );
    }
    if (!realFile || path.extname(realFile).toLowerCase() !== '.svg') {
      throw new Error(`Invalid or escaping SVG asset "${nodeSpec.src}" on node "${nodeSpec.id}"`);
    }
    const st = await fs.stat(realFile);
    if (!st.isFile()) {
      throw new Error(`SVG asset "${nodeSpec.src}" is not a regular file on node "${nodeSpec.id}"`);
    }
    if (st.size > MAX_CONTENT_SVG_BYTES) {
      throw new Error(
        `SVG asset "${nodeSpec.src}" (${st.size} bytes) exceeds maximum allowed size (${MAX_CONTENT_SVG_BYTES} bytes)`,
      );
    }
    out[nodeSpec.src] = await fs.readFile(realFile, 'utf8');
  }
  return out;
}

async function readAndValidateSidecarFile(filePath, kind, label = `${kind} sidecar`, opts = {}) {
  const st = await fs.lstat(filePath);
  if (st.isSymbolicLink()) {
    throw new Error(`Forbidden symlink for ${label}: "${filePath}"`);
  }
  if (!st.isFile()) {
    throw new Error(`${label} "${filePath}" is not a regular file`);
  }
  if (st.nlink > 1) {
    throw new Error(`Forbidden hardlink for ${label}: "${filePath}"`);
  }
  if (opts.allowedDir) {
    const realFile = canonicalizePath(filePath);
    const realBase = canonicalizePath(opts.allowedDir);
    const normFile = (process.platform === 'win32' || process.platform === 'darwin') ? realFile.toLowerCase() : realFile;
    const normBase = (process.platform === 'win32' || process.platform === 'darwin') ? realBase.toLowerCase() : realBase;
    const sep = normBase.endsWith(path.sep) ? '' : path.sep;
    if (normFile === normBase || !normFile.startsWith(normBase + sep)) {
      throw new Error(`Forbidden ${label} path escaping "${opts.allowedDir}": "${filePath}"`);
    }
  }
  const rawBytes = await fs.readFile(filePath);
  const rawText = rawBytes.toString('utf8');
  let parsed;
  try {
    parsed = parseSafeJson(rawText, label);
  } catch (err) {
    throw new SyntaxError(`Malformed or unsafe JSON in ${label} "${filePath}": ${err?.message || err}`);
  }
  let validated;
  if (kind === 'layout') validated = validateLayoutSidecar(parsed, opts);
  else if (kind === 'content') validated = validateContentSidecar(parsed, opts);
  else if (kind === 'workspace') validated = validateWorkspaceSidecar(parsed);
  else if (kind === 'designSystem') validated = validateDesignSystemDoc(parsed);
  else if (kind === 'camera') validated = validateCameraSidecar(parsed);
  else if (kind === 'motion') validated = validateMotionSidecar(parsed);
  else validated = validateTimingsSidecar(parsed);
  const sha256 = crypto.createHash('sha256').update(rawBytes).digest('hex');
  return { path: filePath, data: validated, sha256 };
}

/**
 * Resolve explicit or auto-discovered `<stem>.layout.json`, `<stem>.timings.json`, and `<stem>.content.json` sidecars.
 * Auto-discovery enforces canonical containment inside `sceneDir` via `resolveSidecarPath()`.
 *
 * Partial auto-discovery semantics: each sidecar kind (`layout`, `timings`, `content`) is resolved
 * independently — missing files resolve to `{ source: 'none', data: null }`, an explicit object/path
 * overrides only that kind without disabling auto-discovery of the other kinds, and passing `false`
 * explicitly disables auto-discovery only for that kind.
 */
export async function resolveSceneSidecars(scenePath, opts = {}) {
  if (typeof scenePath !== 'string' || !scenePath.trim() || scenePath.includes('\0')) {
    throw new TypeError('resolveSceneSidecars requires a valid non-empty scenePath string');
  }
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new TypeError('resolveSceneSidecars options must be a plain object');
  }
  const options = opts ?? {};
  const absScenePath = path.resolve(scenePath);
  const sceneDir = path.dirname(absScenePath);

  const layoutValidationOpts = {
    ...(options.stage ? { stage: options.stage } : {}),
    ...(options.deferNearClip === true ? { deferNearClip: true } : {}),
  };

  const kindLabel = (k) => (k === 'layout' ? 'Layout' : (k === 'content' ? 'Content' : (k === 'workspace' ? 'Workspace' : (k === 'designSystem' ? 'DesignSystem' : (k === 'camera' ? 'Camera' : (k === 'motion' ? 'Motion' : 'Timings'))))));

  const resolveSingle = async (kind) => {
    const explicitOpt = options[kind];
    const explicitPathOpt = options[`${kind}Path`];

    if (explicitOpt === false) {
      return { path: null, data: null, sha256: null, source: 'disabled' };
    }

    if (
      explicitOpt !== undefined
      && explicitOpt !== null
      && typeof explicitOpt !== 'string'
      && (typeof explicitOpt !== 'object' || Array.isArray(explicitOpt))
    ) {
      throw new TypeError(`resolveSceneSidecars option "${kind}" must be an object, path string, or false`);
    }

    if (explicitOpt !== undefined && explicitOpt !== null && typeof explicitOpt === 'object') {
      let validated;
      if (kind === 'layout') validated = validateLayoutSidecar(explicitOpt, layoutValidationOpts);
      else if (kind === 'content') validated = validateContentSidecar(explicitOpt);
      else if (kind === 'workspace') validated = validateWorkspaceSidecar(explicitOpt);
      else if (kind === 'designSystem') validated = validateDesignSystemDoc(explicitOpt);
      else if (kind === 'camera') validated = validateCameraSidecar(explicitOpt);
      else if (kind === 'motion') validated = validateMotionSidecar(explicitOpt);
      else validated = validateTimingsSidecar(explicitOpt);
      const sha256 = crypto.createHash('sha256').update(JSON.stringify(validated)).digest('hex');
      return { path: null, data: validated, sha256, source: 'inline' };
    }

    const rawPath = explicitPathOpt !== undefined && explicitPathOpt !== null
      ? explicitPathOpt
      : (typeof explicitOpt === 'string' ? explicitOpt : null);

    if (rawPath !== null) {
      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        throw new TypeError(`Explicit ${kind} sidecar path must be a non-empty string`);
      }
      if (rawPath.includes('\0') || /%00/i.test(rawPath)) {
        throw new Error(`Invalid ${kind} sidecar path: null byte is forbidden`);
      }
      if (/%2e%2e/i.test(rawPath)) {
        throw new Error(`Invalid ${kind} sidecar path: encoded traversal is forbidden`);
      }
      assertNoExtendedOrDevicePrefix(rawPath, `${kind} sidecar path`);
      const absExplicit = path.resolve(rawPath);
      const rawSceneDir = path.dirname(absScenePath);
      // Only treat `sceneDir` / `rawSceneDir` as a trusted alias prefix when `absExplicit`
      // is literally under it (never match an arbitrary symlink that merely targets `sceneDir`).
      const normExplicit = normalizePathKey(absExplicit);
      const isUnderBase = (base) => {
        const nb = normalizePathKey(base);
        const sep = nb.endsWith(path.sep) ? '' : path.sep;
        return normExplicit.startsWith(nb + sep);
      };
      const explicitAnchor = isUnderBase(sceneDir)
        ? sceneDir
        : (isUnderBase(rawSceneDir) ? rawSceneDir : null);
      walkRejectSymlinksBelow(absExplicit, explicitAnchor, `${kindLabel(kind)} sidecar`, { includeLeaf: false });
      let st;
      try {
        st = await fs.lstat(absExplicit);
      } catch (err) {
        throw new Error(
          `${kindLabel(kind)} sidecar not found (${err?.code || 'ENOENT'}): "${absExplicit}"`,
          { cause: err },
        );
      }
      if (st.isSymbolicLink()) {
        throw new Error(`Forbidden symlink for ${kindLabel(kind)} sidecar: "${absExplicit}"`);
      }
      if (!st.isFile()) {
        throw new Error(`${kindLabel(kind)} sidecar "${absExplicit}" is not a regular file`);
      }
      const loaded = await readAndValidateSidecarFile(absExplicit, kind, `explicit ${kind} sidecar`, layoutValidationOpts);
      return { ...loaded, source: 'explicit' };
    }

    if (kind === 'designSystem') {
      const candidates = [
        { filePath: resolveSidecarPath(absScenePath, 'design-system'), allowedDir: sceneDir },
        { filePath: path.join(sceneDir, 'design-system.json'), allowedDir: sceneDir },
      ];
      const parentDir = path.dirname(sceneDir);
      if (parentDir !== sceneDir) {
        try {
          await fs.access(path.join(parentDir, 'fremion.project.json'));
          candidates.push({ filePath: path.join(parentDir, 'design-system.json'), allowedDir: parentDir });
        } catch {
          // parent is not a project root
        }
      }
      for (const candidate of candidates) {
        try {
          await fs.lstat(candidate.filePath);
          const loaded = await readAndValidateSidecarFile(
            candidate.filePath,
            'designSystem',
            'auto-discovered design system sidecar',
            { ...layoutValidationOpts, allowedDir: candidate.allowedDir },
          );
          return { ...loaded, source: 'auto' };
        } catch (err) {
          if (err?.code === 'ENOENT') continue;
          throw err;
        }
      }
      return { path: null, data: null, sha256: null, source: 'none' };
    }

    const autoPath = resolveSidecarPath(absScenePath, kind);
    try {
      await fs.lstat(autoPath);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { path: null, data: null, sha256: null, source: 'none' };
      }
      throw err;
    }
    const loaded = await readAndValidateSidecarFile(
      autoPath,
      kind,
      `auto-discovered ${kind} sidecar`,
      { ...layoutValidationOpts, allowedDir: sceneDir },
    );
    return { ...loaded, source: 'auto' };
  };

  const [layoutRes, timingsRes, contentRes, workspaceRes, designSystemRes, cameraRes, motionRes] = await Promise.all([
    resolveSingle('layout'),
    resolveSingle('timings'),
    resolveSingle('content'),
    resolveSingle('workspace'),
    resolveSingle('designSystem'),
    resolveSingle('camera'),
    resolveSingle('motion'),
  ]);

  const contentSvgXmlBySrc = contentRes.data
    ? await preloadContentSvgXmlMap(contentRes.data, { sceneDir, repoRoot: options.repoRoot ?? REPO_ROOT })
    : {};

  return {
    layout: layoutRes.data,
    layoutPath: layoutRes.path,
    layoutSha256: layoutRes.sha256,
    layoutSource: layoutRes.source,
    timings: timingsRes.data,
    timingsPath: timingsRes.path,
    timingsSha256: timingsRes.sha256,
    timingsSource: timingsRes.source,
    content: contentRes.data,
    contentPath: contentRes.path,
    contentSha256: contentRes.sha256,
    contentSource: contentRes.source,
    workspace: workspaceRes.data,
    workspacePath: workspaceRes.path,
    workspaceSha256: workspaceRes.sha256,
    workspaceSource: workspaceRes.source,
    designSystem: designSystemRes.data,
    designSystemPath: designSystemRes.path,
    designSystemSha256: designSystemRes.sha256,
    designSystemSource: designSystemRes.source,
    camera: cameraRes.data,
    cameraPath: cameraRes.path,
    cameraSha256: cameraRes.sha256,
    cameraSource: cameraRes.source,
    motion: motionRes.data,
    motionPath: motionRes.path,
    motionSha256: motionRes.sha256,
    motionSource: motionRes.source,
    contentSvgXmlBySrc,
  };
}

/**
 * Apply validated timings, content, layout, and workspace sidecar overrides to an evaluated Stage & Timeline.
 * Order: timings -> content -> layout -> workspace (so content sees final fps, layout positions both scene
 * and studio-added nodes, and workspace applies persisted visibility/z-order deterministically).
 */
export function applySidecarsToScene(stage, timeline, sidecars = {}) {
  const opts = sidecars && typeof sidecars === 'object' ? sidecars : {};
  const rawTimings = opts.timingsSidecar ?? opts.timings ?? null;
  const rawContent = opts.contentSidecar ?? opts.content ?? null;
  const rawDesignSystem = opts.designSystemSidecar ?? opts.designSystem ?? null;
  const rawLayout = opts.layoutSidecar ?? opts.layout ?? null;
  const rawWorkspace = opts.workspaceSidecar ?? opts.workspace ?? null;
  const rawCamera = opts.cameraSidecar ?? opts.camera ?? null;
  const rawMotion = opts.motionSidecar ?? opts.motion ?? null;
  const cameraFrame = Number.isFinite(opts.frame) ? opts.frame : 0;
  const svgXmlBySrc = opts.contentSvgXmlBySrc ?? opts.svgXmlBySrc ?? {};

  let appliedTimings = null;
  if (rawTimings && typeof rawTimings === 'object') {
    appliedTimings = validateTimingsSidecar(rawTimings);
    if (timeline && typeof timeline.loadTimings === 'function') {
      timeline.loadTimings(appliedTimings);
    }
  }

  let appliedContent = null;
  if (rawContent && typeof rawContent === 'object') {
    appliedContent = validateContentSidecar(rawContent);
    if (stage) {
      applyContentSidecar(stage, timeline, appliedContent, { svgXmlBySrc });
    }
  }

  let appliedDesignSystem = null;
  if (rawDesignSystem && typeof rawDesignSystem === 'object') {
    appliedDesignSystem = validateDesignSystemDoc(rawDesignSystem);
    if (stage) {
      applyDesignSystemSidecar(stage, appliedDesignSystem);
    }
  }

  let appliedLayout = null;
  if (rawLayout && typeof rawLayout === 'object') {
    appliedLayout = validateLayoutSidecar(rawLayout, { stage });
    applyLayoutSidecar(stage, timeline, appliedLayout);
  }

  let appliedWorkspace = null;
  if (rawWorkspace && typeof rawWorkspace === 'object') {
    appliedWorkspace = validateWorkspaceSidecar(rawWorkspace);
    if (stage) {
      applyWorkspaceSidecar(stage, appliedWorkspace);
    }
  }

  let appliedMotion = null;
  if (rawMotion && typeof rawMotion === 'object') {
    appliedMotion = validateMotionSidecar(rawMotion);
    if (stage) {
      applyMotionSidecar(stage, appliedMotion, cameraFrame, { sceneFps: stage.fps ?? 60 });
    }
  }

  let appliedCamera = null;
  if (rawCamera && typeof rawCamera === 'object') {
    appliedCamera = validateCameraSidecar(rawCamera);
    if (stage) {
      applyCameraSidecar(stage, appliedCamera, cameraFrame);
    }
  }

  return { layout: appliedLayout, timings: appliedTimings, content: appliedContent, workspace: appliedWorkspace, designSystem: appliedDesignSystem, camera: appliedCamera, motion: appliedMotion };
}

async function initializeHarnessInPage(cdp, {
  sceneDef,
  props,
  layoutSidecar = null,
  timingsSidecar = null,
  contentSidecar = null,
  workspaceSidecar = null,
  designSystemSidecar = null,
  cameraSidecar = null,
  motionSidecar = null,
  contentSvgXmlBySrc = null,
}) {
  await cdp.evaluate(
    async (
      inputProps,
      targetWidth,
      targetHeight,
      targetFps,
      targetDurationInFrames,
      resolvedDefaultProps,
      fallbackId,
      activeLayout,
      activeTimings,
      activeContent,
      activeContentSvgXml,
      activeWorkspace,
      activeDesignSystem,
      activeCamera,
      activeMotion,
    ) => {
      const [{ Composition, normalizeSceneModule }, { Timeline }, { createTimelineAudioBridge }, { quantizeFrame }, contentMod, workspaceMod, designSystemMod, cameraMod, motionMod, sceneMod] = await Promise.all([
        import('/src/core/composition.js'),
        import('/src/core/timeline.js'),
        import('/src/audio/offline-mixer.js'),
        import('/src/core/node.js'),
        import('/src/studio/content-sidecar.js'),
        import('/src/studio/w12/sidecars/layout-guides-eval.js'),
        import('/src/studio/w12/sidecars/design-tokens-eval.js'),
        import('/src/studio/w12/sidecars/camera-sidecar.js'),
        import('/src/studio/w12/sidecars/motion-sidecar.js'),
        import('/__render_scene.js'),
      ]);

      const rawDef = normalizeSceneModule(sceneMod);

      const resolvedDef = {
        ...rawDef,
        id: (typeof rawDef.id === 'string' && rawDef.id.trim().length > 0 ? rawDef.id : fallbackId).normalize('NFC'),
        width: targetWidth,
        height: targetHeight,
        fps: targetFps,
        durationInFrames: targetDurationInFrames,
        defaultProps: resolvedDefaultProps ?? rawDef.defaultProps ?? {},
        _resolvedProps: inputProps ?? {},
      };

      const timeline = new Timeline({
        fps: targetFps,
        duration: resolvedDef.durationInFrames / targetFps,
      });
      const audio = createTimelineAudioBridge(timeline);
      const comp = new Composition(resolvedDef);
      const mathLayer = document.getElementById('fm-math-layer');

      const ctx = await comp.setup(inputProps || {}, {
        mathLayer,
        timeline,
        audio,
        readyOptions: { checkFonts: true, checkMedia: true },
      });

      if (activeTimings && ctx.timeline && typeof ctx.timeline.loadTimings === 'function') {
        ctx.timeline.loadTimings(activeTimings);
      }
      if (activeContent && ctx.stage) {
        contentMod.applyContentSidecar(ctx.stage, ctx.timeline, activeContent, {
          renderGate: ctx.renderGate,
          svgXmlBySrc: activeContentSvgXml || {},
        });
      }
      if (activeDesignSystem && ctx.stage) {
        designSystemMod.applyDesignSystemSidecar(ctx.stage, activeDesignSystem);
      }
      if (activeLayout && ctx.stage) {
        const nfcStr = (v) => (v === undefined || v === null ? '' : String(v).normalize('NFC'));
        const nodesMap = activeLayout.nodes && typeof activeLayout.nodes === 'object' ? activeLayout.nodes : {};
        const stageNodesById = new Map();
        const collectNodes = (node, seen = new WeakSet()) => {
          if (!node || seen.has(node)) return;
          seen.add(node);
          const id1 = nfcStr(node.id);
          const id2 = nfcStr(node.meta?.fremion?.nodeId);
          if (id1 && !stageNodesById.has(id1)) stageNodesById.set(id1, node);
          if (id2 && !stageNodesById.has(id2)) stageNodesById.set(id2, node);
          if (node._planeNodes instanceof Map) {
            for (const pNode of node._planeNodes.values()) collectNodes(pNode, seen);
          }
          if (Array.isArray(node.children)) {
            for (const ch of node.children) collectNodes(ch, seen);
          }
        };
        collectNodes(ctx.stage.root);
        collectNodes(ctx.stage.hud);
        for (const [rawNodeId, rawPatch] of Object.entries(nodesMap)) {
          if (!rawPatch || typeof rawPatch !== 'object' || !rawPatch.camera3d || typeof rawPatch.camera3d !== 'object') {
            continue;
          }
          const nid = nfcStr(rawNodeId).trim();
          const matchedNode = stageNodesById.get(nid) ?? null;
          const nearClip = Number.isFinite(matchedNode?.camera3d?.nearClip) ? matchedNode.camera3d.nearClip : 0.25;
          if (rawPatch.camera3d.zoom !== undefined) {
            const zVal = rawPatch.camera3d.zoom;
            if (typeof zVal !== 'number' || !Number.isFinite(zVal) || zVal <= 0) {
              throw new RangeError(`Sidecar "${nid}".camera3d.zoom must be > 0, got ${zVal}`);
            }
          }
          if (rawPatch.camera3d.distance !== undefined) {
            const dVal = rawPatch.camera3d.distance;
            if (typeof dVal !== 'number' || !Number.isFinite(dVal) || dVal <= nearClip) {
              throw new RangeError(`Sidecar "${nid}".camera3d.distance (${dVal}) must be > nearClip (${nearClip})`);
            }
          }
        }
        const walkAndApply = (node) => {
          if (!node) return;
          const candidates = [nfcStr(node.id), nfcStr(node.meta?.fremion?.nodeId)].filter(Boolean);
          let patch = null;
          for (const key of candidates) {
            if (Object.hasOwn(nodesMap, key)) {
              patch = nodesMap[key];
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
                      throw new RangeError(`Sidecar "${node.id}".camera3d.${cProp} must be a finite number`);
                    }
                    if (cProp === 'zoom' && cVal <= 0) {
                      throw new RangeError(`Sidecar "${node.id}".camera3d.zoom must be > 0, got ${cVal}`);
                    }
                    if (cProp === 'distance' && cVal <= nearClip) {
                      throw new RangeError(`Sidecar "${node.id}".camera3d.distance (${cVal}) must be > nearClip (${nearClip})`);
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
                  }, { priority: -1e9, id: '__fm_sidecar_camera3d' });
                } else if (typeof node.removeUpdater === 'function') {
                  node.removeUpdater('__fm_sidecar_camera3d');
                }
              } else if (typeof node.removeUpdater === 'function') {
                node.removeUpdater('__fm_sidecar_camera3d');
              }
            }
            if (typeof node.invalidateBounds === 'function') {
              node.invalidateBounds();
            }
          }
          if (node._planeNodes instanceof Map) {
            for (const pNode of node._planeNodes.values()) walkAndApply(pNode);
          }
          if (Array.isArray(node.children)) {
            for (const ch of node.children) walkAndApply(ch);
          }
        };
        walkAndApply(ctx.stage.root);
        walkAndApply(ctx.stage.hud);

        const wpMap = activeLayout.waypoints && typeof activeLayout.waypoints === 'object' ? activeLayout.waypoints : {};
        const wpLists = [
          ctx.stage?.meta?.cameraJourney?.waypoints,
          ctx.stage?.meta?.fremionSpatialWorld?.waypoints,
          ctx.stage?.meta?.spatialWorld?.waypoints,
        ];
        for (const list of wpLists) {
          if (!Array.isArray(list)) continue;
          for (const wp of list) {
            if (!wp || !wp.id) continue;
            const wpKey = nfcStr(wp.id);
            if (!Object.hasOwn(wpMap, wpKey)) continue;
            const patch = wpMap[wpKey];
            if (!patch || typeof patch !== 'object') continue;
            if (Number.isFinite(patch.x)) wp.x = patch.x;
            if (Number.isFinite(patch.y)) wp.y = patch.y;
            if (Number.isFinite(patch.zoom) && patch.zoom > 0.05 && patch.zoom <= 10) wp.zoom = patch.zoom;
            if (Number.isFinite(patch.rotation)) wp.rotation = patch.rotation;
          }
        }
        if (ctx.timeline && ctx.stage?.camera && Array.isArray(ctx.timeline.tweens)) {
          const camTweens = ctx.timeline.tweens.filter((tw) => tw.target === ctx.stage.camera);
          camTweens.forEach((tw, idx) => {
            const key = nfcStr(tw.label || `wp_${String(idx + 1).padStart(2, '0')}`);
            const patch = Object.hasOwn(wpMap, key) ? wpMap[key] : null;
            if (!patch) return;
            if (Number.isFinite(patch.x) && tw.props.x !== undefined) tw.props.x = patch.x;
            if (Number.isFinite(patch.y) && tw.props.y !== undefined) tw.props.y = patch.y;
            if (Number.isFinite(patch.zoom) && tw.props.zoom !== undefined) tw.props.zoom = patch.zoom;
            if (Number.isFinite(patch.rotation) && tw.props.rotation !== undefined) tw.props.rotation = patch.rotation;
          });
        }
        ctx.timeline?.bake?.();
      }
      if (activeWorkspace && ctx.stage) {
        workspaceMod.applyWorkspaceSidecar(ctx.stage, activeWorkspace);
      }
      if (activeMotion && ctx.stage) {
        motionMod.applyMotionSidecar(ctx.stage, activeMotion, 0, { sceneFps: targetFps });
      }
      if (activeCamera && ctx.stage) {
        cameraMod.applyCameraSidecarWithSampling(ctx.stage, activeCamera, 0, comp, ctx, {
          afterRestore: () => {
            if (activeMotion && ctx.stage) {
              motionMod.applyMotionSidecar(ctx.stage, activeMotion, 0, { sceneFps: targetFps });
            }
          },
        });
      }

      if (typeof document !== 'undefined' && document.fonts) {
        const preloadTasks = [];
        for (const face of document.fonts) {
          if (!face || face.status === 'loaded') continue;
          const fam = String(face.family || '').replace(/^['"]|['"]$/g, '');
          const isTargetFont =
            /^KaTeX_/i.test(fam) ||
            /^(Be Vietnam Pro|Inter|JetBrains Mono|Newsreader|Playpen Sans)$/i.test(fam);
          if (isTargetFont && typeof face.load === 'function') {
            preloadTasks.push(Promise.resolve(face.load()).catch(() => {}));
          }
        }
        if (preloadTasks.length > 0) {
          await Promise.all(preloadTasks);
        }
        if (document.fonts.ready) {
          await document.fonts.ready;
        }
      }

      await ctx.renderGate.waitForReady({ checkFonts: true, checkMedia: true });

      const canvas = document.getElementById('fm-stage');
      const canvasCtx = canvas.getContext('2d');

      const countLoadedFonts = () => {
        if (typeof document === 'undefined' || !document.fonts) return 0;
        let count = 0;
        for (const face of document.fonts) {
          if (face && face.status === 'loaded') count++;
        }
        return count;
      };

      const countConnectedMathNodes = () => (
        document.getElementById('fm-math-layer')?.children.length ?? 0
      );

      const invalidateStageFontBounds = (stage) => {
        const visited = new WeakSet();
        const walk = (node) => {
          if (!node || visited.has(node)) return;
          visited.add(node);
          if (typeof node.invalidateBounds === 'function') {
            node.invalidateBounds();
          }
          if (node._planeNodes instanceof Map) {
            for (const pNode of node._planeNodes.values()) walk(pNode);
          }
          if (Array.isArray(node.children)) {
            for (const ch of node.children) walk(ch);
          }
        };
        walk(stage?.root);
        walk(stage?.hud);
      };

      const fnIds = new WeakMap();
      let nextFnId = 1;
      const getFnTag = (fn) => {
        let tag = fnIds.get(fn);
        if (!tag) {
          tag = `fn#${nextFnId++}`;
          fnIds.set(fn, tag);
        }
        return tag;
      };

      const serializeScalarOrObj = (val, seen) => {
        if (val === null) return null;
        if (val === undefined) return undefined;
        const t = typeof val;
        if (t === 'number') {
          if (Number.isNaN(val)) return 'NaN';
          if (val === Infinity) return 'Inf';
          if (val === -Infinity) return '-Inf';
          return Object.is(val, -0) ? 0 : val;
        }
        if (t === 'boolean' || t === 'string') return val;
        if (t === 'bigint') return `bi:${val.toString()}`;
        if (t === 'symbol') return `sym:${String(val)}`;
        if (t === 'function') return getFnTag(val);
        if (typeof Element !== 'undefined' && val instanceof Element) return undefined;
        if (typeof val.nodeType === 'number' && typeof val.nodeName === 'string') return undefined;
        if (typeof val.getWorldMatrix === 'function') {
          return ['@node', val.id ?? val.type ?? 'node'];
        }
        if (seen.has(val)) return ['@cycle'];
        if (ArrayBuffer.isView(val) && !(val instanceof DataView)) {
          seen.add(val);
          const arr = Array.from(val);
          seen.delete(val);
          return ['@typed', val.constructor?.name || 'TypedArray', arr];
        }
        if (Array.isArray(val)) {
          seen.add(val);
          const out = new Array(val.length);
          for (let i = 0; i < val.length; i++) {
            out[i] = serializeScalarOrObj(val[i], seen);
            if (out[i] === undefined && val[i] !== undefined) {
              seen.delete(val);
              return null;
            }
          }
          seen.delete(val);
          return out;
        }
        const proto = Object.getPrototypeOf(val);
        if (proto === Object.prototype || proto === null) {
          seen.add(val);
          const keys = Object.keys(val).sort();
          const out = {};
          for (const k of keys) {
            if (k.startsWith('_')) continue;
            const sv = serializeScalarOrObj(val[k], seen);
            if (sv === undefined && val[k] !== undefined && typeof val[k] !== 'function') {
              seen.delete(val);
              return null;
            }
            if (sv !== undefined) out[k] = sv;
          }
          seen.delete(val);
          return out;
        }
        // Unknown non-plain class instance: conservative opt-out
        return undefined;
      };

      const isDynamicNode = (node) => {
        if (!node) return false;
        if (node.isTimeDependent === true) return true;
        const ctorName = node.constructor?.name || node.type || '';
        if (
          ctorName === 'TimelineRuler' ||
          ctorName === 'SubtitleTrack' ||
          ctorName === 'Particles' ||
          ctorName === 'WaveOptics' ||
          ctorName === 'ImpactFrameFX' ||
          ctorName === 'ShutterMotionBlur' ||
          ctorName === 'TracedPath' ||
          ctorName === 'GridWarp' ||
          ctorName === 'MathDerivation' ||
          ctorName === 'ZoomedLens' ||
          ctorName === 'LinearTransformGrid' ||
          ctorName === 'PhysicsWorld2D' ||
          ctorName === 'AgentSim2D' ||
          ctorName === 'AlgoTrace' ||
          ctorName === 'NeuralNetViz' ||
          ctorName === 'LiveHistogram' ||
          ctorName === 'KdePlot' ||
          ctorName === 'StackedAreaSeries' ||
          ctorName === 'SpringRibbon'
        ) {
          return true;
        }
        if (
          (ctorName === 'DecimalNumber' || ctorName === 'Variable' || ctorName === 'Odometer') &&
          (node._valueSignal != null || (node.value != null && typeof node.value === 'object' && typeof node.value.get === 'function'))
        ) {
          return true;
        }
        if (ctorName === 'ArchivalMedia' && node.kenBurns) {
          return true;
        }
        if (ctorName === 'MultiPlaneMedia') {
          if (Array.isArray(node.planes) && node.planes.some((p) => p && (p.kenBurns || (p.driftAmp > 0 && p.driftFreq > 0)))) {
            return true;
          }
          if (node._animateDepthFns && node._animateDepthFns.size > 0) {
            return true;
          }
          if (node._planeNodes && typeof node._planeNodes.values === 'function') {
            for (const pn of node._planeNodes.values()) {
              if (isDynamicNode(pn)) return true;
            }
          }
        }
        if (ctorName === 'SwingSmear' && (node._sampleFn != null || node._angleFn != null || node._rig != null)) {
          return true;
        }
        if (ctorName === 'FeatheredHalo' && node.pulseAmp > 0 && node.pulseFreq > 0) {
          return true;
        }
        if (ctorName === 'VectorField2D') {
          if (node.showParticleRibbons === true) return true;
          if (typeof node.fn === 'function') {
            if (node.fn.length >= 3 || node.fn.length === 0 || String(node.fn).slice(0, 96).includes('=')) {
              return true;
            }
          }
        }
        if (ctorName === 'SystemArchitecture' && Array.isArray(node.packets) && node.packets.length > 0) {
          return true;
        }
        if (Object.hasOwn(node, 'draw') || Object.hasOwn(node, 'render')) {
          return true;
        }
        return false;
      };

      const hasActiveActionAt = (tl, tSec, frameDur) => {
        const ops = tl?._ops;
        if (!Array.isArray(ops)) return false;
        for (const op of ops) {
          if (op?._kind === 'action') {
            if (tSec + 1e-9 >= op.start && tSec <= op.end + frameDur + 1e-9) {
              return true;
            }
          }
        }
        return false;
      };

      const computeStaticStateKey = (frame, dedupGrain = false) => {
        if (typeof comp._evaluate === 'function') return null;
        const cam = ctx.stage?.camera;
        if (!cam) return null;

        let serializedCam;
        const getEffectiveCamPose = (c) => (typeof c?.getEffectivePose === 'function' ? c.getEffectivePose() : c);
        if (cam.isMultiCamera === true && typeof cam.getOrderedViewports === 'function') {
          const orderedVps = cam.getOrderedViewports();
          const vpKeys = [];
          const stW = ctx.stage?.width ?? 1920;
          const stH = ctx.stage?.height ?? 1080;
          for (const vp of orderedVps) {
            if (!vp) continue;
            const vc = vp.camera;
            const eff = vc ? getEffectiveCamPose(vc) : null;
            if (vp.visible !== false) {
              if (!eff || eff.driftAmp > 0 || eff.shakeTrauma > 0) return null;
              if (typeof vc.hasUpdaters === 'function' && vc.hasUpdaters({ activeOnly: true })) return null;
            }
            const rect = typeof vp.resolveRect === 'function' ? vp.resolveRect(stW, stH) : { x: vp.x, y: vp.y, width: vp.width, height: vp.height };
            vpKeys.push({
              id: vp.id,
              rect,
              visible: vp.visible !== false,
              zIndex: vp.zIndex ?? 0,
              bg: vp.bg ?? null,
              borderColor: vp.borderColor ?? null,
              borderWidth: vp.borderWidth ?? 0,
              borderRadius: vp.borderRadius ?? 0,
              label: vp.label ?? '',
              labelColor: vp.labelColor ?? '#A1A1AA',
              labelFontSize: vp.labelFontSize ?? 14,
              includeHud: Boolean(vp.includeHud),
              nodeFilter: typeof vp.nodeFilter === 'function' ? getFnTag(vp.nodeFilter) : null,
              camera: eff ? {
                x: eff.x,
                y: eff.y,
                zoom: eff.zoom,
                rotation: eff.rotation,
                shakeTrauma: eff.shakeTrauma,
                driftAmp: eff.driftAmp,
              } : null,
            });
          }
          serializedCam = { isMultiCamera: true, viewports: vpKeys };
        } else {
          const eff = getEffectiveCamPose(cam);
          if (!eff || eff.driftAmp > 0 || eff.shakeTrauma > 0) return null;
          if (typeof cam.hasUpdaters === 'function' && cam.hasUpdaters({ activeOnly: true })) return null;
          serializedCam = {
            x: eff.x,
            y: eff.y,
            zoom: eff.zoom,
            rotation: eff.rotation,
            shakeTrauma: eff.shakeTrauma,
            driftAmp: eff.driftAmp,
          };
        }

        const tSec = frame / targetFps;
        if (hasActiveActionAt(ctx.timeline, tSec, 1 / targetFps)) return null;

        const seen = new WeakSet();
        const serializeNodeTree = (node, parentVisible, parentOpacity) => {
          const effVisible = parentVisible && node.visible !== false;
          const effOpacity = parentOpacity * Math.max(0, Math.min(1, node.opacity ?? 1));
          if (effVisible && effOpacity > 0.001 && isDynamicNode(node)) {
            return null;
          }

          const props = {};
          const keys = Object.keys(node).sort();
          for (const k of keys) {
            if (k.startsWith('_') || k === 'children' || k === 'parent') continue;
            const rawV = node[k];
            if (typeof rawV === 'function') {
              props[k] = getFnTag(rawV);
              continue;
            }
            if (typeof Element !== 'undefined' && rawV instanceof Element) continue;
            if (rawV && typeof rawV.nodeType === 'number' && typeof rawV.nodeName === 'string') continue;
            const serialized = serializeScalarOrObj(rawV, seen);
            if (serialized === undefined && rawV !== undefined) {
              return null;
            }
            if (serialized !== undefined) {
              props[k] = serialized;
            }
          }

          const serializedChildren = [];
          const children = Array.isArray(node.children) ? node.children : [];
          for (const ch of children) {
            const sc = serializeNodeTree(ch, effVisible, effOpacity);
            if (sc === null) return null;
            serializedChildren.push(sc);
          }
          if (node._planeNodes && typeof node._planeNodes.values === 'function') {
            for (const pn of node._planeNodes.values()) {
              if (!pn || pn.parent) continue;
              const sc = serializeNodeTree(pn, effVisible, effOpacity);
              if (sc === null) return null;
              serializedChildren.push(sc);
            }
          }

          return {
            ctor: node.constructor?.name || 'Node',
            props,
            children: serializedChildren,
          };
        };

        const rootTree = serializeNodeTree(ctx.stage.root, true, 1);
        if (rootTree === null) return null;
        const hudTree = serializeNodeTree(ctx.stage.hud, true, 1);
        if (hudTree === null) return null;

        const stageState = {
          bg: ctx.stage.bg,
          radialGlow: ctx.stage.radialGlow,
          vignette: ctx.stage.vignette,
          grainOpacity: ctx.stage.grainOpacity,
          seed: ctx.stage.seed,
          ...(dedupGrain
            ? {
                grainBucket: (ctx.stage.grainOpacity > 0 && ctx.stage.grainFps > 0)
                  ? quantizeFrame(frame, targetFps, ctx.stage.grainFps, ctx.stage.grainPhase ?? 0)
                  : 0,
              }
            : {}),
          cam: serializedCam,
          root: rootTree,
          hud: hudTree,
        };
        return JSON.stringify(stageState);
      };

      let lastStaticStateKey = null;
      let hasRenderedAtLeastOnce = false;

      window.__fremionRenderFrame = async (frame, renderOpts = {}) => {
        const useDedup = Boolean(renderOpts && renderOpts.dedup);
        const dedupGrain = Boolean(renderOpts && renderOpts.dedupGrain === true);
        const forceRender = Boolean(renderOpts && renderOpts.forceRender);
        const skipRaf = Boolean(renderOpts && renderOpts.skipRaf === true);
        if (forceRender) {
          lastStaticStateKey = null;
        }

        const loadedBefore = countLoadedFonts();
        const connectedBefore = countConnectedMathNodes();

        comp.evaluate(frame, ctx);
        if (activeMotion && ctx.stage) {
          motionMod.applyMotionSidecar(ctx.stage, activeMotion, frame, { sceneFps: targetFps });
        }
        if (activeCamera && ctx.stage) {
          cameraMod.applyCameraSidecarWithSampling(ctx.stage, activeCamera, frame, comp, ctx, {
            afterRestore: () => {
              if (activeMotion && ctx.stage) {
                motionMod.applyMotionSidecar(ctx.stage, activeMotion, frame, { sceneFps: targetFps });
              }
            },
          });
        }

        let stateKey = null;
        if (useDedup) {
          stateKey = computeStaticStateKey(frame, dedupGrain);
          if (
            !forceRender &&
            hasRenderedAtLeastOnce &&
            stateKey !== null &&
            stateKey === lastStaticStateKey
          ) {
            return { frame, staticHit: true };
          }
        }

        ctx.stage.renderFrame(canvasCtx, frame / targetFps, { frame });

        if (mathLayer && (connectedBefore > 0 || mathLayer.children.length > 0)) {
          void mathLayer.offsetHeight;
        }
        if (!skipRaf) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }

        let waitedForFonts = false;
        if (typeof document !== 'undefined' && document.fonts) {
          for (let iter = 0; iter < 5; iter++) {
            const loadingFaces = [];
            if (document.fonts.status === 'loading') {
              for (const face of document.fonts) {
                if (face && face.status === 'loading') {
                  loadingFaces.push(Promise.resolve(face.loaded).catch(() => {}));
                }
              }
            }
            if (document.fonts.status !== 'loading' && loadingFaces.length === 0) {
              break;
            }
            waitedForFonts = true;
            if (loadingFaces.length > 0) {
              await Promise.all(loadingFaces);
            }
            if (document.fonts.ready) {
              await document.fonts.ready;
            }
            if (!skipRaf) {
              await new Promise((resolve) => requestAnimationFrame(resolve));
            }
          }
        }

        if (
          waitedForFonts ||
          countLoadedFonts() !== loadedBefore ||
          countConnectedMathNodes() !== connectedBefore
        ) {
          invalidateStageFontBounds(ctx.stage);
          comp.evaluate(frame, ctx);
          if (activeMotion && ctx.stage) {
            motionMod.applyMotionSidecar(ctx.stage, activeMotion, frame, { sceneFps: targetFps });
          }
          if (activeCamera && ctx.stage) {
            cameraMod.applyCameraSidecarWithSampling(ctx.stage, activeCamera, frame, comp, ctx, {
              afterRestore: () => {
                if (activeMotion && ctx.stage) {
                  motionMod.applyMotionSidecar(ctx.stage, activeMotion, frame, { sceneFps: targetFps });
                }
              },
            });
          }
          ctx.stage.renderFrame(canvasCtx, frame / targetFps, { frame });
          if (mathLayer && mathLayer.children.length > 0) void mathLayer.offsetHeight;
          if (!skipRaf) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
          if (useDedup) {
            stateKey = computeStaticStateKey(frame, dedupGrain);
          }
        }

        hasRenderedAtLeastOnce = true;
        lastStaticStateKey = useDedup ? stateKey : null;
        return { frame, staticHit: false };
      };
    },
    props ?? {},
    sceneDef.width,
    sceneDef.height,
    sceneDef.fps,
    sceneDef.durationInFrames,
    sceneDef.defaultProps ?? {},
    sceneDef.id,
    layoutSidecar ?? null,
    timingsSidecar ?? null,
    contentSidecar ?? null,
    contentSvgXmlBySrc ?? null,
    workspaceSidecar ?? null,
    designSystemSidecar ?? null,
    cameraSidecar ?? null,
    motionSidecar ?? null,
  );
}

function assertNoPageExceptions(cdp, stageLabel) {
  const exceptions = cdp.getConsoleEvents().filter((e) => e.kind === 'exception');
  if (exceptions.length > 0) {
    throw new Error(
      `Uncaught browser exception(s) during ${stageLabel}: ${exceptions.map((e) => e.text).join('; ')}`,
    );
  }
}

export async function closeSceneHarnessResources(cdp, harnessServer, primaryError = null) {
  let closeError = null;
  try {
    if (cdp) {
      try {
        await cdp.close();
      } catch (closeErr) {
        if (primaryError) {
          console.warn(`[headless-renderer] Chrome close warning: ${closeErr.message}`);
        } else {
          closeError = closeErr;
        }
      }
    }
  } finally {
    if (harnessServer) {
      try {
        await harnessServer.close();
      } catch (serverCloseErr) {
        if (primaryError || closeError) {
          console.warn(`[headless-renderer] Harness server close warning: ${serverCloseErr.message}`);
        } else {
          closeError = serverCloseErr;
        }
      }
    }
  }
  if (closeError) {
    throw closeError;
  }
}

function throwIfRenderAborted(signal) {
  if (signal?.aborted) {
    const err = signal.reason instanceof Error
      ? signal.reason
      : new Error('Cancelled by user');
    if (err.name !== 'AbortError') err.name = 'AbortError';
    if (!Number.isInteger(err.statusCode)) err.statusCode = 499;
    throw err;
  }
}

async function withSceneCdpHarness(sceneDef, opts, fn) {
  let harnessServer = null;
  let cdp = null;
  let primaryError = null;
  const pendingCloses = [];
  const signal = opts.signal || null;

  const closeCurrent = (err = null) => {
    const c = cdp;
    const h = harnessServer;
    cdp = null;
    harnessServer = null;
    if (!c && !h) return Promise.resolve();
    const p = closeSceneHarnessResources(c, h, err);
    pendingCloses.push(p);
    return p;
  };

  const onAbort = () => {
    const abortErr = signal?.reason instanceof Error ? signal.reason : new Error('Cancelled by user');
    closeCurrent(abortErr).catch(() => {});
  };

  try {
    throwIfRenderAborted(signal);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    harnessServer = await startRenderHarnessServer({
      sceneDef,
      rawSource: opts.rawSource,
      repoRoot: opts.repoRoot ?? REPO_ROOT,
    });
    throwIfRenderAborted(signal);

    const commandTimeoutMs = opts.commandTimeoutMs ?? opts.cdpTimeoutMs ?? DEFAULT_CDP_COMMAND_TIMEOUT_MS;
    const proxyDims = computeProxyDimensions(sceneDef.width, sceneDef.height, opts.proxy ?? 1);
    cdp = await launchCdpBrowser({
      width: sceneDef.width,
      height: sceneDef.height,
      deviceScaleFactor: proxyDims.deviceScaleFactor,
      chromePath: opts.chromePath ?? null,
      launchTimeoutMs: opts.launchTimeoutMs,
      commandTimeoutMs,
      slotWaitTimeoutMs: opts.slotWaitTimeoutMs,
      disableGpu: opts.disableGpu,
      workspacePrefix: opts.workspacePrefix || 'fremion-render-',
    });
    throwIfRenderAborted(signal);

    await cdp.navigate(`${harnessServer.baseUrl}/__render_harness.html`, {
      timeoutMs: commandTimeoutMs,
    });
    throwIfRenderAborted(signal);
    await initializeHarnessInPage(cdp, {
      sceneDef,
      props: opts.props ?? sceneDef.props,
      layoutSidecar: opts.layoutSidecar ?? null,
      timingsSidecar: opts.timingsSidecar ?? null,
      contentSidecar: opts.contentSidecar ?? null,
      workspaceSidecar: opts.workspaceSidecar ?? null,
      designSystemSidecar: opts.designSystemSidecar ?? null,
      cameraSidecar: opts.cameraSidecar ?? null,
      motionSidecar: opts.motionSidecar ?? null,
      contentSvgXmlBySrc: opts.contentSvgXmlBySrc ?? null,
    });
    assertNoPageExceptions(cdp, 'scene setup');
    throwIfRenderAborted(signal);

    return await fn(cdp);
  } catch (err) {
    if (signal?.aborted) {
      try {
        throwIfRenderAborted(signal);
      } catch (abortErr) {
        primaryError = abortErr;
        throw abortErr;
      }
    }
    primaryError = err;
    throw err;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    const finalClose = closeCurrent(primaryError);
    if (primaryError) {
      await Promise.allSettled([...pendingCloses, finalClose]);
    } else {
      await Promise.all([...pendingCloses, finalClose]);
    }
  }
}

async function mixSceneAudioToWav(sceneDef, props, mixWavPath, range = null, audioOpts = {}) {
  const timeline = new Timeline({
    fps: sceneDef.fps,
    duration: sceneDef.durationInFrames / sceneDef.fps,
  });
  const audioBridge = createTimelineAudioBridge(timeline);
  const comp = new Composition(sceneDef);
  const ctx = await comp.setup(props || {}, {
    timeline,
    audio: audioBridge,
  });
  applySidecarsToScene(ctx.stage, ctx.timeline, {
    layout: audioOpts.layout ?? null,
    timings: audioOpts.timings ?? null,
    content: audioOpts.content ?? null,
    contentSvgXmlBySrc: audioOpts.contentSvgXmlBySrc ?? {},
  });
  comp.evaluate(0, ctx);

  const sampleBank = new FallbackSampleBank({
    sampleRate: 48000,
    baseDir: sceneDef.sceneDir,
    fallbackDirs: [REPO_ROOT, path.join(REPO_ROOT, 'assets', 'sfx')],
  });
  const peakSafe = audioOpts.peakSafe ?? true;
  const mixer = new OfflineMixer({
    sampleRate: 48000,
    sampleBank,
    peakSafe,
  });

  const durationSec = sceneDef.durationInFrames / sceneDef.fps;
  const mixOpts = {
    durationSec,
    mastering: audioOpts.mastering ?? false,
    peakSafe,
  };
  if (audioOpts.reverb !== null && audioOpts.reverb !== undefined) {
    mixOpts.reverb = audioOpts.reverb;
  }
  const mixed = await mixer.mix(timeline, mixOpts);

  let left = mixed.left;
  let right = mixed.right;
  if (range && (range.start > 0 || range.end < sceneDef.durationInFrames - 1)) {
    const startSample = Math.max(0, Math.round((range.start / sceneDef.fps) * 48000));
    const rangeFrames = range.end - range.start + 1;
    const targetSamples = Math.max(1, Math.round((rangeFrames / sceneDef.fps) * 48000));
    const slicedL = new Float32Array(targetSamples);
    const slicedR = new Float32Array(targetSamples);
    const copyLen = Math.min(targetSamples, Math.max(0, left.length - startSample));
    if (copyLen > 0) {
      slicedL.set(left.subarray(startSample, startSample + copyLen));
      slicedR.set(right.subarray(startSample, startSample + copyLen));
    }
    left = slicedL;
    right = slicedR;
  }

  const wavBytes = encodeWav(
    { left, right, sampleRate: 48000 },
    { sampleRate: 48000, applyLimiter: false },
  );
  await fs.writeFile(mixWavPath, wavBytes);
  return { mixWavPath, loudness: mixed.loudness ?? null };
}

/**
 * Capture a specific list of integer frames as PNG Buffers via Headless Chrome CDP.
 */
export async function captureSceneFrames(scenePath, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const signal = options.signal || null;
  throwIfRenderAborted(signal);
  const sceneDef = options._sceneDef
    ?? (await loadSceneDefinition(scenePath, {
      width: options.width,
      height: options.height,
      fps: options.fps,
      props: options.props,
    }));
  throwIfRenderAborted(signal);

  const frames = options.frames === undefined ? [0] : options.frames;
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new RangeError('captureSceneFrames requires a non-empty array of frame indices');
  }
  for (const f of frames) {
    if (!Number.isInteger(f) || f < 0 || f >= sceneDef.durationInFrames) {
      throw new RangeError(
        `Frame index ${f} is out of bounds [0, ${sceneDef.durationInFrames - 1}]`,
      );
    }
  }

  const resolvedSidecars = await resolveSceneSidecars(sceneDef.scenePath, {
    layout: options.layoutSidecar !== undefined ? options.layoutSidecar : options.layout,
    layoutPath: options.layoutPath,
    timings: options.timingsSidecar !== undefined ? options.timingsSidecar : options.timings,
    timingsPath: options.timingsPath,
    content: options.contentSidecar !== undefined ? options.contentSidecar : options.content,
    contentPath: options.contentPath,
    workspace: options.workspaceSidecar !== undefined ? options.workspaceSidecar : options.workspace,
    workspacePath: options.workspacePath,
    designSystem: options.designSystemSidecar !== undefined ? options.designSystemSidecar : options.designSystem,
    designSystemPath: options.designSystemPath,
    camera: options.cameraSidecar !== undefined ? options.cameraSidecar : options.camera,
    cameraPath: options.cameraPath,
    motion: options.motionSidecar !== undefined ? options.motionSidecar : options.motion,
    motionPath: options.motionPath,
    deferNearClip: true,
    repoRoot: options.repoRoot ?? REPO_ROOT,
  });
  const sidecars = {
    layout: resolvedSidecars.layout,
    timings: resolvedSidecars.timings,
    content: resolvedSidecars.content,
    workspace: resolvedSidecars.workspace,
    designSystem: resolvedSidecars.designSystem,
    camera: resolvedSidecars.camera,
    motion: resolvedSidecars.motion,
    contentSvgXmlBySrc: options.contentSvgXmlBySrc ?? resolvedSidecars.contentSvgXmlBySrc ?? {},
  };

  const rawCdpTimeoutMs = options.cdpTimeoutMs !== undefined
    ? options.cdpTimeoutMs
    : options.commandTimeoutMs;
  const cdpTimeoutMs = validateCdpTimeoutMs(rawCdpTimeoutMs, 'cdpTimeoutMs');

  return withSceneCdpHarness(
    sceneDef,
    {
      ...options,
      commandTimeoutMs: cdpTimeoutMs,
      layoutSidecar: sidecars.layout,
      timingsSidecar: sidecars.timings,
      contentSidecar: sidecars.content,
      workspaceSidecar: sidecars.workspace,
      designSystemSidecar: sidecars.designSystem,
      cameraSidecar: sidecars.camera,
      motionSidecar: sidecars.motion,
      contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc,
    },
    async (cdp) => {
    const captured = [];
    for (const frame of frames) {
      throwIfRenderAborted(signal);
      await cdp.evaluate((f) => window.__fremionRenderFrame(f), frame);
      throwIfRenderAborted(signal);
      assertNoPageExceptions(cdp, `frame ${frame}`);
      const buffer = await cdp.captureScreenshot({ optimizeForSpeed: true });
      throwIfRenderAborted(signal);
      captured.push({ frame, buffer });
    }
    return captured;
  });
}

/**
 * Render a single deterministic frame to PNG atomically, validating bounds before any I/O.
 */
export async function renderSceneThumbnail(scenePath, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const signal = options.signal || null;
  if (!options.outPath || typeof options.outPath !== 'string' || !options.outPath.trim()) {
    throw new TypeError('renderSceneThumbnail requires a non-empty string outPath');
  }
  throwIfRenderAborted(signal);

  const sceneDef = await loadSceneDefinition(scenePath, {
    width: options.width,
    height: options.height,
    fps: options.fps,
    props: options.props,
  });
  throwIfRenderAborted(signal);

  const frame = options.frame === undefined ? 0 : options.frame;
  if (!Number.isInteger(frame) || frame < 0 || frame >= sceneDef.durationInFrames) {
    throw new RangeError(
      `Thumbnail frame ${frame} is out of bounds [0, ${sceneDef.durationInFrames - 1}]`,
    );
  }

  const resolvedOutPath = path.resolve(options.outPath);
  const [{ buffer }] = await captureSceneFrames(sceneDef.scenePath, {
    ...options,
    signal,
    _sceneDef: sceneDef,
    frames: [frame],
  });
  throwIfRenderAborted(signal);

  const outDir = path.dirname(resolvedOutPath);
  await fs.mkdir(outDir, { recursive: true });
  const tmpOutPath = path.join(
    outDir,
    `.${path.basename(resolvedOutPath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp.png`,
  );

  try {
    throwIfRenderAborted(signal);
    await fs.writeFile(tmpOutPath, buffer);
    throwIfRenderAborted(signal);
    await renameWithRetry(tmpOutPath, resolvedOutPath);
  } catch (err) {
    await fs.rm(tmpOutPath, { force: true }).catch(() => {});
    throw err;
  }

  return {
    outPath: resolvedOutPath,
    frame,
    width: sceneDef.width,
    height: sceneDef.height,
    bytes: buffer.byteLength,
  };
}

export function validateRenderOptions(opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  if (!options.outPath || typeof options.outPath !== 'string' || !options.outPath.trim()) {
    throw new TypeError('renderSceneToMp4 requires a non-empty string outPath');
  }

  const crf = options.crf ?? 18;
  const preset = options.preset ?? 'fast';
  if (typeof crf !== 'number' || !Number.isFinite(crf) || crf < 0 || crf > 51) {
    throw new RangeError(`Invalid crf=${crf}: expected finite number in [0, 51]`);
  }
  if (!preset || typeof preset !== 'string') {
    throw new TypeError(`Invalid preset=${preset}: expected non-empty string`);
  }

  const imageFormat = options.imageFormat ?? 'jpeg';
  validateImageFormat(imageFormat);

  if (imageFormat === 'png' && options.jpegQuality !== undefined) {
    throw new RangeError('jpegQuality is only valid when imageFormat is "jpeg"');
  }

  const jpegQuality = options.jpegQuality ?? 94;
  if (imageFormat === 'jpeg') {
    if (!Number.isInteger(jpegQuality) || jpegQuality < 1 || jpegQuality > 100) {
      throw new RangeError(`Invalid jpegQuality=${jpegQuality}: expected integer in [1, 100]`);
    }
  }

  const dedupStaticFrames = options.dedupStaticFrames ?? true;
  if (typeof dedupStaticFrames !== 'boolean') {
    throw new TypeError(`Invalid dedupStaticFrames: expected boolean`);
  }

  const dedupGrain = options.dedupGrain ?? false;
  if (typeof dedupGrain !== 'boolean') {
    throw new TypeError(`Invalid dedupGrain: expected boolean`);
  }

  const chunks = options.chunks ?? false;
  if (typeof chunks !== 'boolean') {
    throw new TypeError(`Invalid chunks: expected boolean`);
  }

  const chunkFrames = options.chunkFrames ?? 180;
  if (!Number.isInteger(chunkFrames) || chunkFrames < 1) {
    throw new RangeError(`Invalid chunkFrames=${chunkFrames}: expected positive integer`);
  }

  const resume = options.resume ?? false;
  if (typeof resume !== 'boolean') {
    throw new TypeError(`Invalid resume: expected boolean`);
  }

  const cacheDir = options.cacheDir ?? '.fremion-cache';
  if (typeof cacheDir !== 'string' || !cacheDir.trim()) {
    throw new TypeError('Invalid cacheDir: expected non-empty string');
  }

  const maxSlots = CHROME_SLOT_PORTS.length;
  const concurrency = options.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > maxSlots) {
    throw new RangeError(
      `Invalid concurrency=${concurrency}: expected integer in [1, ${maxSlots}]`,
    );
  }

  let mastering = false;
  if (options.mastering !== undefined && options.mastering !== false && options.mastering !== null) {
    if (options.mastering === true) {
      mastering = {};
    } else if (typeof options.mastering === 'object' && !Array.isArray(options.mastering)) {
      if (
        options.mastering.targetLufs !== undefined &&
        (!Number.isFinite(options.mastering.targetLufs) ||
          options.mastering.targetLufs > 0 ||
          options.mastering.targetLufs <= -70)
      ) {
        throw new RangeError(
          `Invalid mastering.targetLufs=${options.mastering.targetLufs}: expected finite number in (-70, 0]`,
        );
      }
      if (
        options.mastering.truePeakDb !== undefined &&
        (!Number.isFinite(options.mastering.truePeakDb) ||
          options.mastering.truePeakDb > 0 ||
          options.mastering.truePeakDb < -30)
      ) {
        throw new RangeError(
          `Invalid mastering.truePeakDb=${options.mastering.truePeakDb}: expected finite number in [-30, 0]`,
        );
      }
      mastering = { ...options.mastering };
    } else {
      throw new TypeError('Invalid mastering: expected boolean or { targetLufs, truePeakDb } object');
    }
  }

  let reverb = null;
  if (options.reverb !== undefined && options.reverb !== null) {
    if (typeof options.reverb === 'string') {
      const rp = options.reverb.trim();
      if (!REVERB_PRESETS.includes(rp)) {
        throw new RangeError(
          `Invalid reverb preset "${options.reverb}": expected one of ${REVERB_PRESETS.join(', ')}`,
        );
      }
      reverb = { preset: rp };
    } else if (typeof options.reverb === 'object' && !Array.isArray(options.reverb)) {
      const rp = options.reverb.preset ?? 'room';
      if (typeof rp !== 'string' || !REVERB_PRESETS.includes(rp)) {
        throw new RangeError(
          `Invalid reverb preset "${rp}": expected one of ${REVERB_PRESETS.join(', ')}`,
        );
      }
      reverb = { ...options.reverb, preset: rp };
    } else {
      throw new TypeError('Invalid reverb: expected preset string or configuration object');
    }
  }

  const proxy = validateProxyScale(options.proxy);

  const rawBeginFrame = options.beginFrame === undefined ? 'auto' : options.beginFrame;
  if (rawBeginFrame !== 'auto' && typeof rawBeginFrame !== 'boolean') {
    throw new RangeError(`Invalid beginFrame="${rawBeginFrame}": expected 'auto', true, or false`);
  }
  const beginFrame = rawBeginFrame;

  const rawRecycleEvery = options.recycleEvery;
  const parsedRecycleEvery = rawRecycleEvery === undefined ? (chunks ? 8 : 0) : rawRecycleEvery;
  if (typeof parsedRecycleEvery !== 'number' || !Number.isInteger(parsedRecycleEvery) || parsedRecycleEvery < 0) {
    throw new RangeError(`Invalid recycleEvery=${parsedRecycleEvery}: expected non-negative integer`);
  }
  const recycleEvery = parsedRecycleEvery === 0 ? 0 : parsedRecycleEvery;

  const rawCdpTimeoutMs = options.cdpTimeoutMs !== undefined
    ? options.cdpTimeoutMs
    : options.commandTimeoutMs;
  const cdpTimeoutMs = validateCdpTimeoutMs(rawCdpTimeoutMs, 'cdpTimeoutMs');

  const peakSafe = options.peakSafe === undefined ? true : options.peakSafe;
  if (typeof peakSafe !== 'boolean') {
    throw new TypeError(`Invalid peakSafe: expected boolean`);
  }

  const hasRange = options.range !== undefined && options.range !== null;
  const hasStartFrame = options.startFrame !== undefined && options.startFrame !== null;
  const hasEndFrame = options.endFrame !== undefined && options.endFrame !== null;
  const hasSection = options.section !== undefined && options.section !== null;

  if (hasSection && (hasRange || hasStartFrame || hasEndFrame)) {
    throw new RangeError('Cannot combine "section" with "range", "startFrame", or "endFrame"');
  }
  if (hasRange && (hasStartFrame || hasEndFrame)) {
    throw new RangeError('Cannot combine "range" with "startFrame" or "endFrame"');
  }

  let startFrame = undefined;
  if (hasStartFrame) {
    if (typeof options.startFrame !== 'number' || !Number.isInteger(options.startFrame) || options.startFrame < 0) {
      throw new RangeError(`Invalid startFrame=${options.startFrame}: expected integer >= 0`);
    }
    startFrame = options.startFrame;
  }

  let endFrame = undefined;
  if (hasEndFrame) {
    if (typeof options.endFrame !== 'number' || !Number.isInteger(options.endFrame) || options.endFrame < 0) {
      throw new RangeError(`Invalid endFrame=${options.endFrame}: expected integer >= 0`);
    }
    endFrame = options.endFrame;
  }

  if (startFrame !== undefined && endFrame !== undefined && startFrame > endFrame) {
    throw new RangeError(`Invalid frame bounds: startFrame (${startFrame}) cannot exceed endFrame (${endFrame})`);
  }

  let section = undefined;
  if (hasSection) {
    if (typeof options.section === 'number') {
      if (!Number.isInteger(options.section) || options.section < 0) {
        throw new RangeError(`Invalid section=${options.section}: expected non-negative integer index or section name`);
      }
      section = options.section;
    } else if (typeof options.section === 'string') {
      const trimmed = options.section.normalize('NFC').trim();
      if (!trimmed) {
        throw new RangeError('Invalid section: expected non-empty section name or 0-based index');
      }
      section = trimmed;
    } else {
      throw new TypeError(`Invalid section: expected string name or integer index, got ${typeof options.section}`);
    }
  }

  return {
    options,
    crf,
    preset,
    imageFormat,
    jpegQuality,
    dedupStaticFrames,
    dedupGrain,
    chunks,
    chunkFrames,
    resume,
    cacheDir,
    concurrency,
    mastering,
    reverb,
    proxy,
    beginFrame,
    recycleEvery,
    cdpTimeoutMs,
    peakSafe,
    startFrame,
    endFrame,
    section,
  };
}

export { validateRenderOptions as parseRenderOptions };

function parseRenderRange(rawRange, totalSceneFrames) {
  if (rawRange === null || rawRange === undefined) {
    return { start: 0, end: totalSceneFrames - 1 };
  }
  if (typeof rawRange !== 'object' || Array.isArray(rawRange)) {
    throw new TypeError('range must be an object { start, end }');
  }
  const { start, end } = rawRange;
  if (!Number.isInteger(start) || start < 0) {
    throw new RangeError(`Invalid range.start=${start}: expected integer >= 0`);
  }
  if (!Number.isInteger(end) || end < start || end >= totalSceneFrames) {
    throw new RangeError(
      `Invalid range.end=${end}: expected integer in [${start}, ${totalSceneFrames - 1}]`,
    );
  }
  return { start, end };
}

export function resolveRenderRangeAndSection(sceneDef, { range, startFrame, endFrame, section } = {}) {
  const totalSceneFrames = sceneDef?.durationInFrames;
  if (!Number.isInteger(totalSceneFrames) || totalSceneFrames < 1) {
    throw new RangeError(`Invalid scene durationInFrames=${totalSceneFrames}`);
  }

  const hasRange = range !== undefined && range !== null;
  const hasStart = startFrame !== undefined && startFrame !== null;
  const hasEnd = endFrame !== undefined && endFrame !== null;
  const hasSection = section !== undefined && section !== null;

  if (hasSection && (hasRange || hasStart || hasEnd)) {
    throw new RangeError('Cannot combine "section" with "range", "startFrame", or "endFrame"');
  }
  if (hasRange && (hasStart || hasEnd)) {
    throw new RangeError('Cannot combine "range" with "startFrame" or "endFrame"');
  }

  if (hasSection) {
    const resolvedSec = resolveSceneSection(sceneDef.sections, section);
    const resolvedRange = parseRenderRange(
      { start: resolvedSec.startFrame, end: resolvedSec.endFrame },
      totalSceneFrames,
    );
    return { range: resolvedRange, section: resolvedSec };
  }

  if (hasStart || hasEnd) {
    const s = hasStart ? startFrame : 0;
    const e = hasEnd ? endFrame : totalSceneFrames - 1;
    if (!Number.isInteger(s) || s < 0 || s >= totalSceneFrames) {
      throw new RangeError(`Invalid startFrame=${s}: expected integer in [0, ${totalSceneFrames - 1}]`);
    }
    if (!Number.isInteger(e) || e < s || e >= totalSceneFrames) {
      throw new RangeError(`Invalid endFrame=${e}: expected integer in [${s}, ${totalSceneFrames - 1}]`);
    }
    return { range: { start: s, end: e }, section: null };
  }

  return { range: parseRenderRange(range, totalSceneFrames), section: null };
}

const CACHE_ASSET_EXTS = new Set([
  '.woff2', '.woff', '.ttf', '.otf', '.css',
  '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.geojson', '.topojson', '.json', '.srt', '.vtt', '.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac',
]);

function parseJsTemplateToken(source, startIdx) {
  let i = startIdx + 1;
  let value = '';
  let hasInterpolation = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '`') {
      return { endIdx: i + 1, value, closed: true, hasInterpolation };
    }
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === 'n') value += '\n';
      else if (next === 'r') value += '\r';
      else if (next === 't') value += '\t';
      else if (next === 'b') value += '\b';
      else if (next === 'f') value += '\f';
      else if (next === '0') value += '\0';
      else value += next;
      i += 2;
      continue;
    }
    if (ch === '$' && source[i + 1] === '{') {
      hasInterpolation = true;
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        const ic = source[i];
        if (ic === '{') depth += 1;
        else if (ic === '}') depth -= 1;
        else if (ic === '"' || ic === "'") {
          const strTok = parseJsStringToken(source, i);
          i = strTok.endIdx;
          continue;
        } else if (ic === '`') {
          const nested = parseJsTemplateToken(source, i);
          i = nested.endIdx;
          continue;
        } else if (ic === '/' && source[i + 1] === '/') {
          const nl = source.indexOf('\n', i);
          i = nl === -1 ? source.length : nl + 1;
          continue;
        } else if (ic === '/' && source[i + 1] === '*') {
          const end = source.indexOf('*/', i + 2);
          i = end === -1 ? source.length : end + 2;
          continue;
        }
        i += 1;
      }
      continue;
    }
    value += ch;
    i += 1;
  }
  return { endIdx: i, value, closed: false, hasInterpolation };
}

function collectModuleAssetAndSrcRefs(source, fileDir, { repoRoot, sceneDir, iconAssetMap = null }) {
  const raw = String(source ?? '');
  const srcRoot = path.join(repoRoot, 'src');
  const assetsRoot = path.join(repoRoot, 'assets');
  const jsDeps = [];
  const assetCandidates = [];

  const handleStringVal = (val, nonCommentTail) => {
    if (!val || typeof val !== 'string' || val.includes('\n') || val.includes('\r')) return;
    const { base } = splitUrlSuffix(val.trim());
    if (!base) return;
    const ext = path.extname(base).toLowerCase();

    if (/^\/src\//i.test(base) && isEsmSpecifierContext(nonCommentTail)) {
      const candidate = resolveSafeChildPath(srcRoot, base.slice('/src/'.length));
      if (candidate) jsDeps.push(candidate);
      return;
    }

    if (/^file:\/\/\//i.test(base)) {
      try {
        const fsPath = fileURLToPath(base);
        if (isPathInside(assetsRoot, fsPath) || (sceneDir && isPathInside(sceneDir, fsPath))) {
          assetCandidates.push(fsPath);
        }
      } catch {
        // ignore invalid file URL
      }
      return;
    }

    if (/^\/?assets\//i.test(base)) {
      const relAsset = base.replace(/^\/?assets\//i, '');
      const repoCandidate = resolveSafeChildPath(assetsRoot, relAsset);
      if (repoCandidate) assetCandidates.push(repoCandidate);
      if (sceneDir) {
        const sceneAssetCandidate = resolveSafeChildPath(sceneDir, base.replace(/^\/+/, ''));
        if (sceneAssetCandidate) assetCandidates.push(sceneAssetCandidate);
      }
      return;
    }

    if (base.startsWith('./') || base.startsWith('../')) {
      const resolved = path.resolve(fileDir, base);
      if (isPathInside(assetsRoot, resolved) || (sceneDir && isPathInside(sceneDir, resolved))) {
        if (CACHE_ASSET_EXTS.has(ext) || isPathInside(assetsRoot, resolved)) {
          assetCandidates.push(resolved);
        }
      }
      return;
    }

    if (sceneDir && CACHE_ASSET_EXTS.has(ext) && !/^[a-zA-Z]+:\/\//.test(base) && !path.isAbsolute(base)) {
      const candidate = resolveSafeChildPath(sceneDir, base);
      if (candidate) assetCandidates.push(candidate);
      return;
    }

    if (!ext && !/^[a-zA-Z]+:\/\//.test(base) && !path.isAbsolute(base)) {
      const nfcBase = base.normalize('NFC');
      if (iconAssetMap && iconAssetMap.has(nfcBase)) {
        assetCandidates.push(iconAssetMap.get(nfcBase));
        return;
      }
      if (/^(?:icon\/)?[a-z0-9][a-z0-9_-]{0,80}$/i.test(nfcBase)) {
        const bareIcon = nfcBase.replace(/^icon\//i, '');
        const iconCandidate = resolveSafeChildPath(path.join(assetsRoot, 'icons'), `${bareIcon}.svg`);
        if (iconCandidate) assetCandidates.push(iconCandidate);
      }
    }
  };

  let nonCommentTail = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '/' && raw[i + 1] === '/') {
      const nl = raw.indexOf('\n', i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      const end = raw.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const tok = parseJsStringToken(raw, i);
      if (tok.closed) {
        handleStringVal(tok.value, nonCommentTail);
      }
      nonCommentTail = (nonCommentTail + raw.slice(i, tok.endIdx)).slice(-512);
      i = tok.endIdx;
      continue;
    }
    if (ch === '`') {
      const tok = parseJsTemplateToken(raw, i);
      if (tok.closed && !tok.hasInterpolation) {
        handleStringVal(tok.value, nonCommentTail);
      }
      nonCommentTail = (nonCommentTail + raw.slice(i, tok.endIdx)).slice(-512);
      i = tok.endIdx;
      continue;
    }
    nonCommentTail = (nonCommentTail + ch).slice(-512);
    i += 1;
  }

  return { jsDeps, assetCandidates };
}

export async function computeSceneCacheKey(sceneDef, params, props, opts = {}) {
  const repoRoot = opts?.repoRoot ? path.resolve(opts.repoRoot) : REPO_ROOT;
  const assetsRoot = path.join(repoRoot, 'assets');
  const sceneDir = sceneDef.sceneDir || path.dirname(path.resolve(sceneDef.scenePath));

  const proxy = validateProxyScale(params?.proxy);
  const proxyDims = computeProxyDimensions(sceneDef.width, sceneDef.height, proxy);

  const sidecars = await resolveSceneSidecars(sceneDef.scenePath, {
    layout: params?.layout ?? opts?.layout,
    layoutPath: params?.layoutPath ?? opts?.layoutPath,
    timings: params?.timings ?? opts?.timings,
    timingsPath: params?.timingsPath ?? opts?.timingsPath,
    content: params?.content ?? opts?.content,
    contentPath: params?.contentPath ?? opts?.contentPath,
    workspace: params?.workspace ?? opts?.workspace,
    workspacePath: params?.workspacePath ?? opts?.workspacePath,
    designSystem: params?.designSystem ?? opts?.designSystem,
    designSystemPath: params?.designSystemPath ?? opts?.designSystemPath,
    camera: params?.camera ?? opts?.camera,
    cameraPath: params?.cameraPath ?? opts?.cameraPath,
    motion: params?.motion ?? opts?.motion,
    motionPath: params?.motionPath ?? opts?.motionPath,
    deferNearClip: true,
    repoRoot,
  });

  const hash = crypto.createHash('sha256');
  hash.update(
    JSON.stringify({
      engineVersion: 'w5-m5',
      scenePath: path.resolve(sceneDef.scenePath),
      id: sceneDef.id,
      width: sceneDef.width,
      height: sceneDef.height,
      outputWidth: proxyDims.width,
      outputHeight: proxyDims.height,
      proxy,
      fps: sceneDef.fps,
      durationInFrames: sceneDef.durationInFrames,
      crf: params.crf,
      preset: params.preset,
      imageFormat: params.imageFormat,
      jpegQuality: params.imageFormat === 'jpeg' ? params.jpegQuality : null,
      dedupStaticFrames: params.dedupStaticFrames,
      dedupGrain: Boolean(params.dedupGrain),
      mastering: params.mastering ?? false,
      ...(params?.peakSafe === false ? { peakSafe: false } : {}),
      reverb: params.reverb ?? null,
      props: props ?? null,
      layoutSidecarSha256: sidecars.layoutSha256 ?? null,
      timingsSidecarSha256: sidecars.timingsSha256 ?? null,
      contentSidecarSha256: sidecars.contentSha256 ?? null,
      workspaceSidecarSha256: sidecars.workspaceSha256 ?? null,
      designSystemSidecarSha256: sidecars.designSystemSha256 ?? null,
      cameraSidecarSha256: sidecars.cameraSha256 ?? null,
      motionSidecarSha256: sidecars.motionSha256 ?? null,
      contentSvgXmlSha256: (() => {
        const map = sidecars.contentSvgXmlBySrc;
        if (!map || typeof map !== 'object') return null;
        const keys = Object.keys(map).sort();
        if (keys.length === 0) return null;
        const svgHash = crypto.createHash('sha256');
        for (const k of keys) {
          svgHash.update(k);
          svgHash.update('\0');
          svgHash.update(String(map[k]));
          svgHash.update('\0');
        }
        return svgHash.digest('hex');
      })(),
    }),
  );

  const visited = new Set();
  const queue = [path.resolve(sceneDef.scenePath)];
  const candidateAssets = new Set();

  const iconAssetMap = new Map();
  try {
    const manifestRaw = await fs.readFile(path.join(assetsRoot, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw);
    if (Array.isArray(manifest?.assets)) {
      for (const entry of manifest.assets) {
        if (entry?.category === 'icon' && typeof entry.id === 'string' && typeof entry.path === 'string') {
          const resolvedIcon = resolveSafeChildPath(repoRoot, entry.path);
          if (resolvedIcon) {
            const nfcId = entry.id.normalize('NFC');
            iconAssetMap.set(nfcId, resolvedIcon);
            const bare = nfcId.replace(/^icon\//i, '');
            if (bare && !iconAssetMap.has(bare)) {
              iconAssetMap.set(bare, resolvedIcon);
            }
          }
        }
      }
    }
  } catch {
    // manifest optional
  }

  while (queue.length > 0) {
    const filePath = queue.shift();
    const resolved = path.resolve(filePath);
    if (visited.has(resolved)) continue;
    visited.add(resolved);

    let data;
    try {
      data = await fs.readFile(resolved);
    } catch {
      continue;
    }

    hash.update(`|FILE:${toPosix(resolved)}|`);
    hash.update(data);

    const ext = path.extname(resolved).toLowerCase();
    if (ext === '.js' || ext === '.mjs') {
      const sourceStr = data.toString('utf8');
      const fileDir = path.dirname(resolved);
      const whitelistedDeps = new Map();
      rewriteSceneModuleSource(sourceStr, fileDir, {
        repoRoot,
        sceneDir,
        whitelistedDeps,
        onFileResolved: (depPath) => {
          const depResolved = path.resolve(depPath);
          if (!visited.has(depResolved)) {
            queue.push(depResolved);
          }
        },
      });
      const { jsDeps, assetCandidates } = collectModuleAssetAndSrcRefs(sourceStr, fileDir, {
        repoRoot,
        sceneDir,
        iconAssetMap,
      });
      for (const jd of jsDeps) {
        const depResolved = path.resolve(jd);
        if (!visited.has(depResolved)) queue.push(depResolved);
      }
      for (const ac of assetCandidates) {
        candidateAssets.add(path.resolve(ac));
      }
    }
  }

  const realAssetsRoot = await fs.realpath(assetsRoot).catch(() => null);
  const realSceneDir = sceneDir ? await fs.realpath(sceneDir).catch(() => null) : null;
  const seenRealAssets = new Set();
  const assetRecords = [];

  for (const cand of candidateAssets) {
    let realAsset = null;
    let posixRelPath = null;
    if (realAssetsRoot && isPathInside(assetsRoot, cand)) {
      try {
        realAsset = await assertRealContainment(cand, assetsRoot);
        if (realAsset) {
          posixRelPath = toPosix(path.relative(repoRoot, realAsset));
        }
      } catch {
        realAsset = null;
      }
    } else if (realSceneDir && isPathInside(sceneDir, cand)) {
      try {
        realAsset = await assertRealContainment(cand, sceneDir);
        if (realAsset) {
          posixRelPath = `scene:${toPosix(path.relative(realSceneDir, realAsset))}`;
        }
      } catch {
        realAsset = null;
      }
    }
    if (!realAsset || !posixRelPath || seenRealAssets.has(realAsset)) continue;
    seenRealAssets.add(realAsset);
    try {
      const [st, data] = await Promise.all([fs.stat(realAsset), fs.readFile(realAsset)]);
      if (!st.isFile()) continue;
      const contentHash = crypto.createHash('sha256').update(data).digest('hex');
      assetRecords.push({
        posixRelPath,
        size: st.size,
        mtimeMs: st.mtimeMs,
        contentHash,
      });
    } catch {
      // missing or unreadable asset fails at render/load time
    }
  }

  assetRecords.sort((a, b) => (a.posixRelPath < b.posixRelPath ? -1 : a.posixRelPath > b.posixRelPath ? 1 : 0));
  for (const rec of assetRecords) {
    hash.update(`|ASSET:${JSON.stringify(rec)}|`);
  }

  return hash.digest('hex').slice(0, 24);
}

async function pumpRangeToMux({
  cdp,
  mux,
  startFrame,
  endFrame,
  fps = LAYOUT.fps,
  imageFormat,
  jpegQuality,
  dedupStaticFrames,
  dedupGrain = false,
  beginFrame = 'auto',
  onFrameAdvance,
}) {
  const shotOpts = imageFormat === 'jpeg'
    ? { format: 'jpeg', quality: jpegQuality, optimizeForSpeed: true }
    : { format: 'png', optimizeForSpeed: true };

  const beginFrameMode = beginFrame === true ? 'enabled' : (beginFrame === false ? 'disabled' : 'auto');
  let useBeginFrame = false;
  let beginFrameSupported = false;
  let beginFrameFallbackReason = null;
  let framesViaBeginFrame = 0;

  if (beginFrame !== false && typeof cdp.probeBeginFrame === 'function' && typeof cdp.beginFrame === 'function') {
    const probeRes = await cdp.probeBeginFrame({ interval: 1000 / fps });
    beginFrameSupported = Boolean(probeRes?.supported);
    useBeginFrame = beginFrameSupported;
    if (!beginFrameSupported) {
      beginFrameFallbackReason = probeRes?.reason || 'HeadlessExperimental.beginFrame unavailable';
    }
  } else if (beginFrame === false) {
    beginFrameFallbackReason = 'disabled';
  }

  let pendingWrite = Promise.resolve();
  let lastCapturedBuffer = null;
  let capturedFrames = 0;
  let reusedFrames = 0;

  try {
    for (let frame = startFrame; frame <= endFrame; frame++) {
      const evalRes = await cdp.evaluate(
        (f, dedup, dedupGrainFlag, forceRender, skipRaf) => window.__fremionRenderFrame(f, {
          dedup,
          dedupGrain: dedupGrainFlag,
          forceRender,
          skipRaf,
        }),
        frame,
        dedupStaticFrames,
        dedupGrain,
        frame === startFrame,
        useBeginFrame,
      );
      assertNoPageExceptions(cdp, `frame ${frame}`);

      let frameBuf;
      if (dedupStaticFrames && evalRes?.staticHit && lastCapturedBuffer) {
        frameBuf = lastCapturedBuffer;
        reusedFrames++;
      } else if (useBeginFrame) {
        const bfRes = await cdp.beginFrame({
          ...shotOpts,
          frameTimeTicks: (frame + 1) * (1000 / fps),
          interval: 1000 / fps,
          fallback: true,
        });
        if (bfRes.usedBeginFrame) {
          framesViaBeginFrame++;
        } else {
          useBeginFrame = false;
          beginFrameFallbackReason = bfRes.fallbackReason || beginFrameFallbackReason;
        }
        frameBuf = bfRes.buffer;
        lastCapturedBuffer = frameBuf;
        capturedFrames++;
      } else {
        frameBuf = await cdp.captureScreenshot(shotOpts);
        lastCapturedBuffer = frameBuf;
        capturedFrames++;
      }

      await pendingWrite;
      pendingWrite = mux.writeFrame(frameBuf);
      onFrameAdvance?.(frame);
    }

    await pendingWrite;
  } catch (err) {
    await pendingWrite.catch(() => {});
    throw err;
  }

  return {
    capturedFrames,
    reusedFrames,
    beginFrame: {
      mode: beginFrameMode,
      supported: beginFrameSupported,
      used: framesViaBeginFrame > 0,
      framesViaBeginFrame,
      fallbackReason: framesViaBeginFrame > 0 ? null : beginFrameFallbackReason,
    },
  };
}

async function isValidCachedChunk({
  chunkPath,
  metaPath,
  sceneCacheKey,
  start,
  end,
  width,
  height,
  fps,
  ffprobePath,
}) {
  try {
    const [rawMeta, st] = await Promise.all([
      fs.readFile(metaPath, 'utf8'),
      fs.stat(chunkPath),
    ]);
    if (!st.isFile() || st.size === 0) return false;
    const meta = JSON.parse(rawMeta);
    const expectedFrames = end - start + 1;
    if (
      meta.cacheKey !== sceneCacheKey ||
      meta.start !== start ||
      meta.end !== end ||
      meta.frames !== expectedFrames ||
      meta.width !== width ||
      meta.height !== height ||
      meta.fps !== fps
    ) {
      return false;
    }
    const probe = await verifyMuxedMp4(chunkPath, {
      width,
      height,
      fps,
      requireAudio: false,
      ffprobePath,
    });
    if (probe.nbFrames !== null && probe.nbFrames !== expectedFrames) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Render a scene to H.264/AAC MP4 using 48kHz OfflineMixer audio + pipelined Chrome CDP capture.
 */
export async function renderSceneToMp4(scenePath, opts = {}) {
  const tStart = performance.now();
  const {
    options,
    crf,
    preset,
    imageFormat,
    jpegQuality,
    dedupStaticFrames,
    dedupGrain,
    chunks,
    chunkFrames,
    resume,
    cacheDir,
    concurrency,
    mastering,
    reverb,
    proxy,
    beginFrame,
    recycleEvery,
    cdpTimeoutMs,
    peakSafe,
    startFrame,
    endFrame,
    section,
  } = validateRenderOptions(opts);

  const sceneDef = await loadSceneDefinition(scenePath, {
    width: options.width,
    height: options.height,
    fps: options.fps,
    props: options.props,
  });
  const effectiveProps = sceneDef.props ?? options.props;
  const sidecars = await resolveSceneSidecars(sceneDef.scenePath, {
    layout: options.layout,
    layoutPath: options.layoutPath,
    timings: options.timings,
    timingsPath: options.timingsPath,
    content: options.content,
    contentPath: options.contentPath,
    workspace: options.workspace,
    workspacePath: options.workspacePath,
    designSystem: options.designSystem,
    designSystemPath: options.designSystemPath,
    camera: options.camera,
    cameraPath: options.cameraPath,
    motion: options.motion,
    motionPath: options.motionPath,
    deferNearClip: true,
    repoRoot: options.repoRoot ?? REPO_ROOT,
  });
  const proxyDims = computeProxyDimensions(sceneDef.width, sceneDef.height, proxy);
  const outWidth = proxyDims.width;
  const outHeight = proxyDims.height;

  const { range, section: resolvedSection } = resolveRenderRangeAndSection(sceneDef, {
    range: options.range,
    startFrame,
    endFrame,
    section,
  });
  const renderFrameCount = range.end - range.start + 1;
  const resolvedOutPath = path.resolve(options.outPath);
  const hrTempPrefix = (typeof options.tempPrefix === 'string' && options.tempPrefix.trim())
    ? options.tempPrefix.trim()
    : 'fremion-hr-';
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), hrTempPrefix));
  const mixWavPath = path.join(tempDir, 'mix.wav');

  const activeMuxes = new Set();
  let primaryError = null;

  try {
    await mixSceneAudioToWav(sceneDef, effectiveProps, mixWavPath, range, {
      mastering,
      peakSafe,
      reverb,
      layout: sidecars.layout,
      timings: sidecars.timings,
      content: sidecars.content,
      contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc,
    });

    if (!chunks) {
      return await withSceneCdpHarness(
        sceneDef,
        {
          ...options,
          commandTimeoutMs: cdpTimeoutMs,
          props: effectiveProps,
          proxy,
          layoutSidecar: sidecars.layout,
          timingsSidecar: sidecars.timings,
          contentSidecar: sidecars.content,
          workspaceSidecar: sidecars.workspace,
          designSystemSidecar: sidecars.designSystem,
          cameraSidecar: sidecars.camera,
          motionSidecar: sidecars.motion,
          contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc,
        },
        async (cdp) => {
        const mux = await startFfmpegMux({
          outPath: resolvedOutPath,
          fps: sceneDef.fps,
          mixWavPath,
          width: outWidth,
          height: outHeight,
          crf,
          preset,
          imageFormat,
          scaleToTarget: proxyDims.needsExactScaleFilter,
          ffmpegPath: options.ffmpegPath ?? null,
          ffprobePath: options.ffprobePath ?? null,
          maxAvSyncDeltaSec: options.maxAvSyncDeltaSec ?? 0.1,
        });
        activeMuxes.add(mux);

        let completed = 0;
        const { capturedFrames, reusedFrames, beginFrame: bfStats } = await pumpRangeToMux({
          cdp,
          mux,
          startFrame: range.start,
          endFrame: range.end,
          fps: sceneDef.fps,
          imageFormat,
          jpegQuality,
          dedupStaticFrames,
          dedupGrain,
          beginFrame,
          onFrameAdvance: (frame) => {
            completed++;
            if (typeof options.onProgress === 'function') {
              options.onProgress({
                frame,
                totalFrames: renderFrameCount,
                progress: completed / renderFrameCount,
              });
            }
          },
        });

        const probe = await mux.finish();
        activeMuxes.delete(mux);

        return {
          outPath: probe.outPath,
          width: outWidth,
          height: outHeight,
          logicalWidth: sceneDef.width,
          logicalHeight: sceneDef.height,
          proxy,
          fps: sceneDef.fps,
          durationInFrames: renderFrameCount,
          resolvedRange: range,
          section: resolvedSection,
          probe,
          stats: {
            imageFormat,
            proxy,
            logicalWidth: sceneDef.width,
            logicalHeight: sceneDef.height,
            dedupEnabled: dedupStaticFrames,
            capturedFrames,
            reusedFrames,
            totalFrames: renderFrameCount,
            chunksTotal: 1,
            chunksCached: 0,
            chunksRendered: 1,
            workerSessions: 1,
            chunksRecycled: 0,
            range,
            beginFrame: bfStats,
            elapsedMs: Math.round(performance.now() - tStart),
          },
        };
      });
    }

    // Content-addressed chunked resumable rendering
    const sceneCacheKey = await computeSceneCacheKey(
      sceneDef,
      {
        crf,
        preset,
        imageFormat,
        jpegQuality,
        dedupStaticFrames,
        dedupGrain,
        mastering,
        peakSafe,
        reverb,
        proxy,
        layout: options.layout,
        layoutPath: options.layoutPath,
        timings: options.timings,
        timingsPath: options.timingsPath,
        content: options.content,
        contentPath: options.contentPath,
        workspace: options.workspace,
        workspacePath: options.workspacePath,
        designSystem: options.designSystem,
        designSystemPath: options.designSystemPath,
        camera: options.camera,
        cameraPath: options.cameraPath,
        motion: options.motion,
        motionPath: options.motionPath,
      },
      effectiveProps,
      { repoRoot: options.repoRoot ?? REPO_ROOT },
    );
    const chunkDir = path.join(path.resolve(cacheDir), sceneCacheKey);
    await fs.mkdir(chunkDir, { recursive: true });

    const pad = (n) => String(n).padStart(6, '0');
    const chunkSpecs = [];
    for (let s = range.start; s <= range.end; s += chunkFrames) {
      const e = Math.min(range.end, s + chunkFrames - 1);
      const baseName = `chunk_${pad(s)}_${pad(e)}`;
      chunkSpecs.push({
        index: chunkSpecs.length,
        start: s,
        end: e,
        frames: e - s + 1,
        chunkPath: path.join(chunkDir, `${baseName}.mp4`),
        metaPath: path.join(chunkDir, `${baseName}.meta.json`),
      });
    }

    const pendingJobs = [];
    let chunksCached = 0;
    let completedFrames = 0;

    for (const spec of chunkSpecs) {
      const cachedOk = resume
        ? await isValidCachedChunk({
          chunkPath: spec.chunkPath,
          metaPath: spec.metaPath,
          sceneCacheKey,
          start: spec.start,
          end: spec.end,
          width: outWidth,
          height: outHeight,
          fps: sceneDef.fps,
          ffprobePath: options.ffprobePath ?? null,
        })
        : false;

      if (cachedOk) {
        chunksCached++;
        completedFrames += spec.frames;
        if (typeof options.onProgress === 'function') {
          options.onProgress({
            frame: spec.end,
            totalFrames: renderFrameCount,
            progress: completedFrames / renderFrameCount,
            chunkIndex: spec.index,
            chunksTotal: chunkSpecs.length,
            cached: true,
          });
        }
      } else {
        pendingJobs.push(spec);
      }
    }

    let capturedFrames = 0;
    let reusedFrames = 0;
    let framesViaBeginFrame = 0;
    let beginFrameSupported = false;
    let beginFrameFallbackReason = beginFrame === false ? 'disabled' : null;
    const beginFrameMode = beginFrame === true ? 'enabled' : (beginFrame === false ? 'disabled' : 'auto');
    let workerSessions = 0;
    let chunksRecycled = 0;

    if (pendingJobs.length > 0) {
      let nextJobIdx = 0;
      let workerError = null;
      const workerCount = Math.min(concurrency, pendingJobs.length);

      const runWorker = async () => {
        const batchLimit = recycleEvery > 0 ? recycleEvery : Infinity;
        let hasCompletedSession = false;

        try {
          while (!workerError) {
            const firstJobIdx = nextJobIdx++;
            if (firstJobIdx >= pendingJobs.length) {
              break;
            }
            if (hasCompletedSession) {
              chunksRecycled++;
            }
            workerSessions++;
            hasCompletedSession = true;

            await withSceneCdpHarness(
              sceneDef,
              {
                ...options,
                commandTimeoutMs: cdpTimeoutMs,
                props: effectiveProps,
                proxy,
                layoutSidecar: sidecars.layout,
                timingsSidecar: sidecars.timings,
                contentSidecar: sidecars.content,
                workspaceSidecar: sidecars.workspace,
                designSystemSidecar: sidecars.designSystem,
                cameraSidecar: sidecars.camera,
                motionSidecar: sidecars.motion,
                contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc,
              },
              async (cdp) => {
                let batchRendered = 0;
                let jobIdx = firstJobIdx;
                while (jobIdx < pendingJobs.length && !workerError) {
                  const job = pendingJobs[jobIdx];

                  const mux = await startFfmpegVideoOnlyMux({
                    outPath: job.chunkPath,
                    fps: sceneDef.fps,
                    width: outWidth,
                    height: outHeight,
                    crf,
                    preset,
                    imageFormat,
                    scaleToTarget: proxyDims.needsExactScaleFilter,
                    ffmpegPath: options.ffmpegPath ?? null,
                    ffprobePath: options.ffprobePath ?? null,
                  });
                  activeMuxes.add(mux);

                  try {
                    const pumpStats = await pumpRangeToMux({
                      cdp,
                      mux,
                      startFrame: job.start,
                      endFrame: job.end,
                      fps: sceneDef.fps,
                      imageFormat,
                      jpegQuality,
                      dedupStaticFrames,
                      dedupGrain,
                      beginFrame,
                      onFrameAdvance: (frame) => {
                        completedFrames++;
                        if (typeof options.onProgress === 'function') {
                          options.onProgress({
                            frame,
                            totalFrames: renderFrameCount,
                            progress: Math.min(1, completedFrames / renderFrameCount),
                            chunkIndex: job.index,
                            chunksTotal: chunkSpecs.length,
                            cached: false,
                          });
                        }
                      },
                    });

                    capturedFrames += pumpStats.capturedFrames;
                    reusedFrames += pumpStats.reusedFrames;
                    if (pumpStats.beginFrame) {
                      framesViaBeginFrame += pumpStats.beginFrame.framesViaBeginFrame;
                      if (pumpStats.beginFrame.supported) beginFrameSupported = true;
                      if (!beginFrameFallbackReason && pumpStats.beginFrame.fallbackReason) {
                        beginFrameFallbackReason = pumpStats.beginFrame.fallbackReason;
                      }
                    }

                    await mux.finish();
                    activeMuxes.delete(mux);

                    const metaTmp = `${job.metaPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
                    const metaPayload = JSON.stringify({
                      cacheKey: sceneCacheKey,
                      start: job.start,
                      end: job.end,
                      frames: job.frames,
                      width: outWidth,
                      height: outHeight,
                      logicalWidth: sceneDef.width,
                      logicalHeight: sceneDef.height,
                      proxy,
                      fps: sceneDef.fps,
                      imageFormat,
                      crf,
                      preset,
                    });
                    await fs.writeFile(metaTmp, metaPayload, 'utf8');
                    await renameWithRetry(metaTmp, job.metaPath);
                  } catch (chunkErr) {
                    activeMuxes.delete(mux);
                    await mux.abort().catch(() => {});
                    throw chunkErr;
                  }

                  batchRendered++;
                  if (batchRendered >= batchLimit || workerError) {
                    break;
                  }
                  jobIdx = nextJobIdx++;
                }
              },
            );
          }
        } catch (err) {
          if (!workerError) workerError = err;
        }
      };

      const workers = [];
      for (let w = 0; w < workerCount; w++) {
        workers.push(runWorker());
      }
      await Promise.allSettled(workers);
      if (workerError) {
        throw workerError;
      }
    }

    const probe = await concatMp4Chunks({
      chunkPaths: chunkSpecs.map((c) => c.chunkPath),
      outPath: resolvedOutPath,
      mixWavPath,
      width: outWidth,
      height: outHeight,
      fps: sceneDef.fps,
      expectedFrames: renderFrameCount,
      ffmpegPath: options.ffmpegPath ?? null,
      ffprobePath: options.ffprobePath ?? null,
      maxAvSyncDeltaSec: options.maxAvSyncDeltaSec ?? 0.1,
    });

    return {
      outPath: probe.outPath,
      width: outWidth,
      height: outHeight,
      logicalWidth: sceneDef.width,
      logicalHeight: sceneDef.height,
      proxy,
      fps: sceneDef.fps,
      durationInFrames: renderFrameCount,
      resolvedRange: range,
      section: resolvedSection,
      probe,
      stats: {
        imageFormat,
        proxy,
        logicalWidth: sceneDef.width,
        logicalHeight: sceneDef.height,
        dedupEnabled: dedupStaticFrames,
        capturedFrames,
        reusedFrames,
        totalFrames: renderFrameCount,
        chunksTotal: chunkSpecs.length,
        chunksCached,
        chunksRendered: pendingJobs.length,
        workerSessions,
        chunksRecycled,
        range,
        beginFrame: {
          mode: beginFrameMode,
          supported: beginFrameSupported,
          used: framesViaBeginFrame > 0,
          framesViaBeginFrame,
          fallbackReason: framesViaBeginFrame > 0 ? null : beginFrameFallbackReason,
        },
        elapsedMs: Math.round(performance.now() - tStart),
      },
    };
  } catch (err) {
    primaryError = err;
    for (const mux of activeMuxes) {
      await mux.abort().catch(() => {});
    }
    activeMuxes.clear();
    throw err;
  } finally {
    for (const mux of activeMuxes) {
      await mux.abort().catch(() => {});
    }
    activeMuxes.clear();
    try {
      await removeDirWithRetries(tempDir);
    } catch (rmErr) {
      if (primaryError) {
        console.warn(`[headless-renderer] Temp cleanup warning: ${rmErr.message}`);
      } else {
        throw rmErr;
      }
    }
  }
}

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
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { OfflineMixer, createTimelineAudioBridge } from '../audio/offline-mixer.js';
import { SampleBank } from '../audio/sample-bank.js';
import { encodeWav } from '../audio/wav-encoder.js';
import { Composition } from '../core/composition.js';
import { LAYOUT } from '../core/palette.js';
import { Timeline } from '../core/timeline.js';
import { launchCdpBrowser } from './cdp-client.js';
import { startFfmpegMux, validateMuxVideoParams } from './ffmpeg-muxer.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);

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
  const realBase = await fs.realpath(baseDir);
  const realFile = await fs.realpath(filePath);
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
  const def = mod.default && typeof mod.default === 'object'
    ? { ...mod.default, ...mod }
    : { ...mod };

  if (typeof def.setup !== 'function') {
    throw new TypeError(`Scene "${resolvedPath}" must export a setup(ctx) function`);
  }
  if (!Number.isInteger(def.durationInFrames) || def.durationInFrames < 1) {
    throw new RangeError(
      `Scene "${resolvedPath}" durationInFrames must be an integer >= 1, got ${def.durationInFrames}`,
    );
  }

  const options = opts && typeof opts === 'object' ? opts : {};
  const width = options.width !== undefined ? options.width : (def.width ?? LAYOUT.width);
  const height = options.height !== undefined ? options.height : (def.height ?? LAYOUT.height);
  const fps = options.fps !== undefined ? options.fps : (def.fps ?? LAYOUT.fps);

  validateMuxVideoParams({ width, height, fps });

  const fallbackId = path.basename(resolvedPath, path.extname(resolvedPath)) || 'fremion-scene';
  const id = String(
    typeof def.id === 'string' && def.id.trim().length > 0 ? def.id : fallbackId,
  ).normalize('NFC');

  return {
    ...def,
    id,
    width,
    height,
    fps,
    durationInFrames: def.durationInFrames,
    scenePath: resolvedPath,
    sceneDir: path.dirname(resolvedPath),
  };
}

function splitUrlSuffix(spec) {
  const idx = spec.search(/[?#]/);
  if (idx === -1) return { base: spec, suffix: '' };
  return { base: spec.slice(0, idx), suffix: spec.slice(idx) };
}

function mapResolvedPathToHttp(fsPath, suffix, { repoRoot, sceneDir, whitelistedDeps }) {
  const srcRoot = path.join(repoRoot, 'src');
  const assetsRoot = path.join(repoRoot, 'assets');

  if (isPathInside(srcRoot, fsPath)) {
    return `/src/${toPosix(path.relative(srcRoot, fsPath))}${suffix}`;
  }
  if (isPathInside(assetsRoot, fsPath)) {
    return `/assets/${toPosix(path.relative(assetsRoot, fsPath))}${suffix}`;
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
          if (IMAGE_EXTS.has(ext) || isEsmSpecifierContext(nonCommentTail)) {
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

async function initializeHarnessInPage(cdp, { sceneDef, props }) {
  await cdp.evaluate(
    async (inputProps, targetWidth, targetHeight, targetFps, fallbackId) => {
      const [{ Composition }, { Timeline }, { createTimelineAudioBridge }, sceneMod] = await Promise.all([
        import('/src/core/composition.js'),
        import('/src/core/timeline.js'),
        import('/src/audio/offline-mixer.js'),
        import('/__render_scene.js'),
      ]);

      const rawDef = sceneMod.default && typeof sceneMod.default === 'object'
        ? { ...sceneMod.default, ...sceneMod }
        : sceneMod;

      const resolvedDef = {
        ...rawDef,
        id: (typeof rawDef.id === 'string' && rawDef.id.trim().length > 0 ? rawDef.id : fallbackId).normalize('NFC'),
        width: targetWidth,
        height: targetHeight,
        fps: targetFps,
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

      if (typeof document !== 'undefined' && document.fonts) {
        const preloadTasks = [];
        for (const face of document.fonts) {
          if (!face || face.status === 'loaded') continue;
          const fam = String(face.family || '').replace(/^['"]|['"]$/g, '');
          const isTargetFont =
            /^KaTeX_/i.test(fam) ||
            /^(Be Vietnam Pro|Inter|JetBrains Mono)$/i.test(fam);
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
        const walk = (node) => {
          if (!node) return;
          if (typeof node.invalidateBounds === 'function') {
            node.invalidateBounds();
          }
          if (Array.isArray(node.children)) {
            for (const ch of node.children) walk(ch);
          }
        };
        walk(stage?.root);
        walk(stage?.hud);
      };

      window.__fremionRenderFrame = async (frame) => {
        const loadedBefore = countLoadedFonts();
        const connectedBefore = countConnectedMathNodes();

        comp.evaluate(frame, ctx);
        ctx.stage.renderFrame(canvasCtx, frame / targetFps, { frame });

        if (mathLayer) void mathLayer.offsetHeight;
        await new Promise((resolve) => requestAnimationFrame(resolve));

        let waitedForFonts = false;
        if (typeof document !== 'undefined' && document.fonts) {
          for (let iter = 0; iter < 5; iter++) {
            const loadingFaces = [];
            for (const face of document.fonts) {
              if (face && face.status === 'loading') {
                loadingFaces.push(Promise.resolve(face.loaded).catch(() => {}));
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
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
        }

        if (
          waitedForFonts ||
          countLoadedFonts() !== loadedBefore ||
          countConnectedMathNodes() !== connectedBefore
        ) {
          invalidateStageFontBounds(ctx.stage);
          comp.evaluate(frame, ctx);
          ctx.stage.renderFrame(canvasCtx, frame / targetFps, { frame });
          if (mathLayer) void mathLayer.offsetHeight;
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }

        return { frame };
      };
    },
    props ?? {},
    sceneDef.width,
    sceneDef.height,
    sceneDef.fps,
    sceneDef.id,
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

async function withSceneCdpHarness(sceneDef, opts, fn) {
  let harnessServer = null;
  let cdp = null;
  let primaryError = null;

  try {
    harnessServer = await startRenderHarnessServer({
      sceneDef,
      rawSource: opts.rawSource,
      repoRoot: opts.repoRoot ?? REPO_ROOT,
    });

    cdp = await launchCdpBrowser({
      width: sceneDef.width,
      height: sceneDef.height,
      chromePath: opts.chromePath ?? null,
      launchTimeoutMs: opts.launchTimeoutMs,
      commandTimeoutMs: opts.commandTimeoutMs,
      slotWaitTimeoutMs: opts.slotWaitTimeoutMs,
      disableGpu: opts.disableGpu,
      workspacePrefix: opts.workspacePrefix || 'fremion-render-',
    });

    await cdp.navigate(`${harnessServer.baseUrl}/__render_harness.html`);
    await initializeHarnessInPage(cdp, { sceneDef, props: opts.props });
    assertNoPageExceptions(cdp, 'scene setup');

    return await fn(cdp);
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    if (cdp) {
      try {
        await cdp.close();
      } catch (closeErr) {
        if (primaryError) {
          console.warn(`[headless-renderer] Chrome close warning: ${closeErr.message}`);
        } else {
          throw closeErr;
        }
      }
    }
    if (harnessServer) {
      await harnessServer.close();
    }
  }
}

async function mixSceneAudioToWav(sceneDef, props, mixWavPath) {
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
  comp.evaluate(0, ctx);

  const sampleBank = new FallbackSampleBank({
    sampleRate: 48000,
    baseDir: sceneDef.sceneDir,
    fallbackDirs: [REPO_ROOT, path.join(REPO_ROOT, 'assets', 'sfx')],
  });
  const mixer = new OfflineMixer({
    sampleRate: 48000,
    sampleBank,
  });

  const durationSec = sceneDef.durationInFrames / sceneDef.fps;
  const mixed = await mixer.mix(timeline, { durationSec });
  const wavBytes = encodeWav(
    { left: mixed.left, right: mixed.right, sampleRate: 48000 },
    { sampleRate: 48000, applyLimiter: false },
  );
  await fs.writeFile(mixWavPath, wavBytes);
  return mixWavPath;
}

/**
 * Capture a specific list of integer frames as PNG Buffers via Headless Chrome CDP.
 */
export async function captureSceneFrames(scenePath, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const sceneDef = options._sceneDef
    ?? (await loadSceneDefinition(scenePath, {
      width: options.width,
      height: options.height,
      fps: options.fps,
    }));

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

  return withSceneCdpHarness(sceneDef, options, async (cdp) => {
    const captured = [];
    for (const frame of frames) {
      await cdp.evaluate((f) => window.__fremionRenderFrame(f), frame);
      assertNoPageExceptions(cdp, `frame ${frame}`);
      const buffer = await cdp.captureScreenshot({ optimizeForSpeed: true });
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
  if (!options.outPath || typeof options.outPath !== 'string' || !options.outPath.trim()) {
    throw new TypeError('renderSceneThumbnail requires a non-empty string outPath');
  }

  const sceneDef = await loadSceneDefinition(scenePath, {
    width: options.width,
    height: options.height,
    fps: options.fps,
  });

  const frame = options.frame === undefined ? 0 : options.frame;
  if (!Number.isInteger(frame) || frame < 0 || frame >= sceneDef.durationInFrames) {
    throw new RangeError(
      `Thumbnail frame ${frame} is out of bounds [0, ${sceneDef.durationInFrames - 1}]`,
    );
  }

  const resolvedOutPath = path.resolve(options.outPath);
  const [{ buffer }] = await captureSceneFrames(sceneDef.scenePath, {
    ...options,
    _sceneDef: sceneDef,
    frames: [frame],
  });

  const outDir = path.dirname(resolvedOutPath);
  await fs.mkdir(outDir, { recursive: true });
  const tmpOutPath = path.join(
    outDir,
    `.${path.basename(resolvedOutPath)}.${process.pid}.${Date.now()}.tmp.png`,
  );

  try {
    await fs.writeFile(tmpOutPath, buffer);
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

/**
 * Render a scene to H.264/AAC MP4 using 48kHz OfflineMixer audio + queue-depth-1 Chrome CDP PNG pipe.
 */
export async function renderSceneToMp4(scenePath, opts = {}) {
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

  const sceneDef = await loadSceneDefinition(scenePath, {
    width: options.width,
    height: options.height,
    fps: options.fps,
  });

  const resolvedOutPath = path.resolve(options.outPath);
  const hrTempPrefix = (typeof options.tempPrefix === 'string' && options.tempPrefix.trim())
    ? options.tempPrefix.trim()
    : 'fremion-hr-';
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), hrTempPrefix));
  const mixWavPath = path.join(tempDir, 'mix.wav');
  let mux = null;
  let primaryError = null;

  try {
    await mixSceneAudioToWav(sceneDef, options.props, mixWavPath);

    return await withSceneCdpHarness(sceneDef, options, async (cdp) => {
      mux = await startFfmpegMux({
        outPath: resolvedOutPath,
        fps: sceneDef.fps,
        mixWavPath,
        width: sceneDef.width,
        height: sceneDef.height,
        crf,
        preset,
        ffmpegPath: options.ffmpegPath ?? null,
        ffprobePath: options.ffprobePath ?? null,
        maxAvSyncDeltaSec: options.maxAvSyncDeltaSec ?? 0.1,
      });

      const totalFrames = sceneDef.durationInFrames;
      for (let frame = 0; frame < totalFrames; frame++) {
        await cdp.evaluate((f) => window.__fremionRenderFrame(f), frame);
        assertNoPageExceptions(cdp, `frame ${frame}`);
        const pngBuf = await cdp.captureScreenshot({ optimizeForSpeed: true });
        await mux.writeFrame(pngBuf);
        if (typeof options.onProgress === 'function') {
          options.onProgress({
            frame,
            totalFrames,
            progress: (frame + 1) / totalFrames,
          });
        }
      }

      const probe = await mux.finish();
      mux = null;

      return {
        outPath: probe.outPath,
        width: sceneDef.width,
        height: sceneDef.height,
        fps: sceneDef.fps,
        durationInFrames: totalFrames,
        probe,
      };
    });
  } catch (err) {
    primaryError = err;
    if (mux) {
      await mux.abort().catch(() => {});
      mux = null;
    }
    throw err;
  } finally {
    if (mux) {
      await mux.abort().catch(() => {});
    }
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

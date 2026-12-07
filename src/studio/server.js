/**
 * Fremion Browser Studio — Local-First HTTP Server (`127.0.0.1`)
 *
 * Pre-validates scene existence, ESM syntax, and Composition contract BEFORE binding port.
 * Serves offline bundled fonts/KaTeX/SFX, `/src/*`, `/__scene_dir/*`, `/api/local-audio`,
 * `/api/scene`, `/api/scene-module`, `/api/excalidraw/{export,import}`, and `/api/events` SSE.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { LAYOUT } from '../core/palette.js';
import { Composition, resolveSceneMetadata } from '../core/composition.js';
import { Timeline } from '../core/timeline.js';
import { createTimelineAudioBridge, OfflineMixer } from '../audio/offline-mixer.js';
import { computeWaveformPeaks } from './ui/waveform.js';
import {
  ExcalidrawCodecError,
  excalidrawToSceneSpec,
  generateSceneModule,
  sceneToExcalidraw,
} from '../bridge/excalidraw-codec.js';

const STUDIO_DIR = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(STUDIO_DIR, 'ui');
const REPO_ROOT = path.resolve(STUDIO_DIR, '..', '..');

const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const DATA_EXTS = new Set(['.json', '.geojson', '.srt', '.vtt']);
const JS_EXTS = new Set(['.js', '.mjs']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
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
  const rawDef = mod.default && typeof mod.default === 'object'
    ? { ...mod.default, ...mod }
    : { ...mod };

  if (typeof rawDef.setup !== 'function') {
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

  const bust = `${Date.now()}_${process.hrtime.bigint()}`;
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
  const srcRoot = path.join(repoRoot, 'src');
  const assetsRoot = path.join(repoRoot, 'assets');

  if (isUnderDir(fsPath, srcRoot)) {
    return `/src/${toPosixRel(srcRoot, fsPath)}`;
  }
  if (isUnderDir(fsPath, assetsRoot)) {
    return `/assets/${toPosixRel(assetsRoot, fsPath)}`;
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

  const walk = (node, layer) => {
    if (!node) return;
    if (node.id !== 'stage_root' && node.id !== 'stage_hud') {
      let bounds = { x: 0, y: 0, width: 0, height: 0 };
      try {
        if (typeof node.getScreenBounds === 'function') {
          bounds = node.getScreenBounds(camera, width, height, t);
        }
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
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child, layer);
      }
    }
  };

  walk(stage.root, 'world');
  walk(stage.hud, 'hud');
  return nodes;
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
  const host = options.host ?? '127.0.0.1';

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Studio port must be an integer between 0 and 65535, got ${port}`);
  }

  const initial = await validateStudioScene(scenePath, { props: options.props });
  const realAssetsDir = await fs.realpath(path.join(REPO_ROOT, 'assets')).catch(() => path.join(REPO_ROOT, 'assets'));
  const realSrcDir = await fs.realpath(path.join(REPO_ROOT, 'src')).catch(() => path.join(REPO_ROOT, 'src'));
  const sseClients = new Set();

  let stateVersion = 1;
  let activeState = null;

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

    let comp = null;
    let compCtx = null;
    let nodeEvalError = null;
    try {
      const evaluated = await evaluateSceneInNode(validated.sceneDef);
      comp = evaluated.comp;
      compCtx = evaluated.compCtx;
      collectAudioWhitelistFromTimeline(compCtx.timeline, allowedLocalAudio);
    } catch (err) {
      nodeEvalError = err;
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
      nodeEvalError,
      allowedSceneDeps,
      allowedLocalAudio,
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

  function buildScenePayload() {
    const s = activeState;
    const tl = s.compCtx?.timeline ?? null;
    const chapters = Array.isArray(tl?.chapters)
      ? tl.chapters.map((c) => ({ title: nfc(c.title), time: Number.isFinite(c.time) ? c.time : 0 }))
      : [];
    const beats = tl?.beats instanceof Map
      ? Array.from(tl.beats.values()).map((b) => ({
          id: nfc(b.id),
          start: Number.isFinite(b.start) ? b.start : 0,
          end: Number.isFinite(b.end) ? b.end : 0,
          duration: Number.isFinite(b.duration) ? b.duration : 0,
          text: nfc(b.text),
          chapter: b.chapter != null ? nfc(b.chapter) : null,
        }))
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
      ? serializeStageNodes(s.compCtx.stage, s.compCtx.camera, s.sceneDef.width, s.sceneDef.height, 0)
      : [];

    return {
      id: nfc(s.sceneDef.id),
      width: s.sceneDef.width,
      height: s.sceneDef.height,
      fps: s.sceneDef.fps,
      durationInFrames,
      durationSec,
      defaultProps: s.sceneDef.defaultProps ?? {},
      props: s.sceneDef.props ?? s.sceneDef.defaultProps ?? {},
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
    res.writeHead(200, {
      'Content-Type': getMimeType(filePath),
      'Content-Length': data.byteLength,
      'Cache-Control': cacheControl,
    });
    res.end(data);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      if (rawUrl.includes('\0') || /%00/i.test(rawUrl) || /\.\.|%2e%2e/i.test(rawUrl)) {
        sendJson(res, 403, { error: 'Forbidden path traversal' });
        return;
      }

      const parsedUrl = new URL(rawUrl, `http://${host}`);
      const pathname = parsedUrl.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        await serveStaticFile(res, path.join(UI_DIR, 'index.html'), 'no-store');
        return;
      }

      if (method === 'GET' && (
        pathname === '/studio.js'
        || pathname === '/studio.css'
        || pathname === '/waveform.js'
        || pathname === '/curve-editor.js'
        || pathname === '/qa-overlay.js'
      )) {
        await serveStaticFile(res, path.join(UI_DIR, pathname.slice(1)), 'no-store');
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
        sendText(res, 200, activeState.rewrittenSource, 'application/javascript; charset=utf-8', {
          'Cache-Control': 'no-store',
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/scene') {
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
        const nextDurationSec = Math.max(1 / activeState.sceneDef.fps, tl.getDuration());
        const nextDurationInFrames = Math.max(1, Math.round(nextDurationSec * activeState.sceneDef.fps));

        const markerOp = !body.markers
          ? { markerName: body.markerName, time: body.time, ripple: Boolean(body.ripple) }
          : null;

        broadcastSse('timeline-updated', {
          version: activeState.version,
          reason: 'markers',
          durationSec: nextDurationSec,
          durationInFrames: nextDurationInFrames,
          markerOp,
          markers: patch.markers,
          beats: patch.beats,
          chapters: patch.chapters,
          tweens: patch.tweens,
        });

        sendJson(res, 200, {
          ok: true,
          version: activeState.version,
          durationSec: nextDurationSec,
          durationInFrames: nextDurationInFrames,
          markers: patch.markers,
          beats: patch.beats,
          chapters: patch.chapters,
          tweens: patch.tweens,
          patch,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/timeline/easing') {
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
        const updatedTween = patch.tweens.find((tw) =>
          (hasKey ? tw.choreoKey === targetKey : tw.order === targetKey),
        ) ?? null;

        broadcastSse('timeline-updated', {
          version: activeState.version,
          reason: 'easing',
        });

        sendJson(res, 200, {
          ok: true,
          version: activeState.version,
          tween: updatedTween,
          tweens: patch.tweens,
          patch,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/excalidraw/export') {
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

      if (method === 'GET' && pathname === '/api/events') {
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
    server.listen({ port, host });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  let closePromise = null;
  const close = () => {
    if (closePromise) return closePromise;
    closePromise = new Promise((resolve) => {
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
    return closePromise;
  };

  const reload = async () => {
    const validated = await validateStudioScene(initial.absScenePath, { props: options.props });
    activeState = await buildStateFromFile(validated);
    broadcastSse('scene-updated', {
      version: activeState.version,
      id: activeState.sceneDef.id,
      durationInFrames: activeState.sceneDef.durationInFrames,
    });
    return buildScenePayload();
  };

  return {
    server,
    port: actualPort,
    url,
    close,
    reload,
  };
}

export default {
  validateStudioScene,
  startStudioServer,
};

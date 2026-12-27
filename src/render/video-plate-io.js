/**
 * Node-Only Bounded FFmpeg Video Plate Decoder & Deterministic LRU Frame Cache
 * (`W13-M6` / `ADR-072`, Pillar 5)
 *
 * - STRICTLY Node-only (imports `node:child_process`, `node:fs/promises`, `node:path`).
 * - NEVER imported by `src/index.js` or any file under `src/primitives/*`.
 * - ZERO `ctx.filter`.
 * - Enforces path safety (no null bytes, `%00`, `%2e%2e`, symlinks, hardlinks, device prefixes),
 *   hard resource caps (`maxWidth <= 1920`, `maxHeight <= 1080`, `maxCachedFrames <= 64`,
 *   `maxDecodeFrames <= 600`, `maxStderrBytes = 8192`), `AbortSignal` orphan-free teardown,
 *   and stream `'error'` listeners.
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  discoverFfmpegBinary,
  discoverFfprobeBinary,
} from './ffmpeg-muxer.js';
import {
  assertNoExtendedOrDevicePrefix,
  validateRawSegments,
  walkRejectSymlinksBelow,
} from '../studio/w12/path-guard.js';

export const HARD_MAX_PLATE_WIDTH = 1920;
export const HARD_MAX_PLATE_HEIGHT = 1080;
export const HARD_MAX_CACHED_FRAMES = 64;
export const HARD_MAX_DECODE_FRAMES = 600;
export const HARD_MAX_TOTAL_DECODE_BYTES = 512 * 1024 * 1024;
export const MAX_PLATE_STDERR_BYTES = 8192;
const MAX_PROBE_STDOUT_BYTES = 16 * 1024 * 1024;
const MAX_PROBE_TIMEOUT_MS = 120_000;
const MAX_DECODE_TIMEOUT_MS = 300_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PROBE_OPTS_KEYS = new Set(['signal', 'probeTimeoutMs', 'ffprobePath']);
const DECODE_OPTS_KEYS = new Set([
  'maxWidth',
  'maxHeight',
  'startFrame',
  'maxFrames',
  'decodeTimeoutMs',
  'probeTimeoutMs',
  'ffprobePath',
  'ffmpegPath',
  'signal',
]);
const CACHE_CTOR_OPTS_KEYS = new Set([
  'maxWidth',
  'maxHeight',
  'maxCachedFrames',
  'probeTimeoutMs',
  'decodeTimeoutMs',
  'ffprobePath',
  'ffmpegPath',
]);
const CACHE_INIT_OPTS_KEYS = new Set(['signal']);
const CACHE_GET_OPTS_KEYS = new Set(['signal', 'clone']);
const UNC_PATH_RE = /^(?:\\\\|\/\/)/;
const ENCODED_UNSAFE_PATH_RE = /%(?:2e|252e|2f|5c|00)/i;

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    throw new RangeError(`${label} must not contain Symbol keys`);
  }
  const seenNfc = new Set();
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!Object.prototype.propertyIsEnumerable.call(raw, key)) {
      throw new RangeError(`Non-enumerable key "${key}" is not allowed in ${label}`);
    }
    const normKey = key.normalize('NFC');
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
      throw new RangeError(`Forbidden prototype key "${key}" in ${label}`);
    }
    if (seenNfc.has(normKey)) {
      throw new RangeError(`Duplicate NFC-normalized key "${normKey}" in ${label}`);
    }
    seenNfc.add(normKey);
    if (allowedSet && !allowedSet.has(normKey)) {
      throw new RangeError(`Unknown key "${key}" in ${label}`);
    }
  }
}

function assertIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return Object.is(val, -0) || val === 0 ? 0 : val;
}

function trimIncompleteUtf8Tail(buf) {
  let end = buf.length;
  let cont = 0;
  while (end > 0 && cont < 3 && (buf[end - 1] & 0xC0) === 0x80) {
    end -= 1;
    cont += 1;
  }
  if (end === 0) return buf;
  const lead = buf[end - 1];
  let expected = 1;
  if ((lead & 0xE0) === 0xC0) expected = 2;
  else if ((lead & 0xF0) === 0xE0) expected = 3;
  else if ((lead & 0xF8) === 0xF0) expected = 4;
  return (1 + cont) < expected ? buf.subarray(0, end - 1) : buf;
}

function createByteCappedChunks(maxBytes) {
  const chunks = [];
  let bytes = 0;
  let truncated = false;
  return {
    push(chunk) {
      if (bytes >= maxBytes) {
        truncated = true;
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - bytes;
      if (buf.length <= remaining) {
        chunks.push(buf);
        bytes += buf.length;
      } else {
        chunks.push(buf.subarray(0, remaining));
        bytes = maxBytes;
        truncated = true;
      }
    },
    toString() {
      if (chunks.length === 0) return '';
      const raw = Buffer.concat(chunks, bytes);
      const safe = truncated ? trimIncompleteUtf8Tail(raw) : raw;
      return safe.toString('utf8');
    },
  };
}

function assertAbortSignal(signal, label = 'signal') {
  if (signal === null || signal === undefined) return;
  if (
    typeof signal !== 'object'
    || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function'
    || typeof signal.removeEventListener !== 'function'
  ) {
    throw new TypeError(`${label} must be an AbortSignal`);
  }
}

function assertOptionalStringPath(val, label) {
  if (val === undefined || val === null) return null;
  if (typeof val !== 'string' || !val.trim()) {
    throw new TypeError(`${label} must be a non-empty string or null`);
  }
  return val.trim();
}

function createAbortError(signal, fallback = 'Video plate operation aborted') {
  const reason = signal?.reason;
  const msg = reason instanceof Error
    ? (reason.message || fallback)
    : (reason ? String(reason) : fallback);
  const err = new Error(msg, reason !== undefined ? { cause: reason } : undefined);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function killChildSafely(child) {
  const pid = child?.pid;
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
      return;
    } catch {
      // fall through to direct kill
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // ignore already-exited process
  }
}

function parseFiniteNumber(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string' && !val.trim()) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function parseRational(str) {
  if (typeof str !== 'string' || !str.trim()) return null;
  const s = str.trim();
  if (s.includes('/')) {
    const [numStr, denStr] = s.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
    const val = num / den;
    return Number.isFinite(val) ? val : null;
  }
  const val = Number(s);
  return Number.isFinite(val) ? val : null;
}

async function validatePlatePath(videoPath) {
  if (typeof videoPath !== 'string' || !videoPath.trim()) {
    throw new TypeError('videoPath must be a non-empty string');
  }
  const trimmed = videoPath.trimStart();
  if (trimmed.includes('\0') || /%00/i.test(trimmed)) {
    throw new RangeError('Invalid video plate path: null byte is forbidden');
  }
  if (ENCODED_UNSAFE_PATH_RE.test(trimmed)) {
    throw new RangeError('Invalid video plate path: encoded traversal or separator is forbidden');
  }
  assertNoExtendedOrDevicePrefix(trimmed, 'video plate path');
  if (UNC_PATH_RE.test(trimmed)) {
    throw new RangeError('Invalid video plate path: UNC network paths are forbidden');
  }
  validateRawSegments(trimmed, 'video plate path');
  const resolved = path.resolve(trimmed);
  walkRejectSymlinksBelow(resolved, null, 'video plate path', { includeLeaf: true });
  const lst = await fs.lstat(resolved);
  if (lst.isSymbolicLink()) {
    throw new Error(`Refusing symlink video plate input "${resolved}"`);
  }
  if (!lst.isFile()) {
    throw new Error(`Video plate input "${resolved}" is not a regular file`);
  }
  if (lst.size <= 0) {
    throw new Error(`Video plate input "${resolved}" is empty`);
  }
  return resolved;
}

function computeScaledEvenDims(srcW, srcH, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / srcW, maxHeight / srcH);
  const width = Math.max(2, Math.min(maxWidth, Math.floor((srcW * scale) / 2) * 2));
  const height = Math.max(2, Math.min(maxHeight, Math.floor((srcH * scale) / 2) * 2));
  return { width, height };
}

/**
 * Probe local video plate stream metadata via ffprobe with bounded output,
 * timeout, and AbortSignal cancellation.
 */
export async function probeVideoPlate(videoPath, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, PROBE_OPTS_KEYS, 'probeVideoPlate.opts');
  }
  const o = opts ?? {};
  const signal = o.signal ?? null;
  assertAbortSignal(signal, 'probeVideoPlate.signal');
  if (signal && signal.aborted) throw createAbortError(signal);
  const timeoutMs = o.probeTimeoutMs !== undefined
    ? assertIntRange(o.probeTimeoutMs, 1, MAX_PROBE_TIMEOUT_MS, 'probeTimeoutMs')
    : 15_000;
  const ffprobeExplicit = assertOptionalStringPath(o.ffprobePath, 'probeVideoPlate.ffprobePath');

  const resolvedPath = await validatePlatePath(videoPath);
  if (signal && signal.aborted) throw createAbortError(signal);
  const ffprobePath = await discoverFfprobeBinary(ffprobeExplicit);
  if (signal && signal.aborted) throw createAbortError(signal);

  const stdoutChunks = [];
  let stdoutBytes = 0;
  const stderrBuf = createByteCappedChunks(MAX_PLATE_STDERR_BYTES);
  let aborted = false;
  let timedOut = false;
  let fatalErr = null;

  const child = spawn(
    ffprobePath,
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', resolvedPath],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    },
  );

  let timer = null;
  const onAbort = () => {
    aborted = true;
    killChildSafely(child);
  };
  let exitCode;
  try {
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    timer = setTimeout(() => {
      timedOut = true;
      killChildSafely(child);
    }, timeoutMs);

    exitCode = await new Promise((resolve, reject) => {
      child.stderr.on('error', () => {
        // Ignore teardown pipe errors on kill
      });
      child.stdout.on('error', (err) => {
        if (aborted || timedOut || fatalErr) return;
        fatalErr = err;
        killChildSafely(child);
      });
      child.stderr.on('data', (chunk) => stderrBuf.push(chunk));
      child.stdout.on('data', (chunk) => {
        if (aborted || timedOut || fatalErr) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stdoutBytes + buf.length > MAX_PROBE_STDOUT_BYTES) {
          fatalErr = new RangeError(`ffprobe output exceeded ${MAX_PROBE_STDOUT_BYTES} bytes`);
          killChildSafely(child);
          return;
        }
        stdoutChunks.push(buf);
        stdoutBytes += buf.length;
      });
      child.on('error', (err) => reject(err));
      child.on('close', (code) => resolve(code));
    });
  } catch (err) {
    killChildSafely(child);
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }

  if (aborted) throw createAbortError(signal);
  if (timedOut) throw new Error(`ffprobe timed out after ${timeoutMs}ms probing "${resolvedPath}"`);
  if (fatalErr) throw fatalErr;
  if (exitCode !== 0) {
    const detail = stderrBuf.toString().trim();
    throw new Error(`ffprobe failed (exit ${exitCode})${detail ? `: ${detail}` : ''}`);
  }

  const json = JSON.parse(Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8'));
  const streams = Array.isArray(json.streams) ? json.streams : [];
  const v = streams.find((s) => s.codec_type === 'video') || null;
  if (!v) throw new Error(`Video plate "${resolvedPath}" has no video stream`);
  const width = parseFiniteNumber(v.width);
  const height = parseFiniteNumber(v.height);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error(`Video plate "${resolvedPath}" has invalid dimensions (${width}x${height})`);
  }
  const avgFps = parseRational(v.avg_frame_rate);
  const rFps = parseRational(v.r_frame_rate);
  const fps = avgFps && avgFps > 0 ? avgFps : (rFps && rFps > 0 ? rFps : 30);
  const duration = parseFiniteNumber(json.format?.duration) ?? parseFiniteNumber(v.duration) ?? 0;
  const nbFrames = parseFiniteNumber(v.nb_frames);
  const frameCount = nbFrames && nbFrames > 0
    ? Math.trunc(nbFrames)
    : (duration > 0 ? Math.max(1, Math.round(duration * fps)) : null);

  return Object.freeze({
    path: resolvedPath,
    width: Math.trunc(width),
    height: Math.trunc(height),
    fps,
    duration,
    frameCount,
    codec: v.codec_name ?? null,
    pixFmt: v.pix_fmt ?? null,
  });
}

async function runFfmpegRawVideoDecode(ffmpegPath, resolvedPath, vfFilter, frameCountCap, outW, outH, { timeoutMs, signal }) {
  assertAbortSignal(signal, 'runFfmpegRawVideoDecode.signal');
  if (signal && signal.aborted) throw createAbortError(signal);
  const frameBytes = outW * outH * 4;
  const args = [
    '-hide_banner',
    '-loglevel', 'error',
    '-nostdin',
    '-i', resolvedPath,
    '-vf', vfFilter,
    '-fps_mode', 'passthrough',
    '-frames:v', String(frameCountCap),
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    'pipe:1',
  ];

  const frames = [];
  let pendingChunks = [];
  let pendingBytes = 0;
  const stderrBuf = createByteCappedChunks(MAX_PLATE_STDERR_BYTES);
  let aborted = false;
  let timedOut = false;
  let capReached = false;
  let fatalErr = null;
  let capKillTimer = null;

  const child = spawn(ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

  let timer = null;
  const onAbort = () => {
    aborted = true;
    killChildSafely(child);
  };
  let exitCode;
  try {
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    timer = setTimeout(() => {
      timedOut = true;
      killChildSafely(child);
    }, timeoutMs);

    exitCode = await new Promise((resolve, reject) => {
      child.stderr.on('error', () => {
        // Ignore teardown pipe errors
      });
      child.stdout.on('error', (err) => {
        if (aborted || timedOut || capReached || fatalErr) return;
        fatalErr = err;
        killChildSafely(child);
      });
      child.stderr.on('data', (chunk) => stderrBuf.push(chunk));
      child.stdout.on('data', (chunk) => {
        if (aborted || timedOut || capReached || fatalErr) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        pendingChunks.push(buf);
        pendingBytes += buf.length;
        while (pendingBytes >= frameBytes) {
          const combined = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks, pendingBytes);
          const copy = new Uint8ClampedArray(frameBytes);
          copy.set(combined.subarray(0, frameBytes));
          frames.push(copy);
          const remainder = combined.subarray(frameBytes);
          pendingChunks = remainder.length > 0 ? [remainder] : [];
          pendingBytes = remainder.length;
          if (frames.length >= frameCountCap) {
            capReached = true;
            if (timer !== null) {
              clearTimeout(timer);
              timer = null;
            }
            // Let `-frames:v` exit cleanly without synchronous taskkill; kill only if still alive after grace window.
            if (capKillTimer === null && child.exitCode === null && child.signalCode === null) {
              capKillTimer = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                  killChildSafely(child);
                }
              }, 250);
              capKillTimer.unref?.();
            }
            return;
          }
        }
      });
      child.on('error', (err) => reject(err));
      child.on('close', (code) => resolve(code));
    });
  } catch (err) {
    killChildSafely(child);
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (capKillTimer !== null) clearTimeout(capKillTimer);
    if (signal) signal.removeEventListener('abort', onAbort);
    pendingChunks = [];
    pendingBytes = 0;
  }

  if (aborted) throw createAbortError(signal);
  if (timedOut) throw new Error(`FFmpeg video plate decode timed out after ${timeoutMs}ms`);
  if (fatalErr) throw fatalErr;
  if (!capReached && exitCode !== 0) {
    const detail = stderrBuf.toString().trim();
    throw new Error(`FFmpeg video plate decode failed (exit ${exitCode})${detail ? `: ${detail}` : ''}`);
  }
  return frames;
}

/**
 * Decode a bounded contiguous frame range `[startFrame, startFrame + count)` as RGBA buffers.
 */
export async function decodeVideoPlateFrames(videoPath, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, DECODE_OPTS_KEYS, 'decodeVideoPlateFrames.opts');
  }
  const o = opts ?? {};
  const maxWidth = assertIntRange(o.maxWidth ?? HARD_MAX_PLATE_WIDTH, 2, HARD_MAX_PLATE_WIDTH, 'maxWidth');
  const maxHeight = assertIntRange(o.maxHeight ?? HARD_MAX_PLATE_HEIGHT, 2, HARD_MAX_PLATE_HEIGHT, 'maxHeight');
  const startFrame = assertIntRange(o.startFrame ?? 0, 0, 10_000_000, 'startFrame');
  const maxFrames = assertIntRange(o.maxFrames ?? 60, 1, HARD_MAX_DECODE_FRAMES, 'maxFrames');
  const timeoutMs = o.decodeTimeoutMs !== undefined
    ? assertIntRange(o.decodeTimeoutMs, 1, MAX_DECODE_TIMEOUT_MS, 'decodeTimeoutMs')
    : 60_000;
  const signal = o.signal ?? null;
  assertAbortSignal(signal, 'decodeVideoPlateFrames.signal');
  const ffprobeExplicit = assertOptionalStringPath(o.ffprobePath, 'decodeVideoPlateFrames.ffprobePath');
  const ffmpegExplicit = assertOptionalStringPath(o.ffmpegPath, 'decodeVideoPlateFrames.ffmpegPath');

  const probe = await probeVideoPlate(videoPath, {
    ffprobePath: ffprobeExplicit,
    probeTimeoutMs: o.probeTimeoutMs,
    signal,
  });
  const ffmpegPath = await discoverFfmpegBinary(ffmpegExplicit);
  const { width, height } = computeScaledEvenDims(probe.width, probe.height, maxWidth, maxHeight);
  const totalBytes = width * height * 4 * maxFrames;
  if (totalBytes > HARD_MAX_TOTAL_DECODE_BYTES) {
    throw new RangeError(
      `Requested decode buffer (${totalBytes} bytes for ${maxFrames}x ${width}x${height} RGBA) exceeds cap (${HARD_MAX_TOTAL_DECODE_BYTES} bytes)`,
    );
  }
  const endExclusive = startFrame + maxFrames;
  const vf = `select='gte(n\\,${startFrame})*lt(n\\,${endExclusive})',scale=${width}:${height}:flags=bilinear`;

  const rawFrames = await runFfmpegRawVideoDecode(
    ffmpegPath,
    probe.path,
    vf,
    maxFrames,
    width,
    height,
    { timeoutMs, signal },
  );
  if (rawFrames.length === 0) {
    throw new RangeError(`No frames decoded starting at frame ${startFrame} from "${probe.path}"`);
  }

  return {
    probe,
    width,
    height,
    startFrame,
    frames: rawFrames.map((rgba, idx) => ({
      frame: startFrame + idx,
      width,
      height,
      rgba,
    })),
  };
}

/**
 * Decode a single exact frame index from a local video plate as an RGBA `Uint8ClampedArray`.
 */
export async function decodeVideoPlateFrame(videoPath, frameIndex, opts = {}) {
  assertIntRange(frameIndex, 0, 10_000_000, 'frameIndex');
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, DECODE_OPTS_KEYS, 'decodeVideoPlateFrame.opts');
  }
  const res = await decodeVideoPlateFrames(videoPath, {
    ...(opts ?? {}),
    startFrame: frameIndex,
    maxFrames: 1,
  });
  return res.frames[0];
}

/**
 * Deterministic bounded LRU RGBA frame cache for frame-accurate local video plates.
 */
export class VideoPlateCache {
  constructor(videoPath, opts = {}) {
    if (typeof videoPath !== 'string' || !videoPath.trim()) {
      throw new TypeError('VideoPlateCache videoPath must be a non-empty string');
    }
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, CACHE_CTOR_OPTS_KEYS, 'VideoPlateCache.opts');
    }
    const o = opts ?? {};
    this._rawPath = videoPath;
    this._resolvedPath = null;
    this._probe = null;
    this._ffmpegPath = null;
    this._ffprobePath = assertOptionalStringPath(o.ffprobePath, 'VideoPlateCache.ffprobePath');
    this._ffmpegExplicit = assertOptionalStringPath(o.ffmpegPath, 'VideoPlateCache.ffmpegPath');
    this.maxWidth = assertIntRange(o.maxWidth ?? HARD_MAX_PLATE_WIDTH, 2, HARD_MAX_PLATE_WIDTH, 'maxWidth');
    this.maxHeight = assertIntRange(o.maxHeight ?? HARD_MAX_PLATE_HEIGHT, 2, HARD_MAX_PLATE_HEIGHT, 'maxHeight');
    this.maxCachedFrames = assertIntRange(o.maxCachedFrames ?? 16, 1, HARD_MAX_CACHED_FRAMES, 'maxCachedFrames');
    this.probeTimeoutMs = o.probeTimeoutMs !== undefined
      ? assertIntRange(o.probeTimeoutMs, 1, MAX_PROBE_TIMEOUT_MS, 'probeTimeoutMs')
      : 15_000;
    this.decodeTimeoutMs = o.decodeTimeoutMs !== undefined
      ? assertIntRange(o.decodeTimeoutMs, 1, MAX_DECODE_TIMEOUT_MS, 'decodeTimeoutMs')
      : 60_000;
    this._cache = new Map();
    this._initState = null;
    this._inFlightFrames = new Map();
    this._activeControllers = new Set();
    this._hits = 0;
    this._misses = 0;
    this._evictions = 0;
    this._closed = false;
  }

  get stats() {
    return Object.freeze({
      hits: this._hits,
      misses: this._misses,
      evictions: this._evictions,
      size: this._cache.size,
      maxCachedFrames: this.maxCachedFrames,
    });
  }

  has(frameIndex) {
    if (this._closed) throw new Error('VideoPlateCache is closed');
    return this._cache.has(frameIndex);
  }

  _awaitSharedWithSignal(entry, callerSignal, onRejectIfClosed = true, onEmpty = null) {
    entry.waiters += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      entry.waiters -= 1;
    };

    if (!callerSignal) {
      return entry.promise.then(
        (val) => {
          release();
          if (onRejectIfClosed && this._closed) throw new Error('VideoPlateCache is closed');
          return val;
        },
        (err) => {
          release();
          throw err;
        },
      );
    }

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        release();
        if (entry.waiters === 0) {
          onEmpty?.();
          entry.controller.abort(callerSignal.reason);
        }
        reject(createAbortError(callerSignal));
      };
      if (callerSignal.aborted) {
        onAbort();
        return;
      }
      callerSignal.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (val) => {
          callerSignal.removeEventListener('abort', onAbort);
          if (released) return;
          release();
          if (onRejectIfClosed && this._closed) {
            reject(new Error('VideoPlateCache is closed'));
            return;
          }
          resolve(val);
        },
        (err) => {
          callerSignal.removeEventListener('abort', onAbort);
          if (released) return;
          release();
          reject(err);
        },
      );
    });
  }

  async init(opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, CACHE_INIT_OPTS_KEYS, 'VideoPlateCache.init.opts');
    }
    const signal = opts?.signal ?? null;
    assertAbortSignal(signal, 'VideoPlateCache.init.signal');
    if (this._closed) throw new Error('VideoPlateCache is closed');
    if (signal && signal.aborted) throw createAbortError(signal);
    if (this._probe) return this._probe;

    if (!this._initState || this._initState.controller.signal.aborted) {
      const controller = new AbortController();
      this._activeControllers.add(controller);
      const state = { controller, waiters: 0, promise: null };
      state.promise = (async () => {
        try {
          const probe = await probeVideoPlate(this._rawPath, {
            ffprobePath: this._ffprobePath,
            probeTimeoutMs: this.probeTimeoutMs,
            signal: controller.signal,
          });
          if (this._closed) throw new Error('VideoPlateCache is closed');
          if (controller.signal.aborted) throw createAbortError(controller.signal);
          const ffmpegPath = await discoverFfmpegBinary(this._ffmpegExplicit);
          if (this._closed) throw new Error('VideoPlateCache is closed');
          if (controller.signal.aborted) throw createAbortError(controller.signal);
          this._probe = probe;
          this._resolvedPath = probe.path;
          this._ffmpegPath = ffmpegPath;
          return probe;
        } finally {
          this._activeControllers.delete(controller);
          if (this._initState === state) this._initState = null;
        }
      })();
      this._initState = state;
    }

    const activeState = this._initState;
    const res = await this._awaitSharedWithSignal(activeState, signal, true, () => {
      if (this._initState === activeState) this._initState = null;
    });
    if (this._closed) throw new Error('VideoPlateCache is closed');
    return res;
  }

  /**
   * Fetch and cache a decoded RGBA frame by index.
   * When `opts.clone === true`, returns an independent copy of `rgba`.
   * By default (`clone: false`), returns a shared frozen cache entry whose
   * `rgba` TypedArray MUST be treated as read-only by callers.
   */
  async getFrame(frameIndex, opts = {}) {
    if (this._closed) throw new Error('VideoPlateCache is closed');
    const idx = assertIntRange(frameIndex, 0, 10_000_000, 'frameIndex');
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, CACHE_GET_OPTS_KEYS, 'VideoPlateCache.getFrame.opts');
    }
    const signal = opts?.signal ?? null;
    assertAbortSignal(signal, 'VideoPlateCache.getFrame.signal');
    if (opts?.clone !== undefined && typeof opts.clone !== 'boolean') {
      throw new TypeError('VideoPlateCache.getFrame.clone must be a boolean');
    }
    const clone = opts?.clone === true;
    if (signal && signal.aborted) throw createAbortError(signal);

    if (this._cache.has(idx)) {
      const hit = this._cache.get(idx);
      this._cache.delete(idx);
      this._cache.set(idx, hit);
      this._hits += 1;
      return clone
        ? { frame: hit.frame, width: hit.width, height: hit.height, rgba: new Uint8ClampedArray(hit.rgba) }
        : hit;
    }

    const probe = await this.init({ signal });
    if (this._closed) throw new Error('VideoPlateCache is closed');
    if (signal && signal.aborted) throw createAbortError(signal);
    if (probe.frameCount !== null && idx >= probe.frameCount) {
      throw new RangeError(`Requested frame ${idx} exceeds video plate frameCount (${probe.frameCount})`);
    }

    if (this._cache.has(idx)) {
      const hit = this._cache.get(idx);
      this._cache.delete(idx);
      this._cache.set(idx, hit);
      this._hits += 1;
      return clone
        ? { frame: hit.frame, width: hit.width, height: hit.height, rgba: new Uint8ClampedArray(hit.rgba) }
        : hit;
    }

    let inFlight = this._inFlightFrames.get(idx);
    if (!inFlight || inFlight.controller.signal.aborted) {
      this._misses += 1;
      const controller = new AbortController();
      this._activeControllers.add(controller);
      const { width, height } = computeScaledEvenDims(probe.width, probe.height, this.maxWidth, this.maxHeight);
      const vf = `select='eq(n\\,${idx})',scale=${width}:${height}:flags=bilinear`;
      inFlight = { controller, waiters: 0, promise: null };
      inFlight.promise = (async () => {
        try {
          const decoded = await runFfmpegRawVideoDecode(
            this._ffmpegPath,
            this._resolvedPath,
            vf,
            1,
            width,
            height,
            { timeoutMs: this.decodeTimeoutMs, signal: controller.signal },
          );
          if (this._closed) throw new Error('VideoPlateCache is closed');
          if (controller.signal.aborted) throw createAbortError(controller.signal);
          if (decoded.length === 0) {
            throw new RangeError(`Frame ${idx} could not be decoded from video plate "${this._resolvedPath}"`);
          }

          const entry = Object.freeze({
            frame: idx,
            width,
            height,
            rgba: decoded[0],
          });
          if (this._cache.size >= this.maxCachedFrames) {
            const oldestKey = this._cache.keys().next().value;
            if (oldestKey !== undefined) {
              this._cache.delete(oldestKey);
              this._evictions += 1;
            }
          }
          this._cache.set(idx, entry);
          return entry;
        } finally {
          this._activeControllers.delete(controller);
          if (this._inFlightFrames.get(idx) === inFlight) {
            this._inFlightFrames.delete(idx);
          }
        }
      })();
      this._inFlightFrames.set(idx, inFlight);
    }

    const activeInFlight = inFlight;
    const entry = await this._awaitSharedWithSignal(activeInFlight, signal, true, () => {
      if (this._inFlightFrames.get(idx) === activeInFlight) {
        this._inFlightFrames.delete(idx);
      }
    });
    if (this._closed) throw new Error('VideoPlateCache is closed');
    return clone
      ? { frame: entry.frame, width: entry.width, height: entry.height, rgba: new Uint8ClampedArray(entry.rgba) }
      : entry;
  }

  clear() {
    this._cache.clear();
  }

  close() {
    this._closed = true;
    this._cache.clear();
    const controllers = [...this._activeControllers];
    this._activeControllers.clear();
    this._inFlightFrames.clear();
    this._initState = null;
    for (const ctrl of controllers) {
      try {
        ctrl.abort(new Error('VideoPlateCache is closed'));
      } catch {
        // ignore
      }
    }
  }
}

export function createVideoPlateCache(videoPath, opts = {}) {
  return new VideoPlateCache(videoPath, opts);
}

export default {
  HARD_MAX_PLATE_WIDTH,
  HARD_MAX_PLATE_HEIGHT,
  HARD_MAX_CACHED_FRAMES,
  HARD_MAX_DECODE_FRAMES,
  HARD_MAX_TOTAL_DECODE_BYTES,
  MAX_PLATE_STDERR_BYTES,
  probeVideoPlate,
  decodeVideoPlateFrames,
  decodeVideoPlateFrame,
  VideoPlateCache,
  createVideoPlateCache,
};

/**
 * Node-Only Bounded FFmpeg Video-to-Motion Extractor (`VideoMotionExtractor`) — Wave 13 Milestone 4 (`W13-M4` / `ADR-070`)
 *
 * - STRICTLY Node-only (imports `node:child_process`, `node:fs/promises`, `node:path`).
 * - NEVER imported by `src/index.js` or any file under `src/primitives/*`.
 * - Incrementally streams FFmpeg `rawvideo` `rgba` frames from `stdout` (holds `< 1` partial frame
 *   in RAM) with hard resource caps (`maxWidth <= 320`, `maxHeight <= 180`, `maxFrames <= 600`).
 * - Supports deterministic `AbortSignal` cancellation with orphan-free process termination.
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  discoverFfmpegBinary,
  discoverFfprobeBinary,
} from './ffmpeg-muxer.js';
import {
  extractSilhouetteFeaturesFromRgba,
  retargetSilhouetteStreamToMotion,
  validateRetargetSidecarOptions,
} from '../primitives/motion-retargeter.js';

const HARD_MAX_WIDTH = 320;
const HARD_MAX_HEIGHT = 180;
const HARD_MAX_FRAMES = 600;
const MAX_STDERR_BYTES = 8192;
const MAX_PROBE_STDOUT_BYTES = 16 * 1024 * 1024;
const MAX_PROBE_TIMEOUT_MS = 120_000;
const MIN_RGBA_FRAME_BYTES = 2 * 2 * 4;

export const VIDEO_EXTRACTOR_DEFAULTS = Object.freeze({
  maxWidth: 160,
  maxHeight: 90,
  maxFrames: 300,
  targetFps: 30,
  threshold: 28,
  startSec: 0,
  mode: 'auto',
  darkForeground: false,
});

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || Math.abs(n) < 1e-12 ? 0 : n;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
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

async function probeMediaAbortable(mediaPath, { ffprobePath, timeoutMs, signal }) {
  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }
  const stdoutChunks = [];
  let stdoutBytes = 0;
  const stderrBuf = createByteCappedChunks(MAX_STDERR_BYTES);
  let aborted = false;
  let timedOut = false;
  let fatalErr = null;

  const child = spawn(
    ffprobePath,
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mediaPath],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    },
  );

  const onAbort = () => {
    aborted = true;
    killChildSafely(child);
  };
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    killChildSafely(child);
  }, timeoutMs);

  const exitCode = await new Promise((resolve, reject) => {
    child.stderr.on('error', () => {
      // Ignore pipe teardown errors during abort/timeout kill.
    });
    child.stdout.on('error', (err) => {
      if (aborted || timedOut || fatalErr) return;
      fatalErr = err;
      killChildSafely(child);
    });
    child.stderr.on('data', (chunk) => {
      stderrBuf.push(chunk);
    });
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
    child.on('error', (err) => {
      reject(err);
    });
    child.on('close', (code) => {
      resolve(code);
    });
  }).finally(() => {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  });

  if (aborted) {
    throw createAbortError(signal);
  }
  if (timedOut) {
    throw new Error(`ffprobe timed out after ${timeoutMs}ms probing "${mediaPath}"`);
  }
  if (fatalErr) {
    throw fatalErr;
  }
  if (exitCode !== 0) {
    const detail = stderrBuf.toString().trim();
    throw new Error(`ffprobe failed (exit ${exitCode})${detail ? `: ${detail}` : ''}`);
  }

  const json = JSON.parse(Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8'));
  const streams = Array.isArray(json.streams) ? json.streams : [];
  const v = streams.find((s) => s.codec_type === 'video') || null;
  const a = streams.find((s) => s.codec_type === 'audio') || null;
  const avgFps = v ? parseRational(v.avg_frame_rate) : null;
  const rFps = v ? parseRational(v.r_frame_rate) : null;
  const fps = avgFps && avgFps > 0 ? avgFps : rFps;
  const width = parseFiniteNumber(v?.width);
  const height = parseFiniteNumber(v?.height);
  const formatDur = parseFiniteNumber(json.format?.duration);
  const vDur = v ? (parseFiniteNumber(v.duration) ?? formatDur) : null;
  const aDur = a ? (parseFiniteNumber(a.duration) ?? formatDur) : null;
  return {
    width,
    height,
    fps,
    duration: formatDur ?? vDur ?? aDur ?? 0,
    hasVideo: Boolean(v),
  };
}

function assertIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function assertFiniteRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
    throw new RangeError(`${label} must be a finite number in [${min}, ${max}], got ${val}`);
  }
  return normZero(val);
}

function createAbortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(reason ? String(reason) : 'Video motion extraction aborted');
  err.name = 'AbortError';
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

function medianUint8(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

function estimateBorderBackgroundRgb(frameBuf, width, height) {
  const rs = [];
  const gs = [];
  const bs = [];
  const pushIfOpaque = (idx) => {
    if (frameBuf[idx + 3] === 0) return;
    rs.push(frameBuf[idx]);
    gs.push(frameBuf[idx + 1]);
    bs.push(frameBuf[idx + 2]);
  };
  for (let x = 0; x < width; x += 1) {
    pushIfOpaque(x * 4);
    if (height > 1) pushIfOpaque(((height - 1) * width + x) * 4);
  }
  for (let y = 1; y < height - 1; y += 1) {
    pushIfOpaque((y * width) * 4);
    if (width > 1) pushIfOpaque((y * width + (width - 1)) * 4);
  }
  if (rs.length === 0) return [0, 0, 0];
  return [medianUint8(rs), medianUint8(gs), medianUint8(bs)];
}

function validateBackgroundOption(mode, bg) {
  if (mode === 'background' && !bg) {
    throw new RangeError('background mode requires opts.backgroundRgba');
  }
  if (bg === null || bg === undefined) return;
  const isColorTuple = Array.isArray(bg) && (bg.length === 3 || bg.length === 4);
  const isBgBuffer = bg instanceof Uint8Array || bg instanceof Uint8ClampedArray;
  if (!isColorTuple && !isBgBuffer) {
    throw new TypeError('opts.backgroundRgba must be an [r, g, b, a?] array or RGBA buffer matching width*height*4');
  }
  if (isColorTuple) {
    for (let i = 0; i < bg.length; i += 1) {
      if (typeof bg[i] !== 'number' || !Number.isFinite(bg[i]) || bg[i] < 0 || bg[i] > 255) {
        throw new RangeError(`opts.backgroundRgba[${i}] must be a finite number in [0, 255], got ${bg[i]}`);
      }
    }
  } else if (bg.length < MIN_RGBA_FRAME_BYTES) {
    throw new RangeError(
      `opts.backgroundRgba buffer too short: got ${bg.length} bytes, expected >= ${MIN_RGBA_FRAME_BYTES} for minimum 2x2 RGBA frame`,
    );
  }
}

async function validateRegularVideoFile(videoPath) {
  if (typeof videoPath !== 'string' || !videoPath.trim()) {
    throw new TypeError('videoPath must be a non-empty string');
  }
  const resolved = path.resolve(videoPath.trim());
  const lst = await fs.lstat(resolved);
  if (lst.isSymbolicLink()) {
    throw new Error(`Refusing symlink video input "${resolved}"`);
  }
  const st = await fs.stat(resolved);
  if (!st.isFile()) {
    throw new Error(`Video input "${resolved}" is not a regular file`);
  }
  if (st.size <= 0) {
    throw new Error(`Video input "${resolved}" is empty`);
  }
  return resolved;
}

/**
 * Incrementally extract bounded deterministic silhouette motion features from a local video file.
 */
export async function extractVideoMotionFeatures(videoPath, opts = {}) {
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('extractVideoMotionFeatures opts must be a plain object');
  }
  const o = opts ?? {};
  const signal = o.signal ?? null;
  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }

  const maxWidth = assertIntRange(o.maxWidth ?? VIDEO_EXTRACTOR_DEFAULTS.maxWidth, 2, HARD_MAX_WIDTH, 'maxWidth');
  const maxHeight = assertIntRange(o.maxHeight ?? VIDEO_EXTRACTOR_DEFAULTS.maxHeight, 2, HARD_MAX_HEIGHT, 'maxHeight');
  const maxFrames = assertIntRange(o.maxFrames ?? VIDEO_EXTRACTOR_DEFAULTS.maxFrames, 1, HARD_MAX_FRAMES, 'maxFrames');
  const targetFps = assertFiniteRange(o.targetFps ?? VIDEO_EXTRACTOR_DEFAULTS.targetFps, 1, 60, 'targetFps');
  const threshold = assertFiniteRange(o.threshold ?? VIDEO_EXTRACTOR_DEFAULTS.threshold, 0, 255, 'threshold');
  const startSec = assertFiniteRange(o.startSec ?? VIDEO_EXTRACTOR_DEFAULTS.startSec, 0, 86_400, 'startSec');
  const durationSec = o.durationSec !== undefined && o.durationSec !== null
    ? assertFiniteRange(o.durationSec, 1e-3, 86_400, 'durationSec')
    : null;
  const probeTimeoutMs = o.probeTimeoutMs !== undefined
    ? assertIntRange(o.probeTimeoutMs, 1, MAX_PROBE_TIMEOUT_MS, 'probeTimeoutMs')
    : 15_000;
  const mode = o.mode ?? VIDEO_EXTRACTOR_DEFAULTS.mode;
  if (mode !== 'auto' && mode !== 'luminance' && mode !== 'background') {
    throw new RangeError(`Invalid mode "${mode}"; expected 'auto', 'luminance', or 'background'`);
  }
  if (o.darkForeground !== undefined && typeof o.darkForeground !== 'boolean') {
    throw new TypeError(`darkForeground must be a boolean, got ${typeof o.darkForeground}`);
  }
  const darkForeground = o.darkForeground === true;
  const effectiveBgInput = o.backgroundRgba ?? null;
  validateBackgroundOption(mode, effectiveBgInput);

  const resolvedPath = await validateRegularVideoFile(videoPath);
  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }

  const ffprobePath = await discoverFfprobeBinary(o.ffprobePath ?? null);
  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }
  const ffmpegPath = await discoverFfmpegBinary(o.ffmpegPath ?? null);
  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }
  const probe = await probeMediaAbortable(resolvedPath, {
    ffprobePath,
    timeoutMs: probeTimeoutMs,
    signal,
  });
  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }

  if (!probe.hasVideo || !Number.isFinite(probe.width) || probe.width <= 0 || !Number.isFinite(probe.height) || probe.height <= 0) {
    throw new Error(`Input media "${resolvedPath}" has no valid video stream`);
  }
  if (!Number.isFinite(probe.duration) || probe.duration <= 0) {
    throw new Error(`Input media "${resolvedPath}" has zero or invalid duration (${probe.duration})`);
  }
  if (startSec >= probe.duration) {
    throw new RangeError(`startSec (${startSec}) must be < media duration (${probe.duration})`);
  }

  const scale = Math.min(1, maxWidth / probe.width, maxHeight / probe.height);
  const outW = Math.max(2, Math.min(maxWidth, Math.floor((probe.width * scale) / 2) * 2));
  const outH = Math.max(2, Math.min(maxHeight, Math.floor((probe.height * scale) / 2) * 2));
  const frameBytes = outW * outH * 4;
  if (
    effectiveBgInput
    && (effectiveBgInput instanceof Uint8Array || effectiveBgInput instanceof Uint8ClampedArray)
    && effectiveBgInput.length < frameBytes
  ) {
    throw new RangeError(`opts.backgroundRgba buffer too short: got ${effectiveBgInput.length} bytes, expected >= ${frameBytes} for ${outW}x${outH}`);
  }

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (startSec > 0) args.push('-ss', String(startSec));
  args.push('-i', resolvedPath);
  if (durationSec !== null) args.push('-t', String(durationSec));
  args.push(
    '-frames:v', String(maxFrames),
    '-vf', `fps=${targetFps},scale=${outW}:${outH}:flags=bilinear`,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    'pipe:1',
  );

  let effectiveBg = o.backgroundRgba ?? null;
  const frames = [];
  let prevCentroidX = null;
  let prevCentroidY = null;
  let maxSpeed = 0;
  let speedSum = 0;
  let activeFrames = 0;
  let peakFrame = 0;

  let pendingChunks = [];
  let pendingBytes = 0;
  const stderrBuf = createByteCappedChunks(MAX_STDERR_BYTES);
  let aborted = false;
  let capReached = false;
  let fatalErr = null;

  const consumeFrameBuffer = (frameBuf) => {
    const frameIdx = frames.length;
    if (frameIdx === 0 && mode === 'auto' && !effectiveBg) {
      effectiveBg = estimateBorderBackgroundRgb(frameBuf, outW, outH);
    }
    const featMode = mode === 'auto' ? 'background' : mode;
    const feat = extractSilhouetteFeaturesFromRgba(frameBuf, outW, outH, {
      mode: featMode,
      backgroundRgba: effectiveBg,
      threshold,
      darkForeground,
    });
    const velocityX = feat.centroidX !== null && prevCentroidX !== null
      ? normZero(feat.centroidX - prevCentroidX)
      : 0;
    const velocityY = feat.centroidY !== null && prevCentroidY !== null
      ? normZero(feat.centroidY - prevCentroidY)
      : 0;
    const speed = normZero(Math.hypot(velocityX, velocityY));
    prevCentroidX = feat.centroidX;
    prevCentroidY = feat.centroidY;

    if (feat.coverage > 0 && speed > 1e-3) {
      activeFrames += 1;
    }
    speedSum += speed;
    if (speed > maxSpeed) {
      maxSpeed = speed;
      peakFrame = frameIdx;
    }

    frames.push(Object.freeze({
      frame: frameIdx,
      timeSec: normZero(startSec + frameIdx / targetFps),
      coverage: feat.coverage,
      centroidX: feat.centroidX,
      centroidY: feat.centroidY,
      bbox: feat.bbox ? Object.freeze(feat.bbox) : null,
      principalAxisRad: feat.principalAxisRad,
      eccentricity: feat.eccentricity,
      velocityX,
      velocityY,
      speed,
    }));
  };

  if (signal && signal.aborted) {
    throw createAbortError(signal);
  }
  const child = spawn(ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

  const onAbort = () => {
    aborted = true;
    killChildSafely(child);
  };
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  const exitCode = await new Promise((resolve, reject) => {
    child.stderr.on('error', () => {
      // Ignore pipe teardown errors during abort/cap termination.
    });
    child.stdout.on('error', (err) => {
      if (aborted || capReached || fatalErr) return;
      fatalErr = err;
      killChildSafely(child);
    });
    child.stderr.on('data', (chunk) => {
      stderrBuf.push(chunk);
    });

    child.stdout.on('data', (chunk) => {
      if (aborted || capReached || fatalErr) return;
      try {
        pendingChunks.push(chunk);
        pendingBytes += chunk.length;
        while (pendingBytes >= frameBytes) {
          const combined = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks, pendingBytes);
          const frameSlice = combined.subarray(0, frameBytes);
          const remainder = combined.subarray(frameBytes);
          pendingChunks = remainder.length > 0 ? [remainder] : [];
          pendingBytes = remainder.length;
          consumeFrameBuffer(frameSlice);
          if (frames.length >= maxFrames) {
            capReached = true;
            killChildSafely(child);
            return;
          }
        }
      } catch (err) {
        fatalErr = err;
        killChildSafely(child);
      }
    });

    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(code);
    });
  }).finally(() => {
    if (signal) signal.removeEventListener('abort', onAbort);
    pendingChunks = [];
    pendingBytes = 0;
  });

  if (aborted) {
    throw createAbortError(signal);
  }
  if (fatalErr) {
    throw fatalErr;
  }
  if (!capReached && exitCode !== 0) {
    const detail = stderrBuf.toString().trim();
    throw new Error(`FFmpeg video motion extraction failed (exit ${exitCode})${detail ? `: ${detail}` : ''}`);
  }
  if (frames.length === 0) {
    throw new Error(`No frames decoded from video "${resolvedPath}"`);
  }

  const envelope = Object.freeze({
    maxSpeed: normZero(maxSpeed),
    meanSpeed: normZero(speedSum / frames.length),
    activeFrames,
    peakFrame,
  });

  return Object.freeze({
    sourceRef: nfc(path.basename(resolvedPath)),
    width: outW,
    height: outH,
    fps: targetFps,
    sourceFps: normZero(probe.fps ?? targetFps),
    sourceWidth: probe.width,
    sourceHeight: probe.height,
    frameCount: frames.length,
    frames: Object.freeze(frames),
    envelope,
  });
}

/**
 * Extract bounded video silhouette features and retarget directly to a validated
 * `fremion.motion/v2` sidecar ready for `<stem>.motion.json`.
 */
export async function extractVideoToMotionSidecar(videoPath, opts = {}) {
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw new TypeError('extractVideoToMotionSidecar opts must be a plain object');
  }
  const o = opts ?? {};
  // Validate all retargeting & sidecar options up-front before touching disk or spawning ffprobe/ffmpeg.
  validateRetargetSidecarOptions(o, {
    rigId: 'actor_1',
    layerId: 'retarget_silhouette',
    layerName: 'Silhouette Motion',
    sourceRef: 'video-silhouette.mp4',
  });
  const features = await extractVideoMotionFeatures(videoPath, o);
  return retargetSilhouetteStreamToMotion(features, {
    ...o,
    sourceRef: o.sourceRef ?? features.sourceRef,
  });
}

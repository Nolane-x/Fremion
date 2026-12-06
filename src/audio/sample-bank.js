/**
 * Deterministic Audio Sample Bank & Resampler (Browser + Node ESM)
 * ZERO static node:* imports — safe to import directly in Browser Studio.
 * In Node, dynamically loads node:fs/promises, node:path, and node:child_process
 * to decode .wav via decodeWav() and .mp3/.ogg/.flac/.m4a/.aac via local ffmpeg.
 * In Browser, decodes via fetch() + AudioContext.decodeAudioData().
 */

import { clamp } from '../core/easing.js';
import { decodeWav } from './wav-encoder.js';

export const SUPPORTED_AUDIO_EXTENSIONS = Object.freeze([
  '.wav',
  '.mp3',
  '.ogg',
  '.flac',
  '.m4a',
  '.aac',
]);

function isNodeRuntime() {
  return (
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node)
  );
}

function getExtension(filePath) {
  const clean = String(filePath ?? '').split('?')[0].split('#')[0];
  const dot = clean.lastIndexOf('.');
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  if (dot <= slash) return '';
  return clean.slice(dot).toLowerCase();
}

function normalizeSlash(p) {
  return String(p ?? '').replace(/\\/g, '/');
}

/**
 * Deterministic channel resampler supporting Catmull-Rom 4-point cubic and linear interpolation.
 * `rate > 1` speeds up / raises pitch (shorter output); `rate < 1` slows down / lowers pitch.
 */
export function resampleChannel(input, rate, mode = 'cubic') {
  if (!input || typeof input.length !== 'number') {
    throw new TypeError('resampleChannel requires a Float32Array or array-like input');
  }
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError(`resampleChannel requires positive finite rate, got ${rate}`);
  }
  const inLen = input.length;
  if (inLen === 0) return new Float32Array(0);
  if (Math.abs(rate - 1) < 1e-12) {
    return input instanceof Float32Array ? new Float32Array(input) : Float32Array.from(input);
  }

  const outLen = Math.max(1, Math.round(inLen / rate));
  const out = new Float32Array(outLen);
  const useLinear = mode === 'linear';

  for (let i = 0; i < outLen; i++) {
    const pos = i * rate;
    if (pos >= inLen - 1) {
      const v = input[inLen - 1];
      out[i] = Number.isFinite(v) ? v : 0;
      continue;
    }

    const i1 = Math.floor(pos);
    const t = pos - i1;

    if (useLinear) {
      const i2 = Math.min(inLen - 1, i1 + 1);
      const y0 = Number.isFinite(input[i1]) ? input[i1] : 0;
      const y1 = Number.isFinite(input[i2]) ? input[i2] : 0;
      out[i] = y0 + (y1 - y0) * t;
    } else {
      // Catmull-Rom 4-point cubic interpolation
      const i0 = Math.max(0, i1 - 1);
      const i2 = Math.min(inLen - 1, i1 + 1);
      const i3 = Math.min(inLen - 1, i1 + 2);
      const p0 = Number.isFinite(input[i0]) ? input[i0] : 0;
      const p1 = Number.isFinite(input[i1]) ? input[i1] : 0;
      const p2 = Number.isFinite(input[i2]) ? input[i2] : 0;
      const p3 = Number.isFinite(input[i3]) ? input[i3] : 0;

      const t2 = t * t;
      const t3 = t2 * t;
      const val =
        0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
      out[i] = Number.isFinite(val) ? val : 0;
    }
  }

  return out;
}

/**
 * Apply deterministic resampling (pitch / playbackRate / sampleRate conversion),
 * volume gain, and stereo-preserving equal-power pan to a stereo buffer.
 * At pan = 0, L/R channels are preserved identically at unity gain.
 * At pan = -1, right[i] === 0; at pan = +1, left[i] === 0.
 */
export function transformStereoBuffer(buffer, opts = {}) {
  if (!buffer || !buffer.left) {
    throw new TypeError('transformStereoBuffer requires { left, right?, sampleRate }');
  }

  const srcRate = buffer.sampleRate ?? 48000;
  const targetSampleRate = opts.targetSampleRate ?? srcRate;
  const pitch = clamp(
    Number.isFinite(opts.playbackRate ?? opts.pitch)
      ? (opts.playbackRate ?? opts.pitch)
      : 1.0,
    0.25,
    4.0
  );
  const volume = clamp(Number.isFinite(opts.volume) ? opts.volume : 1.0, 0, 4.0);
  const pan = clamp(Number.isFinite(opts.pan) ? opts.pan : 0, -1, 1);
  const interpolation = opts.interpolation === 'linear' ? 'linear' : 'cubic';

  const effectiveRate = pitch * (srcRate / targetSampleRate);
  const srcL = buffer.left;
  const srcR = buffer.right ?? buffer.left;

  const resL = resampleChannel(srcL, effectiveRate, interpolation);
  const resR = srcR === srcL ? resL : resampleChannel(srcR, effectiveRate, interpolation);
  const len = Math.min(resL.length, resR.length);

  // Stereo-preserving equal-power balance:
  // pan = 0 -> (1, 1); pan = -1 -> (1, 0); pan = +1 -> (0, 1)
  const gainL =
    pan > 0 ? (pan >= 1 ? 0 : Math.cos(pan * Math.PI * 0.5)) : 1.0;
  const gainR =
    pan < 0 ? (pan <= -1 ? 0 : Math.cos(-pan * Math.PI * 0.5)) : 1.0;

  const left = new Float32Array(len);
  const right = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    const l = resL[i] * volume * gainL;
    const r = resR[i] * volume * gainR;
    left[i] = gainL === 0 ? 0 : l;
    right[i] = gainR === 0 ? 0 : r;
  }

  return {
    left,
    right,
    sampleRate: targetSampleRate,
    channels: 2,
    durationSec: len / targetSampleRate,
  };
}

async function decodeWithFfmpegNode(filePath, targetSampleRate, ffmpegBin, explicitFfmpegPath = null) {
  const { spawn } = await import('node:child_process');
  const envFfmpeg = typeof process !== 'undefined' ? process.env?.FFMPEG_PATH?.trim() : '';
  const initialBin = explicitFfmpegPath || envFfmpeg || ffmpegBin || 'ffmpeg';

  const args = [
    '-v',
    'error',
    '-i',
    filePath,
    '-f',
    'f32le',
    '-acodec',
    'pcm_f32le',
    '-ar',
    String(targetSampleRate),
    '-ac',
    '2',
    'pipe:1',
  ];

  const runSpawn = (bin) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks = [];
      const errChunks = [];
      child.stdout.on('data', (chunk) => outChunks.push(chunk));
      child.stderr.on('data', (chunk) => errChunks.push(chunk));
      child.on('error', (err) => {
        const wrapped = new Error(`Failed to spawn ffmpeg (${bin}) for "${filePath}": ${err.message}`, {
          cause: err,
        });
        wrapped.code = err.code;
        reject(wrapped);
      });
      child.on('close', (code) => {
        if (code !== 0) {
          const stderrText = Buffer.concat(errChunks).toString('utf8').trim();
          reject(new Error(`ffmpeg exited with code ${code} decoding "${filePath}": ${stderrText}`));
          return;
        }
        resolve(Buffer.concat(outChunks));
      });
    });

  let stdoutBuf;
  try {
    stdoutBuf = await runSpawn(initialBin);
  } catch (err) {
    if (err?.code === 'ENOENT' && !explicitFfmpegPath) {
      const { discoverFfmpegBinary } = await import('../render/ffmpeg-muxer.js');
      const discovered = await discoverFfmpegBinary();
      stdoutBuf = await runSpawn(discovered);
    } else {
      throw err;
    }
  }

  // Use DataView over Uint8Array so byteOffset % 4 never throws RangeError
  const u8 = new Uint8Array(stdoutBuf.buffer, stdoutBuf.byteOffset, stdoutBuf.byteLength);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const totalFrames = Math.floor(u8.byteLength / 8); // 2 channels * 4 bytes (f32le)
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  for (let i = 0; i < totalFrames; i++) {
    const off = i * 8;
    const l = view.getFloat32(off, true);
    const r = view.getFloat32(off + 4, true);
    left[i] = Number.isFinite(l) ? l : 0;
    right[i] = Number.isFinite(r) ? r : 0;
  }

  return {
    left,
    right,
    sampleRate: targetSampleRate,
    channels: 2,
    durationSec: totalFrames / targetSampleRate,
  };
}

export class SampleBank {
  constructor(opts = {}) {
    this.sampleRate = Math.round(opts.sampleRate ?? 48000);
    this.baseDir = opts.baseDir ?? null;
    this.audioContext = opts.audioContext ?? null;
    this._hasCustomFetchFn = typeof opts.fetchFn === 'function';
    this.fetchFn = opts.fetchFn ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    this._explicitFfmpegPath = opts.ffmpegPath != null && String(opts.ffmpegPath).trim()
      ? String(opts.ffmpegPath).trim()
      : null;
    this.ffmpegPath = opts.ffmpegPath ?? 'ffmpeg';

    this._cache = new Map();     // canonical key -> buffer
    this._aliases = new Map();   // stem / relPath / absPath -> canonical key
    this._pendingPaths = new Map(); // canonical key -> source path/url (for lazy decode)
    this._registeredPaths = new Map(); // canonical key -> persistent source path/url (for reload: true)
  }

  _normalizeKey(idOrPath) {
    return normalizeSlash(String(idOrPath ?? '').trim());
  }

  _resolveCanonicalKey(idOrPath) {
    const raw = String(idOrPath ?? '').trim();
    if (!raw) return null;
    if (this._cache.has(raw) || this._pendingPaths.has(raw)) return raw;
    const norm = this._normalizeKey(raw);
    if (this._cache.has(norm) || this._pendingPaths.has(norm)) return norm;
    if (this._aliases.has(raw)) return this._aliases.get(raw);
    if (this._aliases.has(norm)) return this._aliases.get(norm);
    return null;
  }

  has(idOrPath) {
    const key = this._resolveCanonicalKey(idOrPath);
    return key !== null && (this._cache.has(key) || this._pendingPaths.has(key));
  }

  get(idOrPath) {
    const key = this._resolveCanonicalKey(idOrPath);
    return key ? this._cache.get(key) : undefined;
  }

  list() {
    const keys = new Set([...this._cache.keys(), ...this._pendingPaths.keys()]);
    return Array.from(keys).sort();
  }

  clear() {
    this._cache.clear();
    this._aliases.clear();
    this._pendingPaths.clear();
    this._registeredPaths.clear();
  }

  registerBuffer(id, buffer) {
    if (!id || typeof id !== 'string') {
      throw new TypeError('SampleBank.registerBuffer requires a non-empty string id');
    }
    if (!buffer || !buffer.left) {
      throw new TypeError('SampleBank.registerBuffer requires { left, right?, sampleRate }');
    }
    const normId = this._normalizeKey(id);
    const srcRate = buffer.sampleRate ?? this.sampleRate;
    const rightSrc = buffer.right ?? buffer.left;
    let left;
    let right;
    if (srcRate !== this.sampleRate) {
      const ratio = srcRate / this.sampleRate;
      left = resampleChannel(buffer.left, ratio, 'cubic');
      right = rightSrc === buffer.left ? new Float32Array(left) : resampleChannel(rightSrc, ratio, 'cubic');
    } else {
      left = buffer.left instanceof Float32Array ? buffer.left : Float32Array.from(buffer.left);
      right = rightSrc instanceof Float32Array ? rightSrc : Float32Array.from(rightSrc);
    }

    const entry = {
      id: normId,
      left,
      right,
      sampleRate: this.sampleRate,
      channels: 2,
      durationSec: left.length / this.sampleRate,
      sourcePath: buffer.sourcePath ?? null,
    };
    this._cache.set(normId, entry);
    this._aliases.set(normId, normId);
    if (entry.sourcePath) {
      this._aliases.set(this._normalizeKey(entry.sourcePath), normId);
      this._registeredPaths.set(normId, entry.sourcePath);
    }
    return entry;
  }

  async _decodeNodeFile(filePath) {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    let localInput = filePath;
    if (/^file:/i.test(localInput)) {
      const { fileURLToPath } = await import('node:url');
      localInput = fileURLToPath(localInput);
    }

    const resolved = path.isAbsolute(localInput) || !this.baseDir
      ? path.resolve(localInput)
      : path.resolve(this.baseDir, localInput);

    await fs.access(resolved);
    const ext = getExtension(resolved);

    let decoded;
    if (ext === '.wav') {
      try {
        const bytes = await fs.readFile(resolved);
        decoded = decodeWav(bytes);
        if (decoded.sampleRate !== this.sampleRate) {
          const ratio = decoded.sampleRate / this.sampleRate;
          const left = resampleChannel(decoded.left, ratio, 'cubic');
          const right = resampleChannel(decoded.right, ratio, 'cubic');
          decoded = {
            left,
            right,
            sampleRate: this.sampleRate,
            channels: 2,
            durationSec: left.length / this.sampleRate,
          };
        }
      } catch {
        decoded = await decodeWithFfmpegNode(resolved, this.sampleRate, this.ffmpegPath, this._explicitFfmpegPath);
      }
    } else {
      decoded = await decodeWithFfmpegNode(resolved, this.sampleRate, this.ffmpegPath, this._explicitFfmpegPath);
    }

    return {
      ...decoded,
      sourcePath: resolved,
    };
  }

  async _decodeBrowserUrl(url, opts = {}) {
    const fetchFn = opts.fetchFn ?? this.fetchFn;
    const ctx = opts.audioContext ?? this.audioContext;
    if (typeof fetchFn !== 'function') {
      throw new Error(`SampleBank cannot load "${url}": no fetch implementation available`);
    }
    if (!ctx || typeof ctx.decodeAudioData !== 'function') {
      throw new Error(`SampleBank cannot decode "${url}": no AudioContext.decodeAudioData available`);
    }

    const res = await fetchFn(url);
    if (!res || (res.ok === false)) {
      throw new Error(`Failed to fetch audio asset "${url}": HTTP ${res?.status ?? 'unknown'}`);
    }
    const arrayBuffer = await res.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
    const srcRate = audioBuffer.sampleRate || this.sampleRate;

    let left;
    let right;
    if (srcRate !== this.sampleRate) {
      const ratio = srcRate / this.sampleRate;
      left = resampleChannel(ch0, ratio, 'cubic');
      right = ch1 === ch0 ? new Float32Array(left) : resampleChannel(ch1, ratio, 'cubic');
    } else {
      left = new Float32Array(ch0);
      right = new Float32Array(ch1);
    }

    return {
      left,
      right,
      sampleRate: this.sampleRate,
      channels: 2,
      durationSec: left.length / this.sampleRate,
      sourcePath: url,
    };
  }

  async loadSample(idOrPath, opts = {}) {
    const existingKey = this._resolveCanonicalKey(idOrPath);
    if (existingKey && this._cache.has(existingKey) && !opts.reload) {
      return this._cache.get(existingKey);
    }

    const pendingPath = existingKey ? this._pendingPaths.get(existingKey) : null;
    const registeredPath = existingKey ? this._registeredPaths.get(existingKey) : null;
    const cachedSourcePath = existingKey ? this._cache.get(existingKey)?.sourcePath : null;
    const targetPath = pendingPath || registeredPath || cachedSourcePath || idOrPath;
    if (!targetPath || typeof targetPath !== 'string') {
      throw new TypeError(`SampleBank.loadSample requires a valid id or path, got ${String(idOrPath)}`);
    }

    const isWebUrl = /^(https?:|blob:|data:)/i.test(targetPath);
    const isFileUrl = /^file:/i.test(targetPath);
    const forceBrowser = Boolean(opts.forceBrowserDecode || opts.fetchFn || this._hasCustomFetchFn);
    const hasKnownLocal = Boolean(
      pendingPath || (registeredPath && !/^(https?:|blob:|data:)/i.test(registeredPath))
    );
    const useNodeFile =
      isNodeRuntime() &&
      !isWebUrl &&
      (!forceBrowser || ((hasKnownLocal || isFileUrl) && !opts.forceBrowserDecode));

    const decoded = useNodeFile
      ? await this._decodeNodeFile(targetPath)
      : await this._decodeBrowserUrl(targetPath, opts);

    const cacheKey = existingKey ?? this._normalizeKey(idOrPath);
    const entry = this.registerBuffer(cacheKey, decoded);
    if (decoded.sourcePath) {
      this._aliases.set(this._normalizeKey(decoded.sourcePath), cacheKey);
      this._registeredPaths.set(cacheKey, decoded.sourcePath);
    }
    this._pendingPaths.delete(cacheKey);
    return entry;
  }

  async scanSampleDir(dirPath, opts = {}) {
    if (!isNodeRuntime()) {
      throw new Error('SampleBank.scanSampleDir is only supported in Node runtime');
    }
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const recursive = opts.recursive ?? true;
    const preload = opts.preload ?? true;
    const rootDir = path.resolve(dirPath);
    if (!this.baseDir) {
      this.baseDir = rootDir;
    }

    const discovered = [];
    const walk = async (dir) => {
      const dirents = await fs.readdir(dir, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const d of dirents) {
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (recursive) await walk(full);
        } else if (d.isFile()) {
          const ext = getExtension(d.name);
          if (SUPPORTED_AUDIO_EXTENSIONS.includes(ext)) {
            const rel = normalizeSlash(path.relative(rootDir, full));
            const stem = path.basename(d.name, ext);
            discovered.push({ rel, stem, full, ext });
          }
        }
      }
    };

    await walk(rootDir);

    // Track stem collisions so only unambiguous stems register as bare aliases
    const stemCounts = new Map();
    for (const item of discovered) {
      stemCounts.set(item.stem, (stemCounts.get(item.stem) ?? 0) + 1);
    }

    const results = [];
    for (const item of discovered) {
      this._pendingPaths.set(item.rel, item.full);
      this._registeredPaths.set(item.rel, item.full);
      this._aliases.set(item.rel, item.rel);
      this._aliases.set(normalizeSlash(item.full), item.rel);
      if (stemCounts.get(item.stem) === 1) {
        this._aliases.set(item.stem, item.rel);
      }

      if (preload) {
        const buf = await this.loadSample(item.rel);
        results.push({
          id: item.rel,
          stem: item.stem,
          path: item.full,
          sampleRate: buf.sampleRate,
          channels: buf.channels,
          durationSec: buf.durationSec,
          left: buf.left,
          right: buf.right,
        });
      } else {
        results.push({
          id: item.rel,
          stem: item.stem,
          path: item.full,
          sampleRate: this.sampleRate,
          channels: 2,
          durationSec: null,
        });
      }
    }

    return results;
  }

  renderSample(idOrBuffer, opts = {}) {
    const buf =
      typeof idOrBuffer === 'string' ? this.get(idOrBuffer) : idOrBuffer;
    if (!buf) {
      throw new Error(`Sample "${String(idOrBuffer)}" is not loaded in SampleBank`);
    }
    return transformStereoBuffer(buf, {
      ...opts,
      targetSampleRate: opts.targetSampleRate ?? this.sampleRate,
    });
  }
}

export async function scanSampleDir(dirPath, opts = {}) {
  const bank = opts.bank instanceof SampleBank ? opts.bank : new SampleBank(opts);
  return bank.scanSampleDir(dirPath, opts);
}

export async function loadSample(idOrPath, opts = {}) {
  const bank = opts.bank instanceof SampleBank ? opts.bank : new SampleBank(opts);
  return bank.loadSample(idOrPath, opts);
}

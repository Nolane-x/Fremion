/**
 * Decoupled VoiceoverAdapter Contract & Built-in Implementations
 * Supports class instances and plain ESM module objects ({ id, synthesize, listVoices? }).
 */

import { deriveSeed } from '../core/prng.js';
import {
  autoSlackVoiceoverSchedule,
  validateVoiceoverSchedule,
} from '../core/timeline.js';
import { decodeWav, encodeWav } from './wav-encoder.js';

const GRAPHEME_SEGMENTER = new Intl.Segmenter('vi', { granularity: 'grapheme' });

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function isNodeRuntime() {
  return (
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node)
  );
}

function encodeBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < u8.length; i += 3) {
    const b0 = u8[i];
    const hasB1 = i + 1 < u8.length;
    const hasB2 = i + 2 < u8.length;
    const b1 = hasB1 ? u8[i + 1] : 0;
    const b2 = hasB2 ? u8[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 63];
    out += BASE64_ALPHABET[(triple >>> 12) & 63];
    out += hasB1 ? BASE64_ALPHABET[(triple >>> 6) & 63] : '=';
    out += hasB2 ? BASE64_ALPHABET[triple & 63] : '=';
  }
  return out;
}

function decodeBase64(b64) {
  const clean = String(b64 ?? '').replace(/[\r\n\s]/g, '');
  if (!clean) return new Uint8Array(0);
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const outLen = Math.floor((clean.length * 3) / 4) - pad;
  const out = new Uint8Array(Math.max(0, outLen));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i]);
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1]);
    const c2 = clean[i + 2] === '=' ? 0 : BASE64_ALPHABET.indexOf(clean[i + 2]);
    const c3 = clean[i + 3] === '=' ? 0 : BASE64_ALPHABET.indexOf(clean[i + 3]);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error('Invalid base64 audio payload');
    }
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (p < out.length) out[p++] = (triple >>> 16) & 0xff;
    if (p < out.length) out[p++] = (triple >>> 8) & 0xff;
    if (p < out.length) out[p++] = triple & 0xff;
  }
  return out;
}

export class VoiceoverAdapterError extends Error {
  constructor(message, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(message, safeOpts.cause ? { cause: safeOpts.cause } : undefined);
    this.name = 'VoiceoverAdapterError';
    this.adapterId = safeOpts.adapterId ?? 'unknown';
    this.status = safeOpts.status ?? null;
    this.attempts = safeOpts.attempts ?? 1;
    this.retryable = Boolean(safeOpts.retryable ?? false);
    if (safeOpts.cause !== undefined) {
      this.cause = safeOpts.cause;
    }
  }
}

export function validateSynthesisRequest(req) {
  if (!req || typeof req !== 'object') {
    throw new TypeError('VoiceoverAdapter.synthesize requires a request object');
  }
  const text = String(req.text ?? '').normalize('NFC');
  const language = req.language ?? 'vi';
  if (typeof language !== 'string' || language.trim().length === 0) {
    throw new TypeError(`VoiceoverAdapter.synthesize requires a valid language, got ${language}`);
  }
  const speed = req.speed ?? 1.0;
  if (!Number.isFinite(speed) || speed <= 0) {
    throw new RangeError(`VoiceoverAdapter.synthesize speed must be > 0, got ${speed}`);
  }
  const inMemoryOnly = Boolean(req.inMemoryOnly ?? false);
  if (isNodeRuntime() && !inMemoryOnly && (!req.outputDir || typeof req.outputDir !== 'string' || req.outputDir.trim().length === 0)) {
    throw new TypeError('VoiceoverAdapter.synthesize requires a non-empty outputDir');
  }
  return {
    ...req,
    text,
    language,
    speed,
    inMemoryOnly,
    voiceId: req.voiceId ?? undefined,
    outputDir: typeof req.outputDir === 'string' ? req.outputDir : '',
  };
}

export function assertVoiceoverResult(res) {
  if (!res || typeof res !== 'object') {
    throw new TypeError('VoiceoverAdapter result must be an object');
  }
  if (typeof res.audioPath !== 'string' || res.audioPath.trim().length === 0) {
    throw new TypeError(`VoiceoverAdapter result requires non-empty audioPath, got ${res.audioPath}`);
  }
  if (!Number.isFinite(res.durationSec) || res.durationSec <= 0) {
    throw new RangeError(`VoiceoverAdapter result requires durationSec > 0, got ${res.durationSec}`);
  }
  if (!Number.isFinite(res.sampleRate) || res.sampleRate <= 0) {
    throw new RangeError(`VoiceoverAdapter result requires sampleRate > 0, got ${res.sampleRate}`);
  }
  if (res.wordTimings !== undefined) {
    if (!Array.isArray(res.wordTimings)) {
      throw new TypeError('VoiceoverAdapter result wordTimings must be an array when present');
    }
    for (const wt of res.wordTimings) {
      if (
        !wt ||
        typeof wt.word !== 'string' ||
        !Number.isFinite(wt.start) ||
        !Number.isFinite(wt.end) ||
        wt.end < wt.start
      ) {
        throw new TypeError(`Invalid wordTiming entry: ${JSON.stringify(wt)}`);
      }
    }
  }
  return res;
}

export function assertVoiceoverAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('VoiceoverAdapter must be an object or class instance');
  }
  if (typeof adapter.id !== 'string' || adapter.id.trim().length === 0) {
    throw new TypeError('VoiceoverAdapter requires a non-empty string "id"');
  }
  if (typeof adapter.synthesize !== 'function') {
    throw new TypeError(`VoiceoverAdapter "${adapter.id}" must implement synthesize(req)`);
  }
  if (adapter.listVoices !== undefined && typeof adapter.listVoices !== 'function') {
    throw new TypeError(`VoiceoverAdapter "${adapter.id}" listVoices must be a function when defined`);
  }
  return adapter;
}

export class VoiceoverAdapter {
  constructor(id = 'voiceover-adapter') {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new TypeError('VoiceoverAdapter requires a non-empty id');
    }
    this._id = id;
  }

  get id() {
    return this._id;
  }

  async synthesize(_req) {
    throw new Error(`VoiceoverAdapter "${this._id}" must implement synthesize()`);
  }

  async listVoices() {
    return [];
  }
}

async function probeAudioWithFfprobe(filePath, ffprobePath = 'ffprobe') {
  if (!isNodeRuntime()) {
    throw new VoiceoverAdapterError(
      'probeAudioWithFfprobe requires a Node.js runtime with child_process access',
      { adapterId: 'ffprobe', retryable: false }
    );
  }
  const { spawn } = await import('node:child_process');
  const bin =
    (typeof process !== 'undefined' && process.env?.FFPROBE_PATH) ||
    ffprobePath ||
    'ffprobe';
  const args = [
    '-v',
    'error',
    '-show_entries',
    'stream=sample_rate,duration:format=duration',
    '-of',
    'json',
    filePath,
  ];

  const stdout = await new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe failed (${code}): ${Buffer.concat(err).toString('utf8')}`));
        return;
      }
      resolve(Buffer.concat(out).toString('utf8'));
    });
  });

  const parsed = JSON.parse(stdout);
  const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : null;
  const sampleRate = Number(stream?.sample_rate) || 48000;
  const durationSec = Number(stream?.duration ?? parsed?.format?.duration) || 0;
  return { sampleRate, durationSec };
}

async function inspectAudioMetadata(filePath, ffprobePath = 'ffprobe', fallbackSampleRate = 48000) {
  if (!isNodeRuntime()) {
    throw new VoiceoverAdapterError(
      'inspectAudioMetadata requires a Node.js runtime with filesystem access',
      { adapterId: 'voiceover-adapter', retryable: false }
    );
  }
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.wav') {
    try {
      const bytes = await fs.readFile(filePath);
      const decoded = decodeWav(bytes);
      return {
        sampleRate: decoded.sampleRate,
        durationSec: decoded.durationSec,
      };
    } catch {
      // Fall through to ffprobe for exotic WAVs
    }
  }
  try {
    const probed = await probeAudioWithFfprobe(filePath, ffprobePath);
    if (probed.durationSec > 0) return probed;
  } catch {
    // Fallback below if ffprobe unavailable
  }
  return { sampleRate: fallbackSampleRate, durationSec: 0 };
}

export class MockSilentVoiceAdapter extends VoiceoverAdapter {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(safeOpts.id ?? 'mock-silent');
    this.sampleRate = Math.round(safeOpts.sampleRate ?? 48000);
    this.wordsPerMinuteVi = safeOpts.wordsPerMinuteVi ?? 185;
    this.wordsPerMinuteEn = safeOpts.wordsPerMinuteEn ?? 165;
    this.minDurationSec = safeOpts.minDurationSec ?? 0.25;
    this.inMemoryOnly = Boolean(safeOpts.inMemoryOnly ?? false);
  }

  async listVoices() {
    return [
      { id: 'mock-vi-north-1', name: 'Mock Vietnamese (Silent)', language: 'vi' },
      { id: 'mock-en-us-1', name: 'Mock English (Silent)', language: 'en' },
    ];
  }

  async synthesize(req) {
    let valid;
    try {
      const reqWithMode = req && typeof req === 'object'
        ? { ...req, inMemoryOnly: Boolean(req.inMemoryOnly ?? this.inMemoryOnly) }
        : req;
      valid = validateSynthesisRequest(reqWithMode);
    } catch (err) {
      throw new VoiceoverAdapterError(err.message, {
        adapterId: this.id,
        retryable: false,
        cause: err,
      });
    }

    const { text, language, voiceId = `${language}-default`, speed, outputDir, inMemoryOnly } = valid;

    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
    const wpm = language.toLowerCase().startsWith('vi')
      ? this.wordsPerMinuteVi
      : this.wordsPerMinuteEn;
    const stepSec = 60 / (wpm * speed);
    const durationSec = Math.max(
      this.minDurationSec,
      Number((words.length * stepSec).toFixed(4))
    );

    const totalFrames = Math.max(1, Math.round(durationSec * this.sampleRate));
    const exactDurationSec = Number((totalFrames / this.sampleRate).toFixed(6));
    const silent = new Float32Array(totalFrames);

    const wordTimings = words.map((word, idx) => ({
      word,
      start: Number((idx * stepSec).toFixed(4)),
      end: Number(((idx + 1) * stepSec).toFixed(4)),
    }));

    const hash = deriveSeed(0, `${language}:${voiceId}:${speed}:${trimmed}`)
      .toString(16)
      .padStart(8, '0');
    const safeVoice = String(voiceId).replace(/[^a-zA-Z0-9_-]/g, '_');

    if (inMemoryOnly) {
      return assertVoiceoverResult({
        audioPath: `inline://mock-silent/vo-${language}-${safeVoice}-${words.length}-${hash}`,
        durationSec: exactDurationSec,
        sampleRate: this.sampleRate,
        wordTimings,
        pcm: {
          left: silent,
          right: silent,
          sampleRate: this.sampleRate,
        },
      });
    }

    const wavBytes = encodeWav(
      { left: silent, right: silent, sampleRate: this.sampleRate },
      { sampleRate: this.sampleRate, applyLimiter: false }
    );

    if (!isNodeRuntime()) {
      const audioPath = `data:audio/wav;base64,${encodeBase64(wavBytes)}`;
      return assertVoiceoverResult({
        audioPath,
        durationSec: exactDurationSec,
        sampleRate: this.sampleRate,
        wordTimings,
      });
    }

    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    await fs.mkdir(outputDir, { recursive: true });

    const fileName = `vo-${language}-${safeVoice}-${words.length}-${hash}.wav`;
    const audioPath = path.join(outputDir, fileName);
    await fs.writeFile(audioPath, wavBytes);

    return assertVoiceoverResult({
      audioPath,
      durationSec: exactDurationSec,
      sampleRate: this.sampleRate,
      wordTimings,
    });
  }
}

export class FileAudioVoiceAdapter extends VoiceoverAdapter {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(safeOpts.id ?? 'file-audio');
    this.manifest = safeOpts.manifest ?? {};
    this.baseDir = safeOpts.baseDir ?? null;
    this.ffprobePath = safeOpts.ffprobePath ?? 'ffprobe';
    this.voices = Array.isArray(safeOpts.voices) ? safeOpts.voices : [];
  }

  async listVoices() {
    return this.voices.slice();
  }

  _lookupEntry(req) {
    if (req.audioPath) {
      return {
        audioPath: req.audioPath,
        durationSec: req.durationSec,
        sampleRate: req.sampleRate,
        wordTimings: req.wordTimings,
        timestampsPath: req.timestampsPath,
      };
    }

    const candidates = [
      req.beatId,
      req.voiceId,
      req.text?.normalize('NFC'),
      req.text,
    ].filter((k) => k !== undefined && k !== null && k !== '');

    const getFromManifest = (key) => {
      if (this.manifest instanceof Map) return this.manifest.get(key);
      if (this.manifest && typeof this.manifest === 'object' && Object.hasOwn(this.manifest, key)) {
        return this.manifest[key];
      }
      return undefined;
    };

    for (const key of candidates) {
      const hit = getFromManifest(key);
      if (hit) {
        return typeof hit === 'string' ? { audioPath: hit } : { ...hit };
      }
    }
    return null;
  }

  async synthesize(req) {
    let valid;
    try {
      valid = validateSynthesisRequest(req);
    } catch (err) {
      throw new VoiceoverAdapterError(err.message, {
        adapterId: this.id,
        retryable: false,
        cause: err,
      });
    }

    if (!isNodeRuntime()) {
      throw new VoiceoverAdapterError(
        'FileAudioVoiceAdapter.synthesize requires a Node.js runtime with filesystem access',
        { adapterId: this.id, retryable: false }
      );
    }

    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const entry = this._lookupEntry(valid);
    if (!entry || !entry.audioPath) {
      throw new VoiceoverAdapterError(
        `No matching audio file entry found in FileAudioVoiceAdapter for beatId="${valid.beatId ?? ''}" voiceId="${valid.voiceId ?? ''}"`,
        { adapterId: this.id, retryable: false }
      );
    }

    const resolvedAudio =
      path.isAbsolute(entry.audioPath) || !this.baseDir
        ? path.resolve(entry.audioPath)
        : path.resolve(this.baseDir, entry.audioPath);

    try {
      await fs.access(resolvedAudio);
    } catch (err) {
      throw new VoiceoverAdapterError(
        `Voiceover audio file does not exist or is unreadable: "${resolvedAudio}"`,
        { adapterId: this.id, retryable: false, cause: err }
      );
    }

    let durationSec = entry.durationSec;
    let sampleRate = entry.sampleRate;
    if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
      const meta = await inspectAudioMetadata(resolvedAudio, this.ffprobePath);
      durationSec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : meta.durationSec;
      sampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : meta.sampleRate;
    }

    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      throw new VoiceoverAdapterError(
        `Unable to determine positive audio duration for "${resolvedAudio}"`,
        { adapterId: this.id, retryable: false }
      );
    }

    let wordTimings = entry.wordTimings;
    if (!wordTimings && entry.timestampsPath) {
      const tsPath =
        path.isAbsolute(entry.timestampsPath) || !this.baseDir
          ? path.resolve(entry.timestampsPath)
          : path.resolve(this.baseDir, entry.timestampsPath);
      let parsed;
      try {
        const rawJson = await fs.readFile(tsPath, 'utf8');
        parsed = JSON.parse(rawJson);
      } catch (err) {
        throw new VoiceoverAdapterError(
          `Failed reading timestamps file "${tsPath}": ${err.message}`,
          { adapterId: this.id, retryable: false, cause: err }
        );
      }
      wordTimings = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' ? parsed.wordTimings : undefined);
    }

    const result = {
      audioPath: resolvedAudio,
      durationSec,
      sampleRate,
    };
    if (wordTimings !== undefined) {
      result.wordTimings = wordTimings;
    }

    return assertVoiceoverResult(result);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal, maxRetryAfterMs = 30000, responseDateHeader = null) {
  if (headerVal === undefined || headerVal === null) return null;
  const trimmed = String(headerVal).trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (Number.isFinite(sec) && sec >= 0) {
      return Math.min(maxRetryAfterMs, Math.round(sec * 1000));
    }
    return null;
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    const serverDateMs = responseDateHeader ? Date.parse(String(responseDateHeader)) : NaN;
    const refNowMs = Number.isFinite(serverDateMs)
      ? serverDateMs
      : (typeof performance !== 'undefined' && Number.isFinite(performance.timeOrigin)
        ? Math.round(performance.timeOrigin + performance.now())
        : parsedMs);
    const delta = parsedMs - refNowMs;
    return delta <= 0 ? 0 : Math.min(maxRetryAfterMs, Math.round(delta));
  }

  return null;
}

function extFromContentType(contentType = '', bytes = null) {
  const ct = String(contentType).toLowerCase();
  if (ct.includes('mpeg') || ct.includes('mp3')) return '.mp3';
  if (ct.includes('ogg')) return '.ogg';
  if (ct.includes('flac')) return '.flac';
  if (ct.includes('wav')) return '.wav';
  if (
    bytes &&
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return '.wav';
  }
  return '.wav';
}

export class HttpTtsAdapter extends VoiceoverAdapter {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(safeOpts.id ?? 'http-tts');
    if (!safeOpts.endpoint || typeof safeOpts.endpoint !== 'string') {
      throw new TypeError('HttpTtsAdapter requires an endpoint URL string');
    }
    const parsedUrl = new URL(safeOpts.endpoint);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new RangeError(`HttpTtsAdapter requires http/https endpoint, got ${parsedUrl.protocol}`);
    }

    this.endpoint = safeOpts.endpoint;
    this.voicesEndpoint = safeOpts.voicesEndpoint ?? null;
    this.apiKey = safeOpts.apiKey ?? null;
    this.headers = { ...(safeOpts.headers ?? {}) };
    this.timeoutMs = safeOpts.timeoutMs ?? 15000;
    this.maxRetries = Math.max(0, Math.trunc(safeOpts.maxRetries ?? 2));
    this.retryDelayMs = Math.max(0, safeOpts.retryDelayMs ?? 50);
    this.maxRetryAfterMs = Math.max(0, safeOpts.maxRetryAfterMs ?? 30000);
    this.fetchFn = safeOpts.fetchFn ?? globalThis.fetch?.bind(globalThis);
    this.ffprobePath = safeOpts.ffprobePath ?? 'ffprobe';
    this.defaultSampleRate = Math.round(safeOpts.defaultSampleRate ?? 48000);

    if (typeof this.fetchFn !== 'function') {
      throw new Error('HttpTtsAdapter requires a global or injected fetch function');
    }
  }

  _buildHeaders() {
    const hdrs = {
      'content-type': 'application/json',
      ...this.headers,
    };
    if (this.apiKey && !hdrs.authorization && !hdrs.Authorization) {
      hdrs.authorization = `Bearer ${this.apiKey}`;
    }
    return hdrs;
  }

  async listVoices() {
    if (!this.voicesEndpoint) return [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let status = null;
    try {
      const res = await this.fetchFn(this.voicesEndpoint, {
        method: 'GET',
        headers: this._buildHeaders(),
        signal: controller.signal,
      });
      status = res.status ?? null;
      if (!res.ok) {
        throw new VoiceoverAdapterError(
          `HttpTtsAdapter listVoices failed with HTTP ${res.status}`,
          {
            adapterId: this.id,
            status: res.status,
            attempts: 1,
            retryable: res.status >= 500 || res.status === 429,
          }
        );
      }
      const data = await res.json();
      clearTimeout(timer);
      if (Array.isArray(data)) return data;
      if (data && typeof data === 'object' && Array.isArray(data.voices)) {
        return data.voices;
      }
      return [];
    } catch (err) {
      if (err instanceof VoiceoverAdapterError) {
        throw err;
      }
      const isAbort = err?.name === 'AbortError';
      const isSyntax = err instanceof SyntaxError;
      throw new VoiceoverAdapterError(
        isAbort
          ? `HttpTtsAdapter listVoices timed out after ${this.timeoutMs}ms`
          : isSyntax
            ? `HttpTtsAdapter listVoices received malformed JSON: ${err.message}`
            : `HttpTtsAdapter listVoices failed: ${err?.message ?? String(err)}`,
        {
          adapterId: this.id,
          status,
          attempts: 1,
          retryable: !isSyntax,
          cause: err,
        }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async synthesize(req) {
    let valid;
    try {
      valid = validateSynthesisRequest(req);
    } catch (err) {
      throw new VoiceoverAdapterError(err.message, {
        adapterId: this.id,
        retryable: false,
        cause: err,
      });
    }

    if (!isNodeRuntime()) {
      throw new VoiceoverAdapterError(
        'HttpTtsAdapter.synthesize requires a Node.js runtime to write audio files to outputDir',
        { adapterId: this.id, retryable: false }
      );
    }

    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const { text, language, voiceId, speed, outputDir, beatId } = valid;
    await fs.mkdir(outputDir, { recursive: true });

    const payload = JSON.stringify({
      text,
      language,
      voiceId,
      speed,
      ...(beatId !== undefined ? { beatId } : {}),
    });

    const totalAttempts = 1 + this.maxRetries;
    let lastError = null;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(this.endpoint, {
          method: 'POST',
          headers: this._buildHeaders(),
          body: payload,
          signal: controller.signal,
        });

        if (!res.ok) {
          const retryable = res.status === 429 || res.status >= 500;
          const retryAfterMs =
            res.status === 429
              ? parseRetryAfterMs(
                  res.headers?.get?.('retry-after'),
                  this.maxRetryAfterMs,
                  res.headers?.get?.('date')
                )
              : null;
          const bodySnippet = await res.text().catch(() => '');
          clearTimeout(timer);
          const err = new VoiceoverAdapterError(
            `HttpTtsAdapter HTTP ${res.status}: ${bodySnippet || res.statusText || 'request failed'}`,
            { adapterId: this.id, status: res.status, attempts: attempt, retryable }
          );
          if (!retryable || attempt === totalAttempts) {
            throw err;
          }
          lastError = err;
          const waitMs =
            retryAfterMs !== null
              ? Math.max(retryAfterMs, this.retryDelayMs * attempt)
              : this.retryDelayMs * attempt;
          if (waitMs > 0) await delay(waitMs);
          continue;
        }

        const contentType = res.headers?.get?.('content-type') ?? '';
        const hash = deriveSeed(attempt, `${language}:${voiceId ?? ''}:${speed}:${text}`)
          .toString(16)
          .padStart(8, '0');

        const validateResultOrThrow = (out) => {
          try {
            return assertVoiceoverResult(out);
          } catch (validationErr) {
            throw new VoiceoverAdapterError(validationErr.message, {
              adapterId: this.id,
              status: res.status,
              attempts: attempt,
              retryable: false,
              cause: validationErr,
            });
          }
        };

        if (contentType.toLowerCase().includes('application/json')) {
          let json;
          try {
            json = await res.json();
          } catch (parseErr) {
            clearTimeout(timer);
            if (parseErr instanceof SyntaxError) {
              throw new VoiceoverAdapterError(
                `HttpTtsAdapter received malformed JSON response: ${parseErr.message}`,
                {
                  adapterId: this.id,
                  status: res.status,
                  attempts: attempt,
                  retryable: false,
                  cause: parseErr,
                }
              );
            }
            throw parseErr;
          }
          clearTimeout(timer);
          if (!json || typeof json !== 'object' || Array.isArray(json)) {
            throw new VoiceoverAdapterError(
              'HttpTtsAdapter JSON response must be an object',
              { adapterId: this.id, status: res.status, attempts: attempt, retryable: false }
            );
          }
          let audioPath = json.audioPath;
          let durationSec = json.durationSec;
          let sampleRate = json.sampleRate;

          if (json.audioBase64) {
            const bytes = decodeBase64(json.audioBase64);
            const ext = json.format
              ? `.${String(json.format).replace(/^\./, '')}`
              : extFromContentType('', bytes);
            audioPath = path.join(outputDir, `tts-${language}-${hash}${ext}`);
            await fs.writeFile(audioPath, bytes);
          } else if (audioPath) {
            audioPath = path.resolve(audioPath);
            await fs.access(audioPath);
          } else {
            throw new VoiceoverAdapterError(
              'HttpTtsAdapter JSON response missing both audioBase64 and audioPath',
              { adapterId: this.id, status: res.status, attempts: attempt, retryable: false }
            );
          }

          if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
            const meta = await inspectAudioMetadata(audioPath, this.ffprobePath, this.defaultSampleRate);
            durationSec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : meta.durationSec;
            sampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : meta.sampleRate;
          }

          const out = { audioPath, durationSec, sampleRate };
          if (json.wordTimings !== undefined) out.wordTimings = json.wordTimings;
          return validateResultOrThrow(out);
        }

        // Binary audio response
        const ab = await res.arrayBuffer();
        clearTimeout(timer);
        const bytes = new Uint8Array(ab);
        const ext = extFromContentType(contentType, bytes);
        const audioPath = path.join(outputDir, `tts-${language}-${hash}${ext}`);
        await fs.writeFile(audioPath, bytes);

        const meta = await inspectAudioMetadata(audioPath, this.ffprobePath, this.defaultSampleRate);
        const out = {
          audioPath,
          durationSec: meta.durationSec,
          sampleRate: meta.sampleRate,
        };
        return validateResultOrThrow(out);
      } catch (err) {
        if (err instanceof VoiceoverAdapterError && !err.retryable) {
          throw err;
        }
        const isAbort = err?.name === 'AbortError';
        const isSyntax = err instanceof SyntaxError;
        const wrapped =
          err instanceof VoiceoverAdapterError
            ? err
            : new VoiceoverAdapterError(
                isAbort
                  ? `HttpTtsAdapter request timed out after ${this.timeoutMs}ms`
                  : `HttpTtsAdapter request failed: ${err?.message ?? String(err)}`,
                {
                  adapterId: this.id,
                  status: err?.status ?? null,
                  attempts: attempt,
                  retryable: !isSyntax,
                  cause: err,
                }
              );

        if (!wrapped.retryable) {
          throw wrapped;
        }

        lastError = wrapped;
        if (attempt === totalAttempts) {
          throw wrapped;
        }
        if (this.retryDelayMs > 0) await delay(this.retryDelayMs * attempt);
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new VoiceoverAdapterError('HttpTtsAdapter synthesis failed', { adapterId: this.id });
  }
}

const COMMAND_TEMPLATE_TOKEN_RE = /\{\{(text|voice|language|speed|outPath|timingsPath)\}\}/g;

function isAbsolutePathLike(p) {
  return p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(p);
}

function resolvePathFromBase(baseDir, targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return targetPath;
  if (!baseDir || typeof baseDir !== 'string' || isAbsolutePathLike(targetPath)) {
    return targetPath;
  }
  const useBackslash = baseDir.includes('\\') && !baseDir.includes('/');
  const sep = useBackslash ? '\\' : '/';
  const baseNorm = baseDir.replace(/[\\/]+$/, '');
  let prefix = '';
  let restBase = baseNorm;
  const uncMatch = /^(\\\\[^\\/]+[\\/][^\\/]+)(?:[\\/](.*))?$/.exec(baseNorm);
  const winDrive = /^([a-zA-Z]:)(?:[\\/](.*))?$/.exec(baseNorm);
  if (uncMatch) {
    prefix = uncMatch[1];
    restBase = uncMatch[2] ?? '';
  } else if (winDrive) {
    prefix = winDrive[1];
    restBase = winDrive[2] ?? '';
  } else if (baseNorm.startsWith('/')) {
    prefix = '/';
    restBase = baseNorm.slice(1);
  }
  const stack = restBase ? restBase.split(/[\\/]+/).filter(Boolean) : [];
  for (const part of targetPath.split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!prefix) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  if (prefix === '/') return `/${stack.join('/')}`;
  if (prefix) return stack.length > 0 ? `${prefix}${sep}${stack.join(sep)}` : `${prefix}${sep}`;
  return stack.length > 0 ? stack.join(sep) : '.';
}

function resolveManifestPaths(manifest, baseDir) {
  if (!baseDir || !manifest || typeof manifest !== 'object') return manifest;
  if (manifest instanceof Map) {
    const out = new Map();
    for (const [k, v] of manifest.entries()) {
      if (typeof v === 'string') {
        out.set(k, resolvePathFromBase(baseDir, v));
      } else if (v && typeof v === 'object') {
        out.set(k, {
          ...v,
          ...(typeof v.audioPath === 'string' ? { audioPath: resolvePathFromBase(baseDir, v.audioPath) } : {}),
          ...(typeof v.timestampsPath === 'string'
            ? { timestampsPath: resolvePathFromBase(baseDir, v.timestampsPath) }
            : {}),
        });
      } else {
        out.set(k, v);
      }
    }
    return out;
  }
  const out = {};
  for (const [k, v] of Object.entries(manifest)) {
    if (typeof v === 'string') {
      out[k] = resolvePathFromBase(baseDir, v);
    } else if (v && typeof v === 'object') {
      out[k] = {
        ...v,
        ...(typeof v.audioPath === 'string' ? { audioPath: resolvePathFromBase(baseDir, v.audioPath) } : {}),
        ...(typeof v.timestampsPath === 'string'
          ? { timestampsPath: resolvePathFromBase(baseDir, v.timestampsPath) }
          : {}),
      };
    } else {
      out[k] = v;
    }
  }
  return out;
}

export class CommandTtsAdapter extends VoiceoverAdapter {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(safeOpts.id ?? 'command-tts');

    if (typeof safeOpts.command !== 'string' || safeOpts.command.trim().length === 0) {
      throw new TypeError('CommandTtsAdapter requires a non-empty command string');
    }
    const args = safeOpts.args ?? [];
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
      throw new TypeError('CommandTtsAdapter args must be an array of strings');
    }
    if (safeOpts.cwd !== undefined && safeOpts.cwd !== null && typeof safeOpts.cwd !== 'string') {
      throw new TypeError('CommandTtsAdapter cwd must be a string or null');
    }
    if (
      safeOpts.env !== undefined &&
      safeOpts.env !== null &&
      (typeof safeOpts.env !== 'object' || Array.isArray(safeOpts.env))
    ) {
      throw new TypeError('CommandTtsAdapter env must be a plain object or null');
    }

    const timeoutMs = safeOpts.timeoutMs ?? 60000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError(`CommandTtsAdapter timeoutMs must be > 0, got ${timeoutMs}`);
    }

    const defaultSampleRate = safeOpts.defaultSampleRate ?? 48000;
    if (!Number.isFinite(defaultSampleRate) || defaultSampleRate <= 0) {
      throw new RangeError(`CommandTtsAdapter defaultSampleRate must be > 0, got ${defaultSampleRate}`);
    }

    this.command = safeOpts.command.trim();
    this.args = args.slice();
    this.cwd = safeOpts.cwd ?? null;
    this.env = safeOpts.env ? { ...safeOpts.env } : null;
    this.timeoutMs = timeoutMs;
    this.defaultVoice = safeOpts.defaultVoice ?? null;
    this.voices = Array.isArray(safeOpts.voices) ? safeOpts.voices.slice() : [];
    this.ffprobePath = safeOpts.ffprobePath ?? 'ffprobe';
    this.defaultSampleRate = Math.round(defaultSampleRate);
  }

  async listVoices() {
    return this.voices.slice();
  }

  async synthesize(req) {
    let valid;
    try {
      valid = validateSynthesisRequest(req);
    } catch (err) {
      throw new VoiceoverAdapterError(err.message, {
        adapterId: this.id,
        retryable: false,
        cause: err,
      });
    }

    if (!isNodeRuntime()) {
      throw new VoiceoverAdapterError(
        'CommandTtsAdapter.synthesize requires a Node.js runtime with child_process access',
        { adapterId: this.id, retryable: false }
      );
    }

    const { spawn, execFileSync } = await import('node:child_process');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const text = valid.text.normalize('NFC');
    const language = valid.language;
    const speed = valid.speed;
    const voice = String(valid.voiceId ?? this.defaultVoice ?? '').normalize('NFC');
    const outputDir = valid.outputDir;

    await fs.mkdir(outputDir, { recursive: true });

    const hash = deriveSeed(0, `${language}:${voice}:${speed}:${text}`)
      .toString(16)
      .padStart(8, '0');
    const outPath = path.join(outputDir, `cmd-${language}-${hash}.wav`);
    const timingsPath = path.join(outputDir, `cmd-${language}-${hash}.timings.json`);

    const tokenMap = {
      text,
      voice: String(voice),
      language: String(language),
      speed: String(speed),
      outPath,
      timingsPath,
    };
    const resolvedArgs = this.args.map((arg) =>
      arg.replace(COMMAND_TEMPLATE_TOKEN_RE, (_, key) => tokenMap[key])
    );

    await fs.rm(timingsPath, { force: true }).catch(() => {});

    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const stdoutChunks = [];
        const stderrChunks = [];

        const child = spawn(this.command, resolvedArgs, {
          shell: false,
          windowsHide: true,
          cwd: this.cwd || undefined,
          env: this.env ? { ...process.env, ...this.env } : undefined,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          if (typeof process !== 'undefined' && process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
            try {
              execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                stdio: 'ignore',
                windowsHide: true,
                timeout: 3000,
              });
            } catch {
              // Fall through to child.kill
            }
          }
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore kill errors if process already exited
          }
          reject(
            new VoiceoverAdapterError(
              `CommandTtsAdapter timed out after ${this.timeoutMs}ms`,
              { adapterId: this.id, status: null, retryable: true }
            )
          );
        }, this.timeoutMs);

        child.stdout?.on('data', (chunk) => stdoutChunks.push(chunk));
        child.stderr?.on('data', (chunk) => stderrChunks.push(chunk));

        child.on('error', (err) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          reject(
            new VoiceoverAdapterError(
              `CommandTtsAdapter failed to spawn "${this.command}": ${err.message}`,
              { adapterId: this.id, status: null, retryable: false, cause: err }
            )
          );
        });

        child.on('close', (code) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          if (code !== 0) {
            const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
            const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
            const detail = stderrText || stdoutText || `exit code ${code}`;
            reject(
              new VoiceoverAdapterError(
                `CommandTtsAdapter exited with code ${code}: ${detail}`,
                { adapterId: this.id, status: code, retryable: false }
              )
            );
            return;
          }
          resolve();
        });
      });

      try {
        await fs.access(outPath);
      } catch (err) {
        throw new VoiceoverAdapterError(
          `CommandTtsAdapter did not produce output audio file: "${outPath}"`,
          { adapterId: this.id, retryable: false, cause: err }
        );
      }

      const meta = await inspectAudioMetadata(outPath, this.ffprobePath, this.defaultSampleRate);

      let wordTimings;
      let rawTimings = null;
      try {
        rawTimings = await fs.readFile(timingsPath, 'utf8');
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          throw new VoiceoverAdapterError(
            `CommandTtsAdapter failed reading timings file "${timingsPath}": ${err.message}`,
            { adapterId: this.id, retryable: false, cause: err }
          );
        }
      }

      if (rawTimings !== null) {
        let parsed;
        try {
          parsed = JSON.parse(rawTimings);
        } catch (parseErr) {
          throw new VoiceoverAdapterError(
            `CommandTtsAdapter produced malformed timings JSON: ${parseErr.message}`,
            { adapterId: this.id, retryable: false, cause: parseErr }
          );
        }
        wordTimings = Array.isArray(parsed) ? parsed : parsed?.wordTimings;
        if (!Array.isArray(wordTimings)) {
          throw new VoiceoverAdapterError(
            'CommandTtsAdapter timings JSON must be an array or an object with a "wordTimings" array',
            { adapterId: this.id, retryable: false }
          );
        }
      }

      const out = {
        audioPath: outPath,
        durationSec: meta.durationSec,
        sampleRate: meta.sampleRate,
      };
      if (wordTimings !== undefined) {
        out.wordTimings = wordTimings;
      }

      try {
        return assertVoiceoverResult(out);
      } catch (validationErr) {
        throw new VoiceoverAdapterError(validationErr.message, {
          adapterId: this.id,
          retryable: false,
          cause: validationErr,
        });
      }
    } finally {
      await fs.rm(timingsPath, { force: true }).catch(() => {});
    }
  }
}

export function createVoiceoverAdapterFromConfig(config, opts = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('createVoiceoverAdapterFromConfig requires a config object');
  }
  if (typeof config.type !== 'string' || config.type.trim().length === 0) {
    throw new TypeError('Voiceover adapter config requires a non-empty string "type"');
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const baseDirOpt =
    typeof safeOpts.baseDir === 'string' && safeOpts.baseDir.trim().length > 0
      ? safeOpts.baseDir
      : null;

  const adapterType = config.type.trim().toLowerCase();
  const { type: _ignoredType, ...rest } = config;

  switch (adapterType) {
    case 'mock':
      return new MockSilentVoiceAdapter(rest);

    case 'http':
      return new HttpTtsAdapter(rest);

    case 'file': {
      const resolvedBaseDir =
        typeof rest.baseDir === 'string' && rest.baseDir.trim().length > 0
          ? resolvePathFromBase(baseDirOpt, rest.baseDir)
          : baseDirOpt;
      if (rest.manifest !== undefined && rest.manifest !== null && typeof rest.manifest !== 'object') {
        throw new TypeError('FileAudioVoiceAdapter config "manifest" must be an object or Map');
      }
      const resolvedManifest = resolveManifestPaths(rest.manifest, resolvedBaseDir ?? baseDirOpt);
      return new FileAudioVoiceAdapter({
        ...rest,
        baseDir: resolvedBaseDir,
        ...(resolvedManifest !== undefined ? { manifest: resolvedManifest } : {}),
      });
    }

    case 'command': {
      const resolvedCwd =
        typeof rest.cwd === 'string' && rest.cwd.trim().length > 0
          ? resolvePathFromBase(baseDirOpt, rest.cwd)
          : (rest.cwd ?? null);
      const resolvedCommand =
        typeof rest.command === 'string' &&
        baseDirOpt &&
        (rest.command.includes('/') || rest.command.includes('\\'))
          ? resolvePathFromBase(baseDirOpt, rest.command)
          : rest.command;
      return new CommandTtsAdapter({
        ...rest,
        command: resolvedCommand,
        cwd: resolvedCwd,
      });
    }

    default:
      throw new RangeError(
        `Unknown voiceover adapter config type "${config.type}". Expected one of: mock, file, http, command`
      );
  }
}

export async function loadLocalVoiceoverAdapter(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const fallbackToMock = safeOpts.fallbackToMock === true;

  if (!isNodeRuntime()) {
    if (fallbackToMock) {
      return new MockSilentVoiceAdapter(safeOpts.mockOptions);
    }
    throw new VoiceoverAdapterError(
      'loadLocalVoiceoverAdapter requires a Node.js runtime with filesystem access',
      { adapterId: 'local-config', retryable: false }
    );
  }

  const fs = await import('node:fs/promises');
  const path = await import('node:path');

  const rawConfigPath =
    safeOpts.configPath ||
    (typeof process !== 'undefined' ? process.env?.FREMION_TTS_CONFIG : undefined) ||
    '.fremion.local.json';

  if (typeof rawConfigPath !== 'string' || rawConfigPath.trim().length === 0) {
    throw new VoiceoverAdapterError(
      'loadLocalVoiceoverAdapter requires a non-empty configPath',
      { adapterId: 'local-config', retryable: false }
    );
  }

  const resolvedConfigPath = path.resolve(safeOpts.cwd ?? process.cwd(), rawConfigPath);
  const configDir = path.dirname(resolvedConfigPath);

  let rawText;
  try {
    rawText = await fs.readFile(resolvedConfigPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      if (fallbackToMock) {
        return new MockSilentVoiceAdapter(safeOpts.mockOptions);
      }
      throw new VoiceoverAdapterError(
        `Local voiceover config not found at "${resolvedConfigPath}". Create a gitignored .fremion.local.json (see docs/VOICEOVER_INTEGRATION.md) or pass { fallbackToMock: true }.`,
        { adapterId: 'local-config', retryable: false, cause: err }
      );
    }
    throw new VoiceoverAdapterError(
      `Failed reading local voiceover config "${resolvedConfigPath}": ${err.message}`,
      { adapterId: 'local-config', retryable: false, cause: err }
    );
  }

  let parsedConfig;
  try {
    parsedConfig = JSON.parse(rawText);
  } catch (err) {
    throw new VoiceoverAdapterError(
      `Invalid JSON in local voiceover config "${resolvedConfigPath}": ${err.message}`,
      { adapterId: 'local-config', retryable: false, cause: err }
    );
  }

  if (!parsedConfig || typeof parsedConfig !== 'object' || Array.isArray(parsedConfig)) {
    throw new VoiceoverAdapterError(
      `Local voiceover config "${resolvedConfigPath}" must be a JSON object`,
      { adapterId: 'local-config', retryable: false }
    );
  }

  let normalizedConfig = parsedConfig;
  if (
    parsedConfig &&
    typeof parsedConfig === 'object' &&
    !Array.isArray(parsedConfig) &&
    typeof parsedConfig.type === 'string' &&
    parsedConfig.type.trim().toLowerCase() === 'file' &&
    typeof parsedConfig.manifest === 'string'
  ) {
    const manifestPath = path.resolve(configDir, parsedConfig.manifest);
    try {
      const manifestRaw = await fs.readFile(manifestPath, 'utf8');
      normalizedConfig = {
        ...parsedConfig,
        manifest: JSON.parse(manifestRaw),
        baseDir: parsedConfig.baseDir ?? path.dirname(manifestPath),
      };
    } catch (err) {
      throw new VoiceoverAdapterError(
        `Failed loading manifest "${manifestPath}" referenced by "${resolvedConfigPath}": ${err.message}`,
        { adapterId: 'local-config', retryable: false, cause: err }
      );
    }
  }

  return createVoiceoverAdapterFromConfig(
    { ...normalizedConfig },
    { baseDir: safeOpts.baseDir ?? configDir }
  );
}

/**
 * Pure synchronous deterministic voiceover duration estimator matching MockSilentVoiceAdapter.
 */
export function estimateVoiceoverDuration(text, language = 'vi', opts = {}) {
  if (text !== undefined && text !== null && typeof text !== 'string') {
    throw new TypeError(`estimateVoiceoverDuration expects text string, got ${typeof text}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const wordsPerMinuteVi = safeOpts.wordsPerMinuteVi ?? 185;
  const wordsPerMinuteEn = safeOpts.wordsPerMinuteEn ?? 165;
  const speed = safeOpts.speed ?? 1.0;
  const minDurationSec = safeOpts.minDurationSec ?? 0.25;
  const sampleRate = Math.round(safeOpts.sampleRate ?? 48000);

  if (typeof wordsPerMinuteVi !== 'number' || !Number.isFinite(wordsPerMinuteVi) || wordsPerMinuteVi <= 0) {
    throw new RangeError(`estimateVoiceoverDuration wordsPerMinuteVi must be > 0, got ${wordsPerMinuteVi}`);
  }
  if (typeof wordsPerMinuteEn !== 'number' || !Number.isFinite(wordsPerMinuteEn) || wordsPerMinuteEn <= 0) {
    throw new RangeError(`estimateVoiceoverDuration wordsPerMinuteEn must be > 0, got ${wordsPerMinuteEn}`);
  }
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0) {
    throw new RangeError(`estimateVoiceoverDuration speed must be > 0, got ${speed}`);
  }
  if (typeof minDurationSec !== 'number' || !Number.isFinite(minDurationSec) || minDurationSec < 0) {
    throw new RangeError(`estimateVoiceoverDuration minDurationSec must be >= 0, got ${minDurationSec}`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`estimateVoiceoverDuration sampleRate must be > 0, got ${sampleRate}`);
  }

  const trimmed = String(text ?? '').normalize('NFC').trim();
  const words = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
  const lang = String(language ?? 'vi').toLowerCase();
  const wpm = lang.startsWith('vi') ? wordsPerMinuteVi : wordsPerMinuteEn;
  const stepSec = 60 / (wpm * speed);
  const rawDur = Math.max(
    minDurationSec,
    Number((words.length * stepSec).toFixed(4))
  );
  const totalFrames = Math.max(1, Math.round(rawDur * sampleRate));
  return Number((totalFrames / sampleRate).toFixed(6));
}

/**
 * Extract global-time NFC word cues across voiceTracks, synthesizing deterministic
 * grapheme-proportional fallback timings when explicit wordTimings are absent.
 */
export function computeVoiceoverWordCues(voiceTracks = [], opts = {}) {
  if (
    voiceTracks != null
    && (typeof voiceTracks === 'string'
      || (!Array.isArray(voiceTracks) && typeof voiceTracks[Symbol.iterator] !== 'function'))
  ) {
    throw new TypeError('computeVoiceoverWordCues requires an iterable/array of voiceTracks');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const synthesizeFallbackTimings = safeOpts.synthesizeFallbackTimings !== false;

  const cues = [];
  let trackIndex = 0;

  for (const track of (voiceTracks || [])) {
    if (!track || typeof track !== 'object') {
      trackIndex++;
      continue;
    }
    const rawStart = Number(track.time ?? track.start ?? 0);
    const trackStart = Number.isFinite(rawStart) ? Math.max(0, rawStart) : 0;
    const beatId = track.beatId != null ? String(track.beatId).normalize('NFC') : null;
    const rawTimings = track.wordTimings ?? track.adapterResult?.wordTimings;
    const rawDur = Number(track.adapterResult?.durationSec ?? track.durationSec ?? 0);
    const durationSec = Number.isFinite(rawDur) ? Math.max(0, rawDur) : 0;

    if (Array.isArray(rawTimings) && rawTimings.length > 0) {
      for (const wt of rawTimings) {
        if (!wt || typeof wt.word !== 'string') continue;
        const word = wt.word.normalize('NFC');
        if (!word) continue;
        const wStart = Number.isFinite(Number(wt.start)) ? Math.max(0, Number(wt.start)) : 0;
        const wEnd = Number.isFinite(Number(wt.end)) ? Math.max(wStart, Number(wt.end)) : wStart;
        const entry = {
          word,
          start: Number((trackStart + wStart).toFixed(6)),
          end: Number((trackStart + wEnd).toFixed(6)),
          trackIndex,
        };
        if (beatId != null) entry.beatId = beatId;
        cues.push(entry);
      }
    } else if (synthesizeFallbackTimings && durationSec > 0) {
      const text = String(track.text ?? '').normalize('NFC').trim();
      if (text) {
        const words = text.split(/\s+/).filter(Boolean);
        const weights = words.map((w) => Math.max(1, Array.from(GRAPHEME_SEGMENTER.segment(w)).length));
        const totalWeight = weights.reduce((a, b) => a + b, 0);
        if (totalWeight > 0) {
          let acc = 0;
          for (let i = 0; i < words.length; i++) {
            const wStart = trackStart + (acc / totalWeight) * durationSec;
            acc += weights[i];
            const wEnd = trackStart + (acc / totalWeight) * durationSec;
            const entry = {
              word: words[i],
              start: Number(wStart.toFixed(6)),
              end: Number(wEnd.toFixed(6)),
              trackIndex,
            };
            if (beatId != null) entry.beatId = beatId;
            cues.push(entry);
          }
        }
      }
    }

    trackIndex++;
  }

  cues.sort((a, b) => (a.start - b.start) || (a.end - b.end) || (a.trackIndex - b.trackIndex));
  return cues;
}

export { autoSlackVoiceoverSchedule };

/**
 * Synchronous convenience wrapper aligning beat durations and voice tracks for calculateMetadata().
 */
export function alignBeatDurations(beats, voiceResults = [], opts = {}) {
  if (beats == null || typeof beats !== 'object' || typeof beats === 'string') {
    throw new TypeError('alignBeatDurations requires beats (Map, Array, or object)');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const fps = safeOpts.fps ?? 60;
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`alignBeatDurations fps must be > 0, got ${fps}`);
  }
  const language = safeOpts.language ?? 'vi';
  const speed = safeOpts.speed ?? 1.0;
  const estimateMissing = safeOpts.estimateMissing !== false;

  const beatList = beats instanceof Map
    ? [...beats.values()]
    : Array.isArray(beats)
      ? beats
      : Object.values(beats);

  const normalizedBeats = beatList
    .filter((b) => b && b.id != null)
    .map((b) => ({ ...b, id: String(b.id).normalize('NFC') }));

  const tracks = [];
  if (voiceResults instanceof Map) {
    for (const [k, res] of voiceResults.entries()) {
      if (!res || typeof res !== 'object') continue;
      tracks.push({ ...res, beatId: String(res.beatId ?? k).normalize('NFC') });
    }
  } else if (Array.isArray(voiceResults)) {
    for (let i = 0; i < voiceResults.length; i++) {
      const res = voiceResults[i];
      if (!res || typeof res !== 'object') continue;
      const fallbackBeatId = res.beatId != null
        ? String(res.beatId).normalize('NFC')
        : (res.time == null && res.start == null && normalizedBeats[i] ? normalizedBeats[i].id : undefined);
      tracks.push({
        ...res,
        ...(fallbackBeatId !== undefined ? { beatId: fallbackBeatId } : {}),
      });
    }
  } else if (voiceResults && typeof voiceResults === 'object') {
    for (const [k, res] of Object.entries(voiceResults)) {
      if (!res || typeof res !== 'object') continue;
      tracks.push({ ...res, beatId: String(res.beatId ?? k).normalize('NFC') });
    }
  } else if (voiceResults != null) {
    throw new TypeError('alignBeatDurations voiceResults must be an Array, Map, or object');
  }

  if (estimateMissing) {
    const coveredBeatIds = new Set(tracks.map((t) => t.beatId).filter(Boolean));
    for (const b of normalizedBeats) {
      if (coveredBeatIds.has(b.id)) continue;
      const text = String(b.narration ?? b.text ?? '').normalize('NFC').trim();
      if (!text) continue;
      const dur = estimateVoiceoverDuration(text, b.language ?? language, { speed });
      tracks.push({
        beatId: b.id,
        time: Number.isFinite(Number(b.start)) ? Number(b.start) : 0,
        durationSec: dur,
        text,
      });
    }
  }

  const slackResult = autoSlackVoiceoverSchedule(beats, tracks, safeOpts);
  const validation = validateVoiceoverSchedule(slackResult.voiceTracks, slackResult.beats, {
    toleranceSec: safeOpts.toleranceSec ?? 0.05,
    strict: false,
  });

  const durationSec = Math.max(0.25, slackResult.totalDurationSec);
  const durationInFrames = Math.max(1, Math.ceil(durationSec * fps));

  return {
    ...slackResult,
    durationSec,
    durationInFrames,
    validation,
  };
}

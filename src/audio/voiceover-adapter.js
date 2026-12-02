/**
 * Decoupled VoiceoverAdapter Contract & Built-in Implementations
 * Supports class instances and plain ESM module objects ({ id, synthesize, listVoices? }).
 */

import { deriveSeed } from '../core/prng.js';
import { decodeWav, encodeWav } from './wav-encoder.js';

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
  if (isNodeRuntime() && (!req.outputDir || typeof req.outputDir !== 'string')) {
    throw new TypeError('VoiceoverAdapter.synthesize requires a non-empty outputDir');
  }
  return {
    ...req,
    text,
    language,
    speed,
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
      valid = validateSynthesisRequest(req);
    } catch (err) {
      throw new VoiceoverAdapterError(err.message, {
        adapterId: this.id,
        retryable: false,
        cause: err,
      });
    }

    const { text, language, voiceId = `${language}-default`, speed, outputDir } = valid;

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
    const wavBytes = encodeWav(
      { left: silent, right: silent, sampleRate: this.sampleRate },
      { sampleRate: this.sampleRate, applyLimiter: false }
    );

    const wordTimings = words.map((word, idx) => ({
      word,
      start: Number((idx * stepSec).toFixed(4)),
      end: Number(((idx + 1) * stepSec).toFixed(4)),
    }));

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

    const hash = deriveSeed(0, `${language}:${voiceId}:${speed}:${trimmed}`)
      .toString(16)
      .padStart(8, '0');
    const safeVoice = String(voiceId).replace(/[^a-zA-Z0-9_-]/g, '_');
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
      const rawJson = await fs.readFile(tsPath, 'utf8');
      const parsed = JSON.parse(rawJson);
      wordTimings = Array.isArray(parsed) ? parsed : parsed.wordTimings;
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

function parseRetryAfterMs(headerVal, maxRetryAfterMs = 30000) {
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
    const delta = parsedMs - Date.now();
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
              ? parseRetryAfterMs(res.headers?.get?.('retry-after'), this.maxRetryAfterMs)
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

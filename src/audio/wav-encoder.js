/**
 * Pure-JS RIFF/WAVE PCM16 Encoder & Multi-Format WAV Decoder
 * Includes smooth soft-knee master limiter and strict Int16 clamping (zero wrap overflow).
 * Zero node:* imports — safe for both Node and Browser Studio.
 */

import { clamp } from '../core/easing.js';
import { masterAudioBuffer } from './loudness.js';

/**
 * Smooth tanh soft-knee limiter for a single sample.
 * Passes |x| <= threshold linearly; smoothly compresses |x| > threshold into (threshold, ceiling].
 */
export function softLimitSample(x, threshold = 0.85, ceiling = 1.0) {
  if (!Number.isFinite(x)) return 0;
  const safeCeiling = clamp(Number.isFinite(ceiling) ? ceiling : 1.0, 0.01, 1.0);
  const safeThreshold = clamp(
    Number.isFinite(threshold) ? threshold : 0.85,
    0,
    safeCeiling * 0.99
  );
  const absX = Math.abs(x);
  if (absX <= safeThreshold) {
    return clamp(x, -safeCeiling, safeCeiling);
  }
  const headroom = Math.max(1e-6, safeCeiling - safeThreshold);
  const compressed =
    safeThreshold + headroom * Math.tanh((absX - safeThreshold) / headroom);
  return clamp(Math.sign(x) * compressed, -safeCeiling, safeCeiling);
}

/**
 * Apply soft-knee limiter + hard ceiling clamp across stereo or mono buffers.
 */
export function applyMasterLimiter(input, opts = {}) {
  const threshold = opts.threshold ?? 0.85;
  const ceiling = opts.ceiling ?? 1.0;
  const inPlace = opts.inPlace ?? false;

  if (input instanceof Float32Array) {
    const out = inPlace ? input : new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      out[i] = softLimitSample(input[i], threshold, ceiling);
    }
    return out;
  }

  if (!input || !input.left) {
    throw new TypeError('applyMasterLimiter requires a Float32Array or { left, right }');
  }

  const left = input.left;
  const right = input.right ?? input.left;
  const len = Math.min(left.length, right.length);
  const outL = inPlace ? left : new Float32Array(len);
  const outR = inPlace && input.right ? right : new Float32Array(len);

  for (let i = 0; i < len; i++) {
    outL[i] = softLimitSample(left[i], threshold, ceiling);
    outR[i] = softLimitSample(right[i], threshold, ceiling);
  }

  return {
    left: outL,
    right: outR,
    sampleRate: input.sampleRate,
    channels: 2,
  };
}

function normalizeEncodeInput(input, opts) {
  let sampleRate = opts.sampleRate ?? 48000;
  let channels = opts.channels;
  let left = null;
  let right = null;
  let mono = null;
  let interleaved = null;

  if (input instanceof Float32Array || Array.isArray(input)) {
    const arr = input instanceof Float32Array ? input : Float32Array.from(input);
    if (channels === 2) {
      interleaved = arr;
    } else {
      channels = 1;
      mono = arr;
    }
  } else if (input && typeof input === 'object') {
    sampleRate = input.sampleRate ?? sampleRate;
    if (input.left && input.right) {
      channels = channels ?? 2;
      left = input.left;
      right = input.right;
    } else if (input.left) {
      channels = channels ?? 1;
      mono = input.left;
    } else if (input.mono) {
      channels = channels ?? 1;
      mono = input.mono;
    } else if (input.samples) {
      const ch = input.channels ?? channels ?? 1;
      channels = ch;
      if (ch === 1) {
        mono = input.samples;
      } else if (ch === 2) {
        interleaved = input.samples;
      } else {
        throw new RangeError(`encodeWav supports 1 or 2 channels, got ${ch}`);
      }
    } else {
      throw new TypeError('encodeWav expected { left, right }, { mono }, { samples, channels }, or Float32Array');
    }
  } else {
    throw new TypeError('encodeWav expected PCM input buffer or channel object');
  }

  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`encodeWav requires positive sampleRate, got ${sampleRate}`);
  }
  sampleRate = Math.round(sampleRate);

  if (channels !== 1 && channels !== 2) {
    throw new RangeError(`encodeWav supports 1 or 2 channels, got ${channels}`);
  }

  let totalFrames;
  if (interleaved) {
    if (interleaved.length % 2 !== 0) {
      throw new RangeError('encodeWav interleaved stereo buffer length must be even');
    }
    totalFrames = interleaved.length / 2;
  } else if (channels === 1) {
    const src = mono ?? left;
    totalFrames = src.length;
    mono = src;
  } else {
    if (left && right) {
      totalFrames = Math.min(left.length, right.length);
    } else {
      totalFrames = mono.length;
      left = mono;
      right = mono;
    }
  }

  return { sampleRate, channels, totalFrames, left, right, mono, interleaved };
}

function quantizeInt16(sample, applyLimiter, threshold, ceiling) {
  if (!Number.isFinite(sample)) return 0;
  let s = applyLimiter ? softLimitSample(sample, threshold, ceiling) : sample;
  s = clamp(s, -ceiling, ceiling);
  s = clamp(s, -1.0, 1.0);
  const scaled = s < 0 ? s * 32768 : s * 32767;
  const q = Math.round(scaled);
  return q < -32768 ? -32768 : q > 32767 ? 32767 : q;
}

function writeAscii(u8, offset, str) {
  for (let i = 0; i < str.length; i++) {
    u8[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

/**
 * Encode Float32 PCM channels into a 44-byte header 16-bit PCM RIFF/WAVE Uint8Array.
 */
export function encodeWav(input, opts = {}) {
  let { sampleRate, channels, totalFrames, left, right, mono, interleaved } =
    normalizeEncodeInput(input, opts);

  const mastering = opts.mastering ?? false;
  if (mastering) {
    const masterOpts =
      typeof mastering === 'object' ? { ...mastering, inPlace: false } : { inPlace: false };
    if (channels === 1) {
      const srcMono = mono.length === totalFrames ? mono : mono.subarray(0, totalFrames);
      const mastered = masterAudioBuffer(
        { mono: srcMono, sampleRate, channels: 1 },
        masterOpts
      );
      mono = mastered.left;
    } else if (interleaved) {
      const srcL = new Float32Array(totalFrames);
      const srcR = new Float32Array(totalFrames);
      for (let i = 0; i < totalFrames; i++) {
        srcL[i] = interleaved[i * 2];
        srcR[i] = interleaved[i * 2 + 1];
      }
      const mastered = masterAudioBuffer({ left: srcL, right: srcR, sampleRate }, masterOpts);
      left = mastered.left;
      right = mastered.right;
      interleaved = null;
    } else {
      const srcL = left.length === totalFrames ? left : left.subarray(0, totalFrames);
      const srcR = right.length === totalFrames ? right : right.subarray(0, totalFrames);
      const mastered = masterAudioBuffer({ left: srcL, right: srcR, sampleRate }, masterOpts);
      left = mastered.left;
      right = mastered.right;
    }
  }

  const applyLimiter = opts.applyLimiter ?? (mastering ? false : true);
  const threshold = opts.threshold ?? 0.85;
  const ceiling = clamp(opts.ceiling ?? 1.0, 0.01, 1.0);

  const bitsPerSample = 16;
  const blockAlign = channels * 2;
  const byteRate = sampleRate * blockAlign;
  const dataSize = totalFrames * blockAlign;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 44-byte canonical RIFF/WAVE PCM16 header
  writeAscii(bytes, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(bytes, 8, 'WAVE');
  writeAscii(bytes, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(bytes, 36, 'data');
  view.setUint32(40, dataSize, true);

  let outOff = 44;
  if (channels === 1) {
    for (let i = 0; i < totalFrames; i++) {
      view.setInt16(outOff, quantizeInt16(mono[i], applyLimiter, threshold, ceiling), true);
      outOff += 2;
    }
  } else if (interleaved) {
    for (let i = 0; i < totalFrames; i++) {
      const idx = i * 2;
      view.setInt16(outOff, quantizeInt16(interleaved[idx], applyLimiter, threshold, ceiling), true);
      view.setInt16(outOff + 2, quantizeInt16(interleaved[idx + 1], applyLimiter, threshold, ceiling), true);
      outOff += 4;
    }
  } else {
    for (let i = 0; i < totalFrames; i++) {
      view.setInt16(outOff, quantizeInt16(left[i], applyLimiter, threshold, ceiling), true);
      view.setInt16(outOff + 2, quantizeInt16(right[i], applyLimiter, threshold, ceiling), true);
      outOff += 4;
    }
  }

  return bytes;
}

function toUint8Array(bytesOrBuffer) {
  if (bytesOrBuffer instanceof Uint8Array) return bytesOrBuffer;
  if (bytesOrBuffer instanceof ArrayBuffer) return new Uint8Array(bytesOrBuffer);
  if (ArrayBuffer.isView(bytesOrBuffer)) {
    return new Uint8Array(
      bytesOrBuffer.buffer,
      bytesOrBuffer.byteOffset,
      bytesOrBuffer.byteLength
    );
  }
  throw new TypeError('decodeWav requires a Uint8Array, ArrayBuffer, or ArrayBufferView');
}

function readAscii(u8, start, len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += String.fromCharCode(u8[start + i]);
  }
  return s;
}

/**
 * Decode a RIFF/WAVE file into stereo Float32Array channels.
 * Handles arbitrary RIFF subchunks (JUNK, LIST, fact, etc. with word alignment),
 * PCM 8/16/24/32-bit, IEEE Float 32-bit, and WAVE_FORMAT_EXTENSIBLE (0xfffe).
 */
export function decodeWav(bytesOrBuffer) {
  const u8 = toUint8Array(bytesOrBuffer);
  if (u8.byteLength < 44) {
    throw new Error(`Invalid WAV: buffer too short (${u8.byteLength} bytes)`);
  }
  if (readAscii(u8, 0, 4) !== 'RIFF' || readAscii(u8, 8, 4) !== 'WAVE') {
    throw new Error('Invalid RIFF/WAVE header');
  }

  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let offset = 12;
  let fmtOffset = -1;
  let fmtSize = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= u8.byteLength) {
    const id = readAscii(u8, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > u8.byteLength) {
      throw new Error(`Truncated WAV chunk "${id}" at offset ${offset} (size=${size})`);
    }
    if (id === 'fmt ' && fmtOffset === -1) {
      fmtOffset = payloadStart;
      fmtSize = size;
    } else if (id === 'data' && dataOffset === -1) {
      dataOffset = payloadStart;
      dataSize = size;
    }
    offset = payloadEnd + (size & 1);
  }

  if (fmtOffset === -1) {
    throw new Error('WAV missing "fmt " chunk');
  }
  if (fmtSize < 16) {
    throw new Error(`WAV "fmt " chunk too short (${fmtSize} bytes)`);
  }
  if (dataOffset === -1) {
    throw new Error('WAV missing "data" chunk');
  }

  let audioFormat = view.getUint16(fmtOffset, true);
  const channels = view.getUint16(fmtOffset + 2, true);
  const sampleRate = view.getUint32(fmtOffset + 4, true);
  const bitsPerSample = view.getUint16(fmtOffset + 14, true);

  if (audioFormat === 0xfffe && fmtSize >= 26) {
    audioFormat = view.getUint16(fmtOffset + 24, true);
  }

  if (channels <= 0 || sampleRate <= 0) {
    throw new Error(`Invalid WAV format: channels=${channels}, sampleRate=${sampleRate}`);
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`Unsupported WAV audioFormat=${audioFormat} (expected 1 PCM or 3 IEEE Float)`);
  }
  if (audioFormat === 1 && ![8, 16, 24, 32].includes(bitsPerSample)) {
    throw new Error(`Unsupported PCM bitsPerSample=${bitsPerSample} (expected 8, 16, 24, or 32)`);
  }
  if (audioFormat === 3 && bitsPerSample !== 32) {
    throw new Error(`Unsupported IEEE Float bitsPerSample=${bitsPerSample} (expected 32)`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const totalFrames = Math.floor(dataSize / blockAlign);

  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  const readSample = (bytePos) => {
    if (audioFormat === 3) {
      const f = view.getFloat32(bytePos, true);
      return Number.isFinite(f) ? f : 0;
    }
    if (bitsPerSample === 8) {
      return (u8[bytePos] - 128) / 128;
    }
    if (bitsPerSample === 16) {
      return view.getInt16(bytePos, true) / 32768;
    }
    if (bitsPerSample === 24) {
      let raw = u8[bytePos] | (u8[bytePos + 1] << 8) | (u8[bytePos + 2] << 16);
      if (raw & 0x800000) raw |= ~0xffffff;
      return raw / 8388608;
    }
    return view.getInt32(bytePos, true) / 2147483648;
  };

  for (let i = 0; i < totalFrames; i++) {
    const framePos = dataOffset + i * blockAlign;
    const s0 = readSample(framePos);
    left[i] = s0;
    right[i] = channels >= 2 ? readSample(framePos + bytesPerSample) : s0;
  }

  return {
    left,
    right,
    sampleRate,
    channels,
    bitDepth: bitsPerSample,
    bitsPerSample,
    audioFormat,
    durationSec: totalFrames / sampleRate,
  };
}

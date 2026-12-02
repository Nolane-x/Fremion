import test from 'node:test';
import assert from 'node:assert/strict';
import {
  softLimitSample,
  applyMasterLimiter,
  encodeWav,
  decodeWav,
} from '../src/audio/wav-encoder.js';
import { parseWavBuffer } from './e2e/lib/media-probe.mjs';

test('encodeWav produces canonical 44-byte RIFF/WAVE header and round-trips stereo & mono', () => {
  const sr = 48000;
  const n = 4800;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    right[i] = 0.25 * Math.cos((2 * Math.PI * 880 * i) / sr);
  }

  const wavBytes = encodeWav({ left, right, sampleRate: sr });
  assert.equal(wavBytes.byteLength, 44 + n * 4);

  const decoded = decodeWav(wavBytes);
  assert.equal(decoded.sampleRate, sr);
  assert.equal(decoded.channels, 2);
  assert.equal(decoded.bitsPerSample, 16);
  assert.equal(decoded.audioFormat, 1);
  assert.ok(Math.abs(decoded.durationSec - 0.1) < 1e-6);

  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(decoded.left[i] - left[i]) < 1e-4);
    assert.ok(Math.abs(decoded.right[i] - right[i]) < 1e-4);
  }

  // Mono Float32Array input upmixes cleanly to stereo on decode
  const monoWav = encodeWav(left, { sampleRate: sr });
  const decodedMono = decodeWav(monoWav);
  assert.equal(decodedMono.channels, 1);
  assert.deepEqual(decodedMono.left, decodedMono.right);
});

test('encodeWav and applyMasterLimiter prevent Int16 wrap overflow on hot/NaN/Infinity inputs', () => {
  const hotL = new Float32Array([0, 3.5, -4.2, 12.0, -99.0, Number.NaN, Number.POSITIVE_INFINITY, -0.5]);
  const hotR = new Float32Array([0, -2.5, 5.0, -15.0, 20.0, Number.NEGATIVE_INFINITY, 0.99, 0.5]);

  // Default ceiling=1.0 never wraps sign!
  const wavDefault = encodeWav({ left: hotL, right: hotR, sampleRate: 48000 });
  const decDefault = decodeWav(wavDefault);
  assert.ok(decDefault.left[1] > 0.9, 'Positive hot sample must stay positive (no Int16 wrap)');
  assert.ok(decDefault.left[2] < -0.9, 'Negative hot sample must stay negative (no Int16 wrap)');
  assert.equal(decDefault.left[5], 0, 'NaN must sanitize to 0');
  assert.equal(decDefault.left[6], 0, 'Infinity must sanitize to 0');

  // Limiter with ceiling = 0.985 yields zero clippingCount in E2E parseWavBuffer
  const limited = applyMasterLimiter({ left: hotL, right: hotR, sampleRate: 48000 }, { ceiling: 0.985 });
  const wavSafe = encodeWav(limited, { ceiling: 0.985, applyLimiter: false });
  const probed = parseWavBuffer(wavSafe);
  assert.equal(probed.clippingCount, 0);
  assert.ok(probed.peak <= 0.986);

  assert.equal(softLimitSample(Number.NaN), 0);
  assert.ok(softLimitSample(10, 0.85, 0.985) <= 0.985);
});

test('decodeWav skips JUNK/LIST chunks with odd-byte word alignment and decodes IEEE Float 32-bit', () => {
  // Build custom RIFF WAV with JUNK (5 bytes -> padded to 6) + fmt  + LIST + data (IEEE float32)
  const junkPayload = Buffer.from('ABCDE'); // odd length 5
  const listPayload = Buffer.from('INFOtest'); // length 8
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(3, 0); // IEEE Float
  fmt.writeUInt16LE(1, 2); // Mono
  fmt.writeUInt32LE(48000, 4);
  fmt.writeUInt32LE(48000 * 4, 8);
  fmt.writeUInt16LE(4, 12);
  fmt.writeUInt16LE(32, 14);

  const samples = new Float32Array([0.25, -0.5, 0.75, -0.125]);
  const dataPayload = Buffer.from(samples.buffer);

  const mkChunk = (id, payload) => {
    const pad = payload.length & 1;
    const out = Buffer.alloc(8 + payload.length + pad);
    out.write(id, 0, 'ascii');
    out.writeUInt32LE(payload.length, 4);
    payload.copy(out, 8);
    return out;
  };

  const body = Buffer.concat([
    mkChunk('JUNK', junkPayload),
    mkChunk('fmt ', fmt),
    mkChunk('LIST', listPayload),
    mkChunk('data', dataPayload),
  ]);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WAVE', 8, 'ascii');

  const decoded = decodeWav(Buffer.concat([header, body]));
  assert.equal(decoded.audioFormat, 3);
  assert.equal(decoded.bitsPerSample, 32);
  assert.equal(decoded.channels, 1);
  assert.equal(decoded.left.length, 4);
  assert.deepEqual(decoded.left, samples);
  assert.deepEqual(decoded.right, samples);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  SampleBank,
  scanSampleDir,
  loadSample,
  resampleChannel,
  transformStereoBuffer,
} from '../src/audio/sample-bank.js';

const SFX_DIR = path.resolve(import.meta.dirname, '../assets/sfx');

function rms(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

test('SampleBank.scanSampleDir decodes real .wav and .mp3 fixtures at 48kHz stereo', async () => {
  const bank = new SampleBank({ sampleRate: 48000 });
  const scanned = await bank.scanSampleDir(SFX_DIR);

  assert.equal(scanned.length, 5);
  assert.ok(bank.has('impact_heavy.wav'));
  assert.ok(bank.has('impact_heavy'));
  assert.ok(bank.has('whoosh_air.mp3'));
  assert.ok(bank.has('whoosh_air'));
  assert.ok(bank.has('ambient_pad'));

  const mp3 = await bank.loadSample('whoosh_air');
  assert.equal(mp3.sampleRate, 48000);
  assert.equal(mp3.channels, 2);
  assert.ok(mp3.left instanceof Float32Array);
  assert.ok(mp3.right instanceof Float32Array);
  assert.ok(mp3.durationSec > 0.35);
  assert.ok(rms(mp3.left) > 1e-3);

  const wav = await bank.loadSample('impact_heavy');
  assert.equal(wav.sampleRate, 48000);
  assert.ok(Math.abs(wav.durationSec - 0.48) < 1e-4);
  assert.ok(rms(wav.left) > 1e-3);

  // Standalone convenience helpers
  const standaloneList = await scanSampleDir(SFX_DIR, { preload: false });
  assert.equal(standaloneList.length, 5);
  const single = await loadSample(path.join(SFX_DIR, 'clock_tick.wav'));
  assert.equal(single.sampleRate, 48000);
  assert.ok(Math.abs(single.durationSec - 0.05) < 1e-4);
});

test('resampleChannel and transformStereoBuffer handle pitch, volume, and hard L/R pan deterministically', () => {
  const sr = 48000;
  const n = 4800;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = Math.sin((2 * Math.PI * 440 * i) / sr);
    right[i] = 0.5 * Math.cos((2 * Math.PI * 440 * i) / sr);
  }

  const pitchedUp = resampleChannel(left, 2.0, 'cubic');
  assert.equal(pitchedUp.length, 2400);
  const pitchedLin = resampleChannel(left, 0.5, 'linear');
  assert.equal(pitchedLin.length, 9600);

  const unity = transformStereoBuffer({ left, right, sampleRate: sr }, { pan: 0, volume: 1 });
  assert.deepEqual(unity.left, left);
  assert.deepEqual(unity.right, right);

  const hardL = transformStereoBuffer({ left, right, sampleRate: sr }, { pan: -1, volume: 0.8 });
  assert.ok(hardL.right.every((v) => v === 0));
  assert.ok(rms(hardL.left) > 0.1);

  const hardR = transformStereoBuffer({ left, right, sampleRate: sr }, { pan: 1, volume: 0.8 });
  assert.ok(hardR.left.every((v) => v === 0));
  assert.ok(rms(hardR.right) > 0.1);
});

test('SampleBank browser fetch + AudioContext.decodeAudioData path resamples cleanly', async () => {
  const mockAudioBuffer = {
    sampleRate: 24000,
    numberOfChannels: 1,
    getChannelData: () => Float32Array.from({ length: 2400 }, (_, i) => Math.sin((2 * Math.PI * 300 * i) / 24000)),
  };

  const bank = new SampleBank({
    sampleRate: 48000,
    fetchFn: async (url) => {
      assert.equal(url, 'http://127.0.0.1:4173/assets/sfx/test.wav');
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return new ArrayBuffer(16);
        },
      };
    },
    audioContext: {
      async decodeAudioData() {
        return mockAudioBuffer;
      },
    },
  });

  const loaded = await bank.loadSample('http://127.0.0.1:4173/assets/sfx/test.wav');
  assert.equal(loaded.sampleRate, 48000);
  assert.equal(loaded.left.length, 4800);
  assert.deepEqual(loaded.left, loaded.right);
});

test('SampleBank.loadSample routes local filesystem paths to Node decoder even when audioContext is passed', async () => {
  const mockAudioContext = {
    async decodeAudioData() {
      throw new Error('Should not invoke browser decodeAudioData for local Node filesystem path');
    },
  };

  const bank = new SampleBank({ sampleRate: 48000, baseDir: SFX_DIR });
  const loaded = await bank.loadSample('clock_tick.wav', { audioContext: mockAudioContext });
  assert.equal(loaded.sampleRate, 48000);
  assert.ok(Math.abs(loaded.durationSec - 0.05) < 1e-4);

  // Explicit forceBrowserDecode still routes to browser fetch + decodeAudioData
  const browserBank = new SampleBank({
    sampleRate: 48000,
    fetchFn: async () => ({
      ok: true,
      status: 200,
      async arrayBuffer() {
        return new ArrayBuffer(8);
      },
    }),
    audioContext: {
      async decodeAudioData() {
        return {
          sampleRate: 48000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array([0.1, -0.1, 0.2, -0.2]),
        };
      },
    },
  });
  const forced = await browserBank.loadSample('/assets/sfx/custom.wav', { forceBrowserDecode: true });
  assert.equal(forced.left.length, 4);
});

test('SampleBank.loadSample supports reload: true on bare stem aliases after lazy scanSampleDir and file:// URLs in Node', async () => {
  const bank = new SampleBank({ sampleRate: 48000 });
  await bank.scanSampleDir(SFX_DIR, { preload: false });

  const first = await bank.loadSample('clock_tick');
  assert.equal(first.sampleRate, 48000);
  assert.ok(Math.abs(first.durationSec - 0.05) < 1e-4);

  const reloaded = await bank.loadSample('clock_tick', { reload: true });
  assert.equal(reloaded.sampleRate, 48000);
  assert.deepEqual(reloaded.left, first.left);
  assert.notEqual(reloaded, first, 'reload: true must re-decode and return a fresh buffer entry');

  // file:// URL loading in Node (including with reload: true)
  const fileUrl = pathToFileURL(path.join(SFX_DIR, 'clock_tick.wav')).href;
  const fromFileUrl = await bank.loadSample(fileUrl);
  assert.equal(fromFileUrl.sampleRate, 48000);
  assert.deepEqual(fromFileUrl.left, first.left);

  const reloadedFileUrl = await bank.loadSample(fileUrl, { reload: true });
  assert.deepEqual(reloadedFileUrl.left, first.left);

  // Non-existent file:// URL rejects cleanly via converted path (ENOENT)
  const missingFileUrl = pathToFileURL(path.join(SFX_DIR, 'does_not_exist_12345.wav')).href;
  await assert.rejects(() => bank.loadSample(missingFileUrl), /ENOENT/);
});

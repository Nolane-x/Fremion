import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Timeline } from '../src/core/timeline.js';
import { Composition } from '../src/core/composition.js';
import { encodeWav, decodeWav } from '../src/audio/wav-encoder.js';
import { measureLoudnessLufs } from '../src/audio/loudness.js';
import { SampleBank } from '../src/audio/sample-bank.js';
import {
  OfflineMixer,
  mixAudioGraph,
  createTimelineAudioBridge,
} from '../src/audio/offline-mixer.js';
import { parseWavBuffer } from './e2e/lib/media-probe.mjs';
import { assertValidWav } from './e2e/lib/assert-e2e.mjs';

const SFX_DIR = path.resolve(import.meta.dirname, '../assets/sfx');

function rmsSlice(buf, startIdx, endIdx) {
  let sum = 0;
  const lo = Math.max(0, startIdx);
  const hi = Math.min(buf.length, endIdx);
  for (let i = lo; i < hi; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, hi - lo));
}

test('OfflineMixer mixes Timeline AudioEventGraph (Foley, SampleBank .mp3/.wav, Voice, BGM) deterministically with zero clipping', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-mixer-'));
  try {
    const voicePath = path.join(tmpDir, 'voice.wav');
    const voiceSamples = new Float32Array(48000 * 1.5);
    for (let i = 0; i < voiceSamples.length; i++) {
      voiceSamples[i] = 0.25 * Math.sin((2 * Math.PI * 210 * i) / 48000);
    }
    await fs.writeFile(voicePath, encodeWav({ left: voiceSamples, right: voiceSamples, sampleRate: 48000 }));

    const bank = new SampleBank({ sampleRate: 48000 });
    await bank.scanSampleDir(SFX_DIR);

    const tl = new Timeline({ fps: 60, seed: 2026, duration: 5.0 });
    const dummyTargets = [{ x: 0 }, { x: 0 }, { x: 0 }];
    // Out-of-order SFX timestamps to prove OfflineMixer sorts sfxEvents independently of bake()
    tl.sfx({ preset: 'chime', volume: 0.65 }, 3.8);
    tl.staggerTo(dummyTargets, { x: 100 }, { at: 0.2, duration: 0.3, stagger: 0.15, sfx: 'tick', sfxPitchStep: 0.06 });
    tl.sfx({ sampleId: 'whoosh_air', volume: 0.7, pan: -0.4 }, 1.0);
    tl.sfx({ sampleId: 'impact_heavy.wav', volume: 0.8, pan: 0.2 }, 1.3);
    tl.addVoice({ time: 1.8, audioPath: voicePath, volume: 0.9 });
    tl.addBgm({
      time: 0,
      audioPath: 'ambient_pad.mp3',
      volume: 0.35,
      duckTo: 0.25,
      loop: true,
      fadeIn: 0.2,
      fadeOut: 0.2,
    });

    const outWavPath = path.join(tmpDir, 'master.wav');
    const mixer = new OfflineMixer({ sampleBank: bank });
    const res1 = await mixer.mix(tl, { outputPath: outWavPath });
    const res2 = await mixer.mix(tl);

    assert.deepEqual(res1.wavBytes, res2.wavBytes, 'OfflineMixer must be byte-identical across runs');
    assert.equal(res1.sampleRate, 48000);
    assert.equal(res1.channels, 2);
    assert.ok(Math.abs(res1.durationSec - 5.0) < 1e-6);

    const fileBytes = await fs.readFile(outWavPath);
    const probed = parseWavBuffer(fileBytes);
    assertValidWav(probed, {
      sampleRate: 48000,
      channels: 2,
      bitsPerSample: 16,
      minDurationSec: 4.99,
      maxDurationSec: 5.01,
      maxClippingCount: 0,
      maxPeak: 0.985,
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('OfflineMixer applies smooth sidechain ducking around active voiceTracks (even when durationSec is omitted from voiceTracks)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-duck-'));
  try {
    // Silent 2.0s voice track so we measure pure BGM attenuation inside [vStart, vEnd]
    const voicePath = path.join(tmpDir, 'silent_voice.wav');
    const silent = new Float32Array(48000 * 2.0);
    await fs.writeFile(voicePath, encodeWav({ left: silent, right: silent, sampleRate: 48000 }));

    const bank = new SampleBank({ sampleRate: 48000 });
    await bank.scanSampleDir(SFX_DIR);

    const tl = new Timeline({ fps: 60, seed: 7, duration: 5.0 });
    tl.addVoice({ time: 1.5, audioPath: voicePath, durationSec: 2.0 });
    tl.addBgm({
      time: 0,
      audioPath: 'ambient_pad.mp3',
      volume: 0.4,
      duckTo: 0.25,
      loop: true,
      fadeIn: 0.05,
      fadeOut: 0.05,
    });

    // toAudioEventGraph() preserves voiceTracks[0].durationSec for W5-M5 QA; strip it locally to exercise PCM-derived duration fallback
    const graph = tl.toAudioEventGraph();
    assert.equal(graph.voiceTracks[0].durationSec, 2.0);
    delete graph.voiceTracks[0].durationSec;

    const mixed = await mixAudioGraph(graph, { sampleBank: bank });
    const unduckedRms = rmsSlice(mixed.left, Math.round(0.3 * 48000), Math.round(1.1 * 48000));
    const duckedRms = rmsSlice(mixed.left, Math.round(1.7 * 48000), Math.round(3.3 * 48000));
    const recoveredRms = rmsSlice(mixed.left, Math.round(4.0 * 48000), Math.round(4.7 * 48000));

    const ratio = duckedRms / unduckedRms;
    assert.ok(
      ratio > 0.18 && ratio < 0.34,
      `Expected ducked BGM ratio ~0.25, got ${ratio.toFixed(4)}`
    );
    assert.ok(
      recoveredRms > unduckedRms * 0.85,
      `Expected BGM to recover after voice end (${recoveredRms} vs ${unduckedRms})`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Timeline.addVoice without durationSec omits 0-duration metadata and OfflineMixer still sidechain-ducks BGM', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-duck-nodur-'));
  try {
    const voicePath = path.join(tmpDir, 'silent_voice_2s.wav');
    const silent = new Float32Array(48000 * 2.0);
    await fs.writeFile(voicePath, encodeWav({ left: silent, right: silent, sampleRate: 48000 }));

    const bank = new SampleBank({ sampleRate: 48000 });
    await bank.scanSampleDir(SFX_DIR);

    const tl = new Timeline({ fps: 60, seed: 19, duration: 5.0 });
    tl.addVoice({ time: 1.5, audioPath: voicePath });
    tl.addBgm({
      time: 0,
      audioPath: 'ambient_pad.mp3',
      volume: 0.4,
      duckTo: 0.25,
      loop: true,
      fadeIn: 0.05,
      fadeOut: 0.05,
    });

    const graph = tl.toAudioEventGraph();
    assert.equal(graph.voiceTracks[0].durationSec, undefined);

    const mixed = await mixAudioGraph(graph, { sampleBank: bank });
    const unduckedRms = rmsSlice(mixed.left, Math.round(0.3 * 48000), Math.round(1.1 * 48000));
    const duckedRms = rmsSlice(mixed.left, Math.round(1.7 * 48000), Math.round(3.3 * 48000));
    const recoveredRms = rmsSlice(mixed.left, Math.round(4.0 * 48000), Math.round(4.7 * 48000));

    const ratio = duckedRms / unduckedRms;
    assert.ok(
      ratio > 0.18 && ratio < 0.34,
      `Expected ducked BGM ratio ~0.25 when durationSec omitted, got ${ratio.toFixed(4)}`
    );
    assert.ok(
      recoveredRms > unduckedRms * 0.85,
      `Expected BGM to recover after voice end (${recoveredRms} vs ${unduckedRms})`
    );

    // OfflineMixer must also ignore explicit 0 durationSec in a raw graph and derive duration from audio buffer
    const zeroDurGraph = {
      ...graph,
      voiceTracks: [{ ...graph.voiceTracks[0], durationSec: 0 }],
    };
    const zeroDurMixed = await mixAudioGraph(zeroDurGraph, { sampleBank: bank });
    const zeroDurDuckedRms = rmsSlice(zeroDurMixed.left, Math.round(1.7 * 48000), Math.round(3.3 * 48000));
    const zeroDurRatio = zeroDurDuckedRms / unduckedRms;
    assert.ok(
      zeroDurRatio > 0.18 && zeroDurRatio < 0.34,
      `Expected ducked BGM ratio ~0.25 even when raw graph has durationSec: 0, got ${zeroDurRatio.toFixed(4)}`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('OfflineMixer enforces -1.0 dBTP true-peak safety by default and preserves legacy 0.985 soft limiter under peakSafe: false', async () => {
  const tl = new Timeline({ fps: 60, seed: 55, duration: 1.0 });
  for (let i = 0; i < 10; i++) {
    tl.sfx({ preset: 'impact', volume: 1.5, seed: 100 + i }, 0.1);
  }
  const safeRes = await mixAudioGraph(tl);
  const safeProbed = parseWavBuffer(safeRes.wavBytes);
  assert.equal(safeProbed.clippingCount, 0);
  const safeTruePeak = measureLoudnessLufs(decodeWav(safeRes.wavBytes));
  assert.ok(
    safeTruePeak.truePeakDbtp <= -1.0 + 1e-3,
    `Expected default peakSafe=true truePeakDbtp <= -1.0 dBTP, got ${safeTruePeak.truePeakDbtp}`,
  );

  const legacyRes = await mixAudioGraph(tl, { peakSafe: false });
  const probed = parseWavBuffer(legacyRes.wavBytes);
  assert.equal(probed.clippingCount, 0);
  assert.ok(probed.peak <= 0.985);
  assert.ok(probed.peak > 0.9);

  // Composition + createTimelineAudioBridge test matching E2E fixture API
  const comp = new Composition({
    id: 'audio-bridge-scene',
    durationInFrames: 120,
    fps: 60,
    async setup({ timeline, audio, props }) {
      if (audio && typeof audio.addSfx === 'function') {
        audio.addSfx({ time: 0.4, preset: 'chime', volume: 0.7, pitch: 1, pan: 0, seed: 42 });
      }
      if (audio && typeof audio.addVoiceover === 'function' && props?.voiceTrack) {
        audio.addVoiceover(props.voiceTrack);
      }
      assert.equal(timeline.sfxEvents.length, 1);
      assert.equal(timeline.sfxEvents[0].time, 0.4);
    },
  });

  const bridgeTimeline = new Timeline({ fps: 60, duration: 2.0 });
  const ctx = await comp.setup(
    { voiceTrack: { time: 0.5, text: 'Xin chào', durationSec: 0.8 } },
    { timeline: bridgeTimeline, audio: createTimelineAudioBridge(bridgeTimeline) }
  );
  const graph = ctx.audio.toAudioEventGraph();
  assert.equal(graph.sfxEvents.length, 1);
  assert.equal(graph.voiceTracks.length, 1);
  assert.equal(graph.voiceTracks[0].time, 0.5);
});

test('OfflineMixer clamps non-looping BGM end to clip duration so fadeOut applies without discontinuity', async () => {
  const sr = 48000;
  const clipLen = sr * 0.5; // 0.5s constant +0.5 PCM clip
  const constClip = Float32Array.from({ length: clipLen }, () => 0.5);

  const mixed = await mixAudioGraph({
    durationSec: 2.0,
    sfxEvents: [],
    voiceTracks: [],
    bgmTracks: [
      {
        time: 0,
        end: 2.0,
        loop: false,
        pcm: { left: constClip, right: constClip, sampleRate: sr },
        volume: 0.5,
        fadeIn: 0.05,
        fadeOut: 0.2,
      },
    ],
  });

  // At 0.2s (sample 9600), BGM should be at steady-state 0.5 * 0.5 = 0.25
  assert.ok(Math.abs(mixed.left[9600] - 0.25) < 1e-4, `Expected steady-state 0.25, got ${mixed.left[9600]}`);
  // At end of 0.5s clip (sample 23999 -> 24000), fadeOut must have ramped down smoothly to ~0
  const jump = Math.abs(mixed.left[23999] - mixed.left[24000]);
  assert.ok(jump < 0.01, `Expected smooth fadeOut with jump < 0.01 at clip end, got ${jump}`);
  assert.equal(mixed.left[24000], 0);
});

test('OfflineMixer prevents NaN BGM/SFX/Voice volume from poisoning valid tracks and handles Infinity fades cleanly', async () => {
  const sr = 48000;
  const voiceBuf = Float32Array.from({ length: sr * 0.5 }, () => 0.5);
  const bgmBuf = Float32Array.from({ length: sr * 0.5 }, () => 0.4);

  // 1. bgm.volume = NaN must NOT poison valid co-occurring voice samples to NaN -> 0
  const mixedNan = await mixAudioGraph({
    durationSec: 1.0,
    sfxEvents: [{ time: 0, preset: 'tick', volume: NaN, pitch: NaN, pan: NaN }],
    voiceTracks: [
      {
        time: 0,
        pcm: { left: voiceBuf, right: voiceBuf, sampleRate: sr },
        volume: 1.0,
      },
    ],
    bgmTracks: [
      {
        time: 0,
        end: 0.5,
        loop: false,
        pcm: { left: bgmBuf, right: bgmBuf, sampleRate: sr },
        volume: NaN,
      },
    ],
  });

  assert.ok(Number.isFinite(mixedNan.left[1000]), 'Mixed sample must be finite');
  assert.ok(
    mixedNan.left[1000] > 0.45,
    `Valid voice sample (~0.5) must not be poisoned by bgm.volume=NaN, got ${mixedNan.left[1000]}`
  );

  // 2. fadeIn: 0.1 + fadeOut: Infinity on 0.5s clip must not produce NaN or bypass fades
  const mixedInfFade = await mixAudioGraph({
    durationSec: 0.5,
    sfxEvents: [],
    voiceTracks: [],
    bgmTracks: [
      {
        time: 0,
        end: 0.5,
        loop: false,
        pcm: { left: Float32Array.from({ length: sr * 0.5 }, () => 0.5), right: Float32Array.from({ length: sr * 0.5 }, () => 0.5), sampleRate: sr },
        volume: 0.5,
        fadeIn: 0.1,
        fadeOut: Infinity,
      },
    ],
  });

  for (let i = 0; i < mixedInfFade.left.length; i++) {
    assert.ok(Number.isFinite(mixedInfFade.left[i]), `Sample ${i} must be finite`);
  }
  assert.equal(mixedInfFade.left[0], 0, 'fadeIn must still start from 0');
  assert.ok(mixedInfFade.left[4000] > 0.1, `Mid-fade must be audible, got ${mixedInfFade.left[4000]}`);
  assert.ok(
    mixedInfFade.left[mixedInfFade.left.length - 1] < 0.01,
    `fadeOut: Infinity must fade out smoothly to ~0, got ${mixedInfFade.left[mixedInfFade.left.length - 1]}`
  );
});

test('OfflineMixer room/hall reverb send/return bus adds deterministic wet tail while keeping none dry and voice dry by default', async () => {
  const sr = 48000;
  const tlDry = new Timeline({ fps: 60, seed: 42, duration: 1.5 });
  tlDry.sfx({ preset: 'click', volume: 0.85, seed: 11 }, 0.05);

  const tlNone = new Timeline({ fps: 60, seed: 42, duration: 1.5, reverb: 'none' });
  tlNone.sfx({ preset: 'click', volume: 0.85, seed: 11 }, 0.05);

  const tlRoom = new Timeline({ fps: 60, seed: 42, duration: 1.5, reverb: { preset: 'room', wet: 0.25, seed: 9 } });
  tlRoom.sfx({ preset: 'click', volume: 0.85, seed: 11 }, 0.05);

  const dryMix = await mixAudioGraph(tlDry);
  const noneMix = await mixAudioGraph(tlNone);
  const roomMix = await mixAudioGraph(tlRoom);

  assert.equal(dryMix.loudness, null);
  assert.deepEqual(noneMix.wavBytes, dryMix.wavBytes, 'reverb="none" must leave output bit-identical to dry');

  // click at 0.05s is 0.035s long -> ends at 0.085s (sample 4080). Tail in [0.15s..0.45s] must be silent in dry, audible in room
  const dryTailRms = rmsSlice(dryMix.left, Math.round(0.15 * sr), Math.round(0.45 * sr));
  const roomTailRms = rmsSlice(roomMix.left, Math.round(0.15 * sr), Math.round(0.45 * sr));
  assert.equal(dryTailRms, 0);
  assert.ok(roomTailRms > 1e-3, `Expected audible room reverb tail > 1e-3, got ${roomTailRms}`);

  // Voice track stays dry by default unless track.reverb > 0 is set
  const voiceBurst = new Float32Array(sr);
  for (let i = 0; i < Math.round(0.05 * sr); i++) {
    voiceBurst[i] = 0.6 * Math.sin((2 * Math.PI * 300 * i) / sr);
  }
  const dryVoiceMix = await mixAudioGraph({
    durationSec: 1.0,
    reverb: { preset: 'hall', wet: 0.4, seed: 3 },
    sfxEvents: [],
    voiceTracks: [{ time: 0.05, pcm: { left: voiceBurst, right: voiceBurst, sampleRate: sr }, volume: 1.0 }],
    bgmTracks: [],
  });
  const wetVoiceMix = await mixAudioGraph({
    durationSec: 1.0,
    reverb: { preset: 'hall', wet: 0.4, seed: 3 },
    sfxEvents: [],
    voiceTracks: [{ time: 0.05, pcm: { left: voiceBurst, right: voiceBurst, sampleRate: sr }, volume: 1.0, reverb: 1.0 }],
    bgmTracks: [],
  });
  assert.equal(rmsSlice(dryVoiceMix.left, Math.round(0.2 * sr), Math.round(0.6 * sr)), 0);
  assert.ok(rmsSlice(wetVoiceMix.left, Math.round(0.2 * sr), Math.round(0.6 * sr)) > 1e-3);

  await assert.rejects(
    () => mixAudioGraph({ durationSec: 1.0, reverb: 'cathedral', sfxEvents: [], voiceTracks: [], bgmTracks: [] }),
    RangeError
  );
});

test('OfflineMixer mastering: true normalizes output WAV to -14.0 +- 0.15 LUFS and <= -1.0 dBTP with zero clipping', async () => {
  const sr = 48000;
  const voiceLen = Math.round(1.6 * sr);
  const voicePcm = new Float32Array(voiceLen);
  for (let i = 0; i < voiceLen; i++) {
    voicePcm[i] = 0.16 * Math.sin((2 * Math.PI * 240 * i) / sr) + 0.09 * Math.sin((2 * Math.PI * 1100 * i) / sr);
  }

  const graph = {
    durationSec: 2.0,
    reverb: { preset: 'room', wet: 0.18, seed: 77 },
    sfxEvents: [
      { time: 0.05, preset: 'uiConfirm', volume: 0.55, pan: -0.6, seed: 11 },
      { time: 1.55, preset: 'chime', volume: 0.5, pan: 0.6, seed: 22 },
    ],
    voiceTracks: [
      { time: 0.15, pcm: { left: voicePcm, right: voicePcm, sampleRate: sr }, volume: 1.0 },
    ],
    bgmTracks: [],
  };

  const mixer = new OfflineMixer({ sampleRate: sr, mastering: true });
  const res1 = await mixer.mix(graph);
  const res2 = await mixer.mix(graph);

  assert.deepEqual(res1.wavBytes, res2.wavBytes, 'Mastered WAV must be byte-identical across runs');
  assert.ok(res1.loudness && Number.isFinite(res1.loudness.appliedGainDb));

  const decoded = decodeWav(res1.wavBytes);
  const measured = measureLoudnessLufs(decoded);
  assert.ok(
    Math.abs(measured.integratedLufs - -14.0) <= 0.15,
    `Expected mastered WAV -14.0 +- 0.15 LUFS, got ${measured.integratedLufs}`
  );
  assert.ok(
    measured.truePeakDbtp <= -1.0 + 1e-3,
    `Expected mastered WAV truePeakDbtp <= -1.0 dBTP, got ${measured.truePeakDbtp}`
  );

  const probed = parseWavBuffer(res1.wavBytes);
  assert.equal(probed.clippingCount, 0);

  // Custom mastering target
  const custom = await mixAudioGraph(graph, { mastering: { targetLufs: -16.0, truePeakDb: -1.5 } });
  const measuredCustom = measureLoudnessLufs(decodeWav(custom.wavBytes));
  assert.ok(
    Math.abs(measuredCustom.integratedLufs - -16.0) <= 0.15,
    `Expected custom -16.0 LUFS, got ${measuredCustom.integratedLufs}`
  );
  assert.ok(measuredCustom.truePeakDbtp <= -1.5 + 1e-3);
});

test('OfflineMixer rejects invalid sampleRate (0, negative, NaN, Infinity) loudly while preserving 48000 default', async () => {
  const defaultMixer = new OfflineMixer();
  assert.equal(defaultMixer.sampleRate, 48000);

  for (const badSr of [0, -1, Number.NaN, Infinity, -Infinity]) {
    assert.throws(() => new OfflineMixer({ sampleRate: badSr }), RangeError);
    await assert.rejects(
      () => defaultMixer.mix({ durationSec: 0.1, sfxEvents: [], voiceTracks: [], bgmTracks: [] }, { sampleRate: badSr }),
      RangeError
    );
  }
});

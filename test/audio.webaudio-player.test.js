import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Timeline } from '../src/core/timeline.js';
import { generateFoleySamples } from '../src/audio/foley.js';
import { generateImpulseResponse } from '../src/audio/reverb.js';
import { SampleBank } from '../src/audio/sample-bank.js';
import { WebAudioPlayer } from '../src/audio/webaudio-player.js';

const SFX_DIR = path.resolve(import.meta.dirname, '../assets/sfx');

function createMockAudioContext(sampleRate = 48000) {
  const createdBuffers = [];
  const startedSources = [];
  const gainNodes = [];

  const createGain = () => {
    const events = [];
    const node = {
      gain: {
        value: 1,
        events,
        setValueAtTime(val, time) {
          events.push({ type: 'setValueAtTime', val, time });
        },
        linearRampToValueAtTime(val, time) {
          events.push({ type: 'linearRampToValueAtTime', val, time });
        },
        cancelScheduledValues(time) {
          events.push({ type: 'cancelScheduledValues', time });
        },
      },
      connections: [],
      disconnected: false,
      connect(dest) {
        node.connections.push(dest);
        return dest;
      },
      disconnect() {
        node.disconnected = true;
      },
    };
    gainNodes.push(node);
    return node;
  };

  const ctx = {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: { kind: 'destination' },
    createdBuffers,
    startedSources,
    gainNodes,
    async resume() {
      ctx.state = 'running';
    },
    async close() {
      ctx.state = 'closed';
    },
    createGain,
    createBuffer(channels, length, sr) {
      const chData = Array.from({ length: channels }, () => new Float32Array(length));
      const buf = {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        _channels: chData,
        copyToChannel(src, ch) {
          chData[ch].set(src);
        },
        getChannelData(ch) {
          return chData[ch];
        },
      };
      createdBuffers.push(buf);
      return buf;
    },
    createBufferSource() {
      const src = {
        buffer: null,
        loop: false,
        onended: null,
        startedAt: null,
        startedOffset: null,
        stoppedAt: null,
        disconnected: false,
        connections: [],
        connect(dest) {
          src.connections.push(dest);
          return dest;
        },
        disconnect() {
          src.disconnected = true;
        },
        start(when = 0, offset = 0) {
          src.startedAt = when;
          src.startedOffset = offset;
          startedSources.push(src);
        },
        stop(when = 0) {
          src.stoppedAt = when;
        },
      };
      return src;
    },
  };

  return ctx;
}

test('WebAudioPlayer populates AudioBuffers bit-identically to generateFoleySamples and schedules lookahead + BGM ducking', async () => {
  const mockCtx = createMockAudioContext(48000);
  const bank = new SampleBank({ sampleRate: 48000, audioContext: mockCtx });
  await bank.scanSampleDir(SFX_DIR);

  const tl = new Timeline({ fps: 60, seed: 88, duration: 4.0 });
  tl.sfx({ preset: 'impact', volume: 0.8, pan: -0.25, seed: 42 }, 0.05);
  tl.sfx({ preset: 'chime', volume: 0.7, seed: 77 }, 0.6);
  tl.sfx({ sampleId: 'clock_tick', volume: 0.6 }, 1.2);
  tl.addVoice({
    time: 1.0,
    durationSec: 1.5,
    adapterResult: {
      audioPath: path.join(SFX_DIR, 'chime_harmonic.wav'),
      durationSec: 1.5,
      sampleRate: 48000,
    },
  });
  tl.addBgm({
    time: 0,
    audioPath: 'ambient_pad.mp3',
    volume: 0.4,
    duckTo: 0.25,
    loop: true,
    fadeIn: 0.2,
    fadeOut: 0.2,
  });

  const player = new WebAudioPlayer({
    audioContext: mockCtx,
    sampleBank: bank,
    fps: 60,
    lookaheadSec: 0.15,
    scheduleIntervalMs: 50,
  });

  await player.prepareGraph(tl);

  // Verify bit-identical Foley PCM in prepared AudioBuffer
  const expectedImpact = generateFoleySamples({
    preset: 'impact',
    sampleRate: 48000,
    pitch: 1.0,
    volume: 0.8,
    pan: -0.25,
    seed: 42,
  });
  const impactBuf = player._sfxSchedule[0].buffer;
  assert.deepEqual(impactBuf.getChannelData(0), expectedImpact.left);
  assert.deepEqual(impactBuf.getChannelData(1), expectedImpact.right);

  // Start playback at t=0: lookahead (0.15s) schedules BGM + impact@0.05s, NOT chime@0.6s yet
  player.play(0);
  const initialStarts = mockCtx.startedSources.map((s) => s.startedAt);
  assert.equal(mockCtx.startedSources.length, 2, 'Should start BGM + immediate impact cue');
  assert.ok(initialStarts.includes(0.05));

  // Verify BGM GainNode ducking ramps around voice [1.0 - 0.12 = 0.88, 1.0] and [2.5, 2.5 + 0.25 = 2.75]
  const bgmGain = mockCtx.gainNodes[1]; // [0] is masterGain, [1] is bgmGain
  const duckRampDown = bgmGain.gain.events.find(
    (e) => e.type === 'linearRampToValueAtTime' && Math.abs(e.time - 1.0) < 1e-6
  );
  const duckRampUp = bgmGain.gain.events.find(
    (e) => e.type === 'linearRampToValueAtTime' && Math.abs(e.time - 2.75) < 1e-6
  );
  assert.ok(duckRampDown, 'BGM gain must duck down into voice start');
  assert.ok(Math.abs(duckRampDown.val - 0.4 * 0.25) < 1e-6);
  assert.ok(duckRampUp, 'BGM gain must recover after voice end + 0.25s');
  assert.ok(Math.abs(duckRampUp.val - 0.4) < 1e-6);

  // Advance ctx.currentTime to 0.50s -> lookahead reaches 0.65s -> schedules chime@0.6s
  mockCtx.currentTime = 0.5;
  player._schedulerTick();
  assert.ok(
    mockCtx.startedSources.some((s) => Math.abs(s.startedAt - 0.6) < 1e-6),
    'chime@0.6s must schedule once lookahead window enters [0.5, 0.65)'
  );

  // Pause & scrub audition at frame 36 (0.6s at 60fps)
  player.pause();
  assert.equal(player.isPlaying, false);
  const countBeforeSeek = mockCtx.startedSources.length;
  await player.seek(36, { unit: 'frame', fps: 60, audition: true });
  assert.equal(mockCtx.startedSources.length, countBeforeSeek + 1, 'Seek to cue frame auditions SFX');

  // Master volume & mute
  player.setMasterVolume(0.5);
  assert.equal(player.masterGain.gain.value, 0.5);
  player.setMuted(true);
  assert.equal(player.masterGain.gain.value, 0);
  player.setMuted(false);
  assert.equal(player.masterGain.gain.value, 0.5);

  await player.auditionSfx({ preset: 'click', seed: 9 });
  assert.equal(mockCtx.startedSources.length, countBeforeSeek + 2);

  player.dispose();
  assert.equal(player._sfxSchedule.length, 0);
});

test('WebAudioPlayer is safe to import in Node without AudioContext and throws cleanly only on init()', () => {
  const player = new WebAudioPlayer();
  assert.equal(player.getCurrentTime(), 0);
  assert.throws(() => player.init(), /requires an AudioContext/);
});

test('WebAudioPlayer._schedulerTick has zero cue-drop deadzone at 60fps rounding and sub-microsecond boundaries', async () => {
  // Case 1: 60fps rounding (item.time = 0.333333 vs play(20 / 60))
  {
    const mockCtx = createMockAudioContext(48000);
    const player = new WebAudioPlayer({ audioContext: mockCtx, fps: 60, lookaheadSec: 0.15 });
    await player.prepareGraph({
      durationSec: 2.0,
      sfxEvents: [{ time: 0.333333, preset: 'tick', volume: 0.8, seed: 1 }],
      voiceTracks: [],
      bgmTracks: [],
    });
    player.play(20 / 60);
    player.pause();
    assert.equal(mockCtx.startedSources.length, 1, 'Cue at 0.333333 must not be dropped on play(20/60)');
    assert.ok(mockCtx.startedSources[0].startedOffset > 0);
    player.dispose();
  }

  // Case 2: windowStart - 5e-7 on play(1.0)
  {
    const mockCtx = createMockAudioContext(48000);
    const player = new WebAudioPlayer({ audioContext: mockCtx, fps: 60, lookaheadSec: 0.15 });
    await player.prepareGraph({
      durationSec: 2.0,
      sfxEvents: [{ time: 1.0 - 5e-7, preset: 'tick', volume: 0.8, seed: 2 }],
      voiceTracks: [],
      bgmTracks: [],
    });
    player.play(1.0);
    player.pause();
    assert.equal(mockCtx.startedSources.length, 1, 'Cue at windowStart - 5e-7 must not be dropped');
    assert.ok(Math.abs(mockCtx.startedSources[0].startedOffset - 5e-7) < 1e-9);
    player.dispose();
  }

  // Case 3: windowStart - 5e-10 (within 1e-9 tolerance) on play(1.0)
  {
    const mockCtx = createMockAudioContext(48000);
    const player = new WebAudioPlayer({ audioContext: mockCtx, fps: 60, lookaheadSec: 0.15 });
    await player.prepareGraph({
      durationSec: 2.0,
      sfxEvents: [{ time: 1.0 - 5e-10, preset: 'tick', volume: 0.8, seed: 3 }],
      voiceTracks: [],
      bgmTracks: [],
    });
    player.play(1.0);
    player.pause();
    assert.equal(mockCtx.startedSources.length, 1, 'Cue at windowStart - 5e-10 must not be dropped');
    player.dispose();
  }
});

test('WebAudioPlayer auditions and prepares uncached local SampleBank files (preload: false) in Node', async () => {
  const mockCtx = createMockAudioContext(48000);
  const bank = new SampleBank({ sampleRate: 48000, baseDir: SFX_DIR });
  await bank.scanSampleDir(SFX_DIR, { preload: false });

  assert.equal(bank.get('clock_tick.wav'), undefined, 'Sample must start uncached when preload: false');

  const player = new WebAudioPlayer({ audioContext: mockCtx, sampleBank: bank });
  await player.auditionSfx({ sampleId: 'clock_tick.wav' });
  assert.equal(mockCtx.startedSources.length, 1);
  assert.ok(bank.get('clock_tick.wav'), 'SampleBank should decode and cache local WAV via Node path');

  // Also verify uncached MP3 via prepareGraph
  await player.prepareGraph({
    durationSec: 1.0,
    sfxEvents: [{ time: 0.1, sampleId: 'whoosh_air.mp3', volume: 0.7 }],
    voiceTracks: [],
    bgmTracks: [],
  });
  assert.equal(player._sfxSchedule.length, 1);
  assert.ok(player._sfxSchedule[0].buffer.duration > 0.35);
  player.dispose();
});

test('WebAudioPlayer guards against out-of-range BGM spans and NaN/Infinity graph parameters', async () => {
  const mockCtx = createMockAudioContext(48000);
  const pcm = new Float32Array(48000 * 0.5).fill(0.4);
  const player = new WebAudioPlayer({ audioContext: mockCtx, fps: 60 });

  // 1. bgm.time > durationSec and bgm.end <= bgm.start must never schedule stop < start
  await player.prepareGraph({
    durationSec: 1.0,
    sfxEvents: [],
    voiceTracks: [],
    bgmTracks: [
      { time: 2.0, loop: true, pcm: { left: pcm, right: pcm, sampleRate: 48000 } },
      { time: 0.8, end: 0.4, loop: false, pcm: { left: pcm, right: pcm, sampleRate: 48000 } },
      { time: 0.5, end: 0.5, loop: false, pcm: { left: pcm, right: pcm, sampleRate: 48000 } },
    ],
  });
  player.play(0);
  assert.equal(mockCtx.startedSources.length, 0, 'Invalid/out-of-range BGM spans must not schedule sources');
  player.pause();

  // Direct call to _scheduleBgmTrack with inverted span must also return early
  player._scheduleBgmTrack({ start: 0.8, end: 0.4, loop: false, volume: 0.5, duckTo: 0.28, fadeIn: 0.1, fadeOut: 0.1, buffer: mockCtx.createBuffer(2, 100, 48000) }, 0);
  assert.equal(mockCtx.startedSources.length, 0);

  // 2. bgm.time=NaN, bgm.volume=NaN, bgm.fadeIn=0.1, bgm.fadeOut=Infinity, and NaN sfx/voice params
  await player.prepareGraph({
    durationSec: 1.0,
    sfxEvents: [{ time: 0.05, preset: 'tick', volume: NaN, pitch: NaN, pan: NaN, seed: NaN }],
    voiceTracks: [
      {
        time: 0.2,
        durationSec: NaN,
        volume: NaN,
        pitch: NaN,
        pan: NaN,
        pcm: { left: pcm, right: pcm, sampleRate: 48000 },
      },
    ],
    bgmTracks: [
      {
        time: NaN,
        volume: NaN,
        duckTo: NaN,
        fadeIn: 0.1,
        fadeOut: Infinity,
        loop: false,
        pcm: { left: pcm, right: pcm, sampleRate: 48000 },
      },
    ],
  });
  player.play(0);

  assert.ok(mockCtx.startedSources.length >= 2, 'Valid fallback BGM and SFX must schedule cleanly');
  for (const src of mockCtx.startedSources) {
    assert.ok(Number.isFinite(src.startedAt), `startedAt must be finite: ${src.startedAt}`);
    assert.ok(Number.isFinite(src.startedOffset), `startedOffset must be finite: ${src.startedOffset}`);
    if (src.stoppedAt !== null) {
      assert.ok(Number.isFinite(src.stoppedAt), `stoppedAt must be finite: ${src.stoppedAt}`);
      assert.ok(src.stoppedAt > src.startedAt, `stoppedAt (${src.stoppedAt}) must be > startedAt (${src.startedAt})`);
    }
  }
  for (const gn of mockCtx.gainNodes) {
    assert.ok(Number.isFinite(gn.gain.value), `gain.value must be finite: ${gn.gain.value}`);
    for (const ev of gn.gain.events) {
      assert.ok(Number.isFinite(ev.time), `AudioParam event time must be finite: ${JSON.stringify(ev)}`);
      if ('val' in ev) {
        assert.ok(Number.isFinite(ev.val), `AudioParam event val must be finite: ${JSON.stringify(ev)}`);
      }
    }
  }
  player.pause();
  player.dispose();
});

test('WebAudioPlayer lazily creates ConvolverNode with normalize=false when reverb is active and keeps dry AudioBuffer bit-identical', async () => {
  const mockCtx = createMockAudioContext(48000);
  const convolvers = [];
  mockCtx.createConvolver = () => {
    let assignedBuffer = null;
    let normalizeAtBufferAssign = null;
    const node = {
      normalize: true,
      connections: [],
      disconnected: false,
      get buffer() {
        return assignedBuffer;
      },
      set buffer(buf) {
        normalizeAtBufferAssign = node.normalize;
        assignedBuffer = buf;
      },
      get normalizeAtBufferAssign() {
        return normalizeAtBufferAssign;
      },
      connect(dest) {
        node.connections.push(dest);
        return dest;
      },
      disconnect() {
        node.disconnected = true;
      },
    };
    convolvers.push(node);
    return node;
  };

  const tl = new Timeline({ fps: 60, seed: 33, duration: 1.5, reverb: { preset: 'room', wet: 0.22, seed: 42 } });
  tl.sfx({ preset: 'impact', volume: 0.8, pan: -0.3, seed: 42 }, 0.05);
  const voicePcm = new Float32Array(4800).fill(0.1);
  const player = new WebAudioPlayer({ audioContext: mockCtx, lookaheadSec: 0.5 });

  const graph = tl.toAudioEventGraph();
  graph.voiceTracks.push({
    time: 0.2,
    durationSec: 0.1,
    pcm: { left: voicePcm, right: voicePcm, sampleRate: 48000 },
  });

  await player.prepareGraph(graph);

  // ConvolverNode created lazily with normalize=false BEFORE buffer assignment
  assert.equal(convolvers.length, 1);
  assert.equal(convolvers[0].normalize, false);
  assert.equal(convolvers[0].normalizeAtBufferAssign, false);

  const expectedIr = generateImpulseResponse({ preset: 'room', seed: 42, sampleRate: 48000 });
  assert.deepEqual(convolvers[0].buffer.getChannelData(0), expectedIr.left);
  assert.deepEqual(convolvers[0].buffer.getChannelData(1), expectedIr.right);

  // Dry AudioBuffer remains bit-identical to generateFoleySamples()
  const expectedDry = generateFoleySamples({
    preset: 'impact',
    sampleRate: 48000,
    pitch: 1.0,
    volume: 0.8,
    pan: -0.3,
    seed: 42,
  });
  assert.deepEqual(player._sfxSchedule[0].buffer.getChannelData(0), expectedDry.left);
  assert.deepEqual(player._sfxSchedule[0].buffer.getChannelData(1), expectedDry.right);

  // Play and verify SFX sends to both dryBus and sendBus, while voice sends only to dryBus by default
  player.play(0);
  mockCtx.currentTime = 0.25;
  player._schedulerTick();
  assert.equal(mockCtx.startedSources.length, 2);
  const sfxSrc = mockCtx.startedSources[0];
  const voiceSrc = mockCtx.startedSources[1];
  assert.ok(sfxSrc.connections.includes(player._dryBus));
  assert.ok(sfxSrc.connections.includes(player._sendBus));
  assert.ok(voiceSrc.connections.includes(player._dryBus));
  assert.equal(voiceSrc.connections.includes(player._sendBus), false);

  player.dispose();
  assert.equal(convolvers[0].disconnected, true);
});

test('WebAudioPlayer falls back to pure-JS convolveStereo preserveTail clamped to durationSec - cue.time when createConvolver is absent', async () => {
  const mockCtx = createMockAudioContext(48000);
  assert.equal(mockCtx.createConvolver, undefined);

  const player = new WebAudioPlayer({ audioContext: mockCtx, lookaheadSec: 1.0 });
  await player.prepareGraph({
    durationSec: 0.6,
    reverb: { preset: 'hall', wet: 0.35, seed: 12 },
    sfxEvents: [{ time: 0.1, preset: 'click', volume: 0.8, seed: 5 }],
    voiceTracks: [],
    bgmTracks: [],
  });

  player.play(0);
  assert.equal(mockCtx.startedSources.length, 1);
  const buf = mockCtx.startedSources[0].buffer;
  const maxRemainingSamples = Math.round((0.6 - 0.1) * 48000); // 24000 samples
  const dryClickLen = generateFoleySamples({ preset: 'click', sampleRate: 48000 }).left.length; // 1680 samples
  assert.ok(buf.length > dryClickLen, `Expected reverb tail > dry length (${buf.length} vs ${dryClickLen})`);
  assert.equal(buf.length, maxRemainingSamples, 'Fallback buffer must clamp cleanly to durationSec - cue.time');

  const chL = buf.getChannelData(0);
  let tailSq = 0;
  for (let i = 4000; i < 20000; i++) {
    tailSq += chL[i] * chL[i];
  }
  const tailRms = Math.sqrt(tailSq / 16000);
  assert.ok(tailRms > 1e-4, `Expected audible fallback reverb tail > 1e-4, got ${tailRms}`);

  player.dispose();
});

test('WebAudioPlayer ignores 0-duration voiceTrack metadata and still ducks BGM via buffer.duration', async () => {
  const mockCtx = createMockAudioContext(48000);
  const bank = new SampleBank({ sampleRate: 48000, audioContext: mockCtx });
  await bank.scanSampleDir(SFX_DIR);

  const voicePcm = new Float32Array(48000 * 2.0);
  const player = new WebAudioPlayer({ audioContext: mockCtx, sampleBank: bank, lookaheadSec: 0.25 });

  await player.prepareGraph({
    durationSec: 5.0,
    sfxEvents: [],
    voiceTracks: [
      {
        time: 1.5,
        durationSec: 0,
        adapterResult: { durationSec: 0 },
        pcm: { left: voicePcm, right: voicePcm, sampleRate: 48000 },
      },
    ],
    bgmTracks: [
      {
        time: 0,
        audioPath: 'ambient_pad.mp3',
        volume: 0.4,
        duckTo: 0.25,
        loop: true,
        fadeIn: 0.05,
        fadeOut: 0.05,
      },
    ],
  });

  assert.equal(player._duckSpans.length, 1);
  assert.equal(player._duckSpans[0].start, 1.5);
  assert.equal(player._duckSpans[0].end, 3.5);

  player.play(0);
  const bgmGain = mockCtx.gainNodes[1];
  const duckRampDown = bgmGain.gain.events.find(
    (e) => e.type === 'linearRampToValueAtTime' && Math.abs(e.time - 1.5) < 1e-6,
  );
  const duckRampUp = bgmGain.gain.events.find(
    (e) => e.type === 'linearRampToValueAtTime' && Math.abs(e.time - 3.75) < 1e-6,
  );
  assert.ok(duckRampDown, 'BGM gain must duck down when raw graph has durationSec: 0');
  assert.ok(Math.abs(duckRampDown.val - 0.4 * 0.25) < 1e-6);
  assert.ok(duckRampUp, 'BGM gain must recover after voice buffer duration + 0.25s');
  assert.ok(Math.abs(duckRampUp.val - 0.4) < 1e-6);

  player.dispose();
});

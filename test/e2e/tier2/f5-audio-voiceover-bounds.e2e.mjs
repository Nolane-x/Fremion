import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function loadSdk(ctx) {
  return import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
}

async function assertFremionBinPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
}

function windowRms(samples, channels, sampleRate, startSec, endSec) {
  const startFrame = Math.max(0, Math.floor(startSec * sampleRate));
  const endFrame = Math.min(Math.floor(samples.length / channels), Math.ceil(endSec * sampleRate));
  let sumSq = 0;
  let count = 0;
  for (let f = startFrame; f < endFrame; f++) {
    const idx = f * channels;
    for (let c = 0; c < channels; c++) {
      const s = samples[idx + c];
      assert.ok(Number.isFinite(s), `Non-finite sample at frame ${f}`);
      sumSq += s * s;
      count += 1;
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

export const tests = [
  {
    id: 'T2-F5-01',
    tier: 2,
    feature: 'F5',
    name: 'Silent graph vs multi-source overdriven amplitude (> 1.0) soft-knee limiter clamp',
    async run(ctx) {
      const { OfflineMixer } = await loadSdk(ctx);

      const mixer = new OfflineMixer({ sampleRate: 48000 });

      const silentRes = await mixer.mix({
        durationSec: 0.5,
        sampleRate: 48000,
        channels: 2,
        sfxEvents: [],
        voiceTracks: [],
        bgmTracks: [],
      });
      const silentWav = ctx.mediaProbe.parseWavBuffer(silentRes.wavBytes);
      assert.equal(silentWav.peak, 0);
      assert.equal(silentWav.rms, 0);
      assert.equal(silentWav.clippingCount, 0);

      const loudWavPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'loud-1.wav',
        durationSec: 0.4,
        frequency: 220,
        amplitude: 1.0,
      });

      const hotRes = await mixer.mix({
        durationSec: 0.6,
        sampleRate: 48000,
        channels: 2,
        sfxEvents: [
          { time: 0.05, preset: 'impact', volume: 2.0, pitch: 1, pan: 0, seed: 1 },
          { time: 0.05, preset: 'impact', volume: 2.0, pitch: 1, pan: 0, seed: 2 },
          { time: 0.05, preset: 'impact', volume: 2.0, pitch: 1, pan: 0, seed: 3 },
          { time: 0.05, preset: 'subDrop', volume: 2.0, pitch: 1, pan: 0, seed: 4 },
          { time: 0.05, preset: 'subDrop', volume: 2.0, pitch: 1, pan: 0, seed: 5 },
          { time: 0.05, preset: 'sample', sampleId: loudWavPath, volume: 2.0, pitch: 1, pan: 0, seed: 6 },
        ],
        voiceTracks: [],
        bgmTracks: [],
      });
      const hotWav = ctx.mediaProbe.parseWavBuffer(hotRes.wavBytes);
      ctx.assert.assertValidWav(hotWav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxClippingCount: 0,
        maxPeak: 1.0,
      });
      assert.ok(hotWav.peak <= 0.985 + 1e-4, `Expected soft-knee limiter ceiling <= 0.985, got ${hotWav.peak}`);
    },
  },
  {
    id: 'T2-F5-02',
    tier: 2,
    feature: 'F5',
    name: 'Missing, truncated, and non-audio .wav / .mp3 asset rejection',
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg']);
      const { SampleBank, OfflineMixer } = await loadSdk(ctx);

      const missingWav = path.join(ctx.tempDir, 'does-not-exist.wav');
      const badWav = path.join(ctx.tempDir, 'corrupt.wav');
      const badMp3 = path.join(ctx.tempDir, 'corrupt.mp3');
      await fs.writeFile(badWav, 'NOT_RIFF_CORRUPT_WAV_BYTES', 'utf8');
      await fs.writeFile(badMp3, 'ID3_BROKEN_CORRUPT_MP3_BYTES', 'utf8');

      const bank = new SampleBank({ sampleRate: 48000 });
      await assert.rejects(() => bank.loadSample(missingWav));
      await assert.rejects(() => bank.loadSample(badMp3));

      const mixer = new OfflineMixer({ sampleRate: 48000 });
      await assert.rejects(() =>
        mixer.mix({
          durationSec: 0.5,
          sampleRate: 48000,
          channels: 2,
          sfxEvents: [{ time: 0, preset: 'sample', sampleId: badWav, volume: 0.8, pitch: 1, pan: 0, seed: 1 }],
          voiceTracks: [],
          bgmTracks: [],
        }),
      );
    },
  },
  {
    id: 'T2-F5-03',
    tier: 2,
    feature: 'F5',
    name: 'Zero/negative/NaN AudioEventGraph durationSec and unknown SFX preset rejection',
    async run(ctx) {
      const { OfflineMixer, generateFoleySamples } = await loadSdk(ctx);
      const mixer = new OfflineMixer({ sampleRate: 48000 });

      for (const badDur of [0, -1, NaN]) {
        await assert.rejects(
          () => mixer.mix({ durationSec: badDur, sampleRate: 48000, channels: 2, sfxEvents: [], voiceTracks: [], bgmTracks: [] }),
          RangeError,
        );
      }

      await assert.rejects(
        () =>
          mixer.mix({
            durationSec: 0.5,
            sampleRate: 48000,
            channels: 2,
            sfxEvents: [{ time: 0, preset: 'sample', volume: 0.7, pitch: 1, pan: 0, seed: 1 }],
            voiceTracks: [],
            bgmTracks: [],
          }),
        /sampleId/i,
      );

      assert.throws(() => generateFoleySamples({ preset: 'bogus_sfx_preset' }), RangeError);
    },
  },
  {
    id: 'T2-F5-04',
    tier: 2,
    feature: 'F5',
    name: 'Extreme BGM sidechain ducking overlap and oversized fadeIn/fadeOut clamping',
    async run(ctx) {
      const { OfflineMixer, MockSilentVoiceAdapter } = await loadSdk(ctx);

      const bgmPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'bgm-220hz.wav',
        durationSec: 1.0,
        frequency: 220,
        amplitude: 0.5,
      });

      const voDir = path.join(ctx.tempDir, 'vo');
      const silentVo = new MockSilentVoiceAdapter();
      const vo1 = await silentVo.synthesize({ text: 'Một hai ba bốn năm', language: 'vi', outputDir: voDir });
      const vo2 = await silentVo.synthesize({ text: 'Sáu bảy tám chín mười', language: 'vi', outputDir: voDir });

      const mixer = new OfflineMixer({ sampleRate: 48000 });
      const duckedMix = await mixer.mix({
        durationSec: 3.0,
        sampleRate: 48000,
        channels: 2,
        sfxEvents: [],
        voiceTracks: [
          { time: 0.5, audioPath: vo1.audioPath, durationSec: 1.5, volume: 1.0 },
          { time: 1.2, audioPath: vo2.audioPath, durationSec: 1.3, volume: 1.0 },
        ],
        bgmTracks: [
          { time: 0, audioPath: bgmPath, volume: 0.8, duckTo: 0.1, loop: true, fadeIn: 5.0, fadeOut: 5.0 },
        ],
      });

      const wav = ctx.mediaProbe.parseWavBuffer(duckedMix.wavBytes);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        minDurationSec: 2.95,
        maxDurationSec: 3.05,
        nonSilent: true,
      });

      const controlMix = await mixer.mix({
        durationSec: 3.0,
        sampleRate: 48000,
        channels: 2,
        sfxEvents: [],
        voiceTracks: [],
        bgmTracks: [
          { time: 0, audioPath: bgmPath, volume: 0.8, duckTo: 0.1, loop: true, fadeIn: 5.0, fadeOut: 5.0 },
        ],
      });
      const controlWav = ctx.mediaProbe.parseWavBuffer(controlMix.wavBytes);

      const rmsPre = windowRms(wav.samples, 2, 48000, 0.25, 0.35);
      const rmsDucked = windowRms(wav.samples, 2, 48000, 1.2, 2.0);
      const rmsControlMid = windowRms(controlWav.samples, 2, 48000, 1.2, 2.0);

      assert.ok(rmsDucked < rmsPre, `Expected ducked RMS (${rmsDucked}) < pre-duck RMS (${rmsPre})`);
      assert.ok(
        rmsDucked < rmsControlMid * 0.25,
        `Expected ducked BGM RMS (${rmsDucked}) << unducked control (${rmsControlMid})`,
      );
    },
  },
  {
    id: 'T2-F5-05',
    tier: 2,
    feature: 'F5',
    name: 'Invalid VoiceoverAdapter and return payload contract rejection',
    async run(ctx) {
      const {
        assertVoiceoverAdapter,
        assertVoiceoverResult,
        FileAudioVoiceAdapter,
        VoiceoverAdapterError,
      } = await loadSdk(ctx);

      for (const badAdapter of [
        null,
        {},
        { id: '', synthesize: async () => {} },
        { id: 'no-synth' },
        { id: 'bad-list', synthesize: async () => {}, listVoices: 'nope' },
      ]) {
        assert.throws(() => assertVoiceoverAdapter(badAdapter), TypeError);
      }

      assert.throws(() => assertVoiceoverResult({ durationSec: 1, sampleRate: 48000 }), TypeError);
      assert.throws(() => assertVoiceoverResult({ audioPath: 'a.wav', durationSec: 0, sampleRate: 48000 }), RangeError);
      assert.throws(() => assertVoiceoverResult({ audioPath: 'a.wav', durationSec: 1, sampleRate: -1 }), RangeError);
      assert.throws(
        () =>
          assertVoiceoverResult({
            audioPath: 'a.wav',
            durationSec: 1,
            sampleRate: 48000,
            wordTimings: [{ word: 'a', start: 1, end: 0.5 }],
          }),
        TypeError,
      );

      const fileAdapter = new FileAudioVoiceAdapter({
        manifest: { beat_missing: path.join(ctx.tempDir, 'nonexistent-vo.wav') },
      });
      await assert.rejects(
        () =>
          fileAdapter.synthesize({
            beatId: 'beat_missing',
            text: 'Xin chào',
            language: 'vi',
            outputDir: ctx.tempDir,
          }),
        VoiceoverAdapterError,
      );
    },
  },
  {
    id: 'T2-F5-06',
    tier: 2,
    feature: 'F5',
    name: 'Mixed real .mp3/.wav + procedural Foley + MockVoiceoverAdapter MP4 mux boundary',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await assertFremionBinPresent(ctx);

      const bgmMp3 = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');
      const chimeWav = path.join(ctx.repoRoot, 'assets', 'sfx', 'chime_harmonic.wav');
      await fs.access(bgmMp3);
      await fs.access(chimeWav);

      const voAdapter = ctx.fixtures.createMockVoiceoverAdapter({ id: 't2-f5-06-vo' });
      const voDir = path.join(ctx.tempDir, 'vo');
      const voRes = await voAdapter.synthesize({
        text: 'Đạo hàm tức thời',
        language: 'vi',
        outputDir: voDir,
      });

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 'mixed-audio-scene.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, TextNode } from ${JSON.stringify(importUrl)};

export const id = 't2-f5-06-audio-mux';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

const VOICE_RESULT = ${JSON.stringify(voRes)};
const BGM_PATH = ${JSON.stringify(bgmMp3)};
const CHIME_PATH = ${JSON.stringify(chimeWav)};

export async function setup(ctx) {
  const title = new TextNode({
    id: 'audio_title',
    text: 'Đạo hàm tức thời',
    x: 0,
    y: 0,
    fontSize: 52,
    color: PALETTE.inkPure,
    opacity: 0,
  });
  ctx.stage.add(title);
  ctx.timeline.to(title, { opacity: 1 }, { at: 0, duration: 0.5, ease: 'expo.out' });

  if (ctx.audio) {
    ctx.audio.addSfx({ time: 0.1, preset: 'whoosh', volume: 0.65, pitch: 1, pan: -0.2, seed: 42 });
    ctx.audio.addSfx({ time: 0.8, preset: 'sample', sampleId: CHIME_PATH, volume: 0.7, pitch: 1, pan: 0.2, seed: 7 });
    ctx.audio.addVoiceover({ time: 0.3, adapterResult: VOICE_RESULT, volume: 0.9 });
    ctx.audio.addBgm({ time: 0, audioPath: BGM_PATH, volume: 0.14, duckTo: 0.28, loop: true });
  }
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const outMp4 = path.join(ctx.tempDir, 'mixed-audio.mp4');
      const res = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4]);
      assert.equal(res.code, 0, `fremion render failed:\n${res.stderr}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        hasVideo: true,
        hasAudio: true,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 2.0,
        durationToleranceSec: 0.25,
        maxAvSyncDeltaSec: 0.1,
      });
    },
  },
];

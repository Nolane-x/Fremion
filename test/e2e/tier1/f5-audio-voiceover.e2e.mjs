import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

function computeChannelRms(samples, channels, channelIdx, sampleRate, startSec, endSec) {
  const s0 = Math.max(0, Math.floor(startSec * sampleRate));
  const s1 = Math.min(Math.floor(samples.length / channels), Math.floor(endSec * sampleRate));
  if (s1 <= s0) return 0;
  let sumSq = 0;
  let count = 0;
  for (let frame = s0; frame < s1; frame++) {
    const v = samples[frame * channels + channelIdx];
    sumSq += v * v;
    count++;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function computeWindowRms(samples, channels, sampleRate, startSec, endSec) {
  const s0 = Math.max(0, Math.floor(startSec * sampleRate));
  const s1 = Math.min(Math.floor(samples.length / channels), Math.floor(endSec * sampleRate));
  if (s1 <= s0) return 0;
  let sumSq = 0;
  let count = 0;
  for (let frame = s0; frame < s1; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const v = samples[frame * channels + ch];
      sumSq += v * v;
      count++;
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function createMockAudioContext(sampleRate = 48000) {
  const scheduledStarts = [];
  const createdBuffers = [];
  const makeParam = (initial = 1) => ({
    value: initial,
    events: [],
    setValueAtTime(v, t) { this.events.push({ type: 'set', v, t }); },
    linearRampToValueAtTime(v, t) { this.events.push({ type: 'ramp', v, t }); },
    cancelScheduledValues(t) { this.events.push({ type: 'cancel', t }); },
  });
  return {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: { kind: 'destination' },
    scheduledStarts,
    createdBuffers,
    resume: async () => {},
    close: async () => {},
    createGain: () => ({ gain: makeParam(1), connect() {}, disconnect() {} }),
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      const buf = {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (ch) => data[ch],
        copyToChannel: (src, ch) => data[ch].set(src),
      };
      createdBuffers.push(buf);
      return buf;
    },
    createBufferSource() {
      const node = {
        buffer: null,
        loop: false,
        onended: null,
        connect() {},
        disconnect() {},
        start(when = 0, offset = 0) {
          scheduledStarts.push({ when, offset, duration: node.buffer?.duration ?? 0 });
        },
        stop() {},
      };
      return node;
    },
  };
}

export const tests = [
  {
    id: 't1-f5-01',
    tier: 1,
    feature: 'F5',
    name: 'All 28 Procedural Foley presets (including 7 core presets) synthesize deterministically and mix cleanly with WebAudioPlayer parity',
    timeoutMs: 60_000,
    async run(ctx) {
      const { FOLEY_CORE_PRESETS, FOLEY_PRESETS, generateFoleySamples } = await import(srcUrl(ctx.repoRoot, 'src/audio/foley.js'));
      const { OfflineMixer } = await import(srcUrl(ctx.repoRoot, 'src/audio/offline-mixer.js'));
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { WebAudioPlayer } = await import(srcUrl(ctx.repoRoot, 'src/audio/webaudio-player.js'));

      assert.deepEqual(
        [...FOLEY_CORE_PRESETS],
        ['whoosh', 'impact', 'subDrop', 'tick', 'click', 'pen', 'chime'],
      );
      assert.ok(FOLEY_PRESETS.length >= 24, `Expected >= 24 FOLEY_PRESETS, got ${FOLEY_PRESETS.length}`);
      assert.equal(FOLEY_PRESETS.length, 28);

      for (const preset of FOLEY_PRESETS) {
        const a = generateFoleySamples({ preset, sampleRate: 48000, seed: 77, volume: 0.8 });
        const b = generateFoleySamples({ preset, sampleRate: 48000, seed: 77, volume: 0.8 });
        assert.deepEqual(a.left, b.left, `Preset "${preset}" left channel must be deterministic`);
        assert.deepEqual(a.right, b.right, `Preset "${preset}" right channel must be deterministic`);
      }

      const buildTimeline = () => {
        const tl = new Timeline({ fps: 60, seed: 1337, duration: 4.0 });
        FOLEY_PRESETS.forEach((preset, i) => {
          const pan = -0.8 + (i / Math.max(1, FOLEY_PRESETS.length - 1)) * 1.6;
          tl.sfx({ preset, volume: 0.65, pitch: 1 + (i % 7) * 0.03, pan }, i * 0.12);
        });
        return tl;
      };

      const wavPathA = path.join(ctx.tempDir, 'foley-a.wav');
      const wavPathB = path.join(ctx.tempDir, 'foley-b.wav');
      const mixer = new OfflineMixer({ sampleRate: 48000 });
      await mixer.mix(buildTimeline(), { outputPath: wavPathA });
      await mixer.mix(buildTimeline(), { outputPath: wavPathB });

      const bufA = await fs.readFile(wavPathA);
      const bufB = await fs.readFile(wavPathB);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 'procedural-foley-wav');

      const wav = await ctx.mediaProbe.parseWav(wavPathA);
      ctx.assert.assertValidWav(wav, { sampleRate: 48000, channels: 2, bitsPerSample: 16, nonSilent: true, maxClippingCount: 0 });

      // Verify WebAudioPlayer consumes the identical AudioEventGraph cleanly
      const mockCtx = createMockAudioContext(48000);
      const player = new WebAudioPlayer({ audioContext: mockCtx, lookaheadSec: 4.5 });
      await player.prepareGraph(buildTimeline().toAudioEventGraph());
      player.play(0);
      assert.equal(mockCtx.scheduledStarts.length, FOLEY_PRESETS.length);
      player.dispose();
    },
  },

  {
    id: 't1-f5-02',
    tier: 1,
    feature: 'F5',
    name: 'SampleBank decodes repository .wav and .mp3 SFX assets and OfflineMixer mixes them with pitch and pan',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg']);
      const { SampleBank } = await import(srcUrl(ctx.repoRoot, 'src/audio/sample-bank.js'));
      const { OfflineMixer } = await import(srcUrl(ctx.repoRoot, 'src/audio/offline-mixer.js'));
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));

      const sfxDir = path.join(ctx.repoRoot, 'assets', 'sfx');
      const bank = new SampleBank({ sampleRate: 48000, baseDir: sfxDir });
      const scanned = await bank.scanSampleDir(sfxDir, { preload: true });
      const ids = scanned.map((s) => s.id);
      assert.ok(ids.includes('chime_harmonic.wav'));
      assert.ok(ids.includes('clock_tick.wav'));
      assert.ok(ids.includes('impact_heavy.wav'));
      assert.ok(ids.includes('whoosh_air.mp3'));

      const tl = new Timeline({ fps: 60, duration: 2.5 });
      tl.sfx({ preset: 'sample', sampleId: 'chime_harmonic.wav', pitch: 1.05, pan: -0.5, volume: 0.7 }, 0.1)
        .sfx({ preset: 'sample', sampleId: 'clock_tick.wav', pitch: 1.2, pan: 0.0, volume: 0.7 }, 0.6)
        .sfx({ preset: 'sample', sampleId: 'impact_heavy.wav', pitch: 0.95, pan: 0.5, volume: 0.75 }, 1.0)
        .sfx({ preset: 'sample', sampleId: 'whoosh_air.mp3', pitch: 1.1, pan: -0.2, volume: 0.7 }, 1.4);

      const outWav = path.join(ctx.tempDir, 'samples-mix.wav');
      const mixer = new OfflineMixer({ sampleRate: 48000, sampleBank: bank });
      await mixer.mix(tl, { outputPath: outWav });

      const wav = await ctx.mediaProbe.parseWav(outWav);
      ctx.assert.assertValidWav(wav, { sampleRate: 48000, channels: 2, bitsPerSample: 16, nonSilent: true, maxClippingCount: 0 });
    },
  },

  {
    id: 't1-f5-03',
    tier: 1,
    feature: 'F5',
    name: 'OfflineMixer performs BGM looping, voiceover sidechain ducking, and master limiter clamping',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg']);
      const { OfflineMixer } = await import(srcUrl(ctx.repoRoot, 'src/audio/offline-mixer.js'));

      // Use a silent voice WAV so we directly measure pure ducked BGM RMS during [1.3s, 2.1s]
      const silentVoicePath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'silent-voice-1s.wav',
        durationSec: 1.0,
        amplitude: 0,
      });
      const bgmPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');

      const outWav = path.join(ctx.tempDir, 'bgm-ducked.wav');
      const mixer = new OfflineMixer({ sampleRate: 48000 });
      await mixer.mix(
        {
          durationSec: 4.0,
          sampleRate: 48000,
          channels: 2,
          sfxEvents: [],
          voiceTracks: [
            { time: 1.2, audioPath: silentVoicePath, durationSec: 1.0, volume: 1.0 },
          ],
          bgmTracks: [
            { time: 0, audioPath: bgmPath, volume: 0.55, duckTo: 0.25, loop: true, fadeIn: 0.05, fadeOut: 0.05 },
          ],
        },
        { outputPath: outWav },
      );

      const wav = await ctx.mediaProbe.parseWav(outWav);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxPeak: 0.985,
        maxClippingCount: 0,
      });

      const unDuckedRms = computeWindowRms(wav.samples, wav.channels, wav.sampleRate, 0.3, 0.8);
      const duckedRms = computeWindowRms(wav.samples, wav.channels, wav.sampleRate, 1.3, 2.1);
      assert.ok(unDuckedRms > 0.01, `Expected audible BGM before voiceover, got rms=${unDuckedRms}`);
      assert.ok(
        duckedRms < unDuckedRms * 0.5,
        `Expected sidechain ducking to reduce BGM RMS (unducked=${unDuckedRms.toFixed(4)}, ducked=${duckedRms.toFixed(4)})`,
      );
    },
  },

  {
    id: 't1-f5-04',
    tier: 1,
    feature: 'F5',
    name: 'VoiceoverAdapter contract supports MockSilent, FileAudio, and external ESM plugins seamlessly',
    timeoutMs: 60_000,
    async run(ctx) {
      const {
        MockSilentVoiceAdapter,
        FileAudioVoiceAdapter,
        assertVoiceoverAdapter,
        assertVoiceoverResult,
      } = await import(srcUrl(ctx.repoRoot, 'src/audio/voiceover-adapter.js'));
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { OfflineMixer } = await import(srcUrl(ctx.repoRoot, 'src/audio/offline-mixer.js'));

      // 1. MockSilentVoiceAdapter
      const silentAdapter = new MockSilentVoiceAdapter();
      assertVoiceoverAdapter(silentAdapter);
      const silentVoices = await silentAdapter.listVoices();
      assert.ok(silentVoices.length >= 2);
      const silentRes = await silentAdapter.synthesize({
        text: 'Đạo hàm của x bình phương là hai x',
        language: 'vi',
        outputDir: path.join(ctx.tempDir, 'silent'),
      });
      assertVoiceoverResult(silentRes);
      const silentWav = await ctx.mediaProbe.parseWav(silentRes.audioPath);
      ctx.assert.assertValidWav(silentWav, { sampleRate: 48000, channels: 2, nonSilent: false, maxClippingCount: 0 });

      // 2. FileAudioVoiceAdapter
      const prerecordedPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'beat_01_vi.wav',
        durationSec: 0.4,
        frequency: 392,
      });
      const fileAdapter = new FileAudioVoiceAdapter({
        manifest: { beat_01: { audioPath: prerecordedPath } },
      });
      assertVoiceoverAdapter(fileAdapter);
      const fileRes = await fileAdapter.synthesize({
        text: 'Nghịch lý không chia không',
        language: 'vi',
        beatId: 'beat_01',
        outputDir: path.join(ctx.tempDir, 'file-out'),
      });
      assertVoiceoverResult(fileRes);
      ctx.assert.assertValidWav(await ctx.mediaProbe.parseWav(fileRes.audioPath), { nonSilent: true });

      // 3. External ESM adapter plugin
      const pluginPath = await ctx.fixtures.writeVoiceoverAdapter(ctx.tempDir);
      const pluginAdapter = await import(pathToFileURL(pluginPath).href);
      assertVoiceoverAdapter(pluginAdapter);
      const extRes = await pluginAdapter.synthesize({
        text: 'Giới hạn hội tụ về tiếp tuyến',
        language: 'vi',
        outputDir: path.join(ctx.tempDir, 'ext-out'),
      });
      assertVoiceoverResult(extRes);
      assert.equal(extRes.wordTimings.length, 7);

      // Attach external adapter result to Timeline and mix
      const tl = new Timeline({ fps: 60 });
      tl.addVoice({ time: 0.1, adapterResult: extRes, volume: 0.9 });
      const mixedPath = path.join(ctx.tempDir, 'vo-mixed.wav');
      await new OfflineMixer({ sampleRate: 48000 }).mix(tl, { outputPath: mixedPath });
      ctx.assert.assertValidWav(await ctx.mediaProbe.parseWav(mixedPath), { nonSilent: true, maxClippingCount: 0 });
    },
  },

  {
    id: 't1-f5-05',
    tier: 1,
    feature: 'F5',
    name: 'HttpTtsAdapter synthesizes voiceover WAV and wordTimings from an HTTP TTS endpoint',
    timeoutMs: 60_000,
    async run(ctx) {
      const { HttpTtsAdapter, assertVoiceoverResult } = await import(
        srcUrl(ctx.repoRoot, 'src/audio/voiceover-adapter.js')
      );

      const wavBytes = ctx.fixtures.makeWavBuffer({ durationSec: 0.5, frequency: 330, amplitude: 0.25 });
      const server = http.createServer(async (req, res) => {
        if (req.method === 'GET' && req.url === '/voices') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify([{ id: 'vi-custom-1', name: 'Custom VI', language: 'vi' }]));
          return;
        }
        if (req.method === 'POST' && req.url === '/tts') {
          let body = '';
          for await (const chunk of req) body += chunk;
          const payload = JSON.parse(body);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            audioBase64: wavBytes.toString('base64'),
            format: 'wav',
            durationSec: 0.5,
            sampleRate: 48000,
            wordTimings: String(payload.text).split(/\s+/).map((w, idx) => ({
              word: w,
              start: idx * 0.15,
              end: (idx + 1) * 0.15,
            })),
          }));
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      });

      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });

      try {
        const { port } = server.address();
        const adapter = new HttpTtsAdapter({
          endpoint: `http://127.0.0.1:${port}/tts`,
          voicesEndpoint: `http://127.0.0.1:${port}/voices`,
          timeoutMs: 5000,
          maxRetries: 0,
        });

        const voices = await adapter.listVoices();
        assert.equal(voices[0].id, 'vi-custom-1');

        const res = await adapter.synthesize({
          text: 'Xin chào tích phân',
          language: 'vi',
          voiceId: 'vi-custom-1',
          outputDir: path.join(ctx.tempDir, 'http-tts'),
        });
        assertVoiceoverResult(res);
        assert.equal(res.wordTimings.length, 4);
        const parsed = await ctx.mediaProbe.parseWav(res.audioPath);
        ctx.assert.assertValidWav(parsed, { sampleRate: 48000, channels: 2, nonSilent: true, maxClippingCount: 0 });
      } finally {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    },
  },

  {
    id: 't1-f5-06',
    tier: 1,
    feature: 'F5',
    name: 'fremion render muxes Timeline AudioEventGraph into synced 48kHz stereo AAC audio in MP4',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const voAdapter = ctx.fixtures.createMockVoiceoverAdapter();
      const voRes = await voAdapter.synthesize({
        text: 'Đạo hàm tiếp tuyến hội tụ chính xác',
        language: 'vi',
        outputDir: path.join(ctx.tempDir, 'vo'),
      });

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f5-av-mux',
        durationInFrames: 120,
        sfx: 'chime',
        withVoiceover: true,
      });

      const wrapperPath = path.join(ctx.tempDir, 'scene-with-vo.js');
      await fs.writeFile(
        wrapperPath,
        `import base from ${JSON.stringify(pathToFileURL(scenePath).href)};
export default {
  ...base,
  defaultProps: {
    ...base.defaultProps,
    voiceTrack: { time: 0.1, audioPath: ${JSON.stringify(voRes.audioPath)}, durationSec: ${voRes.durationSec}, volume: 0.9 },
  },
};
`,
        'utf8',
      );

      const outMp4 = path.join(ctx.tempDir, 'av-mux.mp4');
      const res = await ctx.cli.runFremion(['render', wrapperPath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(res.code, 0, `fremion render failed:\n${res.stderr}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        hasVideo: true,
        hasAudio: true,
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 2.0,
        maxAvSyncDeltaSec: 0.1,
      });
    },
  },

  {
    id: 't1-f5-07',
    tier: 1,
    feature: 'F5',
    name: 'W4-M3 Broadcast Audio: spatial panning, room convolution reverb, and -14 LUFS / -1.0 dBTP mastered MP4 demux parity',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      const { decodeWav } = await import(srcUrl(ctx.repoRoot, 'src/audio/wav-encoder.js'));
      const { measureLoudnessLufs } = await import(srcUrl(ctx.repoRoot, 'src/audio/loudness.js'));
      const { OfflineMixer } = await import(srcUrl(ctx.repoRoot, 'src/audio/offline-mixer.js'));
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { Node } = await import(srcUrl(ctx.repoRoot, 'src/core/node.js'));

      const indexUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const voiceWavPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'broadcast-voice.wav',
        durationSec: 1.1,
        frequency: 280,
        amplitude: 0.2,
      });

      const scenePath = path.join(ctx.tempDir, 'w4m3-broadcast-audio.js');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, LAYOUT, TextNode, Node } from ${JSON.stringify(indexUrl)};

export const id = 't1-f5-07-broadcast-audio';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = 60;
export const durationInFrames = 180;

export async function setup(ctx) {
  const { stage, timeline, audio } = ctx;
  const title = new TextNode({
    id: 'broadcast_title',
    text: 'Âm thanh Không gian Broadcast'.normalize('NFC'),
    x: 0,
    y: -180,
    fontSize: 44,
    color: PALETTE.inkPure,
    opacity: 1,
  });
  const leftNode = new Node({ id: 'spatial_left', x: -720, y: 40 });
  const rightNode = new Node({ id: 'spatial_right', x: 720, y: 40 });
  stage.add(title, leftNode, rightNode);

  timeline.to(leftNode, { y: 20 }, { at: 0.1, duration: 0.25, sfx: { preset: 'uiConfirm', volume: 0.55 } });
  timeline.to(rightNode, { y: 20 }, { at: 2.1, duration: 0.25, sfx: { preset: 'uiConfirm', volume: 0.55 } });
  audio.addVoiceover({ time: 0.85, audioPath: ${JSON.stringify(voiceWavPath)}, durationSec: 1.1, volume: 0.9 });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      // Invalid CLI flags must fail loudly without emitting MP4
      const badMp4 = path.join(ctx.tempDir, 'invalid-should-not-exist.mp4');
      const badLufsRes = await ctx.cli.runFremion(['render', scenePath, '--out', badMp4, '--lufs', '2']);
      assert.notEqual(badLufsRes.code, 0, 'Expected --lufs 2 to fail validation');
      const badReverbRes = await ctx.cli.runFremion(['render', scenePath, '--out', badMp4, '--reverb', 'cathedral']);
      assert.notEqual(badReverbRes.code, 0, 'Expected --reverb cathedral to fail validation');
      await assert.rejects(() => fs.access(badMp4), { code: 'ENOENT' });

      const outMp4 = path.join(ctx.tempDir, 'broadcast-mastered.mp4');
      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', outMp4, '--lufs', '-14', '--true-peak', '-1', '--reverb', 'room'],
        { timeoutMs: 300_000 },
      );
      assert.equal(renderRes.code, 0, `fremion render failed:\n${renderRes.stderr}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        hasVideo: true,
        hasAudio: true,
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 3.0,
        maxAvSyncDeltaSec: 0.1,
      });

      const demuxWavPath = path.join(ctx.tempDir, 'broadcast-demux.wav');
      await execFileAsync(
        ctx.toolchain.ffmpeg.path,
        ['-y', '-i', outMp4, '-vn', '-acodec', 'pcm_s16le', '-ar', '48000', '-ac', '2', demuxWavPath],
        { windowsHide: true, timeout: 60_000 },
      );

      const demuxWav = await ctx.mediaProbe.parseWav(demuxWavPath);
      ctx.assert.assertValidWav(demuxWav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxClippingCount: 0,
      });

      const decoded = decodeWav(await fs.readFile(demuxWavPath));
      const loudness = measureLoudnessLufs(decoded);
      assert.ok(
        Math.abs(loudness.integratedLufs - -14.0) <= 0.6,
        `Expected mastered MP4 demuxed LUFS within -14.0 +- 0.6, got ${loudness.integratedLufs}`,
      );
      assert.ok(
        loudness.truePeakDbtp <= -0.85,
        `Expected mastered MP4 demuxed truePeakDbtp <= -0.85 dBTP, got ${loudness.truePeakDbtp}`,
      );

      // Verify spatial panning L/R dominance in demuxed audio
      const leftWinL = computeChannelRms(demuxWav.samples, 2, 0, 48000, 0.10, 0.36);
      const leftWinR = computeChannelRms(demuxWav.samples, 2, 1, 48000, 0.10, 0.36);
      assert.ok(leftWinL > leftWinR * 1.4, `Left node cue must favor L (${leftWinL} vs ${leftWinR})`);

      const rightWinL = computeChannelRms(demuxWav.samples, 2, 0, 48000, 2.10, 2.36);
      const rightWinR = computeChannelRms(demuxWav.samples, 2, 1, 48000, 2.10, 2.36);
      assert.ok(rightWinR > rightWinL * 1.4, `Right node cue must favor R (${rightWinR} vs ${rightWinL})`);

      // Verify room reverb tail is audible after dry 0.24s uiConfirm ends at 0.34s (before 0.85s voice)
      const tailRms = computeWindowRms(demuxWav.samples, 2, 48000, 0.42, 0.72);
      assert.ok(tailRms > 5e-4, `Expected audible room reverb tail in [0.42s, 0.72s], got ${tailRms}`);

      // Verify dual-run OfflineMixer WAV determinism with reverb + mastering
      const buildParityTl = () => {
        const tl = new Timeline({ fps: 60, seed: 909, duration: 3.0, reverb: 'room' });
        const lNode = new Node({ id: 'l', x: -720, y: 40 });
        const rNode = new Node({ id: 'r', x: 720, y: 40 });
        tl.to(lNode, { y: 20 }, { at: 0.1, duration: 0.25, sfx: { preset: 'uiConfirm', volume: 0.55 } });
        tl.to(rNode, { y: 20 }, { at: 2.1, duration: 0.25, sfx: { preset: 'uiConfirm', volume: 0.55 } });
        tl.addVoice({ time: 0.85, audioPath: voiceWavPath, durationSec: 1.1, volume: 0.9 });
        return tl;
      };
      const mixer = new OfflineMixer({ sampleRate: 48000, mastering: { targetLufs: -14.0, truePeakDb: -1.0 } });
      const mixA = await mixer.mix(buildParityTl());
      const mixB = await mixer.mix(buildParityTl());
      assert.ok(Math.abs(mixA.loudness.after.integratedLufs - -14.0) <= 0.15);
      assert.ok(mixA.loudness.after.truePeakDbtp <= -1.0 + 1e-3);
      ctx.assert.assertBufferEqualDeterministic(mixA.wavBytes, mixB.wavBytes, 'w4m3-mastered-reverb-wav');
    },
  },
];

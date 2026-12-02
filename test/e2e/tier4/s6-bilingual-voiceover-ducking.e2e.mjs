import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

async function extractMixedWav(ffmpegPath, mp4Path, wavPath) {
  await execFileAsync(
    ffmpegPath,
    ['-y', '-i', mp4Path, '-vn', '-acodec', 'pcm_s16le', '-ar', '48000', '-ac', '2', wavPath],
    { windowsHide: true, timeout: 60_000 },
  );
}

function windowRms(wav, t0Sec, t1Sec) {
  const startIdx = Math.max(0, Math.floor(t0Sec * wav.sampleRate)) * wav.channels;
  const endIdx = Math.min(wav.totalFrames, Math.floor(t1Sec * wav.sampleRate)) * wav.channels;
  let sumSq = 0;
  for (let i = startIdx; i < endIdx; i++) {
    sumSq += wav.samples[i] * wav.samples[i];
  }
  const count = Math.max(1, endIdx - startIdx);
  return Math.sqrt(sumSq / count);
}

function buildBilingualSceneSource({
  sdkUrl,
  sceneId,
  viAudioPath,
  enAudioPath,
  bgmPath,
  chimePath,
  includeChime,
}) {
  const headerVi = 'Đạo hàm & Tốc độ biến thiên'.normalize('NFC');
  const subtitleEn = 'Instantaneous Rate of Change';
  assert.equal(headerVi, headerVi.normalize('NFC'));

  return `import {
  PALETTE,
  LAYOUT,
  TextNode,
  MathExpr,
} from ${JSON.stringify(sdkUrl)};

export const id = ${JSON.stringify(sceneId)};
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 420;
export const defaultProps = {
  voiceTracks: [
    { time: 1.0, audioPath: ${JSON.stringify(viAudioPath)}, volume: 1.0 },
    { time: 4.2, audioPath: ${JSON.stringify(enAudioPath)}, volume: 1.0 },
  ],
};

export async function setup(ctx) {
  const { stage, timeline, audio, props } = ctx;

  const titleVi = new TextNode({
    id: 'bilingual_title_vi',
    text: ${JSON.stringify(headerVi)},
    x: 0,
    y: -220,
    fontSize: 46,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const subtitleNode = new TextNode({
    id: 'bilingual_subtitle_en',
    text: ${JSON.stringify(subtitleEn)},
    x: 0,
    y: -140,
    fontSize: 26,
    fontFamily: 'sans',
    tracking: 0.16,
    uppercase: true,
    color: PALETTE.accentSlate,
    opacity: 0,
  });

  const eqNode = new MathExpr({
    id: 'bilingual_eq',
    latex: ${JSON.stringify('\\frac{dy}{dx} = \\lim_{\\Delta t \\to 0} \\frac{\\Delta y}{\\Delta t}')},
    displayMode: true,
    x: 0,
    y: 40,
    fontSize: 42,
    color: PALETTE.inkPure,
    opacity: 0,
  });

  stage.add(titleVi, subtitleNode, eqNode);

  timeline.to(titleVi, { opacity: 1 }, { at: 0.2, duration: 0.6, ease: 'expo.out' });
  timeline.to(subtitleNode, { opacity: 1 }, { at: 0.6, duration: 0.6, ease: 'expo.out' });
  timeline.to(eqNode, { opacity: 1 }, { at: 1.0, duration: 0.8, ease: 'power3.inOut' });

  const bgmTrack = {
    time: 0,
    audioPath: ${JSON.stringify(bgmPath)},
    volume: 0.36,
    duckTo: 0.25,
    loop: true,
    fadeIn: 0.2,
    fadeOut: 0.2,
  };
  if (audio && typeof audio.addBgm === 'function') {
    audio.addBgm(bgmTrack);
  } else if (timeline && typeof timeline.addBgm === 'function') {
    timeline.addBgm(bgmTrack);
  }

  ${
    includeChime
      ? `const chimeCue = { time: 0.2, preset: 'sample', sampleId: ${JSON.stringify(chimePath)}, volume: 0.65 };
  if (audio && typeof audio.addSfx === 'function') {
    audio.addSfx(chimeCue);
  } else if (timeline && typeof timeline.sfx === 'function') {
    timeline.sfx(chimeCue, 0.2);
  }`
      : '// Chime omitted in duck-probe pass to keep [0.3..0.9] pure BGM'
  }

  const tracks = props?.voiceTracks ?? defaultProps.voiceTracks;
  for (const vt of tracks) {
    if (audio && typeof audio.addVoiceover === 'function') {
      audio.addVoiceover(vt);
    } else if (timeline && typeof timeline.addVoice === 'function') {
      timeline.addVoice(vt);
    }
  }
}

export function evaluate(frame) {
  return { frame };
}

export default {
  id,
  width,
  height,
  fps,
  durationInFrames,
  defaultProps,
  setup,
  evaluate,
};
`;
}

export const tests = [
  {
    id: 'T4-S6-bilingual-voiceover-ducking',
    tier: 4,
    feature: 'F3,F5,F8,F9',
    name: 'Bilingual Vietnamese/English + VoiceoverAdapter + BGM Sidechain Ducking Explainer',
    timeoutMs: 1_600_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const voModuleUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'audio', 'voiceover-adapter.js')).href;
      const {
        assertVoiceoverAdapter,
        assertVoiceoverResult,
        MockSilentVoiceAdapter,
      } = await import(voModuleUrl);

      // 1. Pluggable VoiceoverAdapter synthesis (active bilingual + silent duck-probe)
      const adapterPath = await ctx.fixtures.writeVoiceoverAdapter(ctx.tempDir, {
        id: 'e2e-bilingual-vo',
      });
      const customAdapterMod = await import(pathToFileURL(adapterPath).href);
      const customAdapter = customAdapterMod.default ?? customAdapterMod;
      assertVoiceoverAdapter(customAdapter);

      const viText = 'Đạo hàm biểu diễn tốc độ biến thiên tức thời.'.normalize('NFC');
      const enText = 'The derivative measures the instantaneous rate of change.';
      const activeVoDir = path.join(ctx.tempDir, 'vo-active');
      const silentVoDir = path.join(ctx.tempDir, 'vo-silent');

      const viActive = await customAdapter.synthesize({
        text: viText,
        language: 'vi',
        voiceId: 'vi-north-1',
        speed: 1.25,
        outputDir: activeVoDir,
      });
      const enActive = await customAdapter.synthesize({
        text: enText,
        language: 'en',
        voiceId: 'en-us-1',
        speed: 1.15,
        outputDir: activeVoDir,
      });
      assertVoiceoverResult(viActive);
      assertVoiceoverResult(enActive);
      assert.ok(Array.isArray(viActive.wordTimings) && viActive.wordTimings.length >= 6);
      assert.ok(Array.isArray(enActive.wordTimings) && enActive.wordTimings.length >= 6);

      const silentAdapter = new MockSilentVoiceAdapter({
        id: 'e2e-silent-duck-probe',
        wordsPerMinuteVi: 200,
        wordsPerMinuteEn: 200,
      });
      const viSilent = await silentAdapter.synthesize({
        text: viText,
        language: 'vi',
        outputDir: silentVoDir,
      });
      const enSilent = await silentAdapter.synthesize({
        text: enText,
        language: 'en',
        outputDir: silentVoDir,
      });
      assertVoiceoverResult(viSilent);
      assertVoiceoverResult(enSilent);

      const bgmPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');
      const chimePath = path.join(ctx.repoRoot, 'assets', 'sfx', 'chime_harmonic.wav');

      const scenePath = path.join(ctx.tempDir, 'scene.js');
      const duckProbeScenePath = path.join(ctx.tempDir, 'duck-probe-scene.js');
      const auditPath = path.join(ctx.tempDir, 'audit.json');
      const bilingualMp4 = path.join(ctx.tempDir, 'bilingual.mp4');
      const mixedWavPath = path.join(ctx.tempDir, 'bilingual-mixed.wav');
      const duckProbeMp4 = path.join(ctx.tempDir, 'duck-probe.mp4');
      const duckProbeWavPath = path.join(ctx.tempDir, 'duck-probe.wav');
      const kfDir = path.join(ctx.tempDir, 'keyframes');

      await fs.writeFile(
        scenePath,
        buildBilingualSceneSource({
          sdkUrl,
          sceneId: 't4-s6-bilingual-active',
          viAudioPath: viActive.audioPath,
          enAudioPath: enActive.audioPath,
          bgmPath,
          chimePath,
          includeChime: true,
        }),
        'utf8',
      );

      await fs.writeFile(
        duckProbeScenePath,
        buildBilingualSceneSource({
          sdkUrl,
          sceneId: 't4-s6-bilingual-duck-probe',
          viAudioPath: viSilent.audioPath,
          enAudioPath: enSilent.audioPath,
          bgmPath,
          chimePath,
          includeChime: false,
        }),
        'utf8',
      );

      // 2. Active Bilingual Audit, 1080p60 Render, ffprobe & WAV Verification
      const auditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', auditPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(auditRes.code, 0, `s6 audit failed:\n${auditRes.stderr}\n${auditRes.stdout}`);
      const audit = JSON.parse(await fs.readFile(auditPath, 'utf8'));
      assert.equal(audit.passed, true, `s6 audit failed: ${JSON.stringify(audit.violations)}`);

      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', bilingualMp4, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 720_000 },
      );
      assert.equal(renderRes.code, 0, `s6 active render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(bilingualMp4);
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
        expectedDurationSec: 7.0,
        durationToleranceSec: 0.35,
        maxAvSyncDeltaSec: 0.1,
      });

      await extractMixedWav(ctx.toolchain.ffmpeg.path, bilingualMp4, mixedWavPath);
      const activeWav = await ctx.mediaProbe.parseWav(mixedWavPath);
      ctx.assert.assertValidWav(activeWav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        minDurationSec: 6.5,
        nonSilent: true,
        maxClippingCount: 0,
      });

      const viRms = windowRms(activeWav, 1.2, 3.0);
      const gapRms = windowRms(activeWav, 3.6, 4.0);
      const enRms = windowRms(activeWav, 4.4, 6.2);
      assert.ok(
        viRms > gapRms * 1.5,
        `Expected VI spoken RMS (${viRms.toFixed(5)}) > 1.5x quiet gap RMS (${gapRms.toFixed(5)})`,
      );
      assert.ok(
        enRms > gapRms * 1.5,
        `Expected EN spoken RMS (${enRms.toFixed(5)}) > 1.5x quiet gap RMS (${gapRms.toFixed(5)})`,
      );

      // 3. Pure BGM Sidechain Ducking Delta Verification (MockSilentVoiceAdapter)
      const duckRenderRes = await ctx.cli.runFremion(
        ['render', duckProbeScenePath, '--out', duckProbeMp4, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 720_000 },
      );
      assert.equal(duckRenderRes.code, 0, `s6 duck-probe render failed:\n${duckRenderRes.stderr}\n${duckRenderRes.stdout}`);

      await extractMixedWav(ctx.toolchain.ffmpeg.path, duckProbeMp4, duckProbeWavPath);
      const duckWav = await ctx.mediaProbe.parseWav(duckProbeWavPath);
      ctx.assert.assertValidWav(duckWav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        minDurationSec: 6.5,
        nonSilent: true,
        maxClippingCount: 0,
      });

      const unduckedRms = windowRms(duckWav, 0.3, 0.9);
      const duckedRms = windowRms(duckWav, 1.5, 2.9);
      assert.ok(unduckedRms > 1e-3, `Expected non-silent unducked BGM RMS > 1e-3, got ${unduckedRms}`);
      assert.ok(
        duckedRms <= unduckedRms * 0.45,
        `Expected sidechain-ducked BGM RMS (${duckedRms.toFixed(5)}) <= 0.45 * unducked (${unduckedRms.toFixed(5)})`,
      );

      // 4. Keyframes & WCAG Contrast Check
      const kfPaths = await ctx.mediaProbe.extractKeyframes(
        bilingualMp4,
        { frames: [60, 210, 360] },
        kfDir,
      );
      assert.equal(kfPaths.length, 3);
      const bgBox = { x: 16, y: 16, width: 48, height: 48 };
      const titleBox = { x: 420, y: 260, width: 1080, height: 110 };
      const eqBox = { x: 520, y: 490, width: 880, height: 180 };

      for (let i = 0; i < kfPaths.length; i++) {
        const analysis = await ctx.mediaProbe.analyzePng(kfPaths[i]);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        if (i >= 1) {
          ctx.assert.assertWcagContrast(
            analysis.computeContrast(titleBox, bgBox),
            4.5,
            `s6-title-contrast-kf${i}`,
          );
          ctx.assert.assertWcagContrast(
            analysis.computeContrast(eqBox, bgBox),
            4.5,
            `s6-katex-contrast-kf${i}`,
          );
        }
      }

      // 5. Studio Audio & Playback Controls CDP Verification
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 10_000 });
          await page.waitForSelector('#fm-math-layer', { timeoutMs: 10_000 });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const studioStatus = await page.evaluate(async () => {
            await document.fonts.ready;
            const canvas = document.querySelector('#fm-stage');
            const mathLayer = document.querySelector('#fm-math-layer');
            const playBtn = document.querySelector('#play-btn');
            const audioBtn = document.querySelector('#audio-btn');

            return {
              hasStage: Boolean(canvas) && canvas.width === 1920 && canvas.height === 1080,
              hasMathLayer: Boolean(mathLayer),
              hasPlayBtn: Boolean(playBtn),
              hasAudioBtn: Boolean(audioBtn),
              fontCount: document.fonts.size,
            };
          });

          assert.equal(studioStatus.hasStage, true, 'Missing 1920x1080 #fm-stage in Studio');
          assert.equal(studioStatus.hasMathLayer, true, 'Missing #fm-math-layer in Studio');
          assert.equal(studioStatus.hasPlayBtn, true, 'Missing Play/Pause control in Studio');
          assert.equal(studioStatus.hasAudioBtn, true, 'Missing Audio/Mute control in Studio');
          assert.ok(studioStatus.fontCount > 0, 'Expected bundled fonts loaded in Studio');

          await page.click('#play-btn');
          await page.click('#play-btn');
          await page.click('#audio-btn');
          await page.click('#audio-btn');

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
];

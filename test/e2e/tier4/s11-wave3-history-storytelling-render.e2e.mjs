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

export const tests = [
  {
    id: 'T4-S11-wave3-history-storytelling-render',
    tier: 4,
    feature: 'W3-HIST+W3-STORY+W3-CS+R4-R5-GATES',
    name: 'Wave-3 History + Storytelling + CS Pipeline (Offline GeoMap2D/ArchivalMedia + StickCharacterRig + SystemArchitecture + Voiceover Ducking -> MP4)',
    timeoutMs: 600_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const sdk = await import(sdkUrl);

      const mapAssetPath = path.join(ctx.repoRoot, 'assets', 'maps', 'eurasia-silk-road.geojson');
      const archivalAssetPath = path.join(ctx.repoRoot, 'assets', 'archival', 'portrait-scholar-01.png');
      const bgmPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');

      await fs.access(mapAssetPath);
      await fs.access(archivalAssetPath);
      await fs.access(bgmPath);

      const mapUrl = pathToFileURL(mapAssetPath).href;
      const archivalUrl = pathToFileURL(archivalAssetPath).href;

      // 1. VoiceoverAdapter synthesis (MockSilentVoiceAdapter) for deterministic ducking probe
      const silentAdapter = new sdk.MockSilentVoiceAdapter({
        id: 't4-s11-silent-vo',
        wordsPerMinuteVi: 300,
      });
      sdk.assertVoiceoverAdapter(silentAdapter);
      const voDir = path.join(ctx.tempDir, 's11-vo');
      const voRes = await silentAdapter.synthesize({
        text: 'Con đường tơ lụa kết nối Á Âu'.normalize('NFC'),
        language: 'vi',
        outputDir: voDir,
      });
      sdk.assertVoiceoverResult(voRes);
      assert.ok(voRes.durationSec >= 1.0, `Expected silent VO duration >= 1.0s, got ${voRes.durationSec}`);

      const scenePath = path.join(ctx.tempDir, 's11-wave3-hist-story-scene.mjs');
      const preAuditPath = path.join(ctx.tempDir, 's11-pre-audit.json');
      const outMp4Path = path.join(ctx.tempDir, 's11-wave3-hist-story.mp4');
      const postAuditPath = path.join(ctx.tempDir, 's11-post-audit.json');
      const mixedWavPath = path.join(ctx.tempDir, 's11-mixed.wav');
      const kfDir = path.join(ctx.tempDir, 's11-keyframes');

      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  LAYOUT,
  TextNode,
  Axes,
  TimelineRuler,
  GeoMap2D,
  ArchivalMedia,
  StickCharacterRig,
  SystemArchitecture,
} from ${JSON.stringify(sdkUrl)};

export const id = 't4-s11-wave3-history-storytelling';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 180;
export const defaultProps = {
  voiceTracks: [
    { time: 1.15, audioPath: ${JSON.stringify(voRes.audioPath)}, volume: 1.0 },
  ],
};

export async function setup({ stage, timeline, audio, props, renderGate }) {
  const titleNode = new TextNode({
    id: 's11_story_title',
    text: 'Con đường Tơ lụa'.normalize('NFC'),
    x: 420,
    y: -350,
    fontSize: 34,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });

  const pusher = new StickCharacterRig({
    id: 's11_pusher_rig',
    x: 210,
    y: -350,
    height: 110,
    stroke: PALETTE.inkPure,
    meta: { allowOverlap: true },
  });

  const map = new GeoMap2D({
    id: 's11_geomap',
    src: ${JSON.stringify(mapUrl)},
    projection: 'equirectangular',
    x: -420,
    y: -150,
    width: 520,
    height: 260,
    highlightRegions: ['europe', 'arabia'],
    highlightStroke: PALETTE.accentAmber,
    landStroke: PALETTE.inkMuted,
    borderColor: PALETTE.inkMuted,
    routeColor: PALETTE.accentAmber,
    routeProgress: 0,
    routes: [
      {
        id: 'silk_road',
        points: [{ lon: 12, lat: 42 }, { lon: 65, lat: 40 }, { lon: 108, lat: 34 }],
        color: PALETTE.accentAmber,
      },
    ],
    markers: [
      { id: 'chang_an', lon: 108.94, lat: 34.34, label: 'Trường An'.normalize('NFC'), color: PALETTE.inkPure, radius: 5 },
    ],
    renderGate,
  });

  const portrait = new ArchivalMedia({
    id: 's11_archival_portrait',
    src: ${JSON.stringify(archivalUrl)},
    strictOffline: true,
    strictAsset: true,
    grayscale: true,
    vignette: true,
    vignetteStrength: 0.72,
    x: -420,
    y: 150,
    width: 220,
    height: 170,
    renderGate,
  });

  const histAxes = new Axes({
    id: 's11_axes',
    x: 240,
    y: -150,
    width: 380,
    height: 220,
    xRange: [0, 4, 1],
    yRange: [0, 8, 2],
  });
  histAxes.plot((x) => 0.45 * x * x, { stroke: PALETTE.inkMuted, strokeWidth: 2.5 });

  const startPt = histAxes.c2p(2, 0.5);
  const climber = new StickCharacterRig({
    id: 's11_climber_rig',
    x: histAxes.x + startPt.x,
    y: histAxes.y + startPt.y - 65,
    height: 120,
    stroke: PALETTE.inkPure,
    meta: { allowOverlap: true },
  });

  const csTape = new SystemArchitecture({
    id: 's11_cs_tape',
    mode: 'tape',
    x: 340,
    y: 165,
    width: 480,
    height: 150,
    cells: ['S', 'I', 'L', 'K', '_'],
    headIndex: 0,
    headState: 'q0',
    headColor: PALETTE.accentAmber,
    activeColor: PALETTE.accentAmber,
  });

  const ruler = new TimelineRuler({
    id: 's11_timeline_ruler',
    timeline,
    durationSec: 3.0,
    chapters: [
      { title: 'CON ĐƯỜNG TƠ LỤA'.normalize('NFC'), time: 0 },
      { title: 'GIAO THƯƠNG Á ÂU'.normalize('NFC'), time: 1.5 },
    ],
  });

  stage.add(titleNode, pusher, map, portrait, histAxes, climber, csTape);
  stage.addHud(ruler);

  map.animateRoute(timeline, 'silk_road', { at: 0.02, duration: 2.55, sfx: false, endSfx: true });
  pusher.pushNode(timeline, titleNode, 70, { at: 0.2, duration: 1.0, ease: 'power3.inOut' });
  climber.climbAxes(timeline, histAxes, 2, 0.5, 5.5, { at: 0.2, duration: 1.8 });
  csTape.attachSfxCues(timeline, { at: 2.6, sfx: 'tick' });

  const bgmTrack = {
    time: 0,
    audioPath: ${JSON.stringify(bgmPath)},
    volume: 0.4,
    duckTo: 0.28,
    loop: true,
    fadeIn: 0.15,
    fadeOut: 0.15,
  };
  if (audio && typeof audio.addBgm === 'function') {
    audio.addBgm(bgmTrack);
  } else if (timeline && typeof timeline.addBgm === 'function') {
    timeline.addBgm(bgmTrack);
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

export default { id, width, height, fps, durationInFrames, defaultProps, setup };
`,
        'utf8',
      );

      // 2. Pre-Render Visual Audit
      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 120_000 },
      );
      assert.equal(preAuditRes.code, 0, `s11 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s11 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);

      // 3. Studio Offline Zero-External-Network Verification (CDP)
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        const session = await ctx.browser.launch();
        try {
          const { page } = session;
          const externalUrls = [];
          const capturedUrls = [];
          page.on('Network.requestWillBeSent', (params) => {
            const reqUrl = params?.request?.url;
            if (!reqUrl) return;
            capturedUrls.push(reqUrl);
            if (reqUrl.startsWith(studio.baseUrl) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
              return;
            }
            externalUrls.push(reqUrl);
          });

          await page.navigate(studio.baseUrl);
          await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 10_000 });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 20_000 });
          await page.evaluate(() => document.fonts.ready);

          assert.equal(
            externalUrls.length,
            0,
            `Expected zero external network requests in Studio offline mode, got: ${JSON.stringify(externalUrls)}`,
          );
          assert.ok(
            capturedUrls.some((u) => u.startsWith(`${studio.baseUrl}/assets/`)),
            'Expected Studio to serve bundled /assets/* over local 127.0.0.1 origin',
          );
          ctx.assert.assertZeroConsoleErrors(page);
        } finally {
          await session.close();
        }
      } finally {
        await studio.stop();
      }

      // 4. 1080p60 MP4 Render + ffprobe + Post-Render Visual Audit
      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', outMp4Path, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 360_000 },
      );
      assert.equal(renderRes.code, 0, `s11 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4Path);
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
        expectedDurationSec: 3.0,
        durationToleranceSec: 0.4,
        maxAvSyncDeltaSec: 0.1,
      });

      const postAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--mp4', outMp4Path, '--out', postAuditPath],
        { timeoutMs: 120_000 },
      );
      assert.equal(postAuditRes.code, 0, `s11 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s11 post-audit failed: ${JSON.stringify(postAudit.violations)}`);

      // 5. Keyframes & Edge-Bleed Verification
      const kfPaths = await ctx.mediaProbe.extractKeyframes(
        outMp4Path,
        { frames: [15, 90, 165] },
        kfDir,
      );
      assert.equal(kfPaths.length, 3);
      const analyses = [];
      for (const kfPath of kfPaths) {
        const analysis = await ctx.mediaProbe.analyzePng(kfPath);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        analyses.push(analysis);
      }
      assert.notEqual(
        Buffer.compare(analyses[0].rgbaBuffer, analyses[2].rgbaBuffer),
        0,
        'Expected s11 keyframes at frame 15 vs 165 to show visual progression',
      );

      // 6. Extracted WAV + BGM Sidechain Ducking Verification (duckTo: 0.28)
      await extractMixedWav(ctx.toolchain.ffmpeg.path, outMp4Path, mixedWavPath);
      const wav = await ctx.mediaProbe.parseWav(mixedWavPath);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        minDurationSec: 2.7,
        nonSilent: true,
        maxClippingCount: 0,
      });

      const unduckedRms = windowRms(wav, 0.25, 0.90);
      const duckedRms = windowRms(wav, 1.35, 2.15);
      assert.ok(unduckedRms > 1e-3, `Expected non-silent unducked BGM RMS > 1e-3, got ${unduckedRms}`);
      assert.ok(
        duckedRms <= unduckedRms * 0.45,
        `Expected sidechain-ducked BGM RMS (${duckedRms.toFixed(5)}) <= 0.45 * unducked (${unduckedRms.toFixed(5)})`,
      );
    },
  },
];

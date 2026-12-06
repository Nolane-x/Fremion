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
    { windowsHide: true, timeout: 90_000 },
  );
}

function resolveWave4ShowcaseScene(ctx) {
  if (ctx.targetScenePath && /[\\/]wave4-cinema-showcase[\\/]/i.test(ctx.targetScenePath)) {
    return ctx.targetScenePath;
  }
  return path.join(ctx.repoRoot, 'scenes', 'wave4-cinema-showcase', 'scene.js');
}

export const tests = [
  {
    id: 'T4-S12-wave4-cinema-showcase',
    tier: 4,
    feature: 'W4-M1+W4-M2+W4-M3+W4-M4+W4-M5',
    name: 'Wave-4 60s Cinema Showcase (SpatialWorld + Momentum QA + Chunked -14 LUFS Render + Studio v2)',
    timeoutMs: 1_200_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const sdk = await import(sdkUrl);

      const scenePath = resolveWave4ShowcaseScene(ctx);
      const sceneDir = path.dirname(scenePath);
      const briefPath = path.join(sceneDir, 'director-brief.json');
      const storyboardPath = path.join(sceneDir, 'storyboard.excalidraw');

      // 1. Verify required artifacts, Wave 4 primitives, brief, storyboard & privacy hygiene
      await fs.access(scenePath);
      await fs.access(briefPath);
      await fs.access(storyboardPath);

      const sceneSource = await fs.readFile(scenePath, 'utf8');
      for (const symbol of [
        'TransformMatchingMath',
        'InkStroke',
        'ZoomedLens',
        'VectorField2D',
        'MorphShape',
        'CodeBlock',
        'StickCharacterRig',
        'ShutterMotionBlur',
        'Particles',
        'choreograph',
      ]) {
        assert.ok(
          sceneSource.includes(symbol),
          `Expected scenes/wave4-cinema-showcase/scene.js to exercise "${symbol}"`,
        );
      }

      const rawBrief = JSON.parse(await fs.readFile(briefPath, 'utf8'));
      const brief = sdk.validateDirectorBrief(rawBrief);
      assert.equal(brief.fps, 60);
      assert.equal(brief.width, 1920);
      assert.equal(brief.height, 1080);
      assert.equal(brief.durationSec, 60);
      assert.ok(Array.isArray(brief.beats) && brief.beats.length === 24, `Expected 24 beats, got ${brief.beats?.length}`);
      assert.ok(Array.isArray(brief.accentBudget) && brief.accentBudget.length <= 2);

      const storyboard = JSON.parse(await fs.readFile(storyboardPath, 'utf8'));
      assert.equal(storyboard.type, 'excalidraw');
      assert.equal(storyboard.version, 2);
      const worldFrames = storyboard.elements.filter((el) => el.type === 'frame' && el.customData?.fremion?.worldFrame === true);
      assert.equal(worldFrames.length, 5, `Expected 5 worldFrame zone frames, got ${worldFrames.length}`);
      assert.ok(storyboard.appState?.fremionSpatialWorld?.zones?.length >= 5, 'Expected fremionSpatialWorld metadata on storyboard');

      // 2. Direct seek invariance (0 -> 3599 -> 1500 -> 3599) + auditVisualMomentum
      const mod = await import(pathToFileURL(scenePath).href);
      const sceneDef = mod.default ?? mod;
      assert.equal(sceneDef.durationInFrames, 3600);
      const comp = new sdk.Composition(sceneDef);
      const compCtx = await comp.setup();
      comp.evaluate(0, compCtx);
      comp.evaluate(3599, compCtx);
      const snapA = [
        compCtx.camera.x,
        compCtx.camera.y,
        compCtx.camera.zoom,
        compCtx.stage.root.children.map((n) => [n.id, n.opacity, n.scaleX]),
      ];
      comp.evaluate(1500, compCtx);
      comp.evaluate(3599, compCtx);
      const snapB = [
        compCtx.camera.x,
        compCtx.camera.y,
        compCtx.camera.zoom,
        compCtx.stage.root.children.map((n) => [n.id, n.opacity, n.scaleX]),
      ];
      assert.deepEqual(snapA, snapB, 'Showcase must be 100% seek-invariant across 0 -> 3599 -> 1500 -> 3599');

      const momentum = sdk.auditVisualMomentum(compCtx.stage, compCtx.timeline);
      assert.equal(momentum.passed, true, `Visual momentum audit failed: ${JSON.stringify(momentum.violations)}`);
      assert.ok(momentum.maxStaticHoldSec <= 4.0, `Expected maxStaticHoldSec <= 4.0, got ${momentum.maxStaticHoldSec}`);

      const voCheck = compCtx.timeline.validateVoiceoverSchedule({ strict: true });
      assert.equal(voCheck.valid, true);
      assert.equal(voCheck.overlaps.length, 0);

      // 3. Chrome CDP Dual-Layer + Visual Momentum pre-render CLI audit
      const preAuditPath = path.join(ctx.tempDir, 's12-pre-audit.json');
      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 240_000 },
      );
      assert.equal(preAuditRes.code, 0, `s12 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s12 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);
      assert.equal(preAudit.violations.filter((v) => v.severity === 'error').length, 0);
      assert.ok(preAudit.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${preAudit.metrics.minContrast}`);
      assert.ok(preAudit.metrics.minNegativeSpaceRatio >= 0.60, `Expected minNegativeSpaceRatio >= 0.60, got ${preAudit.metrics.minNegativeSpaceRatio}`);
      assert.ok(preAudit.metrics.maxOverlapAreaPx <= 4, `Expected maxOverlapAreaPx <= 4, got ${preAudit.metrics.maxOverlapAreaPx}`);

      // 4. Chunked Hyper-Render --range 0:179 (3.0s) with JPEG + room reverb + -14 LUFS mastering
      const sliceMp4 = path.join(ctx.tempDir, 's12-slice.mp4');
      const renderRes = await ctx.cli.runFremion(
        [
          'render',
          scenePath,
          '--range', '0:179',
          '--format', 'jpeg',
          '--quality', '92',
          '--chunks',
          '--chunk-frames', '60',
          '--concurrency', '2',
          '--reverb', 'room',
          '--lufs', '-14',
          '--true-peak', '-1',
          '--out', sliceMp4,
        ],
        { timeoutMs: 360_000 },
      );
      assert.equal(renderRes.code, 0, `s12 chunked range render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const sliceProbe = await ctx.mediaProbe.probeMp4(sliceMp4);
      ctx.assert.assertValidMp4(sliceProbe, {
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
        maxAvSyncDeltaSec: 0.1,
      });

      const sliceWavPath = path.join(ctx.tempDir, 's12-slice.wav');
      await extractMixedWav(ctx.toolchain.ffmpeg.path, sliceMp4, sliceWavPath);
      const sliceWav = await ctx.mediaProbe.parseWav(sliceWavPath);
      ctx.assert.assertValidWav(sliceWav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxClippingCount: 0,
      });

      // Slice loudness reflects local [0..3s] segment energy after full-program -14 LUFS mastering
      const decodedSlice = sdk.decodeWav(await fs.readFile(sliceWavPath));
      const loudness = sdk.measureLoudnessLufs(decodedSlice);
      assert.ok(
        Number.isFinite(loudness.integratedLufs) && loudness.integratedLufs >= -20.0 && loudness.integratedLufs <= -8.0,
        `Expected valid slice LUFS in [-20, -8], got ${loudness.integratedLufs}`,
      );
      assert.ok(
        loudness.truePeakDbtp <= -0.8,
        `Expected slice true peak <= -0.8 dBTP, got ${loudness.truePeakDbtp}`,
      );

      // 5. Post-render MP4 audit & full-program -14 LUFS check if canonical output.mp4 is present
      const canonicalOutMp4 = path.join(sceneDir, 'output.mp4');
      let hasCanonicalOut = false;
      try {
        await fs.access(canonicalOutMp4);
        hasCanonicalOut = true;
      } catch {
        hasCanonicalOut = false;
      }
      if (hasCanonicalOut) {
        const outProbe = await ctx.mediaProbe.probeMp4(canonicalOutMp4);
        ctx.assert.assertValidMp4(outProbe, {
          width: 1920,
          height: 1080,
          fps: 60,
          hasVideo: true,
          hasAudio: true,
          videoCodec: 'h264',
          audioCodec: 'aac',
          sampleRate: 48000,
          channels: 2,
          expectedDurationSec: 60.0,
          maxAvSyncDeltaSec: 0.1,
        });
        const fullWavPath = path.join(ctx.tempDir, 's12-full-60s.wav');
        await extractMixedWav(ctx.toolchain.ffmpeg.path, canonicalOutMp4, fullWavPath);
        const fullWav = await ctx.mediaProbe.parseWav(fullWavPath);
        ctx.assert.assertValidWav(fullWav, {
          sampleRate: 48000,
          channels: 2,
          bitsPerSample: 16,
          minDurationSec: 59.8,
          nonSilent: true,
          maxClippingCount: 0,
        });
        const fullLoudness = sdk.measureLoudnessLufs(sdk.decodeWav(await fs.readFile(fullWavPath)));
        assert.ok(
          Math.abs(fullLoudness.integratedLufs - -14.0) <= 0.75,
          `Expected canonical 60s LUFS near -14.0, got ${fullLoudness.integratedLufs}`,
        );
        assert.ok(
          fullLoudness.truePeakDbtp <= -0.3,
          `Expected canonical 60s post-AAC true peak <= -0.3 dBTP, got ${fullLoudness.truePeakDbtp}`,
        );
        const postAuditPath = path.join(ctx.tempDir, 's12-post-audit.json');
        const postAuditRes = await ctx.cli.runFremion(
          ['audit', scenePath, '--mp4', canonicalOutMp4, '--out', postAuditPath],
          { timeoutMs: 240_000 },
        );
        assert.equal(postAuditRes.code, 0, `s12 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
        const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
        assert.equal(postAudit.passed, true, `s12 post-audit failed: ${JSON.stringify(postAudit.violations)}`);
      }

      // 6. Browser Studio v2 live preview + zero external network + zero console errors
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 30_000 });
      try {
        const session = await ctx.browser.launch();
        try {
          const { page } = session;
          const externalUrls = [];
          page.on('Network.requestWillBeSent', (params) => {
            const reqUrl = params?.request?.url;
            if (!reqUrl) return;
            if (reqUrl.startsWith(studio.baseUrl) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
              return;
            }
            externalUrls.push(reqUrl);
          });

          await page.navigate(studio.baseUrl);
          await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 12_000 });
          await page.waitForSelector('#fm-math-layer', { timeoutMs: 12_000 });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 25_000 });

          const info = await page.evaluate(async () => {
            await document.fonts.ready;
            const canvas = document.getElementById('fm-stage');
            const wf = document.getElementById('waveform-canvas');
            const fontFamilies = [];
            const failedFonts = [];
            for (const f of document.fonts) {
              fontFamilies.push(String(f.family || ''));
              if (f.status === 'error') failedFonts.push(f.family);
            }
            return {
              width: canvas?.width ?? 0,
              height: canvas?.height ?? 0,
              wfWidth: wf?.width ?? 0,
              hasGeorgia: fontFamilies.some((fam) => /georgia/i.test(fam)),
              failedFonts,
              dataUrlPrefix: canvas ? canvas.toDataURL('image/png').slice(0, 22) : '',
            };
          });
          assert.equal(info.width, 1920);
          assert.equal(info.height, 1080);
          assert.ok(info.wfWidth > 0);
          assert.equal(info.hasGeorgia, false);
          assert.equal(info.failedFonts.length, 0);
          assert.equal(info.dataUrlPrefix, 'data:image/png;base64,');
          assert.equal(externalUrls.length, 0, `Unexpected external network URLs: ${JSON.stringify(externalUrls)}`);

          ctx.assert.assertZeroConsoleErrors(page);
        } finally {
          await session.close();
        }
      } finally {
        await studio.stop();
      }
    },
  },
];

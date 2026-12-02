import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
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

export const tests = [
  {
    id: 'T4-S3-wave1-flagship',
    tier: 4,
    feature: 'F1,F2,F3,F4,F5,F6,F7,F8,F9',
    name: 'Wave-1 Flagship Sample Video Verification (scenes/wave1-physics-math render + ffprobe + audit + Studio)',
    timeoutMs: 1_800_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const scenePath = ctx.targetScenePath;
      const sceneDir = path.dirname(scenePath);
      const briefPath = path.join(sceneDir, 'director-brief.json');
      const storyboardPath = path.join(sceneDir, 'storyboard.excalidraw');

      // 1. Artifact Presence & Schema Gate (Fail loudly if missing)
      await fs.access(scenePath);
      await fs.access(briefPath);
      await fs.access(storyboardPath);

      const brief = JSON.parse(await fs.readFile(briefPath, 'utf8'));
      assert.equal(brief.fps, 60, `Expected brief fps=60, got ${brief.fps}`);
      assert.equal(brief.width, 1920, `Expected brief width=1920, got ${brief.width}`);
      assert.equal(brief.height, 1080, `Expected brief height=1080, got ${brief.height}`);
      assert.equal(typeof brief.title, 'string');
      assert.equal(brief.title, brief.title.normalize('NFC'), 'Expected NFC-normalized brief title');
      assert.ok(
        Array.isArray(brief.accentBudget) && brief.accentBudget.length <= 2,
        `Expected accentBudget.length <= 2, got ${JSON.stringify(brief.accentBudget)}`,
      );
      assert.ok(Array.isArray(brief.beats) && brief.beats.length >= 1, 'Expected at least 1 beat in brief');
      for (let i = 0; i < brief.beats.length; i++) {
        const b = brief.beats[i];
        assert.ok(b.end > b.start, `Beat ${b.id} must have end > start`);
        if (i > 0) {
          assert.ok(
            b.start >= brief.beats[i - 1].start,
            `Beats must be chronologically ordered (${brief.beats[i - 1].id} -> ${b.id})`,
          );
        }
      }

      const storyboard = JSON.parse(await fs.readFile(storyboardPath, 'utf8'));
      assert.equal(storyboard.type, 'excalidraw', `Expected storyboard type=excalidraw, got ${storyboard.type}`);
      assert.equal(storyboard.version, 2, `Expected storyboard version=2, got ${storyboard.version}`);
      assert.ok(
        Array.isArray(storyboard.elements) && storyboard.elements.length > 0,
        'Expected non-empty storyboard elements',
      );

      const preAuditPath = path.join(ctx.tempDir, 'pre-audit.json');
      const postAuditPath = path.join(ctx.tempDir, 'post-audit.json');
      const flagshipMp4 = path.join(ctx.tempDir, 'flagship.mp4');
      const extractedWav = path.join(ctx.tempDir, 'flagship-audio.wav');
      const kfDir = path.join(ctx.tempDir, 'keyframes');
      const thumbAPath = path.join(ctx.tempDir, 'thumb-a.png');
      const thumbBPath = path.join(ctx.tempDir, 'thumb-b.png');

      // 2. Pre-Render Visual Audit
      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 180_000 },
      );
      assert.equal(preAuditRes.code, 0, `s3 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s3 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);
      assert.equal(
        preAudit.violations.filter((v) => v.severity === 'error').length,
        0,
        `s3 pre-audit error violations: ${JSON.stringify(preAudit.violations)}`,
      );

      // 3. Full 1080p60 MP4 Export & ffprobe
      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', flagshipMp4, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 1_500_000 },
      );
      assert.equal(renderRes.code, 0, `s3 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(flagshipMp4);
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
        minDurationSec: 10,
        maxAvSyncDeltaSec: 0.1,
      });

      // 4. Post-Render Visual Audit + Extracted Keyframe RGBA QA + Audio Track Check
      const postAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--mp4', flagshipMp4, '--out', postAuditPath],
        { timeoutMs: 180_000 },
      );
      assert.equal(postAuditRes.code, 0, `s3 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s3 post-audit failed: ${JSON.stringify(postAudit.violations)}`);
      assert.ok(postAudit.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${postAudit.metrics.minContrast}`);
      assert.ok(
        postAudit.metrics.minNegativeSpaceRatio >= 0.60,
        `Expected minNegativeSpaceRatio >= 0.60, got ${postAudit.metrics.minNegativeSpaceRatio}`,
      );
      assert.ok(
        postAudit.metrics.maxOverlapAreaPx <= 4,
        `Expected maxOverlapAreaPx <= 4, got ${postAudit.metrics.maxOverlapAreaPx}`,
      );

      const sampleSeconds = [
        0.5,
        Math.min(3.0, Math.max(0.5, probe.duration * 0.2)),
        probe.duration * 0.5,
        Math.max(0.5, probe.duration - 1.0),
      ];
      const kfPaths = await ctx.mediaProbe.extractKeyframes(
        flagshipMp4,
        { seconds: sampleSeconds },
        kfDir,
      );
      assert.equal(kfPaths.length, 4);

      const analyses = [];
      for (const kfPath of kfPaths) {
        const analysis = await ctx.mediaProbe.analyzePng(kfPath);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        analyses.push(analysis);
      }
      assert.notEqual(
        Buffer.compare(analyses[0].rgbaBuffer, analyses[2].rgbaBuffer),
        0,
        'Expected flagship video keyframes to show visual progression',
      );

      await extractMixedWav(ctx.toolchain.ffmpeg.path, flagshipMp4, extractedWav);
      const wav = await ctx.mediaProbe.parseWav(extractedWav);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        minDurationSec: 10,
        nonSilent: true,
        maxClippingCount: 0,
      });

      // 5. Render Determinism Check
      const tA = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '60', '--out', thumbAPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(tA.code, 0, `s3 thumbnail A failed:\n${tA.stderr}`);
      const tB = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '60', '--out', thumbBPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(tB.code, 0, `s3 thumbnail B failed:\n${tB.stderr}`);

      const [bufA, bufB] = await Promise.all([
        fs.readFile(thumbAPath),
        fs.readFile(thumbBPath),
      ]);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 's3-flagship-frame-60');

      // 6. Studio Live Playback Verification (CDP)
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 10_000 });
          await page.waitForSelector('#fm-math-layer', { timeoutMs: 10_000 });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const stageInfo = await page.evaluate(async () => {
            await document.fonts.ready;
            const canvas = document.querySelector('#fm-stage');
            const mathLayer = document.querySelector('#fm-math-layer');
            const failedFonts = [];
            for (const f of document.fonts) {
              if (f.status === 'error') failedFonts.push(f.family);
            }
            return {
              hasCanvas: Boolean(canvas),
              canvasWidth: canvas?.width ?? 0,
              canvasHeight: canvas?.height ?? 0,
              hasMathLayer: Boolean(mathLayer),
              fontCount: document.fonts.size,
              failedFonts,
            };
          });

          assert.equal(stageInfo.hasCanvas, true, 'Missing #fm-stage');
          assert.equal(stageInfo.canvasWidth, 1920, 'Expected #fm-stage width 1920');
          assert.equal(stageInfo.canvasHeight, 1080, 'Expected #fm-stage height 1080');
          assert.equal(stageInfo.hasMathLayer, true, 'Missing #fm-math-layer');
          assert.ok(stageInfo.fontCount > 0, 'Expected bundled document.fonts.size > 0');
          assert.equal(stageInfo.failedFonts.length, 0, `Failed font loads: ${stageInfo.failedFonts.join(', ')}`);

          const playInfo = await page.evaluate(() => {
            const scrubber = document.querySelector('input[type="range"]');
            const playBtn = document.querySelector('#play-btn');
            if (!scrubber || !playBtn) {
              return { found: false, hasScrubber: Boolean(scrubber), hasPlayBtn: Boolean(playBtn) };
            }
            return { found: true, before: Number(scrubber.value || 0) };
          });
          assert.equal(playInfo.found, true, `Missing Studio play/scrubber controls: ${JSON.stringify(playInfo)}`);

          await page.click('#play-btn');

          let advancedValue = playInfo.before;
          const playDeadline = Date.now() + 3000;
          while (Date.now() < playDeadline) {
            advancedValue = await page.evaluate(() => Number(document.querySelector('input[type="range"]')?.value || 0));
            if (advancedValue > playInfo.before) break;
            await new Promise((r) => setTimeout(r, 50));
          }

          await page.click('#play-btn');

          const afterInfo = await page.evaluate(() => {
            const scrubber = document.querySelector('input[type="range"]');
            if (scrubber) {
              scrubber.value = '60';
              scrubber.dispatchEvent(new Event('input', { bubbles: true }));
              scrubber.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return { scrubbed: Number(scrubber?.value || 0) };
          });

          assert.ok(
            advancedValue > playInfo.before,
            `Expected Studio scrubber to advance during playback (${playInfo.before} -> ${advancedValue})`,
          );
          assert.equal(afterInfo.scrubbed, 60, 'Expected scrubber seek to frame 60');

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
];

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

function resolveWave2FlagshipScene(ctx) {
  if (ctx.targetScenePath && /[\\/]wave2-stem[\\/]/i.test(ctx.targetScenePath)) {
    return ctx.targetScenePath;
  }
  return path.join(ctx.repoRoot, 'scenes', 'wave2-stem', 'scene.js');
}

export const tests = [
  {
    id: 'T4-S7-wave2-stem-flagship',
    tier: 4,
    feature: 'W2-CHEM+W2-FIELD+W2-OPTICS+W2-ISO3D+R4-R5-GATES',
    name: 'Wave-2 STEM Flagship Showcase (scenes/wave2-stem render + ffprobe + audit --mp4 + dual-thumbnail + Studio)',
    timeoutMs: 1_800_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const sdk = await import(sdkUrl);

      const scenePath = resolveWave2FlagshipScene(ctx);
      const sceneDir = path.dirname(scenePath);
      const briefPath = path.join(sceneDir, 'director-brief.json');
      const storyboardPath = path.join(sceneDir, 'storyboard.excalidraw');

      // 1. Artifact Presence, Brief & Storyboard Schema Gate (Fail loudly if missing)
      await fs.access(scenePath);
      await fs.access(briefPath);
      await fs.access(storyboardPath);

      const sceneSource = await fs.readFile(scenePath, 'utf8');
      for (const symbol of ['Molecule2D', 'VectorField2D', 'WaveOptics', 'Iso3D']) {
        assert.ok(
          sceneSource.includes(symbol),
          `Expected scenes/wave2-stem/scene.js to exercise Wave 2 primitive "${symbol}"`,
        );
      }

      const rawBrief = JSON.parse(await fs.readFile(briefPath, 'utf8'));
      const brief = typeof sdk.validateDirectorBrief === 'function'
        ? sdk.validateDirectorBrief(rawBrief)
        : rawBrief;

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
        if (typeof b.narration === 'string') {
          assert.equal(b.narration, b.narration.normalize('NFC'), `Beat ${b.id} narration must be NFC`);
        }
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
      for (const el of storyboard.elements) {
        if (typeof el.text === 'string') {
          assert.equal(el.text, el.text.normalize('NFC'), `Storyboard text must be NFC: ${el.text}`);
        }
      }

      const preAuditPath = path.join(ctx.tempDir, 's7-pre-audit.json');
      const postAuditPath = path.join(ctx.tempDir, 's7-post-audit.json');
      const flagshipMp4 = path.join(ctx.tempDir, 's7-wave2-stem.mp4');
      const extractedWav = path.join(ctx.tempDir, 's7-wave2-audio.wav');
      const kfDir = path.join(ctx.tempDir, 's7-keyframes');
      const thumbAPath = path.join(ctx.tempDir, 's7-thumb-a.png');
      const thumbBPath = path.join(ctx.tempDir, 's7-thumb-b.png');

      // 2. Pre-Render Visual Audit
      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 240_000 },
      );
      assert.equal(preAuditRes.code, 0, `s7 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s7 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);
      assert.equal(
        preAudit.violations.filter((v) => v.severity === 'error').length,
        0,
        `s7 pre-audit error violations: ${JSON.stringify(preAudit.violations)}`,
      );
      assert.ok(preAudit.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${preAudit.metrics.minContrast}`);
      assert.ok(
        preAudit.metrics.minNegativeSpaceRatio >= 0.60,
        `Expected minNegativeSpaceRatio >= 0.60, got ${preAudit.metrics.minNegativeSpaceRatio}`,
      );
      assert.ok(
        preAudit.metrics.maxOverlapAreaPx <= 4,
        `Expected maxOverlapAreaPx <= 4, got ${preAudit.metrics.maxOverlapAreaPx}`,
      );

      // 3. Full 1080p60 MP4 Export & ffprobe
      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', flagshipMp4, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 1_500_000 },
      );
      assert.equal(renderRes.code, 0, `s7 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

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

      // 4. Post-Render Visual Audit + Extracted Keyframes + Audio Verification
      const postAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--mp4', flagshipMp4, '--out', postAuditPath],
        { timeoutMs: 240_000 },
      );
      assert.equal(postAuditRes.code, 0, `s7 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s7 post-audit failed: ${JSON.stringify(postAudit.violations)}`);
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
        'Expected Wave 2 STEM flagship keyframes to show visual progression',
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

      // 5. Dual-Thumbnail Render Determinism Check
      const tA = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '60', '--out', thumbAPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(tA.code, 0, `s7 thumbnail A failed:\n${tA.stderr}`);
      const tB = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '60', '--out', thumbBPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(tB.code, 0, `s7 thumbnail B failed:\n${tB.stderr}`);

      const [bufA, bufB] = await Promise.all([
        fs.readFile(thumbAPath),
        fs.readFile(thumbBPath),
      ]);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 's7-wave2-flagship-frame-60');

      // 6. Browser Studio Live Playback, Font/KaTeX & Offline Verification (CDP)
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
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
          await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 10_000 });
          await page.waitForSelector('#fm-math-layer', { timeoutMs: 10_000 });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 20_000 });

          const stageInfo = await page.evaluate(async () => {
            await document.fonts.ready;
            const canvas = document.querySelector('#fm-stage');
            const mathLayer = document.querySelector('#fm-math-layer');
            const failedFonts = [];
            const fontFamilies = [];
            for (const f of document.fonts) {
              fontFamilies.push(String(f.family || ''));
              if (f.status === 'error') failedFonts.push(f.family);
            }
            return {
              hasCanvas: Boolean(canvas),
              canvasWidth: canvas?.width ?? 0,
              canvasHeight: canvas?.height ?? 0,
              hasMathLayer: Boolean(mathLayer),
              fontCount: document.fonts.size,
              hasGeorgia: fontFamilies.some((fam) => /georgia/i.test(fam)),
              failedFonts,
            };
          });

          assert.equal(stageInfo.hasCanvas, true, 'Missing #fm-stage');
          assert.equal(stageInfo.canvasWidth, 1920, 'Expected #fm-stage width 1920');
          assert.equal(stageInfo.canvasHeight, 1080, 'Expected #fm-stage height 1080');
          assert.equal(stageInfo.hasMathLayer, true, 'Missing #fm-math-layer');
          assert.ok(stageInfo.fontCount > 0, 'Expected bundled document.fonts.size > 0');
          assert.equal(stageInfo.hasGeorgia, false, 'Georgia font must NEVER be present in document.fonts');
          assert.equal(stageInfo.failedFonts.length, 0, `Failed font loads: ${stageInfo.failedFonts.join(', ')}`);
          assert.equal(externalUrls.length, 0, `Unexpected external network calls in Studio: ${JSON.stringify(externalUrls)}`);

          const playInfo = await page.evaluate(() => {
            const scrubber = document.querySelector('#frame-scrubber') || document.querySelector('input[type="range"]');
            const playBtn = document.querySelector('#play-btn');
            const gridBtn = document.querySelector('#safe-grid-btn');
            if (!scrubber || !playBtn || !gridBtn) {
              return {
                found: false,
                hasScrubber: Boolean(scrubber),
                hasPlayBtn: Boolean(playBtn),
                hasGridBtn: Boolean(gridBtn),
              };
            }
            return { found: true, before: Number(scrubber.value || 0) };
          });
          assert.equal(playInfo.found, true, `Missing Studio controls: ${JSON.stringify(playInfo)}`);

          await page.click('#play-btn');
          let advancedValue = playInfo.before;
          const playDeadline = Date.now() + 3000;
          while (Date.now() < playDeadline) {
            advancedValue = await page.evaluate(
              () => Number((document.querySelector('#frame-scrubber') || document.querySelector('input[type="range"]'))?.value || 0),
            );
            if (advancedValue > playInfo.before) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          await page.click('#play-btn');

          assert.ok(
            advancedValue > playInfo.before,
            `Expected Studio scrubber to advance during playback (${playInfo.before} -> ${advancedValue})`,
          );

          await page.click('#safe-grid-btn');
          const gridPressedOn = await page.evaluate(() => document.querySelector('#safe-grid-btn')?.getAttribute('aria-pressed'));
          assert.equal(gridPressedOn, 'true', 'Expected #safe-grid-btn aria-pressed="true" after toggle');
          await page.click('#safe-grid-btn');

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

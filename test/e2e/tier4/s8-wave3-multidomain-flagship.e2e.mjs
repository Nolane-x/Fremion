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

function resolveWave3FlagshipScene(ctx) {
  if (ctx.targetScenePath && /[\\/]wave3-multidomain[\\/]/i.test(ctx.targetScenePath)) {
    return ctx.targetScenePath;
  }
  return path.join(ctx.repoRoot, 'scenes', 'wave3-multidomain', 'scene.js');
}

export const tests = [
  {
    id: 'T4-S8-wave3-multidomain-flagship',
    tier: 4,
    feature: 'W3-FIN+W3-HIST+W3-CS+W3-STORY+R4-R5-GATES',
    name: 'Wave-3 Multi-Domain Flagship Showcase (scenes/wave3-multidomain render + zero-network offline assets + ffprobe + audit --mp4 + Studio)',
    timeoutMs: 1_800_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const sdk = await import(sdkUrl);

      const scenePath = resolveWave3FlagshipScene(ctx);
      const sceneDir = path.dirname(scenePath);
      const briefPath = path.join(sceneDir, 'director-brief.json');
      const storyboardPath = path.join(sceneDir, 'storyboard.excalidraw');

      // 1. Artifact Presence, Brief & Storyboard Schema Gate (Fail loudly if missing)
      await fs.access(scenePath);
      await fs.access(briefPath);
      await fs.access(storyboardPath);

      const sceneSource = await fs.readFile(scenePath, 'utf8');
      for (const symbol of ['DataSeries', 'GeoMap2D', 'ArchivalMedia', 'SystemArchitecture', 'StickCharacterRig']) {
        assert.ok(
          sceneSource.includes(symbol),
          `Expected scenes/wave3-multidomain/scene.js to exercise Wave 3 primitive "${symbol}"`,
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

      const preAuditPath = path.join(ctx.tempDir, 's8-pre-audit.json');
      const postAuditPath = path.join(ctx.tempDir, 's8-post-audit.json');
      const flagshipMp4 = path.join(ctx.tempDir, 's8-wave3-multidomain.mp4');
      const extractedWav = path.join(ctx.tempDir, 's8-wave3-audio.wav');
      const kfDir = path.join(ctx.tempDir, 's8-keyframes');
      const thumbAPath = path.join(ctx.tempDir, 's8-thumb-a.png');
      const thumbBPath = path.join(ctx.tempDir, 's8-thumb-b.png');

      // 2. Pre-Render Visual Audit
      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 240_000 },
      );
      assert.equal(preAuditRes.code, 0, `s8 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s8 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);
      assert.equal(
        preAudit.violations.filter((v) => v.severity === 'error').length,
        0,
        `s8 pre-audit error violations: ${JSON.stringify(preAudit.violations)}`,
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
      assert.equal(renderRes.code, 0, `s8 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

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
      assert.equal(postAuditRes.code, 0, `s8 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s8 post-audit failed: ${JSON.stringify(postAudit.violations)}`);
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
        'Expected Wave 3 Multi-Domain flagship keyframes to show visual progression',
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
      assert.equal(tA.code, 0, `s8 thumbnail A failed:\n${tA.stderr}`);
      const tB = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '60', '--out', thumbBPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(tB.code, 0, `s8 thumbnail B failed:\n${tB.stderr}`);

      const [bufA, bufB] = await Promise.all([
        fs.readFile(thumbAPath),
        fs.readFile(thumbBPath),
      ]);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 's8-wave3-flagship-frame-60');

      // 6. Browser Studio Playback + Strict Zero-External-Network Offline Asset Isolation (CDP)
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        const session = await ctx.browser.launch();
        try {
          const { page } = session;
          const capturedUrls = [];
          const externalUrls = [];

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
            const dataUrlPrefix = canvas ? canvas.toDataURL('image/png').slice(0, 22) : '';
            return {
              hasCanvas: Boolean(canvas),
              canvasWidth: canvas?.width ?? 0,
              canvasHeight: canvas?.height ?? 0,
              hasMathLayer: Boolean(mathLayer),
              fontCount: document.fonts.size,
              hasGeorgia: fontFamilies.some((fam) => /georgia/i.test(fam)),
              failedFonts,
              dataUrlPrefix,
            };
          });

          assert.equal(stageInfo.hasCanvas, true, 'Missing #fm-stage');
          assert.equal(stageInfo.canvasWidth, 1920, 'Expected #fm-stage width 1920');
          assert.equal(stageInfo.canvasHeight, 1080, 'Expected #fm-stage height 1080');
          assert.equal(stageInfo.hasMathLayer, true, 'Missing #fm-math-layer');
          assert.ok(stageInfo.fontCount > 0, 'Expected bundled document.fonts.size > 0');
          assert.equal(stageInfo.hasGeorgia, false, 'Georgia font must NEVER be present in document.fonts');
          assert.equal(stageInfo.failedFonts.length, 0, `Failed font loads: ${stageInfo.failedFonts.join(', ')}`);
          assert.equal(stageInfo.dataUrlPrefix, 'data:image/png;base64,', 'Canvas2D must remain untainted by offline assets');
          assert.equal(
            externalUrls.length,
            0,
            `Expected strict zero-external-network isolation, got: ${JSON.stringify(externalUrls)}`,
          );
          assert.ok(
            capturedUrls.some((u) => u.startsWith(`${studio.baseUrl}/assets/`)),
            'Expected Studio to load bundled /assets/* over local 127.0.0.1 origin',
          );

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
          assert.equal(playInfo.found, true, `Missing Studio playback/safe-grid controls: ${JSON.stringify(playInfo)}`);
          const beforeVal = playInfo.before;

          await page.click('#play-btn');
          let advancedVal = beforeVal;
          const playDeadline = Date.now() + 3000;
          while (Date.now() < playDeadline) {
            advancedVal = await page.evaluate(
              () => Number((document.querySelector('#frame-scrubber') || document.querySelector('input[type="range"]'))?.value || 0),
            );
            if (advancedVal > beforeVal) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          await page.click('#play-btn');

          assert.ok(
            advancedVal > beforeVal,
            `Expected Studio scrubber to advance during playback (${beforeVal} -> ${advancedVal})`,
          );

          await page.click('#safe-grid-btn');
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

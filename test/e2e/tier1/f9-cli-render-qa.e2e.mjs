import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

export const tests = [
  {
    id: 't1-f9-01',
    tier: 1,
    feature: 'F9',
    name: 'fremion new scaffolds a runnable scene and .excalidraw template verified by fremion thumbnail',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const projectName = 'my-explainer';
      const newRes = await ctx.cli.runFremion(['new', projectName], { cwd: ctx.tempDir });
      assert.equal(newRes.code, 0, `fremion new failed:\n${newRes.stderr}`);

      const projectDir = path.join(ctx.tempDir, projectName);
      const entries = await fs.readdir(projectDir);
      const sceneFile = entries.find((e) => e.endsWith('.js') || e.endsWith('.mjs'));
      const boardFile = entries.find((e) => e.endsWith('.excalidraw'));
      assert.ok(sceneFile, `Expected scaffolded scene JS file in ${projectDir}`);
      assert.ok(boardFile, `Expected scaffolded .excalidraw file in ${projectDir}`);

      const thumbPath = path.join(ctx.tempDir, 'scaffold-thumb.png');
      const thumbRes = await ctx.cli.runFremion([
        'thumbnail',
        path.join(projectDir, sceneFile),
        '--frame',
        '0',
        '--out',
        thumbPath,
      ]);
      assert.equal(thumbRes.code, 0, `fremion thumbnail on scaffold failed:\n${thumbRes.stderr}`);

      const png = await ctx.mediaProbe.parsePng(thumbPath);
      assert.equal(png.width, 1920);
      assert.equal(png.height, 1080);
    },
  },

  {
    id: 't1-f9-02',
    tier: 1,
    feature: 'F9',
    name: 'fremion render exports 1920x1080 60fps H.264 + 48kHz stereo AAC MP4 verified by ffprobe',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f9-render-1080p60',
        durationInFrames: 120,
      });
      const outMp4 = path.join(ctx.tempDir, 'out.mp4');

      const res = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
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
        maxAvSyncDeltaSec: 0.1,
      });
    },
  },

  {
    id: 't1-f9-03',
    tier: 1,
    feature: 'F9',
    name: 'fremion thumbnail captures 1920x1080 PNG at requested frame with zero edge bleed',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f9-thumbnail',
        durationInFrames: 90,
      });
      const thumbPath = path.join(ctx.tempDir, 'frame60.png');

      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '60', '--out', thumbPath]);
      assert.equal(res.code, 0, `fremion thumbnail failed:\n${res.stderr}`);

      const analysis = await ctx.mediaProbe.analyzePng(thumbPath);
      assert.equal(analysis.width, 1920);
      assert.equal(analysis.height, 1080);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
      ctx.assert.assertWcagContrast(
        analysis.measureContrast({ x: 560, y: 340, width: 800, height: 320 }),
        4.5,
        'Thumbnail foreground contrast',
      );
    },
  },

  {
    id: 't1-f9-04',
    tier: 1,
    feature: 'F9',
    name: 'fremion audit executes 2-pass VisualAuditor and produces passing VisualAuditReport JSON',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f9-audit-pass',
        durationInFrames: 120,
      });
      const outMp4 = path.join(ctx.tempDir, 'clean.mp4');
      const reportPath = path.join(ctx.tempDir, 'visual-audit-report.json');

      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `fremion render failed:\n${renderRes.stderr}`);

      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', reportPath]);
      assert.equal(auditRes.code, 0, `fremion audit failed:\n${auditRes.stderr}`);

      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true);
      assert.ok(Array.isArray(report.sampledFrames) && report.sampledFrames.length > 0);
      assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);
      assert.ok(report.metrics.minContrast >= 4.5);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60);
      assert.ok(report.metrics.maxOverlapAreaPx <= 4);
    },
  },

  {
    id: 't1-f9-05',
    tier: 1,
    feature: 'F9',
    name: 'Extracted MP4 keyframes independently pass WCAG 2.1 contrast and 4px edge-bleed checks',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f9-keyframe-qa',
        durationInFrames: 120,
      });
      const outMp4 = path.join(ctx.tempDir, 'kf-qa.mp4');
      const kfDir = path.join(ctx.tempDir, 'keyframes');

      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `fremion render failed:\n${renderRes.stderr}`);

      const pngPaths = await ctx.mediaProbe.extractKeyframes(outMp4, [0, 60, 119], kfDir);
      assert.equal(pngPaths.length, 3);

      for (let i = 0; i < pngPaths.length; i++) {
        const analysis = await ctx.mediaProbe.analyzePng(pngPaths[i]);
        assert.equal(analysis.width, 1920);
        assert.equal(analysis.height, 1080);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        if (i > 0) {
          ctx.assert.assertWcagContrast(
            analysis.measureContrast({ x: 560, y: 340, width: 800, height: 320 }),
            4.5,
            `Keyframe index ${i}`,
          );
        }
      }
    },
  },

  {
    id: 't1-f9-06',
    tier: 1,
    feature: 'F9',
    name: 'VisualAuditor module contract and fremion render explicit --fps --width --height flags conform to spec',
    timeoutMs: 300_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const qaMod = await import(srcUrl(ctx.repoRoot, 'src/qa/visual-auditor.js'));
      assert.equal(typeof qaMod.auditSceneGeometry, 'function');
      assert.equal(typeof qaMod.auditRenderedFrames, 'function');

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-f9-explicit-flags',
        durationInFrames: 60,
      });
      const outMp4 = path.join(ctx.tempDir, 'explicit-flags.mp4');
      const res = await ctx.cli.runFremion(
        ['render', scenePath, '--out', outMp4, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 240_000 },
      );
      assert.equal(res.code, 0, `fremion render with explicit flags failed:\n${res.stderr}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { width: 1920, height: 1080, fps: 60, expectedDurationSec: 1.0 });
    },
  },
];

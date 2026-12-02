import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { requireToolchain } from '../lib/toolchain.mjs';

async function assertFremionBinPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
}

function assertCliDomainFailure(res, pattern, label) {
  assert.notEqual(res.code, 0, `${label}: expected non-zero exit code, got 0`);
  assert.doesNotMatch(
    res.stderr,
    /Cannot find module|ERR_MODULE_NOT_FOUND/i,
    `${label}: failed due to missing module instead of domain validation:\n${res.stderr}`,
  );
  const combined = `${res.stderr}\n${res.stdout}`;
  assert.ok(combined.trim().length > 0, `${label}: expected diagnostic output`);
  if (pattern) {
    assert.match(combined, pattern, `${label}: unexpected diagnostic:\n${combined}`);
  }
}

async function assertNoFile(filePath, label) {
  await assert.rejects(() => fs.access(filePath), { code: 'ENOENT' }, `${label}: output should not exist`);
}

export const tests = [
  {
    id: 'T2-F9-01',
    tier: 2,
    feature: 'F9',
    name: 'Rejects unknown subcommand, unknown flags, and missing required --out/--frame with non-zero exit',
    async run(ctx) {
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, { repoRoot: ctx.repoRoot });
      const outPng = path.join(ctx.tempDir, 'never.png');

      const cases = [
        ['unknown-subcommand', ['unknown-subcommand'], /unknown|command|usage|help/i],
        ['unknown-flag', ['render', scenePath, '--unknown-flag'], /unknown|flag|option|invalid/i],
        ['render-no-out', ['render', scenePath], /--out|output|required|missing/i],
        ['thumb-no-out', ['thumbnail', scenePath, '--frame', '0'], /--out|output|required|missing/i],
        ['thumb-no-frame', ['thumbnail', scenePath, '--out', outPng], /--frame|frame|required|missing/i],
      ];

      for (const [label, args, pattern] of cases) {
        const res = await ctx.cli.runFremion(args);
        assertCliDomainFailure(res, pattern, label);
      }
      await assertNoFile(outPng, 'thumb-no-frame');
    },
  },
  {
    id: 'T2-F9-02',
    tier: 2,
    feature: 'F9',
    name: 'Rejects missing scene file cleanly across render, audit, and thumbnail',
    async run(ctx) {
      await assertFremionBinPresent(ctx);
      const missingScene = path.join(ctx.tempDir, 'missing-scene.js');
      const outMp4 = path.join(ctx.tempDir, 'out.mp4');
      const outReport = path.join(ctx.tempDir, 'report.json');
      const outPng = path.join(ctx.tempDir, 'thumb.png');

      const cmds = [
        ['render', ['render', missingScene, '--out', outMp4], outMp4],
        ['audit', ['audit', missingScene, '--out', outReport], outReport],
        ['thumbnail', ['thumbnail', missingScene, '--frame', '0', '--out', outPng], outPng],
      ];

      for (const [label, args, outPath] of cmds) {
        const res = await ctx.cli.runFremion(args);
        assertCliDomainFailure(res, /enoent|missing|not found|does not exist|scene|cannot/i, label);
        await assertNoFile(outPath, label);
      }
    },
  },
  {
    id: 'T2-F9-03',
    tier: 2,
    feature: 'F9',
    name: 'Detects WCAG < 4.5:1 contrast violation via fremion audit and independent mediaProbe.analyzePng',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        violation: 'contrast',
      });
      const reportPath = path.join(ctx.tempDir, 'contrast-report.json');
      const thumbPath = path.join(ctx.tempDir, 'contrast-f75.png');

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assertCliDomainFailure(rAudit, /contrast|audit|fail|violation/i, 'contrast audit');

      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, false);
      assert.ok(
        report.violations.some((v) => v.rule === 'contrast' && v.severity === 'error'),
        `Expected contrast error violation, got: ${JSON.stringify(report.violations)}`,
      );
      assert.ok(report.metrics.minContrast < 4.5, `Expected minContrast < 4.5, got ${report.metrics.minContrast}`);

      const rThumb = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '75', '--out', thumbPath]);
      assert.equal(rThumb.code, 0, `contrast thumbnail failed:\n${rThumb.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(thumbPath);
      const contrast = analysis.measureContrast({ x: 560, y: 350, width: 800, height: 100 });
      assert.ok(contrast.ratio < 4.5, `Expected measured contrast < 4.5, got ${contrast.ratio}`);
      assert.throws(() => ctx.assert.assertWcagContrast(contrast, 4.5, 'low-contrast fixture'));
    },
  },
  {
    id: 'T2-F9-04',
    tier: 2,
    feature: 'F9',
    name: 'Detects 4px edge-bleed / clipping violation via fremion audit and mediaProbe.checkEdgeBleed(4)',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        violation: 'bleed',
      });
      const reportPath = path.join(ctx.tempDir, 'bleed-report.json');
      const thumbPath = path.join(ctx.tempDir, 'bleed-f75.png');

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assertCliDomainFailure(rAudit, /clip|bleed|audit|fail|violation/i, 'bleed audit');

      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, false);
      assert.ok(
        report.violations.some((v) => v.rule === 'clipping' && v.severity === 'error'),
        `Expected clipping error violation, got: ${JSON.stringify(report.violations)}`,
      );

      const rThumb = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '75', '--out', thumbPath]);
      assert.equal(rThumb.code, 0, `bleed thumbnail failed:\n${rThumb.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(thumbPath);
      const bleed = analysis.checkEdgeBleed(4);
      assert.equal(bleed.passed, false, 'Expected mediaProbe.checkEdgeBleed(4) to detect edge bleed');
      assert.ok(bleed.bleedCount > 0, `Expected bleedCount > 0, got ${bleed.bleedCount}`);
      assert.throws(() => ctx.assert.assertNoEdgeBleed(bleed, 4));
    },
  },
  {
    id: 'T2-F9-05',
    tier: 2,
    feature: 'F9',
    name: 'Detects pairwise node overlap violation (> 4 px^2) via fremion audit',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        violation: 'overlap',
      });
      const reportPath = path.join(ctx.tempDir, 'overlap-report.json');

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assertCliDomainFailure(rAudit, /overlap|audit|fail|violation/i, 'overlap audit');

      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, false);
      const overlapViol = report.violations.find((v) => v.rule === 'overlap' && v.severity === 'error');
      assert.ok(overlapViol, `Expected overlap error violation, got: ${JSON.stringify(report.violations)}`);
      assert.ok(
        overlapViol.nodeIds.includes('heading') && overlapViol.nodeIds.includes('equation'),
        `Expected overlap nodeIds to reference heading & equation, got ${JSON.stringify(overlapViol.nodeIds)}`,
      );
      assert.ok(report.metrics.maxOverlapAreaPx > 4, `Expected maxOverlapAreaPx > 4, got ${report.metrics.maxOverlapAreaPx}`);
    },
  },
  {
    id: 'T2-F9-06',
    tier: 2,
    feature: 'F9',
    name: 'Enforces --frame bounds (-1, 60, 9999 rejected; 0, durationInFrames - 1 accepted) on fremion thumbnail',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 60,
      });

      for (const badFrame of ['-1', '60', '9999']) {
        const outPng = path.join(ctx.tempDir, `bad-${badFrame}.png`);
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', badFrame, '--out', outPng]);
        assertCliDomainFailure(res, /frame|range|bounds|out of|invalid/i, `thumbnail --frame ${badFrame}`);
        await assertNoFile(outPng, `thumbnail --frame ${badFrame}`);
      }

      for (const goodFrame of ['0', '59']) {
        const outPng = path.join(ctx.tempDir, `good-${goodFrame}.png`);
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', goodFrame, '--out', outPng]);
        assert.equal(res.code, 0, `thumbnail --frame ${goodFrame} failed:\n${res.stderr}`);
        const parsed = await ctx.mediaProbe.parsePng(outPng);
        assert.equal(parsed.width, 1920);
        assert.equal(parsed.height, 1080);
      }
    },
  },
  {
    id: 'T2-F9-07',
    tier: 2,
    feature: 'F9',
    name: 'Rejects odd (1921x1081) and non-positive (0, -30) --width/--height/--fps bounds on fremion render',
    async run(ctx) {
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 30,
      });

      const cases = [
        ['odd-dims', ['--width', '1921', '--height', '1081'], /odd|even|width|height|dimension|yuv420p|invalid/i],
        ['zero-width', ['--width', '0', '--height', '1080'], /width|positive|dimension|invalid/i],
        ['zero-fps', ['--fps', '0'], /fps|positive|invalid/i],
        ['neg-fps', ['--fps', '-30'], /fps|positive|invalid/i],
      ];

      for (const [label, extra, pattern] of cases) {
        const outMp4 = path.join(ctx.tempDir, `${label}.mp4`);
        const res = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4, ...extra]);
        assertCliDomainFailure(res, pattern, label);
        await assertNoFile(outMp4, label);
      }
    },
  },
  {
    id: 'T2-F9-08',
    tier: 2,
    feature: 'F9',
    name: 'Supports custom even non-1080p60 render boundary (1280x720 @ 30fps) verified by ffprobe',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await assertFremionBinPresent(ctx);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 30,
      });
      const outMp4 = path.join(ctx.tempDir, 'hd-30fps.mp4');

      const res = await ctx.cli.runFremion([
        'render',
        scenePath,
        '--out',
        outMp4,
        '--width',
        '1280',
        '--height',
        '720',
        '--fps',
        '30',
      ]);
      assert.equal(res.code, 0, `custom 720p30 render failed:\n${res.stderr}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1280,
        height: 720,
        fps: 30,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        maxAvSyncDeltaSec: 0.1,
      });
    },
  },
];

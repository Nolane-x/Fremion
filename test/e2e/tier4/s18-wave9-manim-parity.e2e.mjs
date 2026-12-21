import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  comparePngBuffers,
  assertBitIdenticalFrames,
} from '../../lib/visual-regression.mjs';

export const tests = [
  {
    id: 'S18',
    tier: 4,
    feature: 'Wave 9 Manim CE v0.22.1 Parity',
    name: 'CLI audit on MultiCamera tutorial, --section closeup MP4 render + ffprobe A/V verification, and bit-identical dual-thumbnail visual regression',
    timeoutMs: 240_000,
    run: async (ctx) => {
      const tut04Rel = 'scenes/examples/manim/04-multi-camera-and-sections.js';
      const tut02Rel = 'scenes/examples/manim/02-math-tex-and-matching.js';

      // 1. CLI `fremion audit` on Tutorial 04 (MultiCamera PiP + Sections + ChangeSpeed)
      const auditRun = await ctx.cli.runFremion(['audit', tut04Rel], { timeoutMs: 120_000 });
      assert.equal(
        auditRun.code,
        0,
        `fremion audit ${tut04Rel} failed (code=${auditRun.code}):\n${auditRun.stdout}\n${auditRun.stderr}`,
      );
      assert.match(auditRun.stdout, /Visual audit PASSED/);

      // 2. CLI `fremion render --section closeup` -> valid 1080p60 MP4 with audio + section duration
      const sectionMp4 = path.join(ctx.tempDir, 'tut04-closeup.mp4');
      const renderRun = await ctx.cli.runFremion(
        ['render', tut04Rel, '--section', 'closeup', '--out', sectionMp4, '--crf', '22'],
        { timeoutMs: 150_000 },
      );
      assert.equal(
        renderRun.code,
        0,
        `fremion render --section closeup failed (code=${renderRun.code}):\n${renderRun.stdout}\n${renderRun.stderr}`,
      );

      const probe = await ctx.mediaProbe.probeMp4(sectionMp4);
      assert.equal(probe.width, 1920, `Expected 1920 width, got ${probe.width}`);
      assert.equal(probe.height, 1080, `Expected 1080 height, got ${probe.height}`);
      assert.equal(probe.codec, 'h264', `Expected h264 video codec, got ${probe.codec}`);
      assert.ok(probe.fps >= 59.5 && probe.fps <= 60.5, `Expected ~60fps, got ${probe.fps}`);
      assert.ok(probe.hasAudio, 'Expected valid AAC audio track in rendered section MP4');
      // Section 'closeup' is 1.3s long (well shorter than full ~4.4s scene)
      assert.ok(
        probe.duration >= 1.0 && probe.duration <= 2.2,
        `Expected closeup section duration ~1.3s, got ${probe.duration}s`,
      );

      // 3. CLI `fremion thumbnail` dual-render bit-identical determinism & distinct animation state
      const thumbA = path.join(ctx.tempDir, 'tut02-f210-a.png');
      const thumbB = path.join(ctx.tempDir, 'tut02-f210-b.png');
      const thumbEarly = path.join(ctx.tempDir, 'tut02-f30.png');

      for (const [frame, outPath] of [
        ['210', thumbA],
        ['210', thumbB],
        ['30', thumbEarly],
      ]) {
        const res = await ctx.cli.runFremion(
          ['thumbnail', tut02Rel, '--frame', frame, '--out', outPath],
          { timeoutMs: 90_000 },
        );
        assert.equal(
          res.code,
          0,
          `fremion thumbnail frame=${frame} failed (code=${res.code}):\n${res.stdout}\n${res.stderr}`,
        );
      }

      const [bufA, bufB, bufEarly] = await Promise.all([
        fs.readFile(thumbA),
        fs.readFile(thumbB),
        fs.readFile(thumbEarly),
      ]);

      const det = assertBitIdenticalFrames(bufA, bufB, 'S18-tut02-f210');
      assert.equal(det.diffPixels, 0);
      assert.equal(det.ssim, 1.0);
      assert.equal(det.mae, 0);

      const cmp = comparePngBuffers(bufEarly, bufA, { maxDiffRatio: 0.001 });
      assert.ok(cmp.diffPixels > 500, `Expected > 500 differing pixels between f=30 and f=210, got ${cmp.diffPixels}`);
      assert.ok(cmp.ssim < 0.99, `Expected ssim < 0.99 between f=30 and f=210, got ${cmp.ssim}`);
    },
  },
];

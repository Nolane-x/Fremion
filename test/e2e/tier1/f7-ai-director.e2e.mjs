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
    id: 't1-f7-01',
    tier: 1,
    feature: 'F7',
    name: 'fremion storyboard converts Vietnamese DirectorBrief JSON into valid Excalidraw v2 storyboard',
    timeoutMs: 120_000,
    async run(ctx) {
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const briefPath = path.join(ctx.tempDir, 'brief-vi.json');
      const storyboardPath = path.join(ctx.tempDir, 'storyboard-vi.excalidraw');
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');

      const res = await ctx.cli.runFremion(['storyboard', briefPath, '--out', storyboardPath]);
      assert.equal(res.code, 0, `fremion storyboard failed:\n${res.stderr}`);

      const board = JSON.parse(await fs.readFile(storyboardPath, 'utf8'));
      assert.equal(board.type, 'excalidraw');
      assert.equal(board.version, 2);
      assert.ok(Array.isArray(board.elements) && board.elements.length > 0);
      assert.ok(board.elements.some((el) => el.type === 'frame'), 'Storyboard must include frame shot containers');

      const serialized = JSON.stringify(board);
      assert.equal(serialized, serialized.normalize('NFC'), 'Storyboard text must be NFC-normalized');
      assert.ok(serialized.includes('fremion'), 'Storyboard elements must attach customData.fremion bindings');
    },
  },

  {
    id: 't1-f7-02',
    tier: 1,
    feature: 'F7',
    name: 'fremion storyboard generates runnable Fremion ESM scene module obeying anti-slop invariants',
    timeoutMs: 120_000,
    async run(ctx) {
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const briefPath = path.join(ctx.tempDir, 'brief-scene.json');
      const scenePath = path.join(ctx.tempDir, 'director-scene.js');
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');

      const res = await ctx.cli.runFremion(['storyboard', briefPath, '--out', scenePath]);
      assert.equal(res.code, 0, `fremion storyboard failed:\n${res.stderr}`);

      const sceneSrc = await fs.readFile(scenePath, 'utf8');
      assert.equal(/Georgia/i.test(sceneSrc), false, 'Generated scene must never reference Georgia');
      assert.equal(/Math\.random\s*\(/.test(sceneSrc), false, 'Generated scene must never use Math.random()');

      const mod = await import(pathToFileURL(scenePath).href);
      const sceneDef = mod.default ?? mod;
      assert.equal(sceneDef.width, 1920);
      assert.equal(sceneDef.height, 1080);
      assert.equal(sceneDef.fps, 60);
      assert.equal(typeof sceneDef.setup, 'function');
    },
  },

  {
    id: 't1-f7-03',
    tier: 1,
    feature: 'F7',
    name: 'AI Director generated scene passes automated 2-pass fremion audit VisualAuditor checks',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const briefPath = path.join(ctx.tempDir, 'brief-audit.json');
      const scenePath = path.join(ctx.tempDir, 'audit-scene.js');
      const reportPath = path.join(ctx.tempDir, 'audit-report.json');
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');

      const sbRes = await ctx.cli.runFremion(['storyboard', briefPath, '--out', scenePath]);
      assert.equal(sbRes.code, 0, `fremion storyboard failed:\n${sbRes.stderr}`);

      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(auditRes.code, 0, `fremion audit failed:\n${auditRes.stderr}`);

      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true);
      assert.ok(report.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${report.metrics.minContrast}`);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60,
        `Expected minNegativeSpaceRatio >= 0.60, got ${report.metrics.minNegativeSpaceRatio}`);
      assert.ok(report.metrics.maxOverlapAreaPx <= 4);
    },
  },

  {
    id: 't1-f7-04',
    tier: 1,
    feature: 'F7',
    name: 'English DirectorBrief satisfies pacing rules and Timeline.loadBeats registers chapters once',
    timeoutMs: 120_000,
    async run(ctx) {
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { PALETTE } = await import(srcUrl(ctx.repoRoot, 'src/core/palette.js'));

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'en' });
      assert.equal(brief.fps, 60);
      assert.equal(brief.width, 1920);
      assert.equal(brief.height, 1080);
      assert.ok(brief.accentBudget.length <= 2);

      const allowedAccents = new Set([
        PALETTE.accentAmber,
        PALETTE.accentSlate,
        PALETTE.accentCoral,
        PALETTE.accentTeal,
      ]);
      for (const c of brief.accentBudget) {
        assert.ok(allowedAccents.has(c), `Unexpected accent color in budget: ${c}`);
      }
      assert.equal(brief.beats[0].start, 0.0, 'Paradox hook must begin at 0.0s');
      for (const b of brief.beats) {
        assert.ok(b.end - b.start <= 8.0, `Beat ${b.id} exceeds 8.0s static hold cap`);
        assert.ok(Array.isArray(b.sfx) && b.sfx.length >= 1, `Beat ${b.id} requires motion-coupled SFX cue`);
      }

      const tl = new Timeline({ fps: 60 });
      tl.loadBeats(brief);
      assert.equal(tl.chapters.length, brief.chapters.length);
      assert.equal(tl.chapters[0].title, 'THE 0/0 PARADOX');
      tl.atBeat('beat_02');
      assert.equal(tl.cursor, brief.beats[1].start);

      const briefPath = path.join(ctx.tempDir, 'brief-en.json');
      const scenePath = path.join(ctx.tempDir, 'scene-en.js');
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');
      const sbRes = await ctx.cli.runFremion(['storyboard', briefPath, '--out', scenePath]);
      assert.equal(sbRes.code, 0, `fremion storyboard (en) failed:\n${sbRes.stderr}`);
    },
  },

  {
    id: 't1-f7-05',
    tier: 1,
    feature: 'F7',
    name: 'DirectorBrief-generated scene exports to valid 1080p60 MP4 and passes fremion audit --mp4',
    timeoutMs: 840_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const briefPath = path.join(ctx.tempDir, 'brief-mp4.json');
      const scenePath = path.join(ctx.tempDir, 'director-mp4-scene.js');
      const mp4Path = path.join(ctx.tempDir, 'director-out.mp4');
      const reportPath = path.join(ctx.tempDir, 'director-mp4-audit.json');
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');

      const sbRes = await ctx.cli.runFremion(['storyboard', briefPath, '--out', scenePath]);
      assert.equal(sbRes.code, 0, `fremion storyboard failed:\n${sbRes.stderr}`);

      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', mp4Path], { timeoutMs: 720_000 });
      assert.equal(renderRes.code, 0, `fremion render failed:\n${renderRes.stderr}`);

      const probe = await ctx.mediaProbe.probeMp4(mp4Path);
      ctx.assert.assertValidMp4(probe, { width: 1920, height: 1080, fps: 60, hasVideo: true, hasAudio: true });

      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--mp4', mp4Path, '--out', reportPath]);
      assert.equal(auditRes.code, 0, `fremion audit --mp4 failed:\n${auditRes.stderr}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true);
    },
  },

  {
    id: 't1-f7-06',
    tier: 1,
    feature: 'F7',
    name: 'AI Director pipeline module exists and fremion storyboard produces reproducible scene output',
    timeoutMs: 120_000,
    async run(ctx) {
      const directorMod = await import(srcUrl(ctx.repoRoot, 'src/director/director-pipeline.js'));
      const exportedFns = Object.values(directorMod).filter((v) => typeof v === 'function');
      assert.ok(exportedFns.length >= 1, 'director-pipeline.js must export pipeline API functions/classes');

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const briefPath = path.join(ctx.tempDir, 'brief-det.json');
      const sceneA = path.join(ctx.tempDir, 'scene-det-a.js');
      const sceneB = path.join(ctx.tempDir, 'scene-det-b.js');
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');

      const resA = await ctx.cli.runFremion(['storyboard', briefPath, '--out', sceneA]);
      const resB = await ctx.cli.runFremion(['storyboard', briefPath, '--out', sceneB]);
      assert.equal(resA.code, 0, `storyboard A failed:\n${resA.stderr}`);
      assert.equal(resB.code, 0, `storyboard B failed:\n${resB.stderr}`);

      const srcA = await fs.readFile(sceneA, 'utf8');
      const srcB = await fs.readFile(sceneB, 'utf8');
      assert.equal(srcA, srcB, 'fremion storyboard from identical DirectorBrief must be deterministic');
    },
  },
];

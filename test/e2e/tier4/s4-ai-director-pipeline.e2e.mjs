import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { requireToolchain } from '../lib/toolchain.mjs';

function buildCalculusDirectorBrief(ctx) {
  return ctx.fixtures.makeDirectorBrief({
    id: 'e2e-director-calculus-vi',
    title: 'Tại Sao Vận Tốc Tức Thời Không Phải 0/0?'.normalize('NFC'),
    language: 'vi',
    hookParadox: 'Khi khoảng thời gian tiến về không, phép chia 0/0 bỗng hội tụ về vận tốc chính xác.'.normalize('NFC'),
    accentBudget: ['#EAB308', '#60A5FA'],
    chapters: [
      { id: 'ch_01', title: 'NGHỊCH LÝ 0/0'.normalize('NFC'), startSec: 0.0 },
      { id: 'ch_02', title: 'GIỚI HẠN TIẾP TUYẾN'.normalize('NFC'), startSec: 1.8 },
    ],
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0.0,
        end: 1.8,
        narration: 'Nếu khoảng thời gian bằng không, quãng đường chia thời gian trở thành 0/0.'.normalize('NFC'),
        visualIntent: 'Center equation v = Δs/Δt = 0/0 with coral highlight over obsidian canvas',
        camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'eq_paradox' },
        nodes: ['eq_paradox'],
        sfx: ['subDrop'],
      },
      {
        id: 'beat_02',
        chapter: 'ch_02',
        start: 1.8,
        end: 3.2,
        narration: 'Khi Δt tiến sát về không, cát tuyến xoay dần thành tiếp tuyến chính xác.'.normalize('NFC'),
        visualIntent: 'Plot s(t) = t^2 with converging secant and amber tangent line',
        camera: { x: 0, y: 0, zoom: 1.05, focusNodeId: 'plot_tangent' },
        nodes: ['plot_tangent'],
        sfx: ['whoosh'],
      },
      {
        id: 'beat_03',
        chapter: 'ch_02',
        start: 3.2,
        end: 4.5,
        narration: 'Đạo hàm chính là giới hạn hội tụ của tỷ số biến thiên đó.'.normalize('NFC'),
        visualIntent: 'Display limit formula v(t) = lim Δs/Δt with #EAB308 HighlightBox',
        camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'eq_limit' },
        nodes: ['eq_limit'],
        sfx: ['chime'],
      },
    ],
  });
}

export const tests = [
  {
    id: 'T4-S4-ai-director-pipeline',
    tier: 4,
    feature: 'F3,F4,F6,F7,F9',
    name: 'AI Director Automated Brief-to-MP4 Pipeline (Brief -> .excalidraw -> Scene -> Visual QA -> Render)',
    timeoutMs: 600_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const briefPath = path.join(ctx.tempDir, 'director-brief.json');
      const storyboardPath = path.join(ctx.tempDir, 'storyboard.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'scene.js');
      const preAuditPath = path.join(ctx.tempDir, 'pre-audit.json');
      const postAuditPath = path.join(ctx.tempDir, 'post-audit.json');
      const mp4Path = path.join(ctx.tempDir, 'director.mp4');
      const kfDir = path.join(ctx.tempDir, 'keyframes');

      const brief = buildCalculusDirectorBrief(ctx);
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');

      // 1. Brief -> Excalidraw Storyboard
      const sbRes = await ctx.cli.runFremion(
        ['storyboard', briefPath, '--out', storyboardPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(sbRes.code, 0, `s4 brief -> storyboard failed:\n${sbRes.stderr}\n${sbRes.stdout}`);

      const storyboard = JSON.parse(await fs.readFile(storyboardPath, 'utf8'));
      assert.equal(storyboard.type, 'excalidraw', `Expected excalidraw type, got ${storyboard.type}`);
      assert.equal(storyboard.version, 2, `Expected excalidraw version 2, got ${storyboard.version}`);
      assert.equal(
        storyboard.appState?.viewBackgroundColor?.toLowerCase(),
        '#060608',
        `Expected obsidian #060608 background, got ${storyboard.appState?.viewBackgroundColor}`,
      );
      assert.ok(
        Array.isArray(storyboard.elements) && storyboard.elements.length > 0,
        'Expected non-empty storyboard elements',
      );

      let hasFremionChoreography = false;
      for (const el of storyboard.elements) {
        if (typeof el.text === 'string') {
          assert.equal(el.text, el.text.normalize('NFC'), `Storyboard text must be NFC: ${el.text}`);
        }
        const cw = el.customData?.fremion;
        if (cw && cw.beatId && typeof cw.enterAt === 'number' && typeof cw.duration === 'number') {
          hasFremionChoreography = true;
        }
      }
      assert.equal(
        hasFremionChoreography,
        true,
        'Expected storyboard elements to carry customData.fremion { beatId, enterAt, duration }',
      );

      // 2. Storyboard -> Scene ESM
      const sceneGenRes = await ctx.cli.runFremion(
        ['storyboard', storyboardPath, '--out', scenePath],
        { timeoutMs: 60_000 },
      );
      assert.equal(sceneGenRes.code, 0, `s4 storyboard -> scene failed:\n${sceneGenRes.stderr}\n${sceneGenRes.stdout}`);

      const sceneSource = await fs.readFile(scenePath, 'utf8');
      assert.match(sceneSource, /\bsetup\b/, 'Generated scene must export setup');
      assert.match(sceneSource, /\bdurationInFrames\b/, 'Generated scene must export durationInFrames');

      // 3. Automated Visual QA
      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(preAuditRes.code, 0, `s4 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s4 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);
      assert.equal(
        preAudit.violations.filter((v) => v.severity === 'error').length,
        0,
        `s4 pre-audit error violations: ${JSON.stringify(preAudit.violations)}`,
      );

      // 4. Render -> ffprobe -> Post-Audit -> Keyframes
      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', mp4Path, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 420_000 },
      );
      assert.equal(renderRes.code, 0, `s4 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(mp4Path);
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
        expectedDurationSec: 4.5,
        durationToleranceSec: 0.4,
        maxAvSyncDeltaSec: 0.1,
      });

      const postAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--mp4', mp4Path, '--out', postAuditPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(postAuditRes.code, 0, `s4 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s4 post-audit failed: ${JSON.stringify(postAudit.violations)}`);

      const kfPaths = await ctx.mediaProbe.extractKeyframes(
        mp4Path,
        { frames: [15, 130, 230] },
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
        Buffer.compare(analyses[0].rgbaBuffer, analyses[1].rgbaBuffer),
        0,
        'Expected AI Director beats 1 and 2 to produce visually distinct frames',
      );
      assert.notEqual(
        Buffer.compare(analyses[1].rgbaBuffer, analyses[2].rgbaBuffer),
        0,
        'Expected AI Director beats 2 and 3 to produce visually distinct frames',
      );
    },
  },
];

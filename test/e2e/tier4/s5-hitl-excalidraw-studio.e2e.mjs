import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { requireToolchain } from '../lib/toolchain.mjs';

export const tests = [
  {
    id: 'T4-S5-hitl-excalidraw-studio',
    tier: 4,
    feature: 'F1,F3,F6,F8,F9',
    name: 'Human-in-the-Loop Excalidraw -> Studio Live Preview -> Modified Re-export -> MP4',
    timeoutMs: 540_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const v1ExcalidrawPath = path.join(ctx.tempDir, 'v1.excalidraw');
      const v2ExcalidrawPath = path.join(ctx.tempDir, 'v2.excalidraw');
      const sceneV1Path = path.join(ctx.tempDir, 'scene-v1.js');
      const sceneV2Path = path.join(ctx.tempDir, 'scene-v2.js');
      const thumbV1Path = path.join(ctx.tempDir, 'v1-frame-90.png');
      const auditV2Path = path.join(ctx.tempDir, 'audit-v2.json');
      const mp4V2Path = path.join(ctx.tempDir, 'hitl-v2.mp4');
      const kfDir = path.join(ctx.tempDir, 'keyframes');

      const boardV1 = ctx.fixtures.makeValidExcalidraw({
        title: 'Định lý Cơ bản của Giải tích'.normalize('NFC'),
        latex: '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
        includeDeleted: true,
        includeLegacy: true,
      });
      await fs.writeFile(v1ExcalidrawPath, JSON.stringify(boardV1, null, 2), 'utf8');

      // 1. Excalidraw v1 -> Scene v1 (verify isDeleted: true element filtered)
      const sb1Res = await ctx.cli.runFremion(
        ['storyboard', v1ExcalidrawPath, '--out', sceneV1Path],
        { timeoutMs: 60_000 },
      );
      assert.equal(sb1Res.code, 0, `s5 storyboard v1 failed:\n${sb1Res.stderr}\n${sb1Res.stdout}`);

      const sceneV1Source = await fs.readFile(sceneV1Path, 'utf8');
      assert.equal(
        sceneV1Source.includes('deleted_ghost'),
        false,
        'Expected isDeleted: true element (deleted_ghost) to be excluded from generated scene-v1.js',
      );

      const thumb1Res = await ctx.cli.runFremion(
        ['thumbnail', sceneV1Path, '--frame', '90', '--out', thumbV1Path],
        { timeoutMs: 60_000 },
      );
      assert.equal(thumb1Res.code, 0, `s5 thumbnail v1 failed:\n${thumb1Res.stderr}`);
      const pngV1 = await ctx.mediaProbe.analyzePng(thumbV1Path);

      // 2. Studio Live Preview, Interactive Controls & Excalidraw Round-Trip
      const studio = await ctx.cli.startStudio(sceneV1Path, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 10_000 });
          await page.waitForSelector('#fm-math-layer', { timeoutMs: 10_000 });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });

          const stageStatus = await page.evaluate(async () => {
            await document.fonts.ready;
            const canvas = document.querySelector('#fm-stage');
            const mathLayer = document.querySelector('#fm-math-layer');
            const failedFonts = [];
            for (const f of document.fonts) {
              if (f.status === 'error') failedFonts.push(f.family);
            }
            return {
              canvasWidth: canvas?.width ?? 0,
              canvasHeight: canvas?.height ?? 0,
              mathHtmlLen: mathLayer?.innerHTML?.length ?? 0,
              fontCount: document.fonts.size,
              failedFonts,
            };
          });
          assert.equal(stageStatus.canvasWidth, 1920, 'Expected Studio canvas width 1920');
          assert.equal(stageStatus.canvasHeight, 1080, 'Expected Studio canvas height 1080');
          assert.ok(stageStatus.fontCount > 0, 'Expected bundled fonts loaded in Studio');
          assert.equal(stageStatus.failedFonts.length, 0, `Font load errors: ${stageStatus.failedFonts.join(', ')}`);

          // Exercise scrubber (0, 60, 90), play/pause, safe-grid toggle, and audio preview control
          const uiResult = await page.evaluate(() => {
            const scrubber = document.querySelector('input[type="range"]');
            const buttons = Array.from(document.querySelectorAll('button'));
            const findBtn = (re) =>
              buttons.find((b) =>
                re.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.textContent || ''}`),
              );

            const playBtn = findBtn(/play|pause|phát|tạm dừng/i);
            const gridBtn = findBtn(/grid|safe|lưới/i);
            const audioBtn = findBtn(/audio|sound|sfx|mute|âm thanh/i);

            if (!scrubber || !playBtn || !gridBtn || !audioBtn) {
              return {
                ok: false,
                hasScrubber: Boolean(scrubber),
                hasPlayBtn: Boolean(playBtn),
                hasGridBtn: Boolean(gridBtn),
                hasAudioBtn: Boolean(audioBtn),
              };
            }

            for (const f of ['0', '60', '90']) {
              scrubber.value = f;
              scrubber.dispatchEvent(new Event('input', { bubbles: true }));
              scrubber.dispatchEvent(new Event('change', { bubbles: true }));
            }

            return { ok: true, frame: Number(scrubber.value) };
          });
          assert.equal(uiResult.ok, true, `Missing Studio interactive controls: ${JSON.stringify(uiResult)}`);

          await page.click('#safe-grid-btn');
          await page.click('#audio-btn');
          await page.click('#play-btn');
          await page.click('#play-btn');

          // Export Excalidraw JSON from Studio API, mutate like human editor, and re-import
          const exportResp = await fetch(`${studio.baseUrl}/api/excalidraw/export`);
          assert.equal(exportResp.status, 200, `Expected HTTP 200 from /api/excalidraw/export, got ${exportResp.status}`);
          const exportedBoard = await exportResp.json();
          assert.equal(exportedBoard.type, 'excalidraw', 'Exported payload must be Excalidraw JSON');
          assert.equal(exportedBoard.version, 2, 'Exported Excalidraw payload must be version 2');
          assert.ok(Array.isArray(exportedBoard.elements) && exportedBoard.elements.length > 0);

          const updatedText = 'Phương trình vi phân tuyến tính'.normalize('NFC');
          let mutatedTitle = false;
          let mutatedHighlight = false;
          for (const el of exportedBoard.elements) {
            if (el.id === 'txt_title_vi' || (el.type === 'text' && !mutatedTitle && !String(el.text || '').includes('$'))) {
              el.text = updatedText;
              el.originalText = updatedText;
              mutatedTitle = true;
            }
            if (el.id === 'box_highlight' || (el.type === 'rectangle' && !mutatedHighlight)) {
              el.y = (el.y ?? 200) + 40;
              mutatedHighlight = true;
            }
          }
          assert.equal(mutatedTitle, true, 'Expected title text element in exported Excalidraw JSON');
          assert.equal(mutatedHighlight, true, 'Expected highlight box element in exported Excalidraw JSON');

          await fs.writeFile(v2ExcalidrawPath, JSON.stringify(exportedBoard, null, 2), 'utf8');

          const importResp = await fetch(`${studio.baseUrl}/api/excalidraw/import`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(exportedBoard),
          });
          assert.equal(importResp.status, 200, `Expected HTTP 200 from /api/excalidraw/import, got ${importResp.status}`);

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }

      // 3. Modified Re-export -> Audit -> 1080p60 MP4 -> Pixel Diff Proof
      const sb2Res = await ctx.cli.runFremion(
        ['storyboard', v2ExcalidrawPath, '--out', sceneV2Path],
        { timeoutMs: 60_000 },
      );
      assert.equal(sb2Res.code, 0, `s5 storyboard v2 failed:\n${sb2Res.stderr}\n${sb2Res.stdout}`);

      const audit2Res = await ctx.cli.runFremion(
        ['audit', sceneV2Path, '--out', auditV2Path],
        { timeoutMs: 90_000 },
      );
      assert.equal(audit2Res.code, 0, `s5 audit v2 failed:\n${audit2Res.stderr}\n${audit2Res.stdout}`);
      const audit2 = JSON.parse(await fs.readFile(auditV2Path, 'utf8'));
      assert.equal(audit2.passed, true, `s5 audit v2 failed: ${JSON.stringify(audit2.violations)}`);

      const render2Res = await ctx.cli.runFremion(
        ['render', sceneV2Path, '--out', mp4V2Path, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 360_000 },
      );
      assert.equal(render2Res.code, 0, `s5 render v2 failed:\n${render2Res.stderr}\n${render2Res.stdout}`);

      const probeV2 = await ctx.mediaProbe.probeMp4(mp4V2Path);
      ctx.assert.assertValidMp4(probeV2, {
        width: 1920,
        height: 1080,
        fps: 60,
        hasVideo: true,
        hasAudio: true,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        maxAvSyncDeltaSec: 0.1,
      });

      const kfPaths = await ctx.mediaProbe.extractKeyframes(mp4V2Path, { frames: [90] }, kfDir);
      assert.equal(kfPaths.length, 1);
      const analysisV2 = await ctx.mediaProbe.analyzePng(kfPaths[0]);
      ctx.assert.assertNoEdgeBleed(analysisV2, 4);

      assert.notEqual(
        Buffer.compare(pngV1.rgbaBuffer, analysisV2.rgbaBuffer),
        0,
        'Expected human-edited v2 Excalidraw render at frame 90 to differ from v1 thumbnail',
      );
    },
  },
];

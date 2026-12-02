import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function ensureEntrypointsExist(repoRoot) {
  await fs.access(path.join(repoRoot, 'bin', 'fremion.js'));
  await fs.access(path.join(repoRoot, 'src', 'index.js'));
}

async function seekStudioFrame(page, frame) {
  const result = await page.evaluate((targetFrame) => {
    const scrubber =
      document.querySelector('input[type="range"][aria-label*="frame" i]') ||
      document.querySelector('input[type="range"][data-testid*="scrubber" i]') ||
      document.querySelector('input[type="range"]') ||
      document.querySelector('[role="slider"]');

    if (!scrubber) {
      return { ok: false, reason: 'Studio UI missing frame scrubber control (input[type="range"] / [role="slider"])' };
    }

    if (scrubber.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(scrubber, String(targetFrame));
      else scrubber.value = String(targetFrame);
      scrubber.dispatchEvent(new Event('input', { bubbles: true }));
      scrubber.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      scrubber.setAttribute('aria-valuenow', String(targetFrame));
      scrubber.dispatchEvent(new Event('input', { bubbles: true }));
      scrubber.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { ok: true, value: scrubber.value ?? scrubber.getAttribute('aria-valuenow') };
  }, frame);

  if (!result.ok) {
    throw new Error(result.reason);
  }
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 120)))),
  );
}

async function clickStudioPlayPause(page) {
  const clicked = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    const target = buttons.find((btn) => {
      const label = [
        btn.textContent || '',
        btn.getAttribute('aria-label') || '',
        btn.getAttribute('title') || '',
        btn.getAttribute('data-action') || '',
      ].join(' ');
      return /\b(play|pause|phát|tạm dừng|toggle[-_]?play)\b/i.test(label);
    });
    if (!target) return false;
    target.click();
    return true;
  });

  if (!clicked) {
    throw new Error('Studio UI missing Play/Pause button');
  }
}

export const tests = [
  {
    id: 'T3-P3-01',
    tier: 3,
    feature: 'F6+F8',
    name: 'Interactive Browser Studio .excalidraw v2 export and import round-trip updates live dual-layer stage',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        fileName: 't3-p3-01-scene.js',
        repoRoot: ctx.repoRoot,
        durationInFrames: 120,
        withDelayRender: true,
      });

      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true });
          await page.waitForSelector('#fm-math-layer', { visible: true });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.evaluate(() => document.fonts.ready);

          const beforePng = await page.screenshot();

          const exportRes1 = await fetch(`${studio.baseUrl}/api/excalidraw/export`);
          assert.equal(exportRes1.status, 200, `GET /api/excalidraw/export returned ${exportRes1.status}`);
          const exported = await exportRes1.json();
          assert.equal(exported.type, 'excalidraw');
          assert.equal(exported.version, 2);
          assert.ok(Array.isArray(exported.elements));

          const injectedText = 'Cập nhật từ Studio — Ơ Ư Ả'.normalize('NFC');
          const mutated = {
            ...exported,
            elements: [
              ...exported.elements,
              {
                id: 'studio_injected_box',
                type: 'rectangle',
                x: 660,
                y: 640,
                width: 600,
                height: 110,
                angle: 0,
                strokeColor: '#EAB308',
                backgroundColor: 'transparent',
                opacity: 100,
                roundness: { type: 3 },
                isDeleted: false,
                customData: {
                  fremion: {
                    nodeType: 'HighlightBox',
                    nodeId: 'studio_injected',
                    beatId: 'beat_01',
                    enterAt: 0,
                    duration: 1.0,
                  },
                },
              },
              {
                id: 'studio_injected_label',
                type: 'text',
                x: 700,
                y: 665,
                width: 520,
                height: 60,
                angle: 0,
                strokeColor: '#F5F5F7',
                backgroundColor: 'transparent',
                opacity: 100,
                text: injectedText,
                fontSize: 32,
                fontFamily: 1,
                textAlign: 'center',
                verticalAlign: 'middle',
                isDeleted: false,
                customData: {
                  fremion: {
                    nodeType: 'TextNode',
                    nodeId: 'studio_injected_label',
                    beatId: 'beat_01',
                    enterAt: 0,
                    duration: 1.0,
                  },
                },
              },
            ],
          };

          const importRes = await fetch(`${studio.baseUrl}/api/excalidraw/import`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(mutated),
          });
          assert.equal(importRes.status, 200, `POST /api/excalidraw/import returned ${importRes.status}`);

          const exportRes2 = await fetch(`${studio.baseUrl}/api/excalidraw/export`);
          assert.equal(exportRes2.status, 200);
          const reExported = await exportRes2.json();
          const persistedBox = reExported.elements.find(
            (e) => e.id === 'studio_injected_box' || e.customData?.fremion?.nodeId === 'studio_injected',
          );
          const persistedText = reExported.elements.find(
            (e) => e.id === 'studio_injected_label' || e.customData?.fremion?.nodeId === 'studio_injected_label',
          );
          assert.ok(persistedBox, 'Expected studio_injected HighlightBox to persist in /api/excalidraw/export');
          assert.ok(persistedText, 'Expected studio_injected_label TextNode to persist in /api/excalidraw/export');
          assert.equal(persistedText.text, injectedText);

          const sceneApiRes = await fetch(`${studio.baseUrl}/api/scene`);
          assert.equal(sceneApiRes.status, 200);
          const sceneApiText = await sceneApiRes.text();
          assert.ok(
            sceneApiText.includes('studio_injected') || sceneApiText.includes(injectedText),
            'Expected /api/scene to reflect studio_injected import',
          );

          await page.evaluate(
            () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)))),
          );
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const afterPng = await page.screenshot();
          assert.notEqual(
            Buffer.compare(beforePng, afterPng),
            0,
            'Expected Studio stage screenshot to update after /api/excalidraw/import',
          );

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 'T3-P3-02',
    tier: 3,
    feature: 'F5+F8',
    name: 'Browser Studio live WebAudioPlayer preview, /assets/sfx/* serving, and Director beat/chapter scrubber',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const tickPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'clock_tick.wav');
      const ambientPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');
      const voDir = path.join(ctx.tempDir, 'studio-vo');

      const scenePath = path.join(ctx.tempDir, 't3-p3-02-scene.mjs');
      const sceneSource = `import { PALETTE, TextNode, Axes, TimelineRuler, MockSilentVoiceAdapter } from ${JSON.stringify(indexUrl)};

export const id = 't3-p3-02-studio-audio-beats';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 360;

export async function setup(ctx) {
  const { stage, timeline, audio } = ctx;
  const brief = ${JSON.stringify(brief)};
  timeline.loadBeats(brief);

  const title = new TextNode({
    id: 'studio_title',
    text: brief.title,
    x: 0,
    y: -260,
    fontSize: 40,
    color: PALETTE.inkPure,
  });
  const axes = new Axes({
    id: 'studio_axes',
    x: 0,
    y: 40,
    width: 720,
    height: 360,
    xRange: [-2, 2, 1],
    yRange: [-1, 4, 1],
  });
  axes.plot((x) => x * x, { stroke: PALETTE.accentSlate, strokeWidth: 2.5 });

  const ruler = new TimelineRuler({
    id: 'studio_ruler',
    durationSec: 6.0,
    chapters: timeline.chapters,
  });

  stage.add(title, axes);
  stage.addHud(ruler);

  timeline.sfx('whoosh', 0.2);
  timeline.sfx('chime', 3.0);
  timeline.sfx({ sampleId: ${JSON.stringify(tickPath)}, volume: 0.7 }, 1.0);

  const voAdapter = new MockSilentVoiceAdapter();
  const voRes = await voAdapter.synthesize({
    text: brief.beats[0].narration,
    language: 'vi',
    outputDir: ${JSON.stringify(voDir)},
  });

  const voiceTrack = { time: 0.0, adapterResult: voRes, volume: 1.0 };
  const bgmTrack = { time: 0.0, audioPath: ${JSON.stringify(ambientPath)}, volume: 0.14, duckTo: 0.28, loop: true };
  if (audio && typeof audio.addBgm === 'function') {
    audio.addVoiceover?.(voiceTrack);
    audio.addBgm(bgmTrack);
  } else {
    timeline.addVoice(voiceTrack);
    timeline.addBgm(bgmTrack);
  }
}

export default { id, width, height, fps, durationInFrames, setup };
`;
      await fs.writeFile(scenePath, sceneSource, 'utf8');

      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        const wavRes = await fetch(`${studio.baseUrl}/assets/sfx/clock_tick.wav`);
        assert.equal(wavRes.status, 200, `GET /assets/sfx/clock_tick.wav returned ${wavRes.status}`);
        const mp3Res = await fetch(`${studio.baseUrl}/assets/sfx/ambient_pad.mp3`);
        assert.equal(mp3Res.status, 200, `GET /assets/sfx/ambient_pad.mp3 returned ${mp3Res.status}`);

        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true });
          await page.waitForSelector('#fm-math-layer', { visible: true });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.evaluate(() => document.fonts.ready);

          const bodyText = await page.evaluate(() => (document.body.innerText || '').normalize('NFC'));
          assert.ok(bodyText.includes('NGHỊCH LÝ 0/0'), 'Expected chapter "NGHỊCH LÝ 0/0" rendered in Studio UI');
          assert.ok(bodyText.includes('CÁT TUYẾN HỘI TỤ'), 'Expected chapter "CÁT TUYẾN HỘI TỤ" rendered in Studio UI');

          const hasBeatMarkers = await page.evaluate(() => {
            const text = document.body.innerText || '';
            const markerEls = document.querySelectorAll('[data-beat-id], [data-chapter], .beat-marker, .chapter-marker');
            return markerEls.length >= 2 || (text.includes('beat_01') && text.includes('beat_02'));
          });
          assert.ok(hasBeatMarkers, 'Expected Director beat/chapter markers in Studio UI DOM');

          await seekStudioFrame(page, 30);
          await seekStudioFrame(page, 210);
          await clickStudioPlayPause(page);
          await new Promise((r) => setTimeout(r, 200));
          await clickStudioPlayPause(page);

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 'T3-P3-03',
    tier: 3,
    feature: 'F1+F8',
    name: 'Browser Studio deterministic scrubber frame parity across forward, play, and backward seeks',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p3-03-scene.mjs');
      const sceneSource = `import { PALETTE, Axes, MathExpr, TimelineRuler } from ${JSON.stringify(indexUrl)};

export const id = 't3-p3-03-studio-seek-parity';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup(ctx) {
  const { stage, camera, timeline } = ctx;
  const axes = new Axes({
    id: 'parity_axes',
    x: 0,
    y: 80,
    width: 720,
    height: 360,
    xRange: [-3, 3, 1],
    yRange: [-1, 9, 2],
  });
  axes.plot((x) => x * x, { stroke: PALETTE.accentSlate, strokeWidth: 2.5 });

  const eq = new MathExpr({
    id: 'parity_eq',
    latex: 'f(x) = x^2',
    x: 0,
    y: -220,
    fontSize: 44,
    color: PALETTE.inkPure,
  });

  const ruler = new TimelineRuler({
    id: 'parity_ruler',
    durationSec: 2.0,
    chapters: [{ title: 'PARABOLA', time: 0 }],
  });

  stage.add(axes, eq);
  stage.addHud(ruler);

  timeline.to(camera, { zoom: 1.8, x: 120 }, { at: 0, duration: 2.0, ease: 'power3.inOut' });
}

export default { id, width, height, fps, durationInFrames, setup };
`;
      await fs.writeFile(scenePath, sceneSource, 'utf8');

      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true });
          await page.waitForSelector('#fm-math-layer', { visible: true });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.evaluate(() => document.fonts.ready);

          const readMathTransform = () =>
            page.evaluate(() => {
              const node = document.querySelector('#fm-math-layer .fm-math-node');
              return node ? node.style.transform : '';
            });

          await seekStudioFrame(page, 45);
          const transformA = await readMathTransform();
          assert.ok(transformA.includes('matrix('), `Expected #fm-math-layer matrix transform at frame 45, got "${transformA}"`);
          const shotA = await page.screenshot();

          await seekStudioFrame(page, 105);
          await clickStudioPlayPause(page);
          await new Promise((r) => setTimeout(r, 250));
          await clickStudioPlayPause(page);

          await seekStudioFrame(page, 45);
          const transformB = await readMathTransform();
          const shotB = await page.screenshot();

          assert.equal(transformA, transformB, 'Expected identical #fm-math-layer transform after forward/play/backward seek to frame 45');
          ctx.assert.assertBufferEqualDeterministic(shotA, shotB, 'Studio scrubber frame 45 parity');
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 'T3-P3-04',
    tier: 3,
    feature: 'F8+F9',
    name: 'Browser Studio viewport vs headless CLI fremion thumbnail and fremion render 1080p60 MP4 parity',
    timeoutMs: 420_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        fileName: 't3-p3-04-scene.js',
        repoRoot: ctx.repoRoot,
        durationInFrames: 90,
        withDelayRender: true,
      });

      const thumb60 = path.join(ctx.tempDir, 'thumb60.png');
      const outMp4 = path.join(ctx.tempDir, 't3-p3-04.mp4');

      const rThumb = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '60', '--out', thumb60], { timeoutMs: 90_000 });
      assert.equal(rThumb.code, 0, `thumbnail 60 failed:\n${rThumb.stderr}\n${rThumb.stdout}`);

      const rRender = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(rRender.code, 0, `render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        expectedDurationSec: 1.5,
        maxAvSyncDeltaSec: 0.1,
      });

      const kfDir = path.join(ctx.tempDir, 'keyframes');
      const [mp4Frame60] = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [60] }, kfDir);

      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true });
          await page.waitForSelector('#fm-math-layer', { visible: true });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.evaluate(() => document.fonts.ready);

          await seekStudioFrame(page, 60);

          const studioInfo = await page.evaluate(() => {
            const canvas = document.getElementById('fm-stage');
            const mathLayer = document.getElementById('fm-math-layer');
            return {
              width: canvas?.width,
              height: canvas?.height,
              hasKatexNode: Boolean(mathLayer?.querySelector('.katex')),
              hasBeVietnam: document.fonts.check('16px "Be Vietnam Pro"'),
              hasKatexMain: document.fonts.check('16px "KaTeX_Main"'),
            };
          });

          assert.equal(studioInfo.width, 1920);
          assert.equal(studioInfo.height, 1080);
          assert.equal(studioInfo.hasKatexNode, true);
          assert.equal(studioInfo.hasBeVietnam, true);
          assert.equal(studioInfo.hasKatexMain, true);
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }

      for (const imgPath of [thumb60, mp4Frame60]) {
        const analysis = await ctx.mediaProbe.analyzePng(imgPath);
        assert.equal(analysis.width, 1920);
        assert.equal(analysis.height, 1080);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        const contrast = analysis.computeContrast({ x: 300, y: 200, width: 1320, height: 680 });
        ctx.assert.assertWcagContrast(contrast, 4.5, path.basename(imgPath));
      }
    },
  },

  {
    id: 'T3-P3-05',
    tier: 3,
    feature: 'F2+F9',
    name: 'Headless Chrome dual-layer compositing (#fm-stage + #fm-math-layer + TimelineRuler) to FFmpeg 1080p60 MP4 and VisualAuditor Pass 1 & 2',
    timeoutMs: 480_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p3-05-scene.mjs');
      const sceneSource = `import { PALETTE, TextNode, MathExpr, HighlightBox, TimelineRuler, Axes } from ${JSON.stringify(indexUrl)};

export const id = 't3-p3-05-dual-layer-audit-mp4';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup(ctx) {
  const { stage, timeline } = ctx;
  stage.grainOpacity = 0.025;

  const heading = new TextNode({
    id: 'safe_heading',
    text: 'Độ dốc tiếp tuyến tại x₀'.normalize('NFC'),
    x: 0,
    y: -360,
    fontSize: 42,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });

  const eq = new MathExpr({
    id: 'safe_math',
    latex: "f'(x_0) = \\\\lim_{h\\\\to 0}\\\\frac{f(x_0+h)-f(x_0)}{h}",
    x: 0,
    y: -230,
    fontSize: 40,
    color: PALETTE.ink,
  });

  const highlight = new HighlightBox({
    id: 'safe_highlight',
    target: eq,
    x: 0,
    y: -230,
    width: 680,
    height: 110,
    color: PALETTE.accentAmber,
    meta: { allowOverlap: true },
  });

  const axes = new Axes({
    id: 'safe_axes',
    x: 0,
    y: 120,
    width: 680,
    height: 320,
    xRange: [-3, 3, 1],
    yRange: [-1, 5, 1],
  });
  axes.plot((x) => x * x, { stroke: PALETTE.accentSlate, strokeWidth: 2.5 });

  const ruler = new TimelineRuler({
    id: 'safe_hud_ruler',
    durationSec: 2.0,
    chapters: [{ title: 'CHƯƠNG 1: GIỚI HẠN', time: 0 }],
  });

  stage.add(heading, eq, highlight, axes);
  stage.addHud(ruler);
  timeline.sfx('chime', 0.2);
}

export default { id, width, height, fps, durationInFrames, setup };
`;
      await fs.writeFile(scenePath, sceneSource, 'utf8');

      const outMp4 = path.join(ctx.tempDir, 't3-p3-05.mp4');
      const reportPath = path.join(ctx.tempDir, 't3-p3-05-audit.json');

      const rRender = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(rRender.code, 0, `render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 2.0,
        maxAvSyncDeltaSec: 0.1,
      });

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', reportPath], { timeoutMs: 90_000 });
      assert.equal(rAudit.code, 0, `audit --mp4 failed:\n${rAudit.stderr}\n${rAudit.stdout}`);

      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected VisualAuditor passed=true, got ${JSON.stringify(report.violations)}`);
      assert.ok(Array.isArray(report.sampledFrames) && report.sampledFrames.length > 0);
      assert.equal((report.violations || []).filter((v) => v.severity === 'error').length, 0);
      assert.ok(report.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${report.metrics.minContrast}`);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60, `Expected minNegativeSpaceRatio >= 0.60, got ${report.metrics.minNegativeSpaceRatio}`);

      const kfDir = path.join(ctx.tempDir, 'keyframes');
      const keyframes = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [0, 60, 119] }, kfDir);
      assert.equal(keyframes.length, 3);
      for (const kf of keyframes) {
        const analysis = await ctx.mediaProbe.analyzePng(kf);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
      }
    },
  },
];

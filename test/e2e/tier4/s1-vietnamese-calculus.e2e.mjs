import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function buildCalculusSceneSource(ctx) {
  const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
  const clockTickPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'clock_tick.wav');

  const ch1Title = 'ĐẠO HÀM & ĐỘ DỐC TIẾP TUYẾN'.normalize('NFC');
  const ch2Title = 'TÍCH PHÂN XÁC ĐỊNH & TỔNG RIEMANN'.normalize('NFC');
  const mainTitle = 'Đạo hàm & Tích phân: Giới hạn cát tuyến hội tụ'.normalize('NFC');
  const enSubtitle = 'Fundamental Theorem of Calculus';
  const bottomCaption = 'Diện tích dưới đường cong f(x) = x² trên đoạn [0, 2]'.normalize('NFC');

  assert.equal(ch1Title, ch1Title.normalize('NFC'));
  assert.equal(ch2Title, ch2Title.normalize('NFC'));
  assert.equal(mainTitle, mainTitle.normalize('NFC'));
  assert.equal(bottomCaption, bottomCaption.normalize('NFC'));

  return `import {
  PALETTE,
  LAYOUT,
  TextNode,
  MathExpr,
  Axes,
  HighlightBox,
  TimelineRuler,
} from ${JSON.stringify(sdkUrl)};

export const id = 't4-s1-vietnamese-calculus';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 210;

export async function setup(ctx) {
  const { stage, camera, timeline, audio } = ctx;

  timeline.loadBeats(
    [
      {
        id: 'beat_deriv',
        chapter: ${JSON.stringify(ch1Title)},
        start: 0.0,
        end: 1.75,
        text: ${JSON.stringify(mainTitle)},
      },
      {
        id: 'beat_integral',
        chapter: ${JSON.stringify(ch2Title)},
        start: 1.75,
        end: 3.5,
        text: ${JSON.stringify(bottomCaption)},
      },
    ],
    [
      { id: 'ch_01', title: ${JSON.stringify(ch1Title)}, startSec: 0.0 },
      { id: 'ch_02', title: ${JSON.stringify(ch2Title)}, startSec: 1.75 },
    ],
  );

  const titleNode = new TextNode({
    id: 'calc_title_vi',
    text: ${JSON.stringify(mainTitle)},
    x: 0,
    y: -380,
    fontSize: 38,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const subtitleNode = new TextNode({
    id: 'calc_subtitle_en',
    text: ${JSON.stringify(enSubtitle)},
    x: 0,
    y: -322,
    fontSize: 22,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    tracking: 0.16,
    uppercase: true,
    opacity: 0,
  });

  const eqDerivative = new MathExpr({
    id: 'eq_derivative',
    latex: ${JSON.stringify("f'(x) = \\lim_{\\Delta x \\to 0} \\frac{f(x + \\Delta x) - f(x)}{\\Delta x}")},
    parts: {
      lim: '\\\\lim_{\\\\Delta x \\\\to 0}',
      num: 'f(x + \\\\Delta x) - f(x)',
    },
    displayMode: true,
    x: -360,
    y: -90,
    fontSize: 34,
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const eqIntegral = new MathExpr({
    id: 'eq_integral',
    latex: ${JSON.stringify('\\int_{0}^{2} x^2 \\, dx = \\left[\\frac{x^3}{3}\\right]_{0}^{2} = \\frac{8}{3} \\quad (\\text{Độ dốc tại } x=1: 2)'.normalize('NFC'))},
    displayMode: true,
    x: -360,
    y: 120,
    fontSize: 30,
    color: PALETTE.ink,
    opacity: 0,
  });

  const axes = new Axes({
    id: 'calc_axes',
    x: 340,
    y: 15,
    width: 560,
    height: 360,
    xRange: [-0.5, 2.5, 0.5],
    yRange: [-0.5, 4.5, 1],
    xLabel: 'x',
    yLabel: 'f(x)',
    axisColor: PALETTE.inkMuted,
    labelColor: PALETTE.ink,
    showGrid: true,
    opacity: 0,
  });

  const shadedArea = axes.areaUnderCurve((x) => x * x, 0, 2, {
    fill: PALETTE.accentSlateGlow,
    fillOpacity: 0.35,
  });
  const riemann = axes.riemannRects((x) => x * x, 0, 2, 8, {
    stroke: PALETTE.accentSlate,
    fill: PALETTE.accentSlateGlow,
    fillOpacity: 0.25,
  });
  const parabola = axes.plot((x) => x * x, {
    stroke: PALETTE.accentSlate,
    strokeWidth: 2.5,
  });
  const tangent = axes.tangentLine((x) => x * x, 1.0, {
    stroke: PALETTE.accentAmber,
    strokeWidth: 2.5,
    pixelLength: 200,
  });

  const limHighlight = new HighlightBox({
    id: 'hl_limit_token',
    target: eqDerivative,
    partId: 'lim',
    x: -410,
    y: -90,
    width: 140,
    height: 70,
    color: PALETTE.accentAmber,
    strokeColor: PALETTE.accentAmber,
    strokeWidth: 1.5,
    opacity: 0,
    meta: { allowOverlap: true },
  });

  const captionNode = new TextNode({
    id: 'calc_caption_vi',
    text: ${JSON.stringify(bottomCaption)},
    x: 0,
    y: 315,
    fontSize: 24,
    fontFamily: 'sans',
    color: PALETTE.ink,
    opacity: 0,
  });

  const ruler = new TimelineRuler({
    id: 'calc_ruler',
    timeline,
    duration: durationInFrames / fps,
    chapters: timeline.chapters,
  });

  stage.add(
    titleNode,
    subtitleNode,
    eqDerivative,
    eqIntegral,
    axes,
    limHighlight,
    captionNode,
  );
  stage.addHud(ruler);

  shadedArea.opacity = 0;
  riemann.opacity = 0;
  parabola.drawProgress = 0;
  tangent.drawProgress = 0;

  timeline.to(titleNode, { opacity: 1 }, { at: 0.0, duration: 0.45, ease: 'expo.out' });
  timeline.to(subtitleNode, { opacity: 1 }, { at: 0.15, duration: 0.45, ease: 'expo.out' });
  timeline.to(eqDerivative, { opacity: 1 }, { at: 0.25, duration: 0.55, ease: 'power3.inOut' });
  timeline.to(axes, { opacity: 1 }, { at: 0.35, duration: 0.45, ease: 'expo.out' });
  timeline.to(parabola, { drawProgress: 1 }, { at: 0.5, duration: 0.9, ease: 'power2.inOut' });
  timeline.to(tangent, { drawProgress: 1 }, { at: 0.9, duration: 0.65, ease: 'power3.inOut' });
  timeline.to(limHighlight, { opacity: 1 }, { at: 1.0, duration: 0.4, ease: 'expo.out' });
  timeline.to(camera, { zoom: 1.08, y: -10 }, { at: 1.1, duration: 1.6, ease: 'power3.inOut' });
  timeline.to(eqIntegral, { opacity: 1 }, { at: 1.75, duration: 0.6, ease: 'power3.inOut' });
  timeline.to(riemann, { opacity: 1 }, { at: 1.85, duration: 0.5, ease: 'power2.out' });
  timeline.to(shadedArea, { opacity: 1 }, { at: 2.1, duration: 0.55, ease: 'power2.out' });
  timeline.to(captionNode, { opacity: 1 }, { at: 2.0, duration: 0.5, ease: 'expo.out' });

  const addSfx = (cue, time) => {
    if (audio && typeof audio.addSfx === 'function') {
      audio.addSfx(typeof cue === 'string' ? { preset: cue, time, volume: 0.7 } : { ...cue, time });
    } else if (timeline && typeof timeline.sfx === 'function') {
      timeline.sfx(cue, time);
    }
  };

  addSfx('whoosh', 0.1);
  addSfx('pen', 0.8);
  addSfx({ preset: 'sample', sampleId: ${JSON.stringify(clockTickPath)}, volume: 0.7 }, 1.4);
  addSfx('chime', 2.0);
}

export function evaluate(frame) {
  return { frame };
}

export default {
  id,
  width,
  height,
  fps,
  durationInFrames,
  setup,
  evaluate,
};
`;
}

export const tests = [
  {
    id: 'T4-S1-vietnamese-calculus',
    tier: 4,
    feature: 'F1,F2,F3,F4,F5,F9',
    name: 'Vietnamese Calculus Derivative/Integral Explainer (KaTeX + Plot2D + Camera + Foley -> 1080p60 MP4)',
    timeoutMs: 540_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const scenePath = path.join(ctx.tempDir, 'scene.js');
      const preAuditPath = path.join(ctx.tempDir, 'pre-audit.json');
      const postAuditPath = path.join(ctx.tempDir, 'post-audit.json');
      const mp4Path = path.join(ctx.tempDir, 'calculus.mp4');
      const kfDir = path.join(ctx.tempDir, 'keyframes');
      const thumbAPath = path.join(ctx.tempDir, 'thumb-a.png');
      const thumbBPath = path.join(ctx.tempDir, 'thumb-b.png');

      await fs.writeFile(scenePath, buildCalculusSceneSource(ctx), 'utf8');

      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(preAuditRes.code, 0, `s1 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);

      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s1 pre-audit report failed: ${JSON.stringify(preAudit.violations)}`);
      assert.equal(
        preAudit.violations.filter((v) => v.severity === 'error').length,
        0,
        `s1 pre-audit error violations: ${JSON.stringify(preAudit.violations)}`,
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

      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', mp4Path, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 420_000 },
      );
      assert.equal(renderRes.code, 0, `s1 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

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
        expectedDurationSec: 3.5,
        durationToleranceSec: 0.25,
        maxAvSyncDeltaSec: 0.1,
      });

      const postAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--mp4', mp4Path, '--out', postAuditPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(postAuditRes.code, 0, `s1 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s1 post-audit failed: ${JSON.stringify(postAudit.violations)}`);

      const kfPaths = await ctx.mediaProbe.extractKeyframes(
        mp4Path,
        { frames: [15, 100, 190] },
        kfDir,
      );
      assert.equal(kfPaths.length, 3);

      const analyses = [];
      for (const kfPath of kfPaths) {
        const analysis = await ctx.mediaProbe.analyzePng(kfPath);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        analyses.push(analysis);
      }

      const bgBox = { x: 16, y: 16, width: 48, height: 48 };
      const titleBox = { x: 420, y: 110, width: 1080, height: 110 };
      const eqBox = { x: 240, y: 360, width: 640, height: 320 };
      ctx.assert.assertWcagContrast(
        analyses[2].computeContrast(titleBox, bgBox),
        4.5,
        's1-title-contrast',
      );
      ctx.assert.assertWcagContrast(
        analyses[2].computeContrast(eqBox, bgBox),
        4.5,
        's1-math-contrast',
      );
      assert.notEqual(
        Buffer.compare(analyses[0].rgbaBuffer, analyses[2].rgbaBuffer),
        0,
        'Expected s1 rendered animation frames 15 and 190 to differ',
      );

      const tA = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '100', '--out', thumbAPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(tA.code, 0, `s1 thumbnail A failed:\n${tA.stderr}`);
      const tB = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '100', '--out', thumbBPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(tB.code, 0, `s1 thumbnail B failed:\n${tB.stderr}`);

      const [bufA, bufB] = await Promise.all([
        fs.readFile(thumbAPath),
        fs.readFile(thumbBPath),
      ]);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 's1-frame-100');
    },
  },
];

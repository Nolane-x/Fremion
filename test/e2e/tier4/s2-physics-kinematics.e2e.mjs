import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function buildPhysicsSceneSource(ctx) {
  const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
  const impactHeavyPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'impact_heavy.wav');
  const whooshAirPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'whoosh_air.mp3');

  const titleVi = 'Chuyển động điều hòa tắt dần & Phương trình vi phân'.normalize('NFC');
  const subtitleVi = 'Biên độ tắt dần theo hàm mũ dưới tác dụng lực cản'.normalize('NFC');
  const labelEn = 'Damped Harmonic Oscillator & Phase Space';

  assert.equal(titleVi, titleVi.normalize('NFC'));
  assert.equal(subtitleVi, subtitleVi.normalize('NFC'));

  return `import {
  PALETTE,
  LAYOUT,
  TextNode,
  MathExpr,
  Axes,
  Iso3D,
  VectorPath,
  signal,
  computed,
  squashStretch,
  arcMove,
  smearTrail,
  followThrough,
  hitStop,
} from ${JSON.stringify(sdkUrl)};

export const id = 't4-s2-physics-kinematics';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 210;

export async function setup(ctx) {
  const { stage, camera, timeline, audio } = ctx;

  const tSig = signal(0);
  const dispSig = computed(() => 180 * Math.exp(-0.45 * tSig.value) * Math.cos(5 * tSig.value));

  const titleNode = new TextNode({
    id: 'phys_title_vi',
    text: ${JSON.stringify(titleVi)},
    x: 0,
    y: -380,
    fontSize: 36,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const subtitleNode = new TextNode({
    id: 'phys_subtitle_vi',
    text: ${JSON.stringify(subtitleVi)},
    x: 0,
    y: -325,
    fontSize: 22,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    opacity: 0,
  });

  const labelEnNode = new TextNode({
    id: 'phys_label_en',
    text: ${JSON.stringify(labelEn)},
    x: -360,
    y: -255,
    fontSize: 18,
    fontFamily: 'sans',
    tracking: 0.16,
    uppercase: true,
    color: PALETTE.inkMuted,
    opacity: 0,
  });

  const eqOscillator = new MathExpr({
    id: 'eq_damped_ode',
    latex: ${JSON.stringify('m\\ddot{x} + c\\dot{x} + kx = 0 \\implies x(t) = A e^{-\\zeta\\omega_0 t}\\cos(\\omega_d t)')},
    displayMode: true,
    x: 0,
    y: -200,
    fontSize: 30,
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const phaseBox = new Iso3D({
    id: 'iso_phase_frame',
    x: -420,
    y: 90,
    width: 360,
    height: 300,
    stroke: PALETTE.inkPure,
    rimColor: PALETTE.inkDim,
    sliceColor: PALETTE.accentSlate,
    opacity: 0,
    meta: { allowOverlap: true },
  });

  const massNode = VectorPath.rect(-24, -24, 48, 48, {
    id: 'osc_mass',
    x: -420,
    y: 90,
    stroke: PALETTE.accentAmber,
    fill: PALETTE.accentAmberGlow,
    strokeWidth: 2,
    opacity: 0,
  });

  const velocityTag = new TextNode({
    id: 'velocity_tag',
    text: 'v(t)',
    x: -420,
    y: 165,
    fontSize: 20,
    fontFamily: 'mono',
    color: PALETTE.accentSlate,
    opacity: 0,
  });

  const axes = new Axes({
    id: 'phys_axes',
    x: 340,
    y: 90,
    width: 600,
    height: 340,
    xRange: [0, 3.5, 0.5],
    yRange: [-1.2, 1.2, 0.4],
    xLabel: 't (s)',
    yLabel: 'x(t)',
    axisColor: PALETTE.inkMuted,
    labelColor: PALETTE.ink,
    showGrid: true,
    opacity: 0,
  });

  const oscCurve = axes.plot((t) => Math.exp(-0.45 * t) * Math.cos(5 * t), {
    stroke: PALETTE.accentSlate,
    strokeWidth: 2.5,
  });
  const envUpper = axes.plot((t) => Math.exp(-0.45 * t), {
    stroke: PALETTE.inkMuted,
    strokeWidth: 1.5,
    lineDash: [6, 6],
  });
  const envLower = axes.plot((t) => -Math.exp(-0.45 * t), {
    stroke: PALETTE.inkMuted,
    strokeWidth: 1.5,
    lineDash: [6, 6],
  });

  stage.add(
    titleNode,
    subtitleNode,
    labelEnNode,
    eqOscillator,
    phaseBox,
    massNode,
    velocityTag,
    axes,
  );

  oscCurve.drawProgress = 0;
  envUpper.drawProgress = 0;
  envLower.drawProgress = 0;

  timeline.to(titleNode, { opacity: 1 }, { at: 0.0, duration: 0.4, ease: 'expo.out' });
  timeline.to(subtitleNode, { opacity: 1 }, { at: 0.1, duration: 0.4, ease: 'expo.out' });
  timeline.to(labelEnNode, { opacity: 1 }, { at: 0.15, duration: 0.4, ease: 'expo.out' });
  timeline.to(eqOscillator, { opacity: 1 }, { at: 0.25, duration: 0.55, ease: 'power3.inOut' });
  timeline.to(phaseBox, { opacity: 1 }, { at: 0.3, duration: 0.45, ease: 'expo.out' });
  timeline.to(axes, { opacity: 1 }, { at: 0.35, duration: 0.45, ease: 'expo.out' });
  timeline.to(massNode, { opacity: 1 }, { at: 0.35, duration: 0.3, ease: 'expo.out' });
  timeline.to(velocityTag, { opacity: 1 }, { at: 0.45, duration: 0.3, ease: 'expo.out' });

  arcMove(timeline, massNode, { x: -500, y: 150 }, { x: -420, y: 90 }, 55, {
    at: 0.35,
    duration: 0.5,
    ease: 'power2.out',
  });

  timeline.to(oscCurve, { drawProgress: 1 }, { at: 0.5, duration: 2.2, ease: 'linear' });
  timeline.to(envUpper, { drawProgress: 1 }, { at: 0.5, duration: 1.8, ease: 'linear' });
  timeline.to(envLower, { drawProgress: 1 }, { at: 0.5, duration: 1.8, ease: 'linear' });

  timeline.action(
    (progress) => {
      tSig.value = progress * 2.4;
      const dx = dispSig.value;
      massNode.y = 90 - dx * 0.45;
      const stretch = 1 + Math.min(0.28, Math.abs(dx) / 600);
      squashStretch(massNode, stretch);
      smearTrail(massNode, { vx: 0, vy: dx * 0.25 });
      followThrough(velocityTag, massNode, { offsetX: 0, offsetY: 70 });
    },
    { at: 0.9, duration: 2.4, ease: 'linear', persist: true },
  );

  hitStop(timeline, 2, { at: 1.0 });
  timeline.impact(camera, { at: 1.0, trauma: 0.45, duration: 0.35, sfx: false });

  const addSfx = (cue, time) => {
    if (audio && typeof audio.addSfx === 'function') {
      audio.addSfx(typeof cue === 'string' ? { preset: cue, time, volume: 0.7 } : { ...cue, time });
    } else if (timeline && typeof timeline.sfx === 'function') {
      timeline.sfx(cue, time);
    }
  };

  addSfx('subDrop', 0.1);
  addSfx({ preset: 'sample', sampleId: ${JSON.stringify(whooshAirPath)}, volume: 0.7 }, 0.25);
  addSfx('whoosh', 0.35);
  addSfx('tick', 0.65);
  addSfx({ preset: 'sample', sampleId: ${JSON.stringify(impactHeavyPath)}, volume: 0.8 }, 1.0);
  addSfx('impact', 1.02);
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
    id: 'T4-S2-physics-kinematics',
    tier: 4,
    feature: 'F1,F2,F4,F5,F9',
    name: 'Physics Kinematics & Damped Harmonic Motion (Iso3D/Plot2D + Alan Becker FX -> 1080p60 MP4)',
    timeoutMs: 540_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const scenePath = path.join(ctx.tempDir, 'scene.js');
      const preAuditPath = path.join(ctx.tempDir, 'pre-audit.json');
      const postAuditPath = path.join(ctx.tempDir, 'post-audit.json');
      const mp4Path = path.join(ctx.tempDir, 'physics.mp4');
      const kfDir = path.join(ctx.tempDir, 'keyframes');
      const thumbAPath = path.join(ctx.tempDir, 'thumb-a.png');
      const thumbBPath = path.join(ctx.tempDir, 'thumb-b.png');

      await fs.writeFile(scenePath, buildPhysicsSceneSource(ctx), 'utf8');

      const preAuditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', preAuditPath],
        { timeoutMs: 90_000 },
      );
      assert.equal(preAuditRes.code, 0, `s2 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s2 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);
      assert.equal(
        preAudit.violations.filter((v) => v.severity === 'error').length,
        0,
        `s2 pre-audit error violations: ${JSON.stringify(preAudit.violations)}`,
      );

      const renderRes = await ctx.cli.runFremion(
        ['render', scenePath, '--out', mp4Path, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 420_000 },
      );
      assert.equal(renderRes.code, 0, `s2 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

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
      assert.equal(postAuditRes.code, 0, `s2 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s2 post-audit failed: ${JSON.stringify(postAudit.violations)}`);

      const kfPaths = await ctx.mediaProbe.extractKeyframes(
        mp4Path,
        { frames: [20, 60, 120, 190] },
        kfDir,
      );
      assert.equal(kfPaths.length, 4);

      const analyses = [];
      for (const kfPath of kfPaths) {
        const analysis = await ctx.mediaProbe.analyzePng(kfPath);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        analyses.push(analysis);
      }

      const bgBox = { x: 16, y: 16, width: 48, height: 48 };
      const titleBox = { x: 400, y: 110, width: 1120, height: 110 };
      const eqBox = { x: 420, y: 280, width: 1080, height: 120 };
      const plotBox = { x: 960, y: 440, width: 640, height: 380 };
      const isoBox = { x: 340, y: 440, width: 400, height: 340 };

      ctx.assert.assertWcagContrast(
        analyses[3].computeContrast(titleBox, bgBox),
        4.5,
        's2-title-contrast',
      );
      ctx.assert.assertWcagContrast(
        analyses[3].computeContrast(eqBox, bgBox),
        4.5,
        's2-equation-contrast',
      );
      ctx.assert.assertWcagContrast(
        analyses[3].computeContrast(plotBox, bgBox),
        3.0,
        's2-plot-contrast',
      );
      ctx.assert.assertWcagContrast(
        analyses[3].computeContrast(isoBox, bgBox),
        3.0,
        's2-iso3d-contrast',
      );

      assert.notEqual(
        Buffer.compare(analyses[0].rgbaBuffer, analyses[1].rgbaBuffer),
        0,
        'Expected frames 20 and 60 to differ',
      );
      assert.notEqual(
        Buffer.compare(analyses[1].rgbaBuffer, analyses[2].rgbaBuffer),
        0,
        'Expected frames 60 and 120 to differ',
      );

      const tA = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '60', '--out', thumbAPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(tA.code, 0, `s2 thumbnail A failed:\n${tA.stderr}`);
      const tB = await ctx.cli.runFremion(
        ['thumbnail', scenePath, '--frame', '60', '--out', thumbBPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(tB.code, 0, `s2 thumbnail B failed:\n${tB.stderr}`);

      const [bufA, bufB] = await Promise.all([
        fs.readFile(thumbAPath),
        fs.readFile(thumbBPath),
      ]);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 's2-frame-60');
    },
  },
];

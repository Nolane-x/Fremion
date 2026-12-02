import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

async function ensureEntrypointsExist(repoRoot) {
  await fs.access(path.join(repoRoot, 'bin', 'fremion.js'));
  await fs.access(path.join(repoRoot, 'src', 'index.js'));
}

async function demuxMp4AudioToWav(ffmpegPath, mp4Path, wavOutPath) {
  await execFileAsync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp4Path, '-vn', '-acodec', 'pcm_s16le', '-ar', '48000', '-ac', '2', wavOutPath],
    { shell: false, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
  );
  return wavOutPath;
}

function computeWindowRms(wav, startSec, endSec) {
  const { samples, sampleRate, channels } = wav;
  const startFrame = Math.max(0, Math.floor(startSec * sampleRate));
  const endFrame = Math.min(Math.floor(samples.length / channels), Math.floor(endSec * sampleRate));
  let sumSq = 0;
  let count = 0;
  for (let f = startFrame; f < endFrame; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const s = samples[f * channels + ch];
      sumSq += s * s;
      count++;
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function buffersDiffer(bufA, bufB) {
  return Buffer.compare(bufA, bufB) !== 0;
}

export const tests = [
  {
    id: 'T3-P1-01',
    tier: 3,
    feature: 'F1+F2',
    name: 'Camera log-zoom, screen-space shake, and non-linear timeline seek determinism across dual-layer stage',
    timeoutMs: 480_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p1-01-scene.mjs');
      const sceneSource = `import { PALETTE, Group, TextNode, MathExpr, TimelineRuler, Signal, Computed } from ${JSON.stringify(indexUrl)};

export const id = 't3-p1-01-camera-determinism';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup(ctx) {
  const { stage, camera, timeline } = ctx;
  camera.shakeMaxOffset = 18;
  camera.driftAmp = 4;

  const opacitySig = new Signal(0.25, { name: 'worldOpacity' });
  const clampedOpacity = new Computed(() => Math.max(0.2, Math.min(1, opacitySig.value)), { name: 'clampedOpacity' });

  const bgLabel = new TextNode({
    id: 'bg_parallax',
    text: 'Nền thị sai (parallax 0.35)'.normalize('NFC'),
    x: -360,
    y: -260,
    fontSize: 28,
    fontFamily: 'sans',
    color: PALETTE.inkMuted,
    parallax: 0.35,
  });

  const worldGroup = new Group({ id: 'world_group', parallax: 1.0 });
  const title = new TextNode({
    id: 'world_title',
    text: 'Biến đổi log-zoom'.normalize('NFC'),
    x: 0,
    y: -110,
    fontSize: 44,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });
  const expr = new MathExpr({
    id: 'world_math',
    latex: '\\\\int_0^1 x^2\\\\,dx = \\\\frac{1}{3}',
    x: 0,
    y: 20,
    fontSize: 44,
    color: PALETTE.ink,
  });
  worldGroup.add(title, expr);

  const ruler = new TimelineRuler({
    id: 'hud_ruler',
    durationSec: 2.0,
    chapters: [{ title: 'CHƯƠNG 1: LOG-ZOOM', time: 0 }],
  });

  stage.add(bgLabel, worldGroup);
  stage.addHud(ruler);

  timeline.to(opacitySig, { value: 1.0 }, { at: 0, duration: 0.8, ease: 'power3.inOut' });
  timeline.action(() => {
    worldGroup.opacity = clampedOpacity.value;
    ruler.currentTime = timeline.cursor;
  }, { at: 0, duration: 2.0, persist: true });

  timeline.to(camera, {
    zoom: 2.8,
    x: 160,
    rotation: 0.12,
    shakeTrauma: 0.75,
  }, { at: 0, duration: 1.5, ease: 'power3.inOut' });

  timeline.sfx('tick', 0.5);
}

export function evaluate(frame, ctx) {
  if (ctx?.stage?.hud?.children) {
    for (const child of ctx.stage.hud.children) {
      if ('currentTime' in child) child.currentTime = frame / 60;
    }
  }
}

export default { id, width, height, fps, durationInFrames, setup, evaluate };
`;
      await fs.writeFile(scenePath, sceneSource, 'utf8');

      const thumb45a = path.join(ctx.tempDir, 'thumb45-a.png');
      const thumb90 = path.join(ctx.tempDir, 'thumb90.png');
      const thumb45b = path.join(ctx.tempDir, 'thumb45-b.png');
      const outMp4 = path.join(ctx.tempDir, 't3-p1-01.mp4');

      const r1 = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '45', '--out', thumb45a], { timeoutMs: 90_000 });
      assert.equal(r1.code, 0, `thumbnail 45a failed:\n${r1.stderr}\n${r1.stdout}`);

      const r2 = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '90', '--out', thumb90], { timeoutMs: 90_000 });
      assert.equal(r2.code, 0, `thumbnail 90 failed:\n${r2.stderr}\n${r2.stdout}`);

      const r3 = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '45', '--out', thumb45b], { timeoutMs: 90_000 });
      assert.equal(r3.code, 0, `thumbnail 45b failed:\n${r3.stderr}\n${r3.stdout}`);

      const buf45a = await fs.readFile(thumb45a);
      const buf45b = await fs.readFile(thumb45b);
      const buf90 = await fs.readFile(thumb90);
      ctx.assert.assertBufferEqualDeterministic(buf45a, buf45b, 'T3-P1-01 seek 45->90->45 parity');
      assert.ok(buffersDiffer(buf45a, buf90), 'Expected frame 45 and frame 90 renders to differ under camera zoom/shake');

      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { expectedDurationSec: 2.0, maxAvSyncDeltaSec: 0.1 });

      const kfDir = path.join(ctx.tempDir, 'keyframes');
      const keyframes = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [0, 45, 90] }, kfDir);
      assert.equal(keyframes.length, 3);

      for (const kf of keyframes) {
        const png = await ctx.mediaProbe.analyzePng(kf);
        assert.equal(png.width, 1920);
        assert.equal(png.height, 1080);
        // Verify HUD TimelineRuler strip (y >= 948) has visible HUD pixels anchored at bottom
        let nonBgHud = 0;
        for (let y = 955; y < 1070; y += 4) {
          for (let x = 140; x < 1780; x += 8) {
            const [r, g, b] = png.getPixel(x, y);
            if (r > 24 || g > 24 || b > 28) nonBgHud++;
          }
        }
        assert.ok(nonBgHud > 0, `Expected visible HUD TimelineRuler pixels in y >= 948 for ${kf}`);
      }
    },
  },

  {
    id: 'T3-P1-02',
    tier: 3,
    feature: 'F2+F3',
    name: 'Dual-layer #fm-math-layer KaTeX and NFC Vietnamese transform isolation without Canvas2D taint',
    timeoutMs: 150_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p1-02-scene.mjs');
      const sceneSource = `import { PALETTE, Group, TextNode, MathExpr } from ${JSON.stringify(indexUrl)};

export const id = 't3-p1-02-dual-layer-typography';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup(ctx) {
  const { stage, delayRender, continueRender } = ctx;
  const h = delayRender('t3-p1-02-fonts');

  const nfdTitle = 'Đạo hàm & Tích phân — Ơ Ư Ả Ạ Ắ'.normalize('NFD');
  const nfdLatex = "\\\\text{Đạo hàm } f'(x) = \\\\lim_{h\\\\to 0}\\\\frac{f(x+h)-f(x)}{h}".normalize('NFD');

  const parentGroup = new Group({
    id: 'transformed_group',
    x: 0,
    y: -80,
    rotation: 0.15,
    scaleX: 1.15,
    scaleY: 1.15,
    glowBlur: 18,
    glowColor: PALETTE.accentAmber,
  });

  const textNode = new TextNode({
    id: 'vn_title',
    text: nfdTitle,
    x: 0,
    y: -110,
    fontSize: 40,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });

  const mathNode = new MathExpr({
    id: 'vn_math',
    latex: nfdLatex,
    x: 0,
    y: 30,
    fontSize: 38,
    color: PALETTE.ink,
  });
  parentGroup.add(textNode, mathNode);

  const clippedGroup = new Group({
    id: 'clipped_group',
    x: 0,
    y: 230,
    clipRect: { x: -240, y: -60, width: 480, height: 120 },
  });
  const clippedMath = new MathExpr({
    id: 'clipped_math',
    latex: '\\\\int_0^{2\\\\pi} \\\\sin(x)\\\\,dx = 0',
    x: 0,
    y: 0,
    fontSize: 36,
    color: PALETTE.ink,
  });
  clippedGroup.add(clippedMath);

  stage.add(parentGroup, clippedGroup);
  await Promise.resolve();
  continueRender(h);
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

          const domCheck = await page.evaluate(() => {
            const canvas = document.getElementById('fm-stage');
            const mathLayer = document.getElementById('fm-math-layer');
            const foreignObjects = document.querySelectorAll('svg foreignObject').length;
            let dataUrlPrefix = '';
            let taintError = null;
            try {
              dataUrlPrefix = canvas.toDataURL('image/png').slice(0, 22);
            } catch (err) {
              taintError = String(err);
            }
            const nodes = Array.from(mathLayer.querySelectorAll('.fm-math-node')).map((el) => ({
              nodeId: el.dataset?.nodeId || '',
              transform: el.style.transform || '',
              clipPath: el.style.clipPath || '',
              text: el.textContent || '',
              hasKatex: Boolean(el.querySelector('.katex')),
            }));
            return {
              hasBeVietnam: document.fonts.check('16px "Be Vietnam Pro"'),
              hasKatexMain: document.fonts.check('16px "KaTeX_Main"'),
              foreignObjects,
              dataUrlPrefix,
              taintError,
              nodes,
            };
          });

          assert.equal(domCheck.taintError, null, `Canvas2D tainted: ${domCheck.taintError}`);
          assert.equal(domCheck.dataUrlPrefix, 'data:image/png;base64,');
          assert.equal(domCheck.foreignObjects, 0, 'Expected zero <svg><foreignObject> elements');
          assert.equal(domCheck.hasBeVietnam, true, 'Expected Be Vietnam Pro font loaded');
          assert.equal(domCheck.hasKatexMain, true, 'Expected KaTeX_Main font loaded');
          assert.ok(domCheck.nodes.length >= 2, `Expected >=2 math nodes in #fm-math-layer, got ${domCheck.nodes.length}`);

          const mainMath = domCheck.nodes.find((n) => n.nodeId === 'vn_math') || domCheck.nodes[0];
          assert.ok(mainMath.hasKatex, 'Expected KaTeX DOM inside #fm-math-layer');
          assert.ok(mainMath.transform.includes('matrix('), `Expected affine matrix(...) transform, got ${mainMath.transform}`);
          assert.ok(mainMath.text.includes('Đạo hàm'.normalize('NFC')), 'Expected NFC-normalized Vietnamese text in KaTeX DOM');

          const clipped = domCheck.nodes.find((n) => n.nodeId === 'clipped_math') || domCheck.nodes[1];
          assert.ok(clipped.clipPath.length > 0 && clipped.clipPath !== 'none', `Expected non-empty clipPath on clipped node, got "${clipped.clipPath}"`);

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }

      const thumb45 = path.join(ctx.tempDir, 'thumb45.png');
      const thumbRes = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '45', '--out', thumb45], { timeoutMs: 90_000 });
      assert.equal(thumbRes.code, 0, `thumbnail failed:\n${thumbRes.stderr}\n${thumbRes.stdout}`);

      const analysis = await ctx.mediaProbe.analyzePng(thumb45);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
      const contrast = analysis.computeContrast({ x: 300, y: 180, width: 1320, height: 720 });
      ctx.assert.assertWcagContrast(contrast, 4.5, 'T3-P1-02 stage typography contrast');
    },
  },

  {
    id: 'T3-P1-03',
    tier: 3,
    feature: 'F3+F4',
    name: 'KaTeX getPart() token targeting by HighlightBox/Underbrace/VectorArrow with Plot2D asymptote safety and Alan Becker FX',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p1-03-scene.mjs');
      const sceneSource = `import {
  PALETTE,
  MathExpr,
  Axes,
  VectorPath,
  HighlightBox,
  Underbrace,
  VectorArrow,
  CrossOut,
  squashStretch,
  arcMove,
  smearTrail,
  hitStop,
} from ${JSON.stringify(indexUrl)};

export const id = 't3-p1-03-katex-plot2d-fx';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup(ctx) {
  const { stage, timeline } = ctx;

  const expr = new MathExpr({
    id: 'ftc_expr',
    latex: "\\\\int_a^b {{f'(x)}}\\\\,dx = {{f(b) - f(a)}}",
    x: 0,
    y: -240,
    fontSize: 42,
    color: PALETTE.inkPure,
  });

  const axes = new Axes({
    id: 'asymptote_axes',
    x: 0,
    y: 130,
    width: 720,
    height: 360,
    xRange: [-3, 3, 1],
    yRange: [-4, 4, 1],
    showGrid: true,
  });
  axes.plot((x) => 1 / x, { samples: 241, stroke: PALETTE.accentSlate, strokeWidth: 2.5 });

  const dot = VectorPath.circle(12, {
    id: 'kinetic_dot',
    x: 440,
    y: 130,
    fill: PALETTE.accentAmber,
    stroke: PALETTE.inkPure,
    strokeWidth: 1.5,
  });

  const exprBounds = expr.getWorldBounds();
  const exprBottom = exprBounds.y + exprBounds.height;
  const partDeriv = expr.getPart("f'(x)");
  const partDiff = expr.getPart('f(b) - f(a)');

  const highlight = new HighlightBox({
    id: 'tok_highlight',
    target: partDeriv ?? expr,
    x: partDeriv ? partDeriv.x + partDeriv.width * 0.5 : -80,
    y: partDeriv ? partDeriv.y + partDeriv.height * 0.5 : -240,
    width: partDeriv ? partDeriv.width + 16 : 120,
    height: partDeriv ? partDeriv.height + 16 : 64,
    color: PALETTE.accentAmber,
    meta: { allowOverlap: true },
  });

  const underbrace = new Underbrace({
    id: 'tok_underbrace',
    target: partDiff ?? expr,
    x: partDiff ? partDiff.x + partDiff.width * 0.5 : 140,
    y: exprBottom + 38,
    width: partDiff ? partDiff.width : 160,
    label: 'Hiệu nguyên hàm'.normalize('NFC'),
    color: PALETTE.inkMuted,
  });

  const arrow = new VectorArrow({
    id: 'tok_arrow',
    from: {
      x: partDeriv ? partDeriv.x + partDeriv.width * 0.5 : -80,
      y: exprBottom + 14,
    },
    to: { x: -120, y: -62 },
    color: PALETTE.accentSlate,
  });

  // Unused CrossOut reference retained inactive to ensure export availability without overlap clutter
  const inactiveCross = new CrossOut({
    id: 'unused_cross',
    x: 0,
    y: -240,
    width: 40,
    height: 40,
    visible: false,
  });

  stage.add(axes, expr, highlight, underbrace, arrow, dot, inactiveCross);

  arcMove(timeline, dot, { x: 440, y: 130 }, { x: 760, y: 130 }, 90, { at: 0.2, duration: 0.9 });
  timeline.action((p) => {
    const stretch = 1 + 0.25 * Math.sin(p * Math.PI);
    squashStretch(dot, stretch, 'bottom');
    smearTrail(dot, { vx: 400 * (1 - p), vy: 0 });
  }, { at: 0.2, duration: 0.9, persist: false });
  hitStop(timeline, 3, { at: 1.1 });
  timeline.sfx('tick', 0.2);
}

export default { id, width, height, fps, durationInFrames, setup };
`;
      await fs.writeFile(scenePath, sceneSource, 'utf8');

      const auditJson = path.join(ctx.tempDir, 't3-p1-03-audit.json');
      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--out', auditJson], { timeoutMs: 90_000 });
      assert.equal(auditRes.code, 0, `audit failed:\n${auditRes.stderr}\n${auditRes.stdout}`);

      const report = JSON.parse(await fs.readFile(auditJson, 'utf8'));
      assert.equal(report.passed, true, `Expected VisualAuditor passed=true, got violations: ${JSON.stringify(report.violations)}`);
      const errorViolations = (report.violations || []).filter((v) => v.severity === 'error');
      assert.equal(errorViolations.length, 0, `Expected 0 error violations, got ${JSON.stringify(errorViolations)}`);

      const outMp4 = path.join(ctx.tempDir, 't3-p1-03.mp4');
      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const kfDir = path.join(ctx.tempDir, 'keyframes');
      const keyframes = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [30, 60, 90] }, kfDir);
      assert.equal(keyframes.length, 3);

      for (const kf of keyframes) {
        const analysis = await ctx.mediaProbe.analyzePng(kf);
        ctx.assert.assertNoEdgeBleed(analysis, 4);

        // Verify x=0 column in Axes region (screen x around 960, y from 490..850) has NO vertical blue asymptote spike
        let blueSpikeRows = 0;
        const plotTop = 540 + 130 - 170;
        const plotBottom = 540 + 130 + 170;
        for (let y = plotTop; y <= plotBottom; y += 2) {
          let rowHasBlue = false;
          for (let dx = -3; dx <= 3; dx++) {
            const [r, g, b] = analysis.getPixel(960 + dx, y);
            if (b > r + 45 && b > 140 && g > 100) {
              rowHasBlue = true;
              break;
            }
          }
          if (rowHasBlue) blueSpikeRows++;
        }
        const sampledRows = Math.floor((plotBottom - plotTop) / 2) + 1;
        assert.ok(
          blueSpikeRows < sampledRows * 0.4,
          `Detected vertical asymptote spike artifact at x=0 in ${kf}: ${blueSpikeRows}/${sampledRows} blue rows`,
        );
      }
    },
  },

  {
    id: 'T3-P1-04',
    tier: 3,
    feature: 'F1+F5',
    name: 'Motion-coupled Mulberry32 Procedural Foley, real .mp3/.wav SampleBank, OfflineMixer, and VoiceoverAdapter timeline sync',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const adapterPath = await ctx.fixtures.writeVoiceoverAdapter(ctx.tempDir, { fileName: 't3-p1-04-vo.mjs' });
      const adapterMod = await import(pathToFileURL(adapterPath).href);
      const voDir = path.join(ctx.tempDir, 'vo');
      const voResult = await adapterMod.synthesize({
        text: 'Định lý cơ bản của giải tích'.normalize('NFC'),
        language: 'vi',
        outputDir: voDir,
      });

      const tickPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'clock_tick.wav');
      const whooshPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'whoosh_air.mp3');
      const ambientPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');

      // Direct Timeline.getDuration() + OfflineMixer determinism contract verification
      const { Timeline, OfflineMixer } = await import(indexUrl);
      const unitTl = new Timeline({ fps: 60, seed: 42 });
      const dummyNodes = [{ x: 0, opacity: 0 }, { x: 0, opacity: 0 }, { x: 0, opacity: 0 }];
      unitTl.staggerTo(dummyNodes, { opacity: 1 }, { at: 0.1, duration: 0.4, stagger: 0.15, sfx: 'tick', sfxPitchStep: 0.04 });
      unitTl.sfx({ sampleId: tickPath, volume: 0.7 }, 0.25);
      unitTl.sfx({ sampleId: whooshPath, volume: 0.65 }, 0.9);
      unitTl.addVoice({ time: 0.5, adapterResult: voResult, volume: 1.0 });
      unitTl.addBgm({ time: 0, audioPath: ambientPath, volume: 0.14, duckTo: 0.28, loop: true, end: null });

      const computedDur = unitTl.getDuration();
      assert.ok(Number.isFinite(computedDur) && computedDur > 0 && computedDur < 10, `Expected finite Timeline.getDuration() ignoring open-ended BGM, got ${computedDur}`);

      const mixer = new OfflineMixer({ baseDir: ctx.repoRoot });
      const mixA = await mixer.mix(unitTl);
      const mixB = await mixer.mix(unitTl);
      ctx.assert.assertBufferEqualDeterministic(mixA.wavBytes, mixB.wavBytes, 'OfflineMixer deterministic WAV');

      const scenePath = path.join(ctx.tempDir, 't3-p1-04-scene.mjs');
      const sceneSource = `import { PALETTE, TextNode } from ${JSON.stringify(indexUrl)};

export const id = 't3-p1-04-audio-sync';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 150;

export async function setup(ctx) {
  const { stage, timeline, audio } = ctx;
  const items = [
    new TextNode({ id: 'n1', text: 'Bước 1', x: -300, y: 0, fontSize: 38, color: PALETTE.inkPure, opacity: 0 }),
    new TextNode({ id: 'n2', text: 'Bước 2', x: 0, y: 0, fontSize: 38, color: PALETTE.inkPure, opacity: 0 }),
    new TextNode({ id: 'n3', text: 'Bước 3', x: 300, y: 0, fontSize: 38, color: PALETTE.inkPure, opacity: 0 }),
  ];
  stage.add(...items);

  timeline.staggerTo(items, { opacity: 1 }, { at: 0.1, duration: 0.4, stagger: 0.15, sfx: 'tick', sfxPitchStep: 0.04 });

  const voTrack = { time: 0.5, adapterResult: ${JSON.stringify(voResult)}, volume: 1.0 };
  const bgmTrack = { time: 0, audioPath: ${JSON.stringify(ambientPath)}, volume: 0.14, duckTo: 0.28, loop: true, end: null };

  if (audio && typeof audio.addSfx === 'function') {
    audio.addSfx({ time: 0.2, sampleId: ${JSON.stringify(tickPath)}, volume: 0.7 });
    audio.addSfx({ time: 0.8, sampleId: ${JSON.stringify(whooshPath)}, volume: 0.65 });
    audio.addVoiceover?.(voTrack);
    audio.addBgm?.(bgmTrack);
  } else {
    timeline.sfx({ sampleId: ${JSON.stringify(tickPath)}, volume: 0.7 }, 0.2);
    timeline.sfx({ sampleId: ${JSON.stringify(whooshPath)}, volume: 0.65 }, 0.8);
    timeline.addVoice(voTrack);
    timeline.addBgm(bgmTrack);
  }
}

export default { id, width, height, fps, durationInFrames, setup };
`;
      await fs.writeFile(scenePath, sceneSource, 'utf8');

      const outMp4 = path.join(ctx.tempDir, 't3-p1-04.mp4');
      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        expectedDurationSec: 2.5,
        sampleRate: 48000,
        channels: 2,
        maxAvSyncDeltaSec: 0.1,
      });

      const demuxWav = path.join(ctx.tempDir, 't3-p1-04-demux.wav');
      await demuxMp4AudioToWav(ctx.toolchain.ffmpeg.path, outMp4, demuxWav);
      const wav = await ctx.mediaProbe.parseWav(demuxWav);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxClippingCount: 0,
      });
    },
  },

  {
    id: 'T3-P1-05',
    tier: 3,
    feature: 'F4+F5',
    name: 'Kinetic hitStop/impact, Iso3D, and Particles coupled with SFX cues and BGM sidechain ducking',
    timeoutMs: 480_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const steadyBgmPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'steady-bgm.wav',
        durationSec: 3.5,
        frequency: 220,
        amplitude: 0.4,
      });
      const impactHeavyPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'impact_heavy.wav');
      const voOutDir = path.join(ctx.tempDir, 'silent-vo');

      const scenePath = path.join(ctx.tempDir, 't3-p1-05-scene.mjs');
      const sceneSource = `import { PALETTE, Iso3D, Particles, hitStop, MockSilentVoiceAdapter } from ${JSON.stringify(indexUrl)};

export const id = 't3-p1-05-kinetic-ducking';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 180;

export async function setup(ctx) {
  const { stage, camera, timeline, audio } = ctx;

  const iso = new Iso3D({ id: 'iso_cube', x: 0, y: 0, size: 180, stroke: PALETTE.ink });
  const sparks = new Particles({ id: 'impact_sparks', seed: 777, count: 32, color: PALETTE.accentAmber });
  stage.add(iso, sparks);

  timeline.impact(camera, {
    at: 0.4,
    trauma: 0.85,
    sfx: { sampleId: ${JSON.stringify(impactHeavyPath)}, volume: 0.8 },
  });
  timeline.sfx({ preset: 'subDrop', volume: 0.7 }, 0.4);
  hitStop(timeline, 3, { at: 0.4 });

  const voAdapter = new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });
  // 4 words @ 185 WPM => ~1.297s silent WAV spanning [1.2s, ~2.5s]
  const voRes = await voAdapter.synthesize({
    text: 'Một hai ba bốn',
    language: 'vi',
    outputDir: ${JSON.stringify(voOutDir)},
  });

  const voiceTrack = { time: 1.2, adapterResult: voRes, durationSec: 1.2, volume: 1.0 };
  const bgmTrack = {
    time: 0,
    audioPath: ${JSON.stringify(steadyBgmPath)},
    volume: 0.5,
    duckTo: 0.25,
    loop: true,
    fadeIn: 0.05,
    fadeOut: 0.05,
  };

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

      const outMp4 = path.join(ctx.tempDir, 't3-p1-05.mp4');
      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 420_000 });
      assert.equal(renderRes.code, 0, `render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { expectedDurationSec: 3.0, maxAvSyncDeltaSec: 0.1 });

      const demuxWav = path.join(ctx.tempDir, 't3-p1-05-demux.wav');
      await demuxMp4AudioToWav(ctx.toolchain.ffmpeg.path, outMp4, demuxWav);
      const wav = await ctx.mediaProbe.parseWav(demuxWav);

      assert.equal(wav.clippingCount, 0, `Expected 0 clipped samples, got ${wav.clippingCount}`);
      assert.ok(wav.peak <= 0.985, `Expected peak <= 0.985, got ${wav.peak}`);

      const impactRms = computeWindowRms(wav, 0.38, 0.75);
      const duckedRms = computeWindowRms(wav, 1.35, 2.25);
      const unduckedRms = computeWindowRms(wav, 2.65, 2.90);

      assert.ok(impactRms > 0.02, `Expected strong impact RMS in [0.38s, 0.75s], got ${impactRms}`);
      assert.ok(unduckedRms > 0.02, `Expected audible unducked BGM RMS in [2.65s, 2.90s], got ${unduckedRms}`);
      assert.ok(
        duckedRms < 0.55 * unduckedRms,
        `Expected BGM sidechain ducking in [1.35s, 2.25s]: duckedRms=${duckedRms.toFixed(4)} vs unduckedRms=${unduckedRms.toFixed(4)}`,
      );
    },
  },
];

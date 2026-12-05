import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

async function loadSdk(ctx) {
  return import(srcUrl(ctx.repoRoot, 'src/index.js'));
}

async function ensureEntrypointsExist(repoRoot) {
  await fs.access(path.join(repoRoot, 'bin', 'fremion.js'));
  await fs.access(path.join(repoRoot, 'src', 'index.js'));
}

async function runNodeSyntaxCheck(filePath) {
  await execFileAsync(process.execPath, ['--check', filePath], {
    shell: false,
    windowsHide: true,
    timeout: 15_000,
  });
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

async function seekStudioFrame(page, frame) {
  const result = await page.evaluate((targetFrame) => {
    const scrubber =
      document.querySelector('input[type="range"][aria-label*="frame" i]') ||
      document.querySelector('input[type="range"][data-testid*="scrubber" i]') ||
      document.querySelector('input[type="range"]') ||
      document.querySelector('[role="slider"]');

    if (!scrubber) {
      return { ok: false, reason: 'Studio UI missing frame scrubber control' };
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

function createMockAudioContext(sampleRate = 48000) {
  const scheduledStarts = [];
  const makeParam = (initial = 1) => ({
    value: initial,
    events: [],
    setValueAtTime(v, t) { this.events.push({ type: 'set', v, t }); },
    linearRampToValueAtTime(v, t) { this.events.push({ type: 'ramp', v, t }); },
    cancelScheduledValues(t) { this.events.push({ type: 'cancel', t }); },
  });
  return {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: { kind: 'destination' },
    scheduledStarts,
    resume: async () => {},
    close: async () => {},
    createGain: () => ({ gain: makeParam(1), connect() {}, disconnect() {} }),
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (ch) => data[ch],
        copyToChannel: (src, ch) => data[ch].set(src),
      };
    },
    createBufferSource() {
      const node = {
        buffer: null,
        loop: false,
        onended: null,
        connect() {},
        disconnect() {},
        start(when = 0, offset = 0) {
          scheduledStarts.push({ when, offset, duration: node.buffer?.duration ?? 0 });
        },
        stop() {},
      };
      return node;
    },
  };
}

export const tests = [
  {
    id: 'T3-P4-01',
    tier: 3,
    feature: 'W2-CHEM+F3+F5+F9',
    name: 'Molecule2D + createReactionCoordinatePlot + syncStoichiometry(MathExpr.getPart) + OfflineMixer -> 1080p60 MP4 & VisualAuditor',
    timeoutMs: 420_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);
      const sdk = await loadSdk(ctx);

      // Verify OfflineMixer determinism on Timeline.toAudioEventGraph() with Wave 2 Chemistry choreography
      const unitStage = new sdk.Stage({ width: 1920, height: 1080, seed: 401 });
      const unitTl = new sdk.Timeline({ fps: 60, seed: 401, duration: 1.5 });
      const unitMol = new sdk.Molecule2D({
        id: 'unit_mol',
        atoms: [
          { id: 'H1', element: 'H', x: -80, y: 0 },
          { id: 'H2', element: 'H', x: 80, y: 0 },
        ],
        bonds: [{ from: 'H1', to: 'H2', type: 'single' }],
        electronArrows: [{ from: { atomId: 'H1' }, to: { atomId: 'H2' }, electrons: 2 }],
        drawProgress: 0,
        electronProgress: 0,
      });
      const unitEq = new sdk.MathExpr({
        id: 'unit_eq',
        y: 240,
        latex: '\\htmlData{part=coeff_h2}{2}\\,\\text{H}_2 + \\text{O}_2 \\to \\htmlData{part=coeff_h2o}{2}\\,\\text{H}_2\\text{O}',
      });
      unitStage.add(unitMol, unitEq);
      unitTl.registerRoot(unitStage.root);
      unitMol.animateMechanism(unitTl, { start: 0, bondDuration: 0.4, arrowDuration: 0.4, arrowDelay: 0.05 });
      const syncOut = sdk.syncStoichiometry(
        unitTl,
        unitEq,
        [
          { partId: 'coeff_h2', molecule: unitMol, coefficient: 2 },
          { partId: 'coeff_h2o', molecule: unitMol, coefficient: 2 },
        ],
        { stage: unitStage, start: 0.45, stepDelay: 0.25, holdDuration: 0.4 },
      );
      assert.ok(syncOut.sfxCount >= 2);
      assert.equal(syncOut.highlights.every((h) => h.meta?.allowOverlap === true), true);

      const audioGraph = unitTl.toAudioEventGraph();
      assert.equal(audioGraph.sampleRate, 48000);
      assert.equal(audioGraph.channels, 2);
      assert.ok(audioGraph.sfxEvents.length >= 4);

      const mixer = new sdk.OfflineMixer({ baseDir: ctx.repoRoot });
      const mixA = await mixer.mix(audioGraph);
      const mixB = await mixer.mix(audioGraph);
      ctx.assert.assertBufferEqualDeterministic(mixA.wavBytes, mixB.wavBytes, 'T3-P4-01 OfflineMixer WAV determinism');

      const indexUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 't3-p4-01-chem-scene.mjs');
      const outMp4 = path.join(ctx.tempDir, 't3-p4-01.mp4');
      const reportPath = path.join(ctx.tempDir, 't3-p4-01-audit.json');

      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  Molecule2D,
  MathExpr,
  TextNode,
  createReactionCoordinatePlot,
  syncStoichiometry,
} from ${JSON.stringify(indexUrl)};

export const id = 't3-p4-01-chem-pipeline';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup(ctx) {
  const { stage, timeline } = ctx;
  const title = new TextNode({
    id: 'chem_title',
    text: 'Cơ chế & Cân bằng Phản ứng'.normalize('NFC'),
    x: 0,
    y: -380,
    fontSize: 40,
    color: PALETTE.inkPure,
  });

  const mol = new Molecule2D({
    id: 'chem_mol',
    x: -360,
    y: -40,
    atoms: [
      { id: 'Nu', element: 'O', x: -120, y: 30, charge: -1, lonePairs: 2 },
      { id: 'C1', element: 'C', x: 0, y: 0 },
      { id: 'Br', element: 'Br', x: 130, y: 0, lonePairs: 3 },
    ],
    bonds: [{ from: 'C1', to: 'Br', type: 'single' }],
    electronArrows: [{ from: { atomId: 'Nu' }, to: { atomId: 'C1' }, electrons: 2, curvature: 0.4, color: PALETTE.accentAmber }],
    color: PALETTE.inkPure,
    bondColor: PALETTE.ink,
    chargeColor: PALETTE.accentAmber,
    arrowColor: PALETTE.accentAmber,
    drawProgress: 0,
    electronProgress: 0,
  });

  const rxn = createReactionCoordinatePlot({
    width: 560,
    height: 320,
    reactantEnergy: 0,
    activationEnergy: 1.3,
    productEnergy: -0.4,
    peakCoord: 0.5,
    reactionProgress: 0.5,
    curveColor: PALETTE.inkPure,
    barrierColor: PALETTE.accentAmber,
    markerColor: PALETTE.accentAmber,
  });
  rxn.group.x = 310;
  rxn.group.y = -40;

  const eq = new MathExpr({
    id: 'chem_stoich_eq',
    x: 0,
    y: 260,
    fontSize: 42,
    latex: '\\\\htmlData{part=coeff_h2}{2}\\\\,\\\\text{H}_2 + \\\\text{O}_2 \\\\to \\\\htmlData{part=coeff_h2o}{2}\\\\,\\\\text{H}_2\\\\text{O}',
    color: PALETTE.inkPure,
  });

  stage.add(title, mol, rxn.group, eq);
  mol.animateMechanism(timeline, { start: 0.05, bondDuration: 0.4, arrowDelay: 0.05, arrowDuration: 0.45 });
  syncStoichiometry(
    timeline,
    eq,
    [
      { partId: 'coeff_h2', molecule: mol, coefficient: 2 },
      { partId: 'coeff_h2o', molecule: mol, coefficient: 2 },
    ],
    { stage, start: 0.4, stepDelay: 0.3, holdDuration: 0.55, highlightColor: PALETTE.accentAmber },
  );
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );
      await runNodeSyntaxCheck(scenePath);

      const rRender = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(rRender.code, 0, `T3-P4-01 render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 1.5,
        maxAvSyncDeltaSec: 0.1,
      });

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', reportPath], { timeoutMs: 90_000 });
      assert.equal(rAudit.code, 0, `T3-P4-01 audit --mp4 failed:\n${rAudit.stderr}\n${rAudit.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected passed=true, got ${JSON.stringify(report.violations)}`);
      assert.ok(report.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${report.metrics.minContrast}`);
      assert.ok(report.metrics.minNegativeSpaceRatio >= 0.60, `Expected negative space >= 0.60, got ${report.metrics.minNegativeSpaceRatio}`);

      const kfDir = path.join(ctx.tempDir, 'kf-p4-01');
      const kfs = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [0, 45, 89] }, kfDir);
      for (const kf of kfs) {
        ctx.assert.assertNoEdgeBleed(await ctx.mediaProbe.analyzePng(kf), 4);
      }
    },
  },

  {
    id: 'T3-P4-02',
    tier: 3,
    feature: 'W2-FIELD+W2-ISO3D+F1+F2',
    name: 'VectorField2D (RK4 + curl) + Expanded Iso3D (hyperbola + torque) + Camera + TimelineRuler -> MP4, audit & seek parity',
    timeoutMs: 420_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 't3-p4-02-field-iso-scene.mjs');
      const outMp4 = path.join(ctx.tempDir, 't3-p4-02.mp4');
      const reportPath = path.join(ctx.tempDir, 't3-p4-02-audit.json');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, VectorField2D, Iso3D, TimelineRuler } from ${JSON.stringify(indexUrl)};

export const id = 't3-p4-02-field-iso3d';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup(ctx) {
  const { stage, camera, timeline } = ctx;

  const vf = new VectorField2D({
    id: 'p4_vf',
    x: -340,
    y: -40,
    width: 620,
    height: 400,
    xRange: [-2.5, 2.5],
    yRange: [-1.8, 1.8],
    fn: (x, y) => ({ vx: -y + 0.15 * x, vy: x + 0.15 * y }),
    backdropMode: 'curl',
    backdropOpacity: 0.24,
    showArrows: true,
    showStreamlines: true,
    arrowColor: PALETTE.inkPure,
    streamColor: PALETTE.accentSlate,
    positiveColor: PALETTE.accentAmber,
    negativeColor: PALETTE.accentSlate,
    streamProgress: 0,
  });

  const iso = new Iso3D({
    id: 'p4_iso',
    x: 360,
    y: -40,
    shape: 'double-cone',
    conicPreset: 'hyperbola',
    width: 210,
    height: 320,
    depth: 210,
    showSlice: true,
    stroke: PALETTE.inkPure,
    sliceColor: PALETTE.accentSlate,
    torqueSpec: {
      r: [65, 0, 0],
      F: [0, 0, 85],
      L: [0, 100, 0],
      rColor: PALETTE.inkPure,
      fColor: PALETTE.accentSlate,
      torqueColor: PALETTE.accentAmber,
      lColor: PALETTE.accentSlate,
      showSpinArc: true,
    },
  });

  const ruler = new TimelineRuler({
    id: 'p4_ruler',
    timeline,
    durationSec: 1.5,
    chapters: [{ title: 'CHƯƠNG 1: XOÁY & HYPERBOL', time: 0 }],
  });

  stage.add(vf, iso);
  stage.addHud(ruler);

  vf.animateStreamlines(timeline, { start: 0.05, duration: 1.1 });
  timeline.to(iso, { yaw: Math.PI * 0.75 }, { at: 0, duration: 1.4, ease: 'power3.inOut' });
  timeline.to(camera, { zoom: 1.05, x: 10 }, { at: 0, duration: 1.2, ease: 'power2.inOut' });
}

export function evaluate(frame, ctx) {
  if (ctx?.stage?.hud?.children) {
    for (const c of ctx.stage.hud.children) {
      if ('currentTime' in c) c.currentTime = frame / 60;
    }
  }
}

export default { id, width, height, fps, durationInFrames, setup, evaluate };
`,
        'utf8',
      );
      await runNodeSyntaxCheck(scenePath);

      const preAuditPath = path.join(ctx.tempDir, 't3-p4-02-pre.json');
      const rPre = await ctx.cli.runFremion(['audit', scenePath, '--out', preAuditPath], { timeoutMs: 90_000 });
      assert.equal(rPre.code, 0, `T3-P4-02 pre-audit failed:\n${rPre.stderr}\n${rPre.stdout}`);

      const rRender = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(rRender.code, 0, `T3-P4-02 render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { width: 1920, height: 1080, fps: 60, expectedDurationSec: 1.5, maxAvSyncDeltaSec: 0.1 });

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', reportPath], { timeoutMs: 90_000 });
      assert.equal(rAudit.code, 0, `T3-P4-02 audit --mp4 failed:\n${rAudit.stderr}\n${rAudit.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected passed=true, got ${JSON.stringify(report.violations)}`);

      // Non-linear seek 0 -> 89 -> 30 -> 89 via thumbnail
      const t0 = path.join(ctx.tempDir, 'p4-02-0.png');
      const t89a = path.join(ctx.tempDir, 'p4-02-89a.png');
      const t30 = path.join(ctx.tempDir, 'p4-02-30.png');
      const t89b = path.join(ctx.tempDir, 'p4-02-89b.png');
      for (const [fr, out] of [[0, t0], [89, t89a], [30, t30], [89, t89b]]) {
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(fr), '--out', out], { timeoutMs: 90_000 });
        assert.equal(res.code, 0, `thumbnail ${fr} failed:\n${res.stderr}`);
      }
      const b0 = await fs.readFile(t0);
      const b89a = await fs.readFile(t89a);
      const b89b = await fs.readFile(t89b);
      assert.notEqual(Buffer.compare(b0, b89a), 0, 'Frame 0 and 89 must differ');
      ctx.assert.assertBufferEqualDeterministic(b89a, b89b, 'T3-P4-02 seek 0->89->30->89');
    },
  },

  {
    id: 'T3-P4-03',
    tier: 3,
    feature: 'W2-OPTICS+F2+F3+F8',
    name: 'WaveOptics (Signal/Computed scan) + MathExpr + NFC Vietnamese in Live Browser Studio',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const indexUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 't3-p4-03-studio-optics.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, WaveOptics, MathExpr, TextNode } from ${JSON.stringify(indexUrl)};

export const id = 't3-p4-03-studio-optics';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup(ctx) {
  const { stage, timeline } = ctx;
  const title = new TextNode({
    id: 'opt_title',
    text: 'Giao thoa & Nhiễu xạ Fraunhofer'.normalize('NFC'),
    x: 0,
    y: -360,
    fontSize: 38,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });

  const wo = new WaveOptics({
    id: 'opt_wave',
    x: 0,
    y: -30,
    width: 880,
    height: 420,
    slitCount: 2,
    wavelength: 1.0,
    slitWidth: 0.45,
    slitSeparation: 2.2,
    screenDistance: 10,
    yRange: [-12, 12],
    showWavefronts: true,
    showPhasorClock: true,
    intensityColor: PALETTE.accentSlate,
    envelopeColor: PALETTE.accentSlate,
    phasorResultColor: PALETTE.accentAmber,
  });

  const eq = new MathExpr({
    id: 'opt_eq',
    x: 0,
    y: 280,
    fontSize: 40,
    latex: 'I(\\\\theta) = I_0 \\\\cos^2(\\\\alpha)\\\\,\\\\mathrm{sinc}^2(\\\\beta)',
    color: PALETTE.inkPure,
  });

  stage.add(title, wo, eq);
  wo.animateScreenScan(timeline, -4.5, 4.5, { start: 0.05, duration: 1.3 });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );
      await runNodeSyntaxCheck(scenePath);

      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true });
          await page.waitForSelector('#fm-math-layer', { visible: true });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.evaluate(() => document.fonts.ready);

          const domCheck = await page.evaluate(() => ({
            katexCount: document.querySelectorAll('#fm-math-layer .katex').length,
            foreignObjects: document.querySelectorAll('svg foreignObject').length,
            hasBeVietnam: document.fonts.check('16px "Be Vietnam Pro"'),
            hasKatexMain: document.fonts.check('16px "KaTeX_Main"'),
          }));
          assert.ok(domCheck.katexCount >= 1, 'Expected KaTeX rendered in #fm-math-layer');
          assert.equal(domCheck.foreignObjects, 0, 'Expected zero <svg><foreignObject>');
          assert.equal(domCheck.hasBeVietnam, true, 'Expected Be Vietnam Pro loaded');
          assert.equal(domCheck.hasKatexMain, true, 'Expected KaTeX_Main loaded');

          await seekStudioFrame(page, 0);
          const shot0 = await page.screenshot();
          await seekStudioFrame(page, 60);
          const shot60a = await page.screenshot();
          await seekStudioFrame(page, 30);
          await seekStudioFrame(page, 60);
          const shot60b = await page.screenshot();

          assert.notEqual(Buffer.compare(shot0, shot60a), 0, 'Studio frame 0 and frame 60 must differ');
          ctx.assert.assertBufferEqualDeterministic(shot60a, shot60b, 'Studio WaveOptics seek 0->60->30->60 parity');
          ctx.assert.assertZeroConsoleErrors(page);
          ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(shot60a), 4);
        });
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 'T3-P4-04',
    tier: 3,
    feature: 'W2-CHEM+W2-FIELD+W2-OPTICS+W2-ISO3D+F6',
    name: 'Excalidraw v2 codec round-trip & Studio /api/excalidraw export/import across all 4 Wave 2 primitives',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);
      const sdk = await loadSdk(ctx);

      const stage = new sdk.Stage({ width: 1920, height: 1080, seed: 404 });
      const tl = new sdk.Timeline({ fps: 60, duration: 2.0 });

      const mol = new sdk.Molecule2D({
        id: 'rt_mol',
        x: -440,
        y: -170,
        atoms: [
          { id: 'C1', element: 'C', x: -70, y: 0 },
          { id: 'O1', element: 'O', x: 70, y: 0, lonePairs: 2 },
        ],
        bonds: [{ from: 'C1', to: 'O1', type: 'double' }],
        color: sdk.PALETTE.inkPure,
        bondColor: sdk.PALETTE.ink,
      });

      const vf = new sdk.VectorField2D({
        id: 'rt_vf',
        x: 420,
        y: -245,
        width: 440,
        height: 240,
        xRange: [-2, 2],
        yRange: [-1.2, 1.2],
        fn: (x, y) => ({ vx: -y, vy: x }),
        arrowColor: sdk.PALETTE.inkPure,
        streamColor: sdk.PALETTE.accentSlate,
      });

      const wo = new sdk.WaveOptics({
        id: 'rt_wo',
        x: -360,
        y: 170,
        width: 560,
        height: 260,
        slitCount: 2,
        wavelength: 1.0,
        slitWidth: 0.45,
        slitSeparation: 2.2,
        screenDistance: 10,
        yRange: [-12, 12],
        intensityColor: sdk.PALETTE.accentSlate,
        envelopeColor: sdk.PALETTE.accentSlate,
        phasorResultColor: sdk.PALETTE.accentAmber,
      });

      const iso = new sdk.Iso3D({
        id: 'rt_iso',
        x: 420,
        y: 220,
        shape: 'double-cone',
        conicPreset: 'ellipse',
        width: 170,
        height: 230,
        depth: 170,
        showSlice: true,
        stroke: sdk.PALETTE.inkPure,
        sliceColor: sdk.PALETTE.accentSlate,
        torqueSpec: {
          r: [50, 0, 0],
          F: [0, 0, 70],
          L: [0, 80, 0],
          torqueColor: sdk.PALETTE.accentAmber,
          fColor: sdk.PALETTE.accentSlate,
          lColor: sdk.PALETTE.accentSlate,
        },
      });

      stage.add(mol, vf, wo, iso);
      tl.registerRoot(stage.root);
      tl.bake();
      tl.evaluateFrame(0);

      const exported = sdk.sceneToExcalidraw(stage, tl, { frame: 0, includeMeta: true });
      assert.equal(exported.type, 'excalidraw');
      assert.equal(exported.version, 2);

      const byType = (t) => exported.elements.filter((e) => e.customData?.fremion?.nodeType === t);
      assert.equal(byType('Molecule2D').length, 1, 'Expected 1 Molecule2D element in Excalidraw export');
      assert.equal(byType('VectorField2D').length, 1, 'Expected 1 VectorField2D element in Excalidraw export');
      assert.equal(byType('WaveOptics').length, 1, 'Expected 1 WaveOptics element in Excalidraw export');
      assert.equal(byType('Axes').length, 0, 'WaveOptics must NOT emit duplicate child Axes element (ADR-003 §6)');
      const isoEls = byType('Iso3D');
      assert.equal(isoEls.length, 1, 'Expected 1 Iso3D element in Excalidraw export');
      const isoProps = isoEls[0].customData?.fremion?.props ?? {};
      assert.equal(isoProps.conicPreset, 'ellipse', 'Iso3D conicPreset must survive sceneToExcalidraw');
      assert.ok(isoProps.torqueSpec && Array.isArray(isoProps.torqueSpec.r), 'Iso3D torqueSpec must survive sceneToExcalidraw');

      // Excalidraw -> SceneBlueprint -> generateSceneModule + CLI storyboard check
      const spec = sdk.excalidrawToSceneSpec(exported);
      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const generatedSource = sdk.generateSceneModule(spec, { importFrom: importUrl });
      const rtScenePath = path.join(ctx.tempDir, 't3-p4-04-rt-scene.mjs');
      const boardPath = path.join(ctx.tempDir, 't3-p4-04-board.excalidraw');
      const cliScenePath = path.join(ctx.tempDir, 't3-p4-04-cli-scene.mjs');
      const auditReportPath = path.join(ctx.tempDir, 't3-p4-04-audit.json');

      await fs.writeFile(rtScenePath, generatedSource, 'utf8');
      await fs.writeFile(boardPath, JSON.stringify(exported, null, 2), 'utf8');
      await runNodeSyntaxCheck(rtScenePath);

      const sbCliRes = await ctx.cli.runFremion(['storyboard', boardPath, '--out', cliScenePath], { timeoutMs: 60_000 });
      assert.equal(sbCliRes.code, 0, `fremion storyboard failed:\n${sbCliRes.stderr}\n${sbCliRes.stdout}`);
      await runNodeSyntaxCheck(cliScenePath);

      const auditRes = await ctx.cli.runFremion(['audit', rtScenePath, '--out', auditReportPath], { timeoutMs: 90_000 });
      assert.equal(auditRes.code, 0, `fremion audit failed:\n${auditRes.stderr}\n${auditRes.stdout}`);
      const auditReport = JSON.parse(await fs.readFile(auditReportPath, 'utf8'));
      assert.equal(auditReport.passed, true, `Expected round-tripped Wave 2 scene audit passed=true: ${JSON.stringify(auditReport.violations)}`);

      // Live Studio /api/excalidraw/export & import round-trip
      const studio = await ctx.cli.startStudio(rtScenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const beforePng = await page.screenshot();

          const exRes = await fetch(`${studio.baseUrl}/api/excalidraw/export`);
          assert.equal(exRes.status, 200);
          const studioBoard = await exRes.json();
          assert.equal(studioBoard.elements.some((e) => e.customData?.fremion?.nodeType === 'WaveOptics'), true);

          const mutated = {
            ...studioBoard,
            elements: [
              ...studioBoard.elements,
              {
                id: 'studio_w2_note',
                type: 'text',
                x: 680,
                y: 60,
                width: 560,
                height: 60,
                angle: 0,
                strokeColor: '#F5F5F7',
                backgroundColor: 'transparent',
                opacity: 100,
                text: 'Khớp nối Excalidraw Wave 2'.normalize('NFC'),
                fontSize: 32,
                fontFamily: 1,
                textAlign: 'center',
                verticalAlign: 'middle',
                isDeleted: false,
                customData: { fremion: { nodeType: 'TextNode', nodeId: 'studio_w2_note', beatId: 'beat_01', enterAt: 0, duration: 0.5 } },
              },
            ],
          };

          const impRes = await fetch(`${studio.baseUrl}/api/excalidraw/import`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(mutated),
          });
          assert.equal(impRes.status, 200, `POST /api/excalidraw/import returned ${impRes.status}`);

          await page.evaluate(
            () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)))),
          );
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          const afterPng = await page.screenshot();
          assert.notEqual(Buffer.compare(beforePng, afterPng), 0, 'Studio stage must update after Wave 2 import');
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 'T3-P4-05',
    tier: 3,
    feature: 'W2-DIRECTOR+W2-ISO3D+F7+F9',
    name: 'Autonomous AI Director self-repair loop fixes defective Wave 2 scene (incl. camera.focusOn) and passes render + audit --mp4',
    timeoutMs: 480_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);
      const sdk = await loadSdk(ctx);
      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');

      // 1. Verify DirectorPipeline.run self-repair loop end-to-end
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308', '#60A5FA'] });
      const pipeRes = await sdk.runDirectorPipeline(brief, {
        maxIterations: 4,
        auditMode: 'geometry',
        importFrom: importUrl,
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const target = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal');
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'clipping',
                  nodeIds: [target.id],
                  details: { bounds: { x: 1700, y: 340, width: 520, height: 110 }, stageWidth: 1920, stageHeight: 1080 },
                },
              ],
              metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
            };
          }
          const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(evalCtx.sceneSource)}`);
          const def = mod.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
          const comp = new sdk.Composition(def);
          const compCtx = await comp.setup({});
          return sdk.auditSceneGeometry(compCtx.stage, compCtx.timeline, [0], {
            evaluateFrame: (f) => comp.evaluate(f, compCtx),
          });
        },
      });
      assert.equal(pipeRes.passed, true);
      assert.equal(pipeRes.escalated, false);

      // 2. Defective Wave 2 blueprint (Iso3D + WaveOptics + TextNode + MathExpr + 3rd accent) -> repairSceneBlueprint -> render -> audit --mp4
      let bp = {
        id: 't3-p4-05-repaired-w2',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 60,
        brief: {
          id: 't3-p4-05-brief',
          title: 'Mặt cắt cô-níc & Giao thoa'.normalize('NFC'),
          language: 'vi',
          fps: 60,
          width: 1920,
          height: 1080,
          hookParadox: 'Sóng và hình học hội tụ.'.normalize('NFC'),
          accentBudget: ['#EAB308', '#60A5FA'],
          chapters: [{ id: 'ch_01', title: 'CHƯƠNG 1', startSec: 0 }],
          beats: [
            {
              id: 'beat_01',
              chapter: 'ch_01',
              start: 0,
              end: 1.0,
              narration: 'Kiểm định tự động sửa lỗi bố cục Wave 2.'.normalize('NFC'),
              visualIntent: 'WaveOptics + Iso3D',
              camera: { x: 0, y: 0, zoom: 1 },
              nodes: ['w2_title', 'w2_math', 'w2_iso', 'w2_optics'],
              sfx: ['chime'],
            },
          ],
        },
        nodes: [
          {
            id: 'w2_title',
            nodeId: 'w2_title',
            nodeType: 'TextNode',
            x: 0,
            y: -360,
            width: 1860,
            height: 70,
            opacity: 1,
            props: { text: 'Tự động sửa bố cục Wave 2'.normalize('NFC'), fontSize: 18, color: '#121216' },
            fremion: { nodeType: 'TextNode', nodeId: 'w2_title', beatId: 'beat_01', enterAt: 0, duration: 0.25, initialOpacity: 1, targetOpacity: 1 },
          },
          {
            id: 'w2_math',
            nodeId: 'w2_math',
            nodeType: 'MathExpr',
            x: 0,
            y: -355,
            width: 360,
            height: 70,
            opacity: 1,
            latex: 'I = I_0 \\cos^2(\\alpha)',
            props: { latex: 'I = I_0 \\cos^2(\\alpha)', fontSize: 36, color: '#F87171' },
            fremion: { nodeType: 'MathExpr', nodeId: 'w2_math', beatId: 'beat_01', enterAt: 0, duration: 0.25, initialOpacity: 1, targetOpacity: 1 },
          },
          {
            id: 'w2_iso',
            nodeId: 'w2_iso',
            nodeType: 'Iso3D',
            x: -420,
            y: 40,
            width: 220,
            height: 300,
            opacity: 1,
            props: {
              shape: 'double-cone',
              conicPreset: 'ellipse',
              width: 180,
              height: 260,
              depth: 180,
              showSlice: true,
              stroke: '#FFFFFF',
              sliceColor: '#60A5FA',
            },
            fremion: { nodeType: 'Iso3D', nodeId: 'w2_iso', beatId: 'beat_01', enterAt: 0, duration: 0.25, initialOpacity: 1, targetOpacity: 1 },
          },
          {
            id: 'w2_optics',
            nodeId: 'w2_optics',
            nodeType: 'WaveOptics',
            x: 260,
            y: 40,
            width: 680,
            height: 320,
            opacity: 1,
            props: {
              width: 680,
              height: 320,
              slitCount: 2,
              wavelength: 1.0,
              slitWidth: 0.45,
              slitSeparation: 2.2,
              screenDistance: 10,
              yRange: [-12, 12],
              intensityColor: '#60A5FA',
              envelopeColor: '#60A5FA',
              phasorResultColor: '#EAB308',
            },
            fremion: { nodeType: 'WaveOptics', nodeId: 'w2_optics', beatId: 'beat_01', enterAt: 0, duration: 0.25, initialOpacity: 1, targetOpacity: 1 },
          },
        ],
      };

      const syntheticViolations = {
        passed: false,
        sampledFrames: [0],
        violations: [
          { frame: 0, severity: 'error', rule: 'accent-budget', nodeIds: ['w2_math', 'w2_iso', 'w2_optics'], details: { accents: ['#eab308', '#60a5fa', '#f87171'], count: 3, maxAllowed: 2 } },
          { frame: 0, severity: 'error', rule: 'contrast', nodeIds: ['w2_title'], details: { nodeType: 'TextNode', ratio: 1.1, minRequired: 4.5 } },
          { frame: 0, severity: 'error', rule: 'clipping', nodeIds: ['w2_title'], details: { bounds: { x: 30, y: 145, width: 1860, height: 70 }, stageWidth: 1920, stageHeight: 1080 } },
          { frame: 0, severity: 'error', rule: 'overlap', nodeIds: ['w2_title', 'w2_math'], details: { areaPx: 14000, boxA: { x: 400, y: 145, width: 1120, height: 70 }, boxB: { x: 780, y: 150, width: 360, height: 70 } } },
        ],
      };

      bp = sdk.repairSceneBlueprint(bp, syntheticViolations, { dimOpacity: 0.12 });
      assert.ok(bp.camera && (bp.camera.focusBounds || Number.isFinite(bp.camera.zoom)), 'Expected camera repair on unshrinkable wide label');
      let sceneSource = sdk.generateSceneModule(bp, { importFrom: importUrl });
      assert.match(sceneSource, /camera\.focusOn\(/, 'Expected ctx.camera.focusOn(...) emitted in repaired Wave 2 scene');

      // Continue closing the loop with real geometry audit until passed === true
      for (let iter = 0; iter < 4; iter++) {
        const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(sceneSource)}`);
        const def = mod.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
        const comp = new sdk.Composition(def);
        const compCtx = await comp.setup({});
        const rep = sdk.auditSceneGeometry(compCtx.stage, compCtx.timeline, [0, 30, 59], {
          evaluateFrame: (f) => comp.evaluate(f, compCtx),
        });
        if (rep.passed) break;
        bp = sdk.repairSceneBlueprint(bp, rep, { dimOpacity: 0.12 });
        sceneSource = sdk.generateSceneModule(bp, { importFrom: importUrl });
      }

      const scenePath = path.join(ctx.tempDir, 't3-p4-05-repaired.mjs');
      const outMp4 = path.join(ctx.tempDir, 't3-p4-05.mp4');
      const reportPath = path.join(ctx.tempDir, 't3-p4-05-audit.json');
      await fs.writeFile(scenePath, sceneSource, 'utf8');
      await runNodeSyntaxCheck(scenePath);

      const rRender = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(rRender.code, 0, `T3-P4-05 render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { width: 1920, height: 1080, fps: 60, expectedDurationSec: 1.0, maxAvSyncDeltaSec: 0.1 });

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', reportPath], { timeoutMs: 90_000 });
      assert.equal(rAudit.code, 0, `T3-P4-05 audit --mp4 failed:\n${rAudit.stderr}\n${rAudit.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected repaired Wave 2 MP4 audit passed=true, got ${JSON.stringify(report.violations)}`);
      assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);

      const kfDir = path.join(ctx.tempDir, 'kf-p4-05');
      const kfs = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [0, 30, 59] }, kfDir);
      for (const kf of kfs) {
        ctx.assert.assertNoEdgeBleed(await ctx.mediaProbe.analyzePng(kf), 4);
      }
    },
  },

  {
    id: 'T3-P4-06',
    tier: 3,
    feature: 'W2-CHEM+W2-OPTICS+W2-ISO3D+F5+F9',
    name: 'AudioEventGraph + MockSilentVoiceAdapter + BGM sidechain ducking + WebAudioPlayer parity with Wave 2 motion cues',
    timeoutMs: 480_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);
      const sdk = await loadSdk(ctx);

      const steadyBgmPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'p4-steady-bgm.wav',
        durationSec: 2.5,
        frequency: 220,
        amplitude: 0.4,
      });
      const voDir = path.join(ctx.tempDir, 'p4-vo');
      const voAdapter = new sdk.MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });
      const voRes = await voAdapter.synthesize({
        text: 'Một hai',
        language: 'vi',
        outputDir: voDir,
      });

      // Verify Timeline.toAudioEventGraph() + OfflineMixer + WebAudioPlayer parity
      const unitTl = new sdk.Timeline({ fps: 60, seed: 406, duration: 2.0 });
      const mol = new sdk.Molecule2D({
        id: 'a_mol',
        atoms: [{ id: 'A', element: 'C', x: -60, y: 0 }, { id: 'B', element: 'O', x: 60, y: 0 }],
        bonds: [{ from: 'A', to: 'B', type: 'double' }],
        electronArrows: [{ from: { atomId: 'A' }, to: { atomId: 'B' }, electrons: 2 }],
      });
      const wo = new sdk.WaveOptics({ id: 'a_wo', wavelength: 1.0, slitWidth: 0.45, slitSeparation: 2.2, screenDistance: 10 });
      const iso = new sdk.Iso3D({ id: 'a_iso', shape: 'double-cone', conicPreset: 'parabola' });
      unitTl.registerRoot(mol);
      unitTl.registerRoot(wo);
      unitTl.registerRoot(iso);

      mol.animateMechanism(unitTl, { start: 0.05, bondDuration: 0.25, arrowDuration: 0.25, arrowDelay: 0.05 });
      wo.animateScreenScan(unitTl, -3, 3, { start: 0.1, duration: 0.6 });
      unitTl.to(iso, { yaw: Math.PI }, { at: 0.1, duration: 0.6, sfx: 'tick' });
      unitTl.addVoice({ time: 0.70, adapterResult: voRes, volume: 1.0 });
      unitTl.addBgm({ time: 0, audioPath: steadyBgmPath, volume: 0.5, duckTo: 0.25, loop: true, fadeIn: 0.05, fadeOut: 0.05 });

      const graph = unitTl.toAudioEventGraph();
      assert.equal(graph.sampleRate, 48000);
      assert.equal(graph.channels, 2);
      assert.ok(graph.sfxEvents.length >= 4, `Expected >= 4 Wave 2 motion SFX events, got ${graph.sfxEvents.length}`);
      assert.equal(graph.voiceTracks.length, 1);
      assert.equal(graph.bgmTracks.length, 1);

      const mixer = new sdk.OfflineMixer({ baseDir: ctx.repoRoot });
      const mixA = await mixer.mix(graph);
      const mixB = await mixer.mix(graph);
      ctx.assert.assertBufferEqualDeterministic(mixA.wavBytes, mixB.wavBytes, 'T3-P4-06 OfflineMixer determinism');

      const mockAudioCtx = createMockAudioContext(48000);
      const player = new sdk.WebAudioPlayer({ audioContext: mockAudioCtx, lookaheadSec: 2.5 });
      await player.prepareGraph(graph);
      player.play(0);
      assert.ok(mockAudioCtx.scheduledStarts.length >= 4, `Expected WebAudioPlayer >= 4 scheduledStarts, got ${mockAudioCtx.scheduledStarts.length}`);
      player.dispose();

      // Write full 120-frame Wave 2 scene -> fremion render -> demux WAV ducking check -> fremion audit --mp4
      const indexUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 't3-p4-06-audio-scene.mjs');
      const outMp4 = path.join(ctx.tempDir, 't3-p4-06.mp4');
      const reportPath = path.join(ctx.tempDir, 't3-p4-06-audit.json');
      const demuxWav = path.join(ctx.tempDir, 't3-p4-06-demux.wav');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, Molecule2D, WaveOptics, Iso3D } from ${JSON.stringify(indexUrl)};

export const id = 't3-p4-06-wave2-audio';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup(ctx) {
  const { stage, timeline, audio } = ctx;
  const mol = new Molecule2D({
    id: 'w2a_mol',
    x: -460,
    y: -160,
    atoms: [{ id: 'A', element: 'C', x: -60, y: 0 }, { id: 'B', element: 'O', x: 60, y: 0, lonePairs: 2 }],
    bonds: [{ from: 'A', to: 'B', type: 'double' }],
    electronArrows: [{ from: { atomId: 'A' }, to: { atomId: 'B' }, electrons: 2, color: PALETTE.accentAmber }],
    color: PALETTE.inkPure,
    bondColor: PALETTE.ink,
    drawProgress: 0,
    electronProgress: 0,
  });

  const wo = new WaveOptics({
    id: 'w2a_wo',
    x: -110,
    y: 200,
    width: 680,
    height: 280,
    slitCount: 2,
    wavelength: 1.0,
    slitWidth: 0.45,
    slitSeparation: 2.2,
    screenDistance: 10,
    yRange: [-12, 12],
    intensityColor: PALETTE.accentSlate,
    envelopeColor: PALETTE.accentSlate,
    phasorResultColor: PALETTE.accentAmber,
  });

  const iso = new Iso3D({
    id: 'w2a_iso',
    x: 485,
    y: -150,
    shape: 'double-cone',
    conicPreset: 'parabola',
    width: 170,
    height: 240,
    depth: 170,
    showSlice: true,
    stroke: PALETTE.inkPure,
    sliceColor: PALETTE.accentSlate,
  });

  stage.add(mol, wo, iso);
  mol.animateMechanism(timeline, { start: 0.05, bondDuration: 0.25, arrowDuration: 0.25, arrowDelay: 0.05 });
  wo.animateScreenScan(timeline, -3, 3, { start: 0.1, duration: 0.6 });
  timeline.to(iso, { yaw: Math.PI }, { at: 0.1, duration: 0.6, sfx: 'tick' });

  const voiceTrack = { time: 0.70, adapterResult: ${JSON.stringify(voRes)}, volume: 1.0 };
  const bgmTrack = { time: 0, audioPath: ${JSON.stringify(steadyBgmPath)}, volume: 0.5, duckTo: 0.25, loop: true, fadeIn: 0.04, fadeOut: 0.04 };
  if (audio && typeof audio.addBgm === 'function') {
    audio.addVoiceover?.(voiceTrack);
    audio.addBgm(bgmTrack);
  } else {
    timeline.addVoice(voiceTrack);
    timeline.addBgm(bgmTrack);
  }
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );
      await runNodeSyntaxCheck(scenePath);

      const rRender = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 360_000 });
      assert.equal(rRender.code, 0, `T3-P4-06 render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 2.0,
        maxAvSyncDeltaSec: 0.1,
      });

      await demuxMp4AudioToWav(ctx.toolchain.ffmpeg.path, outMp4, demuxWav);
      const wav = await ctx.mediaProbe.parseWav(demuxWav);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxPeak: 0.985,
        maxClippingCount: 0,
      });

      const duckedRms = computeWindowRms(wav, 0.80, 1.30);
      const unduckedRms = computeWindowRms(wav, 1.70, 1.92);
      assert.ok(unduckedRms > 0.02, `Expected audible unducked BGM RMS in [1.70s, 1.92s], got ${unduckedRms}`);
      assert.ok(
        duckedRms < 0.55 * unduckedRms,
        `Expected sidechain ducking in [0.80s, 1.30s]: duckedRms=${duckedRms.toFixed(4)} vs unduckedRms=${unduckedRms.toFixed(4)}`,
      );

      const rAudit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', reportPath], { timeoutMs: 90_000 });
      assert.equal(rAudit.code, 0, `T3-P4-06 audit --mp4 failed:\n${rAudit.stderr}\n${rAudit.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected audit passed=true, got ${JSON.stringify(report.violations)}`);
    },
  },
];

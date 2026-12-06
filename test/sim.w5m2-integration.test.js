import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  PALETTE,
  Stage,
  Timeline,
  Composition,
  TextNode,
  PhysicsWorld2D,
  createNewtonsCradle,
  AgentSim2D,
  LiveHistogram,
  KdePlot,
  StackedAreaSeries,
  AlgoTrace,
  NeuralNetViz,
  OfflineMixer,
  createTimelineAudioBridge,
  auditSceneGeometry,
  runVisualAudit,
} from '../src/index.js';
import { loadSceneDefinition, startRenderHarnessServer } from '../src/render/headless-renderer.js';
import { launchCdpBrowser } from '../src/render/cdp-client.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withTempWorkspace(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildShowcaseSceneSource() {
  return `import {
  PALETTE,
  TextNode,
  createNewtonsCradle,
  AgentSim2D,
  LiveHistogram,
  StackedAreaSeries,
  AlgoTrace,
  NeuralNetViz,
} from ${JSON.stringify(INDEX_URL)};

export const id = 'W5M2SimShowcase';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 150;

export async function setup(ctx) {
  const { stage, timeline, camera, renderGate } = ctx;
  const totalFrames = durationInFrames;

  // 1. Top-Left: PhysicsWorld2D (Newton's Cradle + falling ball colliding with TextNode via addColliderFromNode)
  const bumperText = new TextNode({
    id: 'bumper_label',
    text: 'Bệ va chạm',
    x: -290,
    y: -92,
    fontSize: 22,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    renderGate,
  });

  const physics = createNewtonsCradle({
    id: 'sim_physics',
    x: -420,
    y: -240,
    count: 5,
    radius: 14,
    length: 100,
    anchorY: -78,
    centerX: -55,
    releaseAngle: 0.54,
    bounds: { x: -220, y: -110, width: 440, height: 220 },
    durationInFrames: totalFrames,
    fps,
    seed: 2026,
    strokeColor: PALETTE.inkPure,
    impactColor: PALETTE.accentAmber,
  });

  physics.addBody({
    id: 'drop_ball',
    shape: 'circle',
    radius: 14,
    x: 130,
    y: -55,
    vx: 0,
    vy: 0,
    mass: 1.0,
    restitution: 0.88,
    friction: 0.05,
    stroke: PALETTE.accentAmber,
  });

  stage.add(physics, bumperText);
  physics.addColliderFromNode(bumperText, { id: 'bumper_collider', restitution: 0.9, hidden: true });
  physics.bake(totalFrames);

  // 2. Top-Right: AgentSim2D ('sir') + LiveHistogram + StackedAreaSeries
  const agentSim = new AgentSim2D({
    id: 'sim_sir',
    mode: 'sir',
    agentCount: 42,
    x: 110,
    y: -240,
    width: 210,
    height: 220,
    durationInFrames: totalFrames,
    fps,
    seed: 3031,
    title: 'Dịch tễ SIR',
    stateColors: [PALETTE.inkPure, PALETTE.accentAmber, PALETTE.accentSlate],
  });
  agentSim.bake(totalFrames);

  const hist = new LiveHistogram({
    id: 'sim_hist',
    source: agentSim,
    x: 360,
    y: -240,
    width: 210,
    height: 220,
    bins: 10,
    minVal: 0,
    maxVal: 1.5,
    title: 'Phân bố',
    barColor: PALETTE.ink,
    highlightColor: PALETTE.accentAmber,
    meanColor: PALETTE.accentAmber,
    showMedian: false,
  });

  const stacked = new StackedAreaSeries({
    id: 'sim_stacked',
    source: agentSim,
    x: 610,
    y: -240,
    width: 210,
    height: 220,
    durationInFrames: totalFrames,
    title: 'Tỷ lệ SIR',
    colors: [PALETTE.ink, PALETTE.accentAmber, PALETTE.accentSlate],
  });

  stage.add(agentSim, hist, stacked);

  // 3. Bottom-Left: AlgoTrace ('quicksort')
  const algo = new AlgoTrace({
    id: 'sim_quicksort',
    algorithm: 'quicksort',
    values: [9, 3, 7, 1, 8, 2, 6, 4, 5],
    x: -420,
    y: 175,
    width: 460,
    height: 250,
    durationInFrames: totalFrames,
    fps,
    seed: 4041,
    title: 'Quicksort',
    accentColor: PALETTE.accentAmber,
    secondaryColor: PALETTE.accentSlate,
  });
  algo.bake(totalFrames);

  // 4. Bottom-Right: NeuralNetViz ('xor')
  const nn = new NeuralNetViz({
    id: 'sim_xor',
    dataset: 'xor',
    layers: [2, 4, 1],
    activation: 'tanh',
    optimizer: 'adam',
    learningRate: 0.08,
    epochsPerFrame: 2,
    sampleCount: 48,
    x: 340,
    y: 175,
    width: 520,
    height: 250,
    durationInFrames: totalFrames,
    fps,
    seed: 5051,
    title: 'Mạng nơ-ron XOR',
    positiveColor: PALETTE.accentAmber,
    negativeColor: PALETTE.accentSlate,
  });
  nn.bake(totalFrames);

  stage.add(algo, nn);

  // Bind deterministic spatial SFX onto Timeline / AudioEventGraph
  physics.bindSfx(timeline, { camera, minIntervalSec: 0.05 });
  agentSim.bindSfx(timeline, { camera, minIntervalSec: 0.08 });
  algo.bindSfx(timeline, { camera, pitchMode: 'pentatonic', minIntervalSec: 0.05 });
  nn.bindSfx(timeline, { camera, minIntervalSec: 0.12 });

  // Expose physics trace hash on globalThis for Node-vs-Chrome collider invariance check
  globalThis.__w5m2LastPhysicsHash = physics.trace.computeHash();
}
`;
}

describe('W5-M2 Wave 2C Real Chrome CDP Simulation Integration', () => {
  it('VisualAuditor geometry audit integrates getAuditSubBounds, SAFE_MARGIN_ERROR_TYPES, and collectNodeChromaticColors for all 7 W5-M2 classes', () => {
    const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const timeline = new Timeline({ fps: 60, duration: 2 });
    timeline.registerRoot(stage.root);
    timeline.registerRoot(stage.hud);

    const agentSim = new AgentSim2D({
      id: 'audit_sir',
      mode: 'sir',
      agentCount: 20,
      x: -450,
      y: -180,
      width: 240,
      height: 200,
      durationInFrames: 60,
      seed: 11,
      stateColors: [PALETTE.inkPure, PALETTE.accentAmber, PALETTE.accentSlate],
    });
    agentSim.bake(60);

    const kde = new KdePlot({
      id: 'audit_kde',
      source: agentSim,
      x: 0,
      y: -180,
      width: 240,
      height: 200,
      curveColor: PALETTE.accentSlate,
      fillColor: PALETTE.accentSlate,
      meanColor: PALETTE.accentAmber,
    });

    const hist = new LiveHistogram({
      id: 'audit_hist',
      source: agentSim,
      x: 450,
      y: -180,
      width: 240,
      height: 200,
      barColor: PALETTE.ink,
      highlightColor: PALETTE.accentAmber,
      meanColor: PALETTE.accentAmber,
    });

    const stacked = new StackedAreaSeries({
      id: 'audit_stacked',
      source: agentSim,
      x: -450,
      y: 180,
      width: 240,
      height: 200,
      durationInFrames: 60,
      colors: [PALETTE.ink, PALETTE.accentAmber, PALETTE.accentSlate],
    });

    const algo = new AlgoTrace({
      id: 'audit_algo',
      algorithm: 'quicksort',
      values: [5, 2, 4, 1, 3],
      x: 0,
      y: 180,
      width: 280,
      height: 200,
      durationInFrames: 60,
      seed: 12,
      accentColor: PALETTE.accentAmber,
      secondaryColor: PALETTE.accentSlate,
    });
    algo.bake(60);

    const nn = new NeuralNetViz({
      id: 'audit_nn',
      dataset: 'xor',
      layers: [2, 3, 1],
      epochsPerFrame: 1,
      sampleCount: 24,
      x: 450,
      y: 180,
      width: 320,
      height: 200,
      durationInFrames: 60,
      seed: 13,
      positiveColor: PALETTE.accentAmber,
      negativeColor: PALETTE.accentSlate,
    });
    nn.bake(60);

    stage.add(agentSim, kde, hist, stacked, algo, nn);
    timeline.bake();

    const cleanRes = auditSceneGeometry(stage, timeline, [0, 30]);
    assert.equal(cleanRes.passed, true, `Expected clean W5-M2 geometry audit, got: ${JSON.stringify(cleanRes.violations)}`);
    assert.equal(cleanRes.geometryPerFrame[1].accents.length, 2);

    // Every one of these nodes must expose mapped auditSubBounds on geometryPerFrame
    for (const id of ['audit_sir', 'audit_kde', 'audit_hist', 'audit_stacked', 'audit_algo', 'audit_nn']) {
      const nodeRec = cleanRes.geometryPerFrame[1].nodes.find((n) => n.id === id);
      assert.ok(nodeRec, `Missing geometry record for ${id}`);
      assert.ok(Array.isArray(nodeRec.auditSubBounds) && nodeRec.auditSubBounds.length > 0, `Expected auditSubBounds on ${id}`);
    }

    // Pushing a SAFE_MARGIN_ERROR_TYPES node (AlgoTrace) into the safe margin must produce severity='error'
    algo.x = -760;
    const marginRes = auditSceneGeometry(stage, { frame: 15 });
    const marginErr = marginRes.violations.find((v) => v.rule === 'safe-margin' && v.nodeIds.includes('audit_algo'));
    assert.ok(marginErr, 'Expected safe-margin violation when AlgoTrace violates safeX');
    assert.equal(marginErr.severity, 'error', 'AlgoTrace must be in SAFE_MARGIN_ERROR_TYPES (severity=error)');

    // Adding a 3rd chromatic accent via KdePlot curveColor must trigger accent-budget error
    algo.x = 0;
    kde.curveColor = '#ef4444';
    const accentRes = auditSceneGeometry(stage, { frame: 15 });
    const accentErr = accentRes.violations.find((v) => v.rule === 'accent-budget');
    assert.ok(accentErr, 'Expected accent-budget error when KdePlot introduces 3rd chromatic color');
    assert.equal(accentErr.severity, 'error');

    // PhysicsWorld2D sub-bound escaping viewport triggers clipping via getAuditSubBounds
    const pStage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const pTimeline = new Timeline({ fps: 60, duration: 1 });
    pTimeline.registerRoot(pStage.root);
    const escapedWorld = new PhysicsWorld2D({
      id: 'escaped_phys',
      x: 0,
      y: 0,
      bounds: { x: -200, y: -150, width: 400, height: 300 },
      gravity: { x: 0, y: 0 },
      durationInFrames: 20,
      seed: 99,
    });
    escapedWorld.addBody({
      id: 'flyer',
      shape: 'circle',
      radius: 20,
      x: 980, // outside 1920/2 = 960 viewport edge while parent bounds stays centered!
      y: 0,
      mass: 1,
    });
    escapedWorld.bake(20);
    pStage.add(escapedWorld);
    pTimeline.bake();

    const clipRes = auditSceneGeometry(pStage, pTimeline, [0]);
    const clipErr = clipRes.violations.find((v) => v.rule === 'clipping' && v.nodeIds.includes('escaped_phys'));
    assert.ok(clipErr, 'Expected getAuditSubBounds to catch escaped PhysicsWorld2D body clipping viewport');
    assert.equal(clipErr.details.subBoundId, 'flyer');
  });

  it('verifies chaos-seek pixel-hash invariance (0->120->30->120), VisualAuditor pass, Node-vs-Chrome collider hash equality, and OfflineMixer spatial stereo PCM in real Headless Chrome', async () => {
    await withTempWorkspace('fremion-w5m2-e2e-', async (dir) => {
      const scenePath = path.join(dir, 'w5m2-showcase.mjs');
      const source = buildShowcaseSceneSource();
      await fs.writeFile(scenePath, source, 'utf8');

      // 1. Node-side setup: get PhysicsWorld2D SimTrace hash + mix OfflineMixer stereo PCM
      const sceneDef = await loadSceneDefinition(scenePath);
      const nodeTimeline = new Timeline({
        fps: sceneDef.fps,
        duration: sceneDef.durationInFrames / sceneDef.fps,
      });
      const audioBridge = createTimelineAudioBridge(nodeTimeline);
      const comp = new Composition(sceneDef);
      const nodeCtx = await comp.setup({}, { timeline: nodeTimeline, audio: audioBridge });
      comp.evaluate(0, nodeCtx);

      const nodePhysicsHash = globalThis.__w5m2LastPhysicsHash;
      assert.match(nodePhysicsHash, /^[0-9a-f]{16}$/);

      // Mix deterministic stereo PCM via OfflineMixer
      const durationSec = sceneDef.durationInFrames / sceneDef.fps;
      const mixer1 = new OfflineMixer({ sampleRate: 48000 });
      const mix1 = await mixer1.mix(nodeTimeline, { durationSec });
      const mixer2 = new OfflineMixer({ sampleRate: 48000 });
      const mix2 = await mixer2.mix(nodeTimeline, { durationSec });

      assert.ok(mix1.left.length > 0 && mix1.left.length === mix1.right.length);
      let peakL = 0;
      let peakR = 0;
      let stereoDiff = 0;
      let maxSample = 0;
      for (let i = 0; i < mix1.left.length; i++) {
        const l = mix1.left[i];
        const r = mix1.right[i];
        assert.equal(l, mix2.left[i], `OfflineMixer left sample ${i} must be deterministic`);
        assert.equal(r, mix2.right[i], `OfflineMixer right sample ${i} must be deterministic`);
        const al = Math.abs(l);
        const ar = Math.abs(r);
        if (al > peakL) peakL = al;
        if (ar > peakR) peakR = ar;
        if (al > maxSample) maxSample = al;
        if (ar > maxSample) maxSample = ar;
        stereoDiff += Math.abs(l - r);
      }
      assert.ok(peakL > 0.01 && peakR > 0.01, `Expected non-silent stereo PCM from bindSfx(), got peakL=${peakL}, peakR=${peakR}`);
      assert.ok(maxSample <= 1.0 + 1e-6, `Expected clipping-free PCM (<= 1.0), got peak=${maxSample}`);
      assert.ok(stereoDiff > 1.0, `Expected spatial stereo panning difference (L != R) from bindSfx(), got diff=${stereoDiff}`);

      // 2. Real Chrome CDP (single browser session):
      //    - Verify PhysicsWorld2D.addColliderFromNode() SimTrace.computeHash() matches Node bit-identically
      //    - Verify chaos-seek 0 -> 120 -> 30 -> 120 produces bit-identical SHA-256 pixel hash at frame 120
      let harness = null;
      let cdp = null;
      try {
        harness = await startRenderHarnessServer({ sceneDef });
        cdp = await launchCdpBrowser({ width: sceneDef.width, height: sceneDef.height });
        await cdp.navigate(`${harness.baseUrl}/__render_harness.html`);
        const chromePhysicsHash = await cdp.evaluate(async () => {
          const [{ Composition }, { Timeline }, { createTimelineAudioBridge }, sceneMod] = await Promise.all([
            import('/src/core/composition.js'),
            import('/src/core/timeline.js'),
            import('/src/audio/offline-mixer.js'),
            import('/__render_scene.js'),
          ]);
          const def = sceneMod.default ?? sceneMod;
          const tl = new Timeline({ fps: def.fps, duration: def.durationInFrames / def.fps });
          const compInChrome = new Composition(def);
          const ctxInChrome = await compInChrome.setup({}, {
            mathLayer: document.getElementById('fm-math-layer'),
            timeline: tl,
            audio: createTimelineAudioBridge(tl),
            readyOptions: { checkFonts: true, checkMedia: true },
          });
          if (document.fonts?.ready) await document.fonts.ready;
          const canvas = document.getElementById('fm-stage');
          const canvasCtx = canvas.getContext('2d');
          window.__w5m2RenderAt = async (f) => {
            compInChrome.evaluate(f, ctxInChrome);
            ctxInChrome.stage.renderFrame(canvasCtx, f / compInChrome.fps, { frame: f });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          };
          return globalThis.__w5m2LastPhysicsHash;
        });

        assert.equal(
          chromePhysicsHash,
          nodePhysicsHash,
          'PhysicsWorld2D.addColliderFromNode() SimTrace.computeHash() must be bit-identical between Node and Chrome',
        );

        const captureAt = async (f) => {
          await cdp.evaluate((frame) => window.__w5m2RenderAt(frame), f);
          return cdp.captureScreenshot({ format: 'png', optimizeForSpeed: true });
        };

        const hash0 = sha256(await captureAt(0));
        const hash120Forward = sha256(await captureAt(120));
        const hash30Back = sha256(await captureAt(30));
        const hash120Return = sha256(await captureAt(120));

        assert.notEqual(hash0, hash120Forward, 'Frame 120 must visibly evolve from frame 0');
        assert.notEqual(hash30Back, hash120Forward, 'Frame 30 must differ from frame 120');
        assert.equal(
          hash120Forward,
          hash120Return,
          'Chaos seek (0 -> 120 -> 30 -> 120) must produce bit-identical SHA-256 pixel hash at frame 120',
        );
      } finally {
        if (cdp) await cdp.close();
        if (harness) await harness.close();
      }

      // 3. Real Chrome VisualAuditor 2-Pass QA on the rendered showcase scene
      const auditReport = await runVisualAudit(scenePath, {
        frames: [0, 60, 120],
      });
      const errorViolations = auditReport.violations.filter((v) => v.severity === 'error');
      assert.equal(
        auditReport.passed,
        true,
        `VisualAuditor must pass cleanly on W5-M2 showcase, got error violations: ${JSON.stringify(errorViolations, null, 2)}`,
      );
      assert.equal(errorViolations.filter((v) => v.rule === 'safe-margin').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'overlap').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'contrast').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'negative-space').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'clipping').length, 0);
      assert.ok(auditReport.metrics.minNegativeSpaceRatio >= 0.60, `Expected negative space >= 0.60, got ${auditReport.metrics.minNegativeSpaceRatio}`);
    });
  });
});

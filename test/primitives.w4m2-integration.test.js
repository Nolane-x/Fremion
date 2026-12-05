import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as Fremion from '../src/index.js';
import { verifyMuxedMp4 } from '../src/render/ffmpeg-muxer.js';
import { renderSceneToMp4 } from '../src/render/headless-renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function findNodeById(root, id) {
  if (!root) return null;
  if (root.id === id) return root;
  if (Array.isArray(root.children)) {
    for (const child of root.children) {
      const found = findNodeById(child, id);
      if (found) return found;
    }
  }
  return null;
}

test('src/index.js exports all W4-M2 primitives, core helpers, and preserves browser-safety', async () => {
  const expectedSymbols = [
    'INK_MODES', 'computeVariableWidthStroke', 'InkStroke',
    'matchMathTokens', 'TransformMatchingMath', 'transformMatchingMath',
    'CODE_LANGUAGES', 'CODE_THEMES', 'tokenizeCode', 'patienceDiff', 'CodeBlock',
    'flattenPathToPolylines', 'resampleRing', 'alignRingRotation', 'alignContours', 'morphPaths', 'MorphShape',
    'ImpactFrameFX', 'ShutterMotionBlur', 'ZoomedLens', 'ShowPassingFlash',
    'scheduleImpactFrames', 'showPassingFlash',
    'TransitionSeries', 'TRANSITION_PRESETS', 'quantizeFrame', 'quantizeTime',
  ];

  for (const sym of expectedSymbols) {
    assert.ok(sym in Fremion, `Expected "${sym}" to be exported from src/index.js`);
    assert.notEqual(Fremion[sym], undefined, `Export "${sym}" must not be undefined`);
  }

  const indexCode = await fs.readFile(path.join(REPO_ROOT, 'src', 'index.js'), 'utf8');
  assert.doesNotMatch(indexCode, /from\s+['"]node:/);
  assert.doesNotMatch(indexCode, /from\s+['"]\.\/(?:render|studio)\//);
});

test('ExcalidrawCodec round-trips all W4-M2 atomic and InkStroke nodes cleanly', async () => {
  const stage = new Fremion.Stage({ width: 1920, height: 1080, fps: 60 });
  const timeline = new Fremion.Timeline({ fps: 60, duration: 2 });
  timeline.registerRoot(stage.root);
  timeline.registerRoot(stage.hud);

  const ink = new Fremion.InkStroke({
    id: 'w4_ink',
    x: -420,
    y: -220,
    mode: 'ink',
    points: [
      { x: -100, y: -15, pressure: 0.35 },
      { x: 0, y: 12, pressure: 0.9 },
      { x: 100, y: -10, pressure: 0.45 },
    ],
    color: Fremion.PALETTE.inkPure,
    size: 12,
    wobble: 1.1,
    seed: 91,
  });

  const highlighter = new Fremion.InkStroke({
    id: 'w4_hl',
    x: -420,
    y: -140,
    mode: 'highlighter',
    points: [{ x: -90, y: 0 }, { x: 90, y: 0 }],
    color: Fremion.PALETTE.accentAmber,
    size: 26,
  });

  const tmath = new Fremion.TransformMatchingMath({
    id: 'w4_tmath',
    x: -400,
    y: 0,
    source: '{{a}} + {{b}} = {{c}}',
    target: '{{a}} = {{c}} - {{b}}',
    progress: 0.5,
    pathArc: 0.4,
    fontSize: 38,
    color: Fremion.PALETTE.inkPure,
  });

  const code = new Fremion.CodeBlock({
    id: 'w4_code',
    x: -400,
    y: 220,
    language: 'ts',
    code: 'const s: number = 1;\n// Tổng hợp dữ liệu NFC',
    focusLines: [2],
    fontSize: 22,
  });

  const morph = new Fremion.MorphShape({
    id: 'w4_morph',
    x: 340,
    y: -180,
    from: Fremion.VectorPath.rect(-50, -40, 100, 80, { stroke: Fremion.PALETTE.inkPure, strokeWidth: 3 }),
    to: Fremion.VectorPath.circle(48, { stroke: Fremion.PALETTE.inkPure, strokeWidth: 3 }),
    morphProgress: 0.5,
  });

  const flash = new Fremion.ShowPassingFlash({
    id: 'w4_flash',
    x: 340,
    y: -20,
    targetPath: Fremion.VectorPath.line(-120, 0, 120, 0),
    progress: 0.5,
    flashWidth: 0.25,
    color: Fremion.PALETTE.accentAmber,
  });

  const lens = new Fremion.ZoomedLens({
    id: 'w4_lens',
    x: 340,
    y: 180,
    sourceX: 340,
    sourceY: -180,
    width: 240,
    height: 150,
    magnification: 2.2,
    borderColor: Fremion.PALETTE.accentAmber,
  });

  const impact = new Fremion.ImpactFrameFX({
    id: 'w4_impact',
    startFrame: 12,
    durationFrames: 2,
    rayCount: 16,
    seed: 55,
  });

  const blur = new Fremion.ShutterMotionBlur({
    id: 'w4_blur',
    timeline,
    samples: 5,
    shutterAngle: 180,
    mode: 'directional',
  });
  blur.add(Fremion.VectorPath.rect(-20, -20, 40, 40, { id: 'blur_inner_child' }));

  stage.add(ink, highlighter, tmath, code, morph, flash, lens, impact, blur);
  timeline.bake();
  timeline.evaluateFrame(0);

  const ex1 = Fremion.sceneToExcalidraw(stage, timeline, { frame: 0, includeMeta: true });
  const inkEl = ex1.elements.find((e) => e.id === 'w4_ink');
  assert.ok(inkEl, 'InkStroke should serialize into Excalidraw elements');
  assert.equal(inkEl.type, 'freedraw');
  assert.equal(inkEl.customData?.fremion?.nodeType, 'InkStroke');

  // ATOMIC_COMPOSITE_TYPES suppresses child recursion for ShutterMotionBlur
  assert.equal(ex1.elements.some((e) => e.id === 'blur_inner_child'), false);

  const spec = Fremion.excalidrawToSceneSpec(ex1);
  const generatedCode = Fremion.generateSceneModule(spec);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w4m2-bridge-'));
  try {
    const sceneFile = path.join(tmpDir, 'w4m2-roundtrip.mjs');
    await fs.writeFile(sceneFile, generatedCode, 'utf8');
    const mod = await import(pathToFileURL(sceneFile).href);
    const comp = new Fremion.Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);

    const expectedTypes = [
      ['w4_ink', 'InkStroke'],
      ['w4_hl', 'InkStroke'],
      ['w4_tmath', 'TransformMatchingMath'],
      ['w4_code', 'CodeBlock'],
      ['w4_morph', 'MorphShape'],
      ['w4_flash', 'ShowPassingFlash'],
      ['w4_lens', 'ZoomedLens'],
      ['w4_impact', 'ImpactFrameFX'],
      ['w4_blur', 'ShutterMotionBlur'],
    ];

    for (const [id, ctorName] of expectedTypes) {
      const node = findNodeById(ctx.stage.root, id);
      assert.ok(node, `Missing round-tripped node "${id}"`);
      assert.equal(node.constructor.name, ctorName, `Expected "${id}" to reconstruct as ${ctorName}`);
    }

    const rtInk = findNodeById(ctx.stage.root, 'w4_ink');
    assert.equal(rtInk.mode, 'ink');
    assert.equal(rtInk.wobble, 1.1);
    assert.equal(rtInk.points.length, 3);
    assert.ok(Math.abs(rtInk.points[1].pressure - 0.9) < 1e-3);

    const rtCode = findNodeById(ctx.stage.root, 'w4_code');
    assert.equal(rtCode.language, 'ts');
    assert.equal(rtCode.code, 'const s: number = 1;\n// Tổng hợp dữ liệu NFC'.normalize('NFC'));
    assert.deepEqual(rtCode.focusLines, [2]);

    const rtMath = findNodeById(ctx.stage.root, 'w4_tmath');
    assert.equal(rtMath._sourceExpr.latex, '{{a}} + {{b}} = {{c}}');
    assert.equal(rtMath._targetExpr.latex, '{{a}} = {{c}} - {{b}}');
    assert.equal(rtMath.progress, 0.5);

    const rtLens = findNodeById(ctx.stage.root, 'w4_lens');
    assert.equal(rtLens.magnification, 2.2);

    const ex2 = Fremion.sceneToExcalidraw(ctx.stage, ctx.timeline, { frame: 0, includeMeta: true });
    assert.equal(ex2.elements.length, ex1.elements.length);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

function buildW4M2ShowcaseSource(indexUrl) {
  return `import {
  PALETTE,
  Group,
  TextNode,
  VectorPath,
  InkStroke,
  TransformMatchingMath,
  transformMatchingMath,
  CodeBlock,
  MorphShape,
  ImpactFrameFX,
  ShutterMotionBlur,
  ZoomedLens,
  showPassingFlash,
  scheduleImpactFrames,
} from ${JSON.stringify(indexUrl)};

export const id = 'w4m2-cinema-showcase';
export const width = 1280;
export const height = 720;
export const fps = 30;
export const durationInFrames = 18;
export const defaultProps = {};

export async function setup(ctx) {
  const { stage, timeline } = ctx;

  // 1. TransitionSeries across non-overlapping editorial headers
  const headerA = new TextNode({
    id: 'header_a',
    text: 'Đạo hàm & Hình thái'.normalize('NFC'),
    x: -180,
    y: -235,
    fontSize: 28,
    color: PALETTE.inkPure,
  });
  const headerB = new TextNode({
    id: 'header_b',
    text: 'Tích phân & Quang học'.normalize('NFC'),
    x: 180,
    y: -235,
    fontSize: 28,
    color: PALETTE.inkPure,
  });

  const ts = ctx.createTransitionSeries();
  ts.add({ durationInFrames: 11, node: headerA })
    .add({
      durationInFrames: 10,
      node: headerB,
      transition: { type: 'crossfade', durationInFrames: 3, ease: 'linear', sfx: 'whoosh' },
    });

  // 2. InkStroke (ink + highlighter)
  const inkStroke = new InkStroke({
    id: 'showcase_ink',
    x: -260,
    y: -160,
    mode: 'ink',
    points: [
      { x: -110, y: 4, pressure: 0.35 },
      { x: -35, y: -10, pressure: 0.85 },
      { x: 35, y: 8, pressure: 0.9 },
      { x: 110, y: -4, pressure: 0.4 },
    ],
    color: PALETTE.inkPure,
    size: 9,
    wobble: 1.0,
    seed: 42,
    drawProgress: 1,
  });

  const inkHighlighter = new InkStroke({
    id: 'showcase_highlighter',
    x: -260,
    y: -160,
    mode: 'highlighter',
    points: [
      { x: -105, y: 0 },
      { x: 105, y: 0 },
    ],
    color: PALETTE.accentAmber,
    size: 24,
    opacity: 0.34,
  });

  // 3. TransformMatchingMath (#fm-math-layer)
  const tmath = new TransformMatchingMath({
    id: 'showcase_tmath',
    x: -260,
    y: -65,
    source: '{{x}}^2 + {{y}} = {{r}}',
    target: '{{y}} = {{r}} - {{x}}^2',
    fontSize: 32,
    color: PALETTE.inkPure,
    pathArc: 0.35,
    renderGate: ctx.renderGate,
  });
  transformMatchingMath(timeline, tmath, null, { at: 0.05, duration: 0.45, ease: 'power2.inOut', sfx: 'chime' });

  // 4. CodeBlock (1 keyword hue #60A5FA + 1 focus hue #EAB308 => <= 2 accents)
  const codeBlock = new CodeBlock({
    id: 'showcase_code',
    x: -260,
    y: 115,
    language: 'js',
    code: 'const v = x * x;\\n// Biến đổi đại số',
    fontSize: 18,
    padding: 16,
    focusLines: [1],
    focusBarColor: PALETTE.accentAmber,
  });

  // 5. MorphShape inside ShutterMotionBlur with 12fps stepped cadence
  const morphShape = new MorphShape({
    id: 'showcase_morph',
    x: 220,
    y: -100,
    fpsStep: 12,
    from: VectorPath.rect(-45, -35, 90, 70, { stroke: PALETTE.inkPure, strokeWidth: 3 }),
    to: VectorPath.circle(44, { stroke: PALETTE.inkPure, strokeWidth: 3 }),
    morphProgress: 0,
  });
  timeline.to(morphShape, { morphProgress: 1, x: 280 }, { at: 0, duration: 0.55, ease: 'power2.inOut', sfx: 'pen' });

  const shutterBlur = new ShutterMotionBlur({
    id: 'showcase_shutter',
    timeline,
    samples: 4,
    shutterAngle: 180,
    mode: 'accumulation',
  });
  shutterBlur.add(morphShape);

  // 6. ShowPassingFlash sweep
  const guideLine = VectorPath.line(130, 15, 410, 15, {
    id: 'showcase_guide',
    stroke: PALETTE.inkMuted,
    strokeWidth: 2,
  });
  const passingFlash = showPassingFlash(timeline, guideLine, {
    at: 0.05,
    duration: 0.5,
    flashWidth: 0.25,
    color: PALETTE.accentAmber,
    sfx: 'click',
  });
  passingFlash.id = 'showcase_passing_flash';

  // 7. ZoomedLens inset window
  const zoomedLens = new ZoomedLens({
    id: 'showcase_lens',
    x: 280,
    y: 145,
    width: 220,
    height: 130,
    sourceX: 250,
    sourceY: -100,
    magnification: 2.0,
    borderColor: PALETTE.accentAmber,
    reticleColor: PALETTE.accentAmber,
    shape: 'rounded',
    showReticle: true,
    showTether: true,
  });

  // 8. ImpactFrameFX (fires on frames 5 and 6)
  const impactFx = new ImpactFrameFX({
    id: 'showcase_impact',
    width,
    height,
    durationFrames: 2,
    rayCount: 24,
    insetMargin: 6,
    seed: 77,
  });
  scheduleImpactFrames(timeline, impactFx, { at: 5 / fps, hitStopFrames: 0, sfx: 'impact' });

  stage.add(
    impactFx,
    headerA,
    headerB,
    inkHighlighter,
    inkStroke,
    tmath,
    codeBlock,
    shutterBlur,
    guideLine,
    passingFlash,
  );
  stage.addHud(zoomedLens);
}
`;
}

test('W4-M2 Showcase passes Headless Chrome CDP VisualAuditor and renders valid H.264/AAC MP4', { timeout: 120_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w4m2-e2e-'));
  const indexUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
  const sceneFile = path.join(tmpDir, 'w4m2-showcase.mjs');
  const mp4Path = path.join(tmpDir, 'w4m2-showcase.mp4');

  try {
    await fs.writeFile(sceneFile, buildW4M2ShowcaseSource(indexUrl), 'utf8');

    // Audit across pre-impact, mid-transition (frame 8), post-impact, and end frames
    const audit = await Fremion.runVisualAudit(sceneFile, {
      frames: [0, 3, 8, 12, 17],
    });
    assert.equal(
      audit.passed,
      true,
      `VisualAuditor failed with violations: ${JSON.stringify(audit.violations, null, 2)}`,
    );
    assert.equal(audit.violations.length, 0, `Expected 0 violations, got: ${JSON.stringify(audit.violations)}`);
    assert.ok(audit.metrics.minNegativeSpaceRatio >= 0.60, `Expected >= 0.60 negative space, got ${audit.metrics.minNegativeSpaceRatio}`);
    assert.ok(audit.metrics.maxOverlapAreaPx <= 4, `Expected <= 4 overlap px^2, got ${audit.metrics.maxOverlapAreaPx}`);
    assert.ok(audit.metrics.minContrast >= 4.5, `Expected >= 4.5 WCAG contrast, got ${audit.metrics.minContrast}`);

    // Render full 18-frame MP4 (exercising ImpactFrameFX frames 5 & 6 + ShutterMotionBlur + all primitives)
    const renderRes = await renderSceneToMp4(sceneFile, {
      outPath: mp4Path,
      width: 1280,
      height: 720,
      fps: 30,
      range: { start: 0, end: 17 },
    });
    assert.equal(renderRes.durationInFrames, 18);
    // ImpactFrameFX + ShutterMotionBlur trigger isDynamicNode -> dedup never reuses cached frames across impact/blur
    assert.equal(renderRes.stats.reusedFrames, 0);

    const probe = await verifyMuxedMp4(mp4Path, {
      width: 1280,
      height: 720,
      fps: 30,
    });
    assert.equal(probe.videoCodec, 'h264');
    assert.equal(probe.pixFmt, 'yuv420p');
    assert.equal(probe.audioCodec, 'aac');
    assert.equal(probe.sampleRate, 48000);
    assert.equal(probe.channels, 2);
    assert.equal(probe.nbFrames, 18);
    assert.ok(probe.avSyncDelta <= 0.1, `Expected avSyncDelta <= 0.1s, got ${probe.avSyncDelta}`);
    console.log('[W4-M2 Showcase Metrics]', JSON.stringify({
      auditMetrics: audit.metrics,
      mp4Probe: {
        resolution: probe.resolution,
        fps: probe.fps,
        nbFrames: probe.nbFrames,
        videoCodec: probe.videoCodec,
        pixFmt: probe.pixFmt,
        audioCodec: probe.audioCodec,
        sampleRate: probe.sampleRate,
        channels: probe.channels,
        avSyncDelta: probe.avSyncDelta,
      },
      renderStats: renderRes.stats,
    }));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

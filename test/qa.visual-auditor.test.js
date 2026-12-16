import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';
import { TextNode } from '../src/primitives/text-node.js';
import { MathExpr } from '../src/primitives/math-expr.js';
import { TransformMatchingMath, MathDerivation } from '../src/primitives/transform-matching-math.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { HighlightBox, CrossOut, Callout, Underbrace } from '../src/primitives/annotations.js';
import { Axes } from '../src/primitives/axes.js';
import { Table } from '../src/primitives/table.js';
import { TimelineRuler } from '../src/primitives/timeline-ruler.js';
import { Particles } from '../src/primitives/particles.js';
import { PhysicsWorld2D } from '../src/sim/physics-world-2d.js';

import {
  auditSceneGeometry,
  auditVisualMomentum,
  auditCanvasPixels,
  auditRenderedFrames,
  runVisualAudit,
  parsePngBuffer,
  computeContrastRatio,
  checkEdgeBleed,
} from '../src/qa/visual-auditor.js';
import { MultiPlaneMedia } from '../src/primitives/multi-plane-media.js';
import { EditorialCallout } from '../src/primitives/editorial-kit.js';
import { applySidecarsToScene } from '../src/render/headless-renderer.js';
import { SpringRibbon } from '../src/primitives/spring-ribbon.js';
import { SmearWedge } from '../src/primitives/motion-fx.js';
import { VectorField2D } from '../src/primitives/vector-field-2d.js';
import { Iso3D } from '../src/primitives/iso3d.js';
import { GeoMap2D } from '../src/primitives/geo-map-2d.js';

import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { makePngBuffer } from './e2e/lib/fixtures.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

test('visual-auditor.js obeys browser-safety invariants (zero static node: imports, zero Math.random, zero Georgia)', async () => {
  const srcPath = path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js');
  const code = await fs.readFile(srcPath, 'utf8');

  assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(code), false, 'Must not contain top-level static node:* imports');
  assert.equal(/\bMath\.random\s*\(/.test(code), false, 'Must not use Math.random()');
  assert.equal(/\bGeorgia\b/.test(code), false, 'Must not reference Georgia font');

  assert.equal(typeof auditSceneGeometry, 'function');
  assert.equal(typeof auditCanvasPixels, 'function');
  assert.equal(typeof auditRenderedFrames, 'function');
  assert.equal(typeof runVisualAudit, 'function');
  assert.equal(typeof parsePngBuffer, 'function');
  assert.equal(typeof computeContrastRatio, 'function');
  assert.equal(typeof checkEdgeBleed, 'function');
});

test('Pass 1 auditSceneGeometry validates arguments and sorts/deduplicates frames', () => {
  const stage = new Stage();
  const timeline = new Timeline({ fps: 60, duration: 2 });
  timeline.registerRoot(stage.root);
  timeline.registerRoot(stage.hud);
  timeline.bake();

  assert.throws(() => auditSceneGeometry(null, timeline, [0]), TypeError);
  assert.throws(() => auditSceneGeometry(stage, null, [0]), TypeError);
  assert.throws(() => auditSceneGeometry(stage, timeline, [-1]), RangeError);
  assert.throws(() => auditSceneGeometry(stage, timeline, [1.5]), RangeError);
  assert.throws(() => auditSceneGeometry(stage, timeline, '0'), TypeError);

  const res = auditSceneGeometry(stage, timeline, [60, 0, 60, 30]);
  assert.deepEqual(res.sampledFrames, [0, 30, 60]);
  assert.equal(res.passed, true);
  assert.equal(res.metrics.minNegativeSpaceRatio, 1);
  assert.equal(res.metrics.maxOverlapAreaPx, 0);

  const emptyFramesRes = auditSceneGeometry(stage, timeline, []);
  assert.deepEqual(emptyFramesRes.sampledFrames, [0]);
});

test('Pass 1 auditSceneGeometry shorthand { frame } / { frames } / { timeline } overload and error validation', () => {
  const stage = new Stage();
  const title = new TextNode({ id: 'sh_title', text: 'Đạo hàm & Tích phân', x: 0, y: -160, fontSize: 44, color: PALETTE.inkPure });
  const eq = new MathExpr({ id: 'sh_math', latex: 'f\'(x) = 2x', x: 0, y: 20, fontSize: 40, color: PALETTE.ink });
  stage.add(title, eq);

  // Shorthand without timeline audits live stage state cleanly
  const cleanRes = auditSceneGeometry(stage, { frame: 0 });
  assert.equal(cleanRes.passed, true, `Expected shorthand pass, got ${JSON.stringify(cleanRes.violations)}`);
  assert.deepEqual(cleanRes.sampledFrames, [0]);
  assert.equal(cleanRes.geometryPerFrame[0].nodes.length, 2);

  // Shorthand detects geometry overlap without a Timeline
  const overlapNode = new TextNode({ id: 'sh_overlap', text: 'Chồng lấn', x: 0, y: -160, fontSize: 44, color: PALETTE.inkPure });
  stage.add(overlapNode);
  const overlapRes = auditSceneGeometry(stage, { frames: [12, 0, 12] });
  assert.equal(overlapRes.passed, false);
  assert.deepEqual(overlapRes.sampledFrames, [0, 12]);
  assert.ok(overlapRes.violations.some((v) => v.rule === 'overlap' && v.nodeIds.includes('sh_title') && v.nodeIds.includes('sh_overlap')));

  // Shorthand with explicit timeline evaluates timeline at requested frame
  const stageTl = new Stage();
  const tl = new Timeline({ fps: 60, duration: 2 });
  tl.registerRoot(stageTl.root);
  const animated = new TextNode({ id: 'sh_anim', text: 'Hiển thị', x: 0, y: 0, fontSize: 44, opacity: 0, color: PALETTE.inkPure });
  stageTl.add(animated);
  tl.to(animated, { opacity: 1 }, { at: 0, duration: 0.5 });
  tl.bake();

  const at0 = auditSceneGeometry(stageTl, { timeline: tl, frame: 0 });
  assert.equal(at0.geometryPerFrame[0].nodes.length, 0);
  const at30 = auditSceneGeometry(stageTl, { timeline: tl, frame: 30 });
  assert.equal(at30.geometryPerFrame[0].nodes.length, 1);

  // Error conditions: null, missing keys, invalid timeline, negative/non-integer frames
  assert.throws(() => auditSceneGeometry(stage, null, [0]), TypeError);
  assert.throws(() => auditSceneGeometry(stage, { foo: 1 }), TypeError);
  assert.throws(() => auditSceneGeometry(stage, { timeline: { notATimeline: true }, frame: 0 }), TypeError);
  assert.throws(() => auditSceneGeometry(stage, { frame: -1 }), RangeError);
  assert.throws(() => auditSceneGeometry(stage, { frame: 1.5 }), RangeError);
  assert.throws(() => auditSceneGeometry(stage, { frames: [-2] }), RangeError);
  assert.throws(() => auditSceneGeometry(stage, { frames: '0' }), TypeError);
});

test('Pass 2 browser-safe auditCanvasPixels checks edge-bleed, Canvas2D contrast, and DOM math opacity-scaled contrast', () => {
  const makeRgbaBuffer = (w, h, bg = [6, 6, 8, 255], rects = [], Clamped = Uint8ClampedArray) => {
    const buf = new Clamped(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      buf[o] = bg[0];
      buf[o + 1] = bg[1];
      buf[o + 2] = bg[2];
      buf[o + 3] = bg[3];
    }
    for (const r of rects) {
      const x0 = Math.max(0, Math.floor(r.x));
      const y0 = Math.max(0, Math.floor(r.y));
      const x1 = Math.min(w, Math.ceil(r.x + r.width));
      const y1 = Math.min(h, Math.ceil(r.y + r.height));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const o = (y * w + x) * 4;
          buf[o] = r.rgba[0];
          buf[o + 1] = r.rgba[1];
          buf[o + 2] = r.rgba[2];
          buf[o + 3] = r.rgba[3];
        }
      }
    }
    return buf;
  };

  // Input validation
  assert.throws(() => auditCanvasPixels(null), TypeError);
  assert.throws(() => auditCanvasPixels({}), TypeError);
  assert.throws(() => auditCanvasPixels({ width: 0, height: 10, rgbaBuffer: new Uint8Array(0) }), RangeError);
  assert.throws(() => auditCanvasPixels({ width: 10, height: 10, rgbaBuffer: 'bad' }), TypeError);
  assert.throws(() => auditCanvasPixels({ width: 10, height: 10, rgbaBuffer: new Uint8Array(10) }), RangeError);

  // 1. Clean RGBA buffer + Canvas2D TextNode passes
  const cleanRgba = makeRgbaBuffer(100, 100, [6, 6, 8, 255], [
    { x: 20, y: 20, width: 60, height: 24, rgba: [245, 245, 247, 255] },
  ]);
  const cleanGeo = {
    frame: 4,
    nodes: [
      { id: 'txt_ok', type: 'TextNode', visible: true, opacity: 1, screenBounds: { x: 20, y: 20, width: 60, height: 24 } },
    ],
  };
  const cleanRes = auditCanvasPixels({ width: 100, height: 100, rgbaBuffer: cleanRgba }, cleanGeo);
  assert.equal(cleanRes.passed, true);
  assert.equal(cleanRes.edgeBleed.passed, true);
  assert.ok(cleanRes.minContrast >= 15);
  assert.deepEqual(cleanRes.violations, []);

  // Also verify HTMLCanvasElement & CanvasRenderingContext2D duck-typed inputs
  const mockCtx = {
    canvas: { width: 100, height: 100 },
    getImageData: () => ({ width: 100, height: 100, data: cleanRgba }),
  };
  const mockCanvas = {
    width: 100,
    height: 100,
    getContext: (kind) => (kind === '2d' ? mockCtx : null),
  };
  assert.equal(auditCanvasPixels(mockCanvas, cleanGeo).passed, true);
  assert.equal(auditCanvasPixels(mockCtx, cleanGeo).passed, true);

  // 2. Edge-bleed fail
  const bleedRgba = makeRgbaBuffer(80, 80, [6, 6, 8, 255], [
    { x: 1, y: 20, width: 24, height: 24, rgba: [245, 245, 247, 255] },
  ], Uint8Array);
  const bleedRes = auditCanvasPixels(
    { width: 80, height: 80, rgbaBuffer: bleedRgba },
    {
      frame: 7,
      nodes: [{ id: 'bleed_txt', type: 'TextNode', visible: true, opacity: 1, screenBounds: { x: 1, y: 20, width: 24, height: 24 } }],
    },
  );
  assert.equal(bleedRes.passed, false);
  assert.equal(bleedRes.edgeBleed.passed, false);
  const bleedViol = bleedRes.violations.find((v) => v.rule === 'clipping' && v.details?.check === 'edge-bleed');
  assert.ok(bleedViol);
  assert.equal(bleedViol.frame, 7);
  assert.deepEqual(bleedViol.nodeIds, ['bleed_txt']);

  // 3. Canvas2D contrast fail (#121216 on #060608)
  const lowCanvasRgba = makeRgbaBuffer(80, 80, [6, 6, 8, 255], [
    { x: 20, y: 20, width: 40, height: 24, rgba: [18, 18, 22, 255] },
  ]);
  const lowCanvasRes = auditCanvasPixels(
    { width: 80, height: 80, rgbaBuffer: lowCanvasRgba },
    {
      frame: 2,
      nodes: [{ id: 'txt_dim', type: 'TextNode', visible: true, opacity: 1, screenBounds: { x: 20, y: 20, width: 40, height: 24 } }],
    },
  );
  assert.equal(lowCanvasRes.passed, false);
  assert.ok(lowCanvasRes.minContrast < 4.5);
  assert.ok(lowCanvasRes.violations.some((v) => v.rule === 'contrast' && v.nodeIds.includes('txt_dim')));

  // 4. DOM #fm-math-layer MathExpr / TransformMatchingMath opacity-scaled contrast + ring bg sampling
  const darkBgRgba = makeRgbaBuffer(120, 120, [6, 6, 8, 255]);
  // Opaque white MathExpr on #060608 passes cleanly
  const mathPass = auditCanvasPixels(
    { width: 120, height: 120, rgbaBuffer: darkBgRgba },
    {
      frame: 10,
      nodes: [{
        id: 'math_bright',
        type: 'MathExpr',
        visible: true,
        opacity: 1,
        color: '#FFFFFF',
        screenBounds: { x: 20, y: 20, width: 60, height: 30 },
      }],
    },
  );
  assert.equal(mathPass.passed, true);
  assert.ok(mathPass.minContrast > 19);

  // Low-opacity white MathExpr (opacity 0.25 -> effective gray ~68 on #060608 -> contrast < 4.5) fails!
  const mathDimFail = auditCanvasPixels(
    { width: 120, height: 120, rgbaBuffer: darkBgRgba },
    {
      frame: 10,
      nodes: [{
        id: 'math_dim',
        type: 'MathExpr',
        visible: true,
        opacity: 0.25,
        color: '#FFFFFF',
        screenBounds: { x: 20, y: 20, width: 60, height: 30 },
      }],
    },
  );
  assert.equal(mathDimFail.passed, false);
  assert.ok(mathDimFail.minContrast < 4.5);
  assert.ok(mathDimFail.violations.some((v) => v.rule === 'contrast' && v.nodeIds.includes('math_dim')));

  // TransformMatchingMath positioned over a bright canvas region -> ring sampling detects white-on-white low contrast
  const brightPatchRgba = makeRgbaBuffer(120, 120, [6, 6, 8, 255], [
    { x: 12, y: 12, width: 80, height: 50, rgba: [245, 245, 247, 255] },
  ]);
  const tmathFail = auditCanvasPixels(
    { width: 120, height: 120, rgbaBuffer: brightPatchRgba },
    {
      frame: 11,
      nodes: [{
        id: 'tmath_bright_bg',
        type: 'TransformMatchingMath',
        visible: true,
        opacity: 1,
        color: '#FFFFFF',
        screenBounds: { x: 22, y: 22, width: 60, height: 30 },
      }],
    },
  );
  assert.equal(tmathFail.passed, false);
  assert.ok(tmathFail.minContrast < 1.5);
  assert.ok(tmathFail.violations.some((v) => v.rule === 'contrast' && v.nodeIds.includes('tmath_bright_bg')));
});

test('Pass 1 detects overlap > 4 px^2 and respects allowOverlap & Axes descendant exemptions', () => {
  const stage = new Stage();
  const timeline = new Timeline({ fps: 60, duration: 2 });
  timeline.registerRoot(stage.root);
  timeline.registerRoot(stage.hud);

  const t1 = new TextNode({ id: 'title_a', text: 'Định lý Pythagoras', x: 0, y: 0, fontSize: 44, color: PALETTE.inkPure });
  const t2 = new MathExpr({ id: 'eq_b', latex: 'a^2 + b^2 = c^2', x: 0, y: 0, fontSize: 40, color: PALETTE.ink });
  stage.add(t1, t2);
  timeline.bake();

  const failRes = auditSceneGeometry(stage, timeline, [0]);
  assert.equal(failRes.passed, false);
  const overlapViol = failRes.violations.find((v) => v.rule === 'overlap' && v.severity === 'error');
  assert.ok(overlapViol, 'Expected overlap error');
  assert.ok(overlapViol.nodeIds.includes('title_a') && overlapViol.nodeIds.includes('eq_b'));
  assert.ok(failRes.metrics.maxOverlapAreaPx > 4);

  // Move eq_b cleanly below title_a, wrap with HighlightBox + CrossOut + Particles + Axes plot
  const stageClean = new Stage();
  const tlClean = new Timeline({ fps: 60, duration: 2 });
  tlClean.registerRoot(stageClean.root);
  tlClean.registerRoot(stageClean.hud);

  const head = new TextNode({ id: 'head', text: 'Định lý Cơ bản', x: 0, y: -320, fontSize: 42, color: PALETTE.inkPure });
  const eq = new MathExpr({ id: 'eq', latex: '\\int_0^1 x^2 dx = \\frac{1}{3}', x: 0, y: -200, fontSize: 38, color: PALETTE.ink });
  const hbox = new HighlightBox({ id: 'hbox', target: eq, x: 0, y: -200, width: 520, height: 100, color: PALETTE.accentAmber });
  const cross = new CrossOut({ id: 'cross', x: 0, y: -200, width: 120, height: 60, color: PALETTE.accentAmber });
  const particles = new Particles({ id: 'dust', mode: 'dust', count: 40, seed: 77 });
  const axes = new Axes({ id: 'axes', x: 0, y: 120, width: 640, height: 300, xRange: [-2, 2, 1], yRange: [0, 4, 1] });
  axes.plot((x) => x * x, { stroke: PALETTE.accentSlate, strokeWidth: 2 });
  axes.tangentLine((x) => x * x, 1, { stroke: PALETTE.accentAmber });

  stageClean.add(particles, head, eq, hbox, cross, axes);
  tlClean.bake();

  const cleanRes = auditSceneGeometry(stageClean, tlClean, [0]);
  assert.equal(cleanRes.passed, true, `Expected clean pass, got violations: ${JSON.stringify(cleanRes.violations)}`);
  assert.equal(cleanRes.violations.filter((v) => v.rule === 'overlap').length, 0);
  assert.ok(cleanRes.metrics.maxOverlapAreaPx <= 4);
  assert.ok(cleanRes.metrics.minNegativeSpaceRatio >= 0.60);

  // Boundary: exact 4 px^2 overlap (2x2) is allowed (must be > 4 to fail)
  const stageBoundary = new Stage();
  const tlBoundary = new Timeline({ fps: 60, duration: 1 });
  tlBoundary.registerRoot(stageBoundary.root);
  stageBoundary.add(
    VectorPath.rect(-50, -50, 100, 100, { id: 'r1', x: -50, y: 0, stroke: PALETTE.ink }),
    VectorPath.rect(-50, -50, 100, 100, { id: 'r2', x: 48, y: -98, stroke: PALETTE.ink }),
  );
  tlBoundary.bake();
  const boundaryRes = auditSceneGeometry(stageBoundary, tlBoundary, [0]);
  assert.equal(boundaryRes.passed, true, 'Exact 4 px^2 intersection should pass');
  assert.equal(boundaryRes.metrics.maxOverlapAreaPx, 4);
});

test('Pass 1 detects clipping, safe-margin (including rulerHeight = 948), negative-space (<0.60 warn, <0.55 error), and accent-budget (>2)', () => {
  // 1. Clipping + Safe-margin error (TextNode clipped left)
  {
    const stage = new Stage();
    const timeline = new Timeline({ fps: 60, duration: 1 });
    timeline.registerRoot(stage.root);
    const bleedText = new TextNode({ id: 'bleed_txt', text: 'Ngoài khung', x: -955, y: 0, fontSize: 48 });
    stage.add(bleedText);
    timeline.bake();

    const res = auditSceneGeometry(stage, timeline, [0]);
    assert.equal(res.passed, false);
    assert.ok(res.violations.some((v) => v.rule === 'clipping' && v.severity === 'error' && v.nodeIds.includes('bleed_txt')));
    assert.ok(res.violations.some((v) => v.rule === 'safe-margin' && v.severity === 'error' && v.nodeIds.includes('bleed_txt')));
  }

  // 2. Safe-margin rulerHeight = 948 check for TextNode/Table/Callout/Underbrace vs warning for geometric accent
  {
    const stage = new Stage();
    const timeline = new Timeline({ fps: 60, duration: 1 });
    timeline.registerRoot(stage.root);
    timeline.registerRoot(stage.hud);

    const ruler = new TimelineRuler({ id: 'hud_ruler', durationSec: 1.0 });
    // Center y = 440 -> screen cy = 540 + 440 = 980 -> violates y + h > 948
    const lowTable = new Table({ id: 'low_table', headers: ['A', 'B'], rows: [['1', '2']], x: 0, y: 420 });
    // Geometric VectorPath in bottom margin triggers warning only
    const geoBar = VectorPath.rect(-50, -10, 100, 20, { id: 'geo_bar', x: -700, y: 420, stroke: PALETTE.accentSlate });
    stage.add(lowTable, geoBar);
    stage.addHud(ruler);
    timeline.bake();

    const res = auditSceneGeometry(stage, timeline, [0]);
    assert.equal(res.passed, false);
    const errTable = res.violations.find((v) => v.rule === 'safe-margin' && v.nodeIds.includes('low_table'));
    const warnGeo = res.violations.find((v) => v.rule === 'safe-margin' && v.nodeIds.includes('geo_bar'));
    assert.equal(errTable?.severity, 'error');
    assert.equal(warnGeo?.severity, 'warning');
  }

  // 3. Negative space warning (<0.60) and error (<0.55)
  {
    // Total area = 1920*1080 = 2,073,600. 42% coverage -> 0.58 negative space (warning)
    const stageWarn = new Stage();
    const tlWarn = new Timeline({ fps: 60, duration: 1 });
    tlWarn.registerRoot(stageWarn.root);
    const bigRectWarn = VectorPath.rect(-600, -363, 1200, 726, { id: 'big_warn', stroke: PALETTE.ink });
    stageWarn.add(bigRectWarn);
    tlWarn.bake();

    const warnRes = auditSceneGeometry(stageWarn, tlWarn, [0]);
    assert.equal(warnRes.passed, true, '0.58 negative space should be warning only');
    const nsWarn = warnRes.violations.find((v) => v.rule === 'negative-space');
    assert.equal(nsWarn?.severity, 'warning');
    assert.ok(warnRes.metrics.minNegativeSpaceRatio >= 0.55 && warnRes.metrics.minNegativeSpaceRatio < 0.60);

    // 50% coverage -> 0.50 negative space (error)
    const stageErr = new Stage();
    const tlErr = new Timeline({ fps: 60, duration: 1 });
    tlErr.registerRoot(stageErr.root);
    const bigRectErr = VectorPath.rect(-720, -360, 1440, 720, { id: 'big_err', stroke: PALETTE.ink });
    stageErr.add(bigRectErr);
    tlErr.bake();

    const errRes = auditSceneGeometry(stageErr, tlErr, [0]);
    assert.equal(errRes.passed, false);
    const nsErr = errRes.violations.find((v) => v.rule === 'negative-space');
    assert.equal(nsErr?.severity, 'error');
    assert.ok(errRes.metrics.minNegativeSpaceRatio < 0.55);
  }

  // 4. Accent budget (> 2 chromatic accents -> error; <=2 + monochrome + low-chroma gray -> pass)
  {
    const stage3 = new Stage();
    const tl3 = new Timeline({ fps: 60, duration: 1 });
    tl3.registerRoot(stage3.root);
    stage3.add(
      VectorPath.rect(-40, -40, 80, 80, { id: 'a1', x: -300, y: 0, stroke: PALETTE.accentAmber }),
      VectorPath.rect(-40, -40, 80, 80, { id: 'a2', x: 0, y: 0, stroke: PALETTE.accentSlate }),
      VectorPath.rect(-40, -40, 80, 80, { id: 'a3', x: 300, y: 0, stroke: PALETTE.accentTeal }),
    );
    tl3.bake();

    const res3 = auditSceneGeometry(stage3, tl3, [0]);
    assert.equal(res3.passed, false);
    const abViol = res3.violations.find((v) => v.rule === 'accent-budget' && v.severity === 'error');
    assert.ok(abViol);
    assert.equal(abViol.details.count, 3);

    // 2 accents represented across hex + rgba + low-chroma gray (#888890 has spread 8 <= 16)
    const stage2 = new Stage();
    const tl2 = new Timeline({ fps: 60, duration: 1 });
    tl2.registerRoot(stage2.root);
    stage2.add(
      VectorPath.rect(-40, -40, 80, 80, { id: 'b1', x: -300, y: 0, stroke: '#EAB308', fill: 'rgba(234, 179, 8, 0.2)' }),
      VectorPath.rect(-40, -40, 80, 80, { id: 'b2', x: 0, y: 0, stroke: '#60A5FA' }),
      VectorPath.rect(-40, -40, 80, 80, { id: 'b3', x: 300, y: 0, stroke: '#888890' }),
    );
    tl2.bake();
    const res2 = auditSceneGeometry(stage2, tl2, [0]);
    assert.equal(res2.passed, true, `Expected 2-accent + low-chroma gray pass, got ${JSON.stringify(res2.violations)}`);
  }
});

test('Pass 2 pure-JS PNG decoder, WCAG 2.1 contrast, 4px edge-bleed, and auditRenderedFrames', async () => {
  // 1. Decode RGB (colorType 2) and RGBA (colorType 6) with mixed/Paeth filters and multi-IDAT
  const rgbBuf = makePngBuffer({
    width: 64,
    height: 64,
    colorType: 2,
    filterMode: 'mixed',
    maxIdatSize: 32,
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 16, y: 16, width: 32, height: 32, rgba: [245, 245, 247, 255] }],
  });
  const parsedRgb = parsePngBuffer(rgbBuf, { inflateSync: zlib.inflateSync });
  assert.equal(parsedRgb.width, 64);
  assert.equal(parsedRgb.height, 64);
  assert.equal(parsedRgb.colorType, 2);
  assert.equal(parsedRgb.rgbaBuffer.length, 64 * 64 * 4);
  // Check pixel at (20, 20)
  const idx = (20 * 64 + 20) * 4;
  assert.deepEqual([...parsedRgb.rgbaBuffer.subarray(idx, idx + 4)], [245, 245, 247, 255]);

  const rgbaBuf = makePngBuffer({
    width: 64,
    height: 64,
    colorType: 6,
    filterMode: 4, // Paeth
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 16, y: 16, width: 32, height: 32, rgba: [234, 179, 8, 255] }],
  });
  const parsedRgba = parsePngBuffer(rgbaBuf);
  assert.equal(parsedRgba.colorType, 6);
  assert.equal(parsedRgba.rgbaBuffer[(20 * 64 + 20) * 4], 234);

  // Corrupt PNG rejects
  assert.throws(() => parsePngBuffer(Buffer.from('not a png')), /signature/i);

  // 2. WCAG contrast ratio sanity
  assert.ok(computeContrastRatio('#FFFFFF', '#060608') > 19);
  assert.ok(computeContrastRatio('#F5F5F7', '#060608') > 17);
  assert.ok(computeContrastRatio('#121216', '#060608') < 1.3);

  // 3. Clean PNG passes auditRenderedFrames (with explicit geometry AND omitted geometry)
  const cleanGeo = [{
    frame: 0,
    negativeSpaceRatio: 0.75,
    maxOverlapAreaPx: 0,
    nodes: [{
      id: 'lbl_1',
      type: 'TextNode',
      visible: true,
      opacity: 1,
      screenBounds: { x: 16, y: 16, width: 32, height: 32 },
    }],
  }];
  const cleanReport = await auditRenderedFrames([rgbBuf], cleanGeo);
  assert.equal(cleanReport.passed, true);
  assert.ok(cleanReport.metrics.minContrast >= 15);
  assert.equal(cleanReport.metrics.minNegativeSpaceRatio, 0.75);

  const fallbackClean = await auditRenderedFrames([rgbBuf]);
  assert.equal(fallbackClean.passed, true);
  assert.ok(fallbackClean.metrics.minContrast >= 15);

  // 4. Low contrast (#121216 on #060608 -> < 4.5) fails contrast
  const lowContrastBuf = makePngBuffer({
    width: 80,
    height: 80,
    colorType: 6,
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 20, y: 20, width: 40, height: 40, rgba: [18, 18, 22, 255] }],
  });
  const lowContrastGeo = [{
    frame: 12,
    negativeSpaceRatio: 0.75,
    maxOverlapAreaPx: 0,
    nodes: [{
      id: 'dark_heading',
      type: 'TextNode',
      visible: true,
      opacity: 1,
      screenBounds: { x: 20, y: 20, width: 40, height: 40 },
    }],
  }];
  const lowReport = await auditRenderedFrames([lowContrastBuf], lowContrastGeo);
  assert.equal(lowReport.passed, false);
  const cViol = lowReport.violations.find((v) => v.rule === 'contrast' && v.severity === 'error');
  assert.ok(cViol);
  assert.deepEqual(cViol.nodeIds, ['dark_heading']);
  assert.ok(lowReport.metrics.minContrast < 4.5);

  // Also works when geometryPerFrame is omitted
  const lowFallbackReport = await auditRenderedFrames([lowContrastBuf]);
  assert.equal(lowFallbackReport.passed, false);
  assert.ok(lowFallbackReport.violations.some((v) => v.rule === 'contrast' && v.severity === 'error'));

  // Stroke/diagram tier (>= 3.0): passes at ~3.5, fails at ~2.0
  const strokePassBuf = makePngBuffer({
    width: 80,
    height: 80,
    colorType: 6,
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 20, y: 20, width: 40, height: 40, rgba: [100, 100, 108, 255] }], // CR ~ 3.56
  });
  const strokeFailBuf = makePngBuffer({
    width: 80,
    height: 80,
    colorType: 6,
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 20, y: 20, width: 40, height: 40, rgba: [60, 60, 68, 255] }], // CR ~ 1.98
  });
  const strokeGeo = [{
    frame: 0,
    negativeSpaceRatio: 0.75,
    maxOverlapAreaPx: 0,
    nodes: [{
      id: 'curve_1',
      type: 'VectorPath',
      visible: true,
      opacity: 1,
      screenBounds: { x: 20, y: 20, width: 40, height: 40 },
    }],
  }];
  const strokePassRep = await auditRenderedFrames([strokePassBuf], strokeGeo);
  assert.equal(strokePassRep.passed, true);
  assert.ok(strokePassRep.metrics.minContrast >= 3.0 && strokePassRep.metrics.minContrast < 4.5);
  const strokeFailRep = await auditRenderedFrames([strokeFailBuf], strokeGeo);
  assert.equal(strokeFailRep.passed, false);
  assert.ok(strokeFailRep.violations.some((v) => v.rule === 'contrast' && v.nodeIds.includes('curve_1')));

  // 5. 4px edge-bleed triggers rule: 'clipping' with details.check === 'edge-bleed'
  const bleedBuf = makePngBuffer({
    width: 80,
    height: 80,
    colorType: 6,
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 0, y: 20, width: 20, height: 30, rgba: [245, 245, 247, 255] }],
  });
  const bleedCheck = checkEdgeBleed(bleedBuf, 4);
  assert.equal(bleedCheck.passed, false);
  assert.ok(bleedCheck.bleedCount > 0);
  assert.ok(bleedCheck.edges.left > 0);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-unit-png-'));
  try {
    const bleedPath = path.join(tmpDir, 'bleed.png');
    await fs.writeFile(bleedPath, bleedBuf);
    const bleedReport = await auditRenderedFrames([bleedPath], [{
      frame: 5,
      negativeSpaceRatio: 0.85,
      maxOverlapAreaPx: 0,
      nodes: [{
        id: 'edge_node',
        type: 'TextNode',
        visible: true,
        opacity: 1,
        screenBounds: { x: 0, y: 20, width: 20, height: 30 },
      }],
    }]);
    assert.equal(bleedReport.passed, false);
    const edgeViol = bleedReport.violations.find((v) => v.rule === 'clipping' && v.details?.check === 'edge-bleed');
    assert.ok(edgeViol);
    assert.equal(edgeViol.severity, 'error');
    assert.equal(edgeViol.details.borderPx, 4);
    assert.ok(edgeViol.nodeIds.includes('edge_node'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

async function findChromeProcsByMarker(marker) {
  if (process.platform !== 'win32' || !marker) return [];
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '@(Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:_FM_MARKER, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { $_.ProcessId }) -join ","',
      ],
      {
        env: { ...process.env, _FM_MARKER: marker },
        windowsHide: true,
        timeout: 10_000,
      },
    );
    return String(stdout || '').trim().split(',').filter(Boolean);
  } catch {
    return [];
  }
}

test('Pass 1 catches off-screen non-TimelineRuler HUD node as clipping while TimelineRuler passes cleanly, and handles null options', async () => {
  const stage = new Stage();
  const timeline = new Timeline({ fps: 60, duration: 1 });
  timeline.registerRoot(stage.root);
  timeline.registerRoot(stage.hud);

  const ruler = new TimelineRuler({ id: 'hud_ruler_ok', durationSec: 1.0 });
  const offscreenHud = new TextNode({ id: 'hud_offscreen', text: 'Ngoài HUD', x: -1200, y: 0, fontSize: 40, color: PALETTE.inkPure });
  stage.addHud(ruler, offscreenHud);
  timeline.bake();

  const res = auditSceneGeometry(stage, timeline, [0], null);
  assert.equal(res.passed, false);
  assert.ok(
    res.violations.some((v) => v.rule === 'clipping' && v.severity === 'error' && v.nodeIds.includes('hud_offscreen')),
    `Expected clipping error for hud_offscreen, got: ${JSON.stringify(res.violations)}`,
  );
  assert.equal(
    res.violations.some((v) => v.nodeIds.includes('hud_ruler_ok')),
    false,
    'TimelineRuler must pass cleanly without clipping or safe-margin errors',
  );

  // Also verify null options safety on Pass 2 helpers
  const cleanBuf = makePngBuffer({
    width: 64,
    height: 64,
    colorType: 6,
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 16, y: 16, width: 32, height: 32, rgba: [245, 245, 247, 255] }],
  });
  const parsedNull = parsePngBuffer(cleanBuf, null);
  assert.equal(parsedNull.width, 64);
  const bleedNull = checkEdgeBleed(cleanBuf, 4, null);
  assert.equal(bleedNull.passed, true);
  const pass2Null = await auditRenderedFrames([cleanBuf], [], null);
  assert.equal(pass2Null.passed, true);
});

test('End-to-End runVisualAudit in Headless Chrome CDP passes clean Dual-Layer scene and catches synthetic defects with zero leaks', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const baseTmp = os.tmpdir();
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  const prevTmpDir = process.env.TMPDIR;
  const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, 'fm-qa-cdp-'));
  const marker = path.basename(isolatedTmp);
  const tmpDir = await fs.mkdtemp(path.join(isolatedTmp, 'qa-e2e-scenes-'));

  try {
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;
    process.env.TMPDIR = isolatedTmp;

    const corePaletteUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'core', 'palette.js')).href;
    const textNodeUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'primitives', 'text-node.js')).href;
    const mathExprUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'primitives', 'math-expr.js')).href;
    const annotUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'primitives', 'annotations.js')).href;
    const axesUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'primitives', 'axes.js')).href;
    const rulerUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'primitives', 'timeline-ruler.js')).href;

    const cleanScenePath = path.join(tmpDir, 'clean-scene.mjs');
    await fs.writeFile(cleanScenePath, `
import { PALETTE } from ${JSON.stringify(corePaletteUrl)};
import { TextNode } from ${JSON.stringify(textNodeUrl)};
import { MathExpr } from ${JSON.stringify(mathExprUrl)};
import { HighlightBox } from ${JSON.stringify(annotUrl)};
import { Axes } from ${JSON.stringify(axesUrl)};
import { TimelineRuler } from ${JSON.stringify(rulerUrl)};

export const id = 'qa-clean-dual-layer';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup(ctx) {
  const { stage, timeline, renderGate } = ctx;
  const heading = new TextNode({
    id: 'clean_heading',
    text: 'Định lý Cơ bản của Giải tích'.normalize('NFC'),
    x: 0,
    y: -360,
    fontSize: 44,
    color: PALETTE.inkPure,
    renderGate,
  });
  const eq = new MathExpr({
    id: 'clean_math',
    latex: "\\\\int_a^b f'(x)\\\\,dx = f(b) - f(a)",
    x: 0,
    y: -220,
    fontSize: 40,
    color: PALETTE.ink,
    renderGate,
  });
  const box = new HighlightBox({
    id: 'clean_box',
    target: eq,
    x: 0,
    y: -220,
    width: 680,
    height: 110,
    color: PALETTE.accentAmber,
  });
  const axes = new Axes({
    id: 'clean_axes',
    x: 0,
    y: 120,
    width: 640,
    height: 300,
    xRange: [-2, 2, 1],
    yRange: [0, 4, 1],
  });
  axes.plot((x) => x * x, { stroke: PALETTE.accentSlate, strokeWidth: 2.5 });
  const ruler = new TimelineRuler({
    id: 'clean_ruler',
    durationSec: 1.5,
    chapters: [{ title: 'GIỚI HẠN & ĐẠO HÀM', time: 0 }],
  });

  stage.add(heading, eq, box, axes);
  stage.addHud(ruler);
  timeline.sfx('chime', 0.1);
}
export default { id, width, height, fps, durationInFrames, setup };
`, 'utf8');

    const cleanReport = await runVisualAudit(cleanScenePath, {
      chromePath: tc.browser.path,
      frames: [0, 45, 89],
    });
    assert.equal(cleanReport.passed, true, `Expected clean scene passed=true, got: ${JSON.stringify(cleanReport.violations)}`);
    assert.deepEqual(cleanReport.sampledFrames, [0, 45, 89]);
    assert.equal(cleanReport.violations.filter((v) => v.severity === 'error').length, 0);
    assert.ok(cleanReport.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${cleanReport.metrics.minContrast}`);
    assert.ok(cleanReport.metrics.minNegativeSpaceRatio >= 0.60, `Expected minNegativeSpaceRatio >= 0.60, got ${cleanReport.metrics.minNegativeSpaceRatio}`);
    assert.ok(cleanReport.metrics.maxOverlapAreaPx <= 4, `Expected maxOverlapAreaPx <= 4, got ${cleanReport.metrics.maxOverlapAreaPx}`);

    // Also test passing a scene definition object directly
    const objReport = await runVisualAudit({
      id: 'qa-obj-clean',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 60,
      setup(ctx) {
        const t = new TextNode({ id: 'obj_heading', text: 'Tích phân xác định', x: 0, y: -120, fontSize: 48, color: PALETTE.inkPure });
        const m = new MathExpr({ id: 'obj_math', latex: 'E = mc^2', x: 0, y: 60, fontSize: 44, color: PALETTE.ink });
        ctx.stage.add(t, m);
      },
    }, { chromePath: tc.browser.path, frames: [0, 59] });
    assert.equal(objReport.passed, true, `Expected object scene passed=true, got: ${JSON.stringify(objReport.violations)}`);
    assert.ok(objReport.metrics.minContrast >= 4.5);

    // Failing scene 1: Low contrast (#121216 on #060608)
    const lowContrastScene = path.join(tmpDir, 'low-contrast-scene.mjs');
    await fs.writeFile(lowContrastScene, `
import { TextNode } from ${JSON.stringify(textNodeUrl)};
export const id = 'qa-low-contrast';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export async function setup(ctx) {
  ctx.stage.add(new TextNode({
    id: 'heading_dim',
    text: 'Văn bản tương phản thấp',
    x: 0,
    y: 0,
    fontSize: 56,
    color: '#121216',
    renderGate: ctx.renderGate,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`, 'utf8');

    const contrastReport = await runVisualAudit(lowContrastScene, {
      chromePath: tc.browser.path,
      frames: [30],
    });
    assert.equal(contrastReport.passed, false);
    assert.ok(contrastReport.violations.some((v) => v.rule === 'contrast' && v.severity === 'error' && v.nodeIds.includes('heading_dim')));
    assert.ok(contrastReport.metrics.minContrast < 4.5);

    // Failing scene 2: Overlap + 4px edge bleed
    const overlapBleedScene = path.join(tmpDir, 'overlap-bleed-scene.mjs');
    await fs.writeFile(overlapBleedScene, `
import { PALETTE } from ${JSON.stringify(corePaletteUrl)};
import { TextNode } from ${JSON.stringify(textNodeUrl)};
import { MathExpr } from ${JSON.stringify(mathExprUrl)};
export const id = 'qa-overlap-bleed';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export async function setup(ctx) {
  ctx.stage.add(
    new TextNode({ id: 'ov_head', text: 'Trùng lặp & tràn mép', x: -955, y: 0, fontSize: 52, color: PALETTE.inkPure, renderGate: ctx.renderGate }),
    new MathExpr({ id: 'ov_math', latex: 'x^2 + y^2 = 1', x: -860, y: 0, fontSize: 48, color: PALETTE.inkPure, renderGate: ctx.renderGate }),
  );
}
export default { id, width, height, fps, durationInFrames, setup };
`, 'utf8');

    const overlapBleedReport = await runVisualAudit(overlapBleedScene, {
      chromePath: tc.browser.path,
      frames: [30],
    });
    assert.equal(overlapBleedReport.passed, false);
    assert.ok(overlapBleedReport.violations.some((v) => v.rule === 'overlap' && v.severity === 'error'));
    assert.ok(overlapBleedReport.violations.some((v) => v.rule === 'clipping' && v.severity === 'error' && v.details?.check === 'edge-bleed'));
    assert.ok(overlapBleedReport.metrics.maxOverlapAreaPx > 4);

    // Optional MP4 keyframe extraction branch via ffmpeg when available
    if (tc.ffmpeg.ok) {
      const mp4Path = path.join(tmpDir, 'synthetic-audit.mp4');
      await execFileAsync(
        tc.ffmpeg.path,
        [
          '-y',
          '-f', 'lavfi',
          '-i', 'color=c=0x060608:s=1920x1080:r=60:d=0.1',
          '-vf', 'drawbox=x=840:y=520:w=240:h=40:color=0xF5F5F7:t=fill',
          '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p',
          mp4Path,
        ],
        { windowsHide: true, timeout: 30_000 },
      );
      const mp4Report = await runVisualAudit({
        id: 'qa-mp4-extract',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 5,
        setup(ctx) {
          ctx.stage.add(new TextNode({
            id: 'mp4_lbl',
            text: 'Kiểm thử MP4',
            x: 0,
            y: 0,
            fontSize: 48,
            color: PALETTE.ink,
          }));
        },
      }, {
        chromePath: tc.browser.path,
        ffmpegPath: tc.ffmpeg.path,
        mp4Path,
        frames: [0, 3],
      });
      assert.equal(mp4Report.passed, true, `Expected mp4Path audit passed=true, got: ${JSON.stringify(mp4Report.violations)}`);
      assert.deepEqual(mp4Report.sampledFrames, [0, 3]);
      assert.ok(mp4Report.metrics.minContrast >= 4.5);
    }

    // Regression: un-gated MathExpr + TextNode starting at opacity 0 on frame 0 and fading in mid-timeline
    // with HighlightBox targeting MathExpr partId must resolve loaded fonts and live DOM bounds cleanly
    const fadeInReport = await runVisualAudit({
      id: 'qa-ungated-midtimeline-fade',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 60,
      setup(ctx) {
        const heading = new TextNode({
          id: 'fade_title',
          text: 'Phương trình năng lượng',
          x: 0,
          y: -140,
          fontSize: 48,
          color: PALETTE.inkPure,
          opacity: 0,
        });
        const eq = new MathExpr({
          id: 'fade_math',
          latex: 'E = \\htmlData{part=rhs}{mc^2}',
          x: 0,
          y: 40,
          fontSize: 48,
          color: PALETTE.inkPure,
          opacity: 0,
        });
        const box = new HighlightBox({
          id: 'fade_box',
          target: eq,
          partId: 'rhs',
          color: PALETTE.accentAmber,
          opacity: 0,
        });
        ctx.stage.add(heading, eq, box);
        ctx.timeline
          .to(heading, { opacity: 1 }, { at: 0.2, duration: 0.3 })
          .to(eq, { opacity: 1 }, { at: 0.2, duration: 0.3 })
          .to(box, { opacity: 1 }, { at: 0.25, duration: 0.3 });
      },
    }, { chromePath: tc.browser.path, frames: [0, 45, 59] });
    assert.equal(fadeInReport.passed, true, `Expected mid-timeline fade-in passed=true, got: ${JSON.stringify(fadeInReport.violations)}`);
    assert.ok(fadeInReport.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${fadeInReport.metrics.minContrast}`);

    const remainingEntries = await fs.readdir(isolatedTmp);
    const leakedDirs = remainingEntries.filter((e) => e.startsWith('fremion-audit-'));
    const leakedProcs = await findChromeProcsByMarker(marker);
    assert.deepEqual(leakedDirs, [], 'Must not leak fremion-audit-* temp directories');
    assert.deepEqual(leakedProcs, [], 'Must not leak Chrome/Edge child processes');
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = prevTemp;
    if (prevTmp === undefined) delete process.env.TMP;
    else process.env.TMP = prevTmp;
    if (prevTmpDir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prevTmpDir;
    await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runVisualAudit multi-round throwing evaluate() preserves primary error and leaks zero Chrome procs or temp dirs, and accepts null options', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const baseTmp = os.tmpdir();
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  const prevTmpDir = process.env.TMPDIR;
  const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, 'fm-qa-err-'));
  const marker = path.basename(isolatedTmp);

  try {
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;
    process.env.TMPDIR = isolatedTmp;

    const rounds = 4;
    for (let round = 1; round <= rounds; round++) {
      await assert.rejects(
        () => runVisualAudit({
          id: `qa-throwing-eval-r${round}`,
          width: 1920,
          height: 1080,
          fps: 60,
          durationInFrames: 30,
          setup(ctx) {
            ctx.stage.add(new TextNode({
              id: 'err_title',
              text: 'Kiểm thử lỗi evaluate',
              x: 0,
              y: 0,
              fontSize: 48,
              color: PALETTE.inkPure,
            }));
          },
          evaluate() {
            throw new Error('INTENTIONAL_EVAL_BOOM');
          },
        }, {
          chromePath: tc.browser.path,
          frames: [0],
        }),
        (err) => err instanceof Error && /INTENTIONAL_EVAL_BOOM/.test(err.message),
        `Round ${round}: runVisualAudit must reject with primary evaluate() error`,
      );

      const remainingEntries = await fs.readdir(isolatedTmp);
      const leakedDirs = remainingEntries.filter((e) => e.startsWith('fremion-audit-'));
      const leakedProcs = await findChromeProcsByMarker(marker);
      assert.deepEqual(leakedDirs, [], `Round ${round}: Must not leak fremion-audit-* temp directories on error`);
      assert.deepEqual(leakedProcs, [], `Round ${round}: Must not leak Chrome/Edge child processes on error`);
    }

    // Also verify runVisualAudit(sceneObj, null) handles null options cleanly with zero leaks
    const nullOptsReport = await runVisualAudit({
      id: 'qa-null-opts-clean',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 30,
      setup(ctx) {
        ctx.stage.add(new TextNode({
          id: 'null_opts_title',
          text: 'Tùy chọn null hợp lệ',
          x: 0,
          y: 0,
          fontSize: 48,
          color: PALETTE.inkPure,
        }));
      },
    }, null);
    assert.equal(nullOptsReport.passed, true, `Expected null-options runVisualAudit passed=true, got: ${JSON.stringify(nullOptsReport.violations)}`);
    assert.ok(nullOptsReport.metrics.minContrast >= 4.5);

    const finalEntries = await fs.readdir(isolatedTmp);
    const finalLeakedDirs = finalEntries.filter((e) => e.startsWith('fremion-audit-'));
    const finalLeakedProcs = await findChromeProcsByMarker(marker);
    assert.deepEqual(finalLeakedDirs, [], 'Must not leak fremion-audit-* dirs after null-options run');
    assert.deepEqual(finalLeakedProcs, [], 'Must not leak Chrome/Edge procs after null-options run');
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = prevTemp;
    if (prevTmp === undefined) delete process.env.TMP;
    else process.env.TMP = prevTmp;
    if (prevTmpDir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prevTmpDir;
    await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runVisualAudit concurrent clean + throwing evaluate() Promise.all leaks zero Chrome procs or temp dirs', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const baseTmp = os.tmpdir();
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  const prevTmpDir = process.env.TMPDIR;
  const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, 'fm-qa-conc-'));
  const marker = path.basename(isolatedTmp);

  try {
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;
    process.env.TMPDIR = isolatedTmp;

    const cleanPromise = runVisualAudit({
      id: 'qa-concurrent-clean',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 30,
      setup(ctx) {
        ctx.stage.add(new TextNode({
          id: 'conc_clean_title',
          text: 'Kiểm thử song song hợp lệ',
          x: 0,
          y: 0,
          fontSize: 48,
          color: PALETTE.inkPure,
        }));
      },
    }, { chromePath: tc.browser.path, disableGpu: false, frames: [0] });

    const errorPromise = assert.rejects(
      () => runVisualAudit({
        id: 'qa-concurrent-boom',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 30,
        setup(ctx) {
          ctx.stage.add(new TextNode({
            id: 'conc_boom_title',
            text: 'Kiểm thử song song lỗi',
            x: 0,
            y: 0,
            fontSize: 48,
            color: PALETTE.inkPure,
          }));
        },
        evaluate() {
          throw new Error('CONCURRENT_EVAL_BOOM');
        },
      }, { chromePath: tc.browser.path, frames: [0] }),
      (err) => err instanceof Error && /CONCURRENT_EVAL_BOOM/.test(err.message),
    );

    const [cleanReport] = await Promise.all([cleanPromise, errorPromise]);
    assert.equal(cleanReport.passed, true, `Expected concurrent clean report passed=true, got: ${JSON.stringify(cleanReport.violations)}`);

    const remainingEntries = await fs.readdir(isolatedTmp);
    const leakedDirs = remainingEntries.filter((e) => e.startsWith('fremion-audit-'));
    const leakedProcs = await findChromeProcsByMarker(marker);
    assert.deepEqual(leakedDirs, [], 'Must not leak fremion-audit-* dirs after concurrent clean+error runs');
    assert.deepEqual(leakedProcs, [], 'Must not leak Chrome/Edge procs after concurrent clean+error runs');
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = prevTemp;
    if (prevTmp === undefined) delete process.env.TMP;
    else process.env.TMP = prevTmp;
    if (prevTmpDir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prevTmpDir;
    await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('auditSceneGeometry surfaces voiceover overlaps as warning by default and error with strictVoiceover: true', () => {
  const stage = new Stage({ grainOpacity: 0 });
  const tl = new Timeline({ fps: 60, duration: 5 });
  tl.loadBeats([
    { id: 'b1', start: 0, end: 2.0, narration: 'Đoạn một'.normalize('NFC') },
    { id: 'b2', start: 2.0, end: 4.5, narration: 'Đoạn hai'.normalize('NFC') },
  ]);
  tl.addVoice({ beatId: 'b1', time: 0, durationSec: 3.1 });
  tl.addVoice({ beatId: 'b2', time: 2.0, durationSec: 1.5 });
  tl.bake();

  const warnRes = auditSceneGeometry(stage, tl, [0]);
  assert.equal(warnRes.passed, true, 'Default voiceover-overlap violation must be warning so synthetic tests do not break');
  const voWarns = warnRes.violations.filter((v) => v.rule === 'voiceover-overlap');
  assert.equal(voWarns.length, 2);
  assert.ok(voWarns.every((v) => v.severity === 'warning'));
  assert.equal(warnRes.metrics.voiceoverOverlapCount, 2);

  const strictRes = auditSceneGeometry(stage, tl, [0], { strictVoiceover: true });
  assert.equal(strictRes.passed, false);
  const voErrs = strictRes.violations.filter((v) => v.rule === 'voiceover-overlap');
  assert.equal(voErrs.length, 2);
  assert.ok(voErrs.every((v) => v.severity === 'error'));

  const skipRes = auditSceneGeometry(stage, tl, [0], { checkVoiceover: false });
  assert.equal(skipRes.violations.filter((v) => v.rule === 'voiceover-overlap').length, 0);
});

test('VisualAuditor counts visible PhysicsWorld2D collider chromatic colors toward accent budget and enforces 4.5:1 text contrast on W5-M2 text classes', async () => {
  // 1. PhysicsWorld2D collider chromatic accents count toward <= 2 accent budget
  const stage = new Stage({ grainOpacity: 0 });
  const tl = new Timeline({ fps: 60, duration: 1 });
  const world = new PhysicsWorld2D({
    id: 'pw_collider_budget',
    fps: 60,
    durationInFrames: 30,
    showImpacts: false,
  });
  world.addWall({ id: 'w1', x1: -200, y1: 100, x2: 200, y2: 100, color: PALETTE.accentAmber });
  world.addWall({ id: 'w2', x1: -200, y1: 140, x2: 200, y2: 140, color: PALETTE.accentSlate });
  world.addWall({ id: 'w3', x1: -200, y1: 180, x2: 200, y2: 180, color: PALETTE.accentCoral });
  world.bake();
  stage.add(world);
  tl.registerRoot(stage.root);
  tl.bake();

  const overBudget = auditSceneGeometry(stage, tl, [0]);
  assert.equal(overBudget.passed, false);
  const accentViol = overBudget.violations.find((v) => v.rule === 'accent-budget');
  assert.ok(accentViol, 'Expected accent-budget violation from 3 chromatic PhysicsWorld2D colliders');

  // Hiding the 3rd collider (hidden = true) brings chromatic accent count back to 2 -> passes
  world._colliders[2].hidden = true;
  const withinBudget = auditSceneGeometry(stage, tl, [0]);
  assert.equal(withinBudget.violations.some((v) => v.rule === 'accent-budget'), false);

  // showColliders: false ignores collider chromatic accents + colliderColor
  const hiddenCollidersWorld = new PhysicsWorld2D({
    id: 'pw_hidden_colliders',
    fps: 60,
    durationInFrames: 30,
    showColliders: false,
    showImpacts: false,
    colliderColor: PALETTE.accentCoral,
  });
  hiddenCollidersWorld.addWall({ id: 'hw1', x1: -100, y1: 100, x2: 100, y2: 100, color: PALETTE.accentAmber });
  hiddenCollidersWorld.addWall({ id: 'hw2', x1: -100, y1: 140, x2: 100, y2: 140, color: PALETTE.accentSlate });
  hiddenCollidersWorld.bake();
  const hcStage = new Stage({ grainOpacity: 0 });
  const hcTl = new Timeline({ fps: 60, duration: 1 });
  hcStage.add(hiddenCollidersWorld);
  hcTl.registerRoot(hcStage.root);
  hcTl.bake();
  const hcRes = auditSceneGeometry(hcStage, hcTl, [0]);
  assert.equal(hcRes.geometryPerFrame[0].accents.length, 0);
  assert.equal(hcRes.passed, true);

  // 2. W5-M2 text-rendering classes require >= 4.5:1 contrast, whereas PhysicsWorld2D uses 3.0:1 diagram tier
  const midGrayBuf = makePngBuffer({
    width: 80,
    height: 80,
    colorType: 6,
    bgRgba: [6, 6, 8, 255],
    rects: [{ x: 20, y: 20, width: 40, height: 40, rgba: [100, 100, 108, 255] }], // CR ~ 3.56 (passes 3.0, fails 4.5)
  });

  const makeGeo = (type) => ([{
    frame: 0,
    negativeSpaceRatio: 0.75,
    maxOverlapAreaPx: 0,
    nodes: [{
      id: `node_${type}`,
      type,
      visible: true,
      opacity: 1,
      screenBounds: { x: 20, y: 20, width: 40, height: 40 },
    }],
  }]);

  const physicsRes = await auditRenderedFrames([midGrayBuf], makeGeo('PhysicsWorld2D'));
  assert.equal(physicsRes.passed, true, 'PhysicsWorld2D non-text tier should accept CR ~ 3.56 >= 3.0');

  for (const textSimType of ['AgentSim2D', 'AlgoTrace', 'NeuralNetViz', 'LiveHistogram', 'KdePlot', 'StackedAreaSeries']) {
    const res = await auditRenderedFrames([midGrayBuf], makeGeo(textSimType));
    assert.equal(res.passed, false, `Expected ${textSimType} to fail 4.5:1 text contrast at CR ~ 3.56`);
    assert.ok(
      res.violations.some((v) => v.rule === 'contrast' && v.nodeIds.includes(`node_${textSimType}`)),
      `Expected contrast violation for ${textSimType}`,
    );
  }
});

test('W5-M3 DeepInvestigator QA regressions (M4 MultiPlaneMedia momentum & L7 accent-budget guards)', () => {
  // M4: captureForegroundSignatures traverses MultiPlaneMedia._planeNodes so animated plane children prevent static-hold false positives
  const mpmStage = new Stage({ grainOpacity: 0 });
  const mpmTl = new Timeline({ fps: 60, duration: 5 });
  const animatedLabel = new TextNode({
    id: 'mpm_fg_label',
    text: 'Momentum inside MultiPlaneMedia',
    x: -200,
    y: 0,
    fontSize: 32,
  });
  const mpm = new MultiPlaneMedia({
    id: 'mpm_momentum_host',
    x: 0,
    y: 0,
    width: 800,
    height: 400,
    planes: [{ id: 'fg_plane', node: animatedLabel, depth: 0 }],
  });
  mpmStage.add(mpm);
  mpmTl.registerRoot(mpmStage.root);
  mpmTl.to(animatedLabel, { x: 200 }, { at: 0, duration: 5, ease: 'linear' });
  mpmTl.bake();

  const momentumRes = auditVisualMomentum(mpmStage, mpmTl, {
    duration: 5,
    maxStaticHoldSec: 1.5,
  });
  assert.equal(momentumRes.passed, true, `Unexpected static-hold violations: ${JSON.stringify(momentumRes.violations)}`);

  // L7: unused chromatic fields are NOT counted in accent-budget
  const l7Stage = new Stage({ grainOpacity: 0 });
  const l7Tl = new Timeline({ fps: 60, duration: 1 });
  const rib = new SpringRibbon({
    id: 'l7_rib',
    x: -550,
    y: -150,
    anchor: { x: 0, y: 0 },
    color: PALETTE.accentAmber,
    strokeColor: PALETTE.accentCoral, // unused because strokeWidth: 0
    strokeWidth: 0,
  });
  const wedge = new SmearWedge({
    id: 'l7_wedge',
    center: { x: -250, y: -150 },
    radiusInner: 12,
    radiusOuter: 42,
    startAngle: -0.3,
    endAngle: 0.3,
    color: PALETTE.accentAmber,
    strokeColor: PALETTE.accentTeal, // unused because strokeWidth: 0
    strokeWidth: 0,
  });
  const vfComplex = new VectorField2D({
    id: 'l7_vf_complex',
    x: 150,
    y: 0,
    width: 300,
    height: 200,
    fn: (x, y) => [-y, x],
    jacobianMatrix: [[0, -1], [1, 0]], // complex eigenvalues -> eigenvectors.length === 0
    showEigenmodes: true,
    eigenPosColor: PALETTE.accentCoral, // unused in complex mode
    eigenNegColor: PALETTE.accentTeal,  // unused in complex mode
    eigenNeutralColor: PALETTE.inkMuted,
    showArrows: true,
    arrowColor: PALETTE.accentAmber,
    showStreamlines: false,
  });
  const isoHiddenIx = new Iso3D({
    id: 'l7_iso_hidden',
    x: 520,
    y: 0,
    shape: 'sphere',
    size: 80,
    slicePlanes: [
      { id: 'hidden_sp', sliceY: 0, visible: false, sliceColor: PALETTE.accentCoral, sliceCurveColor: PALETTE.accentTeal },
    ],
    intersections: [
      { id: 'zero_w_ix', kind: 'custom', sampleFn: (u) => ({ x: 40 * u, y: 0, z: 0 }), strokeWidth: 0, color: PALETTE.accentCoral },
    ],
  });
  l7Stage.add(rib, wedge, vfComplex, isoHiddenIx);
  l7Tl.registerRoot(l7Stage.root);
  l7Tl.bake();

  const l7Geo = auditSceneGeometry(l7Stage, l7Tl, [0]);
  assert.equal(l7Geo.violations.some((v) => v.rule === 'accent-budget'), false, `Unexpected accent-budget violation: ${JSON.stringify(l7Geo.violations)}`);
  assert.deepEqual(l7Geo.geometryPerFrame[0].accents, [PALETTE.accentAmber.toLowerCase()]);
});

test('LOW-2: auditSceneGeometry respects custom GeoMap2D feature layer filters matching GeoMap2D.draw()', () => {
  const stage = new Stage({ width: LAYOUT.width, height: LAYOUT.height, background: PALETTE.bg });
  const tl = new Timeline({ fps: LAYOUT.fps, duration: 2 });

  // Custom layers ('waterways', 'hubs', 'hidden_layer') — NOT hardcoded 'river'/'city'
  const geoVisible = new GeoMap2D({
    id: 'geo_custom_layers',
    width: 600,
    height: 360,
    x: 0,
    y: 0,
    layers: ['waterways', 'hubs'],
    riverStroke: PALETTE.accentSlate,
    cityColor: PALETTE.accentCoral,
    highlightStroke: PALETTE.accentTeal,
    highlightRegions: ['hidden_reg'],
    data: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'w1',
          properties: { name: 'W1', layer: 'waterways' },
          geometry: { type: 'LineString', coordinates: [[104, 12], [108, 18]] },
        },
        {
          type: 'Feature',
          id: 'h1',
          properties: { name: 'H1', layer: 'hubs' },
          geometry: { type: 'Point', coordinates: [106, 15] },
        },
        {
          type: 'Feature',
          id: 'hidden_reg',
          properties: { name: 'Hidden', layer: 'hidden_layer' },
          geometry: { type: 'LineString', coordinates: [[105, 13], [107, 17]] },
        },
      ],
    },
  });
  stage.add(geoVisible);
  tl.registerRoot(stage.root);
  tl.bake();

  const geoRes = auditSceneGeometry(stage, tl, [0]);
  const accents = geoRes.geometryPerFrame[0].accents;
  assert.equal(accents.includes(PALETTE.accentSlate.toLowerCase()), true, 'Visible custom line layer must contribute riverStroke');
  assert.equal(accents.includes(PALETTE.accentCoral.toLowerCase()), true, 'Visible custom point layer must contribute cityColor');
  assert.equal(accents.includes(PALETTE.accentTeal.toLowerCase()), false, 'Hidden layer highlight must not count as active accent');

  // When layers excludes waterways and hubs, neither riverStroke nor cityColor is counted
  const stageHidden = new Stage({ width: LAYOUT.width, height: LAYOUT.height, background: PALETTE.bg });
  const tlHidden = new Timeline({ fps: LAYOUT.fps, duration: 2 });
  const geoFilteredOut = new GeoMap2D({
    id: 'geo_filtered_out',
    width: 600,
    height: 360,
    layers: ['base'],
    riverStroke: PALETTE.accentSlate,
    cityColor: PALETTE.accentCoral,
    data: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'w1',
          properties: { name: 'W1', layer: 'waterways' },
          geometry: { type: 'LineString', coordinates: [[104, 12], [108, 18]] },
        },
        {
          type: 'Feature',
          id: 'h1',
          properties: { name: 'H1', layer: 'hubs' },
          geometry: { type: 'Point', coordinates: [106, 15] },
        },
        {
          type: 'Feature',
          id: 'b1',
          properties: { name: 'B1', layer: 'base' },
          geometry: { type: 'Polygon', coordinates: [[[104, 12], [108, 12], [108, 18], [104, 18], [104, 12]]] },
        },
      ],
    },
  });
  stageHidden.add(geoFilteredOut);
  tlHidden.registerRoot(stageHidden.root);
  tlHidden.bake();

  const hiddenRes = auditSceneGeometry(stageHidden, tlHidden, [0]);
  assert.deepEqual(hiddenRes.geometryPerFrame[0].accents, []);
});

test('LOW-5: visual-auditor exposes voiceover/ambient helpers in object wrapper and rewrites ./captions.srt & .vtt for HTTP', async () => {
  const tc = await resolveToolchain();
  const chrome = tc.browser?.path;
  assert.ok(chrome, 'Chrome must be available for LOW-5 visual audit test');

  const isolatedTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-va-low5-'));
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  process.env.TEMP = isolatedTmp;
  process.env.TMP = isolatedTmp;

  try {
    // 1. In-memory scene object wrapper must expose all 5 W5-M4 voiceover/ambient helpers
    const sceneObj = {
      id: 'low5-wrapper-scene',
      fps: 60,
      durationInFrames: 150,
      width: 1920,
      height: 1080,
      setup(ctx) {
        const est = estimateVoiceoverDuration('Xin chào thế giới toán học', { wpm: 140 });
        const words = computeVoiceoverWordCues([{ text: 'Xin chào', start: 0, durationSec: est }]);
        const sched = autoSlackVoiceoverSchedule(
          [{ id: 'b1', start: 0, end: 1.0 }],
          [{ durationSec: est, audioDurationSec: est }],
        );
        const aligned = alignBeatDurations([{ id: 'b1', start: 0, end: 1.0 }], [{ durationSec: est }]);
        const recipeCheck = validateAmbientScoreRecipe({
          preset: 'minimal-clarity',
          durationSec: 2.5,
          swells: [{ time: 1.0, duration: 0.5, intensity: 0.6 }],
        });
        if (!(est > 0) || !Array.isArray(words) || words.length !== 2 || sched.beats.length !== 1 || !Array.isArray(aligned?.beats) || aligned.beats.length !== 1 || recipeCheck?.preset !== 'minimal-clarity') {
          throw new Error('Missing or invalid W5-M4 helper result in wrapper');
        }
        const sub = new SubtitleTrack({
          id: 'sub_wrap',
          cues: [{ start: 0, end: 2.0, text: 'Xin chào', words }],
          y: 360,
        });
        const label = new TextNode({
          id: 'lbl_wrap',
          text: `Dur ${est.toFixed(1)}s`,
          fontSize: 44,
          color: PALETTE.inkPure,
          x: 0,
          y: -40,
        });
        ctx.stage.add(label, sub);
        ctx.timeline.registerRoot(ctx.stage.root);
        ctx.timeline.to(label, { opacity: 1 }, { start: 0, end: 0.4 });
        ctx.timeline.bake();
      },
    };

    const objAudit = await runVisualAudit(sceneObj, {
      chromePath: chrome,
      sampleFrames: [45],
      checkStaticHolds: false,
      checkMomentum: false,
      verbose: false,
    });
    assert.equal(objAudit.passed, true, `In-memory scene object wrapper audit failed: ${JSON.stringify(objAudit.violations || objAudit)}`);

    // 2. Module scene fetching ./captions.srt and ./captions.vtt must resolve over HTTP via rewriteSceneImportsForHttp
    const sceneDir = path.join(isolatedTmp, 'http-captions-scene');
    await fs.mkdir(sceneDir, { recursive: true });
    await fs.writeFile(
      path.join(sceneDir, 'captions.srt'),
      '1\n00:00:00,000 --> 00:00:02,000\nPhụ đề SRT\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(sceneDir, 'captions.vtt'),
      'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nPhụ đề VTT\n',
      'utf8',
    );
    const indexUrl = `${pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href}`;
    const sceneFile = path.join(sceneDir, 'scene.mjs');
    await fs.writeFile(
      sceneFile,
      [
        `import { Stage, TextNode, SubtitleTrack, parseSrt, parseVtt, PALETTE } from '${indexUrl}';`,
        `const _srtRef = './captions.srt';`,
        `const _vttRef = \`./captions.vtt\`;`,
        `const _fsNode = typeof process !== 'undefined' ? process.getBuiltinModule?.('node:fs/promises') : null;`,
        `const _srtText = _fsNode`,
        `  ? await _fsNode.readFile(new URL(_srtRef, import.meta.url), 'utf8')`,
        `  : await (await fetch(new URL(_srtRef, import.meta.url).href)).text();`,
        `const _vttText = _fsNode`,
        `  ? await _fsNode.readFile(new URL(_vttRef, import.meta.url), 'utf8')`,
        `  : await (await fetch(new URL(_vttRef, import.meta.url).href)).text();`,
        `const srtCues = parseSrt(_srtText);`,
        `const vttCues = parseVtt(_vttText);`,
        `export default {`,
        `  id: 'low5-http-captions',`,
        `  fps: 60,`,
        `  durationInFrames: 120,`,
        `  width: 1920,`,
        `  height: 1080,`,
        `  setup(ctx) {`,
        `    const title = new TextNode({ id: 'cap_title', text: vttCues[0].text, fontSize: 48, color: PALETTE.inkPure, x: 0, y: -40 });`,
        `    const sub = new SubtitleTrack({ id: 'cap_sub', cues: srtCues, y: 360 });`,
        `    ctx.stage.add(title, sub);`,
        `    ctx.timeline.registerRoot(ctx.stage.root);`,
        `    ctx.timeline.to(title, { opacity: 1 }, { start: 0, end: 0.4 });`,
        `    ctx.timeline.bake();`,
        `  },`,
        `};`,
      ].join('\n'),
      'utf8',
    );

    const fileAudit = await runVisualAudit(sceneFile, {
      chromePath: chrome,
      sampleFrames: [45],
      checkStaticHolds: false,
      checkMomentum: false,
      verbose: false,
    });
    assert.equal(fileAudit.passed, true, `File scene with ./captions.srt & ./captions.vtt failed HTTP audit: ${JSON.stringify(fileAudit.violations || fileAudit)}`);
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = prevTemp;
    if (prevTmp === undefined) delete process.env.TMP;
    else process.env.TMP = prevTmp;
    await fs.rm(isolatedTmp, { recursive: true, force: true });
  }
});

test('HIGH-2: MultiPlaneMedia._planeNodes layout sidecar transform parity across applySidecarsToScene and auditSceneGeometry', () => {
  const stage = new Stage({ grainOpacity: 0 });
  const tl = new Timeline({ fps: 60, duration: 2.0 });

  const planeText = new TextNode({
    id: 'mpm_plane_label',
    text: 'Nhãn lớp sâu'.normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 30,
    color: PALETTE.inkPure,
  });
  const mpm = new MultiPlaneMedia({
    id: 'mpm_parity_host',
    x: -360,
    y: -120,
    width: 360,
    height: 220,
    clipToBounds: false,
    planes: [{ id: 'txt_plane', node: planeText, depth: 0 }],
  });
  stage.add(mpm);
  tl.registerRoot(stage.root);
  tl.bake();

  const beforeGeo = auditSceneGeometry(stage, tl, [0]);
  assert.equal(beforeGeo.passed, true, `Unexpected geometry errors before layout sidecar: ${JSON.stringify(beforeGeo.violations)}`);
  const beforeRec = beforeGeo.geometryPerFrame[0].nodes.find((n) => n.id === 'mpm_plane_label');
  assert.ok(beforeRec, 'auditSceneGeometry must include MultiPlaneMedia._planeNodes child');
  const beforeCenterX = beforeRec.screenBounds.x + beforeRec.screenBounds.width * 0.5;
  const beforeCenterY = beforeRec.screenBounds.y + beforeRec.screenBounds.height * 0.5;
  // mpm is at (-360, -120) -> world (0,0) maps to (960 - 360, 540 - 120) = (600, 420)
  assert.ok(Math.abs(beforeCenterX - 600) <= 2, `Expected hosted centerX ~600, got ${beforeCenterX}`);
  assert.ok(Math.abs(beforeCenterY - 420) <= 2, `Expected hosted centerY ~420, got ${beforeCenterY}`);

  // Apply layout sidecar moving mpm_plane_label by (+140, +80)
  applySidecarsToScene(stage, tl, {
    layout: {
      version: 1,
      nodes: {
        mpm_plane_label: { x: 140, y: 80, scaleX: 1.1, scaleY: 1.1, rotation: 0 },
      },
      waypoints: {},
    },
  });
  tl.evaluateFrame(0);
  assert.equal(planeText.x, 140);
  assert.equal(planeText.y, 80);

  const afterGeo = auditSceneGeometry(stage, tl, [0]);
  const afterRec = afterGeo.geometryPerFrame[0].nodes.find((n) => n.id === 'mpm_plane_label');
  assert.ok(afterRec);
  const afterCenterX = afterRec.screenBounds.x + afterRec.screenBounds.width * 0.5;
  const afterCenterY = afterRec.screenBounds.y + afterRec.screenBounds.height * 0.5;
  assert.ok(Math.abs(afterCenterX - 740) <= 2, `Expected updated hosted centerX ~740, got ${afterCenterX}`);
  assert.ok(Math.abs(afterCenterY - 500) <= 2, `Expected updated hosted centerY ~500, got ${afterCenterY}`);

  // Moving planeText offscreen triggers clipping violation in auditSceneGeometry
  applySidecarsToScene(stage, tl, {
    layout: {
      version: 1,
      nodes: { mpm_plane_label: { x: 1600, y: 0 } },
      waypoints: {},
    },
  });
  const clipGeo = auditSceneGeometry(stage, tl, [0]);
  assert.equal(clipGeo.passed, false);
  assert.ok(clipGeo.violations.some((v) => v.rule === 'clipping' && v.nodeIds.includes('mpm_plane_label')));

  // Compound node (EditorialCallout) hosted inside MultiPlaneMedia._planeNodes maps auditSubBounds via hostMat
  const compoundStage = new Stage({ grainOpacity: 0 });
  const compoundTl = new Timeline({ fps: 60, duration: 2.0 });
  const hostedCallout = new EditorialCallout({
    id: 'hosted_callout',
    kicker: 'ĐỊNH LÝ'.normalize('NFC'),
    title: 'Độ dốc'.normalize('NFC'),
    body: 'Kiểm tra tọa độ phẳng.'.normalize('NFC'),
    x: 20,
    y: 10,
    width: 320,
  });
  const compoundMpm = new MultiPlaneMedia({
    id: 'mpm_compound_host',
    x: -300,
    y: -150,
    width: 440,
    height: 260,
    clipToBounds: false,
    planes: [{ id: 'callout_plane', node: hostedCallout, x: 40, y: 20, depth: 0 }],
  });
  compoundStage.add(compoundMpm);
  compoundTl.registerRoot(compoundStage.root);
  compoundTl.bake();
  const compoundGeo = auditSceneGeometry(compoundStage, compoundTl, [0]);
  assert.equal(compoundGeo.passed, true, `Expected hosted EditorialCallout sub-bounds to pass inside safe area, got ${JSON.stringify(compoundGeo.violations)}`);
  const hostedRec = compoundGeo.geometryPerFrame[0].nodes.find((n) => n.id === 'hosted_callout');
  assert.ok(hostedRec && Array.isArray(hostedRec.auditSubBounds) && hostedRec.auditSubBounds.length > 0);
  const subMinX = Math.min(...hostedRec.auditSubBounds.map((sb) => sb.x));
  const subMaxX = Math.max(...hostedRec.auditSubBounds.map((sb) => sb.x + sb.width));
  // host screenBounds x = 960 - 300 + 40 + 20 - 160 = 560; inner text sub-bounds sit inside [560, 880] around x = 599
  assert.ok(Math.abs(hostedRec.screenBounds.x - 560) <= 2, `Expected hosted screenBounds.x ~560, got ${hostedRec.screenBounds.x}`);
  assert.ok(subMinX >= hostedRec.screenBounds.x && subMaxX <= hostedRec.screenBounds.x + hostedRec.screenBounds.width);
  assert.ok(Math.abs(subMinX - 599) <= 4, `Expected hosted auditSubBounds minX ~599, got ${subMinX}`);
});

test('VisualAuditor inspects active TransformMatchingMath/MathDerivation sub-expression accents and worst-case domMathColors contrast', () => {
  // 1. Pass 1: TransformMatchingMath active sub-expression chromatic accents & domMathColors
  const stage = new Stage({ grainOpacity: 0 });
  const tl = new Timeline({ fps: 60, duration: 2.0 });
  const tm = new TransformMatchingMath({
    id: 'qa_tmath_colors',
    source: new MathExpr({
      latex: 'x + y',
      color: PALETTE.inkPure,
      partColors: { x: PALETTE.accentAmber },
    }),
    target: new MathExpr({
      latex: 'y + z',
      color: PALETTE.accentSlate,
      partStyles: { z: { color: PALETTE.accentCoral } },
    }),
    progress: 0,
    x: 0,
    y: 0,
  });
  stage.add(tm);
  tl.to(tm, { progress: 1 }, { at: 0, duration: 1.0, ease: 'linear' });
  tl.registerRoot(stage.root);
  tl.bake();

  const geo = auditSceneGeometry(stage, tl, [0, 30, 60], { checkMomentum: false });
  const f0 = geo.geometryPerFrame[0];
  const f30 = geo.geometryPerFrame[1];
  const f60 = geo.geometryPerFrame[2];

  // Frame 0 (p = 0): only source active -> accentAmber, domMathColors = ['#FFFFFF']
  assert.deepEqual(f0.accents, ['#eab308']);
  assert.deepEqual(f0.nodes.find((n) => n.id === 'qa_tmath_colors').domMathColors, [PALETTE.inkPure]);

  // Frame 30 (p = 0.5): both source & target active -> 3 chromatic accents (#eab308, #60a5fa, #f87171) + both fg colors
  assert.equal(f30.accents.length, 3);
  assert.ok(f30.accents.includes('#eab308'));
  assert.ok(f30.accents.includes('#60a5fa'));
  assert.ok(f30.accents.includes('#f87171'));
  assert.deepEqual(f30.nodes.find((n) => n.id === 'qa_tmath_colors').domMathColors, [PALETTE.inkPure, PALETTE.accentSlate]);
  assert.ok(geo.violations.some((v) => v.frame === 30 && v.rule === 'accent-budget'), 'Expected >2 accents mid-morph to trigger accent-budget');

  // Frame 60 (p = 1): only target active -> accentSlate & accentCoral, domMathColors = ['#60A5FA']
  assert.equal(f60.accents.length, 2);
  assert.ok(f60.accents.includes('#60a5fa'));
  assert.ok(f60.accents.includes('#f87171'));
  assert.ok(!f60.accents.includes('#eab308'));
  assert.deepEqual(f60.nodes.find((n) => n.id === 'qa_tmath_colors').domMathColors, [PALETTE.accentSlate]);

  // 2. Pass 1: MathDerivation active transition accents & domMathColors
  const dStage = new Stage({ grainOpacity: 0 });
  const dTl = new Timeline({ fps: 60, duration: 2.0 });
  const deriv = new MathDerivation({
    id: 'qa_deriv_colors',
    steps: [
      new MathExpr({ latex: 'a', color: PALETTE.inkPure }),
      new MathExpr({ latex: 'b', color: PALETTE.accentAmber }),
      new MathExpr({ latex: 'c', color: PALETTE.accentSlate }),
    ],
    x: 0,
    y: 0,
  });
  dStage.add(deriv);
  dTl.to(deriv, { progress: 1 }, { at: 0, duration: 1.0, ease: 'linear' });
  dTl.registerRoot(dStage.root);
  dTl.bake();

  const dGeo = auditSceneGeometry(dStage, dTl, [0, 15, 60], { checkMomentum: false });
  assert.deepEqual(dGeo.geometryPerFrame[0].accents, []);
  assert.deepEqual(dGeo.geometryPerFrame[0].nodes.find((n) => n.id === 'qa_deriv_colors').domMathColors, [PALETTE.inkPure]);
  assert.deepEqual(dGeo.geometryPerFrame[1].accents, ['#eab308']);
  assert.deepEqual(dGeo.geometryPerFrame[1].nodes.find((n) => n.id === 'qa_deriv_colors').domMathColors, [PALETTE.inkPure, PALETTE.accentAmber]);
  assert.deepEqual(dGeo.geometryPerFrame[2].accents, ['#60a5fa']);
  assert.deepEqual(dGeo.geometryPerFrame[2].nodes.find((n) => n.id === 'qa_deriv_colors').domMathColors, [PALETTE.accentSlate]);

  // 3. Pass 2: auditCanvasPixels evaluates worst-case contrast across domMathColors
  const darkBuf = new Uint8ClampedArray(120 * 120 * 4);
  for (let i = 0; i < 120 * 120; i++) {
    darkBuf[i * 4] = 6;
    darkBuf[i * 4 + 1] = 6;
    darkBuf[i * 4 + 2] = 8;
    darkBuf[i * 4 + 3] = 255;
  }
  // node.color is bright #FFFFFF, but domMathColors includes unreadable dark target #1A1A1E -> MUST FAIL contrast
  const worstFail = auditCanvasPixels(
    { width: 120, height: 120, rgbaBuffer: darkBuf },
    {
      frame: 30,
      nodes: [{
        id: 'tmath_dark_target',
        type: 'TransformMatchingMath',
        visible: true,
        opacity: 1,
        color: PALETTE.inkPure,
        domMathColors: [PALETTE.inkPure, '#1A1A1E'],
        screenBounds: { x: 20, y: 20, width: 60, height: 30 },
      }],
    },
  );
  assert.equal(worstFail.passed, false);
  assert.ok(worstFail.minContrast < 4.5, `Expected worst-case contrast < 4.5, got ${worstFail.minContrast}`);
  assert.ok(worstFail.violations.some((v) => v.rule === 'contrast' && v.nodeIds.includes('tmath_dark_target')));

  // Bright pair [#FFFFFF, #EAB308] on #060608 passes with minContrast >= 10
  const bothPass = auditCanvasPixels(
    { width: 120, height: 120, rgbaBuffer: darkBuf },
    {
      frame: 30,
      nodes: [{
        id: 'tmath_bright_pair',
        type: 'TransformMatchingMath',
        visible: true,
        opacity: 1,
        color: PALETTE.inkPure,
        domMathColors: [PALETTE.inkPure, PALETTE.accentAmber],
        screenBounds: { x: 20, y: 20, width: 60, height: 30 },
      }],
    },
  );
  assert.equal(bothPass.passed, true);
  assert.ok(bothPass.minContrast >= 10 && bothPass.minContrast < 12, `Expected worst-case amber contrast ~10.8, got ${bothPass.minContrast}`);

  // 4. Non-finite progress (NaN) falls back to source sub-expression rather than dropping accents/domMathColors
  const nanStage = new Stage({ grainOpacity: 0 });
  const nanTl = new Timeline({ fps: 60, duration: 1.0 });
  const nanTm = new TransformMatchingMath({
    id: 'qa_tmath_nan',
    source: new MathExpr({ latex: 'x', color: PALETTE.accentAmber }),
    target: new MathExpr({ latex: 'y', color: PALETTE.accentSlate }),
  });
  nanTm.addUpdater(() => { nanTm.progress = Number.NaN; });
  nanStage.add(nanTm);
  nanTl.registerRoot(nanStage.root);
  nanTl.bake();
  const nanGeo = auditSceneGeometry(nanStage, nanTl, [0], { checkMomentum: false });
  assert.deepEqual(nanGeo.geometryPerFrame[0].accents, ['#eab308']);
  assert.deepEqual(nanGeo.geometryPerFrame[0].nodes.find((n) => n.id === 'qa_tmath_nan').domMathColors, [PALETTE.accentAmber]);
});

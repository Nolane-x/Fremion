import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  captureSceneFrames,
  renderSceneToMp4,
} from '../src/render/headless-renderer.js';
import { discoverFfmpegBinary } from '../src/render/ffmpeg-muxer.js';
import { parsePngBuffer, runVisualAudit } from '../src/qa/visual-auditor.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

function countColorPixelsInRect(parsedPng, rect, predicate) {
  const { width, height, rgbaBuffer } = parsedPng;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      const r = rgbaBuffer[idx];
      const g = rgbaBuffer[idx + 1];
      const b = rgbaBuffer[idx + 2];
      if (predicate(r, g, b)) count++;
    }
  }
  return count;
}

function computeRectMae(pngA, pngB, rect) {
  const { width, rgbaBuffer: a } = pngA;
  const { rgbaBuffer: b } = pngB;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(pngA.height, Math.ceil(rect.y + rect.height));
  let sum = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      sum += Math.abs(a[idx] - b[idx]) + Math.abs(a[idx + 1] - b[idx + 1]) + Math.abs(a[idx + 2] - b[idx + 2]);
      total += 3;
    }
  }
  return total > 0 ? sum / total : 0;
}

async function extractMp4FramePng(ffmpegPath, mp4Path, frameIndex, outPngPath) {
  await execFileAsync(
    ffmpegPath,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `select=eq(n\\,${frameIndex})`,
      '-vframes',
      '1',
      outPngPath,
    ],
    { windowsHide: true, timeout: 60_000 },
  );
  return fs.readFile(outPngPath);
}

test('W9-M3 Integration: Split-screen & PiP real Headless Chrome rendering with KaTeX MathExpr zero duplicate DOM ids & Hyper-Render PiP dedup safety', { timeout: 240_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m3-int-'));
  const splitScenePath = path.join(tmpDir, 'split-math-scene.js');
  const pipScenePath = path.join(tmpDir, 'pip-dedup-scene.js');

  const splitSceneSource = `import {
  PALETTE,
  MovingCamera,
  MultiCamera,
  VectorPath,
  MathExpr,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m3_split_math',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 10,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    // Left viewport frames x=-450 (amber disc + equation), Right viewport frames x=+450 (blue rect + equation)
    const camLeft = new MovingCamera({ x: -450, y: 0, zoom: 1.0 });
    const camRight = new MovingCamera({ x: 450, y: 0, zoom: 1.0 });
    const mc = MultiCamera.splitHorizontal(camLeft, camRight, {
      splitRatio: 0.5,
      gap: 0,
      dividerColor: '#52525B',
      dividerWidth: 3,
      labels: ['Góc nhìn Trái', 'Góc nhìn Phải'],
    });
    stage.setCamera(mc);
    timeline.registerCamera(mc);

    const amberCircle = VectorPath.circle(130, {
      id: 'amber_left',
      x: -450,
      y: -120,
      fill: PALETTE.accentAmber,
      fillOpacity: 1,
      stroke: PALETTE.accentAmber,
      strokeWidth: 4,
    });
    const blueRect = VectorPath.rect(-130, -130, 260, 260, {
      id: 'blue_right',
      x: 450,
      y: -120,
      fill: PALETTE.accentSlate,
      fillOpacity: 1,
      stroke: PALETTE.accentSlate,
      strokeWidth: 4,
    });

    // KaTeX MathExpr with explicit \\htmlId tokens positioned in both viewports' worlds
    const eqLeft = new MathExpr({
      id: 'eq_left',
      latex: '\\\\htmlId{tok_e}{E} = \\\\htmlId{tok_mc}{mc^2}',
      x: -450,
      y: 160,
      fontSize: 56,
      color: PALETTE.inkPure,
    });
    const eqRight = new MathExpr({
      id: 'eq_right',
      latex: '\\\\htmlId{tok_f}{F} = \\\\htmlId{tok_ma}{ma}',
      x: 450,
      y: 160,
      fontSize: 56,
      color: PALETTE.inkPure,
    });

    stage.add(amberCircle, blueRect, eqLeft, eqRight);
  },
};
`;

  const pipSceneSource = `import {
  PALETTE,
  StaticCamera,
  MovingCamera,
  MultiCamera,
  VectorPath,
  MathExpr,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m3_pip_dedup',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 20,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    // Main camera is completely static; ONLY pipCam moves during frames 0..9, then holds static 10..19
    const mainCam = new StaticCamera({ x: 0, y: 0, zoom: 1.0 });
    const pipCam = new MovingCamera({ x: -350, y: 0, zoom: 1.4 });
    const mc = MultiCamera.pictureInPicture(mainCam, pipCam, {
      corner: 'top-right',
      pipWidth: 520,
      pipHeight: 300,
      margin: 36,
      borderColor: '#EAB308',
      borderWidth: 3,
      borderRadius: 12,
      bg: '#060608',
      label: 'Cận cảnh PiP',
    });
    stage.setCamera(mc);
    timeline.registerCamera(mc);

    const blueMain = VectorPath.rect(-180, -140, 360, 280, {
      id: 'main_blue_box',
      x: -180,
      y: 80,
      fill: PALETTE.accentSlate,
      fillOpacity: 1,
      stroke: PALETTE.accentSlate,
      strokeWidth: 4,
    });

    const amberTarget = VectorPath.circle(90, {
      id: 'pip_amber_disc',
      x: 350,
      y: 0,
      fill: PALETTE.accentAmber,
      fillOpacity: 1,
      stroke: PALETTE.accentAmber,
      strokeWidth: 4,
    });

    const formula = new MathExpr({
      id: 'pip_formula',
      latex: '\\\\htmlId{pip_lhs}{\\\\nabla \\\\cdot E} = \\\\htmlId{pip_rhs}{\\\\frac{\\\\rho}{\\\\varepsilon_0}}',
      x: 350,
      y: 130,
      fontSize: 44,
      color: PALETTE.inkPure,
    });

    // Place a large bright white equation directly behind the top-right PiP box in main world coords
    // (mainCam is centered at (0,0) on 1920x1080 -> screen (1624, 186) is world (664, -354)).
    // At frame 0, pipCam looks at (-350, 0), so PiP interior MUST NOT show bleed-through from this MathExpr!
    const occludedFormula = new MathExpr({
      id: 'occluded_main_eq',
      latex: '\\\\mathbf{EEEEEEEE}',
      x: 660,
      y: -350,
      fontSize: 72,
      color: PALETTE.inkPure,
    });

    stage.add(blueMain, amberTarget, formula, occludedFormula);

    // Move ONLY pipCam from x=-350 to x=+350 across t = 0..10/30s (frames 0..10), then hold static
    timeline.to(pipCam, { x: 350 }, { at: 0, duration: 10 / 30, ease: 'linear' });
  },
};
`;

  try {
    await fs.writeFile(splitScenePath, splitSceneSource, 'utf8');
    await fs.writeFile(pipScenePath, pipSceneSource, 'utf8');

    // 1. Real Headless Chrome DOM inspection via Studio on Split-Screen scene
    const studio = await startStudioServer(splitScenePath, { port: 0, host: '127.0.0.1' });
    try {
      await withCdpBrowser(
        async (cdp) => {
          await cdp.navigate(studio.url, { timeoutMs: 45_000 });
          await cdp.evaluate(async () => {
            for (let i = 0; i < 80; i++) {
              const layers = document.querySelectorAll('#fm-math-layer .fm-vp-math-layer');
              const katexNodes = document.querySelectorAll('#fm-math-layer .katex');
              if (layers.length === 2 && katexNodes.length >= 2) break;
              await new Promise((r) => setTimeout(r, 100));
            }
          });

          const domCheck = await cdp.evaluate(() => {
            const vpLayers = Array.from(document.querySelectorAll('#fm-math-layer .fm-vp-math-layer'));
            const allIdEls = Array.from(document.querySelectorAll('[id]'));
            const allIds = allIdEls.map((el) => el.getAttribute('id'));
            const seen = new Set();
            const duplicates = [];
            for (const id of allIds) {
              if (seen.has(id)) duplicates.push(id);
              seen.add(id);
            }
            const mathLayerIds = Array.from(document.querySelectorAll('#fm-math-layer [id]')).map((el) => el.getAttribute('id'));
            return {
              vpCount: vpLayers.length,
              vpOverflows: vpLayers.map((el) => el.style.overflow),
              vpRects: vpLayers.map((el) => ({
                id: el.dataset.viewportId,
                left: el.style.left,
                width: el.style.width,
              })),
              duplicates,
              mathLayerIds,
              katexCount: document.querySelectorAll('#fm-math-layer .katex').length,
            };
          });

          assert.equal(domCheck.vpCount, 2, `Expected 2 .fm-vp-math-layer containers, got ${domCheck.vpCount}`);
          assert.deepEqual(domCheck.vpOverflows, ['hidden', 'hidden']);
          assert.deepEqual(domCheck.duplicates, [], `Duplicate DOM ids detected: ${JSON.stringify(domCheck.duplicates)}`);
          assert.ok(domCheck.katexCount >= 2, `Expected rendered KaTeX in both viewports, got ${domCheck.katexCount}`);
          assert.ok(domCheck.mathLayerIds.includes('tok_e'), 'Canonical \\htmlId tok_e must be present');
          assert.ok(
            domCheck.mathLayerIds.some((id) => id.startsWith('fm_vp_') && id.endsWith('_tok_e')),
            `Expected re-scoped clone id for tok_e, got ${JSON.stringify(domCheck.mathLayerIds)}`,
          );

          const exceptions = cdp.getConsoleEvents().filter((e) => e.kind === 'exception');
          assert.deepEqual(exceptions, [], `Unexpected Chrome console exceptions: ${JSON.stringify(exceptions)}`);
        },
        { width: 1280, height: 800, workspacePrefix: 'fremion-w9m3-dom-' },
      );
    } finally {
      await studio.close();
    }

    // 2. Real Headless Chrome pixel verification on Split-Screen scene
    const splitCaps = await captureSceneFrames(splitScenePath, { frames: [0] });
    const splitPng = parsePngBuffer(splitCaps[0].buffer);
    assert.equal(splitPng.width, 1920);
    assert.equal(splitPng.height, 1080);

    const isAmber = (r, g, b) => r > 180 && g > 130 && b < 70;
    const isBlue = (r, g, b) => b > 180 && r < 140;
    const isBrightWhite = (r, g, b) => r > 200 && g > 200 && b > 200;

    // Left half [0..960] has amber circle & KaTeX bright pixels, ZERO blue rect pixels
    const leftAmber = countColorPixelsInRect(splitPng, { x: 80, y: 150, width: 800, height: 500 }, isAmber);
    const leftBlue = countColorPixelsInRect(splitPng, { x: 80, y: 150, width: 800, height: 500 }, isBlue);
    const leftMath = countColorPixelsInRect(splitPng, { x: 120, y: 600, width: 720, height: 220 }, isBrightWhite);
    assert.ok(leftAmber > 5000, `Expected amber circle pixels in left viewport, got ${leftAmber}`);
    assert.equal(leftBlue, 0, `Left viewport must not contain right-only blue rect pixels, got ${leftBlue}`);
    assert.ok(leftMath > 200, `Expected rendered KaTeX pixels in left viewport, got ${leftMath}`);

    // Right half [960..1920] has blue rect & KaTeX bright pixels, ZERO amber circle pixels
    const rightBlue = countColorPixelsInRect(splitPng, { x: 1040, y: 150, width: 800, height: 500 }, isBlue);
    const rightAmber = countColorPixelsInRect(splitPng, { x: 1040, y: 150, width: 800, height: 500 }, isAmber);
    const rightMath = countColorPixelsInRect(splitPng, { x: 1080, y: 600, width: 720, height: 220 }, isBrightWhite);
    assert.ok(rightBlue > 5000, `Expected blue rect pixels in right viewport, got ${rightBlue}`);
    assert.equal(rightAmber, 0, `Right viewport must not contain left-only amber pixels, got ${rightAmber}`);
    assert.ok(rightMath > 200, `Expected rendered KaTeX pixels in right viewport, got ${rightMath}`);

    // 3. Hyper-Render dedup (dedupStaticFrames: true) MUST NOT freeze when only PiP camera moves
    const pipMp4 = path.join(tmpDir, 'pip-dedup.mp4');
    const renderRes = await renderSceneToMp4(pipScenePath, {
      outPath: pipMp4,
      proxy: 0.5,
      imageFormat: 'png',
      crf: 14,
      dedupStaticFrames: true,
      mastering: false,
    });
    assert.equal(renderRes.stats.dedupEnabled, true);
    assert.ok(
      renderRes.stats.capturedFrames >= 11,
      `PiP camera moves across frames 0..10 so >= 11 frames must be captured, got ${renderRes.stats.capturedFrames}`,
    );
    assert.ok(
      renderRes.stats.reusedFrames >= 7,
      `Static tail frames 11..19 should validly dedup, got reusedFrames=${renderRes.stats.reusedFrames}`,
    );

    // Extract frames 0 and 10 from the deduped MP4 (at proxy 0.5 => 960x540) and verify PiP pixels changed!
    const ffmpegPath = await discoverFfmpegBinary();
    const [f0Buf, f10Buf] = await Promise.all([
      extractMp4FramePng(ffmpegPath, pipMp4, 0, path.join(tmpDir, 'pip_f0.png')),
      extractMp4FramePng(ffmpegPath, pipMp4, 10, path.join(tmpDir, 'pip_f10.png')),
    ]);
    const f0Png = parsePngBuffer(f0Buf);
    const f10Png = parsePngBuffer(f10Buf);

    // At proxy 0.5, PiP box (x=1364..1884, y=36..336) maps to (x=682..942, y=18..168)
    const pipRectHalf = { x: 690, y: 26, width: 244, height: 134 };
    const pipMae = computeRectMae(f0Png, f10Png, pipRectHalf);
    assert.ok(pipMae > 5.0, `Expected PiP viewport pixels to change between f=0 and f=10 under dedup=true, got MAE=${pipMae}`);

    // At frame 0, pipCam looks at empty dark space (-350, 0); occluded_main_eq in main viewport MUST NOT bleed through PiP
    const pipInteriorNoLabel = { x: 700, y: 60, width: 224, height: 96 };
    const pipBleedWhiteF0 = countColorPixelsInRect(f0Png, pipInteriorNoLabel, isBrightWhite);
    assert.equal(pipBleedWhiteF0, 0, `Main-viewport MathExpr must be occluded behind opaque PiP, got ${pipBleedWhiteF0} bright pixels`);

    // At frame 10, pipCam centers on amber disc (x=350), so PiP interior must show amber pixels
    const pipAmberF10 = countColorPixelsInRect(f10Png, pipRectHalf, isAmber);
    assert.ok(pipAmberF10 > 800, `Expected amber disc inside PiP at frame 10, got ${pipAmberF10}`);

    // Meanwhile main viewport left region (blue box at proxy 0.5) stays stable
    const mainRectHalf = { x: 250, y: 200, width: 240, height: 200 };
    const mainMae = computeRectMae(f0Png, f10Png, mainRectHalf);
    assert.ok(mainMae < 2.0, `Expected static main viewport pixels to remain unchanged, got MAE=${mainMae}`);

    // 4. Real Headless Chrome verification of zIndexMode: 'global' + semi-transparent rgba(6,6,8,0.5) PiP alpha attenuation
    const translucentScenePath = path.join(tmpDir, 'pip-translucent-global.js');
    const translucentSceneSource = `import {
  PALETTE,
  StaticCamera,
  MovingCamera,
  MultiCamera,
  MathExpr,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m3_pip_translucent_global',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 2,
  setup({ stage, timeline }) {
    stage.zIndexMode = 'global';
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    const mainCam = new StaticCamera({ x: 0, y: 0, zoom: 1.0 });
    const pipCam = new MovingCamera({ x: -800, y: 0, zoom: 1.0 });
    const mc = MultiCamera.pictureInPicture(mainCam, pipCam, {
      corner: 'top-right',
      pipWidth: 520,
      pipHeight: 300,
      margin: 36,
      borderColor: '#EAB308',
      borderWidth: 2,
      borderRadius: 12,
      bg: 'rgba(6, 6, 8, 0.5)',
    });
    stage.setCamera(mc);
    timeline.registerCamera(mc);

    const eqBehind = new MathExpr({
      id: 'semi_occluded_eq',
      latex: '\\\\mathbf{MMMMMMMM}',
      x: 660,
      y: -350,
      fontSize: 72,
      color: PALETTE.inkPure,
    });
    stage.add(eqBehind);
  },
};
`;
    await fs.writeFile(translucentScenePath, translucentSceneSource, 'utf8');
    const transCaps = await captureSceneFrames(translucentScenePath, { frames: [0] });
    const transPng = parsePngBuffer(transCaps[0].buffer);
    const pipFullInterior = { x: 1384, y: 76, width: 480, height: 240 };
    const isMidGrayAttenuated = (r, g, b) => r >= 70 && r <= 185 && g >= 70 && g <= 185 && b >= 70 && b <= 185;
    const transMidGray = countColorPixelsInRect(transPng, pipFullInterior, isMidGrayAttenuated);
    const transFullWhite = countColorPixelsInRect(transPng, pipFullInterior, isBrightWhite);
    assert.ok(
      transMidGray > 200,
      `Semi-transparent rgba(6,6,8,0.5) PiP must attenuate underlying MathExpr to ~50% gray (not erase it), got ${transMidGray} mid-gray pixels`,
    );
    assert.equal(
      transFullWhite,
      0,
      `Semi-transparent rgba(6,6,8,0.5) PiP must not allow unattenuated >200 full-white bleed-through, got ${transFullWhite} pixels`,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
});

test('W9-M3 Hostile QA Integration (Live Chrome CDP): [H1] zero leaked HUD clones, [H2] cloned gradient SVG pointsToOwnGrad, [H7] auditSceneGeometry Pass 1 on Split+PiP, [H8] rotated VP0 TransformMatchingMath diffPx===0 in unrotated VP1', { timeout: 240_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m3-qa-'));
  const h1h2ScenePath = path.join(tmpDir, 'h1-h2-hud-grad.js');
  const h7SplitPath = path.join(tmpDir, 'h7-split-audit.js');
  const h7PipPath = path.join(tmpDir, 'h7-pip-audit.js');
  const h8RefPath = path.join(tmpDir, 'h8-tmath-ref.js');
  const h8RotPath = path.join(tmpDir, 'h8-tmath-rot.js');

  const h1h2Source = `import {
  PALETTE,
  Camera,
  MovingCamera,
  MultiCamera,
  MathExpr,
  linearGradient,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m3_h1_h2_chrome',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 10,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    const camLeft = new MovingCamera({ x: 0, y: 0, zoom: 1 });
    const camRight = new MovingCamera({ x: 0, y: 0, zoom: 1 });
    const mc = MultiCamera.splitHorizontal(camLeft, camRight, { splitRatio: 0.5, gap: 0 });
    mc.getViewport('left').includeHud = true;
    mc.getViewport('right').includeHud = false;
    stage.setCamera(mc);
    timeline.registerCamera(mc);

    const gradMath = new MathExpr({
      id: 'grad_sqrt',
      latex: '\\\\sqrt{x^2 + y^2}',
      x: 0,
      y: 0,
      fontSize: 64,
      color: linearGradient({
        stops: [
          { offset: 0, color: PALETTE.accentAmber },
          { offset: 1, color: PALETTE.accentSlate },
        ],
      }),
    });
    const hudEq = new MathExpr({
      id: 'hud_mixed_eq',
      latex: '\\\\Delta t = 1',
      x: 0,
      y: -360,
      fontSize: 40,
      color: PALETTE.inkPure,
    });
    stage.add(gradMath);
    stage.addHud(hudEq);

    // Expose transition helper for live CDP [H1] verification
    globalThis.__fmTestSwitchToSingleCamera = () => {
      stage.setCamera(new Camera({ x: 0, y: 0, zoom: 1 }));
      const canvas = document.getElementById('fm-stage');
      const ctx = canvas?.getContext('2d');
      if (ctx) stage.renderFrame(ctx, 0, { frame: 0 });
    };
  },
};
`;

  const h7SplitSource = `import {
  PALETTE,
  MovingCamera,
  MultiCamera,
  VectorPath,
  MathExpr,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m3_h7_split',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 10,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    const mc = MultiCamera.splitHorizontal(
      new MovingCamera({ x: -450, y: 0, zoom: 1 }),
      new MovingCamera({ x: 450, y: 0, zoom: 1 }),
      { dividerWidth: 0 },
    );
    stage.setCamera(mc);
    timeline.registerCamera(mc);

    stage.add(
      VectorPath.circle(110, { id: 'h7_left_circle', x: -450, y: -120, fill: PALETTE.accentAmber }),
      VectorPath.rect(-110, -110, 220, 220, { id: 'h7_right_rect', x: 450, y: -120, fill: PALETTE.accentSlate }),
      new MathExpr({ id: 'h7_eq_left', latex: 'E = mc^2', x: -450, y: 150, fontSize: 52, color: PALETTE.inkPure }),
      new MathExpr({ id: 'h7_eq_right', latex: 'F = ma', x: 450, y: 150, fontSize: 52, color: PALETTE.inkPure }),
    );
  },
};
`;

  const h7PipSource = `import {
  PALETTE,
  StaticCamera,
  MovingCamera,
  MultiCamera,
  VectorPath,
  MathExpr,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m3_h7_pip',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 10,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    const mc = MultiCamera.pictureInPicture(
      new StaticCamera({ x: 0, y: 0, zoom: 1 }),
      new MovingCamera({ x: 350, y: 0, zoom: 1.3 }),
      { corner: 'top-right', pipWidth: 480, pipHeight: 280, margin: 36, bg: '#060608' },
    );
    stage.setCamera(mc);
    timeline.registerCamera(mc);

    stage.add(
      VectorPath.rect(-150, -120, 300, 240, { id: 'h7_main_box', x: -240, y: 40, fill: PALETTE.accentSlate }),
      VectorPath.circle(80, { id: 'h7_pip_disc', x: 350, y: 0, fill: PALETTE.accentAmber }),
      new MathExpr({ id: 'h7_pip_eq', latex: '\\\\nabla \\\\cdot E = 0', x: 350, y: 160, fontSize: 44, color: PALETTE.inkPure }),
    );
  },
};
`;

  const buildH8Scene = (vp0Rotation) => `import {
  PALETTE,
  MovingCamera,
  MultiCamera,
  TransformMatchingMath,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m3_h8_tmath_${vp0Rotation === 0 ? 'ref' : 'rot'}',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 5,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0;
    stage.radialGlow = 0;

    const cam0 = new MovingCamera({ x: 0, y: 0, zoom: 1, rotation: ${vp0Rotation} });
    const cam1 = new MovingCamera({ x: 0, y: 0, zoom: 1, rotation: 0 });
    const mc = MultiCamera.splitHorizontal(cam0, cam1, { splitRatio: 0.5, gap: 0, dividerWidth: 0 });
    stage.setCamera(mc);
    timeline.registerCamera(mc);

    const tm = new TransformMatchingMath({
      id: 'h8_tmath',
      source: '\\\\htmlId{a}{a} + \\\\htmlId{b}{b} = \\\\frac{\\\\htmlId{c}{c}}{\\\\htmlId{d}{d}}',
      target: '\\\\htmlId{b}{b} + \\\\htmlId{a}{a} = \\\\frac{\\\\htmlId{d}{d}}{\\\\htmlId{c}{c}}',
      x: 0,
      y: 0,
      fontSize: 56,
      color: PALETTE.inkPure,
      progress: 0.2,
    });
    stage.add(tm);
    timeline.to(tm, { progress: 0.5 }, { at: 0, duration: 2 / 30, ease: 'linear' });
  },
};
`;

  try {
    await Promise.all([
      fs.writeFile(h1h2ScenePath, h1h2Source, 'utf8'),
      fs.writeFile(h7SplitPath, h7SplitSource, 'utf8'),
      fs.writeFile(h7PipPath, h7PipSource, 'utf8'),
      fs.writeFile(h8RefPath, buildH8Scene(0), 'utf8'),
      fs.writeFile(h8RotPath, buildH8Scene(0.65), 'utf8'),
    ]);

    // 1. Live Chrome CDP verification of [H1] & [H2]
    const studio = await startStudioServer(h1h2ScenePath, { port: 0, host: '127.0.0.1' });
    try {
      await withCdpBrowser(
        async (cdp) => {
          await cdp.navigate(studio.url, { timeoutMs: 45_000 });
          await cdp.evaluate(async () => {
            for (let i = 0; i < 80; i++) {
              const layers = document.querySelectorAll('#fm-math-layer .fm-vp-math-layer');
              const grads = document.querySelectorAll('#fm-math-layer linearGradient, #fm-math-layer radialGradient');
              if (layers.length === 2 && grads.length >= 2) break;
              await new Promise((r) => setTimeout(r, 100));
            }
          });

          // [H2] Every viewport's gradient <svg> must reference a gradient <id> inside THAT SAME viewport
          const h2Check = await cdp.evaluate(() => {
            const vpLayers = Array.from(document.querySelectorAll('#fm-math-layer .fm-vp-math-layer'));
            const perViewport = vpLayers.map((vpEl) => {
              const ownGradIds = new Set(
                Array.from(vpEl.querySelectorAll('linearGradient[id], radialGradient[id]'))
                  .map((g) => g.getAttribute('id')),
              );
              const svgs = Array.from(vpEl.querySelectorAll('svg'));
              const refs = [];
              for (const svg of svgs) {
                const styleVal = svg.getAttribute('style') || svg.style.fill || '';
                const fillAttr = svg.getAttribute('fill') || '';
                const combined = `${styleVal} ${fillAttr}`;
                const m = combined.match(/url\(\s*["']?#([^"')]+)["']?\s*\)/);
                if (m) {
                  refs.push({ refId: m[1], pointsToOwnGrad: ownGradIds.has(m[1]) });
                }
              }
              return {
                vpId: vpEl.dataset.viewportId,
                ownGradIds: [...ownGradIds],
                refs,
              };
            });
            const allIds = Array.from(document.querySelectorAll('[id]')).map((e) => e.getAttribute('id'));
            const uniqueIds = new Set(allIds);
            return {
              vpCount: vpLayers.length,
              perViewport,
              hasDuplicateIds: uniqueIds.size !== allIds.length,
            };
          });

          assert.equal(h2Check.vpCount, 2);
          assert.equal(h2Check.hasDuplicateIds, false, '[H2] Duplicate DOM IDs found in live Chrome');
          for (const vpInfo of h2Check.perViewport) {
            assert.ok(vpInfo.ownGradIds.length > 0, `[H2] Expected gradient defs in viewport ${vpInfo.vpId}`);
            assert.ok(vpInfo.refs.length > 0, `[H2] Expected SVG url(#grad) fill in viewport ${vpInfo.vpId}`);
            for (const ref of vpInfo.refs) {
              assert.equal(
                ref.pointsToOwnGrad,
                true,
                `[H2] Viewport ${vpInfo.vpId} SVG ref #${ref.refId} did not point to own gradient defs ${JSON.stringify(vpInfo.ownGradIds)}`,
              );
            }
          }

          // [H1] Transition MultiCamera (mixed HUD embedding) -> single Camera -> zero leaked clones in #fm-math-layer
          const h1Check = await cdp.evaluate(() => {
            const beforeClones = document.querySelectorAll('#fm-math-layer [data-fm-vp-clone]').length;
            globalThis.__fmTestSwitchToSingleCamera();
            const layer = document.getElementById('fm-math-layer');
            const vpContainers = layer.querySelectorAll('.fm-vp-math-layer').length;
            const afterClones = layer.querySelectorAll('[data-fm-vp-clone]').length;
            const directFlaggedClones = Array.from(layer.children).filter(
              (c) => c._fmVpClone === true || c._fmWrappedMathEl?._fmVpClone === true,
            ).length;
            const hudNodes = Array.from(layer.querySelectorAll('[data-node-id="hud_mixed_eq"]')).length;
            return { beforeClones, vpContainers, afterClones, directFlaggedClones, hudNodes };
          });

          assert.ok(h1Check.beforeClones >= 1, `[H1] Expected at least 1 clone before switch, got ${h1Check.beforeClones}`);
          assert.equal(h1Check.vpContainers, 0, '[H1] All .fm-vp-math-layer containers must be removed');
          assert.equal(h1Check.afterClones, 0, '[H1] Zero [data-fm-vp-clone] elements may remain after switching to single Camera');
          assert.equal(h1Check.directFlaggedClones, 0, '[H1] Zero _fmVpClone direct children may remain in #fm-math-layer');
          assert.equal(h1Check.hudNodes, 1, '[H1] Exactly 1 canonical HUD MathExpr must remain visible');
        },
        { width: 1280, height: 800, workspacePrefix: 'fremion-w9m3-h1h2-' },
      );
    } finally {
      await studio.close();
    }

    // 2. [H4] Studio Server GET /api/scene reflects replaced stage.camera installed during setup()
    const h4Studio = await startStudioServer(h7SplitPath, { port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${h4Studio.url}/api/scene`);
      assert.equal(res.status, 200);
      const sceneJson = await res.json();
      const leftCircle = sceneJson.nodes.find((n) => n.id === 'h7_left_circle');
      assert.ok(leftCircle, '[H4] Expected h7_left_circle in /api/scene nodes');
      // Active camera in mc is camLeft centered at x=-450 -> h7_left_circle at x=-450 projects to screen center x=960 (not 510!)
      assert.ok(
        Math.abs((leftCircle.bounds.x + leftCircle.bounds.width * 0.5) - 960) < 1,
        `[H4] /api/scene must project through replaced stage.camera (center x=960), got ${JSON.stringify(leftCircle.bounds)}`,
      );
    } finally {
      await h4Studio.close();
    }

    // 3. [H7] Live Headless Chrome Pass 1+2 runVisualAudit on Split-Screen & PiP scenes
    const [splitReport, pipReport] = await Promise.all([
      runVisualAudit(h7SplitPath, { frames: [0], checkMomentum: false }),
      runVisualAudit(h7PipPath, { frames: [0], checkMomentum: false }),
    ]);
    const splitPass1Errors = (splitReport.violations || []).filter((v) => v.severity === 'error');
    const pipPass1Errors = (pipReport.violations || []).filter((v) => v.severity === 'error');
    assert.deepEqual(splitPass1Errors, [], `[H7] Split-screen audit errors: ${JSON.stringify(splitPass1Errors)}`);
    assert.deepEqual(pipPass1Errors, [], `[H7] PiP audit errors: ${JSON.stringify(pipPass1Errors)}`);
    assert.equal(splitReport.passed, true, '[H7] Split-screen runVisualAudit must pass');
    assert.equal(pipReport.passed, true, '[H7] PiP runVisualAudit must pass');

    // 4. [H8] Live Chrome CDP pixel-diff: rotated VP0 must produce ZERO pixel corruption in unrotated VP1
    // Capture frame 0 AND frame 2 (so frame 0 paints rotated VP0 transform onto tmath._domElement,
    // then frame 2 calls _syncDomTransform() while tmath._domElement still carries rotated VP0 transform!)
    const [refCaps, rotCaps] = await Promise.all([
      captureSceneFrames(h8RefPath, { frames: [0, 2] }),
      captureSceneFrames(h8RotPath, { frames: [0, 2] }),
    ]);
    const refPng = parsePngBuffer(refCaps[1].buffer);
    const rotPng = parsePngBuffer(rotCaps[1].buffer);
    assert.equal(refPng.width, 1920);
    assert.equal(refPng.height, 1080);

    // Compare every single pixel in Viewport 1 (x: 960..1920, y: 0..1080)
    const { width: pw, height: ph, rgbaBuffer: a } = refPng;
    const { rgbaBuffer: b } = rotPng;
    let diffPx = 0;
    let sumAbs = 0;
    let totalChannels = 0;
    let vp1BrightPx = 0;
    for (let y = 0; y < ph; y++) {
      for (let x = 960; x < pw; x++) {
        const idx = (y * pw + x) * 4;
        const dr = Math.abs(a[idx] - b[idx]);
        const dg = Math.abs(a[idx + 1] - b[idx + 1]);
        const db = Math.abs(a[idx + 2] - b[idx + 2]);
        if (a[idx] > 180 && a[idx + 1] > 180 && a[idx + 2] > 180) vp1BrightPx++;
        if (dr !== 0 || dg !== 0 || db !== 0) diffPx++;
        sumAbs += dr + dg + db;
        totalChannels += 3;
      }
    }
    const mae = sumAbs / totalChannels;
    assert.ok(vp1BrightPx > 200, `[H8] Sanity check: expected rendered TransformMatchingMath pixels in VP1, got ${vp1BrightPx}`);
    assert.equal(diffPx, 0, `[H8] Rotated VP0 poisoned unrotated VP1 TransformMatchingMath: diffPx=${diffPx}, mae=${mae}`);
    assert.equal(mae, 0, `[H8] Expected mae === 0 in unrotated VP1, got ${mae}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
});

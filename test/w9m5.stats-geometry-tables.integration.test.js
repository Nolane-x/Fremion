import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { captureSceneFrames } from '../src/render/headless-renderer.js';
import { parsePngBuffer, runVisualAudit } from '../src/qa/visual-auditor.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

function countPixelsInRect(parsedPng, rect, predicate) {
  const { width, height, rgbaBuffer } = parsedPng;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      if (predicate(rgbaBuffer[idx], rgbaBuffer[idx + 1], rgbaBuffer[idx + 2])) {
        count++;
      }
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

test('W9-M5 Integration: Real Headless Chrome rendering & VisualAuditor QA for DistributionPlot, BoxPlot, ViolinPlot, reactive GeometryKit, Axes.getArea/getRiemannRectangles & KaTeX MathTable', { timeout: 240_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m5-int-'));
  const showcasePath = path.join(tmpDir, 'w9m5-showcase.js');
  const axesTablePath = path.join(tmpDir, 'w9m5-axes-mathtable.js');

  const showcaseSource = `import {
  PALETTE,
  Node,
  Group,
  TextNode,
  VectorPath,
  DistributionPlot,
  BoxPlot,
  ViolinPlot,
  Polygon,
  ConvexHull,
  Circumcircle,
  Incircle,
  bindCircumcircle,
  bindIncircle,
  bindMidpoint,
  MathTable,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m5_stats_geo_table_integration',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 30,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0.25;
    stage.radialGlow = 0.04;

    const title = new TextNode({
      id: 'w9m5_title',
      text: 'Thống kê Xác suất, Hình học Động & Bảng KaTeX',
      x: 0,
      y: -425,
      fontSize: 38,
      fontWeight: 700,
      color: PALETTE.inkPure,
    });

    // 1. Top-Left: Normal DistributionPlot with amber right-tail shading
    const distPlot = new DistributionPlot({
      id: 'w9m5_dist',
      distribution: 'normal',
      params: { mu: 0, sigma: 1 },
      x: -440,
      y: -175,
      width: 500,
      height: 245,
      color: PALETTE.accentSlate,
      strokeWidth: 2.8,
      shadedRegions: [
        { from: 1.645, to: Infinity, color: PALETTE.accentAmber, opacity: 0.45, label: 'p = 5%' },
      ],
      markers: [{ x: 0, label: 'μ = 0', color: PALETTE.ink }],
      title: 'Phân phối Chuẩn N(0, 1)',
      fontSize: 14,
    });

    // 2. Top-Right: BoxPlot + ViolinPlot side by side
    const sampleA = [-2.1, -1.4, -0.9, -0.5, -0.2, 0.1, 0.4, 0.7, 1.1, 1.6, 3.2];
    const sampleB = [-1.5, -1.1, -0.7, -0.3, 0.2, 0.6, 0.9, 1.3, 1.8, 2.1];

    const boxPlot = new BoxPlot({
      id: 'w9m5_box',
      x: 155,
      y: -175,
      width: 310,
      height: 245,
      series: [
        { label: 'Mẫu A', values: sampleA, color: PALETTE.accentSlate },
        { label: 'Mẫu B', values: sampleB, color: PALETTE.accentAmber },
      ],
      notched: true,
      showMean: true,
      showOutliers: true,
      title: 'Biểu đồ Hộp (Tukey)',
      fontSize: 13,
    });

    const violinPlot = new ViolinPlot({
      id: 'w9m5_violin',
      x: 545,
      y: -175,
      width: 310,
      height: 245,
      series: [
        { label: 'Mật độ A', values: sampleA, color: PALETTE.accentSlate },
        { label: 'Mật độ B', values: sampleB, color: PALETTE.accentAmber },
      ],
      showBox: true,
      showMedian: true,
      title: 'Biểu đồ Violin (KDE)',
      fontSize: 13,
    });

    // 3. Bottom-Left: Reactive Circumcircle, Incircle & ConvexHull
    const geoGroup = new Group({ id: 'w9m5_geo', x: -440, y: 210 });
    const ptA = new Node({ id: 'geo_a', x: -115, y: 65 });
    const ptB = new Node({ id: 'geo_b', x: 115, y: 65 });
    const ptC = new Node({ id: 'geo_c', x: -25, y: -95 });

    const hull = new ConvexHull(
      [[-150, 85], [150, 85], [135, -80], [-25, -110], [-140, -60], [0, 10], [45, -15]],
      { id: 'geo_hull', stroke: PALETTE.inkDim, fill: '#17171D', fillOpacity: 0.45, strokeWidth: 1.5, meta: { allowOverlap: true } },
    );
    const tri = new Polygon([[-115, 65], [115, 65], [-25, -95]], {
      id: 'geo_tri',
      stroke: PALETTE.inkPure,
      strokeWidth: 2.2,
      fill: null,
      meta: { allowOverlap: true },
    });
    const cc = new Circumcircle([-115, 65], [115, 65], [-25, -95], {
      id: 'geo_cc',
      stroke: PALETTE.accentSlate,
      strokeWidth: 2.2,
      meta: { allowOverlap: true },
    });
    const ic = new Incircle([-115, 65], [115, 65], [-25, -95], {
      id: 'geo_ic',
      stroke: PALETTE.accentAmber,
      strokeWidth: 2.2,
      meta: { allowOverlap: true },
    });
    const midDot = VectorPath.circle(5, {
      id: 'geo_mid',
      fill: PALETTE.accentAmber,
      stroke: PALETTE.bg,
      strokeWidth: 1,
      meta: { allowOverlap: true },
    });

    geoGroup.add(hull, cc, ic, tri, ptA, ptB, ptC, midDot);
    bindCircumcircle(cc, ptA, ptB, ptC);
    bindIncircle(ic, ptA, ptB, ptC);
    bindMidpoint(midDot, ptA, ptC);
    tri.addUpdater(() => {
      tri.setVertices([
        { x: ptA.x, y: ptA.y },
        { x: ptB.x, y: ptB.y },
        { x: ptC.x, y: ptC.y },
      ]);
    }, { priority: 50 });

    // 4. Bottom-Right: True KaTeX MathTable
    const mathTable = new MathTable({
      id: 'w9m5_mathtable',
      x: 340,
      y: 210,
      headers: [{ text: 'Phân phối' }, 'f(x)', '\\\\mathbb{E}[X]'],
      rows: [
        [{ text: 'Chuẩn' }, '\\\\frac{1}{\\\\sqrt{2\\\\pi}\\\\sigma} e^{-(x-\\\\mu)^2/2\\\\sigma^2}', '\\\\mu'],
        [{ text: 'Mũ' }, '\\\\lambda e^{-\\\\lambda x}', '\\\\frac{1}{\\\\lambda}'],
        [{ text: 'Poisson' }, '\\\\frac{\\\\lambda^k e^{-\\\\lambda}}{k!}', '\\\\lambda'],
      ],
      colWidths: [155, 290, 125],
      rowHeight: 58,
      headerHeight: 50,
      colAligns: ['left', 'center', 'center'],
      includeOuterLines: true,
      includeVerticalLines: true,
      fontSize: 20,
      headerFontSize: 18,
    });
    mathTable.highlightCell(0, 1, PALETTE.accentAmber);

    stage.add(title, distPlot, boxPlot, violinPlot, geoGroup, mathTable);
    timeline.to(ptC, { x: 55, y: -85 }, { at: 0, duration: 1.0, ease: 'power2.inOut' });
  },
};
`;

  const axesTableSource = `import {
  PALETTE,
  Axes,
  TextNode,
  MathTable,
} from ${JSON.stringify(INDEX_URL)};

export default {
  id: 'w9m5_axes_mathtable_dom_test',
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 15,
  setup({ stage, timeline }) {
    stage.grainOpacity = 0;
    stage.vignette = 0.2;
    stage.radialGlow = 0.03;

    const title = new TextNode({
      id: 'at_title',
      text: 'Diện tích Giao nhau, Tổng Riemann & MathTable Copy',
      x: 0,
      y: -410,
      fontSize: 36,
      fontWeight: 700,
      color: PALETTE.inkPure,
    });

    // Left: Axes.getArea with crossing curves (sin vs cos) + getRiemannRectangles
    const axes = new Axes({
      id: 'at_axes',
      x: -410,
      y: 20,
      width: 580,
      height: 360,
      xRange: [0, 6.2832, 1.5708],
      yRange: [-1.4, 1.4, 0.7],
      showGrid: true,
      showTickLabels: false,
    });
    const sinCurve = axes.plot((x) => Math.sin(x), { xRange: [0, 6.2832], stroke: PALETTE.accentAmber, strokeWidth: 2.6 });
    const cosCurve = axes.plot((x) => Math.cos(x), { xRange: [0, 6.2832], stroke: PALETTE.accentSlate, strokeWidth: 2.6 });
    axes.getArea(sinCurve, {
      boundedGraph: cosCurve,
      xRange: [0, 6.2832],
      samples: 120,
      splitSignColors: [PALETTE.accentAmber, PALETTE.accentSlate],
      fillOpacity: 0.35,
    });
    axes.getRiemannRectangles((x) => Math.sin(x), {
      xRange: [0, 3.1416],
      dx: 0.5236,
      inputSampleType: 'midpoint',
      color: PALETTE.accentSlate,
      fillOpacity: 0.25,
      stroke: PALETTE.inkFaint,
      strokeWidth: 1,
    });

    // Right: Original MathTable (left/right colAligns with KaTeX fractions) + isolated copy() with explicit \\htmlId
    const tblOrig = new MathTable({
      id: 'at_mt_orig',
      x: 380,
      y: -110,
      headers: [{ text: 'Hàm' }, '\\\\int_0^\\\\pi f(x)\\\\,dx'],
      rows: [
        ['\\\\htmlId{tok_sin}{\\\\frac{\\\\sin x}{1+x^2}}', '\\\\htmlId{tok_val}{\\\\frac{\\\\pi}{2}}'],
        ['\\\\cos x', '0'],
      ],
      colWidths: [240, 220],
      colAligns: ['left', 'right'],
      cellPaddingX: 18,
      rowHeight: 58,
      headerHeight: 48,
      includeOuterLines: true,
      fontSize: 22,
    });

    const tblCopy = tblOrig.copy({ id: 'at_mt_copy' });
    tblCopy.x = 380;
    tblCopy.y = 165;
    tblCopy.highlightCell(0, 0, PALETTE.accentAmber);

    stage.add(title, axes, tblOrig, tblCopy);
    timeline.to(tblOrig, { y: -102 }, { at: 0, duration: 0.5, ease: 'linear' });
  },
};
`;

  try {
    await fs.writeFile(showcasePath, showcaseSource, 'utf8');
    await fs.writeFile(axesTablePath, axesTableSource, 'utf8');

    // 1. Capture showcase frames & verify distinct RGB pixels + reactive geometry motion + 0 VisualAuditor errors
    const caps = await captureSceneFrames(showcasePath, { frames: [0, 20] });
    assert.equal(caps.length, 2);
    const png0 = parsePngBuffer(caps[0].buffer);
    const png20 = parsePngBuffer(caps[1].buffer);

    const isAmber = (r, g, b) => r > 80 && g > 60 && r > b + 50;
    const isBlue = (r, g, b) => b > 80 && b > r + 25;
    const isBright = (r, g, b) => r > 180 && g > 180 && b > 180;

    // Top-left DistributionPlot has blue PDF + amber shaded tail
    assert.ok(countPixelsInRect(png0, { x: 200, y: 180, width: 620, height: 340 }, isBlue) > 250, 'Expected blue PDF pixels in DistributionPlot');
    assert.ok(countPixelsInRect(png0, { x: 200, y: 180, width: 620, height: 340 }, isAmber) > 200, 'Expected amber shaded tail pixels in DistributionPlot');

    // Top-right BoxPlot + ViolinPlot have blue & amber series
    assert.ok(countPixelsInRect(png0, { x: 930, y: 180, width: 780, height: 340 }, isBlue) > 400, 'Expected blue BoxPlot/ViolinPlot pixels');
    assert.ok(countPixelsInRect(png0, { x: 930, y: 180, width: 780, height: 340 }, isAmber) > 400, 'Expected amber BoxPlot/ViolinPlot pixels');

    // Bottom-left Reactive Geometry has moving Circumcircle (blue) & Incircle (amber)
    const geoRect = { x: 300, y: 580, width: 440, height: 360 };
    assert.ok(countPixelsInRect(png0, geoRect, isBlue) > 120, 'Expected blue Circumcircle pixels');
    assert.ok(countPixelsInRect(png0, geoRect, isAmber) > 80, 'Expected amber Incircle pixels');
    const geoMae = computeRectMae(png0, png20, geoRect);
    assert.ok(geoMae > 0.5, `Expected reactive Circumcircle/Incircle motion between frames 0 and 20 (MAE=${geoMae.toFixed(2)})`);

    // Bottom-right MathTable has rendered white KaTeX pixels + amber highlight
    const mtRect = { x: 1000, y: 600, width: 620, height: 320 };
    assert.ok(countPixelsInRect(png0, mtRect, isBright) > 400, 'Expected rendered KaTeX glyphs in MathTable');
    assert.ok(countPixelsInRect(png0, mtRect, isAmber) > 150, 'Expected amber highlighted cell in MathTable');

    const audit1 = await runVisualAudit(showcasePath, { frames: [0, 20] });
    const errors1 = audit1.violations.filter((v) => v.severity === 'error');
    assert.deepEqual(errors1, [], `Showcase scene VisualAuditor errors: ${JSON.stringify(errors1)}`);

    // 2. Real Headless Chrome DOM verification of MathTable + MathTable.copy() (zero duplicate DOM IDs!)
    const studio = await startStudioServer(axesTablePath, { port: 0, host: '127.0.0.1' });
    try {
      await withCdpBrowser(
        async (cdp) => {
          await cdp.navigate(studio.url, { timeoutMs: 45_000 });
          await cdp.evaluate(async () => {
            for (let i = 0; i < 80; i++) {
              const katexEls = document.querySelectorAll('#fm-math-layer .katex');
              if (katexEls.length >= 10) break;
              await new Promise((r) => setTimeout(r, 100));
            }
          });

          const domCheck = await cdp.evaluate(() => {
            const allIds = Array.from(document.querySelectorAll('[id]')).map((el) => el.getAttribute('id'));
            const seen = new Set();
            const duplicates = [];
            for (const id of allIds) {
              if (seen.has(id)) duplicates.push(id);
              seen.add(id);
            }
            const katexEls = Array.from(document.querySelectorAll('#fm-math-layer .katex'));
            const visibleKatex = katexEls.filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 1 && r.height > 1;
            });
            const mathLayerIds = Array.from(document.querySelectorAll('#fm-math-layer [id]')).map((el) => el.getAttribute('id'));
            return {
              duplicates,
              katexCount: katexEls.length,
              visibleKatexCount: visibleKatex.length,
              mathLayerIds,
            };
          });

          assert.deepEqual(domCheck.duplicates, [], `Duplicate DOM IDs found: ${JSON.stringify(domCheck.duplicates)}`);
          assert.ok(domCheck.visibleKatexCount >= 10, `Expected >= 10 visible KaTeX cells across original + copy MathTables, got ${domCheck.visibleKatexCount}`);
          assert.ok(domCheck.mathLayerIds.includes('tok_sin'), 'Canonical \\htmlId tok_sin must be mounted in #fm-math-layer');
          assert.ok(
            domCheck.mathLayerIds.some((id) => id.startsWith('fm_tok_') && id.endsWith('_tok_sin')),
            `Expected scoped clone id fm_tok_*_tok_sin in #fm-math-layer, got ${JSON.stringify(domCheck.mathLayerIds)}`,
          );

          // LOW-5 live Chrome pixel-alignment verification on Frame 0 AND Frame 5 (post Timeline resetToInitialState!)
          const measureAlign = () => cdp.evaluate(() => {
            const layer = document.getElementById('fm-math-layer');
            const layerRect = layer.getBoundingClientRect();
            const scaleX = layerRect.width / 1920;
            const leftNode = document.getElementById('tok_sin')?.closest('.fm-math-node');
            const rightNode = document.getElementById('tok_val')?.closest('.fm-math-node');
            const lRect = leftNode.getBoundingClientRect();
            const rRect = rightNode.getBoundingClientRect();
            return {
              leftEdgeStageX: (lRect.left - layerRect.left) / scaleX,
              rightEdgeStageX: (rRect.right - layerRect.left) / scaleX,
              leftWidth: lRect.width / scaleX,
              rightWidth: rRect.width / scaleX,
            };
          });
          // Expected stage X: tblOrig.x=380, totalW=460 -> left=-230, cellPaddingX=18 -> leftEdge=960+380-230+18=1128, rightEdge=960+380+230-18=1552
          const alignF0 = await measureAlign();
          // Linux FreeType renders KaTeX ~3.42px wider than Windows DirectWrite (still well below ~31px pre-fix bug).
          assert.ok(
            Math.abs(alignF0.leftEdgeStageX - 1128) <= 5.0,
            `Frame 0 left-aligned KaTeX fraction expected leftEdge=1128, got ${alignF0.leftEdgeStageX.toFixed(2)}`,
          );
          assert.ok(
            Math.abs(alignF0.rightEdgeStageX - 1552) <= 5.0,
            `Frame 0 right-aligned KaTeX fraction expected rightEdge=1552, got ${alignF0.rightEdgeStageX.toFixed(2)}`,
          );

          // Seek Studio scrubber to Frame 5 (triggers Timeline.evaluateFrame -> resetToInitialState -> draw -> _syncMathLayer)
          await cdp.evaluate(async () => {
            const scrubber = document.getElementById('frame-scrubber');
            scrubber.value = '5';
            scrubber.dispatchEvent(new Event('input', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 150));
          });
          const alignF5 = await measureAlign();
          assert.ok(
            Math.abs(alignF5.leftEdgeStageX - 1128) <= 5.0,
            `Frame 5 left-aligned KaTeX fraction drifted after Timeline reset: expected 1128, got ${alignF5.leftEdgeStageX.toFixed(2)}`,
          );
          assert.ok(
            Math.abs(alignF5.rightEdgeStageX - 1552) <= 5.0,
            `Frame 5 right-aligned KaTeX fraction drifted after Timeline reset: expected 1552, got ${alignF5.rightEdgeStageX.toFixed(2)}`,
          );

          const exceptions = cdp.getConsoleEvents().filter((e) => e.kind === 'exception');
          assert.deepEqual(exceptions, [], `Unexpected Chrome console exceptions: ${JSON.stringify(exceptions)}`);
        },
        { width: 1280, height: 800, workspacePrefix: 'fremion-w9m5-dom-' },
      );
    } finally {
      await studio.close();
    }

    // 3. VisualAuditor on Axes.getArea + getRiemannRectangles + dual MathTable scene
    const audit2 = await runVisualAudit(axesTablePath, { frames: [0] });
    const errors2 = audit2.violations.filter((v) => v.severity === 'error');
    assert.deepEqual(errors2, [], `Axes + MathTable scene VisualAuditor errors: ${JSON.stringify(errors2)}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

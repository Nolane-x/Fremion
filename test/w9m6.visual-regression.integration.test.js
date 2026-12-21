import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { captureSceneFrames } from '../src/render/headless-renderer.js';
import { runVisualAudit } from '../src/qa/visual-auditor.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import {
  decodePngRgba,
  comparePngBuffers,
  assertBitIdenticalFrames,
} from './lib/visual-regression.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

function countNonBgPixels(decoded, rect) {
  const { width, height, rgba } = decoded;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      if (r > 30 || g > 30 || b > 30) count++;
    }
  }
  return count;
}

test('W9-M6 Integration: All 6 Manim tutorial scenes pass real Headless Chrome VisualAuditor with 0 errors', { timeout: 240_000 }, async () => {
  const tutorials = [
    'scenes/examples/manim/01-basic-shapes-and-animate.js',
    'scenes/examples/manim/02-math-tex-and-matching.js',
    'scenes/examples/manim/03-calculus-and-riemann.js',
    'scenes/examples/manim/04-multi-camera-and-sections.js',
    'scenes/examples/manim/05-3d-mesh-and-camera3d.js',
    'scenes/examples/manim/06-svg-geometry-and-stats.js',
  ];

  for (const rel of tutorials) {
    const abs = path.join(REPO_ROOT, rel);
    const report = await runVisualAudit(abs, {
      sampleCount: 4,
      keepArtifacts: false,
    });
    assert.equal(
      report.passed,
      true,
      `Tutorial ${rel} failed VisualAuditor: ${JSON.stringify(report.violations?.filter((v) => v.severity === 'error'))}`,
    );
    const errors = (report.violations ?? []).filter((v) => v.severity === 'error');
    assert.equal(errors.length, 0, `Tutorial ${rel} emitted ${errors.length} error violation(s)`);
  }
});

test('W9-M6 Integration: Independent dual-render bit-identical determinism & distinct animation frames via visual-regression harness', { timeout: 180_000 }, async () => {
  const tut02 = path.join(REPO_ROOT, 'scenes/examples/manim/02-math-tex-and-matching.js');
  const tut01 = path.join(REPO_ROOT, 'scenes/examples/manim/01-basic-shapes-and-animate.js');

  // Capture Tutorial 02 twice across completely independent Chrome sessions
  const runA = await captureSceneFrames(tut02, {
    frames: [30, 195],
    format: 'png',
    strict: true,
  });
  const runB = await captureSceneFrames(tut02, {
    frames: [30, 195],
    format: 'png',
    strict: true,
  });

  const det30 = assertBitIdenticalFrames(runA[0].buffer, runB[0].buffer, 'tut02-f30');
  assert.equal(det30.diffPixels, 0);
  assert.equal(det30.ssim, 1.0);
  assert.equal(det30.mae, 0);

  const det195 = assertBitIdenticalFrames(runA[1].buffer, runB[1].buffer, 'tut02-f195');
  assert.equal(det195.diffPixels, 0);
  assert.equal(det195.ssim, 1.0);
  assert.equal(det195.mae, 0);

  // Early vs late animation states must be visually distinct
  const stateCmp = comparePngBuffers(runA[0].buffer, runA[1].buffer, { maxDiffRatio: 0.001 });
  assert.ok(stateCmp.diffPixels > 500, `Expected > 500 differing pixels between f=30 and f=195, got ${stateCmp.diffPixels}`);
  assert.ok(stateCmp.ssim < 0.99, `Expected ssim < 0.99 between distinct animation states, got ${stateCmp.ssim}`);

  // Also verify Tutorial 01 dual-render determinism at mid-transform frame
  const t1A = await captureSceneFrames(tut01, { frames: [120], format: 'png', strict: true });
  const t1B = await captureSceneFrames(tut01, { frames: [120], format: 'png', strict: true });
  assertBitIdenticalFrames(t1A[0].buffer, t1B[0].buffer, 'tut01-f120');
});

test('W9-M6 Integration: Manim compat showcase (Title, MarkupText, BulletedList, MathTex, Circle, Arrow, DoubleArrow) renders cleanly in Chrome CDP with zero duplicate DOM IDs', { timeout: 180_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m6-compat-'));
  const scenePath = path.join(tmpDir, 'compat-showcase.js');

  const source = `import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  MarkupText,
  BulletedList,
  MathTex,
  Circle,
  Arrow,
  DoubleArrow,
  Paragraph,
  TransformMatchingTex,
  FadeIn,
} from ${JSON.stringify(INDEX_URL)};

export class CompatShowcaseScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.22;
    this.stage.radialGlow = 0.04;

    const title = new Title('Thử nghiệm Lớp Tương thích Manim CE', {
      id: 'compat_title',
      y: -405,
      fontSize: 38,
    });

    const markup = new MarkupText(
      '<b>Đậm</b> · <i>Nghiêng</i> · <u>Gạch chân</u> · <span color="#EAB308">Điểm nhấn Vàng</span>',
      { id: 'compat_markup', x: 0, y: -285, fontSize: 28 },
    );

    const list = new BulletedList(
      ['Kiến trúc PluginRegistry an toàn', '$\\\\sum_{k=1}^{n} k = \\\\frac{n(n+1)}{2}$', 'Kiểm thử hồi quy hình ảnh thuần JS'],
      { id: 'compat_list', x: -420, y: -15, fontSize: 24, buff: 24 },
    );
    list.fadeAllBut(1, 0.35);

    const circle = new Circle({
      id: 'compat_circle',
      radius: 75,
      color: PALETTE.accentSlate,
      fillOpacity: 0.14,
      strokeWidth: 3,
      x: 340,
      y: -85,
    });

    const arrow = new Arrow([240, 65], [440, 65], {
      id: 'compat_arrow',
      color: PALETTE.accentAmber,
      strokeWidth: 3.5,
    });

    const darrow = new DoubleArrow([240, 140], [440, 140], {
      id: 'compat_darrow',
      color: PALETTE.ink,
      strokeWidth: 3,
    });

    const eq1 = new MathTex(['e^{i\\pi}', '+', '1', '=', '0'], {
      id: 'compat_eq1',
      x: 0,
      y: 265,
      fontSize: 44,
      color: PALETTE.inkPure,
    });
    const eq2 = new MathTex(['e^{i\\pi}', '=', '-1'], {
      id: 'compat_eq2',
      x: 0,
      y: 265,
      fontSize: 44,
      color: PALETTE.inkPure,
    });

    const para = new Paragraph(['Xác minh 4 lớp: API · Hành vi · Hình ảnh · Xác định'], {
      id: 'compat_para',
      x: 0,
      y: 385,
      fontSize: 22,
      alignment: 'center',
      color: PALETTE.inkMuted,
    });

    this.add(title, markup, list, circle, arrow, darrow, eq1, para);
    this.play(new FadeIn(title, { runTime: 0.2 }));
    this.play(new TransformMatchingTex(eq1, eq2, { runTime: 0.8 }));
    this.wait(0.4);
  }
}

export default defineScene(CompatShowcaseScene, { id: 'w9m6_compat_showcase', fps: 30 });
`;

  try {
    await fs.writeFile(scenePath, source, 'utf8');

    const audit = await runVisualAudit(scenePath, { sampleCount: 3, keepArtifacts: false });
    assert.equal(
      audit.passed,
      true,
      `Compat showcase failed VisualAuditor: ${JSON.stringify(audit.violations?.filter((v) => v.severity === 'error'))}`,
    );

    const cap = await captureSceneFrames(scenePath, { frames: [35], format: 'png', strict: true });
    const decoded = decodePngRgba(cap[0].buffer);
    assert.equal(decoded.width, 1920);
    assert.equal(decoded.height, 1080);

    // Verify rendered pixels in Title, MarkupText, BulletedList, Circle/Arrows, and MathTex regions
    assert.ok(countNonBgPixels(decoded, { x: 420, y: 90, width: 1080, height: 110 }) > 300, 'Title must render pixels');
    assert.ok(countNonBgPixels(decoded, { x: 420, y: 210, width: 1080, height: 95 }) > 250, 'MarkupText must render pixels');
    assert.ok(countNonBgPixels(decoded, { x: 250, y: 400, width: 650, height: 260 }) > 350, 'BulletedList must render pixels');
    assert.ok(countNonBgPixels(decoded, { x: 1150, y: 360, width: 320, height: 360 }) > 300, 'Circle/Arrow/DoubleArrow must render pixels');
    assert.ok(countNonBgPixels(decoded, { x: 760, y: 740, width: 400, height: 130 }) > 150, 'MathTex must render pixels');

    // Verify zero duplicate DOM IDs in #fm-math-layer inside live Studio browser
    const server = await startStudioServer(scenePath, { port: 0, host: '127.0.0.1' });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(server.url, { timeoutMs: 45_000 });
        await cdp.evaluate(async () => {
          for (let i = 0; i < 60; i++) {
            if (document.documentElement.dataset.fmReady === 'true') break;
            await new Promise((r) => setTimeout(r, 100));
          }
        });
        const dupCheck = await cdp.evaluate(() => {
          const layer = document.getElementById('fm-math-layer');
          const ids = [...(layer?.querySelectorAll('[id]') ?? [])].map((el) => el.id);
          const seen = new Set();
          const dups = [];
          for (const id of ids) {
            if (seen.has(id)) dups.push(id);
            seen.add(id);
          }
          return { totalIds: ids.length, dups };
        });
        assert.deepEqual(dupCheck.dups, [], `Duplicate DOM IDs found in #fm-math-layer: ${JSON.stringify(dupCheck.dups)}`);
      });
    } finally {
      await server.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('W9-M6 QA Integration [C1] & [H4] & [L4]: Live Chrome CDP verifies composite copy() renders matching pixels and explicit \\htmlId copies produce zero duplicate DOM IDs', { timeout: 180_000 }, async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w9m6-qa-copy-'));
  const scenePath = path.join(tmpDir, 'copy-parity-scene.js');

  const source = `import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  MarkupText,
  BulletedList,
  Paragraph,
  Tex,
  MathTex,
} from ${JSON.stringify(INDEX_URL)};

export class CopyParityScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0;
    this.stage.radialGlow = 0;

    // Left column: originals (x = -420)
    const titleOrig = new Title('Tiêu đề Bản Gốc', {
      id: 'title_orig',
      x: -420,
      y: -360,
      fontSize: 30,
      minUnderlineWidth: 260,
    });
    const markupOrig = new MarkupText(
      '<b>Đậm</b> · <span color="#EAB308">Điểm nhấn</span>',
      { id: 'markup_orig', x: -420, y: -210, fontSize: 26 },
    );
    const listOrig = new BulletedList(
      ['Mục một $x^2 + 1$ chuẩn', '$a^2 + b^2 = c^2$', 'Mục ba'],
      { id: 'list_orig', x: -640, y: 10, fontSize: 22, buff: 18 },
    );
    listOrig.fadeAllBut(1, 0.35);
    const paraOrig = new Paragraph(['Đoạn văn gốc dòng 1', 'Đoạn văn gốc dòng 2'], {
      id: 'para_orig',
      x: -420,
      y: 220,
      fontSize: 22,
      alignment: 'center',
      lineSpacing: 8,
    });

    // Right column: .copy() clones (x = +420)
    const titleCopy = titleOrig.copy({ id: 'title_copy' });
    titleCopy.x = 420;
    const markupCopy = markupOrig.copy({ id: 'markup_copy' });
    markupCopy.x = 420;
    const listCopy = listOrig.copy({ id: 'list_copy' });
    listCopy.x = 200;
    const paraCopy = paraOrig.copy({ id: 'para_copy' });
    paraCopy.x = 420;

    // Explicit \\htmlId on string & array MathTex / Tex + their .copy() clones
    const eqStrOrig = new MathTex('\\\\htmlId{lhs}{a^2} + \\\\htmlId{rhs}{b^2} = c^2', {
      id: 'eq_str_orig',
      x: -420,
      y: 350,
      fontSize: 30,
      color: PALETTE.inkPure,
    });
    const eqStrCopy = eqStrOrig.copy({ id: 'eq_str_copy' });
    eqStrCopy.x = 420;

    const eqArrOrig = new MathTex(['\\\\htmlId{inner}{e^{i\\\\pi}}', '+', '1', '=', '0'], {
      id: 'eq_arr_orig',
      x: -420,
      y: 425,
      fontSize: 28,
      color: PALETTE.inkPure,
    });
    const eqArrCopy = eqArrOrig.copy({ id: 'eq_arr_copy' });
    eqArrCopy.x = 420;

    const texOrig = new Tex('\\\\htmlId{tx_lhs}{\\\\alpha} + \\\\beta', {
      id: 'tex_orig',
      x: -100,
      y: 425,
      fontSize: 26,
      color: PALETTE.inkPure,
    });
    const texCopy = texOrig.copy({ id: 'tex_copy' });
    texCopy.x = 100;

    this.add(
      titleOrig, titleCopy,
      markupOrig, markupCopy,
      listOrig, listCopy,
      paraOrig, paraCopy,
      eqStrOrig, eqStrCopy,
      eqArrOrig, eqArrCopy,
      texOrig, texCopy,
    );
    this.wait(0.2);
  }
}

export default defineScene(CopyParityScene, { id: 'w9m6_qa_copy_parity', fps: 30 });
`;

  try {
    await fs.writeFile(scenePath, source, 'utf8');

    const cap = await captureSceneFrames(scenePath, { frames: [2], format: 'png', strict: true });
    const decoded = decodePngRgba(cap[0].buffer);
    assert.equal(decoded.width, 1920);
    assert.equal(decoded.height, 1080);

    // [C1] Verify ALL 4 composite .copy() regions render > 0 pixels closely matching their originals
    const pairs = [
      ['Title', { x: 240, y: 120, width: 600, height: 120 }, { x: 1080, y: 120, width: 600, height: 120 }],
      ['MarkupText', { x: 240, y: 290, width: 600, height: 90 }, { x: 1080, y: 290, width: 600, height: 90 }],
      ['BulletedList', { x: 280, y: 440, width: 560, height: 220 }, { x: 1120, y: 440, width: 560, height: 220 }],
      ['Paragraph', { x: 240, y: 710, width: 600, height: 110 }, { x: 1080, y: 710, width: 600, height: 110 }],
    ];
    for (const [name, origRect, copyRect] of pairs) {
      const origPx = countNonBgPixels(decoded, origRect);
      const copyPx = countNonBgPixels(decoded, copyRect);
      assert.ok(origPx > 150, `${name} original must render > 150 pixels, got ${origPx}`);
      assert.ok(copyPx > 150, `${name}.copy() must render > 150 pixels, got ${copyPx}`);
      const ratio = Math.min(origPx, copyPx) / Math.max(origPx, copyPx);
      assert.ok(ratio > 0.9, `${name}.copy() pixel count (${copyPx}) must closely match original (${origPx}), ratio=${ratio.toFixed(3)}`);
    }

    // [H4] Verify ZERO duplicate DOM IDs in #fm-math-layer across explicit \htmlId copies in live Chrome
    const server = await startStudioServer(scenePath, { port: 0, host: '127.0.0.1' });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(server.url, { timeoutMs: 45_000 });
        await cdp.evaluate(async () => {
          for (let i = 0; i < 60; i++) {
            if (document.documentElement.dataset.fmReady === 'true') break;
            await new Promise((r) => setTimeout(r, 100));
          }
        });
        const domCheck = await cdp.evaluate(() => {
          const layer = document.getElementById('fm-math-layer');
          const ids = [...(layer?.querySelectorAll('[id]') ?? [])].map((el) => el.id);
          const seen = new Set();
          const dups = [];
          for (const id of ids) {
            if (seen.has(id)) dups.push(id);
            seen.add(id);
          }
          return { totalIds: ids.length, ids, dups };
        });
        assert.ok(domCheck.totalIds >= 12, `Expected >= 12 scoped \\htmlId elements in #fm-math-layer, got ${domCheck.totalIds}`);
        assert.deepEqual(domCheck.dups, [], `Duplicate DOM IDs found in #fm-math-layer: ${JSON.stringify(domCheck.dups)}`);
        assert.ok(domCheck.ids.includes('lhs'), 'Original explicit id "lhs" must exist');
        assert.ok(domCheck.ids.includes('fm_tok_eq_str_copy_lhs'), 'Cloned explicit id "fm_tok_eq_str_copy_lhs" must exist');
        assert.ok(domCheck.ids.includes('inner'), 'Original nested array explicit id "inner" must exist');
        assert.ok(domCheck.ids.includes('fm_tok_eq_arr_copy_inner'), 'Cloned nested array explicit id "fm_tok_eq_arr_copy_inner" must exist');
        assert.ok(domCheck.ids.includes('tx_lhs'), 'Original Tex explicit id "tx_lhs" must exist');
        assert.ok(domCheck.ids.includes('fm_tok_tex_copy_tx_lhs'), 'Cloned Tex explicit id "fm_tok_tex_copy_tx_lhs" must exist');
      });
    } finally {
      await server.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

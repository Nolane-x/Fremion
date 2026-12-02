import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

export const tests = [
  {
    id: 't1-f6-01',
    tier: 1,
    feature: 'F6',
    name: 'excalidrawToSceneSpec maps Excalidraw v2 elements and converts top-left coords and 0..100 opacity',
    timeoutMs: 60_000,
    async run(ctx) {
      const { excalidrawToSceneSpec } = await import(srcUrl(ctx.repoRoot, 'src/bridge/excalidraw-codec.js'));

      const board = ctx.fixtures.makeValidExcalidraw({ title: 'Đạo hàm & Tích phân' });
      const spec = excalidrawToSceneSpec(board);
      assert.ok(spec && Array.isArray(spec.nodes) && spec.nodes.length >= 5);

      const serialized = JSON.stringify(spec);
      assert.ok(serialized.includes('HighlightBox'), 'Amber rectangle must map to HighlightBox');
      assert.ok(serialized.includes('TextNode'), 'Plain text must map to TextNode');
      assert.ok(serialized.includes('MathExpr'), '$$...$$ text must map to MathExpr');
      assert.ok(serialized.includes('Đạo hàm & Tích phân'), 'NFC Vietnamese title must be preserved');

      // Check freedraw opacity normalization (90 -> 0.9) and center-origin coordinate transform
      const sketchNode = spec.nodes.find((n) => n.id === 'sketch_curve' || n.nodeId === 'sketch_curve');
      assert.ok(sketchNode, 'Expected freedraw sketch_curve node in SceneBlueprint');
      assert.ok(Math.abs((sketchNode.opacity ?? 0) - 0.9) < 1e-6);

      // txt_title_vi at (x: 560, y: 220, w: 800, h: 64) inside 1920x1080 frame -> center (0, 252 - 540 = -288)
      const titleNode = spec.nodes.find((n) => n.id === 'txt_title_vi' || n.nodeId === 'txt_title_vi');
      assert.ok(titleNode, 'Expected txt_title_vi node');
      assert.ok(Math.abs(titleNode.x - 0) < 1e-3);
      assert.ok(Math.abs(titleNode.y - -288) < 1e-3);
    },
  },

  {
    id: 't1-f6-02',
    tier: 1,
    feature: 'F6',
    name: 'excalidrawToSceneSpec skips isDeleted elements and normalizes legacy v1 boundElementIds/strokeSharpness',
    timeoutMs: 60_000,
    async run(ctx) {
      const { excalidrawToSceneSpec } = await import(srcUrl(ctx.repoRoot, 'src/bridge/excalidraw-codec.js'));

      const board = ctx.fixtures.makeValidExcalidraw({ includeDeleted: true, includeLegacy: true });
      const spec = excalidrawToSceneSpec(board);
      const serialized = JSON.stringify(spec);

      assert.equal(serialized.includes('deleted_ghost'), false, 'isDeleted: true elements must be excluded');
      assert.equal(serialized.includes('legacy_rect'), true, 'Legacy v1 elements must be normalized and imported');
    },
  },

  {
    id: 't1-f6-03',
    tier: 1,
    feature: 'F6',
    name: 'fremion storyboard converts .excalidraw v2 into runnable ESM scene rendered by fremion thumbnail',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const boardPath = path.join(ctx.tempDir, 'board.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'storyboard-scene.js');
      const thumbPath = path.join(ctx.tempDir, 'storyboard-thumb.png');

      await fs.writeFile(boardPath, JSON.stringify(ctx.fixtures.makeValidExcalidraw(), null, 2), 'utf8');

      const sbRes = await ctx.cli.runFremion(['storyboard', boardPath, '--out', scenePath]);
      assert.equal(sbRes.code, 0, `fremion storyboard failed:\n${sbRes.stderr}`);

      const mod = await import(pathToFileURL(scenePath).href);
      const sceneDef = mod.default ?? mod;
      assert.equal(typeof sceneDef.setup, 'function');
      assert.equal(sceneDef.width, 1920);
      assert.equal(sceneDef.height, 1080);

      const thumbRes = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '60', '--out', thumbPath]);
      assert.equal(thumbRes.code, 0, `fremion thumbnail failed:\n${thumbRes.stderr}`);

      const analysis = await ctx.mediaProbe.analyzePng(thumbPath);
      assert.equal(analysis.width, 1920);
      assert.equal(analysis.height, 1080);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
    },
  },

  {
    id: 't1-f6-04',
    tier: 1,
    feature: 'F6',
    name: 'Bidirectional round-trip (Stage + Timeline -> sceneToExcalidraw -> excalidrawToSceneSpec) preserves choreography',
    timeoutMs: 60_000,
    async run(ctx) {
      const { sceneToExcalidraw, excalidrawToSceneSpec } = await import(
        srcUrl(ctx.repoRoot, 'src/bridge/excalidraw-codec.js')
      );
      const { Stage } = await import(srcUrl(ctx.repoRoot, 'src/core/stage.js'));
      const { Timeline } = await import(srcUrl(ctx.repoRoot, 'src/core/timeline.js'));
      const { TextNode } = await import(srcUrl(ctx.repoRoot, 'src/primitives/text-node.js'));
      const { MathExpr } = await import(srcUrl(ctx.repoRoot, 'src/primitives/math-expr.js'));

      const stage = new Stage({ width: 1920, height: 1080, seed: 604 });
      const timeline = new Timeline({ fps: 60 });
      timeline.registerRoot(stage.root);

      const title = new TextNode({ id: 'rt_title', text: 'Biến thiên liên tục', x: 0, y: -160, fontSize: 44 });
      const eq = new MathExpr({ id: 'rt_eq', latex: 'e^{i\\pi} + 1 = 0', x: 0, y: 40, fontSize: 48 });
      stage.add(title, eq);

      timeline
        .to(title, { opacity: 1 }, { at: 0, duration: 0.5, ease: 'expo.out', sfx: 'whoosh' })
        .to(eq, { opacity: 1 }, { at: 0.4, duration: 0.65, ease: 'power3.inOut', sfx: 'chime' });
      timeline.bake();
      timeline.evaluateFrame(60);

      const exported = sceneToExcalidraw(stage, timeline, { frame: 60, includeMeta: true });
      assert.equal(exported.type, 'excalidraw');
      assert.equal(exported.version, 2);
      assert.equal(exported.appState?.viewBackgroundColor, '#060608');
      assert.ok(exported.elements.length >= 2);

      const reimported = excalidrawToSceneSpec(exported);
      const jsonStr = JSON.stringify(reimported);
      assert.ok(jsonStr.includes('rt_title'));
      assert.ok(jsonStr.includes('rt_eq'));
      assert.ok(jsonStr.includes('power3.inOut'));
      assert.ok(jsonStr.includes('chime'));
    },
  },

  {
    id: 't1-f6-05',
    tier: 1,
    feature: 'F6',
    name: 'Embedded Excalidraw image element and files map to ArchivalMedia and render via CLI',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const pngBuf = ctx.fixtures.makePngBuffer({
        width: 128,
        height: 128,
        bgRgba: [215, 215, 225, 255],
      });
      const dataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;

      const board = {
        type: 'excalidraw',
        version: 2,
        source: 'fremion-studio',
        elements: [
          {
            id: 'archival_img_1',
            type: 'image',
            x: 896,
            y: 476,
            width: 128,
            height: 128,
            angle: 0,
            opacity: 100,
            fileId: 'img_1',
            isDeleted: false,
            customData: {
              fremion: { nodeType: 'ArchivalMedia', nodeId: 'archival_img_1', enterAt: 0, duration: 0.5 },
            },
          },
        ],
        appState: { gridSize: null, viewBackgroundColor: '#060608', theme: 'dark' },
        files: {
          img_1: { id: 'img_1', mimeType: 'image/png', dataURL: dataUrl },
        },
      };

      const boardPath = path.join(ctx.tempDir, 'img-board.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'img-scene.js');
      const thumbPath = path.join(ctx.tempDir, 'img-thumb.png');
      await fs.writeFile(boardPath, JSON.stringify(board, null, 2), 'utf8');

      const sbRes = await ctx.cli.runFremion(['storyboard', boardPath, '--out', scenePath]);
      assert.equal(sbRes.code, 0, `storyboard failed:\n${sbRes.stderr}`);

      const thumbRes = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '30', '--out', thumbPath]);
      assert.equal(thumbRes.code, 0, `thumbnail failed:\n${thumbRes.stderr}`);

      const analysis = await ctx.mediaProbe.analyzePng(thumbPath);
      ctx.assert.assertWcagContrast(
        analysis.measureContrast({ x: 880, y: 460, width: 160, height: 160 }),
        3.0,
        'Mapped ArchivalMedia image contrast',
      );
    },
  },

  {
    id: 't1-f6-06',
    tier: 1,
    feature: 'F6',
    name: 'generateSceneModule emits deterministic ESM scene code with arrow bindings and freedraw VectorPath',
    timeoutMs: 60_000,
    async run(ctx) {
      const { excalidrawToSceneSpec, generateSceneModule } = await import(
        srcUrl(ctx.repoRoot, 'src/bridge/excalidraw-codec.js')
      );

      const board = ctx.fixtures.makeValidExcalidraw();
      const spec = excalidrawToSceneSpec(board);
      const codeA = generateSceneModule(spec);
      const codeB = generateSceneModule(spec);

      assert.equal(typeof codeA, 'string');
      assert.ok(codeA.length > 100);
      assert.equal(codeA, codeB, 'generateSceneModule must emit deterministic ESM source');
      assert.equal(/Math\.random\s*\(/.test(codeA), false);
      assert.equal(/Georgia/i.test(codeA), false);
      assert.ok(codeA.includes('arrow_1') || codeA.includes('VectorArrow') || codeA.includes('VectorPath'));
      assert.ok(codeA.includes('sketch_curve') || codeA.includes('VectorPath'));
    },
  },
];

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Composition, resolveSceneMetadata } from '../src/core/composition.js';
import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { Node } from '../src/core/node.js';
import { Stack, FlexRow, FlexCol } from '../src/core/layout.js';
import { PALETTE } from '../src/core/palette.js';
import { TextNode } from '../src/primitives/text-node.js';
import { DecimalNumber, Variable, Odometer } from '../src/primitives/numeric-readout.js';
import { TracedPath, GridWarp } from '../src/primitives/space-warp.js';
import { PolarPlane, LinearTransformGrid } from '../src/primitives/axes.js';
import { MathDerivation } from '../src/primitives/transform-matching-math.js';
import {
  auditSceneGeometry,
  auditVisualMomentum,
  runVisualAudit,
  parsePngBuffer,
} from '../src/qa/visual-auditor.js';
import {
  loadSceneDefinition,
  renderSceneThumbnail,
  renderSceneToMp4,
} from '../src/render/headless-renderer.js';
import { probeMedia } from '../src/render/ffmpeg-muxer.js';
import { startStudioServer, validateStudioScene } from '../src/studio/server.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'fremion.js');

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
}

test('resolveSceneMetadata contract: static compatibility, async calculateMetadata, and loud errors', async () => {
  // Static scene preserves exact contract
  const staticMeta = await resolveSceneMetadata({
    id: 'static_scene',
    width: 1280,
    height: 720,
    fps: 30,
    durationInFrames: 90,
    defaultProps: { title: 'Tĩnh' },
  }, { props: { extra: 1 } });
  assert.equal(staticMeta.id, 'static_scene');
  assert.equal(staticMeta.width, 1280);
  assert.equal(staticMeta.height, 720);
  assert.equal(staticMeta.fps, 30);
  assert.equal(staticMeta.durationInFrames, 90);
  assert.equal(staticMeta.hasDynamicMetadata, false);
  assert.deepEqual(staticMeta.props, { title: 'Tĩnh', extra: 1 });

  // Missing durationInFrames without calculateMetadata fails loudly
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'missing_dur', setup() {} }),
    RangeError,
  );

  // Async calculateMetadata overrides dimensions, fps, durationInFrames, id, and props
  const dynMeta = await resolveSceneMetadata({
    id: 'dyn_base',
    defaultProps: { seconds: 2, label: 'Đạo hàm' },
    async calculateMetadata({ defaultProps, props, scenePath }) {
      assert.equal(defaultProps.seconds, 2);
      assert.equal(props.seconds, 3);
      assert.equal(scenePath, '/fake/scene.js');
      await Promise.resolve();
      return {
        id: 'dyn_resolved',
        width: 1280,
        height: 720,
        fps: 30,
        durationInFrames: props.seconds * 30,
        props: { computedTitle: `${props.label} (${props.seconds}s)` },
      };
    },
  }, { props: { seconds: 3 }, scenePath: '/fake/scene.js' });

  assert.equal(dynMeta.id, 'dyn_resolved');
  assert.equal(dynMeta.width, 1280);
  assert.equal(dynMeta.height, 720);
  assert.equal(dynMeta.fps, 30);
  assert.equal(dynMeta.durationInFrames, 90);
  assert.equal(dynMeta.hasDynamicMetadata, true);
  assert.equal(dynMeta.props.computedTitle, 'Đạo hàm (3s)');

  // Loud error cases
  await assert.rejects(() => resolveSceneMetadata(null), TypeError);
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad', calculateMetadata: 'nope', durationInFrames: 10 }),
    TypeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad', async calculateMetadata() { return null; } }),
    TypeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad', async calculateMetadata() { return []; } }),
    TypeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad', async calculateMetadata() { return { durationInFrames: 0 }; } }),
    RangeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad', async calculateMetadata() { return { durationInFrames: 12.5 }; } }),
    RangeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad', async calculateMetadata() { return { width: 0, durationInFrames: 10 }; } }),
    RangeError,
  );
  await assert.rejects(
    () => resolveSceneMetadata({ id: 'bad', async calculateMetadata() { return { fps: -1, durationInFrames: 10 }; } }),
    RangeError,
  );
});

test('calculateMetadata parity across Composition, headless-renderer, studio/server, bin/fremion.js CLI, and VisualAuditor', async () => {
  await withTempDir('fm-meta-parity-', async (dir) => {
    const scenePath = path.join(dir, 'dynamic-scene.mjs');
    // Note: NO static durationInFrames export! Entire duration/dimensions/props come from async calculateMetadata.
    await fs.writeFile(
      scenePath,
      `import { PALETTE, TextNode } from ${JSON.stringify(INDEX_URL)};

export const id = 'dynamic-meta-scene';
export const defaultProps = {
  seconds: 1,
  topic: 'Giới hạn hàm số'.normalize('NFC'),
};

export async function calculateMetadata({ props }) {
  await Promise.resolve();
  const fps = 30;
  const seconds = Number(props.seconds ?? 1);
  return {
    width: 640,
    height: 360,
    fps,
    durationInFrames: Math.round(seconds * fps),
    props: {
      computedTitle: \`\${props.topic} · \${seconds}s\`.normalize('NFC'),
    },
  };
}

export async function setup(ctx) {
  const txt = new TextNode({
    id: 'dyn_title',
    text: String(ctx.props.computedTitle || 'Missing').normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 34,
    color: PALETTE.inkPure,
    renderGate: ctx.renderGate,
  });
  ctx.stage.add(txt);
  ctx.timeline.to(txt, { y: -12 }, { at: 0, duration: Math.max(0.2, ctx.durationInFrames / ctx.fps - 0.1) });
}

export function evaluate() {}

export default { id, defaultProps, calculateMetadata, setup, evaluate };
`,
      'utf8',
    );

    // 1. Composition.fromScene
    const mod = await import(pathToFileURL(scenePath).href);
    const comp = await Composition.fromScene(mod, { props: { seconds: 2 }, scenePath });
    assert.equal(comp.width, 640);
    assert.equal(comp.height, 360);
    assert.equal(comp.fps, 30);
    assert.equal(comp.durationInFrames, 60);
    const compCtx = await comp.setup();
    assert.equal(compCtx.props.computedTitle, 'Giới hạn hàm số · 2s'.normalize('NFC'));

    // 2. headless-renderer (loadSceneDefinition, renderSceneThumbnail, renderSceneToMp4)
    const loadedDefault = await loadSceneDefinition(scenePath);
    assert.equal(loadedDefault.durationInFrames, 30);
    assert.equal(loadedDefault.width, 640);
    assert.equal(loadedDefault.height, 360);
    assert.equal(loadedDefault.fps, 30);
    assert.equal(loadedDefault.props.computedTitle, 'Giới hạn hàm số · 1s'.normalize('NFC'));

    const loadedOverride = await loadSceneDefinition(scenePath, { props: { seconds: 2 } });
    assert.equal(loadedOverride.durationInFrames, 60);
    assert.equal(loadedOverride.props.computedTitle, 'Giới hạn hàm số · 2s'.normalize('NFC'));

    const badThumb = path.join(dir, 'oob.png');
    await assert.rejects(() => renderSceneThumbnail(scenePath, { frame: 30, outPath: badThumb }), /out of bounds/i);

    const thumbPath = path.join(dir, 'thumb-29.png');
    const thumbRes = await renderSceneThumbnail(scenePath, { frame: 29, outPath: thumbPath });
    assert.equal(thumbRes.width, 640);
    assert.equal(thumbRes.height, 360);
    assert.equal(parsePngBuffer(await fs.readFile(thumbPath)).width, 640);

    const mp4Path = path.join(dir, 'dyn-render.mp4');
    const renderRes = await renderSceneToMp4(scenePath, { outPath: mp4Path });
    assert.equal(renderRes.durationInFrames, 30);
    assert.equal(renderRes.width, 640);
    assert.equal(renderRes.height, 360);
    assert.equal(renderRes.fps, 30);
    const probe = await probeMedia(mp4Path);
    assert.equal(probe.nbFrames, 30);
    assert.equal(probe.width, 640);
    assert.equal(probe.height, 360);

    // 3. studio/server (validateStudioScene + startStudioServer)
    const studioVal = await validateStudioScene(scenePath);
    assert.equal(studioVal.sceneDef.durationInFrames, 30);
    assert.equal(studioVal.sceneDef.width, 640);
    assert.equal(studioVal.sceneDef.height, 360);
    assert.equal(studioVal.sceneDef.fps, 30);
    assert.equal(studioVal.sceneDef.props.computedTitle, 'Giới hạn hàm số · 1s'.normalize('NFC'));

    const srv = await startStudioServer(scenePath, { port: 0 });
    try {
      const apiRes = await fetch(`${srv.url}/api/scene`);
      assert.equal(apiRes.status, 200);
      const apiMeta = await apiRes.json();
      assert.equal(apiMeta.durationInFrames, 30);
      assert.equal(apiMeta.width, 640);
      assert.equal(apiMeta.height, 360);
      assert.equal(apiMeta.fps, 30);
      assert.equal(apiMeta.hasDynamicMetadata, true);
      assert.equal(apiMeta.props.computedTitle, 'Giới hạn hàm số · 1s'.normalize('NFC'));
    } finally {
      await srv.close();
    }

    // 4. bin/fremion.js CLI (thumbnail, audit, storyboard, render)
    const cliThumb = path.join(dir, 'cli-thumb.png');
    await execFileAsync(process.execPath, [CLI_PATH, 'thumbnail', scenePath, '--frame', '29', '--out', cliThumb], {
      cwd: REPO_ROOT,
      windowsHide: true,
    });
    assert.equal(parsePngBuffer(await fs.readFile(cliThumb)).width, 640);

    const cliAuditReport = path.join(dir, 'cli-audit.json');
    await execFileAsync(process.execPath, [CLI_PATH, 'audit', scenePath, '--out', cliAuditReport], {
      cwd: REPO_ROOT,
      windowsHide: true,
    });
    const parsedCliAudit = JSON.parse(await fs.readFile(cliAuditReport, 'utf8'));
    assert.equal(parsedCliAudit.passed, true);
    assert.ok(parsedCliAudit.sampledFrames.every((f) => f >= 0 && f < 30));

    const cliBoard = path.join(dir, 'cli-board.excalidraw');
    await execFileAsync(process.execPath, [CLI_PATH, 'storyboard', scenePath, '--out', cliBoard], {
      cwd: REPO_ROOT,
      windowsHide: true,
    });
    const boardJson = JSON.parse(await fs.readFile(cliBoard, 'utf8'));
    assert.equal(boardJson.type, 'excalidraw');
    assert.equal(boardJson.version, 2);

    const cliMp4 = path.join(dir, 'cli-render.mp4');
    await execFileAsync(process.execPath, [CLI_PATH, 'render', scenePath, '--out', cliMp4], {
      cwd: REPO_ROOT,
      windowsHide: true,
    });
    const cliProbe = await probeMedia(cliMp4);
    assert.equal(cliProbe.nbFrames, 30);

    // 5. VisualAuditor (file path + inline object with calculateMetadata)
    const qaFileReport = await runVisualAudit(scenePath);
    assert.equal(qaFileReport.passed, true, `Expected file VisualAudit pass, got ${JSON.stringify(qaFileReport.violations)}`);
    assert.ok(qaFileReport.sampledFrames.every((f) => f >= 0 && f < 30));

    const qaObjReport = await runVisualAudit({
      id: 'inline-dyn-meta',
      defaultProps: { frames: 20 },
      async calculateMetadata({ props }) {
        return {
          width: 640,
          height: 360,
          fps: 30,
          durationInFrames: props.frames,
          props: { resolvedLabel: 'Đối tượng động'.normalize('NFC') },
        };
      },
      setup(ctx) {
        ctx.stage.add(new TextNode({
          id: 'obj_lbl',
          text: ctx.props.resolvedLabel,
          x: 0,
          y: 0,
          fontSize: 32,
          color: PALETTE.inkPure,
          renderGate: ctx.renderGate,
        }));
      },
    });
    assert.equal(qaObjReport.passed, true, `Expected object VisualAudit pass, got ${JSON.stringify(qaObjReport.violations)}`);
    assert.ok(qaObjReport.sampledFrames.every((f) => f >= 0 && f < 20));
  });
});

test('VisualAuditor W5-M1 registries: container layout types, text/safe-margin/chromatic types, and isTimeDependent momentum', () => {
  // 1. Stack / FlexRow / FlexCol are CONTAINER_ONLY_TYPES (not reported as standalone nodes, no false container overlap)
  const stageLayout = new Stage();
  const tlLayout = new Timeline({ fps: 60, duration: 2 });
  const row = new FlexRow({ id: 'row_box', gap: 32 });
  const col = new FlexCol({ id: 'col_box', gap: 16 });
  const st = new Stack({ id: 'stack_box', direction: 'row', gap: 24 });
  const a = new TextNode({ id: 'item_a', text: 'Alpha', fontSize: 32, color: PALETTE.inkPure });
  const b = new DecimalNumber({ id: 'item_b', value: 42.5, fontSize: 32, color: PALETTE.inkPure });
  const c = new Variable({ id: 'item_c', name: 'k', value: 3.14, fontSize: 32, valueColor: PALETTE.accentAmber });
  const d = new Odometer({ id: 'item_d', value: 123, fontSize: 32, color: PALETTE.inkPure });
  col.add(c, d);
  st.add(a, b);
  row.add(st, col);
  stageLayout.add(row);
  stageLayout.relayout();
  tlLayout.registerRoot(stageLayout.root);
  tlLayout.bake();

  const layoutGeo = auditSceneGeometry(stageLayout, tlLayout, [0]);
  assert.equal(layoutGeo.passed, true, `Expected layout geometry pass, got ${JSON.stringify(layoutGeo.violations)}`);
  const nodeIds = layoutGeo.geometryPerFrame[0].nodes.map((n) => n.id);
  assert.equal(nodeIds.includes('row_box'), false);
  assert.equal(nodeIds.includes('col_box'), false);
  assert.equal(nodeIds.includes('stack_box'), false);
  assert.ok(nodeIds.includes('item_a') && nodeIds.includes('item_b') && nodeIds.includes('item_c') && nodeIds.includes('item_d'));

  // 2. SAFE_MARGIN_ERROR_TYPES severity === 'error' for W5-M1 types
  const stageMargin = new Stage();
  const tlMargin = new Timeline({ fps: 60, duration: 1 });
  stageMargin.add(
    new DecimalNumber({ id: 'dn_edge', value: 10, x: -920, y: 0, fontSize: 40 }),
    new PolarPlane({ id: 'pp_edge', radius: 220, x: 850, y: 0 }),
    new LinearTransformGrid({ id: 'ltg_edge', width: 320, height: 220, x: 0, y: -470 }),
    new MathDerivation({ id: 'md_edge', steps: ['x', 'y'], x: -930, y: -420 }),
  );
  tlMargin.registerRoot(stageMargin.root);
  tlMargin.bake();
  const marginGeo = auditSceneGeometry(stageMargin, tlMargin, [0]);
  for (const id of ['dn_edge', 'pp_edge', 'ltg_edge', 'md_edge']) {
    assert.ok(
      marginGeo.violations.some((v) => v.rule === 'safe-margin' && v.severity === 'error' && v.nodeIds.includes(id)),
      `Expected safe-margin error for ${id}`,
    );
  }

  // 3. Accent budget collects chromatic colors from Variable, TracedPath, GridWarp, LinearTransformGrid
  const stageAccent = new Stage();
  const tlAccent = new Timeline({ fps: 60, duration: 1 });
  stageAccent.add(
    new Variable({ id: 'v_amber', name: 'x', value: 1, x: -400, y: 0, valueColor: PALETTE.accentAmber }),
    new TracedPath({ id: 'tp_slate', x: 0, y: -200, samplePointFn: (t) => ({ x: t * 10, y: 0 }), stroke: PALETTE.accentSlate }),
    new GridWarp({ id: 'gw_coral', x: 400, y: 0, width: 160, height: 120, accentColor: PALETTE.accentCoral }),
  );
  tlAccent.registerRoot(stageAccent.root);
  tlAccent.bake();
  const accentGeo = auditSceneGeometry(stageAccent, tlAccent, [0]);
  assert.ok(accentGeo.violations.some((v) => v.rule === 'accent-budget' && v.severity === 'error'));

  // 4. auditVisualMomentum treats node.isTimeDependent === true as continuous momentum over >8s
  const stageMom = new Stage();
  const tlMom = new Timeline({ fps: 60, duration: 10 });
  class TimeDrivenNode extends Node {}
  stageMom.add(new TimeDrivenNode({ id: 'time_driven', isTimeDependent: true }));
  tlMom.registerRoot(stageMom.root);
  tlMom.bake();
  const momRes = auditVisualMomentum(stageMom, tlMom);
  assert.equal(momRes.passed, true);
  assert.deepEqual(momRes.violations, []);
});

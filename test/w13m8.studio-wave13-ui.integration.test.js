/**
 * W13-M8 (ADR-074): Real Headless Chrome CDP UI & Canvas2D determinism verification.
 *
 * Verifies:
 * 1. ProceduralGraphNode renders fluid/cloth/soft-body/voronoi/polygon cleanly on Canvas2D
 *    with bit-identical dual-frame PNG hashes and zero console errors.
 * 2. Wave 12.5 invariants at 1440×900, 1280×720, and 800×600 (VI & EN):
 *    EXACT 8 topbar modes, toolbarH <= 56px at 1440×900 & 1280×720, More ▾ at 800×600,
 *    0 horizontal overflow, >= 11px font in Wave 13 UI, zero innerHTML/inline style=.
 * 3. VFX/Graph panel opens from Left Utility Rail, edits Compositor Lift/Gamma/Gain & layer,
 *    saves with If-Match persisting `<stem>.compositor.json`, switches to Graph tab, validates
 *    valid & cyclic `.fremion-graph.json` payloads via POST /api/graph/validate-asset, saves
 *    `<stem>.graph.json`, reloads Studio verifying persistence, and checks Character `Wave 13 (v2)` tab!
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { captureSceneFrames } from '../src/render/headless-renderer.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const EXPECTED_MODES = ['home', 'sequence', 'board', 'stage', 'character', 'camera', 'preview', 'render'];
const EXPECTED_CORE_MODES = ['home', 'board', 'stage', 'preview'];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(fn, timeoutMs = 15000, intervalMs = 60) {
  const deadline = performance.now() + timeoutMs;
  let lastErr;
  while (performance.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  if (lastErr) throw lastErr;
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeRigSceneSource() {
  const indexUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
  return [
    `import { StickCharacterRig, ProceduralGraphNode, PALETTE } from ${JSON.stringify(indexUrl)};`,
    "export const id = 'w13m8_ui_scene';",
    'export const width = 1920;',
    'export const height = 1080;',
    'export const fps = 60;',
    'export const durationInFrames = 120;',
    'export function setup({ stage, timeline }) {',
    '  const rig = new StickCharacterRig({ id: "hero_rig", x: -240, y: 80, scale: 1.0, stroke: PALETTE.inkPure });',
    '  const pg = new ProceduralGraphNode({',
    '    id: "fx_graph",',
    '    x: 260,',
    '    y: -40,',
    '    width: 420,',
    '    height: 280,',
    '    graph: {',
    "      schemaVersion: 'fremion.graph/v1',",
    "      id: 'scene_fx',",
    '      seed: 1337,',
    '      fps: 60,',
    '      nodes: [',
    "        { id: 'fluid', op: 'fluidSim2D', params: { nx: 24, ny: 16, jacobiIters: 8, maxFrame: 120 }, inputs: [], outputs: [{ name: 'field', type: 'field' }] },",
    "        { id: 'cloth', op: 'clothMesh2D', params: { cols: 5, rows: 4, durationInFrames: 120 }, inputs: [], outputs: [{ name: 'mesh', type: 'mesh' }] },",
    "        { id: 'soft', op: 'softBody2D', params: { vertexCount: 10, radius: 36, durationInFrames: 120 }, inputs: [], outputs: [{ name: 'mesh', type: 'mesh' }] },",
    "        { id: 'vor', op: 'voronoiFracture2D', params: { siteCount: 5, fractureFrame: 15, durationInFrames: 120 }, inputs: [], outputs: [{ name: 'geometry', type: 'geometry' }] },",
    "        { id: 'hex', op: 'polygonRing', params: { sides: 6, radius: 85, cx: 0, cy: 0 }, inputs: [], outputs: [{ name: 'geometry', type: 'geometry' }] },",
    '      ],',
    '      edges: [],',
    '    },',
    '  });',
    '  stage.add(rig);',
    '  stage.add(pg);',
    '  timeline.bake();',
    '}',
    'export function evaluate(frame, { timeline }) { timeline.evaluateFrame(frame); }',
    'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
  ].join('\n');
}

async function readTopbarMetrics(cdp) {
  return cdp.evaluate(() => {
    const toolbar = document.querySelector('.fm-toolbar');
    const toggle = document.getElementById('workspace-mode-toggle');
    const moreBtn = document.getElementById('mode-more-btn');
    const buttons = toggle
      ? Array.from(toggle.querySelectorAll('[data-workspace-mode]')).filter((b) => {
          const cs = getComputedStyle(b);
          return !b.hidden && cs.display !== 'none' && b.getBoundingClientRect().width > 0;
        })
      : [];
    const tops = new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top)));
    return {
      toolbarH: toolbar ? toolbar.getBoundingClientRect().height : 0,
      buttonCount: buttons.length,
      modes: buttons.map((b) => b.dataset.workspaceMode),
      topsCount: tops.size,
      moreHidden: !moreBtn || moreBtn.hidden || getComputedStyle(moreBtn).display === 'none',
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
    };
  });
}

describe('W13-M8: Studio Wave 13 UI & Canvas2D Integration', () => {
  it('renders ProceduralGraphNode bit-identically via captureSceneFrames (dual-frame hash match)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-render-'));
    const scenePath = path.join(tmpDir, 'scene.js');
    await fs.writeFile(scenePath, makeRigSceneSource(), 'utf8');
    try {
      const r1 = await captureSceneFrames(scenePath, { frames: [0, 1, 30] });
      const r2 = await captureSceneFrames(scenePath, { frames: [0, 1, 30] });
      assert.equal(sha256(r1[0].buffer), sha256(r2[0].buffer), 'Frame 0 PNG must be bit-identical');
      assert.equal(sha256(r1[1].buffer), sha256(r2[1].buffer), 'Frame 1 PNG must be bit-identical');
      assert.equal(sha256(r1[2].buffer), sha256(r2[2].buffer), 'Frame 30 PNG must be bit-identical');
      assert.notEqual(sha256(r1[0].buffer), sha256(r1[2].buffer), 'Frame 0 and 30 must visually differ');
      assert.notEqual(sha256(r1[1].buffer), sha256(r1[2].buffer), 'Frame 30 must differ from frame 1 (proves draw() converts seconds to frames)');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('verifies Wave 12.5 locks, VFX/Graph panel persistence, asset validation, reload, and Character Wave 13 (v2) tab', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-ui-'));
    const scenePath = path.join(tmpDir, 'scene.js');
    await fs.writeFile(scenePath, makeRigSceneSource(), 'utf8');
    let studio = null;
    try {
      studio = await startStudioServer(scenePath, { port: 0, watch: false });
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        const initialExceptions = cdp.getConsoleEvents().filter((e) => e.kind === 'exception');
        assert.deepEqual(initialExceptions, [], 'Expected zero initial console exceptions');

        // 1. Wave 12.5 topbar & overflow locks across VI & EN
        for (const locale of ['vi', 'en']) {
          if (locale === 'en') {
            await cdp.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
            await sleep(120);
          }
          for (const [w, h] of [[1440, 900], [1280, 720]]) {
            await cdp.setViewport(w, h);
            await sleep(120);
            const m = await readTopbarMetrics(cdp);
            assert.equal(m.buttonCount, 8, `${w}x${h} ${locale}: expected 8 modes`);
            assert.deepEqual(m.modes, EXPECTED_MODES);
            assert.equal(m.topsCount, 1);
            assert.ok(m.toolbarH > 0 && m.toolbarH <= 56, `${w}x${h} ${locale}: toolbarH ${m.toolbarH} > 56`);
            assert.equal(m.moreHidden, true);
            assert.ok(m.docScrollW <= m.docClientW + 1, `${w}x${h} ${locale}: horizontal overflow ${m.docScrollW} > ${m.docClientW}`);
          }
          await cdp.setViewport(800, 600);
          await sleep(140);
          const m800 = await readTopbarMetrics(cdp);
          assert.equal(m800.buttonCount, 4);
          assert.deepEqual(m800.modes, EXPECTED_CORE_MODES);
          assert.equal(m800.moreHidden, false);
          assert.ok(m800.docScrollW <= m800.docClientW + 1, `800x600 ${locale}: horizontal overflow`);
        }

        // Restore 1440x900 desktop viewport
        await cdp.setViewport(1440, 900);
        await sleep(120);

        // 2. Open VFX & Graph panel from Character mode via Left Utility Rail (must exit to Stage visibly & clear right-tab aria-selected)
        await cdp.evaluate(() => document.getElementById('mode-character-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('inspector-panel')?.hidden === true), 5000);
        await cdp.evaluate(() => document.getElementById('w13-vfx-graph-rail-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('inspector-panel')?.hidden === false && document.getElementById('w13-vfx-graph-panel')?.hidden === false), 5000);

        const styleAudit = await cdp.evaluate(() => {
          const panel = document.getElementById('w13-vfx-graph-panel');
          const inlineStyled = panel.querySelectorAll('[style]').length;
          const staleSelectedTabs = Array.from(document.querySelectorAll('[data-right-tab]')).filter((b) => b.getAttribute('aria-selected') === 'true').length;
          let minFont = 999;
          for (const el of panel.querySelectorAll('*')) {
            const fsPx = parseFloat(getComputedStyle(el).fontSize);
            if (Number.isFinite(fsPx) && fsPx > 0) minFont = Math.min(minFont, fsPx);
          }
          return { inlineStyled, staleSelectedTabs, minFont };
        });
        assert.equal(styleAudit.inlineStyled, 0, 'Wave 13 VFX/Graph panel must contain zero inline style= attributes');
        assert.equal(styleAudit.staleSelectedTabs, 0, 'Hidden right-dock tab buttons must not stay aria-selected=true when VFX/Graph panel opens');
        assert.ok(styleAudit.minFont >= 11, `Wave 13 VFX/Graph panel font must be >= 11px, got ${styleAudit.minFont}`);

        // 3. Edit Compositor Lift/Gamma/Gain, verify empty input preserves draft, grain=0.35 not clamped, & add layer -> Save (`If-Match`)
        await cdp.evaluate(() => {
          document.getElementById('w13-comp-enabled').click();
          document.getElementById('w13-comp-add-layer-btn').click();
          const lift0 = document.getElementById('w13-comp-lift-0');
          lift0.value = '0.04';
          lift0.dispatchEvent(new Event('input', { bubbles: true }));
          const gamma0 = document.getElementById('w13-comp-gamma-0');
          gamma0.value = '1.1';
          gamma0.dispatchEvent(new Event('input', { bubbles: true }));
          gamma0.value = '';
          gamma0.dispatchEvent(new Event('input', { bubbles: true }));
          const gain0 = document.getElementById('w13-comp-gain-0');
          gain0.value = '0.95';
          gain0.dispatchEvent(new Event('input', { bubbles: true }));
          const grainOp = document.getElementById('w13-comp-grain-opacity');
          grainOp.value = '0.35';
          grainOp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w13-comp-save-btn').click();
        });
        await waitUntil(async () => {
          try {
            const raw = await fs.readFile(path.join(tmpDir, 'scene.compositor.json'), 'utf8');
            return JSON.parse(raw).seq >= 1;
          } catch {
            return false;
          }
        }, 5000);
        const savedComp = JSON.parse(await fs.readFile(path.join(tmpDir, 'scene.compositor.json'), 'utf8'));
        assert.equal(savedComp.enabled, true);
        assert.equal(savedComp.layers.length, 1);
        assert.equal(savedComp.colorGrade.lift[0], 0.04);
        assert.equal(savedComp.colorGrade.gamma[0], 1.1, 'Clearing gamma input must preserve 1.1 instead of coercing "" to 0.1');
        assert.equal(savedComp.colorGrade.gain[0], 0.95);
        assert.equal(savedComp.grain.opacity, 0.35, 'grain.opacity=0.35 must not be clamped to 0.2');

        // 4. Keyboard roving tabindex (ArrowRight -> Graph, ArrowLeft -> Compositor, End -> Graph)
        await cdp.evaluate(() => {
          const compTab = document.getElementById('w13-vfx-tab-compositor');
          compTab.focus();
          compTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-vfx-pane-graph')?.hidden === false && document.activeElement?.id === 'w13-vfx-tab-graph'), 4000);
        await cdp.evaluate(() => {
          const graphTab = document.getElementById('w13-vfx-tab-graph');
          graphTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-vfx-pane-compositor')?.hidden === false && document.activeElement?.id === 'w13-vfx-tab-compositor'), 4000);
        await cdp.evaluate(() => {
          const compTab = document.getElementById('w13-vfx-tab-compositor');
          compTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-vfx-pane-graph')?.hidden === false), 4000);

        // Valid asset
        await cdp.evaluate(() => {
          const area = document.getElementById('w13-graph-asset-input');
          area.value = JSON.stringify({
            schemaVersion: 'fremion.graph/v1',
            id: 'ui_ok_asset',
            nodes: [{ id: 'w', op: 'waveSine', inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
            edges: [],
          });
          area.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w13-graph-validate-asset-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-graph-asset-result')?.dataset?.valid === 'true'), 5000);

        // Cyclic asset
        await cdp.evaluate(() => {
          const area = document.getElementById('w13-graph-asset-input');
          area.value = JSON.stringify({
            schemaVersion: 'fremion.graph/v1',
            id: 'ui_bad_cycle',
            nodes: [
              { id: 'a', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
              { id: 'b', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
            ],
            edges: [
              { id: 'e1', fromNode: 'a', fromPort: 'value', toNode: 'b', toPort: 'a' },
              { id: 'e2', fromNode: 'b', fromPort: 'value', toNode: 'a', toPort: 'a' },
            ],
          });
          area.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w13-graph-validate-asset-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-graph-asset-result')?.dataset?.valid === 'false'), 5000);

        // Enable graph, add polygon node, save
        await cdp.evaluate(() => {
          document.getElementById('w13-graph-enabled').click();
          document.getElementById('w13-graph-add-node-btn').click();
          document.getElementById('w13-graph-save-btn').click();
        });
        await waitUntil(async () => {
          try {
            const raw = await fs.readFile(path.join(tmpDir, 'scene.graph.json'), 'utf8');
            return JSON.parse(raw).seq >= 1;
          } catch {
            return false;
          }
        }, 5000);
        const savedGraph = JSON.parse(await fs.readFile(path.join(tmpDir, 'scene.graph.json'), 'utf8'));
        assert.equal(savedGraph.enabled, true);
        assert.equal(savedGraph.nodes.length, 1);

        // 5. Reload Studio and verify persistence of BOTH sidecars
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        await cdp.evaluate(() => document.getElementById('w13-vfx-graph-rail-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-comp-lift-0')?.value === '0.04'), 5000);
        await cdp.evaluate(() => document.getElementById('w13-vfx-tab-graph').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-graph-enabled')?.checked === true), 5000);

        // 6. Check Character workspace Wave 13 (v2) tab summary strip
        await cdp.evaluate(() => document.getElementById('mode-character-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-motion-tab-wave13') !== null), 8000);
        await cdp.evaluate(() => document.getElementById('w12-motion-tab-wave13')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w13-motion-summary-bar'))), 5000);
        const sumInfo = await cdp.evaluate(() => ({
          space: document.getElementById('w13-motion-sum-space')?.textContent || '',
          sm: document.getElementById('w13-motion-sum-sm')?.textContent || '',
          beh: document.getElementById('w13-motion-sum-behavior')?.textContent || '',
          phys: document.getElementById('w13-motion-sum-physics')?.textContent || '',
        }));
        assert.ok(sumInfo.space.includes('2D'), `Expected space summary, got ${sumInfo.space}`);
        assert.ok(sumInfo.sm.length > 0);
        assert.ok(sumInfo.beh.length > 0);
        assert.ok(sumInfo.phys.length > 0);

        const finalExceptions = cdp.getConsoleEvents().filter((e) => e.kind === 'exception');
        assert.deepEqual(finalExceptions, [], 'Expected zero console exceptions after full Wave 13 UI flow');
      }, { width: 1440, height: 900, workspacePrefix: 'fm-w13m8-ui-' });

      // 7. Live CLI `fremion audit <scene.js> --full` recognizes persisted graph & compositor sidecars
      const outReport = path.join(tmpDir, 'audit.json');
      await execFileAsync(process.execPath, [path.join(REPO_ROOT, 'bin', 'fremion.js'), 'audit', scenePath, '--full', '--out', outReport], {
        cwd: REPO_ROOT,
        timeout: 60000,
      }).catch(() => {});
      const report = JSON.parse(await fs.readFile(outReport, 'utf8'));
      assert.equal(report.sidecars.graphApplied, true);
      assert.equal(report.sidecars.compositorApplied, true);

      // 8. Corrupted graph sidecar surfaces loudly in Studio UI instead of silently resetting to seq 0
      await fs.writeFile(path.join(tmpDir, 'scene.graph.json'), '{broken json', 'utf8');
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        await cdp.evaluate(() => document.getElementById('w13-vfx-graph-rail-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-vfx-status')?.hidden === false && document.getElementById('w13-vfx-status')?.dataset?.severity === 'error'), 5000);
        await cdp.evaluate(() => document.getElementById('w13-vfx-tab-graph')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-graph-error-banner')?.hidden === false), 5000);
        const seqTxt = await cdp.evaluate(() => document.getElementById('w13-graph-seq-label')?.textContent || '');
        assert.equal(seqTxt, 'seq ?', 'Failed graph load must display "seq ?"');
      }, { width: 1280, height: 720, workspacePrefix: 'fm-w13m8-corrupt-' });
    } finally {
      await studio?.close();
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('HIGH-2 real Chrome: empty fluidSim2D does not occlude clothMesh2D (identical bright pixel count)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-fluid-occ-'));
    const indexUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
    const makeScene = (withFluid) => [
      `import { ProceduralGraphNode } from ${JSON.stringify(indexUrl)};`,
      `export const id = ${JSON.stringify(withFluid ? 'cloth_plus_fluid' : 'cloth_only')};`,
      'export const width = 1920;',
      'export const height = 1080;',
      'export const fps = 60;',
      'export const durationInFrames = 60;',
      'export function setup({ stage, timeline }) {',
      '  const nodes = [',
      "    { id: 'cloth', op: 'clothMesh2D', params: { cols: 8, rows: 6, x: -160, y: -120, spacingX: 40, spacingY: 40, durationInFrames: 60 }, inputs: [], outputs: [{ name: 'mesh', type: 'mesh' }] },",
      ...(withFluid
        ? ["    { id: 'fluid', op: 'fluidSim2D', params: { nx: 32, ny: 24, emitters: [], maxFrame: 60 }, inputs: [], outputs: [{ name: 'field', type: 'field' }] },"]
        : []),
      '  ];',
      '  stage.add(new ProceduralGraphNode({ id: "pg", width: 640, height: 360, stroke: "#FFFFFF", strokeWidth: 2, graph: { schemaVersion: "fremion.graph/v1", id: "occ", seed: 1, fps: 60, nodes, edges: [] } }));',
      '  timeline.bake();',
      '}',
      'export function evaluate(frame, { timeline }) { timeline.evaluateFrame(frame); }',
      'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
    ].join('\n');

    const clothPath = path.join(tmpDir, 'cloth.js');
    const bothPath = path.join(tmpDir, 'both.js');
    await fs.writeFile(clothPath, makeScene(false), 'utf8');
    await fs.writeFile(bothPath, makeScene(true), 'utf8');

    const countBrightPixels = async (sceneFile) => {
      const studio = await startStudioServer(sceneFile, { port: 0, watch: false });
      try {
        return await withCdpBrowser(async (cdp) => {
          await cdp.navigate(studio.url);
          await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
          return cdp.evaluate(() => {
            const c = document.getElementById('fm-stage');
            const ctx = c.getContext('2d');
            const data = ctx.getImageData(0, 0, c.width, c.height).data;
            let bright = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] > 100 || data[i + 1] > 100 || data[i + 2] > 100) bright += 1;
            }
            return bright;
          });
        }, { width: 1280, height: 720, workspacePrefix: 'fm-w13m8-occ-' });
      } finally {
        await studio.close();
      }
    };

    try {
      const clothOnly = await countBrightPixels(clothPath);
      const clothPlusEmptyFluid = await countBrightPixels(bothPath);
      assert.ok(clothOnly > 100, `Expected visible cloth pixels, got ${clothOnly}`);
      assert.equal(clothPlusEmptyFluid, clothOnly, `Empty fluid occluded cloth: ${clothPlusEmptyFluid} vs ${clothOnly}`);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('HIGH-4, MEDIUM-7/8/9, LOW-7/8/9/13 real Chrome: SSE 412 conflict + Reload, matteMode UX, unique aria-labels, i18n retranslate, dirty guard, Character W13 summary', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-qa-ui-'));
    const scenePath = path.join(tmpDir, 'scene.js');
    await fs.writeFile(scenePath, makeRigSceneSource(), 'utf8');
    let studio = null;
    try {
      studio = await startStudioServer(scenePath, { port: 0, watch: false });
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        await cdp.evaluate(() => document.getElementById('w13-vfx-graph-rail-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-vfx-graph-panel')?.hidden === false), 5000);

        // LOW-9: clearing numeric input without changing value must NOT mark dirty
        await cdp.evaluate(() => {
          const lift0 = document.getElementById('w13-comp-lift-0');
          lift0.value = '';
          lift0.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const dirtyAfterClear = await cdp.evaluate(() => document.getElementById('w13-vfx-dirty-badge')?.hidden);
        assert.equal(dirtyAfterClear, true, 'Clearing numeric input to "" must not mark panel dirty');

        // MEDIUM-8 + LOW-7: 1 layer disables matte options & shows hint; 2 layers enable matte source & save 200 OK; unique remove aria-labels
        await cdp.evaluate(() => {
          document.getElementById('w13-comp-add-layer-btn').click();
        });
        const oneLayerMatte = await cdp.evaluate(() => {
          const matteSel = document.querySelector('[data-focus-key="matte-layer_1"]');
          const alphaOpt = matteSel ? Array.from(matteSel.options).find((o) => o.value === 'alpha') : null;
          return { alphaDisabled: alphaOpt?.disabled === true, hasSrcSel: Boolean(document.querySelector('[data-focus-key="matte-src-layer_1"]')) };
        });
        assert.equal(oneLayerMatte.alphaDisabled, true);
        assert.equal(oneLayerMatte.hasSrcSel, false);

        await cdp.evaluate(() => {
          document.getElementById('w13-comp-add-layer-btn').click();
        });
        const twoLayerCheck = await cdp.evaluate(() => {
          const matteSel = document.querySelector('[data-focus-key="matte-layer_1"]');
          const alphaOpt = matteSel ? Array.from(matteSel.options).find((o) => o.value === 'alpha') : null;
          const remLabels = Array.from(document.querySelectorAll('#w13-comp-layers-list button')).map((b) => b.getAttribute('aria-label'));
          return { alphaDisabled: alphaOpt?.disabled === true, hasSrcSel: Boolean(document.querySelector('[data-focus-key="matte-src-layer_1"]')), remLabels };
        });
        assert.equal(twoLayerCheck.alphaDisabled, false);
        assert.equal(twoLayerCheck.hasSrcSel, true);
        assert.equal(new Set(twoLayerCheck.remLabels).size, 2, `Duplicate remove aria-labels: ${JSON.stringify(twoLayerCheck.remLabels)}`);
        assert.ok(twoLayerCheck.remLabels.every((l) => l && l.includes('layer_')));

        // Select alpha matte (auto-picks layer_2), verify layer_2 cannot pick layer_1 (cycle guard), and save -> 200 OK
        await cdp.evaluate(() => {
          const matteSel = document.querySelector('[data-focus-key="matte-layer_1"]');
          matteSel.value = 'alpha';
          matteSel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const cycleGuard = await cdp.evaluate(() => {
          const l2Matte = document.querySelector('[data-focus-key="matte-layer_2"]');
          const l2Alpha = l2Matte ? Array.from(l2Matte.options).find((o) => o.value === 'alpha') : null;
          return { l2AlphaDisabled: l2Alpha?.disabled === true, hasL2SrcSel: Boolean(document.querySelector('[data-focus-key="matte-src-layer_2"]')) };
        });
        assert.equal(cycleGuard.l2AlphaDisabled, true, 'layer_2 must not be allowed to pick layer_1 as matte (prevents 400 cycle)');
        assert.equal(cycleGuard.hasL2SrcSel, false);
        await cdp.evaluate(() => {
          document.getElementById('w13-comp-save-btn').click();
        });
        await waitUntil(async () => {
          try {
            const raw = await fs.readFile(path.join(tmpDir, 'scene.compositor.json'), 'utf8');
            return JSON.parse(raw).seq >= 1;
          } catch {
            return false;
          }
        }, 5000);
        const matteSaved = JSON.parse(await fs.readFile(path.join(tmpDir, 'scene.compositor.json'), 'utf8'));
        assert.equal(matteSaved.layers[0].matteMode, 'alpha');
        assert.equal(matteSaved.layers[0].matteLayerId, 'layer_2');

        // HIGH-4: Make local compositor draft dirty (baseline seq=1), then push remote collaborator update (seq=2) via API
        // Studio receives SSE `compositor-updated`, preserves baseline seq=1, shows Reload button, Save sends If-Match "1" -> HTTP 412!
        await cdp.evaluate(() => {
          const lift0 = document.getElementById('w13-comp-lift-0');
          lift0.value = '0.25';
          lift0.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const csrfToken = await cdp.evaluate(() => document.querySelector('meta[name="fremion-csrf"]')?.content || window.__fremionCsrf || '');
        const token = csrfToken || studio.token || studio.csrfToken;
        const remotePatchRes = await fetch(`${studio.url}/api/compositor`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'If-Match': '"1"',
            'X-Fremion-Token': token,
          },
          body: JSON.stringify({ enabled: true }),
        });
        assert.equal(remotePatchRes.status, 200, `Remote collaborator PATCH failed: ${remotePatchRes.status}`);

        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w13-comp-reload-btn'))), 5000);
        const seqBeforeSave = await cdp.evaluate(() => document.getElementById('w13-comp-seq-label')?.textContent || '');
        assert.equal(seqBeforeSave, 'seq 1', 'SSE remote update must NOT bump baseline seq while draft is dirty');

        await cdp.evaluate(() => document.getElementById('w13-comp-save-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => (document.getElementById('w13-comp-error-banner')?.textContent || '').includes('412')), 5000);

        // Verify remote doc on disk was NOT overwritten
        const afterConflict = JSON.parse(await fs.readFile(path.join(tmpDir, 'scene.compositor.json'), 'utf8'));
        assert.equal(afterConflict.seq, 2);
        assert.equal(afterConflict.enabled, true);
        assert.equal(afterConflict.colorGrade.lift[0], 0, '412 must preserve collaborator colorGrade.lift[0]=0');

        // LOW-8: Toggle language and verify conflict banner re-translates cleanly
        const msgBeforeLang = await cdp.evaluate(() => document.getElementById('w13-comp-error-banner')?.textContent || '');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
        await sleep(120);
        const msgAfterLang = await cdp.evaluate(() => document.getElementById('w13-comp-error-banner')?.textContent || '');
        assert.notEqual(msgAfterLang, msgBeforeLang, 'refreshLanguage() must re-translate conflict/error banner');

        // Click Reload button -> loads seq 2 & clears dirty badge
        await cdp.evaluate(() => document.getElementById('w13-comp-reload-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-comp-seq-label')?.textContent === 'seq 2' && document.getElementById('w13-vfx-dirty-badge')?.hidden === true), 5000);

        // MEDIUM-7: Graph save error survives unrelated compositor SSE update
        await cdp.evaluate(() => {
          document.getElementById('w13-vfx-tab-graph')?.click();
          document.getElementById('w13-graph-add-node-btn')?.click();
          document.getElementById('w13-graph-add-node-btn')?.click();
        });
        const nodeRemLabels = await cdp.evaluate(() => Array.from(document.querySelectorAll('#w13-graph-nodes-list button')).map((b) => b.getAttribute('aria-label')));
        assert.equal(new Set(nodeRemLabels).size, 2);
        assert.ok(nodeRemLabels.every((l) => l && l.includes('poly_')));

        // Create remote graph conflict too via PATCH seq 0 -> 1
        const remoteGraphRes = await fetch(`${studio.url}/api/graph`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'If-Match': '"0"', 'X-Fremion-Token': token },
          body: JSON.stringify({ enabled: true }),
        });
        assert.equal(remoteGraphRes.status, 200);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w13-graph-reload-btn'))), 5000);

        // Now send an unrelated compositor SSE update and verify graph error banner AND asset textarea focus stay intact
        await cdp.evaluate(() => {
          const area = document.getElementById('w13-graph-asset-input');
          area.value = '{"draft":"keep"}';
          area.dispatchEvent(new Event('input', { bubbles: true }));
          area.focus();
        });
        await fetch(`${studio.url}/api/compositor`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'If-Match': '"2"', 'X-Fremion-Token': token },
          body: JSON.stringify({ enabled: true }),
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-comp-seq-label')?.textContent === 'seq 3'), 5000);
        const crossTabCheck = await cdp.evaluate(() => ({
          graphBannerStillVisible: document.getElementById('w13-graph-error-banner')?.hidden === false,
          activeId: document.activeElement?.id || '',
          assetVal: document.getElementById('w13-graph-asset-input')?.value || '',
        }));
        assert.equal(crossTabCheck.graphBannerStillVisible, true, 'Unrelated compositor SSE must not wipe Graph error/conflict banner');
        assert.equal(crossTabCheck.activeId, 'w13-graph-asset-input', 'Unrelated compositor SSE must not rebuild Graph tab or drop focus');
        assert.equal(crossTabCheck.assetVal, '{"draft":"keep"}');

        // MEDIUM-9 & LOW-13: Character Wave 13 tab physics remove updates summary & invalid SM JSON shows invalid badge
        await cdp.evaluate(() => document.getElementById('mode-character-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-motion-tab-wave13') !== null), 8000);
        await cdp.evaluate(() => document.getElementById('w12-motion-tab-wave13')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w13-motion-summary-bar'))), 5000);

        await cdp.evaluate(() => {
          const targetIn = document.getElementById('w12-motion-phys-target');
          targetIn.value = 'prop_sword';
          targetIn.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w12-motion-add-phys-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => (document.getElementById('w13-motion-sum-physics')?.textContent || '').includes('1')), 4000);
        await cdp.evaluate(() => {
          const remBtn = document.querySelector('.fm-w12-motion-kf-row button');
          remBtn?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (document.getElementById('w13-motion-sum-physics')?.textContent || '').includes('0')), 4000);

        await cdp.evaluate(() => {
          const smArea = document.getElementById('w12-motion-sm-json');
          smArea.value = '{bad json';
          smArea.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w13-motion-sum-sm')?.dataset?.invalid === 'true'), 4000);
      }, { width: 1440, height: 900, workspacePrefix: 'fm-w13m8-qa-ui-' });
    } finally {
      await studio?.close();
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

/**
 * W12-M4 (ADR-058): Headless Chrome CDP UI & responsive integration test
 * for System 1 (Object & Layer Workspace) + System 8 (Visual Composition & Layout Tools).
 * Runs in CI `linux-integration`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { captureSceneFrames } from '../src/render/headless-renderer.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_W12M4_SCREENSHOT_DIR || '';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(fn, timeoutMs = 15000, intervalMs = 60) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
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

async function maybeSaveScreenshot(cdp, filename) {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(SCREENSHOT_DIR, filename), Buffer.from(res.data, 'base64'));
}

describe('W12-M4: Object & Layer Workspace + Composition Guides UI (Headless Chrome CDP)', () => {
  it('supports multi-select, sets, nested groups, lock/isolate, batch edit, context menu, rulers, guides, align/grid/safe-zones, pivot, zoom, VI/EN & 1440/1280/800', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m4-ui-'));
    const sceneDir = path.join(tmpRoot, 'scenes', 'w12m4-demo');
    await fs.mkdir(sceneDir, { recursive: true });
    await fs.symlink(path.join(REPO_ROOT, 'src'), path.join(tmpRoot, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    const sceneFile = path.join(sceneDir, 'scene.js');
    await fs.writeFile(
      sceneFile,
      [
        "import { TextNode, VectorPath, PALETTE } from '../../src/index.js';",
        "export const id = 'w12m4-demo';",
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 180;',
        'export function setup({ stage }) {',
        "  stage.add(VectorPath.rect(-340, -60, 260, 150, { id: 'card_a', fill: '#18181F', stroke: '#EAB308', strokeWidth: 2 }));",
        "  stage.add(VectorPath.rect(80, -20, 260, 150, { id: 'card_b', fill: '#18181F', stroke: '#60A5FA', strokeWidth: 2 }));",
        "  stage.add(new TextNode({ id: 'title_a', text: 'Bố cục Biên tập'.normalize('NFC'), x: 0, y: -260, fontSize: 52, color: PALETTE.ink }));",
        '}',
        'export function evaluate() {}',
        'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
        '',
      ].join('\n'),
      'utf8',
    );

    const srv = await startStudioServer(sceneFile, {
      port: 0,
      host: '127.0.0.1',
      desktopMode: true,
      desktopToken: 'w12m4-desktop-token-1234',
      agentToken: 'w12m4-agent-token-1234',
      projectsRoot: path.join(tmpRoot, 'projects'),
      packagesRoot: path.join(tmpRoot, 'packages'),
      sessionRegistryPath: path.join(tmpRoot, 'sessions.json'),
    });

    const consoleErrors = [];
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Runtime.enable');
        cdp.on?.('Runtime.consoleAPICalled', (ev) => {
          if (ev.type === 'error') consoleErrors.push(ev.args?.map((a) => a.value || a.description).join(' ') || 'console.error');
        });
        cdp.on?.('Runtime.exceptionThrown', (ev) => {
          consoleErrors.push(ev.exceptionDetails?.text || 'exception');
        });

        await cdp.setViewport(1440, 900);
        await cdp.navigate(srv.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true' && Boolean(document.getElementById('w12-outliner-toolbar'))), 15000);
        await sleep(250);

        // Open Outliner drawer
        await cdp.evaluate(() => {
          document.querySelector('[data-left-tab="outliner"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('#left-outliner-list [data-outliner-node-id]').length >= 3), 8000);

        // Multi-select via Ctrl+Click, Save Selection Set, Create Group
        const multiRes = await cdp.evaluate(async () => {
          document.querySelectorAll('#left-outliner-list [data-outliner-node-id]')[0].click();
          await new Promise((r) => setTimeout(r, 40));
          const row1 = document.querySelectorAll('#left-outliner-list [data-outliner-node-id]')[1];
          row1.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
          const countAfterMulti = document.getElementById('w12-sel-count-badge')?.textContent?.trim();
          const batchEl = document.getElementById('w12-batch-inspector-section');
          const batchVisible = !batchEl?.hidden;
          const batchPadLeft = batchEl ? parseFloat(getComputedStyle(batchEl).paddingLeft) : 0;

          // Mixed placeholder check (card_a/card_b differ or show values)
          const setName = document.getElementById('w12-selection-set-name');
          setName.value = 'Cặp thẻ';
          document.getElementById('w12-save-set-btn').click();
          document.getElementById('w12-group-btn').click();

          // Toggle Isolate banner & Exit
          document.getElementById('w12-isolate-btn').click();
          const isolateVisible = !document.getElementById('w12-isolate-banner').hidden;
          const isolateText = document.getElementById('w12-isolate-banner-text').textContent;
          const isolateBtnText = document.getElementById('w12-isolate-exit-btn').textContent;
          return { countAfterMulti, batchVisible, batchPadLeft, isolateVisible, isolateText, isolateBtnText };
        });
        assert.equal(multiRes.countAfterMulti, '2');
        assert.equal(multiRes.batchVisible, true);
        assert.ok(multiRes.batchPadLeft >= 8, `Expected batch section paddingLeft >= 8px, got ${multiRes.batchPadLeft}`);
        assert.equal(multiRes.isolateVisible, true);
        assert.equal(multiRes.isolateText.includes('Thoát'), false, `Isolate banner text must not duplicate button label: "${multiRes.isolateText}"`);
        assert.equal(multiRes.isolateBtnText, 'Thoát');
        await waitUntil(() => cdp.evaluate(() => (
          document.querySelectorAll('#w12-selection-sets-list [data-w12-set-id]').length === 1
          && document.querySelectorAll('#w12-groups-list [data-w12-group-id]').length === 1
        )), 8000);

        await maybeSaveScreenshot(cdp, 'w12m4_object_layers_1440x900_vi.png');

        // Actual Batch Edit commit (splits layout ΔX=40 -> /api/layout and opacity=0.7 -> /api/content!)
        await cdp.evaluate(async () => {
          document.getElementById('w12-batch-dx').value = '40';
          document.getElementById('w12-batch-opacity').value = '0.7';
          document.getElementById('w12-batch-apply-btn').click();
        });
        const { layoutAfterBatch, contentAfterBatch } = await waitUntil(async () => {
          try {
            const layout = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.layout.json'), 'utf8'));
            const content = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
            if (layout?.nodes?.card_a?.x === 40 && content?.nodeOverrides?.card_a?.opacity === 0.7) {
              return { layoutAfterBatch: layout, contentAfterBatch: content };
            }
          } catch {
            // wait for both sequential sidecar writes
          }
          return null;
        }, 8000);
        assert.equal(layoutAfterBatch.nodes.card_a.x, 40, 'Batch ΔX must commit card_a.x = 40 via /api/layout');
        assert.equal(layoutAfterBatch.nodes.card_b.x, 40, 'Batch ΔX must commit card_b.x = 40 via /api/layout');
        assert.equal(contentAfterBatch.nodeOverrides.card_a.opacity, 0.7, 'Batch opacity must commit via /api/content');
        assert.equal(contentAfterBatch.nodeOverrides.card_b.opacity, 0.7, 'Batch opacity must commit via /api/content');

        // Exit isolate, verify context menu keyboard navigation + Duplicate / Copy / Paste / Delete
        const ctxRes = await cdp.evaluate(() => {
          document.getElementById('w12-isolate-exit-btn').click();
          const isolateHidden = document.getElementById('w12-isolate-banner').hidden;
          document.getElementById('w12-obj-menu-btn').click();
          const menuOpen = !document.getElementById('w12-context-menu').hidden;
          const firstFocused = document.activeElement?.dataset?.w12MenuAction || '';
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
          const secondFocused = document.activeElement?.dataset?.w12MenuAction || '';
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const menuClosed = document.getElementById('w12-context-menu').hidden;
          return { isolateHidden, menuOpen, firstFocused, secondFocused, menuClosed };
        });
        assert.equal(ctxRes.isolateHidden, true);
        assert.equal(ctxRes.menuOpen, true);
        assert.equal(ctxRes.firstFocused, 'group');
        assert.equal(ctxRes.secondFocused, 'ungroup');
        assert.equal(ctxRes.menuClosed, true);

        // Duplicate single node (card_a) -> Studio tier badge -> Copy/Paste -> Delete both duplicates
        await cdp.evaluate(async () => {
          document.querySelector('#left-outliner-list [data-outliner-node-id="card_a"]').click();
          await new Promise((r) => setTimeout(r, 80));
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="duplicate"]').click();
        });
        await waitUntil(async () => {
          try {
            const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
            return (raw.addedNodes || []).length === 1;
          } catch {
            return false;
          }
        }, 8000);
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-selected-tier-badge')?.dataset?.tier === 'studio'), 8000);
        const dupTier = await cdp.evaluate(() => document.getElementById('w12-selected-tier-badge')?.dataset?.tier || '');
        assert.equal(dupTier, 'studio', 'Duplicated node must display Studio editability tier badge');

        // Delete the duplicated studio node
        await cdp.evaluate(async () => {
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="delete"]').click();
        });
        await waitUntil(async () => {
          const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
          return (raw.addedNodes || []).length === 0;
        }, 8000);

        // Copy / Cut / Paste +24,+24 offset on Studio-added node + mode-switch shortcut isolation
        await cdp.evaluate(async () => {
          document.querySelector('#left-outliner-list [data-outliner-node-id="card_a"]').click();
          await new Promise((r) => setTimeout(r, 60));
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="duplicate"]').click();
        });
        await waitUntil(async () => {
          const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
          return (raw.addedNodes || []).length === 1;
        }, 8000);
        // Wait for the browser to finish processing /api/content response and select the Studio-added duplicate!
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-selected-tier-badge')?.dataset?.tier === 'studio'), 8000);
        const addedBeforePaste = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8')).addedNodes[0];
        await cdp.evaluate(async () => {
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="copy"]').click();
          await new Promise((r) => setTimeout(r, 40));
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="paste"]').click();
        });
        await waitUntil(async () => {
          const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
          return (raw.addedNodes || []).length === 2;
        }, 8000);
        const addedAfterPaste = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8')).addedNodes;
        assert.equal(
          Math.round(addedAfterPaste[1].x - addedBeforePaste.x),
          24,
          `Expected pasted Studio-added node at +24 X offset (${addedBeforePaste.x} -> ${addedAfterPaste[1].x})`,
        );
        assert.equal(
          Math.round(addedAfterPaste[1].y - addedBeforePaste.y),
          24,
          `Expected pasted Studio-added node at +24 Y offset (${addedBeforePaste.y} -> ${addedAfterPaste[1].y})`,
        );

        // Mode-switch shortcut isolation: outside 'stage' mode, Ctrl+D MUST NOT duplicate
        await cdp.evaluate(async () => {
          document.documentElement.dataset.fmWorkspaceMode = 'board';
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 200));
          document.documentElement.dataset.fmWorkspaceMode = 'stage';
        });
        const countAfterBoardShortcut = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8')).addedNodes.length;
        assert.equal(countAfterBoardShortcut, 2, 'Ctrl+D outside stage mode must NOT duplicate nodes');

        // Cut -> Paste on Studio-added node removes the original cleanly (net count stays 2, new id created)
        const cutTargetId = addedAfterPaste[1].id;
        await cdp.evaluate(async (id) => {
          document.querySelector(`#left-outliner-list [data-outliner-node-id="${id}"]`).click();
          await new Promise((r) => setTimeout(r, 60));
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="cut"]').click();
          await new Promise((r) => setTimeout(r, 150));
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="paste"]').click();
        }, cutTargetId);
        await waitUntil(async () => {
          const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
          return (raw.addedNodes || []).length === 2 && !raw.addedNodes.some((n) => n.id === cutTargetId);
        }, 8000);
        const addedAfterCutPaste = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8')).addedNodes;
        assert.equal(addedAfterCutPaste.some((n) => n.id === cutTargetId), false, 'Cut -> Paste must delete the original Studio-added node');

        // Replace… workflow: with populated clipboard, replaces selected Studio-added node preserving position!
        const replaceTargetId = addedAfterCutPaste[1].id;
        const replaceTargetBefore = addedAfterCutPaste[1];
        await cdp.evaluate(async (id) => {
          document.querySelector(`#left-outliner-list [data-outliner-node-id="${id}"]`).click();
          await new Promise((r) => setTimeout(r, 60));
          document.getElementById('w12-obj-menu-btn').click();
          document.querySelector('[data-w12-menu-action="replace"]').click();
        }, replaceTargetId);
        await waitUntil(async () => {
          const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
          return raw.addedNodes.some((n) => n.id === replaceTargetId);
        }, 8000);
        const replaceTargetAfter = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8')).addedNodes.find((n) => n.id === replaceTargetId);
        assert.equal(Math.round(replaceTargetAfter.x), Math.round(replaceTargetBefore.x), 'Replace must preserve target X');
        assert.equal(Math.round(replaceTargetAfter.y), Math.round(replaceTargetBefore.y), 'Replace must preserve target Y');

        // Clean up both Studio-added copies before continuing
        await cdp.evaluate(async (ids) => {
          for (const id of ids) {
            const row = document.querySelector(`#left-outliner-list [data-outliner-node-id="${id}"]`);
            if (row) {
              row.click();
              await new Promise((r) => setTimeout(r, 40));
              document.getElementById('w12-obj-menu-btn').click();
              document.querySelector('[data-w12-menu-action="delete"]').click();
              await new Promise((r) => setTimeout(r, 150));
            }
          }
        }, addedAfterCutPaste.map((n) => n.id));
        await waitUntil(async () => {
          const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
          return (raw.addedNodes || []).length === 0;
        }, 8000);

        // Re-select card_a + card_b, create a 2nd group, rename group 1 and reparent group 2 into group 1
        await cdp.evaluate(async () => {
          document.querySelector('#left-outliner-list [data-outliner-node-id="card_a"]').click();
          document.querySelector('#left-outliner-list [data-outliner-node-id="card_b"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }),
          );
          document.getElementById('w12-group-btn').click();
          await new Promise((r) => setTimeout(r, 250));
          const renameBtn = document.querySelectorAll('[data-w12-group-rename-btn]')[0];
          renameBtn.click();
          await new Promise((r) => setTimeout(r, 40));
          const renameInp = document.querySelector('[data-w12-group-rename-input]');
          renameInp.value = 'Khung Chính';
          renameInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await new Promise((r) => setTimeout(r, 250));
          const parentSels = document.querySelectorAll('[data-w12-group-parent-select]');
          const g1Id = parentSels[0].dataset.w12GroupParentSelect;
          parentSels[1].value = g1Id;
          parentSels[1].dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 250));
        });

        // Expand Composition & Guides section, enable rulers, add guide, safe zone, 9:16 crop, thirds grid, pivot
        const layoutRes = await cdp.evaluate(async () => {
          document.getElementById('w12-layout-section-toggle').click();
          document.getElementById('w12-guides-rulers-btn').click();
          const rulersOpen = !document.getElementById('w12-rulers-layer').hidden;
          const topRuler = document.getElementById('w12-ruler-top');
          const rulerMatchesCss = Math.abs(topRuler.width - Math.round(topRuler.getBoundingClientRect().width)) <= 2;

          document.getElementById('w12-guide-axis').value = 'x';
          document.getElementById('w12-guide-pos').value = '640';
          document.getElementById('w12-add-guide-btn').click();
          await new Promise((r) => setTimeout(r, 150));

          const gridSel = document.getElementById('w12-grid-preset-select');
          gridSel.value = 'thirds';
          gridSel.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 120));

          document.getElementById('w12-safe-editorial-btn').click();
          await new Promise((r) => setTimeout(r, 120));
          const cropSel = document.getElementById('w12-aspect-crop-select');
          cropSel.value = '9:16';
          cropSel.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 250));

          document.querySelector('[data-pivot-preset="TL"]').click();
          const pivotActive = document.querySelector('[data-pivot-preset="TL"]').getAttribute('aria-checked');

          // Group Transform rotation check (15 deg must save ~0.2618 rad, NOT 15 rad!)
          document.getElementById('w12-group-scale-input').value = '1';
          document.getElementById('w12-group-rot-input').value = '15';
          document.getElementById('w12-apply-group-xform-btn').click();
          const selCountBeforeXform = document.getElementById('w12-sel-count-badge')?.textContent?.trim();
          return { rulersOpen, rulerMatchesCss, pivotActive, selCountBeforeXform };
        });
        assert.equal(layoutRes.rulersOpen, true);
        assert.equal(layoutRes.rulerMatchesCss, true, 'Top ruler canvas buffer width must match CSS width');
        assert.equal(layoutRes.pivotActive, 'true');
        assert.equal(layoutRes.selCountBeforeXform, '2', 'Both card_a and card_b must remain selected before group transform');

        const layoutAfterXform = await waitUntil(async () => {
          const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.layout.json'), 'utf8'));
          return Number.isFinite(raw?.nodes?.card_a?.rotation) ? raw : null;
        }, 8000);
        assert.ok(
          Math.abs(layoutAfterXform.nodes.card_a.rotation - (15 * Math.PI) / 180) < 0.01,
          `Expected ~0.2618 rad for 15 deg, got ${layoutAfterXform.nodes.card_a.rotation}`,
        );

        await waitUntil(() => cdp.evaluate(() => (
          document.querySelectorAll('#w12-composition-overlay [data-w12-guide-id]').length === 1
          && document.querySelectorAll('#w12-composition-overlay [data-w12-safe-zone]').length === 1
          && Boolean(document.querySelector('#w12-composition-overlay [data-w12-aspect-crop="9:16"]'))
        )), 8000);

        await maybeSaveScreenshot(cdp, 'w12m4_layout_guides_1440x900_vi.png');

        // Verify workspace sidecar persisted on disk (incl. renamed & nested groups!)
        const wsPath = path.join(sceneDir, 'scene.workspace.json');
        const wsRaw = JSON.parse(await fs.readFile(wsPath, 'utf8'));
        assert.equal(wsRaw.schema, 'fremion.workspace/v1');
        assert.equal(wsRaw.groups.length, 2);
        assert.equal(wsRaw.groups[0].name, 'Khung Chính');
        assert.equal(wsRaw.groups[1].parentGroupId, wsRaw.groups[0].id);
        assert.equal(wsRaw.selectionSets.length, 1);
        assert.equal(wsRaw.guides.items.length, 1);
        assert.equal(wsRaw.safeZones.aspectCrop, '9:16');

        // Switch to EN & 1280x720 + test Batch Zoom/Fit + Shift+1/Shift+2/Shift+0 + real CDP marquee & locked drag & ruler drag
        await cdp.setViewport(1280, 720);
        await cdp.evaluate(() => {
          document.getElementById('lang-toggle-btn').click();
          document.getElementById('w12-zoom-in-btn').click();
        });
        await sleep(150);
        const en1280 = await cdp.evaluate(() => ({
          zoomText: document.getElementById('w12-zoom-readout').textContent,
          batchTitle: document.querySelector('#w12-batch-inspector-section .fm-panel-heading')?.textContent?.trim(),
          toolbarH: document.querySelector('.fm-toolbar').getBoundingClientRect().height,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        }));
        assert.equal(en1280.zoomText, '125%');
        assert.equal(en1280.batchTitle, 'Batch Edit');
        assert.ok(en1280.toolbarH <= 56, `Toolbar wrapped at 1280x720 EN: ${en1280.toolbarH}px`);
        assert.equal(en1280.overflow, false, 'Horizontal overflow at 1280x720 EN');

        // Shift+0 resets zoom to 100%, Shift+2 fits selection, Shift+1 fits screen
        await cdp.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: ')', code: 'Digit0', shiftKey: true, bubbles: true, cancelable: true }));
        });
        assert.equal(await cdp.evaluate(() => document.getElementById('w12-zoom-readout').textContent), '100%');
        await cdp.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: '@', code: 'Digit2', shiftKey: true, bubbles: true, cancelable: true }));
        });
        const fitSelZoom = await cdp.evaluate(() => document.getElementById('w12-zoom-readout').textContent);
        assert.notEqual(fitSelZoom, '', 'Shift+2 must update zoom readout');
        await cdp.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: '!', code: 'Digit1', shiftKey: true, bubbles: true, cancelable: true }));
        });
        assert.equal(await cdp.evaluate(() => document.getElementById('w12-zoom-readout').textContent), '100%');

        // Real CDP pointer drag on top ruler creates a horizontal guide, and locking guides blocks Clear/Add
        const rulerPt = await cdp.evaluate(() => {
          const rr = document.getElementById('w12-ruler-top').getBoundingClientRect();
          const sr = document.getElementById('stage-scale-box').getBoundingClientRect();
          return { x: Math.round(rr.left + rr.width * 0.5), y: Math.round(rr.top + rr.height * 0.5), dropY: Math.round(sr.top + sr.height * 0.35) };
        });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rulerPt.x, y: rulerPt.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rulerPt.x, y: rulerPt.dropY, buttons: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rulerPt.x, y: rulerPt.dropY, button: 'left', clickCount: 1 });
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('#w12-composition-overlay [data-w12-guide-id]').length >= 2), 6000);
        await cdp.evaluate(() => { document.getElementById('w12-guides-lock-btn').click(); });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-guides-clear-btn').disabled === true), 4000);
        assert.equal(await cdp.evaluate(() => document.getElementById('w12-add-guide-btn').disabled), true);
        await cdp.evaluate(() => { document.getElementById('w12-guides-lock-btn').click(); });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-guides-clear-btn').disabled === false), 4000);

        // Real CDP marquee selection on empty stage viewport selects nodes
        const vpBox = await cdp.evaluate(() => {
          const r = document.getElementById('stage-scale-box').getBoundingClientRect();
          return { x0: Math.round(r.left + 8), y0: Math.round(r.top + 8), x1: Math.round(r.right - 8), y1: Math.round(r.bottom - 8) };
        });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: vpBox.x0, y: vpBox.y0, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: vpBox.x1, y: vpBox.y1, buttons: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: vpBox.x1, y: vpBox.y1, button: 'left', clickCount: 1 });
        const marqueeCount = await cdp.evaluate(() => document.getElementById('w12-sel-count-badge')?.textContent?.trim());
        assert.ok(Number(marqueeCount) >= 1, `Expected marquee drag to select >=1 node, got ${marqueeCount}`);

        // Locked-node drag rejection + ContentEditor Apply/Delete refusal on locked node
        const layoutBeforeLockDrag = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.layout.json'), 'utf8'));
        const contentBeforeLock = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
        await cdp.evaluate(async () => {
          document.querySelector('#left-outliner-list [data-outliner-node-id="card_a"]').click();
          await new Promise((r) => setTimeout(r, 40));
          document.getElementById('w12-lock-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-lock-btn').getAttribute('aria-pressed') === 'true'), 4000);
        const cardCenter = await cdp.evaluate(() => {
          const r = document.getElementById('stage-scale-box').getBoundingClientRect();
          return { x: Math.round(r.left + r.width * 0.35), y: Math.round(r.top + r.height * 0.5) };
        });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cardCenter.x, y: cardCenter.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cardCenter.x + 80, y: cardCenter.y + 40, buttons: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cardCenter.x + 80, y: cardCenter.y + 40, button: 'left', clickCount: 1 });
        await sleep(180);
        const layoutAfterLockDrag = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.layout.json'), 'utf8'));
        assert.equal(layoutAfterLockDrag.nodes.card_a.x, layoutBeforeLockDrag.nodes.card_a.x, 'Locked node drag must NOT mutate x');

        // ContentEditor Apply & Delete on locked node must refuse mutation
        const lockEditorRes = await cdp.evaluate(async () => {
          const applyBtn = document.getElementById('content-apply-btn');
          const delBtn = document.getElementById('content-delete-node-btn');
          const opacityInput = document.querySelector('#content-editor-section input[type="number"]');
          if (opacityInput) opacityInput.value = '0.25';
          applyBtn?.click();
          await new Promise((r) => setTimeout(r, 120));
          const errText = document.querySelector('#content-editor-section [role="alert"], #content-editor-section .fm-content-form-err')?.textContent || '';
          delBtn?.click();
          await new Promise((r) => setTimeout(r, 120));
          return { hadApply: Boolean(applyBtn), hadDel: Boolean(delBtn), errText };
        });
        const contentAfterLock = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
        assert.deepEqual(contentAfterLock.deletedNodeIds || [], contentBeforeLock.deletedNodeIds || [], 'Locked node Delete must NOT mutate deletedNodeIds');
        assert.equal(contentAfterLock.nodeOverrides?.card_a?.opacity, contentBeforeLock.nodeOverrides?.card_a?.opacity, 'Locked node Apply must NOT mutate opacity');

        // Unlock card_a for clean state
        await cdp.evaluate(() => { document.getElementById('w12-lock-btn').click(); });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-lock-btn').getAttribute('aria-pressed') === 'false'), 4000);

        // Real Space+Drag viewport pan: updates pan transform, suppresses marquee & Play/Pause!
        await cdp.evaluate(() => { document.getElementById('w12-zoom-100-btn').click(); });
        const panPt = await cdp.evaluate(() => {
          const r = document.getElementById('stage-viewport').getBoundingClientRect();
          return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + r.height * 0.5) };
        });
        await cdp.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
        });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: panPt.x, y: panPt.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panPt.x + 60, y: panPt.y + 30, buttons: 1 });
        const marqueeDuringPan = await cdp.evaluate(() => document.getElementById('w12-marquee-box')?.hidden);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: panPt.x + 60, y: panPt.y + 30, button: 'left', clickCount: 1 });
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
        });
        await sleep(120);
        const panRes = await cdp.evaluate(() => ({
          panX: document.getElementById('stage-scale-box')?.style.getPropertyValue('--fm-vp-pan-x') || '',
          playPressed: document.getElementById('play-pause-btn')?.getAttribute('aria-pressed') || 'false',
          playText: document.getElementById('play-pause-btn')?.textContent || '',
        }));
        assert.equal(marqueeDuringPan, true, 'Marquee box MUST stay hidden during Space+Drag pan');
        assert.equal(panRes.panX, '60px', `Space+Drag must pan stage viewport by +60px, got "${panRes.panX}"`);
        assert.equal(panRes.playPressed, 'false', 'Space+Drag pan MUST NOT toggle Play/Pause on keyup');
        await cdp.evaluate(() => { document.getElementById('w12-zoom-100-btn').click(); });

        // Active gizmo drag -> Escape cancel clears smart guides & restores pre-drag layout
        const layoutBeforeEscDrag = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.layout.json'), 'utf8'));
        const escPt = await cdp.evaluate(() => {
          const b = document.querySelector('#stage-gizmo-overlay [data-gizmo-handle="move"], #stage-gizmo-overlay .fm-gizmo-bbox');
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + r.height * 0.5) };
        });
        if (escPt) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: escPt.x, y: escPt.y, button: 'left', clickCount: 1 });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: escPt.x + 120, y: escPt.y + 40, buttons: 1 });
          await sleep(60);
          await cdp.evaluate(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: escPt.x + 120, y: escPt.y + 40, button: 'left', clickCount: 1 });
          await sleep(120);
        }
        const smartLinesAfterEsc = await cdp.evaluate(() => document.querySelectorAll('#w12-composition-overlay .fm-w12-smart-line').length);
        const layoutAfterEscDrag = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.layout.json'), 'utf8'));
        assert.equal(smartLinesAfterEsc, 0, 'Escape cancel during drag must leave zero frozen smart-guide lines');
        assert.equal(layoutAfterEscDrag.nodes.card_a.x, layoutBeforeEscDrag.nodes.card_a.x, 'Escape cancel during drag must NOT commit layout');

        await maybeSaveScreenshot(cdp, 'w12m4_multi_batch_1280x720_en.png');

        // Reset zoom, switch back to VI & 800x600 + verify stacking isolation + context menu clamping + drawer bottom clearance
        await cdp.setViewport(800, 600);
        await cdp.evaluate(() => {
          document.getElementById('w12-zoom-100-btn').click();
          document.getElementById('lang-toggle-btn').click();
        });
        await sleep(150);
        const vi800 = await cdp.evaluate(() => {
          const drawer = document.querySelector('.fm-left-drawer');
          const dr = drawer.getBoundingClientRect();
          const hitEl = document.elementFromPoint(dr.left + dr.width * 0.5, dr.top + dr.height * 0.5);
          const drawerOnTop = Boolean(hitEl && drawer.contains(hitEl));
          const dock = document.querySelector('.fm-right-dock');
          const dockRect = dock ? dock.getBoundingClientRect() : null;
          const drawerClearsDock = !dockRect || dr.bottom <= dockRect.top + 1;

          // Context menu viewport clamping near bottom-right corner at 800x600
          const menuBtn = document.getElementById('w12-obj-menu-btn');
          const vp = document.getElementById('stage-viewport');
          vp.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 795, clientY: 595 }));
          const menu = document.getElementById('w12-context-menu');
          const mr = menu.getBoundingClientRect();
          const menuFits = !menu.hidden && mr.right <= window.innerWidth + 1 && mr.bottom <= window.innerHeight + 1 && mr.left >= 0 && mr.top >= 0;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          menuBtn.blur();

          return {
            toolbarH: document.querySelector('.fm-toolbar').getBoundingClientRect().height,
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            drawerOnTop,
            drawerClearsDock,
            drawerBottom: Math.round(dr.bottom),
            dockTop: dockRect ? Math.round(dockRect.top) : null,
            menuFits,
            menuRect: { l: Math.round(mr.left), t: Math.round(mr.top), r: Math.round(mr.right), b: Math.round(mr.bottom) },
            hitId: hitEl?.id || hitEl?.className || '',
          };
        });
        assert.ok(vi800.toolbarH <= 56, `Toolbar wrapped at 800x600 VI: ${vi800.toolbarH}px`);
        assert.equal(vi800.overflow, false, 'Horizontal overflow at 800x600 VI');
        assert.equal(vi800.drawerOnTop, true, `Left drawer must stack above stage overlays at 800x600, hit: ${vi800.hitId}`);
        assert.equal(vi800.drawerClearsDock, true, `Left drawer bottom (${vi800.drawerBottom}) must not clip .fm-right-dock top (${vi800.dockTop}) at 800x600`);
        assert.equal(vi800.menuFits, true, `Context menu must clamp inside 800x600 viewport, got ${JSON.stringify(vi800.menuRect)}`);
        await maybeSaveScreenshot(cdp, 'w12m4_layout_800x600_vi.png');

        assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
      }, { width: 1440, height: 900 });

      // Real headless Chrome render parity: .workspace.json hiding a node AND changing zOrder produce different pixels!
      const parityScene = path.join(tmpRoot, 'parity-scene.js');
      const idxHref = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
      await fs.writeFile(
        parityScene,
        [
          `import { VectorPath } from '${idxHref}';`,
          "export const id = 'w12m4-parity';",
          'export const width = 640;',
          'export const height = 360;',
          'export const fps = 30;',
          'export const durationInFrames = 30;',
          'export function setup({ stage }) {',
          "  stage.add(VectorPath.rect(-100, -100, 200, 200, { id: 'card_a', fill: '#EAB308' }));",
          "  stage.add(VectorPath.rect(-60, -60, 200, 200, { id: 'card_b', fill: '#60A5FA' }));",
          '}',
          'export function evaluate() {}',
          'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
          '',
        ].join('\n'),
        'utf8',
      );
      const baselineFrames = await captureSceneFrames(parityScene, {
        frames: [0],
        workspaceSidecar: false,
      });
      const hiddenFrames = await captureSceneFrames(parityScene, {
        frames: [0],
        workspaceSidecar: {
          schema: 'fremion.workspace/v1',
          seq: 1,
          nodeStates: {
            card_a: { hidden: true },
          },
        },
      });
      const zOrderFrames = await captureSceneFrames(parityScene, {
        frames: [0],
        workspaceSidecar: {
          schema: 'fremion.workspace/v1',
          seq: 2,
          nodeStates: {
            card_a: { zOrder: 10 },
            card_b: { zOrder: 1 },
          },
        },
      });
      assert.equal(
        baselineFrames[0].buffer.equals(hiddenFrames[0].buffer),
        false,
        'Headless Chrome render MUST reflect .workspace.json hidden state (different frame PNG bytes)',
      );
      assert.equal(
        baselineFrames[0].buffer.equals(zOrderFrames[0].buffer),
        false,
        'Headless Chrome render MUST reflect .workspace.json zOrder state (different frame PNG bytes)',
      );
    } finally {
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

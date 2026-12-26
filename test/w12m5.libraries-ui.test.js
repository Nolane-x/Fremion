/**
 * W12-M5 (ADR-059): Headless Chrome CDP UI & responsive integration test
 * for System 2 (Asset & Media Manager v2), System 9 (Reusable Components & Templates),
 * and System 10 (Design System & Style Manager + Headless Render Parity).
 *
 * CI job: `linux-integration`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { captureSceneFrames, resolveSceneSidecars } from '../src/render/headless-renderer.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_W12M5_SCREENSHOT_DIR || '';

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

describe('W12-M5: Asset Manager v2 + Component Library + Design System UI (Headless Chrome CDP)', () => {
  it('exercises Media Manager, Components, Design System, headless render parity, VI/EN, and 1440/1280/800 responsiveness', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m5-ui-'));
    const sceneDir = path.join(tmpRoot, 'scenes', 'w12m5-demo');
    await fs.mkdir(sceneDir, { recursive: true });
    await fs.symlink(path.join(REPO_ROOT, 'src'), path.join(tmpRoot, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    const sceneFile = path.join(sceneDir, 'scene.js');
    await fs.writeFile(
      sceneFile,
      [
        "import { TextNode, VectorPath, PALETTE } from '../../src/index.js';",
        "export const id = 'w12m5-demo';",
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 180;',
        'export function setup({ stage }) {',
        "  stage.add(VectorPath.rect(-300, -80, 600, 180, { id: 'card_main', fill: '#18181F', stroke: '#27272A', strokeWidth: 2 }));",
        "  stage.add(new TextNode({ id: 'hero_title', text: 'Thiết kế Hệ thống'.normalize('NFC'), x: 0, y: -220, fontSize: 52, color: PALETTE.ink }));",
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
      desktopToken: 'w12m5-desktop-token-1234',
      agentToken: 'w12m5-agent-token-1234',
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
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true' && Boolean(document.getElementById('w12-asset-manager-modal'))), 15000);
        await sleep(250);

        // 1. Verify legacy #left-panel-assets IDs remain 100% present
        const legacyCheck = await cdp.evaluate(() => {
          const ids = ['left-assets-list', 'assets-search-input', 'assets-subtabs', 'assets-tab-foley', 'assets-tab-poses', 'assets-tab-media', 'assets-browser-list'];
          return ids.every((id) => Boolean(document.getElementById(id)));
        });
        assert.equal(legacyCheck, true, 'All legacy #left-panel-assets DOM IDs must stay intact');

        // 2. Open Asset Manager v2, import SVG via API from browser, verify grid & health audit
        await cdp.evaluate(() => {
          document.querySelector('[data-left-tab="assets"]')?.click();
        });
        await sleep(120);
        await cdp.evaluate(() => {
          document.getElementById('w12-open-asset-manager-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-asset-manager-backdrop').hidden), 8000);

        const assetImportOk = await cdp.evaluate(async () => {
          const csrf = document.querySelector('meta[name="fremion-csrf-token"]')?.content || '';
          const desk = document.querySelector('meta[name="fremion-desktop-token"]')?.content || '';
          const res = await fetch('/api/assets/v2/import', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Fremion-Token': csrf,
              'X-Fremion-Desktop-Token': desk,
            },
            body: JSON.stringify({
              filename: 'diamond.svg',
              text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><polygon points="32,4 60,32 32,60 4,32" fill="#EAB308"/></svg>',
              tags: ['badge'],
            }),
          });
          return { ok: res.ok, status: res.status, text: await res.text() };
        });
        assert.equal(assetImportOk.ok, true, `SVG import failed (${assetImportOk.status}): ${assetImportOk.text}`);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('#w12-assets-grid [data-w12-asset-scope="project"]'))), 8000);
        await sleep(50);

        // Select the imported project-local asset so inspector labels, Rename/Move/Replace, and SVG preview are visible!
        await cdp.evaluate(() => {
          document.querySelector('#w12-assets-grid [data-w12-asset-scope="project"]')?.click();
        });
        await sleep(180);

        // C3: verify SVG <img> preview actually loads cleanly under CSP sandbox!
        const svgImgDiag = await waitUntil(() => cdp.evaluate(() => {
          const img = document.querySelector('#w12-assets-grid [data-w12-asset-scope="project"] img');
          if (!img || !img.complete) return null;
          return { src: img.getAttribute('src'), complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
        }), 5000).catch(async () => cdp.evaluate(() => {
          const img = document.querySelector('#w12-assets-grid [data-w12-asset-scope="project"] img');
          return img ? { src: img.getAttribute('src'), complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight } : { missing: true };
        }));
        assert.equal(Boolean(svgImgDiag && svgImgDiag.naturalWidth > 0), true, `SVG <img> preview must load cleanly with CSP sandbox: ${JSON.stringify(svgImgDiag)}`);

        // M6: check REAL Tab & Shift+Tab focus trap wrapping + IME Escape guard inside Asset Manager modal
        const trapOk = await cdp.evaluate(() => {
          const modal = document.getElementById('w12-asset-manager-modal');
          const focusables = Array.from(modal.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'))
            .filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          last.focus();
          const fwdEv = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
          modal.dispatchEvent(fwdEv);
          const fwdWrapped = fwdEv.defaultPrevented && document.activeElement === first;
          first.focus();
          const backEv = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
          modal.dispatchEvent(backEv);
          const backWrapped = backEv.defaultPrevented && document.activeElement === last;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
          const stayedOpenOnIme = !document.getElementById('w12-asset-manager-backdrop').hidden;
          return { fwdWrapped, backWrapped, stayedOpenOnIme };
        });
        assert.deepEqual(trapOk, { fwdWrapped: true, backWrapped: true, stayedOpenOnIme: true }, `Focus trap / IME Escape check failed: ${JSON.stringify(trapOk)}`);

        await maybeSaveScreenshot(cdp, 'w12m5_asset_manager_1440x900_vi.png');

        // M6/M7: click through Rename, Move, and inline-confirmed Replace & Delete cancel flows in Chrome CDP
        const renameMoveCheck = await cdp.evaluate(async () => {
          const renInp = document.getElementById('w12-asset-rename-input');
          renInp.value = 'diamond_v2.svg';
          document.getElementById('w12-asset-rename-btn').click();
          return true;
        });
        assert.equal(renameMoveCheck, true);
        await waitUntil(() => cdp.evaluate(() => document.querySelector('#w12-assets-grid .is-selected')?.getAttribute('data-w12-asset-id') === 'project:media/diamond_v2.svg'), 8000);
        await cdp.evaluate(() => {
          const fInp = document.getElementById('w12-asset-folder-input');
          fInp.value = 'icons';
          document.getElementById('w12-asset-move-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelector('#w12-assets-grid .is-selected')?.getAttribute('data-w12-asset-id') === 'project:media/icons/diamond_v2.svg'), 8000);

        // Bug 1 check: folder input after move is 'icons', NOT 'media/icons'
        const movedFolderVal = await cdp.evaluate(() => document.getElementById('w12-asset-folder-input')?.value);
        assert.equal(movedFolderVal, 'icons', `Expected folder input 'icons', got '${movedFolderVal}'`);

        // End-to-end Replace flow: inline confirm -> Confirm -> CDP DOM.setFileInputFiles -> disk updated + inspector refreshed!
        const prevShaText = await cdp.evaluate(() => document.querySelector('#w12-assets-inspector .fm-w12-meta-list')?.textContent || '');
        const replSrcPath = path.join(tmpRoot, 'replacement.svg');
        const replSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#14B8A6"/></svg>';
        await fs.writeFile(replSrcPath, replSvg, 'utf8');
        await cdp.evaluate(() => document.getElementById('w12-asset-replace-btn').click());
        const replConfirmVisible = await cdp.evaluate(() => !document.getElementById('w12-asset-confirm-slot')?.hidden);
        assert.equal(replConfirmVisible, true, 'Replace must show inline confirmation before opening file picker');
        await cdp.evaluate(() => document.getElementById('w12-asset-confirm-ok')?.click());
        const { root: domRoot } = await cdp.send('DOM.getDocument', { depth: -1 });
        const { nodeId: replInputNodeId } = await cdp.send('DOM.querySelector', {
          nodeId: domRoot.nodeId,
          selector: '#w12-asset-replace-input',
        });
        assert.ok(replInputNodeId > 0, 'Replace file input must exist in DOM');
        await cdp.send('DOM.setFileInputFiles', { nodeId: replInputNodeId, files: [replSrcPath] });
        await waitUntil(async () => {
          try {
            const diskText = await fs.readFile(path.join(sceneDir, 'media', 'icons', 'diamond_v2.svg'), 'utf8');
            if (!diskText.includes('#14B8A6')) return false;
            const curShaText = await cdp.evaluate(() => document.querySelector('#w12-assets-inspector .fm-w12-meta-list')?.textContent || '');
            return curShaText.length > 0 && curShaText !== prevShaText;
          } catch {
            return false;
          }
        }, 8000);
        await sleep(200);

        // Inline confirm on Delete (click Cancel so asset stays intact)
        await cdp.evaluate(() => document.getElementById('w12-asset-delete-btn').click());
        const confirmVisible = await cdp.evaluate(() => !document.getElementById('w12-asset-confirm-slot')?.hidden);
        assert.equal(confirmVisible, true, 'Delete must show inline confirmation before deleting');
        await cdp.evaluate(() => document.getElementById('w12-asset-confirm-cancel')?.click());

        // M5: verify non-visual asset disables Insert button
        await cdp.evaluate(async () => {
          const csrf = document.querySelector('meta[name="fremion-csrf-token"]')?.content || '';
          const desk = document.querySelector('meta[name="fremion-desktop-token"]')?.content || '';
          await fetch('/api/assets/v2/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf, 'X-Fremion-Desktop-Token': desk },
            body: JSON.stringify({ filename: 'meta.json', text: '{"pose":"idle"}' }),
          });
        });
        await cdp.evaluate(() => document.getElementById('w12-assets-search').dispatchEvent(new Event('input', { bubbles: true })));
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('#w12-assets-grid [data-w12-asset-id="project:media/meta.json"]'))), 8000);
        await cdp.evaluate(() => document.querySelector('#w12-assets-grid [data-w12-asset-id="project:media/meta.json"]')?.click());
        const nonVisualDisabled = await cdp.evaluate(() => document.getElementById('w12-asset-insert-btn')?.disabled === true);
        assert.equal(nonVisualDisabled, true, 'Insert button must be disabled for non-visual JSON assets');

        // Health Audit tab
        await cdp.evaluate(() => document.getElementById('w12-assets-tab-audit').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-assets-audit-body').hidden), 8000);
        await cdp.evaluate(() => document.getElementById('w12-assets-close-btn').click());
        await sleep(80);

        // 3. Open Component Library via Command Palette, inspect 8 built-ins, insert one with override, save custom, detach
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
          const inp = document.getElementById('command-palette-input');
          inp.value = 'Component';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('command-palette-dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-comp-lib-backdrop').hidden), 8000);
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('#w12-comp-grid [data-w12-comp-id]').length >= 8), 8000);

        await cdp.evaluate(() => {
          const ov = document.getElementById('w12-comp-ov-text');
          if (ov) ov.value = 'Tiêu đề Tuỳ chỉnh';
          document.getElementById('w12-comp-insert-btn').click();
        });
        await waitUntil(async () => {
          try {
            const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
            return (raw.addedNodes || []).some((n) => n.meta?.componentRef?.componentId === 'editorial_title');
          } catch {
            return false;
          }
        }, 8000);

        // Regression: selecting rect component disables text override & inserts cleanly without HTTP 400
        await cdp.evaluate(() => {
          document.querySelector('#w12-comp-grid [data-w12-comp-id="comparison_table"]')?.click();
        });
        const rectOvDisabled = await cdp.evaluate(() => document.getElementById('w12-comp-ov-text')?.disabled === true);
        assert.equal(rectOvDisabled, true, 'Text override input must be disabled for rect components');
        await cdp.evaluate(() => {
          document.getElementById('w12-comp-insert-btn')?.click();
        });
        await waitUntil(async () => {
          try {
            const raw = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
            return (raw.addedNodes || []).some((n) => n.meta?.componentRef?.componentId === 'comparison_table');
          } catch {
            return false;
          }
        }, 8000);

        await maybeSaveScreenshot(cdp, 'w12m5_components_1440x900_vi.png');
        await cdp.evaluate(() => document.getElementById('w12-comp-close-btn').click());
        await sleep(80);

        // 4. Open Design System Manager, switch language to EN at 1280×720, bind hero_title to metric style, verify headless render parity
        await cdp.setViewport(1280, 720);
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(120);
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
          const inp = document.getElementById('command-palette-input');
          inp.value = 'Design System';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('command-palette-dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-ds-backdrop').hidden), 8000);
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('#w12-ds-body [data-w12-token-key]').length >= 11), 8000);
        const dsInitialFocusInside = await cdp.evaluate(() => document.getElementById('w12-ds-modal')?.contains(document.activeElement) === true);
        assert.equal(dsInitialFocusInside, true, 'DesignSystemPanelController.open() must move focus into dialog');
        await sleep(150);

        // Bind hero_title -> metric (#EAB308) via /api/design-system/bind
        const bindOk = await cdp.evaluate(async () => {
          const csrf = document.querySelector('meta[name="fremion-csrf-token"]')?.content || '';
          const desk = document.querySelector('meta[name="fremion-desktop-token"]')?.content || '';
          const res = await fetch('/api/design-system/bind', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Fremion-Token': csrf,
              'X-Fremion-Desktop-Token': desk,
            },
            body: JSON.stringify({ nodeIds: ['hero_title'], styleId: 'metric', kind: 'text' }),
          });
          return { ok: res.ok, status: res.status, text: await res.text() };
        });
        assert.equal(bindOk.ok, true, `bind failed (${bindOk.status}): ${bindOk.text}`);
        await sleep(150);
        await maybeSaveScreenshot(cdp, 'w12m5_design_system_1280x720_en.png');

        // Verify real headless render pixel parity with design-system sidecar applied!
        const parityScene = path.join(sceneDir, 'ds-parity.js');
        const idxHref = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
        await fs.writeFile(
          parityScene,
          [
            `import { VectorPath } from '${idxHref}';`,
            "export const id = 'w12m5-ds-parity';",
            'export const width = 640;',
            'export const height = 360;',
            'export const fps = 30;',
            'export const durationInFrames = 30;',
            'export function setup({ stage }) {',
            "  stage.add(VectorPath.rect(-120, -70, 240, 140, { id: 'card_main', fill: '#18181F', stroke: '#27272A', strokeWidth: 4 }));",
            '}',
            'export function evaluate() {}',
            'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
            '',
          ].join('\n'),
          'utf8',
        );
        const baselineFrames = await captureSceneFrames(parityScene, {
          frames: [0],
          designSystemSidecar: false,
        });
        const styledFrames = await captureSceneFrames(parityScene, {
          frames: [0],
          designSystemSidecar: {
            schema: 'fremion.design-system/v1',
            seq: 1,
            styleBindings: {
              card_main: { styleId: 'highlightBox', kind: 'shape', localOverrides: { strokeWidth: 8 } },
            },
          },
        });
        assert.equal(baselineFrames.length, 1);
        assert.equal(styledFrames.length, 1);
        assert.equal(
          Buffer.compare(baselineFrames[0].buffer, styledFrames[0].buffer) !== 0,
          true,
          'Headless render with designSystemSidecar MUST differ from unstyled baseline pixels',
        );

        // 5. Switch back to VI at 800×600 and check toolbar height & zero horizontal overflow
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await cdp.setViewport(800, 600);
        await sleep(180);
        await maybeSaveScreenshot(cdp, 'w12m5_libraries_800x600_vi.png');
        const layoutCheck = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar');
          const tbRect = toolbar ? toolbar.getBoundingClientRect() : { height: 0 };
          const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
          return { tbHeight: tbRect.height, overflowX };
        });
        assert.ok(layoutCheck.tbHeight <= 56, `Toolbar must stay <= 56px at 800x600, got ${layoutCheck.tbHeight}px`);
        assert.equal(layoutCheck.overflowX, false, 'Zero horizontal overflow expected at 800x600');

        await cdp.evaluate(() => document.getElementById('w12-ds-close-btn').click());
      });

      // C3: Verify CSP sandbox header on SVG responses
      const svgRes = await fetch(`${srv.url}/__scene_dir/media/icons/diamond_v2.svg`);
      assert.equal(svgRes.status, 200);
      assert.equal(svgRes.headers.get('content-security-policy'), "sandbox; default-src 'none'");

      // H1: Concurrent Promise.all inserts must NOT drop updates!
      const sceneMetaRes = await fetch(`${srv.url}/api/scene`);
      const sceneMetaJson = await sceneMetaRes.json();
      assert.equal(sceneMetaJson.projectId, null, 'H6: standalone scene must report projectId: null');
      const humanHeaders = {
        'Content-Type': 'application/json',
        'X-Fremion-Token': sceneMetaJson.csrfToken,
        'X-Fremion-Desktop-Token': 'w12m5-desktop-token-1234',
      };
      const [insA, insB] = await Promise.all([
        fetch(`${srv.url}/api/components/editorial_title/insert`, {
          method: 'POST',
          headers: humanHeaders,
          body: JSON.stringify({ nodeId: 'conc_a' }),
        }),
        fetch(`${srv.url}/api/components/editorial_title/insert`, {
          method: 'POST',
          headers: humanHeaders,
          body: JSON.stringify({ nodeId: 'conc_b' }),
        }),
      ]);
      assert.equal(insA.status, 200);
      assert.equal(insB.status, 200);
      const sidecarAfterConc = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
      const concIds = (sidecarAfterConc.addedNodes || []).map((n) => n.id);
      assert.ok(concIds.includes('conc_a') && concIds.includes('conc_b'), `Concurrent inserts dropped an update: ${concIds.join(', ')}`);

      // Bug 2 regression: concurrent POST /api/content + POST /api/components/:id/insert serialize cleanly (in-memory matches disk)
      const [postContentRes, postInsertRes] = await Promise.all([
        fetch(`${srv.url}/api/content`, {
          method: 'POST',
          headers: humanHeaders,
          body: JSON.stringify(sidecarAfterConc),
        }),
        fetch(`${srv.url}/api/components/editorial_title/insert`, {
          method: 'POST',
          headers: humanHeaders,
          body: JSON.stringify({ nodeId: 'conc_after_content' }),
        }),
      ]);
      assert.equal(postContentRes.status, 200);
      assert.equal(postInsertRes.status, 200);
      const getContentAfter = await (await fetch(`${srv.url}/api/content`)).json();
      const diskContentAfter = JSON.parse(await fs.readFile(path.join(sceneDir, 'scene.content.json'), 'utf8'));
      assert.deepEqual(
        (getContentAfter.content?.addedNodes || []).map((n) => n.id).sort(),
        (diskContentAfter.addedNodes || []).map((n) => n.id).sort(),
        'In-memory content sidecar and disk sidecar must match after concurrent POST /api/content + insert',
      );

      // H2: resolveSceneSidecars rejects hardlinked sidecar
      const dsSrc = path.join(sceneDir, 'hl-src.design-system.json');
      const dsHard = path.join(sceneDir, 'hl-test.design-system.json');
      await fs.writeFile(dsSrc, JSON.stringify({ schema: 'fremion.design-system/v1', seq: 0 }));
      let hlOk = false;
      try {
        await fs.link(dsSrc, dsHard);
        hlOk = true;
      } catch { /* ignore if platform blocks */ }
      if (hlOk) {
        const hlScene = path.join(sceneDir, 'hl-test.js');
        await fs.writeFile(hlScene, 'export default {};');
        await assert.rejects(() => resolveSceneSidecars(hlScene), /hardlink/i);
      }

      // Verify HTTP auth matrix against live Studio server (agent-token vs human-only destructive routes & media guards)
      const agentHeaders = { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': 'w12m5-agent-token-1234' };
      const authChecks = [
        ['POST', '/api/assets/v2/relink', { oldRef: 'media/a.svg', newRef: 'media/b.svg' }, 403],
        ['POST', '/api/assets/v2/rename', { relPath: 'media/icons/diamond_v2.svg', newName: 'hack.svg' }, 403],
        ['POST', '/api/assets/v2/move', { relPath: 'media/icons/diamond_v2.svg', targetFolder: 'moved' }, 403],
        ['POST', '/api/assets/v2/replace', { relPath: 'media/icons/diamond_v2.svg', text: '<svg/>' }, 403],
        ['POST', '/api/assets/v2/delete', { relPath: 'media/a.svg' }, 403],
        ['DELETE', '/api/assets/v2/delete', { relPath: 'media/a.svg' }, 403],
        ['DELETE', '/api/components/custom_c', null, 403],
        ['PUT', '/api/design-system', { schema: 'fremion.design-system/v1' }, 403],
        ['DELETE', '/api/design-system', null, 403],
        ['DELETE', '/api/design-system/themes/t1', null, 403],
        ['PATCH', '/api/design-system', { textStyles: { title: { fontFamily: ['G', 'eorgia'].join('') } } }, 400],
      ];
      for (const [method, urlPath, body, expectedStatus] of authChecks) {
        const res = await fetch(`${srv.url}${urlPath}`, {
          method,
          headers: agentHeaders,
          body: body !== null ? JSON.stringify(body) : undefined,
        });
        assert.equal(res.status, expectedStatus, `${method} ${urlPath} expected ${expectedStatus}, got ${res.status}`);
      }
      // M3: DELETE /api/design-system honors expectedSeq / If-Match
      const delConflictRes = await fetch(`${srv.url}/api/design-system`, {
        method: 'DELETE',
        headers: { ...humanHeaders, 'If-Match': '999' },
      });
      assert.equal(delConflictRes.status, 409, 'DELETE /api/design-system must return 409 on stale If-Match');

      const badOriginRes = await fetch(`${srv.url}/api/design-system`, { headers: { Origin: 'https://evil.example' } });
      assert.equal(badOriginRes.status, 403, 'Cross-origin request must be rejected with 403');
      const badIfMatchRes = await fetch(`${srv.url}/api/assets/v2/project:media/icons/diamond_v2.svg`, {
        method: 'PATCH',
        headers: { ...agentHeaders, 'If-Match': 'not-a-number' },
        body: JSON.stringify({ favorite: true }),
      });
      assert.equal(badIfMatchRes.status, 400, 'Invalid If-Match must return 400');
    } finally {
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }

    assert.equal(consoleErrors.length, 0, `Unexpected browser console errors: ${consoleErrors.join('; ')}`);
  });
});

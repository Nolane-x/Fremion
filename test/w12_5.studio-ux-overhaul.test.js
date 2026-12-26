/**
 * Wave 12.5 Milestone 3 (W12.5-M3 / ADR-066): Comprehensive Studio UX Overhaul Test Suite
 *
 * Exercises in real Headless Chrome CDP (both `desktopMode: true` and standard mode):
 * 1. Topbar 8-mode canonical order (VI & EN), legacy IDs, responsive `More ▾` menu
 *    (`1440×900`, `1280×720`, `1181×720`, `1180×720`, `800×600`), keyboard menu nav & active dot.
 * 2. Conflict-free `Alt+1..8` shortcuts (blocked in inputs/selects/isComposing) & Left Utility Rail
 *    quick-access hub focus restoration across all 4 Wave 12 panels.
 * 3. Direct non-blocking workspaces (`Character`, `Camera`, `Sequence`, `Render`), live canvas
 *    shortcuts (`Space`, `Ctrl+K`), 10 localized joint labels (VI & EN), degrees (`°`) <-> radians
 *    `.motion.json` round-trip, human-friendly override status badges, empty-rig CTA, and
 *    `800×600` Character `zoom === 1` framing without overlapping `#w12-viewport-zoom-bar`.
 *
 * CI job: `linux-integration`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_CAPTURE_SCREENSHOT_DIR || '';

const EXPECTED_MODES = ['home', 'sequence', 'board', 'stage', 'character', 'camera', 'preview', 'render'];
const EXPECTED_CORE_MODES = ['home', 'board', 'stage', 'preview'];
const EXPECTED_SECONDARY_MODES = ['sequence', 'character', 'camera', 'render'];

const EXPECTED_LABELS_VI = [
  'Dự án',
  'Trình tự',
  'Bảng vẽ',
  'Sân khấu',
  'Nhân vật',
  'Camera',
  'Xem',
  'Xuất',
].map((s) => s.normalize('NFC'));

const EXPECTED_LABELS_EN = [
  'Home',
  'Sequence',
  'Board',
  'Stage',
  'Character',
  'Camera',
  'Preview',
  'Render',
];

const EXPECTED_JOINTS_VI = [
  'Thân trên',
  'Đầu',
  'Vai trái',
  'Khuỷu trái',
  'Vai phải',
  'Khuỷu phải',
  'Hông trái',
  'Gối trái',
  'Hông phải',
  'Gối phải',
].map((s) => s.normalize('NFC'));

const EXPECTED_JOINTS_EN = [
  'Upper Torso',
  'Head',
  'Left Shoulder',
  'Left Elbow',
  'Right Shoulder',
  'Right Elbow',
  'Left Hip',
  'Left Knee',
  'Right Hip',
  'Right Knee',
];

const BONE_KEYS = [
  'torsoTilt',
  'headTilt',
  'shoulderL',
  'elbowL',
  'shoulderR',
  'elbowR',
  'hipL',
  'kneeL',
  'hipR',
  'kneeR',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function maybeSaveScreenshot(cdp, filename) {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(SCREENSHOT_DIR, filename), Buffer.from(res.data, 'base64'));
}

async function setStudioLocale(cdp, targetLocale) {
  await waitUntil(async () => {
    const cur = await cdp.evaluate(() => document.documentElement.dataset.fmLocale || document.documentElement.lang || 'vi');
    if (cur === targetLocale) return true;
    await cdp.evaluate(() => {
      document.getElementById('lang-toggle-btn')?.click();
    });
    await sleep(120);
    return (await cdp.evaluate(() => document.documentElement.dataset.fmLocale || document.documentElement.lang || 'vi')) === targetLocale;
  }, 6000);
}

async function dispatchShortcut(cdp, { key, code, windowsVirtualKeyCode, modifiers = 0 }) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
    modifiers,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
    modifiers,
  });
}

async function createIsolatedRiglessScene(tmpRoot) {
  const sceneDir = path.join(tmpRoot, 'scenes', 'w12-5-rigless');
  await fs.mkdir(sceneDir, { recursive: true });
  await fs.symlink(
    path.join(REPO_ROOT, 'src'),
    path.join(tmpRoot, 'src'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const sceneFile = path.join(sceneDir, 'scene.js');
  await fs.writeFile(
    sceneFile,
    [
      "import { TextNode, VectorPath, PALETTE } from '../../src/index.js';",
      "export const id = 'w12-5-rigless';",
      'export const width = 1920;',
      'export const height = 1080;',
      'export const fps = 60;',
      'export const durationInFrames = 180;',
      'export function setup({ stage }) {',
      "  stage.add(VectorPath.rect(-280, -80, 560, 160, { id: 'card', fill: '#141418', stroke: '#27272A', strokeWidth: 2 }));",
      "  stage.add(new TextNode({ id: 'title', text: 'Khung cảnh không có nhân vật'.normalize('NFC'), x: 0, y: 0, fontSize: 40, color: PALETTE.ink }));",
      '}',
      'export function evaluate() {}',
      'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
      '',
    ].join('\n'),
    'utf8',
  );
  return sceneFile;
}

async function createIsolatedCharacterScene(tmpRoot) {
  const srcScene = path.join(REPO_ROOT, 'scenes', 'wave6-character-showcase', 'scene.js');
  const destDir = path.join(tmpRoot, 'scenes', 'wave6-character-showcase');
  await fs.mkdir(destDir, { recursive: true });
  await fs.symlink(
    path.join(REPO_ROOT, 'src'),
    path.join(tmpRoot, 'src'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const destScene = path.join(destDir, 'scene.js');
  await fs.copyFile(srcScene, destScene);
  return destScene;
}

async function measureTopbar(cdp, expectedModeCount, expectMoreVisible) {
  return cdp.evaluate((expectedCount, moreExpected) => {
    const toolbar = document.querySelector('.fm-toolbar');
    const toggle = document.getElementById('workspace-mode-toggle');
    const moreBtn = document.getElementById('mode-more-btn');
    const menu = document.getElementById('workspace-mode-more-menu');
    const buttons = Array.from(toggle?.querySelectorAll('button') || []);
    const tops = [...new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top)))];
    return {
      toolbarH: toolbar ? toolbar.getBoundingClientRect().height : 0,
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      buttonCount: buttons.length,
      expectedCount,
      modes: buttons.map((b) => b.dataset.workspaceMode),
      labels: buttons.map((b) => b.textContent?.trim().normalize('NFC') || ''),
      topsCount: tops.length,
      toggleScrollW: toggle ? toggle.scrollWidth : 0,
      toggleClientW: toggle ? toggle.clientWidth : 0,
      moreHidden: moreBtn ? moreBtn.hidden : true,
      moreExpected,
      moreText: moreBtn ? moreBtn.textContent?.replace(/\s+/g, ' ').trim().normalize('NFC') : '',
      moreHasPopup: moreBtn ? moreBtn.getAttribute('aria-haspopup') : null,
      menuCount: menu ? menu.querySelectorAll('button[role="menuitem"]').length : 0,
    };
  }, expectedModeCount, expectMoreVisible);
}

describe('W12.5: Studio UX Overhaul (8-Mode Bar, More Menu, Alt+1..8, Direct Workspaces & Character Rig UX)', () => {
  it('verifies 8-mode canonical order, responsive More ▾ ARIA menu, Alt+1..8 guards, Left Rail hub & empty-rig CTA (desktopMode: true)', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12-5-nav-'));
    const repoSampleSidecar = path.join(REPO_ROOT, 'scenes', 'wave6-character-showcase', 'scene.motion.json');
    const sampleSidecarExisted = await fs.stat(repoSampleSidecar).then(() => true, () => false);
    const sceneFile = await createIsolatedRiglessScene(tmpRoot);
    const srv = await startStudioServer(sceneFile, {
      port: 0,
      host: '127.0.0.1',
      desktopMode: true,
      desktopToken: 'w12-5-desktop-token-1234',
      agentToken: 'w12-5-agent-token-1234',
      projectsRoot: path.join(tmpRoot, 'projects'),
      packagesRoot: path.join(tmpRoot, 'packages'),
      userLibraryRoot: path.join(tmpRoot, 'user-lib'),
      sessionRegistryPath: path.join(tmpRoot, 'sessions.json'),
    });

    const consoleErrors = [];
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Runtime.enable');
        cdp.on?.('Runtime.exceptionThrown', (ev) => {
          consoleErrors.push(ev.exceptionDetails?.text || 'exception');
        });

        await cdp.setViewport(1440, 900);
        await cdp.navigate(srv.url);
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmReady === 'true'
          && Boolean(document.getElementById('workspace-mode-toggle'))
        )), 20000);

        // 1. Verify legacy DOM IDs remain intact & canonical VI/EN 8-mode order
        const legacyIds = await cdp.evaluate(() => ({
          home: Boolean(document.getElementById('mode-home-btn')),
          stage: Boolean(document.getElementById('mode-stage-btn')),
          board: Boolean(document.getElementById('mode-board-btn')),
          preview: Boolean(document.getElementById('mode-preview-btn')),
          sequence: Boolean(document.getElementById('mode-sequence-btn')),
          character: Boolean(document.getElementById('mode-character-btn')),
          camera: Boolean(document.getElementById('mode-camera-btn')),
          render: Boolean(document.getElementById('mode-render-btn')),
        }));
        assert.deepEqual(
          legacyIds,
          { home: true, stage: true, board: true, preview: true, sequence: true, character: true, camera: true, render: true },
        );

        // 2. Desktop viewports (> 1180px): all 8 tabs visible, single-line, toolbarH <= 56, zero overflow
        for (const [w, h] of [[1440, 900], [1280, 720], [1181, 720]]) {
          await cdp.setViewport(w, h);
          await sleep(140);

          for (const locale of ['vi', 'en']) {
            await setStudioLocale(cdp, locale);
            const m = await measureTopbar(cdp, 8, false);
            assert.equal(m.buttonCount, 8, `${w}x${h} ${locale}: expected 8 mode buttons, got ${m.buttonCount}`);
            assert.deepEqual(m.modes, EXPECTED_MODES, `${w}x${h} ${locale}: unexpected mode order`);
            assert.deepEqual(
              m.labels,
              locale === 'vi' ? EXPECTED_LABELS_VI : EXPECTED_LABELS_EN,
              `${w}x${h} ${locale}: unexpected mode labels`,
            );
            assert.equal(m.topsCount, 1, `${w}x${h} ${locale}: mode buttons wrapped across ${m.topsCount} rows`);
            assert.ok(m.toolbarH > 0 && m.toolbarH <= 56, `${w}x${h} ${locale}: toolbarH ${m.toolbarH} > 56`);
            assert.ok(m.toggleScrollW <= m.toggleClientW + 1, `${w}x${h} ${locale}: toggle horizontal overflow`);
            assert.ok(m.docScrollW <= m.docClientW + 1, `${w}x${h} ${locale}: document horizontal overflow (${m.docScrollW} > ${m.docClientW})`);
            assert.equal(m.moreHidden, true, `${w}x${h} ${locale}: #mode-more-btn must stay hidden above 1180px`);
            if (locale === 'en') {
              assert.equal(m.labels[2], 'Board', `${w}x${h} EN: board label must remain exactly 'Board'`);
            }
          }
        }

        // 3. Compact viewports (<= 1180px): 4 core tabs + More ▾ menu (aria-haspopup="menu")
        for (const [w, h] of [[1180, 720], [800, 600]]) {
          await cdp.setViewport(w, h);
          await sleep(160);

          for (const locale of ['vi', 'en']) {
            await setStudioLocale(cdp, locale);
            const m = await measureTopbar(cdp, 4, true);
            assert.equal(m.buttonCount, 4, `${w}x${h} ${locale}: expected 4 core mode buttons, got ${m.buttonCount}`);
            assert.deepEqual(m.modes, EXPECTED_CORE_MODES, `${w}x${h} ${locale}: unexpected core mode order`);
            assert.equal(m.topsCount, 1, `${w}x${h} ${locale}: core mode buttons wrapped`);
            assert.ok(m.toolbarH > 0 && m.toolbarH <= 56, `${w}x${h} ${locale}: toolbarH ${m.toolbarH} > 56`);
            assert.ok(m.docScrollW <= m.docClientW + 1, `${w}x${h} ${locale}: document overflow (${m.docScrollW} > ${m.docClientW})`);
            assert.equal(m.moreHidden, false, `${w}x${h} ${locale}: #mode-more-btn must be visible`);
            assert.equal(m.moreHasPopup, 'menu', `${w}x${h} ${locale}: #mode-more-btn missing aria-haspopup="menu"`);
            assert.match(
              m.moreText,
              locale === 'vi' ? /^Thêm.*▾$/ : /^More.*▾$/,
              `${w}x${h} ${locale}: unexpected More button text "${m.moreText}"`,
            );
            assert.equal(m.menuCount, 4, `${w}x${h} ${locale}: More menu must contain 4 secondary items`);
          }
        }

        // 4. Test More ▾ menu keyboard navigation (ArrowDown, ArrowUp, Home, End, Escape) + active dot
        await setStudioLocale(cdp, 'en');
        await cdp.evaluate(() => {
          document.getElementById('mode-stage-btn')?.click();
        });
        await sleep(80);
        await cdp.evaluate(() => {
          const btn = document.getElementById('mode-more-btn');
          btn.focus();
          btn.click();
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('workspace-mode-more-menu').hidden), 4000);
        const menuNav = await cdp.evaluate(() => {
          const menu = document.getElementById('workspace-mode-more-menu');
          const focusedMode = () => document.activeElement?.dataset?.workspaceMode || null;
          const sendKey = (key) => {
            menu.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            return focusedMode();
          };
          const initial = focusedMode();
          const afterDown = sendKey('ArrowDown');
          const afterEnd = sendKey('End');
          const wrapDown = sendKey('ArrowDown');
          const wrapUp = sendKey('ArrowUp');
          const afterHome = sendKey('Home');
          sendKey('Escape');
          const closedAfterEsc = menu.hidden;
          const focusRestored = document.activeElement?.id === 'mode-more-btn';
          return { initial, afterDown, afterEnd, wrapDown, wrapUp, afterHome, closedAfterEsc, focusRestored };
        });
        assert.deepEqual(menuNav, {
          initial: EXPECTED_SECONDARY_MODES[0],
          afterDown: EXPECTED_SECONDARY_MODES[1],
          afterEnd: EXPECTED_SECONDARY_MODES[3],
          wrapDown: EXPECTED_SECONDARY_MODES[0],
          wrapUp: EXPECTED_SECONDARY_MODES[3],
          afterHome: EXPECTED_SECONDARY_MODES[0],
          closedAfterEsc: true,
          focusRestored: true,
        }, `More menu keyboard nav mismatch: ${JSON.stringify(menuNav)}`);

        // Activate secondary mode via More menu and verify active amber dot (.is-active) on #mode-more-btn
        await cdp.evaluate(() => {
          document.getElementById('mode-more-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('workspace-mode-more-menu').hidden), 4000);
        await cdp.evaluate(() => {
          document.querySelector('#workspace-mode-more-menu [data-workspace-mode="character"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'character'
          && document.getElementById('mode-more-btn')?.classList.contains('is-active')
          && document.getElementById('workspace-mode-more-menu')?.hidden === true
        )), 5000);

        // 5. Return to 1440x900 VI and exercise conflict-free Alt+1..8 shortcuts + input/select/IME guards
        await cdp.setViewport(1440, 900);
        await setStudioLocale(cdp, 'vi');
        await sleep(140);

        for (let i = 0; i < EXPECTED_MODES.length; i += 1) {
          const digit = String(i + 1);
          const expectedMode = EXPECTED_MODES[i];
          await cdp.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          });
          await dispatchShortcut(cdp, {
            key: digit,
            code: `Digit${digit}`,
            windowsVirtualKeyCode: 0x30 + Number(digit),
            modifiers: 1, // Alt
          });
          await waitUntil(
            () => cdp.evaluate((m) => document.documentElement.dataset.fmWorkspaceMode === m, expectedMode),
            5000,
          );
        }

        // Switch back to Stage before verifying Alt+2 guards
        await dispatchShortcut(cdp, { key: '4', code: 'Digit4', windowsVirtualKeyCode: 0x34, modifiers: 1 });
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'stage'), 5000);

        const alt2Blocked = await cdp.evaluate(() => {
          const fireAlt2 = (target, extra = {}) => {
            target.dispatchEvent(new KeyboardEvent('keydown', {
              key: '2',
              code: 'Digit2',
              altKey: true,
              bubbles: true,
              cancelable: true,
              ...extra,
            }));
            return document.documentElement.dataset.fmWorkspaceMode;
          };

          const inp = document.createElement('input');
          const ta = document.createElement('textarea');
          const sel = document.createElement('select');
          const holder = document.createElement('div');
          holder.append(inp, ta, sel);
          document.body.appendChild(holder);
          try {
            inp.focus();
            const inInput = fireAlt2(inp);
            ta.focus();
            const inTextarea = fireAlt2(ta);
            sel.focus();
            const inSelect = fireAlt2(sel);
            sel.blur();
            const inIme = fireAlt2(document.body, { isComposing: true });
            return { inInput, inTextarea, inSelect, inIme };
          } finally {
            holder.remove();
          }
        });
        assert.deepEqual(
          alt2Blocked,
          { inInput: 'stage', inTextarea: 'stage', inSelect: 'stage', inIme: 'stage' },
          `Alt+2 must be blocked in editable fields and IME composition: ${JSON.stringify(alt2Blocked)}`,
        );

        // 6. Exercise all 4 Left Utility Rail quick-access hub buttons + focus restoration
        const railTargets = [
          { btnId: 'rail-assets-v2-btn', backdropId: 'w12-asset-manager-backdrop', closeId: 'w12-assets-close-btn' },
          { btnId: 'rail-components-btn', backdropId: 'w12-comp-lib-backdrop', closeId: 'w12-comp-close-btn' },
          { btnId: 'rail-design-system-btn', backdropId: 'w12-ds-backdrop', closeId: 'w12-ds-close-btn' },
          { btnId: 'rail-layouts-btn', backdropId: 'w12-workspace-layout-backdrop', closeId: 'w12-ws-close-btn' },
        ];
        for (const rt of railTargets) {
          await cdp.evaluate((id) => {
            const btn = document.getElementById(id);
            if (!btn) throw new Error(`Missing rail button #${id}`);
            btn.focus();
            btn.click();
          }, rt.btnId);
          await waitUntil(() => cdp.evaluate((bid) => {
            const el = document.getElementById(bid);
            return Boolean(el && !el.hidden);
          }, rt.backdropId), 8000);
          await cdp.evaluate((cid) => {
            const btn = document.getElementById(cid);
            if (!btn) throw new Error(`Missing close button #${cid}`);
            btn.click();
          }, rt.closeId);
          await waitUntil(() => cdp.evaluate((bid, btnId) => (
            document.getElementById(bid)?.hidden === true
            && document.activeElement?.id === btnId
          ), rt.backdropId, rt.btnId), 5000);
        }

        // 7. Empty-Rig CTA on rigless scene -> click Open Character Sample Scene -> stays in character mode
        await dispatchShortcut(cdp, { key: '5', code: 'Digit5', windowsVirtualKeyCode: 0x35, modifiers: 1 });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'character'
          && Boolean(document.getElementById('w12-motion-open-sample-btn'))
          && Boolean(document.getElementById('w12-motion-new-scene-btn'))
        )), 8000);

        await cdp.evaluate(() => {
          document.getElementById('w12-motion-open-sample-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'character'
          && !document.getElementById('w12-motion-empty-rig-card')
          && (document.getElementById('w12-motion-rig-select')?.options?.length || 0) >= 1
        )), 90000).catch(async (err) => {
          const diag = await cdp.evaluate(() => ({
            fmReady: document.documentElement.dataset.fmReady,
            mode: document.documentElement.dataset.fmWorkspaceMode,
            empty: Boolean(document.getElementById('w12-motion-empty-rig-card')),
            opts: Array.from(document.getElementById('w12-motion-rig-select')?.options || []).map((o) => o.value),
            title: document.getElementById('scene-title')?.textContent,
            status: document.getElementById('status-banner')?.textContent,
            docImages: document.images.length,
            incompleteImgs: Array.from(document.images).filter((i) => !i.complete).map((i) => i.src).slice(0, 10),
          })).catch(() => null);
          throw new Error(`${err.message} | diag=${JSON.stringify(diag)}`);
        });

        // Confirm repo sample scene was not mutated
        if (!sampleSidecarExisted) {
          const existsAfter = await fs.stat(repoSampleSidecar).then(() => true, () => false);
          assert.equal(existsAfter, false, 'Empty-rig CTA preview must not create scene.motion.json in repo scenes/');
        }
      });

      assert.deepEqual(consoleErrors, [], `Console exceptions: ${consoleErrors.join('; ')}`);
    } finally {
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });

  it('exercises 4 direct non-blocking workspaces, Character degree (°) round-trip, 10 VI/EN joint labels, 800×600 zoom=1 & screenshot refresh (standard mode)', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12-5-ws-'));
    const sceneFile = await createIsolatedCharacterScene(tmpRoot);
    const motionSidecarPath = path.join(path.dirname(sceneFile), 'scene.motion.json');
    const srv = await startStudioServer(sceneFile, {
      port: 0,
      host: '127.0.0.1',
      watch: true,
      desktopMode: false,
      projectsRoot: path.join(tmpRoot, 'projects'),
      packagesRoot: path.join(tmpRoot, 'packages'),
      userLibraryRoot: path.join(tmpRoot, 'user-lib'),
      sessionRegistryPath: path.join(tmpRoot, 'sessions.json'),
    });

    const consoleErrors = [];
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Runtime.enable');
        cdp.on?.('Runtime.exceptionThrown', (ev) => {
          consoleErrors.push(ev.exceptionDetails?.text || 'exception');
        });

        await cdp.setViewport(1440, 900);
        await cdp.navigate(srv.url);
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmReady === 'true'
          && Boolean(document.getElementById('w12-mode-dock'))
        )), 90000);
        await setStudioLocale(cdp, 'vi');

        // 1. Character split-workspace on wave6-character-showcase (isolated copy)
        await cdp.evaluate(() => {
          document.getElementById('mode-character-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => {
          const modal = document.getElementById('w12-motion-modal');
          const dock = document.getElementById('w12-mode-dock');
          const ov = document.getElementById('w12-motion-rig-overlay');
          return Boolean(
            document.documentElement.dataset.fmWorkspaceMode === 'character'
            && modal?.classList.contains('is-docked')
            && dock?.contains(modal)
            && ov && !ov.hasAttribute('hidden')
          );
        }), 10000);
        await sleep(220);

        const charDockState = await cdp.evaluate(() => {
          const modal = document.getElementById('w12-motion-modal');
          const backdrop = document.getElementById('w12-motion-backdrop');
          const zoomText = document.getElementById('w12-zoom-readout')?.textContent || '100%';
          const zoomPct = Number.parseFloat(zoomText);
          const badge = document.querySelector('.fm-w12-motion-rig-bar .fm-w12-motion-badge');
          const badgeText = badge?.childNodes?.[0]?.textContent?.trim().normalize('NFC') || '';
          const jointTexts = Array.from(document.querySelectorAll('.fm-w12-motion-slider-head label'))
            .map((l) => l.textContent?.trim().normalize('NFC') || '');
          return {
            role: modal?.getAttribute('role'),
            ariaModal: modal?.getAttribute('aria-modal'),
            backdropHidden: Boolean(backdrop?.hidden),
            zoomPct,
            badgeText,
            jointTexts,
          };
        });
        assert.equal(charDockState.role, 'region');
        assert.equal(charDockState.ariaModal, 'false');
        assert.equal(charDockState.backdropHidden, true);
        assert.ok(charDockState.zoomPct > 110, `Expected Character auto-frame zoom > 110% at 1440x900, got ${charDockState.zoomPct}%`);
        assert.equal(charDockState.badgeText, 'Chưa chỉnh sửa riêng'.normalize('NFC'));
        assert.deepEqual(charDockState.jointTexts, EXPECTED_JOINTS_VI, 'VI joint labels mismatch');

        // Verify live Space & Ctrl+K shortcuts remain active while docked
        await cdp.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
        const playBefore = await cdp.evaluate(() => document.getElementById('play-btn')?.getAttribute('aria-pressed'));
        await dispatchShortcut(cdp, { key: ' ', code: 'Space', windowsVirtualKeyCode: 0x20 });
        await waitUntil(async () => (
          (await cdp.evaluate(() => document.getElementById('play-btn')?.getAttribute('aria-pressed'))) !== playBefore
        ), 3000);
        await dispatchShortcut(cdp, { key: ' ', code: 'Space', windowsVirtualKeyCode: 0x20 });
        await waitUntil(async () => (
          (await cdp.evaluate(() => document.getElementById('play-btn')?.getAttribute('aria-pressed'))) === playBefore
        ), 3000);

        await dispatchShortcut(cdp, { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 0x4b, modifiers: 2 }); // Ctrl+K
        await waitUntil(() => cdp.evaluate(() => {
          const pal = document.getElementById('command-palette-overlay');
          return Boolean(pal && !pal.hidden);
        }), 3000);
        await dispatchShortcut(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 0x1b });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('command-palette-overlay')?.hidden === true), 3000);

        // Verify EN joint labels + EN default status badge
        await setStudioLocale(cdp, 'en');
        await sleep(120);
        const charEnLabels = await cdp.evaluate(() => ({
          badgeText: document.querySelector('.fm-w12-motion-rig-bar .fm-w12-motion-badge')?.childNodes?.[0]?.textContent?.trim() || '',
          jointTexts: Array.from(document.querySelectorAll('.fm-w12-motion-slider-head label'))
            .map((l) => l.textContent?.trim() || ''),
        }));
        assert.equal(charEnLabels.badgeText, 'No custom overrides');
        assert.deepEqual(charEnLabels.jointTexts, EXPECTED_JOINTS_EN, 'EN joint labels mismatch');

        // Verify degree (°) input round-trip: shoulderR = 90° -> ~1.5708 rad in <stem>.motion.json
        await cdp.evaluate(() => {
          const inp = document.getElementById('w12-motion-bone-deg-shoulderR');
          if (!inp) throw new Error('Missing #w12-motion-bone-deg-shoulderR');
          inp.value = '90';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitUntil(async () => {
          try {
            const raw = await fs.readFile(motionSidecarPath, 'utf8');
            const doc = JSON.parse(raw);
            return doc?.enabled === true && doc;
          } catch {
            return null;
          }
        }, 8000);

        const savedMotion = JSON.parse(await fs.readFile(motionSidecarPath, 'utf8'));
        const savedRig = savedMotion.characters?.[0];
        assert.ok(savedRig, 'Expected saved character entry in scene.motion.json');
        assert.ok(
          Math.abs(Number(savedRig.basePose?.shoulderR) - Math.PI / 2) < 0.01,
          `Expected shoulderR ≈ 1.5708 rad, got ${savedRig.basePose?.shoulderR}`,
        );

        // Degree (°) edge cases: negative decimal (-30.5°), clamp (999°), empty/NaN recovery ('' / 'abc')
        const prevSeqBeforeDeg = Number(savedMotion.seq || 0);
        await cdp.evaluate(() => {
          const inp = document.getElementById('w12-motion-bone-deg-shoulderR');
          inp.value = '-30.5';
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitUntil(async () => {
          try {
            const d = JSON.parse(await fs.readFile(motionSidecarPath, 'utf8'));
            return Number(d.seq || 0) > prevSeqBeforeDeg && d;
          } catch {
            return null;
          }
        }, 6000);
        const degNegDoc = JSON.parse(await fs.readFile(motionSidecarPath, 'utf8'));
        assert.ok(
          Math.abs(Number(degNegDoc.characters?.[0]?.basePose?.shoulderR) - (-30.5 * Math.PI) / 180) < 0.01,
          `Expected shoulderR ≈ -0.5323 rad for -30.5°, got ${degNegDoc.characters?.[0]?.basePose?.shoulderR}`,
        );
        const degEdge = await cdp.evaluate(() => {
          const inp = document.getElementById('w12-motion-bone-deg-shoulderR');
          inp.value = '999';
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          const afterClamp = Number(inp.value);
          inp.value = '';
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          const afterEmpty = Number(inp.value);
          inp.value = 'abc';
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          const afterNaN = Number(inp.value);
          return { afterClamp, afterEmpty, afterNaN };
        });
        assert.ok(Number.isFinite(degEdge.afterClamp) && degEdge.afterClamp > 90 && degEdge.afterClamp <= 180, `Expected 999° clamped to <= 180°, got ${degEdge.afterClamp}`);
        assert.equal(degEdge.afterEmpty, degEdge.afterClamp, 'Empty degree input must recover last valid value');
        assert.equal(degEdge.afterNaN, degEdge.afterClamp, 'Non-numeric degree input must recover last valid value');

        // #1 Escape precedence: topmost Command Palette closes first without cancelling docked inline confirm,
        // and cancelling docked inline confirm does NOT double-dismiss Stage curve popover!
        await cdp.evaluate(() => {
          document.getElementById('curve-editor-btn')?.click();
          document.getElementById('w12-motion-reset-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          Boolean(document.getElementById('w12-motion-reset-confirm-btn'))
          && document.getElementById('curve-editor-popover')?.hidden === false
        )), 4000);
        await dispatchShortcut(cdp, { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 0x4b, modifiers: 2 });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('command-palette-overlay')?.hidden), 3000);
        await dispatchShortcut(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 0x1b });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('command-palette-overlay')?.hidden === true), 3000);
        const escAfterPalette = await cdp.evaluate(() => ({
          confirmStillOpen: Boolean(document.getElementById('w12-motion-reset-confirm-btn')),
          curveStillOpen: document.getElementById('curve-editor-popover')?.hidden === false,
        }));
        assert.equal(escAfterPalette.confirmStillOpen, true, 'Escape closing Command Palette must NOT cancel underlying docked inline confirm');
        assert.equal(escAfterPalette.curveStillOpen, true, 'Escape closing Command Palette must NOT dismiss Stage curve popover');
        await dispatchShortcut(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 0x1b });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-motion-reset-confirm-btn')), 3000);
        assert.equal(
          await cdp.evaluate(() => document.getElementById('curve-editor-popover')?.hidden === false),
          true,
          'Escape cancelling docked inline confirm must NOT double-dismiss Stage curve popover',
        );
        await cdp.evaluate(() => document.getElementById('curve-close-btn')?.click());

        // Verify updated custom-override status badge in EN and VI
        await waitUntil(() => cdp.evaluate(() => (
          document.querySelector('.fm-w12-motion-rig-bar .fm-w12-motion-badge')?.childNodes?.[0]?.textContent?.trim()
          === 'Custom overrides active'
        )), 4000);
        await setStudioLocale(cdp, 'vi');
        await waitUntil(() => cdp.evaluate(() => (
          document.querySelector('.fm-w12-motion-rig-bar .fm-w12-motion-badge')?.childNodes?.[0]?.textContent?.trim().normalize('NFC')
          === 'Đang áp dụng bản chỉnh'.normalize('NFC')
        )), 4000);

        // Verify all 4 tabs work while docked
        for (const tabId of ['layers', 'actions', 'wave13', 'rig']) {
          await cdp.evaluate((id) => {
            document.getElementById(`w12-motion-tab-${id}`)?.click();
          }, tabId);
          await waitUntil(() => cdp.evaluate((id) => (
            document.getElementById(`w12-motion-tab-${id}`)?.getAttribute('aria-selected') === 'true'
          ), tabId), 3000);
        }

        // Exit Character back to Stage -> viewport transform & rig overlay restored cleanly
        await cdp.evaluate(() => {
          document.getElementById('mode-stage-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'stage'
          && document.getElementById('w12-motion-rig-overlay')?.hasAttribute('hidden') === true
          && document.getElementById('w12-zoom-readout')?.textContent === '100%'
        )), 5000);

        // Verify live resize down from 1440×900 (zoom > 110%) to 800×600 while in Character mode clamps zoom to 100%
        await cdp.evaluate(() => {
          document.getElementById('mode-character-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'character'
          && Number.parseFloat(document.getElementById('w12-zoom-readout')?.textContent || '0') > 110
        )), 8000);
        await cdp.setViewport(800, 600);
        await waitUntil(() => cdp.evaluate(() => (
          document.getElementById('w12-zoom-readout')?.textContent === '100%'
        )), 5000);
        await cdp.evaluate(() => {
          document.getElementById('mode-stage-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'stage'
        )), 5000);

        // 2. Character at 800×600 VI: zoom === 1, zero #stage-scale-box / #w12-viewport-zoom-bar overlap, zero overflow
        await cdp.setViewport(800, 600);
        await sleep(160);
        await cdp.evaluate(() => {
          document.getElementById('mode-more-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('workspace-mode-more-menu').hidden), 4000);
        await cdp.evaluate(() => {
          document.querySelector('#workspace-mode-more-menu [data-workspace-mode="character"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'character'
          && document.getElementById('w12-motion-modal')?.classList.contains('is-docked')
        )), 8000);
        await sleep(220);

        const compactMetrics = await cdp.evaluate(() => {
          const box = document.getElementById('stage-scale-box')?.getBoundingClientRect();
          const bar = document.getElementById('w12-viewport-zoom-bar')?.getBoundingClientRect();
          const overlaps = Boolean(
            box && bar
            && box.left < bar.right - 0.5
            && box.right > bar.left + 0.5
            && box.top < bar.bottom - 0.5
            && box.bottom > bar.top + 0.5,
          );
          return {
            zoomText: document.getElementById('w12-zoom-readout')?.textContent || '',
            docScrollW: document.documentElement.scrollWidth,
            docClientW: document.documentElement.clientWidth,
            overlaps,
            box: box ? { l: Math.round(box.left), r: Math.round(box.right), t: Math.round(box.top), b: Math.round(box.bottom) } : null,
            bar: bar ? { l: Math.round(bar.left), r: Math.round(bar.right), t: Math.round(bar.top), b: Math.round(bar.bottom) } : null,
          };
        });
        assert.equal(compactMetrics.zoomText, '100%', `Expected 800x600 Character zoom === 100%, got ${compactMetrics.zoomText}`);
        assert.ok(compactMetrics.docScrollW <= compactMetrics.docClientW + 1, `800x600 Character horizontal overflow: ${compactMetrics.docScrollW} > ${compactMetrics.docClientW}`);
        assert.equal(
          compactMetrics.overlaps,
          false,
          `800x600 #stage-scale-box overlaps #w12-viewport-zoom-bar: box=${JSON.stringify(compactMetrics.box)} bar=${JSON.stringify(compactMetrics.bar)}`,
        );

        await maybeSaveScreenshot(cdp, 'w12_5_m2_character_split_800x600_vi.png');

        for (const tabId of ['layers', 'actions', 'wave13', 'rig']) {
          await cdp.evaluate((id) => {
            document.getElementById(`w12-motion-tab-${id}`)?.click();
          }, tabId);
          await waitUntil(() => cdp.evaluate((id) => (
            document.getElementById(`w12-motion-tab-${id}`)?.getAttribute('aria-selected') === 'true'
          ), tabId), 3000);
        }

        // Verify all 10 bone keys still expose both degree input and radian slider
        const boneCount = await cdp.evaluate((keys) => (
          keys.filter((k) => Boolean(document.getElementById(`w12-motion-bone-${k}`) && document.getElementById(`w12-motion-bone-deg-${k}`))).length
        ), BONE_KEYS);
        assert.equal(boneCount, 10, 'Expected all 10 bones to expose both radian slider and degree input');

        // Verify zero duplicate DOM IDs across workspace <-> modal round-trip + resize UP re-zooms > 110%
        await cdp.setViewport(1440, 900);
        await waitUntil(() => cdp.evaluate(() => (
          Number.parseFloat(document.getElementById('w12-zoom-readout')?.textContent || '0') > 110
        )), 5000);
        const dupIdsDocked = await cdp.evaluate(() => {
          const seen = new Set();
          const dups = [];
          for (const node of document.querySelectorAll('[id]')) {
            if (seen.has(node.id)) dups.push(node.id);
            seen.add(node.id);
          }
          return dups;
        });
        assert.deepEqual(dupIdsDocked, [], `Duplicate IDs in docked Character workspace: ${dupIdsDocked.join(', ')}`);
        await cdp.evaluate(() => document.getElementById('mode-stage-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'stage'), 5000);
        await cdp.evaluate(() => document.getElementById('w12-open-motion-designer-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-motion-backdrop')?.hidden === false), 5000);
        const dupIdsModal = await cdp.evaluate(() => {
          const seen = new Set();
          const dups = [];
          for (const node of document.querySelectorAll('[id]')) {
            if (seen.has(node.id)) dups.push(node.id);
            seen.add(node.id);
          }
          return dups;
        });
        assert.deepEqual(dupIdsModal, [], `Duplicate IDs in Character modal mode: ${dupIdsModal.join(', ')}`);
        await cdp.evaluate(() => document.getElementById('w12-motion-close-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-motion-backdrop')?.hidden === true), 5000);

        // 3. Camera split-workspace at 1440×900
        await cdp.evaluate(() => {
          document.getElementById('mode-camera-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => {
          const modal = document.getElementById('w12-cam-modal');
          const dock = document.getElementById('w12-mode-dock');
          const ov = document.getElementById('w12-camera-path-overlay');
          return Boolean(
            document.documentElement.dataset.fmWorkspaceMode === 'camera'
            && modal?.classList.contains('is-docked')
            && dock?.contains(modal)
            && document.getElementById('w12-cam-backdrop')?.hidden === true
            && ov && !ov.hasAttribute('hidden')
          );
        }), 8000);

        await cdp.evaluate(() => {
          document.getElementById('mode-stage-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'stage'
          && document.getElementById('w12-camera-path-overlay')?.hasAttribute('hidden') === true
        )), 5000);

        // 4. Sequence direct workspace
        await cdp.evaluate(() => {
          document.getElementById('mode-sequence-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => {
          const ws = document.getElementById('sequence-workspace');
          return Boolean(
            document.documentElement.dataset.fmWorkspaceMode === 'sequence'
            && ws && !ws.hidden
            && ws.dataset.presentation === 'workspace'
          );
        }), 8000);
        const seqMetrics = await cdp.evaluate(() => {
          const ws = document.getElementById('sequence-workspace');
          const tb = document.querySelector('.fm-toolbar');
          const r = tb?.getBoundingClientRect();
          const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
          return {
            position: ws ? getComputedStyle(ws).position : '',
            role: ws?.getAttribute('role') || '',
            toolbarClickable: Boolean(tb && hit && tb.contains(hit)),
          };
        });
        assert.deepEqual(seqMetrics, { position: 'static', role: 'tabpanel', toolbarClickable: true });

        await dispatchShortcut(cdp, { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 0x4b, modifiers: 2 });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('command-palette-overlay')?.hidden), 3000);
        await dispatchShortcut(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 0x1b });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('command-palette-overlay')?.hidden === true), 3000);

        // 5. Render direct workspace
        await cdp.evaluate(() => {
          document.getElementById('mode-render-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => {
          const host = document.getElementById('render-workspace');
          const modal = document.getElementById('w12-render-queue-modal');
          return Boolean(
            document.documentElement.dataset.fmWorkspaceMode === 'render'
            && host && !host.hidden
            && modal?.classList.contains('is-workspace')
            && host.contains(modal)
            && document.getElementById('w12-render-queue-backdrop')?.hidden === true
          );
        }), 8000);

        for (const tabId of ['new', 'queue', 'history', 'compare']) {
          await cdp.evaluate((id) => {
            document.getElementById(`w12-rq-tab-${id}`)?.click();
          }, tabId);
          await waitUntil(() => cdp.evaluate((id) => (
            document.getElementById(`w12-rq-tab-${id}`)?.getAttribute('aria-selected') === 'true'
          ), tabId), 3000);
        }

        await dispatchShortcut(cdp, { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 0x4b, modifiers: 2 });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('command-palette-overlay')?.hidden), 3000);
        await dispatchShortcut(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 0x1b });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('command-palette-overlay')?.hidden === true), 3000);

        // Verify exiting Render workspace clears #w12-rq-body so preview/compare <img> nodes cannot leak into document.images
        await cdp.evaluate(() => {
          const body = document.getElementById('w12-rq-body');
          const img = document.createElement('img');
          img.className = 'fm-w12-rq-media-preview';
          img.src = '/api/render-queue/output?jobId=leak_check&variant=preview';
          body?.appendChild(img);
          document.getElementById('mode-stage-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'stage'
          && document.querySelectorAll('#w12-rq-body img').length === 0
        )), 5000);
      });

      assert.deepEqual(consoleErrors, [], `Console exceptions: ${consoleErrors.join('; ')}`);
    } finally {
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MANIM_TEX_SCENE = path.join(REPO_ROOT, 'scenes', 'examples', 'manim', '02-math-tex-and-matching.js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs = 8000, intervalMs = 30) {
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

function attachNetworkMonitor(cdp) {
  const failedRequests = [];
  const httpErrors = [];
  const urlsByRequestId = new Map();

  cdp.on('Network.requestWillBeSent', (params) => {
    if (params.requestId && params.request?.url) {
      urlsByRequestId.set(params.requestId, params.request.url);
    }
  });
  cdp.on('Network.loadingFailed', (params) => {
    if (params.canceled) return;
    failedRequests.push({
      url: urlsByRequestId.get(params.requestId) || params.requestId,
      errorText: params.errorText || 'loadingFailed',
    });
  });
  cdp.on('Network.responseReceived', (params) => {
    const status = params.response?.status;
    if (typeof status === 'number' && status >= 400) {
      httpErrors.push({ url: params.response.url, status });
    }
  });

  return { failedRequests, httpErrors };
}

function assertCleanPage(cdp, monitor, label) {
  const events = cdp.getConsoleEvents();
  const errors = events.filter((e) => e.kind === 'exception' || e.type === 'error');
  const warnings = events.filter((e) => e.type === 'warning');
  assert.equal(errors.length, 0, `${label}: unexpected console/page errors: ${JSON.stringify(errors)}`);
  assert.equal(warnings.length, 0, `${label}: unexpected console warnings: ${JSON.stringify(warnings)}`);
  assert.equal(monitor.failedRequests.length, 0, `${label}: failed requests: ${JSON.stringify(monitor.failedRequests)}`);
  assert.equal(monitor.httpErrors.length, 0, `${label}: HTTP >=400 responses: ${JSON.stringify(monitor.httpErrors)}`);
}

describe('W10-M2 / ADR-044 — Studio UI v7 Constitutional Hygiene & Static Routes', () => {
  it('enforces zero Math.random(), Date.now(), Georgia, external URLs, and NFC normalization across all src/studio/ui/* files', async () => {
    const uiDir = path.join(REPO_ROOT, 'src', 'studio', 'ui');
    const entries = (await fs.readdir(uiDir)).filter((f) => /\.(js|mjs|css|html)$/i.test(f)).sort();
    assert.ok(entries.includes('i18n.js'), 'Missing src/studio/ui/i18n.js');
    assert.ok(entries.includes('command-palette.js'), 'Missing src/studio/ui/command-palette.js');
    assert.ok(entries.includes('panel-registry.js'), 'Missing src/studio/ui/panel-registry.js');

    for (const file of entries) {
      const text = await fs.readFile(path.join(uiDir, file), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(text), false, `${file} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(text), false, `${file} must not use Date.now()`);
      assert.equal(/\bGeorgia\b/i.test(text), false, `${file} must not reference Georgia`);
      assert.equal(/https?:\/\//i.test(text), false, `${file} must not contain external http(s) URLs`);
      assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(/.test(text), false, `${file} must not use unsafe DOM sinks`);
      assert.equal(text.normalize('NFC'), text, `${file} must be strictly NFC-normalized`);
    }
  });

  it('serves /, /index.html, /i18n.js, /command-palette.js, and /panel-registry.js with nosniff and no-store headers', async () => {
    const tmpLib = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w10m2-lib-'));
    let studio = null;
    try {
      studio = await startStudioServer(MANIM_TEX_SCENE, {
        port: 0,
        watch: false,
        userLibraryRoot: tmpLib,
        sessionRegistryPath: path.join(tmpLib, 'sessions.json'),
      });
      for (const htmlRoute of ['/', '/index.html']) {
        const res = await fetch(`${studio.url}${htmlRoute}`);
        assert.equal(res.status, 200, `Expected HTTP 200 for ${htmlRoute}`);
        assert.match(res.headers.get('content-type') || '', /text\/html/);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      }
      for (const route of ['/i18n.js', '/command-palette.js', '/panel-registry.js']) {
        const res = await fetch(`${studio.url}${route}`);
        assert.equal(res.status, 200, `Expected HTTP 200 for ${route}`);
        assert.match(res.headers.get('content-type') || '', /application\/javascript/);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      }
    } finally {
      if (studio) await studio.close();
      await fs.rm(tmpLib, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });
});

describe('W10-M2 / ADR-044 — Studio UI v7 5-Zone Workspace in Headless Chrome CDP', () => {
  it('verifies responsive 1440x900 / 1280x720 / 800x600 layouts, VI<->EN i18n, Ctrl+K Command Palette, shortcuts, splitter, tabs & live collab presence', async () => {
    const tmpLib = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w10m2-lib-'));
    let studio = null;
    try {
      studio = await startStudioServer(MANIM_TEX_SCENE, {
        port: 0,
        watch: false,
        userLibraryRoot: tmpLib,
        sessionRegistryPath: path.join(tmpLib, 'sessions.json'),
      });
      const meta = await (await fetch(`${studio.url}/api/scene`)).json();

      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        const monitor = attachNetworkMonitor(cdp);
        await cdp.navigate(studio.url);

        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        // 1. Default Vietnamese (NFC) UI + 1440x900 layout check
        const layout1440 = await cdp.evaluate(() => {
          const stageRect = document.getElementById('fm-stage').getBoundingClientRect();
          const toolbarRect = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const transportRect = document.getElementById('stage-transport-bar').getBoundingClientRect();
          const rightDockRect = document.getElementById('inspector-panel').getBoundingClientRect();
          return {
            lang: document.documentElement.lang,
            locale: document.documentElement.dataset.fmLocale,
            langBtn: document.getElementById('lang-toggle-btn')?.textContent?.trim(),
            playText: document.getElementById('play-btn')?.textContent?.trim(),
            cmdText: document.getElementById('cmd-palette-btn')?.innerText?.trim(),
            gizmoHint: document.getElementById('gizmo-readout')?.textContent?.trim(),
            railLabelsHidden: Array.from(document.querySelectorAll('#left-rail .fm-rail-label'))
              .every((el) => getComputedStyle(el).display === 'none'),
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            stageW: stageRect.width,
            stageH: stageRect.height,
            toolbarH: toolbarRect.height,
            transportH: transportRect.height,
            rightDockW: rightDockRect.width,
            bodyText: (document.body.innerText || ''),
          };
        });

        assert.equal(layout1440.lang, 'vi');
        assert.equal(layout1440.locale, 'vi');
        assert.equal(layout1440.langBtn, 'VI');
        assert.equal(layout1440.playText, 'Phát');
        assert.equal(layout1440.gizmoHint, 'Nhấn vào đối tượng hoặc điểm dừng camera');
        assert.equal(layout1440.railLabelsHidden, true, '44px vertical icon rail must hide text labels instead of truncating with ellipsis');
        assert.equal(layout1440.bodyText.normalize('NFC'), layout1440.bodyText, 'Rendered UI text must be NFC');
        assert.ok(layout1440.scrollW <= layout1440.innerW + 1, `Horizontal overflow at 1440x900: ${layout1440.scrollW} > ${layout1440.innerW}`);
        assert.ok(layout1440.stageW > 600 && layout1440.stageH > 320);
        assert.ok(layout1440.toolbarH <= 56, `Top bar should stay compact single-row at 1440x900, got ${layout1440.toolbarH}px`);
        assert.ok(layout1440.transportH <= 46, `Transport strip should stay single-row at 1440x900, got ${layout1440.transportH}px`);
        assert.ok(Math.abs(layout1440.rightDockW - 304) <= 2);

        // 2. 1280x720 responsive check (single-row top bar + single-row transport strip + zero overflow)
        await cdp.setViewport(1280, 720);
        await sleep(80);
        const layout1280 = await cdp.evaluate(() => {
          const stageRect = document.getElementById('fm-stage').getBoundingClientRect();
          const toolbarRect = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const transportRect = document.getElementById('stage-transport-bar').getBoundingClientRect();
          const playRect = document.getElementById('play-btn').getBoundingClientRect();
          const dopeRect = document.getElementById('dope-sheet-toggle-btn').getBoundingClientRect();
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            stageW: stageRect.width,
            stageH: stageRect.height,
            toolbarH: toolbarRect.height,
            transportH: transportRect.height,
            sameTransportRow: Math.abs(playRect.top - dopeRect.top) <= 6,
            dopeRight: dopeRect.right,
            transportRight: transportRect.right,
          };
        });
        assert.ok(layout1280.scrollW <= layout1280.innerW + 1, `Horizontal overflow at 1280x720: ${layout1280.scrollW}`);
        assert.ok(layout1280.stageW > 450 && layout1280.stageH > 250);
        assert.ok(layout1280.toolbarH <= 56, `Top bar wrapped at 1280x720: ${layout1280.toolbarH}px`);
        assert.equal(layout1280.sameTransportRow, true, 'Stage transport bar should fit on 1 row at 1280x720');
        assert.ok(layout1280.dopeRight <= layout1280.transportRight + 1, 'DopeSheet toggle clipped inside transport strip');

        // 3. Ctrl+K Command Palette (Vietnamese diacritic-insensitive search, Arrow navigation, Enter execution, Escape close)
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
        });
        const palVi = await cdp.evaluate(() => {
          const dlg = document.getElementById('command-palette-dialog');
          const inp = document.getElementById('command-palette-input');
          inp.value = 'luoi';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const opts = Array.from(document.querySelectorAll('#command-palette-list .fm-palette-item'))
            .map((el) => ({ id: el.dataset.commandId, text: el.textContent }));
          return {
            open: !document.getElementById('command-palette-overlay').hidden,
            role: dlg?.getAttribute('role'),
            modal: dlg?.getAttribute('aria-modal'),
            focused: document.activeElement === inp,
            opts,
          };
        });
        assert.equal(palVi.open, true);
        assert.equal(palVi.role, 'dialog');
        assert.equal(palVi.modal, 'true');
        assert.equal(palVi.focused, true);
        assert.ok(palVi.opts.some((o) => o.id === 'toggle-safe-grid'), `Expected "luoi" to match toggle-safe-grid, got ${JSON.stringify(palVi.opts)}`);

        // ArrowDown + ArrowUp + Enter executes safe-grid toggle & closes palette
        const gridAfterEnter = await cdp.evaluate(() => {
          const dlg = document.getElementById('command-palette-dialog');
          dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
          dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
          dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          return {
            closed: document.getElementById('command-palette-overlay').hidden,
            safeGridPressed: document.getElementById('safe-grid-btn').getAttribute('aria-pressed'),
          };
        });
        assert.equal(gridAfterEnter.closed, true);
        assert.equal(gridAfterEnter.safeGridPressed, 'true');
        // Toggle safe-grid off via 'g' shortcut
        await cdp.evaluate(() => {
          document.body.focus();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        });
        assert.equal(await cdp.evaluate(() => document.getElementById('safe-grid-btn').getAttribute('aria-pressed')), 'false');

        // Reopen with Ctrl+K and close with Escape even if dispatched on window
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
        });
        assert.equal(await cdp.evaluate(() => document.getElementById('command-palette-overlay').hidden), false);
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        assert.equal(await cdp.evaluate(() => document.getElementById('command-palette-overlay').hidden), true);

        // Verify i18n error guard, single-pass placeholder substitution, fuzzy tightness, and StudioPanelRegistry contract
        const modUnit = await cdp.evaluate(async () => {
          const i18n = await import('/i18n.js');
          const pal = await import('/command-palette.js');
          const regMod = await import('/panel-registry.js');
          let invalidThrew = false;
          try {
            i18n.setLocale('fr');
          } catch (err) {
            invalidThrew = err instanceof RangeError;
          }
          // L-3: single-pass substitution must not re-expand "{b}" injected via var a
          const singlePass = i18n.tIn('en', 'cmd.switchScene', { name: '{b}', b: 'BOOM' });
          // L-4: tight fuzzy matching — "xuat" must NOT match "Switch to scene: proxy-demo"
          const xuatFalsePositive = pal.scoreFuzzyMatch('xuat', 'Switch to scene: proxy-demo');
          const xuatExact = pal.scoreFuzzyMatch('xuat', 'Xuất MP4');

          // StudioPanelRegistry contract
          const reg = regMod.createStudioPanelRegistry();
          const secEl = document.createElement('div');
          const bodyEl = document.createElement('div');
          bodyEl.setAttribute('data-section-body', '');
          const togEl = document.createElement('button');
          togEl.setAttribute('data-section-toggle', 'test-sec');
          secEl.appendChild(togEl);
          secEl.appendChild(bodyEl);
          reg.register({
            id: 'test-sec',
            slot: 'inspector-section',
            order: 10,
            element: secEl,
            collapsible: true,
            defaultCollapsed: true,
            shouldExpand: (ctx) => Number(ctx?.rigCount) > 0,
          });
          let dupThrew = false;
          try {
            reg.register({ id: 'test-sec', slot: 'inspector-section', order: 20 });
          } catch {
            dupThrew = true;
          }
          reg.syncContextualVisibility({ rigCount: 0 });
          const collapsed0 = reg.isSectionCollapsed('test-sec');
          reg.toggleSection('test-sec'); // user manual override
          reg.syncContextualVisibility({ rigCount: 0 });
          const stayedExpandedAfterUserOverride = !reg.isSectionCollapsed('test-sec');
          reg.syncContextualVisibility({ rigCount: 2 });
          const autoExpandedOnRig = !reg.isSectionCollapsed('test-sec');
          reg.syncContextualVisibility({ rigCount: 0 });
          const autoCollapsedAgain = reg.isSectionCollapsed('test-sec');

          return {
            invalidThrew,
            singlePass,
            xuatFalsePositive,
            xuatExact,
            folded: pal.foldVietnamese('Đạo hàm & Lưới'),
            fuzzyScore: pal.scoreFuzzyMatch('dao ham', 'Đạo hàm tức thời'),
            dupThrew,
            collapsed0,
            stayedExpandedAfterUserOverride,
            autoExpandedOnRig,
            autoCollapsedAgain,
          };
        });
        assert.equal(modUnit.invalidThrew, true);
        assert.equal(modUnit.singlePass, 'Switch to scene: {b}');
        assert.equal(modUnit.xuatFalsePositive, 0);
        assert.ok(modUnit.xuatExact > 400);
        assert.equal(modUnit.folded, 'dao ham & luoi');
        assert.ok(modUnit.fuzzyScore > 400);
        assert.equal(modUnit.dupThrew, true);
        assert.equal(modUnit.collapsed0, true);
        assert.equal(modUnit.stayedExpandedAfterUserOverride, true);
        assert.equal(modUnit.autoExpandedOnRig, true);
        assert.equal(modUnit.autoCollapsedAgain, true);

        // [H-4] Collapsible Character Director auto-collapsed on 0-rig scene with manual toggle
        const charSecState = await cdp.evaluate(() => {
          const sec = document.getElementById('character-director-section');
          const body = document.getElementById('character-director-body');
          const pill = document.getElementById('character-rig-count-pill');
          const tog = document.getElementById('character-director-toggle-btn');
          const initialCollapsed = sec?.dataset.collapsed === 'true' && body?.hidden === true;
          const pillText = pill?.textContent?.trim() || '';
          tog?.click();
          const expandedAfterClick = sec?.dataset.collapsed === 'false' && body?.hidden === false;
          tog?.click();
          const reCollapsedAfterClick = sec?.dataset.collapsed === 'true' && body?.hidden === true;
          return { initialCollapsed, pillText, expandedAfterClick, reCollapsedAfterClick };
        });
        assert.equal(charSecState.initialCollapsed, true, 'Character Director must auto-collapse when rigCount === 0');
        assert.match(charSecState.pillText, /^0\s+rig/i);
        assert.equal(charSecState.expandedAfterClick, true, 'Manual toggle click must expand Character Director');
        assert.equal(charSecState.reCollapsedAfterClick, true, 'Second toggle click must collapse Character Director');

        // [M-7] SVG focus restore after Escape + [L-4] aria-expanded=false on empty results + [L-5] onError callback
        const palFocusCheck = await cdp.evaluate(async () => {
          const svg = document.getElementById('stage-gizmo-overlay');
          svg.setAttribute('tabindex', '0');
          svg.focus();
          const wasSvgFocused = document.activeElement === svg;
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
          const inp = document.getElementById('command-palette-input');
          inp.value = 'zzzz_no_such_command_999';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const ariaExpandedWhenEmpty = inp.getAttribute('aria-expanded');
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const restoredToSvg = document.activeElement === svg;
          svg.removeAttribute('tabindex');

          // L-5: onError receives both synchronous throw and async Promise rejection
          const { CommandPaletteController } = await import('/command-palette.js');
          let caughtMsg = '';
          const tmp = new CommandPaletteController({
            getCommands: () => [{ id: 'boom', label: 'Boom', run: () => { throw new Error('boom-err'); } }],
            onError: (_cmd, err) => { caughtMsg = err?.message || ''; },
          });
          tmp.open();
          tmp.dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          tmp.dispose();

          let caughtAsyncMsg = '';
          const tmpAsync = new CommandPaletteController({
            getCommands: () => [{ id: 'aboom', label: 'Async Boom', run: () => Promise.reject(new Error('async-boom-err')) }],
            onError: (_cmd, err) => { caughtAsyncMsg = err?.message || ''; },
          });
          tmpAsync.open();
          tmpAsync.dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await new Promise((r) => setTimeout(r, 20));
          tmpAsync.dispose();
          return { wasSvgFocused, ariaExpandedWhenEmpty, restoredToSvg, caughtMsg, caughtAsyncMsg };
        });
        assert.equal(palFocusCheck.wasSvgFocused, true);
        assert.equal(palFocusCheck.ariaExpandedWhenEmpty, 'false');
        assert.equal(palFocusCheck.restoredToSvg, true, 'Escape must restore focus to SVG element');
        assert.equal(palFocusCheck.caughtMsg, 'boom-err');
        assert.equal(palFocusCheck.caughtAsyncMsg, 'async-boom-err');

        // DopeSheet VI label width + playhead alignment + SpatialMinimap localized Hide/Show toggle check
        const viLabelCheck = await cdp.evaluate(() => {
          const labels = Array.from(document.querySelectorAll('#dope-sheet-tracks .fm-ds-label'));
          const clipped = labels
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => ({ text: el.textContent, sw: el.scrollWidth, cw: el.clientWidth }));
          const playhead = document.querySelector('#dope-sheet-tracks .fm-ds-playhead');
          const lane = document.querySelector('#dope-sheet-tracks .fm-ds-lane');
          const playheadAligned = playhead && lane
            ? Math.abs(playhead.getBoundingClientRect().left - lane.getBoundingClientRect().left) <= 1.5
            : false;
          const mmBtn = document.getElementById('spatial-minimap-toggle-btn');
          const beforeMm = mmBtn?.textContent?.trim();
          mmBtn?.click();
          const collapsedMm = mmBtn?.textContent?.trim();
          mmBtn?.click();
          const expandedMm = mmBtn?.textContent?.trim();
          return { labelCount: labels.length, clipped, playheadAligned, beforeMm, collapsedMm, expandedMm };
        });
        assert.ok(viLabelCheck.labelCount >= 3, 'Expected at least 3 DopeSheet rows');
        assert.deepEqual(viLabelCheck.clipped, [], `Expected zero clipped DopeSheet VI labels, got ${JSON.stringify(viLabelCheck.clipped)}`);
        assert.equal(viLabelCheck.playheadAligned, true, 'DopeSheet playhead at frame 0 must align with lane start');
        assert.equal(viLabelCheck.beforeMm, 'Ẩn');
        assert.equal(viLabelCheck.collapsedMm, 'Hiện');
        assert.equal(viLabelCheck.expandedMm, 'Ẩn');

        // 4. Bilingual VI <-> EN live toggle + localStorage persistence
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        const enState = await cdp.evaluate(() => ({
          lang: document.documentElement.lang,
          stored: window.localStorage.getItem('fremion.studio.locale'),
          langBtn: document.getElementById('lang-toggle-btn')?.textContent?.trim(),
          playText: document.getElementById('play-btn')?.textContent?.trim(),
          tabInspector: document.getElementById('right-tab-inspector')?.textContent?.trim(),
          tabCollab: document.getElementById('right-tab-collab')?.innerText?.trim(),
          statusText: document.getElementById('status-banner')?.textContent?.trim(),
          mmToggleText: document.getElementById('spatial-minimap-toggle-btn')?.textContent?.trim(),
        }));
        assert.equal(enState.lang, 'en');
        assert.equal(enState.stored, 'en');
        assert.equal(enState.langBtn, 'EN');
        assert.equal(enState.playText, 'Play');
        assert.equal(enState.tabInspector, 'Inspector');
        assert.ok(enState.tabCollab.includes('AI Co-Op'));
        assert.match(enState.statusText || '', /^Loaded\s+/, `Expected status banner to re-localize to EN, got "${enState.statusText}"`);
        assert.equal(enState.mmToggleText, 'Hide');

        // Reload page and confirm EN persisted in localStorage
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        const afterReloadEn = await cdp.evaluate(() => ({
          lang: document.documentElement.lang,
          playText: document.getElementById('play-btn')?.textContent?.trim(),
        }));
        assert.equal(afterReloadEn.lang, 'en');
        assert.equal(afterReloadEn.playText, 'Play');

        // Toggle back to VI
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        assert.equal(await cdp.evaluate(() => document.documentElement.lang), 'vi');

        // 5. Frame step shortcuts (ArrowRight, Shift+ArrowRight, ArrowLeft, End, Home, Space, Loop)
        const navCheck = await cdp.evaluate(() => {
          const readF = () => Number(document.getElementById('frame-scrubber').value);
          const fire = (key, opts = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opts }));
          const f0 = readF();
          fire('ArrowRight');
          const f1 = readF();
          fire('ArrowRight', { shiftKey: true });
          const f11 = readF();
          fire('ArrowLeft');
          const f10 = readF();
          fire('End');
          const fEnd = readF();
          fire('Home');
          const fHome = readF();
          document.getElementById('loop-btn').click();
          const loopPressed = document.getElementById('loop-btn').getAttribute('aria-pressed');
          // Space and G must still work while #frame-scrubber (range input) holds focus
          const scrubber = document.getElementById('frame-scrubber');
          scrubber.focus();
          scrubber.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
          const playingViaSpaceOnScrubber = document.getElementById('play-btn').getAttribute('aria-pressed');
          scrubber.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
          const pausedViaK = document.getElementById('play-btn').getAttribute('aria-pressed');
          return { f0, f1, f11, f10, fEnd, fHome, loopPressed, playingViaSpace: playingViaSpaceOnScrubber, pausedViaK };
        });
        assert.equal(navCheck.f0, 0);
        assert.equal(navCheck.f1, 1);
        assert.equal(navCheck.f11, 11);
        assert.equal(navCheck.f10, 10);
        assert.ok(navCheck.fEnd > 50);
        assert.equal(navCheck.fHome, 0);
        assert.equal(navCheck.loopPressed, 'true');
        assert.equal(navCheck.playingViaSpace, 'true');
        assert.equal(navCheck.pausedViaK, 'false');

        // [H-2] Right Dock & Curve Editor Tablist ARIA + Arrow navigation (must NOT seek playhead)
        const tabAriaCheck = await cdp.evaluate(() => {
          const readF = () => Number(document.getElementById('frame-scrubber').value);
          const fBefore = readF();
          const tabInsp = document.getElementById('right-tab-inspector');
          const tabCollab = document.getElementById('right-tab-collab');
          const tabQa = document.getElementById('right-tab-qa');
          tabInsp.focus();
          tabInsp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          const afterRightCollab = document.activeElement === tabCollab && tabCollab.getAttribute('aria-selected') === 'true' && tabCollab.tabIndex === 0 && tabInsp.tabIndex === -1;
          tabCollab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
          const afterEndQa = document.activeElement === tabQa && tabQa.getAttribute('aria-selected') === 'true';
          tabQa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
          const afterHomeInsp = document.activeElement === tabInsp && tabInsp.getAttribute('aria-selected') === 'true';
          const fAfter = readF();

          // Curve editor tablist arrow nav + [H-3] Space on checkbox #curve-overshoot must NOT toggle play
          document.getElementById('curve-editor-btn').click();
          const cBezier = document.querySelector('[data-curve-mode="cubicBezier"]');
          const cSpring = document.querySelector('[data-curve-mode="spring"]');
          cBezier.focus();
          cBezier.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          const curveMovedToSpring = document.activeElement === cSpring && cSpring.getAttribute('aria-selected') === 'true';
          const chk = document.getElementById('curve-overshoot');
          const playBefore = document.getElementById('play-btn').getAttribute('aria-pressed');
          chk.focus();
          chk.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
          const playAfter = document.getElementById('play-btn').getAttribute('aria-pressed');
          document.getElementById('curve-close-btn').click();
          return {
            hasControls: Boolean(tabInsp.getAttribute('aria-controls') && tabCollab.getAttribute('aria-controls') && tabQa.getAttribute('aria-controls')),
            panelRole: document.getElementById('right-panel-inspector')?.getAttribute('role'),
            afterRightCollab,
            afterEndQa,
            afterHomeInsp,
            playheadUnchanged: fBefore === fAfter,
            curveMovedToSpring,
            spaceOnCheckboxSafe: playBefore === playAfter,
          };
        });
        assert.equal(tabAriaCheck.hasControls, true);
        assert.equal(tabAriaCheck.panelRole, 'tabpanel');
        assert.equal(tabAriaCheck.afterRightCollab, true);
        assert.equal(tabAriaCheck.afterEndQa, true);
        assert.equal(tabAriaCheck.afterHomeInsp, true);
        assert.equal(tabAriaCheck.playheadUnchanged, true, 'ArrowRight on tablist must switch tabs instead of seeking playhead');
        assert.equal(tabAriaCheck.curveMovedToSpring, true);
        assert.equal(tabAriaCheck.spaceOnCheckboxSafe, true, 'Space on checkbox must not toggle global playback');

        // 6. Left Rail Drawer (Scenes / Outliner / Assets / Tools) & Right Dock Tabs (Inspector / AI Co-Op / QA & Export)
        const panelSwitch = await cdp.evaluate(async () => {
          document.querySelector('[data-left-tab="outliner"]').click();
          const outlinerVisible = !document.getElementById('left-drawer').hidden && !document.getElementById('left-panel-outliner').hidden;
          const outlinerCount = document.querySelectorAll('#left-outliner-list [data-outliner-node-id]').length;
          document.querySelector('[data-left-tab="assets"]').click();
          let assetCards = [];
          for (let i = 0; i < 80; i++) {
            assetCards = Array.from(document.querySelectorAll('#left-assets-list [data-asset-group]'));
            if (assetCards.length >= 6) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          const assetsVisible = !document.getElementById('left-panel-assets').hidden;
          const assetCounts = {};
          for (const el of assetCards) {
            assetCounts[el.dataset.assetGroup] = Number(el.dataset.assetCount);
          }

          document.getElementById('left-drawer-close-btn').click();
          const drawerCollapsed = document.getElementById('left-drawer').hidden;

          // [M-3] Command palette triggers reveal target tabs
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
          const inp = document.getElementById('command-palette-input');
          inp.value = '4-auditor';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('command-palette-dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          const qaTabVisible = !document.getElementById('right-panel-qa').hidden && Boolean(document.getElementById('qa-mount-qa').querySelector('#run-full-audit-btn'));
          const uniqueAuditCount = document.querySelectorAll('#run-full-audit-btn').length;

          document.getElementById('right-tab-collab').click();
          const collabVisible = !document.getElementById('right-panel-collab').hidden;
          document.getElementById('right-tab-inspector').click();
          const backToInspector = !document.getElementById('right-panel-inspector').hidden && Boolean(document.getElementById('qa-mount-inspector').querySelector('#run-full-audit-btn'));

          return { outlinerVisible, outlinerCount, assetsVisible, assetCounts, drawerCollapsed, qaTabVisible, uniqueAuditCount, collabVisible, backToInspector };
        });
        assert.equal(panelSwitch.outlinerVisible, true);
        assert.ok(panelSwitch.outlinerCount >= 1);
        assert.equal(panelSwitch.assetsVisible, true);
        // [H-5] Real non-zero workspace asset counts
        assert.ok(panelSwitch.assetCounts.fonts >= 5, `Expected fonts >= 5, got ${JSON.stringify(panelSwitch.assetCounts)}`);
        assert.ok(panelSwitch.assetCounts.foley >= 28, `Expected foley >= 28, got ${JSON.stringify(panelSwitch.assetCounts)}`);
        assert.ok(panelSwitch.assetCounts.poses >= 32, `Expected poses >= 32, got ${JSON.stringify(panelSwitch.assetCounts)}`);
        assert.ok(panelSwitch.assetCounts.actions >= 18, `Expected actions >= 18, got ${JSON.stringify(panelSwitch.assetCounts)}`);
        assert.ok(panelSwitch.assetCounts.mapsIcons >= 80, `Expected mapsIcons >= 80, got ${JSON.stringify(panelSwitch.assetCounts)}`);
        assert.ok(panelSwitch.assetCounts.templates >= 11, `Expected templates >= 11, got ${JSON.stringify(panelSwitch.assetCounts)}`);
        assert.equal(panelSwitch.drawerCollapsed, true);
        assert.equal(panelSwitch.qaTabVisible, true);
        assert.equal(panelSwitch.uniqueAuditCount, 1);
        assert.equal(panelSwitch.collabVisible, true);
        assert.equal(panelSwitch.backToInspector, true);

        // 7. Timeline resizer drag + keyboard arrow + [H-1] zero clipped scrubber at min height
        const resizerCheck = await cdp.evaluate(() => {
          const bar = document.getElementById('timeline-bar');
          const resizer = document.getElementById('timeline-resizer');
          const scrubber = document.getElementById('frame-scrubber');
          const beforeH = bar.getBoundingClientRect().height;
          const rr = resizer.getBoundingClientRect();
          resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: rr.left + 20, clientY: rr.top + 3 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rr.left + 20, clientY: rr.top - 180 }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: rr.left + 20, clientY: rr.top - 180 }));
          const afterDragH = bar.getBoundingClientRect().height;
          resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
          const afterKeyDownH = bar.getBoundingClientRect().height;
          resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
          resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
          const afterKeyUpH = bar.getBoundingClientRect().height;
          // Drag down to minimum height and confirm #frame-scrubber stays unclipped inside #timeline-bar
          const rr2 = resizer.getBoundingClientRect();
          resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: rr2.left + 20, clientY: rr2.top + 3 }));
          window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rr2.left + 20, clientY: rr2.top + 400 }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: rr2.left + 20, clientY: rr2.top + 400 }));
          const minBarRect = bar.getBoundingClientRect();
          const minScrubRect = scrubber.getBoundingClientRect();
          const minAriaVal = Number(resizer.getAttribute('aria-valuenow'));
          return {
            beforeH,
            afterDragH,
            afterKeyDownH,
            afterKeyUpH,
            minBarH: minBarRect.height,
            minBarBottom: minBarRect.bottom,
            minScrubBottom: minScrubRect.bottom,
            minScrubVisible: minScrubRect.height > 0 && minScrubRect.bottom <= minBarRect.bottom + 1,
            minAriaVal,
          };
        });
        assert.ok(resizerCheck.afterDragH > resizerCheck.beforeH + 10, `Expected timeline height to increase on upward drag: ${JSON.stringify(resizerCheck)}`);
        assert.ok(resizerCheck.afterKeyDownH < resizerCheck.afterDragH, `Expected Shift+ArrowDown to shrink timeline: ${JSON.stringify(resizerCheck)}`);
        assert.ok(resizerCheck.afterKeyUpH > resizerCheck.afterKeyDownH, `Expected Shift+ArrowUp to grow timeline: ${JSON.stringify(resizerCheck)}`);
        assert.equal(resizerCheck.minScrubVisible, true, `Scrubber clipped at min timeline height: ${JSON.stringify(resizerCheck)}`);
        assert.equal(resizerCheck.minAriaVal, Math.round(resizerCheck.minBarH));

        // 8. Live Presence Pill & AI Co-Op Dock hydrated via /api/collab/presence + SSE
        const presRes = await fetch(`${studio.url}/api/collab/presence`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': meta.csrfToken,
          },
          body: JSON.stringify({
            id: 'claude-director',
            role: 'agent',
            name: 'Claude Director',
            activeFrame: 12,
            status: 'inspecting',
          }),
        });
        assert.equal(presRes.status, 200);

        const pillState = await waitUntil(async () => {
          return cdp.evaluate(() => {
            const pill = document.getElementById('collab-presence-pill');
            const text = document.getElementById('collab-presence-text')?.textContent || '';
            if (pill?.dataset.collabState === 'agent' && text.includes('1 AI')) {
              return { collabState: pill.dataset.collabState, text, title: pill.title || '' };
            }
            return null;
          });
        }, 6000);
        assert.equal(pillState.collabState, 'agent');
        assert.equal(pillState.text, '1 AI', `Expected clean "1 AI" presence summary when humans === 0, got "${pillState.text}"`);
        assert.ok(pillState.title.includes('1 AI'), `Expected active presence tooltip, got "${pillState.title}"`);

        // 9. Responsive 800x600 layout check (zero horizontal overflow, stage visible, timeline re-clamped, gizmo-section unclipped, overlay drawer, visible status)
        await cdp.setViewport(800, 600);
        await sleep(80);
        const layout800 = await cdp.evaluate(() => {
          const stageRect = document.getElementById('fm-stage').getBoundingClientRect();
          const scrubRect = document.getElementById('frame-scrubber').getBoundingClientRect();
          const gizmoRect = document.getElementById('gizmo-section').getBoundingClientRect();
          const dockRect = document.getElementById('inspector-panel').getBoundingClientRect();
          const barRect = document.getElementById('timeline-bar').getBoundingClientRect();
          const resizer = document.getElementById('timeline-resizer');
          const statusStyle = getComputedStyle(document.getElementById('status-banner'));
          const railLabelsVisible = Array.from(document.querySelectorAll('#left-rail .fm-rail-label'))
            .every((el) => getComputedStyle(el).display !== 'none');

          // [M-6] Open left drawer at 800x600 -> must float as overlay and NOT shrink stage
          document.querySelector('[data-left-tab="scenes"]').click();
          const drawerPos = getComputedStyle(document.getElementById('left-drawer')).position;
          const stageRectWithDrawer = document.getElementById('fm-stage').getBoundingClientRect();
          document.getElementById('left-drawer-close-btn').click();

          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            stageW: stageRect.width,
            stageH: stageRect.height,
            stageRight: stageRect.right,
            stageWithDrawerW: stageRectWithDrawer.width,
            stageWithDrawerH: stageRectWithDrawer.height,
            drawerPos,
            statusVisible: statusStyle.display !== 'none',
            scrubW: scrubRect.width,
            scrubVisible: scrubRect.bottom <= barRect.bottom + 1,
            gizmoBottom: gizmoRect.bottom,
            dockBottom: dockRect.bottom,
            barH: barRect.height,
            ariaMin800: Number(resizer.getAttribute('aria-valuemin')),
            railLabelsVisible,
          };
        });
        assert.ok(layout800.scrollW <= 801, `Horizontal overflow at 800x600: ${layout800.scrollW}`);
        assert.ok(layout800.stageW > 180 && layout800.stageH > 100);
        assert.ok(layout800.stageRight <= 801);
        assert.equal(layout800.drawerPos, 'absolute', 'Left drawer must float as overlay at <= 960px');
        assert.ok(Math.abs(layout800.stageWithDrawerW - layout800.stageW) <= 2, 'Overlay drawer must not compress stage width at 800x600');
        assert.ok(Math.abs(layout800.stageWithDrawerH - layout800.stageH) <= 2, 'Overlay drawer must not compress stage height at 800x600');
        assert.equal(layout800.statusVisible, true, 'Status banner must remain visible at <= 960px');
        assert.ok(layout800.scrubW > 120);
        assert.equal(layout800.scrubVisible, true, 'Scrubber must remain unclipped at 800x600');
        assert.ok(layout800.barH <= 200, `Expected timeline re-clamped at 800x600, got ${layout800.barH}`);
        assert.equal(layout800.ariaMin800, 92, 'Expected aria-valuemin synced to 92 at <= 960px');
        assert.ok(layout800.gizmoBottom <= layout800.dockBottom + 1, `Expected #gizmo-section unclipped inside 800x600 dock (${layout800.gizmoBottom} vs ${layout800.dockBottom})`);
        assert.equal(layout800.railLabelsVisible, true, 'Horizontal rail at 800x600 should display full labels');

        // [M-2] #new-scene-slot-btn -> inline #new-scene-modal cancel/empty no-op, 403 error display, and success payload
        const createFlow = await cdp.evaluate(async () => {
          const origFetch = window.fetch.bind(window);
          const calls = [];
          window.fetch = async (url, opts) => {
            if (String(url).includes('/api/project/create')) {
              const body = JSON.parse(opts?.body || '{}');
              calls.push(body);
              if (body.name === 'bad-name') {
                return new Response(JSON.stringify({ ok: false, error: 'Invalid project name' }), {
                  status: 403,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
              return new Response(JSON.stringify({ ok: true, relPath: 'scenes/demo-new/scene.js', selected: true }), {
                status: 201,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, opts);
          };

          const trigger = document.getElementById('new-scene-slot-btn');
          const backdrop = document.getElementById('new-scene-modal-backdrop');
          const nameInp = document.getElementById('new-scene-name-input');
          const submitBtn = document.getElementById('new-scene-submit-btn');
          const cancelBtn = document.getElementById('new-scene-cancel-btn');

          // Cancel -> no fetch
          trigger.click();
          cancelBtn.click();
          await new Promise((r) => setTimeout(r, 20));
          const callsAfterCancel = calls.length;

          // Whitespace -> submit stays disabled, no fetch
          trigger.click();
          nameInp.value = '   ';
          nameInp.dispatchEvent(new Event('input', { bubbles: true }));
          const blankSubmitDisabled = submitBtn.disabled;
          submitBtn.click();
          await new Promise((r) => setTimeout(r, 20));
          const callsAfterBlank = calls.length;

          // 403 error -> localized error banner
          nameInp.value = 'bad-name';
          nameInp.dispatchEvent(new Event('input', { bubbles: true }));
          submitBtn.click();
          for (let i = 0; i < 60 && submitBtn.textContent.includes('…'); i++) await new Promise((r) => setTimeout(r, 20));
          await new Promise((r) => setTimeout(r, 30));
          const errStatus = document.getElementById('status-banner')?.textContent?.trim() || '';
          const errClass = document.getElementById('status-banner')?.classList.contains('fm-status-error');

          // Success -> localized created banner & modal closes
          nameInp.value = 'demo-new';
          nameInp.dispatchEvent(new Event('input', { bubbles: true }));
          submitBtn.click();
          for (let i = 0; i < 120; i++) {
            const txt = document.getElementById('status-banner')?.textContent || '';
            if (backdrop.hidden && txt.includes('scenes/demo-new/scene.js')) break;
            await new Promise((r) => setTimeout(r, 25));
          }
          const okStatus = document.getElementById('status-banner')?.textContent?.trim() || '';

          window.fetch = origFetch;
          return { callsAfterCancel, blankSubmitDisabled, callsAfterBlank, calls, errStatus, errClass, okStatus, modalClosed: backdrop.hidden };
        });
        assert.equal(createFlow.callsAfterCancel, 0);
        assert.equal(createFlow.blankSubmitDisabled, true);
        assert.equal(createFlow.callsAfterBlank, 0);
        assert.equal(createFlow.calls.length, 2);
        assert.deepEqual(createFlow.calls[1], { name: 'demo-new', template: 'blank', select: true });
        assert.equal(createFlow.errClass, true);
        assert.ok(createFlow.errStatus.includes('Invalid project name'), `Expected 403 error in status, got "${createFlow.errStatus}"`);
        assert.equal(createFlow.modalClosed, true);
        assert.ok(createFlow.okStatus.includes('scenes/demo-new/scene.js'), `Expected created path in status, got "${createFlow.okStatus}"`);

        assertCleanPage(cdp, monitor, 'Studio UI v7 CDP');
      }, { width: 1440, height: 900, workspacePrefix: 'fm-w10m2-' });
    } finally {
      if (studio) await studio.close();
      await fs.rm(tmpLib, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });

  it('[M-4] renders localized assetsError + Retry button surviving VI<->EN toggle and recovers on Retry', async () => {
    const tmpLib = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w10m2-lib-'));
    let studio = null;
    try {
      studio = await startStudioServer(MANIM_TEX_SCENE, {
        port: 0,
        watch: false,
        userLibraryRoot: tmpLib,
        sessionRegistryPath: path.join(tmpLib, 'sessions.json'),
      });
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        const res = await cdp.evaluate(async () => {
          const origFetch = window.fetch.bind(window);
          let failOnce = true;
          window.fetch = async (url, opts) => {
            if (String(url).includes('/api/assets') && failOnce) {
              failOnce = false;
              return new Response(JSON.stringify({ error: 'simulated' }), {
                status: 503,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, opts);
          };

          document.querySelector('[data-left-tab="assets"]').click();
          let retryBtn = null;
          for (let i = 0; i < 60; i++) {
            retryBtn = document.querySelector('#left-assets-list [data-assets-retry]');
            if (retryBtn) break;
            await new Promise((r) => setTimeout(r, 30));
          }
          const viErrText = document.getElementById('left-assets-list')?.textContent || '';
          const viRetryLabel = retryBtn?.textContent?.trim() || '';

          // Toggle to EN and verify error + Retry survive & re-localize
          document.getElementById('lang-toggle-btn').click();
          const enErrText = document.getElementById('left-assets-list')?.textContent || '';
          const enRetryBtn = document.querySelector('#left-assets-list [data-assets-retry]');
          const enRetryLabel = enRetryBtn?.textContent?.trim() || '';

          // Click Retry -> real /api/assets recovers
          enRetryBtn?.click();
          let recovered = 0;
          for (let i = 0; i < 80; i++) {
            recovered = document.querySelectorAll('#left-assets-list [data-asset-group]').length;
            if (recovered >= 6) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          window.fetch = origFetch;
          return { viErrText, viRetryLabel, enErrText, enRetryLabel, recovered };
        });

        assert.ok(res.viErrText.includes('503'), `Expected HTTP 503 error in VI, got "${res.viErrText}"`);
        assert.equal(res.viRetryLabel, 'Thử lại');
        assert.ok(res.enErrText.includes('Failed to load asset catalog'), `Expected EN localized error after toggle, got "${res.enErrText}"`);
        assert.equal(res.enRetryLabel, 'Retry');
        assert.equal(res.recovered, 6);
      }, { width: 1280, height: 720, workspacePrefix: 'fm-w10m2-err-' });
    } finally {
      if (studio) await studio.close();
      await fs.rm(tmpLib, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });
});

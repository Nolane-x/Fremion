import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { discoverFfprobeBinary } from '../src/render/ffmpeg-muxer.js';
import {
  Timeline,
  StickCharacterRig,
  SvgMobject,
  PoseActionLibrary,
  applyPosePreset,
  playCharacterAction,
} from '../src/index.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MANIM_TEX_SCENE = path.join(REPO_ROOT, 'scenes', 'examples', 'manim', '02-math-tex-and-matching.js');
const SCREENSHOT_DIR = process.env.FREMION_W10M4_SCREENSHOT_DIR || null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs = 10000, intervalMs = 30) {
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

async function capturePng(cdp, filename) {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(SCREENSHOT_DIR, filename), Buffer.from(shot.data, 'base64'));
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

describe('W10-M4 / ADR-046 — Constitutional Hygiene, Static Route & Backend Render Validation', () => {
  it('enforces zero unsafe sinks, zero nondeterminism, zero legacy serif fonts, zero external URLs, zero window.prompt, and NFC across src/studio/ui/*', async () => {
    const uiDir = path.join(REPO_ROOT, 'src', 'studio', 'ui');
    const entries = (await fs.readdir(uiDir)).filter((f) => /\.(js|mjs|css|html)$/i.test(f)).sort();
    assert.ok(entries.includes('project-hub.js'), 'Missing src/studio/ui/project-hub.js');

    const forbidden = [
      ['Math.random', /\bMath\.random\s*\(/],
      ['Date.now', /\bDate\.now\s*\(/],
      ['Georgia', /\bGeorgia\b/i],
      ['external URL', /https?:\/\//i],
      ['innerHTML/outerHTML/insertAdjacentHTML', /\.(innerHTML|outerHTML|insertAdjacentHTML)\b/],
      ['eval', /\beval\s*\(/],
      ['new Function', /\bnew\s+Function\b/],
      ['document.write', /\bdocument\.write\b/],
      ['cssText', /\.cssText\b/],
      ['setAttribute(on...)', /setAttribute\s*\(\s*['"]on/i],
      ['createContextualFragment', /createContextualFragment/],
      ['javascript:', /javascript:/i],
      ['srcdoc', /\bsrcdoc\b/i],
      ['window.prompt', /\bwindow\.prompt\b/],
    ];

    for (const file of entries) {
      const text = await fs.readFile(path.join(uiDir, file), 'utf8');
      for (const [label, re] of forbidden) {
        assert.equal(re.test(text), false, `${file} must not contain ${label}`);
      }
      assert.equal(text.normalize('NFC'), text, `${file} must be strictly NFC-normalized`);
    }
  });

  it('serves /project-hub.js with no-store and nosniff headers', async () => {
    const studio = await startStudioServer(MANIM_TEX_SCENE, { port: 0, watch: false });
    try {
      const res = await fetch(`${studio.url}/project-hub.js`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/javascript/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await studio.close();
    }
  });

  it('strictly validates section, startFrame, endFrame, width, height, fps, and unknown keys on POST /api/render', async () => {
    const studio = await startStudioServer(MANIM_TEX_SCENE, { port: 0, watch: false });
    try {
      const html = await (await fetch(`${studio.url}/`)).text();
      const csrfMatch = html.match(/<meta name="fremion-csrf-token" content="([^"]+)"/);
      assert.ok(csrfMatch, 'Missing CSRF meta tag');
      const headers = {
        'Content-Type': 'application/json',
        'X-Fremion-Token': csrfMatch[1],
      };

      const badPayloads = [
        ['unknown key', { mode: 'mp4', shellInject: 'whoami' }],
        ['invalid section on sectionless scene', { mode: 'mp4', section: 'intro' }],
        ['shell metachar section', { mode: 'mp4', section: 'intro;rm -rf /' }],
        ['flag injection section', { mode: 'mp4', section: '--out=/tmp/evil.mp4' }],
        ['startFrame > endFrame', { mode: 'mp4', startFrame: 20, endFrame: 5 }],
        ['negative startFrame', { mode: 'mp4', startFrame: -1, endFrame: 5 }],
        ['non-integer endFrame', { mode: 'mp4', startFrame: 0, endFrame: 2.5 }],
        ['section + startFrame conflict', { mode: 'mp4', section: '0', startFrame: 0 }],
        ['thumbnail + startFrame', { mode: 'thumbnail', frame: 0, startFrame: 0 }],
        ['odd width', { mode: 'mp4', width: 1281, height: 720 }],
        ['fps out of range', { mode: 'mp4', fps: 240 }],
        ['Windows reserved CON.mp4', { mode: 'mp4', outPath: 'renders/CON.mp4' }],
        ['Windows reserved nul.png', { mode: 'thumbnail', frame: 0, outPath: 'renders/nul.png' }],
      ];

      for (const [label, body] of badPayloads) {
        const res = await fetchJson(`${studio.url}/api/render`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 400, `Expected HTTP 400 for "${label}", got ${res.status}: ${res.text}`);
      }

      // POST /api/project/create must return HTTP 400 for Windows reserved names and whitespace
      for (const [label, body] of [
        ['reserved CON name', { name: 'CON', template: 'blank' }],
        ['reserved lpt1 name', { name: 'lpt1', template: 'blank' }],
        ['whitespace in name', { name: 'bad name', template: 'blank' }],
        ['reserved relPath', { name: 'okname', relPath: 'aux.js', template: 'blank' }],
        ['reserved subdir', { name: 'okname', subdir: 'CON', template: 'blank' }],
        ['whitespace in subdir', { name: 'okname', subdir: 'bad dir', template: 'blank' }],
      ]) {
        const res = await fetchJson(`${studio.url}/api/project/create`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 400, `Expected HTTP 400 for project create "${label}", got ${res.status}: ${res.text}`);
      }
    } finally {
      await studio.close();
    }
  });
});

describe('W10-M4 / ADR-046 — Project Hub, Outliner, Asset/Foley Browser & Export Center in Headless Chrome CDP', () => {
  it('verifies New Scene modal, shortcut guards, Outliner sync & memoization, Asset/Foley audition & snippet fallback, Export Center & responsive layouts', async () => {
    const tempSceneName = `w10m4-tmp-${process.pid}.js`;
    const tempSceneAbs = path.join(REPO_ROOT, 'scenes', tempSceneName);
    const tempPngName = `w10m4-export-${process.pid}.png`;
    const tempPngAbs = path.join(REPO_ROOT, 'renders', tempPngName);
    const studio = await startStudioServer(MANIM_TEX_SCENE, { port: 0, watch: false });

    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        const monitor = attachNetworkMonitor(cdp);
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        // 0. Zero duplicate DOM IDs
        const dupIds = await cdp.evaluate(() => {
          const seen = new Set();
          const dups = [];
          for (const el of document.querySelectorAll('[id]')) {
            if (seen.has(el.id)) dups.push(el.id);
            else seen.add(el.id);
          }
          return dups;
        });
        assert.deepEqual(dupIds, [], `Duplicate DOM IDs found: ${dupIds.join(', ')}`);

        // 1. Scenes Hub + New Scene Modal (5 templates, live validation, shortcut guard, Escape focus restore)
        await cdp.evaluate(() => {
          document.querySelector('[data-left-tab="scenes"]').click();
        });
        await sleep(60);

        const newSceneCheck = await cdp.evaluate(() => {
          const trigger = document.getElementById('new-scene-slot-btn');
          trigger.focus();
          trigger.click();
          const modal = document.getElementById('new-scene-modal');
          const templates = Array.from(modal.querySelectorAll('[data-template-id]')).map((el) => el.dataset.templateId);
          const inp = document.getElementById('new-scene-name-input');
          const errEl = document.getElementById('new-scene-name-error');
          const submit = document.getElementById('new-scene-submit-btn');

          const testBad = (val) => {
            inp.value = val;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            return { hidden: errEl.hidden, disabled: submit.disabled };
          };
          const badTraversal = testBad('../evil');
          const badSpace = testBad('bad name');
          const badExt = testBad('bad.txt');

          // Show clean valid state for screenshot
          inp.value = 'bai-giang-1.js';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('new-scene-title-input').value = 'Định lý Pythagoras';
          document.querySelector('[data-template-id="manim_proof"]').click();

          return {
            open: !document.getElementById('new-scene-modal-backdrop').hidden,
            role: modal.getAttribute('role'),
            ariaModal: modal.getAttribute('aria-modal'),
            templates,
            badTraversal,
            badSpace,
            badExt,
            validReady: errEl.hidden && !submit.disabled,
          };
        });

        assert.equal(newSceneCheck.open, true);
        assert.equal(newSceneCheck.role, 'dialog');
        assert.equal(newSceneCheck.ariaModal, 'true');
        assert.deepEqual(
          newSceneCheck.templates,
          ['blank', 'manim_proof', 'calculus_riemann', 'multi_camera', 'mesh_3d'],
        );
        assert.equal(newSceneCheck.badTraversal.disabled, true);
        assert.equal(newSceneCheck.badTraversal.hidden, false);
        assert.equal(newSceneCheck.badSpace.disabled, true);
        assert.equal(newSceneCheck.badExt.disabled, true);
        assert.equal(newSceneCheck.validReady, true);

        await capturePng(cdp, 'w10m4_project_hub_1440x900.png');

        // Template radiogroup arrow-key navigation + roving tabindex + IME Enter/Escape guard + Tab focus trap
        const a11yModalCheck = await cdp.evaluate(() => {
          const cards = Array.from(document.querySelectorAll('#new-scene-modal [data-template-id]'));
          cards[0].focus();
          cards[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          const afterRightId = document.querySelector('#new-scene-modal [data-template-id][aria-checked="true"]')?.dataset?.templateId;
          const afterRightTab = document.querySelector('#new-scene-modal [data-template-id][tabindex="0"]')?.dataset?.templateId;
          cards[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
          const afterEndId = document.querySelector('#new-scene-modal [data-template-id][aria-checked="true"]')?.dataset?.templateId;
          cards[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
          const afterHomeId = document.querySelector('#new-scene-modal [data-template-id][aria-checked="true"]')?.dataset?.templateId;

          // Tab trap wrap forward from last focusable -> first focusable
          const submit = document.getElementById('new-scene-submit-btn');
          submit.focus();
          submit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
          const wrappedForwardId = document.activeElement?.id || '';

          // Shift+Tab trap wrap backward from first focusable -> last focusable
          const closeBtn = document.getElementById('new-scene-close-btn');
          closeBtn.focus();
          closeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
          const wrappedBackId = document.activeElement?.id || '';

          // IME composition: Escape must NOT close modal while isComposing === true
          const nameInp = document.getElementById('new-scene-name-input');
          nameInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
          const stillOpenOnImeEsc = !document.getElementById('new-scene-modal-backdrop').hidden;

          // IME composition: Enter must be prevented while isComposing === true
          const imeEnterEv = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
          nameInp.dispatchEvent(imeEnterEv);
          const imeEnterPrevented = imeEnterEv.defaultPrevented;

          // Focus trap when focus is on document.body (outside modal DOM)
          document.activeElement?.blur?.();
          document.body.focus();
          const bodyTabEv = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
          document.dispatchEvent(bodyTabEv);
          const bodyTabTrappedInModal = document.getElementById('new-scene-modal').contains(document.activeElement);

          return { afterRightId, afterRightTab, afterEndId, afterHomeId, wrappedForwardId, wrappedBackId, stillOpenOnImeEsc, imeEnterPrevented, bodyTabTrappedInModal };
        });
        assert.equal(a11yModalCheck.afterRightId, 'manim_proof');
        assert.equal(a11yModalCheck.afterRightTab, 'manim_proof');
        assert.equal(a11yModalCheck.afterEndId, 'mesh_3d');
        assert.equal(a11yModalCheck.afterHomeId, 'blank');
        assert.equal(a11yModalCheck.wrappedForwardId, 'new-scene-close-btn');
        assert.equal(a11yModalCheck.wrappedBackId, 'new-scene-submit-btn');
        assert.equal(a11yModalCheck.stillOpenOnImeEsc, true);
        assert.equal(a11yModalCheck.imeEnterPrevented, true);
        assert.equal(a11yModalCheck.bodyTabTrappedInModal, true, 'Tab from document.body must be trapped inside open modal');

        // Global shortcuts MUST be blocked while #new-scene-modal is open
        const blockedInNewScene = await cdp.evaluate(() => {
          const frameBefore = document.getElementById('scrubber-counter').textContent;
          const gridBefore = document.getElementById('safe-grid-btn').getAttribute('aria-pressed');
          const qaBefore = document.getElementById('qa-overlay-btn').getAttribute('aria-pressed');
          const target = document.getElementById('new-scene-submit-btn');
          for (const k of [' ', 'j', 'k', 'l', 'g', 'q', 'p', 'ArrowRight']) {
            target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
          }
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
          const paletteHidden = document.getElementById('command-palette-overlay').hidden;
          const frameAfter = document.getElementById('scrubber-counter').textContent;
          const gridAfter = document.getElementById('safe-grid-btn').getAttribute('aria-pressed');
          const qaAfter = document.getElementById('qa-overlay-btn').getAttribute('aria-pressed');

          // Escape closes modal & restores focus
          document.getElementById('new-scene-modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const closed = document.getElementById('new-scene-modal-backdrop').hidden;
          const restoredId = document.activeElement?.id || '';
          return { paletteHidden, frameBefore, frameAfter, gridBefore, gridAfter, qaBefore, qaAfter, closed, restoredId };
        });
        assert.equal(blockedInNewScene.paletteHidden, true, 'Ctrl+K must not open behind New Scene modal');
        assert.equal(blockedInNewScene.frameAfter, blockedInNewScene.frameBefore);
        assert.equal(blockedInNewScene.gridAfter, blockedInNewScene.gridBefore);
        assert.equal(blockedInNewScene.qaAfter, blockedInNewScene.qaBefore);
        assert.equal(blockedInNewScene.closed, true);
        assert.equal(blockedInNewScene.restoredId, 'new-scene-slot-btn');

        // Real template creation via #new-scene-modal -> POST /api/project/create -> auto-loads created scene
        await cdp.evaluate((name) => {
          document.getElementById('new-scene-slot-btn').click();
          document.querySelector('[data-template-id="manim_proof"]').click();
          const inp = document.getElementById('new-scene-name-input');
          inp.value = name;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('new-scene-title-input').value = 'Chứng minh W10-M4';
          document.getElementById('new-scene-submit-btn').click();
        }, tempSceneName);

        await waitUntil(async () => {
          const val = await cdp.evaluate((expected) => (
            document.getElementById('new-scene-modal-backdrop').hidden
            && (document.getElementById('scene-switcher')?.value || '').includes(expected)
          ), tempSceneName);
          return val;
        }, 12000);

        const createdExists = await fs.stat(tempSceneAbs).then(() => true).catch(() => false);
        assert.equal(createdExists, true, `Expected created scene at ${tempSceneAbs}`);

        // 2. Interactive Scene Outliner: search, bidirectional selection sync & zero DOM thrash
        await cdp.evaluate(() => {
          document.querySelector('[data-left-tab="outliner"]').click();
        });
        await sleep(60);

        const outlinerCheck = await cdp.evaluate(() => {
          const allRows = Array.from(document.querySelectorAll('#left-outliner-list [data-outliner-node-id]'));
          const allTreeItems = Array.from(document.querySelectorAll('#left-outliner-list [role="treeitem"][aria-level]'));
          const firstId = allRows[0]?.dataset?.outlinerNodeId || '';
          allRows[0]?.click();
          const selectedAfterClick = document.querySelector('#left-outliner-list .is-active')?.dataset?.outlinerNodeId || '';

          // Collapse & expand container chevron if present
          let chevronWorked = true;
          const chev = document.querySelector('#left-outliner-list [data-outliner-toggle]');
          if (chev) {
            const beforeCount = document.querySelectorAll('#left-outliner-list [data-outliner-node-id]').length;
            chev.click();
            const collapsedCount = document.querySelectorAll('#left-outliner-list [data-outliner-node-id]').length;
            const chevAfter = document.querySelector('#left-outliner-list [data-outliner-toggle]');
            chevAfter?.click();
            const expandedCount = document.querySelectorAll('#left-outliner-list [data-outliner-node-id]').length;
            chevronWorked = collapsedCount < beforeCount && expandedCount === beforeCount;
          }

          // Filter
          const search = document.getElementById('outliner-search-input');
          search.value = 'proof_equation';
          search.dispatchEvent(new Event('input', { bubbles: true }));
          const filteredCount = document.querySelectorAll('#left-outliner-list [data-outliner-node-id]').length;
          search.value = '';
          search.dispatchEvent(new Event('input', { bubbles: true }));

          // Outliner ARIA ownership & keyboard navigation
          const treeEl = document.getElementById('left-outliner-list');
          const treeHasAriaLabel = Boolean((treeEl.getAttribute('aria-label') || '').trim());
          const directChildrenAllNone = Array.from(treeEl.children).every((c) => c.getAttribute('role') === 'none');
          const chevronsAllPresentation = Array.from(treeEl.querySelectorAll('[data-outliner-toggle]')).every(
            (c) => c.getAttribute('role') === 'presentation',
          );
          const allHaveSetInfo = Array.from(treeEl.querySelectorAll('[role="treeitem"]')).every(
            (el) => el.hasAttribute('aria-setsize') && el.hasAttribute('aria-posinset') && el.hasAttribute('aria-level'),
          );
          const itemsForNav = Array.from(treeEl.querySelectorAll('[role="treeitem"]'));
          itemsForNav[0]?.focus();
          itemsForNav[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
          const afterDownId = document.activeElement?.dataset?.outlinerNodeId || '';
          document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
          const afterEndId = document.activeElement?.dataset?.outlinerNodeId || '';
          document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
          const afterHomeId = document.activeElement?.dataset?.outlinerNodeId || '';
          // Verify .is-hidden-node does NOT use opacity: 0.65 (WCAG AA contrast fix)
          const probe = document.createElement('button');
          probe.className = 'fm-outliner-item is-hidden-node';
          treeEl.appendChild(probe);
          const hiddenNodeOpacity = getComputedStyle(probe).opacity;
          probe.remove();

          // Non-thrash check: identical frame scrub produces 0 mutations inside #left-outliner-list
          const listEl = document.getElementById('left-outliner-list');
          let mutations = 0;
          const obs = new MutationObserver(() => { mutations += 1; });
          obs.observe(listEl, { childList: true, subtree: true, attributes: true });
          const scrub = document.getElementById('frame-scrubber');
          scrub.dispatchEvent(new Event('input', { bubbles: true }));
          obs.disconnect();

          return {
            total: allRows.length,
            treeItemCount: allTreeItems.length,
            firstId,
            selectedAfterClick,
            chevronWorked,
            filteredCount,
            mutations,
            treeHasAriaLabel,
            directChildrenAllNone,
            chevronsAllPresentation,
            allHaveSetInfo,
            arrowDownMoved: itemsForNav.length > 1 ? afterDownId !== itemsForNav[0]?.dataset?.outlinerNodeId : afterDownId === itemsForNav[0]?.dataset?.outlinerNodeId,
            arrowEndMatches: afterEndId === itemsForNav[itemsForNav.length - 1]?.dataset?.outlinerNodeId,
            arrowHomeMatches: afterHomeId === itemsForNav[0]?.dataset?.outlinerNodeId,
            hiddenNodeOpacity,
          };
        });
        assert.ok(outlinerCheck.total >= 2, `Expected >= 2 outliner rows, got ${outlinerCheck.total}`);
        assert.equal(outlinerCheck.treeItemCount, outlinerCheck.total, 'Every outliner row must expose role=treeitem and aria-level');
        assert.equal(outlinerCheck.selectedAfterClick, outlinerCheck.firstId);
        assert.equal(outlinerCheck.chevronWorked, true, 'Outliner container chevron must collapse and re-expand');
        assert.equal(outlinerCheck.filteredCount, 1);
        assert.equal(outlinerCheck.mutations, 0, 'Identical frame must not mutate Outliner DOM');
        assert.equal(outlinerCheck.treeHasAriaLabel, true, 'Outliner role=tree must have aria-label');
        assert.equal(outlinerCheck.directChildrenAllNone, true, 'Outliner wrapper rows must have role=none');
        assert.equal(outlinerCheck.chevronsAllPresentation, true, 'Outliner chevrons must have role=presentation');
        assert.equal(outlinerCheck.allHaveSetInfo, true, 'Every treeitem must expose aria-setsize, aria-posinset, aria-level');
        assert.equal(outlinerCheck.arrowDownMoved, true, 'ArrowDown must advance focus in Outliner tree');
        assert.equal(outlinerCheck.arrowEndMatches, true, 'End must focus last item in Outliner tree');
        assert.equal(outlinerCheck.arrowHomeMatches, true, 'Home must focus first item in Outliner tree');
        assert.equal(outlinerCheck.hiddenNodeOpacity, '1', '.is-hidden-node must not dim opacity below WCAG AA');

        // 3. Asset, Foley & Pose Browser: real /api/assets, arrow-key sub-tabs, Foley audition, snippet fallback
        await cdp.evaluate(() => {
          document.querySelector('[data-left-tab="assets"]').click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('#left-assets-list [data-asset-group]').length >= 6), 8000);

        const assetCheck = await cdp.evaluate(async () => {
          const groupCount = document.querySelectorAll('#left-assets-list [data-asset-group]').length;
          const foleyItems = document.querySelectorAll('#assets-browser-list [data-asset-kind="foley"]').length;

          // Filter foley
          const inp = document.getElementById('assets-search-input');
          inp.value = 'whoosh';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const filteredFoley = document.querySelectorAll('#assets-browser-list [data-asset-kind="foley"]').length;

          // Foley audition must not throw
          const playBtn = document.querySelector('#assets-browser-list [data-foley-play]');
          playBtn?.click();
          const playFailed = (document.getElementById('status-banner')?.classList.contains('fm-status-error')) || false;

          // Force clipboard rejection to test accessible fallback modal
          const origClip = navigator.clipboard;
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async () => { throw new Error('blocked'); } },
          });
          document.querySelector('#assets-browser-list [data-copy-snippet]')?.click();
          await new Promise((r) => setTimeout(r, 40));
          const fallbackOpen = !document.getElementById('asset-copy-fallback').hidden;
          const fallbackVal = document.getElementById('asset-copy-fallback-text').value;
          document.getElementById('asset-copy-fallback').querySelector('[aria-label]')?.click();
          const fallbackClosed = document.getElementById('asset-copy-fallback').hidden;
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClip });

          // Clear search & test ArrowRight roving tab navigation + IME keyCode 229 guard
          inp.value = '';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const tabFoley = document.getElementById('assets-tab-foley');
          tabFoley.focus();
          tabFoley.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 229, bubbles: true }));
          const foleyBlockedByIme = tabFoley.getAttribute('aria-selected');
          tabFoley.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          const posesSelected = document.getElementById('assets-tab-poses').getAttribute('aria-selected');
          document.getElementById('assets-tab-poses').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          const mediaSelected = document.getElementById('assets-tab-media').getAttribute('aria-selected');
          document.getElementById('assets-tab-media').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
          const foleySelectedAgain = document.getElementById('assets-tab-foley').getAttribute('aria-selected');

          // Capture real generated snippets for action, pose, svg icon, and audioFile via fallback modal
          const origClip2 = navigator.clipboard;
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async () => { throw new Error('blocked'); } },
          });
          const captureSnippet = async (kindSelector) => {
            const btn = document.querySelector(`#assets-browser-list ${kindSelector}`);
            if (!btn) return null;
            btn.click();
            await new Promise((r) => setTimeout(r, 20));
            const val = document.getElementById('asset-copy-fallback-text').value;
            document.getElementById('asset-copy-fallback').querySelector('[aria-label]')?.click();
            return val;
          };
          const audioFileSnippet = await captureSnippet('[data-copy-snippet="audioFile"]');
          document.getElementById('assets-tab-poses').click();
          const poseSnippet = await captureSnippet('[data-copy-snippet="pose"]');
          const actionSnippet = await captureSnippet('[data-copy-snippet="action"]');
          document.getElementById('assets-tab-media').click();
          const svgBtn = Array.from(document.querySelectorAll('#assets-browser-list [data-asset-kind="icon"]'))
            .find((row) => (row.dataset.assetItem || '').toLowerCase().endsWith('.svg'))
            ?.querySelector('[data-copy-snippet="icon"]');
          let svgSnippet = null;
          if (svgBtn) {
            svgBtn.click();
            await new Promise((r) => setTimeout(r, 20));
            svgSnippet = document.getElementById('asset-copy-fallback-text').value;
            document.getElementById('asset-copy-fallback').querySelector('[aria-label]')?.click();
          }
          document.getElementById('assets-tab-foley').click();
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClip2 });

          return {
            groupCount,
            foleyItems,
            filteredFoley,
            playFailed,
            fallbackOpen,
            fallbackVal,
            fallbackClosed,
            foleyBlockedByIme,
            posesSelected,
            mediaSelected,
            foleySelectedAgain,
            audioFileSnippet,
            poseSnippet,
            actionSnippet,
            svgSnippet,
          };
        });
        assert.equal(assetCheck.groupCount, 6);
        assert.ok(assetCheck.foleyItems >= 20, `Expected >= 20 foley presets, got ${assetCheck.foleyItems}`);
        assert.ok(assetCheck.filteredFoley >= 1 && assetCheck.filteredFoley < assetCheck.foleyItems);
        assert.equal(assetCheck.playFailed, false, 'Foley audition must not surface an error status on normal playback');
        assert.equal(assetCheck.fallbackOpen, true);
        assert.ok(assetCheck.fallbackVal.includes('this.timeline.sfx('), `Unexpected snippet: ${assetCheck.fallbackVal}`);
        assert.equal(assetCheck.fallbackClosed, true);
        assert.equal(assetCheck.foleyBlockedByIme, 'true', 'IME keyCode 229 must not switch Asset sub-tabs');
        assert.equal(assetCheck.posesSelected, 'true');
        assert.equal(assetCheck.mediaSelected, 'true');
        assert.equal(assetCheck.foleySelectedAgain, 'true');

        // Actually execute the generated pose, action, svg, and audioFile snippets against real Fremion classes/APIs!
        const fsSync = await import('node:fs');
        const library = new PoseActionLibrary({ baseUrl: REPO_ROOT });
        await library.loadAll();
        const rig = new StickCharacterRig({ id: 'test_rig' });
        const tl = new Timeline({ fps: 60, seed: 42 });
        const execCtx = { timeline: tl, time: 0.25 };

        assert.ok(assetCheck.poseSnippet, 'Expected a real pose snippet');
        assert.ok(!assetCheck.poseSnippet.includes('duration'), `pose snippet must not pass unsupported duration: ${assetCheck.poseSnippet}`);
        assert.match(assetCheck.poseSnippet, /^applyPosePreset\(rig, "[^"]+"\);$/);
        new Function('rig', 'applyPosePreset', assetCheck.poseSnippet).call(
          execCtx,
          rig,
          (r, id, opts = {}) => applyPosePreset(r, id, { library, ...opts }),
        );

        assert.ok(assetCheck.actionSnippet, 'Expected a real action snippet');
        assert.ok(assetCheck.actionSnippet.startsWith('playCharacterAction(rig, this.timeline,'), `Unexpected action arg order: ${assetCheck.actionSnippet}`);
        assert.match(assetCheck.actionSnippet, /^playCharacterAction\(rig, this\.timeline, "[^"]+", \{ at: this\.time \}\);$/);
        new Function('rig', 'playCharacterAction', assetCheck.actionSnippet).call(
          execCtx,
          rig,
          (r, timeline, id, opts = {}) => playCharacterAction(r, timeline, id, { library, ...opts }),
        );

        if (assetCheck.svgSnippet) {
          assert.ok(assetCheck.svgSnippet.includes('fs.readFileSync('), `Unexpected svg snippet: ${assetCheck.svgSnippet}`);
          const svgNode = new Function('fs', 'SvgMobject', `return (${assetCheck.svgSnippet.replace(/;\s*$/, '')});`).call(execCtx, fsSync.default ?? fsSync, SvgMobject);
          assert.ok(svgNode instanceof SvgMobject);
        }
        if (assetCheck.audioFileSnippet) {
          assert.ok(assetCheck.audioFileSnippet.includes("preset: 'sample', sampleId:"), `Unexpected audioFile snippet: ${assetCheck.audioFileSnippet}`);
          new Function(assetCheck.audioFileSnippet).call(execCtx);
        } else {
          // Verify exact audioFile API contract when repo has no sample audio file
          tl.sfx({ preset: 'sample', sampleId: 'assets/audio/test.wav', gain: 0.5 }, { at: 0.25 });
        }

        await capturePng(cdp, 'w10m4_assets_1440x900.png');

        // 4. Unified Export Center Modal via Ctrl+K Command Palette
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
          const inp = document.getElementById('command-palette-input');
          inp.value = 'export center';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('command-palette-dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await sleep(60);

        const exportCheck = await cdp.evaluate(async () => {
          const backdrop = document.getElementById('export-center-backdrop');
          const modal = document.getElementById('export-center-modal');
          const role = modal.getAttribute('role');
          const ariaModal = modal.getAttribute('aria-modal');

          // Range validation: start > end rejected
          document.getElementById('export-tab-range').click();
          const sInp = document.getElementById('export-start-frame-input');
          const eInp = document.getElementById('export-end-frame-input');
          sInp.value = '20';
          eInp.value = '5';
          sInp.dispatchEvent(new Event('input', { bubbles: true }));
          const invalidRangeHidden = document.getElementById('export-center-error').hidden;
          const invalidStartDisabled = document.getElementById('export-center-start-btn').disabled;

          // Fix range
          sInp.value = '0';
          eInp.value = '10';
          sInp.dispatchEvent(new Event('input', { bubbles: true }));
          const validRangeHidden = document.getElementById('export-center-error').hidden;
          const validStartDisabled = document.getElementById('export-center-start-btn').disabled;

          // Shortcut guard while Export Center open
          const gridBefore = document.getElementById('safe-grid-btn').getAttribute('aria-pressed');
          document.getElementById('export-tab-mp4').dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
          const gridAfter = document.getElementById('safe-grid-btn').getAttribute('aria-pressed');

          // Invalid CRF (99) MUST be rejected loudly and disable submit
          document.getElementById('export-tab-mp4').click();
          const crfInp = document.getElementById('export-crf-input');
          crfInp.value = '99';
          crfInp.dispatchEvent(new Event('input', { bubbles: true }));
          const invalidCrfHidden = document.getElementById('export-center-error').hidden;
          const invalidCrfDisabled = document.getElementById('export-center-start-btn').disabled;
          crfInp.value = '18';
          crfInp.dispatchEvent(new Event('input', { bubbles: true }));

          // Custom outPath stem preserved across tab switch (.mp4 <-> .png), extension mismatch rejected, %2e%2e / %00 rejected
          const outInp = document.getElementById('export-out-path-input');
          document.getElementById('export-tab-mp4').click();
          outInp.value = 'renders/my-custom-stem.mp4';
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
          // IME keyCode 229 blocked on Export Center tabs
          document.getElementById('export-tab-mp4').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 229, bubbles: true }));
          const exportTabBlockedByIme = document.getElementById('export-tab-mp4').getAttribute('aria-selected');
          document.getElementById('export-tab-png').click();
          const stemSwappedToPng = outInp.value;
          document.getElementById('export-tab-range').click();
          const stemSwappedToMp4 = outInp.value;
          // Extension mismatch rejected
          outInp.value = 'renders/wrong-ext.png';
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
          const extMismatchDisabled = document.getElementById('export-center-start-btn').disabled;
          // %2e%2e and %00 rejected
          outInp.value = 'renders/%2e%2e/evil.mp4';
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
          const encodedTravDisabled = document.getElementById('export-center-start-btn').disabled;
          outInp.value = 'renders/evil%00.mp4';
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
          const nullByteDisabled = document.getElementById('export-center-start-btn').disabled;
          outInp.value = 'renders/my-custom-stem.mp4';
          outInp.dispatchEvent(new Event('input', { bubbles: true }));

          // Honest sidecar error reporting (HTTP 500 must NOT show sidecarDone!)
          document.getElementById('export-tab-sidecars').click();
          const origFetch = window.fetch.bind(window);
          window.fetch = async (url, opts) => {
            if (String(url).includes('/api/excalidraw/export')) {
              return new Response('boom', { status: 500 });
            }
            return origFetch(url, opts);
          };
          document.getElementById('export-center-excalidraw-btn').click();
          await new Promise((r) => setTimeout(r, 40));
          const sidecarErrClass = document.getElementById('export-center-status').classList.contains('is-error');
          const sidecarErrText = document.getElementById('export-center-status').textContent || '';
          window.fetch = origFetch;

          // Honest sidecar success (Timings JSON) — verify VI localized status banner!
          document.getElementById('export-center-timings-btn').click();
          await new Promise((r) => setTimeout(r, 60));
          const sidecarOkClass = document.getElementById('export-center-status').classList.contains('is-error');
          const sidecarOkText = document.getElementById('export-center-status').textContent || '';
          const statusBannerText = document.getElementById('status-banner')?.textContent || '';
          const docLang = document.documentElement.lang;

          // Switch to MP4 tab for crisp screenshot
          document.getElementById('export-tab-mp4').click();

          return {
            open: !backdrop.hidden,
            role,
            ariaModal,
            invalidRangeHidden,
            invalidStartDisabled,
            validRangeHidden,
            validStartDisabled,
            invalidCrfHidden,
            invalidCrfDisabled,
            exportTabBlockedByIme,
            stemSwappedToPng,
            stemSwappedToMp4,
            extMismatchDisabled,
            encodedTravDisabled,
            nullByteDisabled,
            sidecarErrClass,
            sidecarErrText,
            sidecarOkClass,
            sidecarOkText,
            statusBannerText,
            docLang,
            gridBlocked: gridBefore === gridAfter,
          };
        });
        assert.equal(exportCheck.open, true);
        assert.equal(exportCheck.role, 'dialog');
        assert.equal(exportCheck.ariaModal, 'true');
        assert.equal(exportCheck.invalidRangeHidden, false);
        assert.equal(exportCheck.invalidStartDisabled, true);
        assert.equal(exportCheck.validRangeHidden, true);
        assert.equal(exportCheck.validStartDisabled, false);
        assert.equal(exportCheck.invalidCrfHidden, false, 'CRF=99 must show validation error');
        assert.equal(exportCheck.invalidCrfDisabled, true, 'CRF=99 must disable Start Export');
        assert.equal(exportCheck.exportTabBlockedByIme, 'true', 'IME keyCode 229 must not switch Export Center tabs');
        assert.equal(exportCheck.stemSwappedToPng, 'renders/my-custom-stem.png');
        assert.equal(exportCheck.stemSwappedToMp4, 'renders/my-custom-stem.mp4');
        assert.equal(exportCheck.extMismatchDisabled, true, 'Extension mismatch must disable Start Export');
        assert.equal(exportCheck.encodedTravDisabled, true, '%2e%2e traversal must disable Start Export');
        assert.equal(exportCheck.nullByteDisabled, true, '%00 null byte must disable Start Export');
        assert.equal(exportCheck.sidecarErrClass, true, 'HTTP 500 Excalidraw export must show error state');
        assert.ok(exportCheck.sidecarErrText.includes('500'), `Expected HTTP 500 in sidecar error, got "${exportCheck.sidecarErrText}"`);
        assert.equal(exportCheck.sidecarOkClass, false, 'Timings export should succeed cleanly');
        assert.ok(exportCheck.sidecarOkText.includes('.timings.json'), `Unexpected timings feedback: "${exportCheck.sidecarOkText}"`);
        if (exportCheck.docLang === 'vi') {
          assert.equal(exportCheck.statusBannerText, 'Đã xuất tệp .timings.json', `Expected VI status banner, got "${exportCheck.statusBannerText}"`);
        }
        assert.equal(exportCheck.gridBlocked, true);

        await capturePng(cdp, 'w10m4_export_modal_1440x900.png');

        // Real PNG export via Export Center modal
        await cdp.evaluate((outName) => {
          document.getElementById('export-tab-png').click();
          document.getElementById('export-out-path-input').value = `renders/${outName}`;
          document.getElementById('export-out-path-input').dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('export-center-start-btn').click();
        }, tempPngName);

        await waitUntil(async () => {
          const st = await cdp.evaluate(() => document.getElementById('export-center-status')?.textContent || '');
          return st.includes(tempPngName) && (st.includes('Hoàn tất') || st.includes('Completed'));
        }, 45000, 100);

        const pngStat = await fs.stat(tempPngAbs);
        assert.ok(pngStat.size > 1000, `Expected exported PNG > 1000 bytes, got ${pngStat.size}`);

        // Close Export Center with Escape
        const closedExport = await cdp.evaluate(() => {
          document.getElementById('export-center-modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          return document.getElementById('export-center-backdrop').hidden;
        });
        assert.equal(closedExport, true);

        // Regression tests: #17 HTTP 409 conflict hydration + clear on completion, #8 mid-flight create lock,
        // #10 in-place opacity patch, #25 duplicate-ID row selection
        const edgeCheck = await cdp.evaluate(async () => {
          // 1) #17: HTTP 409 keeps error visible alongside progress bar & Cancel button
          document.getElementById('export-tab-mp4').click();
          document.getElementById('open-export-center-btn').click();
          const outInp = document.getElementById('export-out-path-input');
          outInp.value = 'renders/conflict-check.mp4';
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
          const origFetch = window.fetch.bind(window);
          window.fetch = async (url, opts) => {
            if (String(url).includes('/api/render') && opts?.method === 'POST') {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: 'Render already in progress',
                  job: { id: 'job-409', mode: 'mp4', status: 'running', progress: 0.42, outPath: 'renders/existing.mp4' },
                }),
                { status: 409, headers: { 'Content-Type': 'application/json' } },
              );
            }
            return origFetch(url, opts);
          };
          document.getElementById('export-center-start-btn').click();
          await new Promise((r) => setTimeout(r, 40));
          const errAfter409Hidden = document.getElementById('export-center-error').hidden;
          const cancelAfter409Hidden = document.getElementById('export-center-cancel-render-btn').hidden;
          const barAfter409 = document.querySelector('#export-center-progress .fm-progress-bar')?.getAttribute('aria-valuenow');
          window.fetch = origFetch;
          document.getElementById('export-center-modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

          // 2) #8: Mid-flight POST /api/project/create blocks backdrop, Escape, and close button
          let resolveCreate;
          const createPromise = new Promise((res) => { resolveCreate = res; });
          window.fetch = async (url, opts) => {
            if (String(url).includes('/api/project/create') && opts?.method === 'POST') {
              return createPromise;
            }
            return origFetch(url, opts);
          };
          document.getElementById('new-scene-slot-btn').click();
          const nameInp = document.getElementById('new-scene-name-input');
          nameInp.value = 'inflight-test.js';
          nameInp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('new-scene-submit-btn').click();
          await new Promise((r) => setTimeout(r, 20));
          const backdropEl = document.getElementById('new-scene-modal-backdrop');
          backdropEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          document.getElementById('new-scene-modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const lockedWhileCreating = !backdropEl.hidden && document.getElementById('new-scene-close-btn').disabled && document.getElementById('new-scene-cancel-btn').disabled;
          // Attempt to open Export Center while _creatingScene === true (must stay blocked)
          document.getElementById('open-export-center-btn').click();
          const exportBlockedDuringCreate = document.getElementById('export-center-backdrop').hidden;
          resolveCreate(new Response(JSON.stringify({ ok: false, error: 'aborted by test' }), { status: 400, headers: { 'Content-Type': 'application/json' } }));
          await new Promise((r) => setTimeout(r, 40));
          window.fetch = origFetch;
          document.getElementById('new-scene-modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

          return {
            errAfter409Hidden,
            cancelAfter409Hidden,
            barAfter409,
            lockedWhileCreating,
            exportBlockedDuringCreate,
          };
        });
        assert.equal(edgeCheck.errAfter409Hidden, false, 'HTTP 409 error must remain visible in Export Center');
        assert.equal(edgeCheck.cancelAfter409Hidden, false, 'HTTP 409 with active job must show Cancel Render button');
        assert.equal(edgeCheck.barAfter409, '42', 'HTTP 409 must hydrate active job progress');
        assert.equal(edgeCheck.lockedWhileCreating, true, 'New Scene modal must ignore Escape/backdrop while creating');
        assert.equal(edgeCheck.exportBlockedDuringCreate, true, 'Export Center must not open over locked New Scene modal');

        // 5. Responsive overflow check across 1440x900, 1280x720, 800x600
        for (const [w, h] of [[1440, 900], [1280, 720], [800, 600]]) {
          await cdp.setViewport(w, h);
          await sleep(60);
          const ov = await cdp.evaluate(() => ({
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
          }));
          assert.ok(ov.scrollW <= ov.innerW + 1, `Horizontal overflow at ${w}x${h}: ${ov.scrollW} > ${ov.innerW}`);
        }

        // Clean page check (zero console errors, zero warnings, zero failed/HTTP>=400 requests)
        const consoleErrors = cdp.getConsoleEvents().filter((e) => e.kind === 'exception' || e.type === 'error');
        assert.equal(consoleErrors.length, 0, `Unexpected console/page errors: ${JSON.stringify(consoleErrors)}`);
        assert.equal(monitor.failedRequests.length, 0, `Failed network requests: ${JSON.stringify(monitor.failedRequests)}`);
        assert.equal(monitor.httpErrors.length, 0, `HTTP >=400 responses: ${JSON.stringify(monitor.httpErrors)}`);
      }, { width: 1440, height: 900, workspacePrefix: 'fm-w10m4-' });
    } finally {
      await studio.close();
      await fs.rm(tempSceneAbs, { force: true }).catch(() => {});
      await fs.rm(tempPngAbs, { force: true }).catch(() => {});
    }
  });

  it('exports real MP4 section (including unnamed implicit section 0) and startFrame..endFrame range end-to-end via POST /api/render', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w10m4-sec-'));
    const secSceneAbs = path.join(tmpDir, 'sections-scene.js');
    const secOutName = `w10m4-sec-${process.pid}.mp4`;
    const rngOutName = `w10m4-rng-${process.pid}.mp4`;
    const secOutAbs = path.join(REPO_ROOT, 'renders', secOutName);
    const rngOutAbs = path.join(REPO_ROOT, 'renders', rngOutName);

    const sceneSrc = `
import { Scene, Square, FadeIn, PALETTE } from ${JSON.stringify(new URL('../src/index.js', import.meta.url).href)};
export default class W10M4SectionsScene extends Scene {
  static meta = { id: 'w10m4_sections_test', width: 320, height: 180, fps: 12 };
  construct() {
    this.stage.backgroundColor = PALETTE.bg;
    const box = new Square({ id: 'box', sideLength: 80, color: PALETTE.accentAmber, fillOpacity: 0.4 });
    this.play(new FadeIn(box, { runTime: 0.5 }));
    this.nextSection('PhanHai');
    this.wait(0.5);
  }
}
`;
    await fs.writeFile(secSceneAbs, sceneSrc, 'utf8');
    const studio = await startStudioServer(secSceneAbs, { port: 0, watch: false });

    try {
      const html = await (await fetch(`${studio.url}/`)).text();
      const csrfMatch = html.match(/<meta name="fremion-csrf-token" content="([^"]+)"/);
      assert.ok(csrfMatch);
      const headers = { 'Content-Type': 'application/json', 'X-Fremion-Token': csrfMatch[1] };

      const metaRes = await fetchJson(`${studio.url}/api/scene`);
      assert.equal(metaRes.status, 200);
      assert.ok(Array.isArray(metaRes.json?.sections) && metaRes.json.sections.length === 2, `Expected 2 sections, got ${JSON.stringify(metaRes.json?.sections)}`);

      // Also verify unnamed implicit section 0 appears with non-empty value in Export Center UI
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        const secOptions = await cdp.evaluate(() => {
          document.querySelector('[data-left-tab="tools"]')?.click();
          document.getElementById('open-export-center-btn')?.click();
          document.getElementById('export-tab-section')?.click();
          return Array.from(document.querySelectorAll('#export-section-select option')).map((o) => ({
            value: o.value,
            text: o.textContent,
          }));
        });
        assert.equal(secOptions.length, 2);
        assert.equal(secOptions[0].value, 'section_0', 'Implicit section 0 must be selectable with value "section_0"');
        assert.equal(secOptions[1].value, 'PhanHai');
      }, { width: 1280, height: 720, workspacePrefix: 'fm-w10m4-sec-' });

      const waitRenderDone = async () => waitUntil(async () => {
        const st = await fetchJson(`${studio.url}/api/render/status`);
        if (st.json?.busy) return false;
        return st.json?.job || null;
      }, 60000, 150);

      // 1) Section MP4 render (--section PhanHai)
      const secStart = await fetchJson(`${studio.url}/api/render`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ mode: 'mp4', section: 'PhanHai', outPath: `renders/${secOutName}` }),
      });
      assert.equal(secStart.status, 202, `Section render rejected: ${secStart.text}`);
      const secJob = await waitRenderDone();
      assert.equal(secJob.status, 'completed', `Section render failed: ${JSON.stringify(secJob)}`);
      const secStat = await fs.stat(secOutAbs);
      assert.ok(secStat.size > 1000);

      // 2) Frame Range MP4 render (--start-frame 0 --end-frame 3 -> 4 frames)
      const rngStart = await fetchJson(`${studio.url}/api/render`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ mode: 'mp4', startFrame: 0, endFrame: 3, outPath: `renders/${rngOutName}` }),
      });
      assert.equal(rngStart.status, 202, `Range render rejected: ${rngStart.text}`);
      const rngJob = await waitRenderDone();
      assert.equal(rngJob.status, 'completed', `Range render failed: ${JSON.stringify(rngJob)}`);
      const rngStat = await fs.stat(rngOutAbs);
      assert.ok(rngStat.size > 1000);

      // Verify exact frame count via ffprobe if available
      const ffprobe = await discoverFfprobeBinary().catch(() => null);
      if (ffprobe) {
        const { stdout } = await execFileAsync(ffprobe, [
          '-v', 'error', '-select_streams', 'v:0', '-count_frames',
          '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', rngOutAbs,
        ]);
        const cleaned = stdout.trim().replace(/,+$/, '');
        assert.equal(Number(cleaned), 4, `Expected 4 frames in range MP4, got "${stdout.trim()}"`);
      }
    } finally {
      await studio.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      await fs.rm(secOutAbs, { force: true }).catch(() => {});
      await fs.rm(rngOutAbs, { force: true }).catch(() => {});
    }
  });
});

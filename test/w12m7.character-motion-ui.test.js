/**
 * W12-M7 (ADR-061): Headless Chrome CDP UI & Real Render Parity test
 * for System 4 — Character Motion Designer (`fremion.motion/v2`).
 *
 * CI job: `linux-integration`.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { captureSceneFrames, renderSceneToMp4 } from '../src/render/headless-renderer.js';
import { createMcpDispatcher } from '../bin/fremion-mcp.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_CAPTURE_SCREENSHOT_DIR || process.env.FREMION_W12M7_SCREENSHOT_DIR || '';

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

async function maybeSaveScreenshot(cdp, filename) {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(SCREENSHOT_DIR, filename), Buffer.from(res.data, 'base64'));
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('W12-M7: Character Motion Designer UI, Stage IK Overlay & Headless Render Parity', () => {
  it('exercises VI/EN UI, 1440/1280/800 responsiveness, Stage IK drag, FK/Mirror/Layers/Clips/Poses/Wave13, auth, zero scene-reload, and real captureSceneFrames pixel-diff parity', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m7-ui-'));
    const sceneDir = path.join(tmpRoot, 'scenes', 'w12m7-demo');
    await fs.mkdir(sceneDir, { recursive: true });
    await fs.symlink(path.join(REPO_ROOT, 'src'), path.join(tmpRoot, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    const sceneFile = path.join(sceneDir, 'scene.js');
    await fs.writeFile(
      sceneFile,
      [
        "import { StickCharacterRig, TextNode, PALETTE } from '../../src/index.js';",
        "export const id = 'w12m7-demo';",
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 180;',
        'export function setup({ stage }) {',
        "  stage.add(new TextNode({ id: 'title', text: 'Đạo diễn Nhân vật v2'.normalize('NFC'), x: 0, y: -340, fontSize: 48, color: PALETTE.ink }));",
        "  stage.add(new StickCharacterRig({ id: 'hero_actor', x: 0, y: 120, height: 340, strokeWidth: 7, showAccentBand: true, accentColor: '#EAB308', expression: 'neutral', pose: 'idle' }));",
        '}',
        'export function evaluate() {}',
        'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
        '',
      ].join('\n'),
      'utf8',
    );

    const desktopToken = 'w12m7-desktop-token-5678';
    const agentToken = 'w12m7-agent-token-5678';
    const srv = await startStudioServer(sceneFile, {
      port: 0,
      host: '127.0.0.1',
      watch: true,
      desktopMode: true,
      desktopToken,
      agentToken,
      projectsRoot: path.join(tmpRoot, 'projects'),
      packagesRoot: path.join(tmpRoot, 'packages'),
      sessionRegistryPath: path.join(tmpRoot, 'sessions.json'),
    });

    const sseAc = new AbortController();
    const sseEvents = [];
    const sseTask = (async () => {
      const res = await fetch(`${srv.url}/api/events`, { signal: sseAc.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const blocks = buf.split('\n\n');
        buf = blocks.pop() || '';
        for (const b of blocks) {
          const m = /^event:\s*(.+)$/m.exec(b);
          if (m) sseEvents.push(m[1].trim());
        }
      }
    })().catch(() => {});

    const consoleErrors = [];
    try {
      // 1. Create dedicated parity scene using file:// index URL (matches headless harness loader)
      const idxHref = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
      const parityScene = path.join(sceneDir, 'motion-parity.js');
      await fs.writeFile(
        parityScene,
        [
          `import { StickCharacterRig, TextNode, PALETTE } from '${idxHref}';`,
          "export const id = 'w12m7-parity';",
          'export const width = 1280;',
          'export const height = 720;',
          'export const fps = 60;',
          'export const durationInFrames = 180;',
          'export function setup({ stage }) {',
          "  stage.add(new TextNode({ id: 'title', text: 'Đạo diễn Nhân vật v2'.normalize('NFC'), x: 0, y: -260, fontSize: 40, color: PALETTE.ink }));",
          "  stage.add(new StickCharacterRig({ id: 'hero_actor', x: 0, y: 100, height: 320, strokeWidth: 7, showAccentBand: true, accentColor: '#EAB308', expression: 'neutral', pose: 'idle' }));",
          '}',
          'export function evaluate() {}',
          'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
          '',
        ].join('\n'),
        'utf8',
      );
      const [baselineFrame] = await captureSceneFrames(parityScene, { frames: [0], motion: false });
      assert.ok(baselineFrame.buffer.byteLength > 1000);

      await withCdpBrowser(async (cdp) => {
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.setViewport(1440, 900);
        cdp.on?.('Runtime.exceptionThrown', (p) => consoleErrors.push(p.exceptionDetails?.text || 'exception'));

        await cdp.navigate(srv.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'));
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-open-motion-designer-btn'))));

        // Verify toolbar height <= 56px
        const tbH = await cdp.evaluate(() => document.querySelector('.fm-toolbar')?.getBoundingClientRect().height ?? 0);
        assert.ok(tbH > 0 && tbH <= 56, `Toolbar height ${tbH}px exceeds 56px`);

        // Toggle Interactive Stage Rig/IK/FK Overlay & capture screenshot #1
        await cdp.evaluate(() => document.getElementById('w12-toggle-motion-overlay-btn').click());
        await waitUntil(() => cdp.evaluate(() => {
          const ov = document.getElementById('w12-motion-rig-overlay');
          return ov && !ov.hidden && ov.querySelectorAll('[data-ik-limb]').length === 4;
        }));
        await sleep(150);
        await maybeSaveScreenshot(cdp, 'w12m7_rig_stage_1440x900_vi.png');

        // Right-click (button !== 0) must NOT start drag or persist (dispatch synthetic pointerdown/up to avoid OS native context menu swallow in headless CDP, plus contextmenu suppression check)
        const handleRect = await cdp.evaluate(() => {
          const el = document.querySelector('#w12-motion-rig-overlay [data-ik-limb="handR"] .fm-w12-motion-ik-hit');
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const pd = new PointerEvent('pointerdown', { button: 2, buttons: 2, clientX: cx, clientY: cy, bubbles: true, cancelable: true });
          el.dispatchEvent(pd);
          const cm = new MouseEvent('contextmenu', { button: 2, clientX: cx, clientY: cy, bubbles: true, cancelable: true });
          const notPrevented = el.dispatchEvent(cm);
          const pu = new PointerEvent('pointerup', { button: 2, buttons: 0, clientX: cx, clientY: cy, bubbles: true, cancelable: true });
          el.dispatchEvent(pu);
          return { x: cx, y: cy, contextMenuSuppressed: !notPrevented };
        });
        assert.equal(handleRect.contextMenuSuppressed, true, 'contextmenu on IK handle must be suppressed');
        await sleep(120);
        const seqAfterRightClick = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
        assert.equal(seqAfterRightClick.motion?.seq ?? 0, 0, 'Right-click on IK handle must not mutate motion sidecar');

        // Also verify pointercancel rolls back live pose without persisting
        await cdp.evaluate(({ x, y }) => {
          const el = document.querySelector('#w12-motion-rig-overlay [data-ik-limb="handR"] .fm-w12-motion-ik-hit');
          el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 77, button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
          el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 77, button: 0, buttons: 1, clientX: x + 70, clientY: y - 90, bubbles: true, cancelable: true }));
          document.getElementById('w12-motion-rig-overlay').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 77, bubbles: true, cancelable: true }));
        }, handleRect);
        await sleep(120);
        const seqAfterCancel = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
        assert.equal(seqAfterCancel.motion?.seq ?? 0, 0, 'pointercancel on IK handle must roll back without persisting');

        // Click-without-drag (0px movement) on IK handle must NOT POST or mutate sidecar (#13)
        await cdp.evaluate(({ x, y }) => {
          const el = document.querySelector('#w12-motion-rig-overlay [data-ik-limb="handR"] .fm-w12-motion-ik-hit');
          el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 78, button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
          document.getElementById('w12-motion-rig-overlay').dispatchEvent(new PointerEvent('pointerup', { pointerId: 78, button: 0, buttons: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
        }, handleRect);
        await sleep(120);
        const seqAfterClickOnly = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
        assert.equal(seqAfterClickOnly.motion?.seq ?? 0, 0, 'Click-without-drag on IK handle must not mutate motion sidecar');

        // Perform real left-button pointer drag on IK handle handR
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handleRect.x, y: handleRect.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handleRect.x + 80, y: handleRect.y - 120, button: 'left', buttons: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handleRect.x + 80, y: handleRect.y - 120, button: 'left', clickCount: 1 });
        await waitUntil(async () => {
          const res = await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } });
          const j = await res.json();
          return j.motion?.seq >= 1;
        });

        // Open Character Motion modal
        await cdp.evaluate(() => document.getElementById('w12-open-motion-designer-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-motion-backdrop').hidden));

        // Verify Tab focus trap stays inside modal
        const trapOk = await cdp.evaluate(() => {
          const modal = document.getElementById('w12-motion-modal');
          const closeBtn = document.getElementById('w12-motion-close-btn');
          closeBtn.focus();
          const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
          document.dispatchEvent(ev);
          return modal.contains(document.activeElement);
        });
        assert.equal(trapOk, true, 'Tab/Shift+Tab focus trap must keep focus inside modal');

        // Verify FK slider + Mirror L<->R + IME Escape guard (isComposing & keyCode 229) + global shortcut guard
        const imeEscKeptOpen = await cdp.evaluate(() => {
          const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
          Object.defineProperty(ev, 'isComposing', { value: true });
          document.dispatchEvent(ev);
          const ev229 = new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true });
          document.dispatchEvent(ev229);
          return !document.getElementById('w12-motion-backdrop').hidden;
        });
        assert.equal(imeEscKeptOpen, true, 'IME Escape (isComposing / keyCode 229) must not close modal');

        const globalShortcutsBlocked = await cdp.evaluate(() => {
          const frameBefore = document.getElementById('scrubber-counter')?.textContent;
          const gridBefore = document.getElementById('safe-grid-btn')?.getAttribute('aria-pressed');
          const qaBefore = document.getElementById('qa-overlay-btn')?.getAttribute('aria-pressed');
          for (const k of [' ', 'g', 'q', 'ArrowRight']) {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
          }
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
          return {
            frameSame: document.getElementById('scrubber-counter')?.textContent === frameBefore,
            gridSame: document.getElementById('safe-grid-btn')?.getAttribute('aria-pressed') === gridBefore,
            qaSame: document.getElementById('qa-overlay-btn')?.getAttribute('aria-pressed') === qaBefore,
            paletteHidden: Boolean(document.getElementById('command-palette-overlay')?.hidden),
          };
        });
        assert.deepEqual(globalShortcutsBlocked, { frameSame: true, gridSame: true, qaSame: true, paletteHidden: true });

        // All 10 anatomical bone constraints must be editable in Rig tab
        const conCount = await cdp.evaluate(() => document.querySelectorAll('[id^="w12-motion-con-min-"]').length);
        assert.equal(conCount, 10, `Expected 10 bone constraint min inputs, got ${conCount}`);

        await cdp.evaluate(() => {
          const s = document.getElementById('w12-motion-bone-shoulderR');
          s.value = '2.1';
          s.dispatchEvent(new Event('input', { bubbles: true }));
          s.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitUntil(async () => {
          const j = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
          return j.motion?.seq >= 2 && (j.motion?.characters?.[0]?.basePose?.shoulderR ?? 0) > 1.8;
        });
        await cdp.evaluate(() => document.getElementById('w12-motion-mirror-btn').click());
        await waitUntil(() => cdp.evaluate(() => Number(document.getElementById('w12-motion-bone-shoulderL').value) > 1.8));
        await waitUntil(async () => {
          const j = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
          return (j.motion?.characters?.[0]?.basePose?.shoulderL ?? 0) > 1.8;
        });

        // Tab 2: Motion Layers & screenshot #2 (VI 1440x900)
        await cdp.evaluate(() => document.getElementById('w12-motion-tab-layers').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-motion-add-layer-btn'))));
        // #14: verify visible <label htmlFor> elements and localized enum displays in Motion Layers
        const layersA11y = await cdp.evaluate(() => {
          const hasLabel = (id) => Boolean(document.querySelector(`label[for="${id}"]`));
          const modeOpts = Array.from(document.getElementById('w12-motion-layer-mode')?.options || []).map((o) => o.textContent);
          return {
            nameLbl: hasLabel('w12-motion-layer-name'),
            modeLbl: hasLabel('w12-motion-layer-mode'),
            groupLbl: hasLabel('w12-motion-layer-group'),
            noRawOverride: !modeOpts.includes('override') && !modeOpts.includes('additive'),
          };
        });
        assert.deepEqual(layersA11y, { nameLbl: true, modeLbl: true, groupLbl: true, noRawOverride: true });
        await cdp.evaluate(() => {
          document.getElementById('w12-motion-layer-name').value = 'Tay phải'.normalize('NFC');
          document.getElementById('w12-motion-add-layer-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-motion-add-kf-btn'))));
        const kfEaseLbl = await cdp.evaluate(() => Boolean(document.querySelector('label[for="w12-motion-kf-ease"]')));
        assert.equal(kfEaseLbl, true, 'Keyframe easing select must have visible <label htmlFor>');
        await cdp.evaluate(() => document.getElementById('w12-motion-add-kf-btn').click());
        await waitUntil(async () => {
          const j = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
          return (j.motion?.characters?.[0]?.layers?.[0]?.keyframes?.length ?? 0) >= 1;
        });
        // Edit keyframe easing inline via PATCH /api/motion/keyframes/:id
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-w12-motion-kf-row select'))));
        await cdp.evaluate(() => {
          const easeSel = document.querySelector('.fm-w12-motion-kf-row select');
          easeSel.value = 'linear';
          easeSel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitUntil(async () => {
          const j = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
          return j.motion?.characters?.[0]?.layers?.[0]?.keyframes?.[0]?.easing === 'linear';
        });
        await sleep(200);
        await maybeSaveScreenshot(cdp, 'w12m7_motion_layers_1440x900_vi.png');

        // Tab 3: Actions & Pose Library + switch to EN 1280x720 + screenshot #3
        await cdp.evaluate(() => document.getElementById('w12-motion-tab-actions').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-motion-add-clip-btn'))));
        await cdp.evaluate(() => document.getElementById('w12-motion-add-clip-btn').click());
        await waitUntil(async () => {
          const j = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
          return (j.motion?.characters?.[0]?.clips?.length ?? 0) >= 1;
        });
        await cdp.evaluate(() => {
          document.getElementById('w12-motion-pose-name').value = 'Wave Pose';
          document.getElementById('w12-motion-save-pose-btn').click();
        });
        await waitUntil(async () => {
          const j = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
          return (j.motion?.poses?.length ?? 0) >= 1;
        });
        await waitUntil(() => cdp.evaluate(() => document.body.textContent.includes('Wave Pose')));

        // #14: verify visible <label htmlFor> on Pose Library & focus restoration on Cancel + Escape
        const poseA11y = await cdp.evaluate(() => {
          const hasLabel = (id) => Boolean(document.querySelector(`label[for="${id}"]`));
          const badges = Array.from(document.querySelectorAll('.fm-w12-motion-pose-card .fm-w12-motion-badge')).map((b) => b.textContent);
          return {
            nameLbl: hasLabel('w12-motion-pose-name'),
            scopeLbl: hasLabel('w12-motion-pose-scope'),
            searchLbl: hasLabel('w12-motion-pose-search'),
            noRawSource: !badges.includes('builtin') && !badges.includes('project') && !badges.includes('personal'),
          };
        });
        assert.deepEqual(poseA11y, { nameLbl: true, scopeLbl: true, searchLbl: true, noRawSource: true });

        // Pose search must NOT recreate search input element or destroy unsaved clip fields!
        const searchStable = await cdp.evaluate(() => {
          const durIn = document.getElementById('w12-motion-clip-dur');
          durIn.value = '99';
          const searchEl = document.getElementById('w12-motion-pose-search');
          searchEl.focus();
          searchEl.value = 'Wave';
          searchEl.dispatchEvent(new Event('input', { bubbles: true }));
          const sameNode = document.getElementById('w12-motion-pose-search') === searchEl;
          const stillFocused = document.activeElement === searchEl;
          const durKept = document.getElementById('w12-motion-clip-dur').value === '99';
          const cards = document.querySelectorAll('.fm-w12-motion-pose-card').length;
          // Open inline delete confirm on Wave Pose & verify Cancel restores focus to Delete trigger
          const delBtn = Array.from(document.querySelectorAll('.fm-w12-motion-pose-card button')).find((b) => /xóa|delete/i.test(b.textContent));
          const triggerKey = delBtn?.getAttribute('data-confirm-trigger');
          delBtn?.click();
          const hasCancel = Array.from(document.querySelectorAll('.fm-w12-motion-pose-card button')).some((b) => /hủy|cancel/i.test(b.textContent));
          const cancelBtn = Array.from(document.querySelectorAll('.fm-w12-motion-pose-card button')).find((b) => /hủy|cancel/i.test(b.textContent));
          cancelBtn?.click();
          const cancelRestoredFocus = Boolean(triggerKey && document.activeElement?.getAttribute('data-confirm-trigger') === triggerKey);
          // Re-open confirm & dismiss via Escape; focus must return to Delete trigger without closing modal
          const delBtn2 = Array.from(document.querySelectorAll('.fm-w12-motion-pose-card button')).find((b) => b.getAttribute('data-confirm-trigger') === triggerKey);
          delBtn2?.click();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          const escKeptOpen = !document.getElementById('w12-motion-backdrop').hidden;
          const escRestoredFocus = Boolean(triggerKey && document.activeElement?.getAttribute('data-confirm-trigger') === triggerKey);
          searchEl.value = '';
          searchEl.dispatchEvent(new Event('input', { bubbles: true }));
          return { sameNode, stillFocused, durKept, cards, hasCancel, cancelRestoredFocus, escKeptOpen, escRestoredFocus };
        });
        assert.deepEqual(searchStable, {
          sameNode: true, stillFocused: true, durKept: true, cards: 1, hasCancel: true,
          cancelRestoredFocus: true, escKeptOpen: true, escRestoredFocus: true,
        });

        await cdp.setViewport(1280, 720);
        await cdp.evaluate(() => {
          const langBtn = document.getElementById('lang-toggle-btn');
          if (langBtn) langBtn.click();
        });
        await sleep(200);
        await maybeSaveScreenshot(cdp, 'w12m7_pose_library_1280x720_en.png');

        // #13 regression: MultiCamera active viewport resolveRect + non-unit rig parallax projection
        const multiCamProj = await cdp.evaluate(async () => {
          const [{ MotionRigPanelController }, { MultiCamera }, { Camera }] = await Promise.all([
            import('/w12/motion-rig-panel.js'),
            import('/src/core/multi-camera.js'),
            import('/src/core/camera.js'),
          ]);
          const camL = new Camera({ x: 0, y: 0, zoom: 1 });
          const camR = new Camera({ x: 40, y: -20, zoom: 2 });
          const mc = new MultiCamera([
            { id: 'left', camera: camL, x: 0, y: 0, width: 0.5, height: 1, unit: 'normalized' },
            { id: 'right', camera: camR, x: 0.5, y: 0, width: 0.5, height: 1, unit: 'normalized' },
          ]);
          mc.setActiveViewport('right');
          const fakeStage = { width: 1920, height: 1080, fps: 60, camera: mc };
          const fakeCtx = {
            getStage: () => fakeStage,
            _stageDims: () => ({ width: 1920, height: 1080 }),
            _getRigParallax: () => 1,
            _currentTimeSec: () => 0,
          };
          const got = MotionRigPanelController.prototype._getCameraMatrix.call(fakeCtx, 0.5);
          const sub = camR.getTransformMatrix(960, 1080, 0, 0.5);
          const expected = [sub[0], sub[1], sub[2], sub[3], sub[4] + 960, sub[5]];
          return { got, expected };
        });
        assert.deepEqual(multiCamProj.got, multiCamProj.expected);

        // Switch to Wave 13 tab: adding a physics binding must preserve unsaved mood/space draft before Save
        // Seed custom retargetSource confidenceMin/fps/mapping first and verify Save preserves them!
        const seedRes = await fetch(`${srv.url}/api/motion/characters/hero_actor/pose`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': agentToken },
          body: JSON.stringify({
            retargetSource: { kind: 'video-pose', sourceRef: 'ref/seed.mp4', confidenceMin: 0.85, fps: 30, mapping: { nose: 'head' } },
          }),
        });
        assert.equal(seedRes.status, 200);
        const seedJson = await seedRes.json();
        await waitUntil(() => cdp.evaluate((seq) => (document.querySelector('.fm-w12-motion-rig-bar .fm-w12-motion-badge')?.textContent || '').includes(`seq:${seq}`), seedJson.motion.seq));
        await cdp.evaluate(() => document.getElementById('w12-motion-tab-wave13').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-motion-retarget-ref')?.value === 'ref/seed.mp4'));
        const w13DraftCheck = await cdp.evaluate(() => {
          document.getElementById('w12-motion-space').value = '2.5d';
          document.getElementById('w12-motion-space').dispatchEvent(new Event('change', { bubbles: true }));
          document.getElementById('w12-motion-beh-mood').value = 'excited';
          document.getElementById('w12-motion-beh-mood').dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w12-motion-phys-target').value = 'chalk_1';
          document.getElementById('w12-motion-add-phys-btn').click();
          return {
            space: document.getElementById('w12-motion-space').value,
            mood: document.getElementById('w12-motion-beh-mood').value,
            hasBinding: document.body.textContent.includes('chalk_1'),
          };
        });
        assert.deepEqual(w13DraftCheck, { space: '2.5d', mood: 'excited', hasBinding: true });
        await cdp.evaluate(() => {
          document.getElementById('w12-motion-retarget-ref').value = 'ref/clip01.mp4';
          document.getElementById('w12-motion-retarget-ref').dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('w12-motion-save-w13-btn').click();
        });
        await waitUntil(async () => {
          const j = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
          const ch0 = j.motion?.characters?.[0];
          return ch0?.space === '2.5d' && ch0?.physicsBindings?.length === 1 && ch0?.retargetSource?.sourceRef === 'ref/clip01.mp4';
        });
        const w13Saved = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
        assert.equal(w13Saved.motion.characters[0].retargetSource.confidenceMin, 0.85, 'Wave 13 Save must preserve retargetSource.confidenceMin');
        assert.equal(w13Saved.motion.characters[0].retargetSource.fps, 30, 'Wave 13 Save must preserve retargetSource.fps');
        assert.deepEqual(w13Saved.motion.characters[0].retargetSource.mapping, { nose: 'head' }, 'Wave 13 Save must preserve retargetSource.mapping');

        // Switch back to VI at 800x600 and verify single-row header with close × pinned top-right + screenshot #4
        await cdp.evaluate(() => {
          const langBtn = document.getElementById('lang-toggle-btn');
          if (langBtn) langBtn.click();
        });
        await cdp.setViewport(800, 600);
        await sleep(200);
        const headerCheck = await cdp.evaluate(() => {
          const bd = document.getElementById('w12-motion-backdrop');
          const modal = document.getElementById('w12-motion-modal');
          const hdr = document.querySelector('.fm-w12-motion-header');
          const close = document.getElementById('w12-motion-close-btn');
          const mr = modal.getBoundingClientRect();
          const hr = hdr.getBoundingClientRect();
          const cr = close.getBoundingClientRect();
          return {
            backdropPos: getComputedStyle(bd).position,
            modalFitsViewport: mr.left >= 0 && mr.right <= window.innerWidth + 1 && mr.top >= 0 && mr.bottom <= window.innerHeight + 1,
            headerHeight: hr.height,
            closeInsideRight: cr.right <= hr.right + 2 && cr.top >= hr.top - 2,
          };
        });
        assert.equal(headerCheck.backdropPos, 'fixed', `Backdrop must be fixed overlay, got ${headerCheck.backdropPos}`);
        assert.equal(headerCheck.modalFitsViewport, true, `Modal overflows 800x600 viewport: ${JSON.stringify(headerCheck)}`);
        assert.ok(headerCheck.headerHeight <= 60, `Header wrapped at 800x600: ${JSON.stringify(headerCheck)}`);
        assert.equal(headerCheck.closeInsideRight, true, `Close button clipped at 800x600: ${JSON.stringify(headerCheck)}`);
        // #14: Vietnamese w13Ready copy localized
        const w13BadgeText = await cdp.evaluate(() => document.querySelector('.fm-w12-motion-w13-badge')?.textContent || '');
        assert.ok(w13BadgeText.includes('Sẵn sàng Wave 13'), `Expected localized VI w13Ready badge, got: ${w13BadgeText}`);
        await maybeSaveScreenshot(cdp, 'w12m7_motion_800x600_vi.png');
        // #20/#22: zero horizontal body overflow across all 4 tabs at 800x600
        for (const tabId of ['rig', 'layers', 'actions', 'wave13']) {
          await cdp.evaluate((id) => document.getElementById(`w12-motion-tab-${id}`).click(), tabId);
          await sleep(60);
          const overflow = await cdp.evaluate(() => {
            const body = document.getElementById('w12-motion-body');
            return { scrollWidth: body.scrollWidth, clientWidth: body.clientWidth };
          });
          assert.ok(overflow.scrollWidth <= overflow.clientWidth + 1, `Tab ${tabId} overflows horizontally at 800x600: ${JSON.stringify(overflow)}`);
        }
        const pageExceptions = (cdp.getConsoleEvents?.() || []).filter((e) => e.kind === 'exception');
        for (const pe of pageExceptions) consoleErrors.push(pe.text || 'exception');
      });

      // 2. Verify live HTTP auth blocks destructive DELETE for agent
      const delAgentRes = await fetch(`${srv.url}/api/motion`, {
        method: 'DELETE',
        headers: { 'X-Fremion-Agent-Token': agentToken },
      });
      assert.equal(delAgentRes.status, 403);

      // 3. Verify fs.watch suppression emitted motion-updated and ZERO scene-reloaded!
      await sleep(350);
      assert.ok(sseEvents.includes('motion-updated'), `Expected motion-updated SSE, got: ${sseEvents.join(',')}`);
      assert.equal(sseEvents.includes('scene-reloaded'), false, `Unexpected scene-reloaded SSE: ${sseEvents.join(',')}`);

      // 4. Real Headless Render Parity: posed .motion.json from Studio UI differs from baseline & repeats bit-identically!
      const savedJson = await (await fetch(`${srv.url}/api/motion`, { headers: { 'X-Fremion-Agent-Token': agentToken } })).json();
      assert.equal(savedJson.motion.schema, 'fremion.motion/v2');
      assert.equal(savedJson.motion.enabled, true);
      assert.equal(savedJson.motion.characters[0].space, '2.5d');
      assert.equal(savedJson.motion.characters[0].retargetSource.sourceRef, 'ref/clip01.mp4');

      await fs.writeFile(path.join(sceneDir, 'motion-parity.motion.json'), JSON.stringify(savedJson.motion, null, 2), 'utf8');
      const [posed1] = await captureSceneFrames(parityScene, { frames: [0] });
      const [posed2] = await captureSceneFrames(parityScene, { frames: [0] });
      assert.notEqual(sha256(baselineFrame.buffer), sha256(posed1.buffer), 'Motion sidecar must change rendered pixels');
      assert.equal(sha256(posed1.buffer), sha256(posed2.buffer), 'Repeated render must be bit-identical');

      // Non-zero frame headless parity with active clip advancing across frames (#22)
      const [baselineF30] = await captureSceneFrames(parityScene, { frames: [30], motion: false });
      const [posedF30a] = await captureSceneFrames(parityScene, { frames: [30] });
      const [posedF30b] = await captureSceneFrames(parityScene, { frames: [30] });
      assert.notEqual(sha256(baselineF30.buffer), sha256(posedF30a.buffer), 'Frame 30 with motion sidecar must differ from baseline');
      assert.equal(sha256(posedF30a.buffer), sha256(posedF30b.buffer), 'Frame 30 repeat render must be bit-identical');

      // #9: prove server.js watches scene.motion.json directly (external edit triggers scene-reloaded)
      const externalMotionPath = path.join(sceneDir, 'scene.motion.json');
      const externalDoc = JSON.parse(await fs.readFile(externalMotionPath, 'utf8'));
      externalDoc.seq += 1;
      await fs.writeFile(externalMotionPath, `${JSON.stringify(externalDoc, null, 2)}\n`, 'utf8');
      await waitUntil(() => sseEvents.includes('scene-reloaded'), 5000);

      // #15: preview.png concurrency mutex returns 503 when a capture is already active
      const [prevA, prevB] = await Promise.all([
        fetch(`${srv.url}/api/motion/preview.png`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': agentToken },
          body: JSON.stringify({ frame: 0 }),
        }),
        fetch(`${srv.url}/api/motion/preview.png`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': agentToken },
          body: JSON.stringify({ frame: 0 }),
        }),
      ]);
      const statuses = [prevA.status, prevB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 503], `Expected concurrent preview.png statuses [200, 503], got ${statuses}`);

      // 5. Live end-to-end MCP `studio_character_capture_preview` against real Studio + Chrome
      const mcp = createMcpDispatcher({ url: srv.url, agentToken });
      const livePreview = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_character_capture_preview', arguments: { frame: 0, rigId: 'hero_actor' } },
      });
      assert.equal(livePreview.result.isError, undefined, `Live preview error: ${JSON.stringify(livePreview.result)}`);
      const livePng = Buffer.from(livePreview.result.content[0].data, 'base64');
      assert.deepEqual([...livePng.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.ok(livePng.byteLength > 1000);

      // 6. Real chunked renderSceneToMp4 with .motion.json sidecar
      const mp4Out = path.join(tmpRoot, 'chunked-motion.mp4');
      await renderSceneToMp4(parityScene, {
        outPath: mp4Out,
        startFrame: 0,
        endFrame: 11,
        width: 640,
        height: 360,
        chunks: true,
        chunkFrames: 6,
        cacheDir: path.join(tmpRoot, 'mp4-cache'),
        audio: false,
      });
      const mp4Stat = await fs.stat(mp4Out);
      assert.ok(mp4Stat.size > 1000, `Expected non-empty chunked MP4, got ${mp4Stat.size} bytes`);

      assert.deepEqual(consoleErrors, [], `Console exceptions encountered: ${consoleErrors.join('; ')}`);
    } finally {
      sseAc.abort();
      await sseTask.catch(() => {});
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });
});

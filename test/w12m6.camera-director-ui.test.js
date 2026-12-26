/**
 * W12-M6 (ADR-060): Headless Chrome CDP UI & Headless Render Parity test
 * for System 3 — Camera Director Workspace (2D + Wave 13 3D Camera Seam).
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
import { captureSceneFrames } from '../src/render/headless-renderer.js';
import { createDefaultCameraSidecar } from '../src/studio/w12/sidecars/camera-sidecar.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_W12M6_SCREENSHOT_DIR || '';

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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('W12-M6: Camera Director Workspace UI & Headless Render Parity (Headless Chrome CDP)', () => {
  it('exercises Camera Director modal, Bézier path overlay drag, shots, 3D seam, VI/EN responsiveness, and real captureSceneFrames parity', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m6-ui-'));
    const sceneDir = path.join(tmpRoot, 'scenes', 'w12m6-demo');
    await fs.mkdir(sceneDir, { recursive: true });
    await fs.symlink(path.join(REPO_ROOT, 'src'), path.join(tmpRoot, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    const sceneFile = path.join(sceneDir, 'scene.js');
    await fs.writeFile(
      sceneFile,
      [
        "import { TextNode, VectorPath, PALETTE } from '../../src/index.js';",
        "export const id = 'w12m6-demo';",
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 240;',
        'export function setup({ stage }) {',
        "  stage.add(VectorPath.rect(-340, -140, 680, 280, { id: 'hero_frame', fill: '#18181F', stroke: '#EAB308', strokeWidth: 3 }));",
        "  stage.add(new TextNode({ id: 'hero_title', text: 'Đạo diễn Máy quay'.normalize('NFC'), x: 0, y: -30, fontSize: 56, color: PALETTE.ink }));",
        "  stage.add(new TextNode({ id: 'hero_sub', text: 'Quỹ đạo Bézier & 3D Seam'.normalize('NFC'), x: 0, y: 50, fontSize: 28, color: '#A1A1AA' }));",
        "  stage.add(VectorPath.circle(-520, -240, 48, { id: 'orbit_dot_l', fill: '#60A5FA' }));",
        "  stage.add(VectorPath.circle(520, 240, 48, { id: 'orbit_dot_r', fill: '#EAB308' }));",
        '}',
        'export function evaluate() {}',
        'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
        '',
      ].join('\n'),
      'utf8',
    );

    const desktopToken = 'w12m6-desktop-token-1234';
    const srv = await startStudioServer(sceneFile, {
      port: 0,
      host: '127.0.0.1',
      watch: true,
      desktopMode: true,
      desktopToken,
      agentToken: 'w12m6-agent-token-1234',
      projectsRoot: path.join(tmpRoot, 'projects'),
      packagesRoot: path.join(tmpRoot, 'packages'),
      sessionRegistryPath: path.join(tmpRoot, 'sessions.json'),
    });

    const sseAc = new AbortController();
    const sseEvents = [];
    const sseReaderTask = (async () => {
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
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Runtime.enable');
        cdp.on?.('Runtime.exceptionThrown', (ev) => {
          consoleErrors.push(ev.exceptionDetails?.text || 'exception');
        });

        await cdp.setViewport(1440, 900);
        await cdp.navigate(srv.url);
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmReady === 'true'
          && Boolean(document.getElementById('w12-open-camera-director-btn'))
        )), 20000);

        // Verify .fm-toolbar single-row height <= 56px at 1440x900
        const tb1440 = await cdp.evaluate(() => {
          const tb = document.querySelector('.fm-toolbar');
          return tb ? tb.getBoundingClientRect().height : 0;
        });
        assert.ok(tb1440 > 0 && tb1440 <= 56, `Toolbar height at 1440x900 must be <= 56px, got ${tb1440}`);

        // Open Camera Director modal in VI via Inspector launcher button
        await cdp.evaluate(() => document.getElementById('w12-open-camera-director-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-cam-backdrop')?.hidden));

        // Verify role="dialog" and aria-modal="true"
        const a11yOk = await cdp.evaluate(() => {
          const dlg = document.getElementById('w12-cam-modal');
          return dlg?.getAttribute('role') === 'dialog' && dlg?.getAttribute('aria-modal') === 'true';
        });
        assert.equal(a11yOk, true);

        // Verify Tab / Shift+Tab focus trap stays inside #w12-cam-modal
        const trapWrapOk = await cdp.evaluate(() => {
          const dlg = document.getElementById('w12-cam-modal');
          const focusables = Array.from(dlg.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'))
            .filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);
          if (focusables.length < 2) return false;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          first.focus();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
          const wrappedBack = document.activeElement === last;
          last.focus();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true }));
          const wrappedForward = document.activeElement === first;
          return wrappedBack && wrappedForward;
        });
        assert.equal(trapWrapOk, true, 'Tab/Shift+Tab focus trap must wrap inside #w12-cam-modal');

        // Test Escape IME guard (isComposing must NOT close modal!)
        await cdp.evaluate(() => {
          const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
          document.dispatchEvent(ev);
        });
        await sleep(80);
        assert.equal(await cdp.evaluate(() => document.getElementById('w12-cam-backdrop').hidden), false, 'IME composing Escape must not close dialog');

        // Apply 'dolly-track' Bézier preset
        await cdp.evaluate(() => {
          document.querySelector('[data-preset-id="dolly-track"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(async () => {
          const r = await fetch('/api/camera', { cache: 'no-store' });
          const j = await r.json();
          return j?.camera?.enabled === true && j?.camera?.cameras?.[0]?.keyframes?.length === 3;
        }));
        await sleep(350);
        // Confirm NO fs.watch scene-reloaded toast fired after preset write (#2)
        const statusAfterPreset = await cdp.evaluate(() => document.getElementById('status-text')?.textContent || '');
        assert.equal(/Hot-reloaded scene\.camera\.json/i.test(statusAfterPreset), false, `Must not hot-reload camera sidecar on Studio write: ${statusAfterPreset}`);
        assert.ok(sseEvents.includes('camera-updated'), `Expected SSE camera-updated event, got: ${sseEvents.join(', ')}`);
        assert.equal(sseEvents.includes('scene-reloaded'), false, `Studio camera mutation must NOT trigger fs.watch scene-reloaded, got: ${sseEvents.join(', ')}`);

        // Enable Stage Camera Path Overlay and close modal to inspect & drag waypoint on Stage!
        await cdp.evaluate(() => {
          document.getElementById('w12-cam-overlay-toggle')?.click();
          document.getElementById('w12-cam-close-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => (
          document.getElementById('w12-cam-backdrop').hidden === true
          && !document.getElementById('w12-camera-path-overlay').hasAttribute('hidden')
          && document.querySelectorAll('.fm-w12-cam-waypoint-dot').length === 3
        )));
        await sleep(150);

        // Screenshot 1: Stage with interactive Bézier camera path + numbered waypoints + frustum!
        await maybeSaveScreenshot(cdp, 'w12m6_camera_path_1440x900_vi.png');

        // Drag waypoint #2 directly on Stage via CDP pointer/mouse events
        const wpBox = await cdp.evaluate(() => {
          const dots = document.querySelectorAll('.fm-w12-cam-waypoint-dot');
          const d = dots[1];
          if (!d) return null;
          const r = d.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, kfId: d.getAttribute('data-kf-id') };
        });
        assert.ok(wpBox && wpBox.kfId, 'Waypoint #2 must exist on Stage overlay');

        const beforeDoc = await cdp.evaluate(async () => (await (await fetch('/api/camera', { cache: 'no-store' })).json()).camera);
        const beforeKf = beforeDoc.cameras[0].keyframes.find((k) => k.id === wpBox.kfId);

        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: wpBox.x, y: wpBox.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: wpBox.x + 48, y: wpBox.y - 28, button: 'left' });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: wpBox.x + 48, y: wpBox.y - 28, button: 'left', clickCount: 1 });

        await waitUntil(() => cdp.evaluate(async (id, oldX) => {
          const j = await (await fetch('/api/camera', { cache: 'no-store' })).json();
          const kf = j.camera.cameras[0].keyframes.find((k) => k.id === id);
          return kf && Math.abs(kf.x - oldX) > 10;
        }, wpBox.kfId, beforeKf.x), 8000);

        // Pointercancel mid-drag must rollback waypoint and NOT send PATCH (#15)
        const docBeforeCancel = await cdp.evaluate(async () => (await (await fetch('/api/camera', { cache: 'no-store' })).json()).camera);
        const kfBeforeCancel = docBeforeCancel.cameras[0].keyframes.find((k) => k.id === wpBox.kfId);
        const wpBoxCancel = await cdp.evaluate((id) => {
          const d = document.querySelector(`.fm-w12-cam-waypoint-dot[data-kf-id="${id}"]`);
          const r = d.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, wpBox.kfId);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: wpBoxCancel.x, y: wpBoxCancel.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: wpBoxCancel.x + 60, y: wpBoxCancel.y - 40, button: 'left' });
        await cdp.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })));
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: wpBoxCancel.x + 60, y: wpBoxCancel.y - 40, button: 'left', clickCount: 1 });
        await sleep(100);
        const docAfterCancel = await cdp.evaluate(async () => (await (await fetch('/api/camera', { cache: 'no-store' })).json()).camera);
        assert.equal(docAfterCancel.seq, docBeforeCancel.seq, 'pointercancel must not persist drag PATCH');
        assert.equal(docAfterCancel.cameras[0].keyframes.find((k) => k.id === wpBox.kfId).x, kfBeforeCancel.x);

        // Right-click on waypoint must NOT start a drag, mutate coordinates, or open node context menu
        const afterDragDoc = await cdp.evaluate(async () => (await (await fetch('/api/camera', { cache: 'no-store' })).json()).camera);
        const afterDragKf = afterDragDoc.cameras[0].keyframes.find((k) => k.id === wpBox.kfId);
        const wpBoxAfter = await cdp.evaluate((id) => {
          const d = document.querySelector(`.fm-w12-cam-waypoint-dot[data-kf-id="${id}"]`);
          if (!d) return null;
          const r = d.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, wpBox.kfId);
        assert.ok(wpBoxAfter, 'Moved waypoint #2 must exist');
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: wpBoxAfter.x, y: wpBoxAfter.y, button: 'right', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: wpBoxAfter.x, y: wpBoxAfter.y, button: 'right', clickCount: 1 });
        await sleep(100);
        const afterRightClickDoc = await cdp.evaluate(async () => (await (await fetch('/api/camera', { cache: 'no-store' })).json()).camera);
        assert.equal(afterRightClickDoc.seq, afterDragDoc.seq, 'Right-click on waypoint must not fire PATCH');
        assert.equal(afterRightClickDoc.cameras[0].keyframes.find((k) => k.id === wpBox.kfId).x, afterDragKf.x);
        const menuOpen = await cdp.evaluate(() => {
          const m = document.querySelector('.fm-w12-context-menu');
          return Boolean(m && !m.hidden && m.offsetParent !== null);
        });
        assert.equal(menuOpen, false, 'Right-click on camera waypoint must not open node context menu');

        // Drag Bézier tangent knob (`data-handle="out"`) on Stage overlay and verify persistence
        const knobBox = await cdp.evaluate(() => {
          const knob = document.querySelector('.fm-w12-cam-tangent-knob[data-handle="out"]');
          if (!knob) return null;
          const r = knob.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, kfId: knob.getAttribute('data-kf-id') };
        });
        assert.ok(knobBox && knobBox.kfId, 'Bezier out tangent knob must exist on Stage overlay');
        const beforeKnobKf = afterRightClickDoc.cameras[0].keyframes.find((k) => k.id === knobBox.kfId);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: knobBox.x, y: knobBox.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: knobBox.x + 36, y: knobBox.y - 24, button: 'left' });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: knobBox.x + 36, y: knobBox.y - 24, button: 'left', clickCount: 1 });
        await waitUntil(() => cdp.evaluate(async (id, oldDx) => {
          const j = await (await fetch('/api/camera', { cache: 'no-store' })).json();
          const kf = j.camera.cameras[0].keyframes.find((k) => k.id === id);
          return kf && Math.abs(kf.outHandle.dx - oldDx) > 10;
        }, knobBox.kfId, beforeKnobKf.outHandle.dx), 8000);

        // Re-open Camera Director -> verify Keyframes tab exposes editable handle inputs
        await cdp.evaluate(() => document.getElementById('w12-open-camera-director-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('w12-cam-backdrop').hidden));
        await cdp.evaluate(() => document.getElementById('w12-cam-tab-keyframes').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-cam-kfox-0'))));
        await cdp.evaluate(() => {
          const ox = document.getElementById('w12-cam-kfox-0');
          ox.value = '145';
          const row = document.querySelector('[data-kf-row]');
          const buttons = Array.from(row.querySelectorAll('button'));
          buttons[1]?.click(); // Save
        });
        await waitUntil(() => cdp.evaluate(async () => {
          const j = await (await fetch('/api/camera', { cache: 'no-store' })).json();
          return j.camera.cameras[0].keyframes[0].outHandle.dx === 145;
        }), 8000);

        // Verify inline confirmation on keyframe deletion (#15)
        await cdp.evaluate(() => document.getElementById('w12-cam-kf-del-0')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-cam-kf-del-yes-0'))));
        // Cancel deletion via Escape and confirm keyframe still exists
        await cdp.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('[data-kf-row]').length === 3 && !document.getElementById('w12-cam-kf-del-yes-0')));

        // Create secondary camera -> switch to Shots & Cuts tab -> add shot -> edit shot easing
        await cdp.evaluate(() => document.getElementById('w12-cam-tab-cameras').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-cam-new-btn'))));
        await cdp.evaluate(() => document.getElementById('w12-cam-new-btn').click());
        await waitUntil(() => cdp.evaluate(async () => {
          const j = await (await fetch('/api/camera', { cache: 'no-store' })).json();
          return j.camera.cameras.length === 2;
        }));
        await cdp.evaluate(() => document.getElementById('w12-cam-tab-shots').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-cam-add-shot-btn'))));
        await cdp.evaluate(() => document.getElementById('w12-cam-add-shot-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('[data-shot-row]').length === 1));
        await cdp.evaluate(() => {
          const easeSel = document.getElementById('w12-cam-sh-ease-0');
          easeSel.value = 'expo.out';
          const row = document.querySelector('[data-shot-row]');
          row.querySelectorAll('button')[1]?.click(); // Save
        });
        await waitUntil(() => cdp.evaluate(async () => {
          const j = await (await fetch('/api/camera', { cache: 'no-store' })).json();
          return j.camera.shots[0]?.easing === 'expo.out';
        }), 8000);
        await sleep(120);

        // Screenshot 2: Camera Director modal — Shots & Cuts tab in VI at 1440x900
        await maybeSaveScreenshot(cdp, 'w12m6_camera_shots_1440x900_vi.png');

        // Verify EN locale + 1280x720 + 3D Camera Seam tab
        await cdp.setViewport(1280, 720);
        await cdp.evaluate(() => {
          document.getElementById('lang-toggle-btn')?.click();
          document.getElementById('w12-cam-tab-3d')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-cam-3d-proj'))));
        const tb1280 = await cdp.evaluate(() => document.querySelector('.fm-toolbar')?.getBoundingClientRect().height || 0);
        assert.ok(tb1280 > 0 && tb1280 <= 56, `Toolbar height at 1280x720 must be <= 56px, got ${tb1280}`);

        // Switch projection to perspective3d and save
        await cdp.evaluate(() => {
          const sel = document.getElementById('w12-cam-3d-proj');
          sel.value = 'perspective3d';
          document.getElementById('w12-cam-save-3d-btn').click();
        });
        await waitUntil(() => cdp.evaluate(async () => {
          const j = await (await fetch('/api/camera', { cache: 'no-store' })).json();
          const active = j.camera.cameras.find((c) => c.id === j.camera.activeCameraId);
          return active?.projection === 'perspective3d';
        }));
        await sleep(120);

        // Screenshot 3: 3D Camera Seam tab in EN at 1280x720
        await maybeSaveScreenshot(cdp, 'w12m6_camera_3d_seam_1280x720_en.png');

        // Verify VI responsive layout at 800x600 (zero horizontal overflow, tb <= 56)
        await cdp.setViewport(800, 600);
        await cdp.evaluate(() => {
          document.getElementById('lang-toggle-btn')?.click();
          document.getElementById('w12-cam-tab-cameras')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-cam-tr-zoom'))));
        await sleep(120);
        const resp800 = await cdp.evaluate(() => ({
          tbHeight: document.querySelector('.fm-toolbar')?.getBoundingClientRect().height || 0,
          modalOverflow: (() => {
            const b = document.getElementById('w12-cam-body');
            return b ? b.scrollWidth > b.clientWidth + 2 : false;
          })(),
          closePinnedTopRight: (() => {
            const hdr = document.querySelector('.fm-w12-cam-header')?.getBoundingClientRect();
            const title = document.getElementById('w12-cam-title')?.getBoundingClientRect();
            const btn = document.getElementById('w12-cam-close-btn')?.getBoundingClientRect();
            if (!hdr || !title || !btn) return false;
            return btn.right <= hdr.right + 2 && btn.top >= hdr.top - 2 && btn.top < title.bottom + 8;
          })(),
        }));
        assert.ok(resp800.tbHeight > 0 && resp800.tbHeight <= 56, `Toolbar height at 800x600 must be <= 56px, got ${resp800.tbHeight}`);
        assert.equal(resp800.modalOverflow, false, 'Camera Director modal must not overflow horizontally at 800x600');
        assert.equal(resp800.closePinnedTopRight, true, 'Close button × must stay pinned top-right at 800x600');

        // Screenshot 4: Camera Director responsive layout at 800x600 in VI
        await maybeSaveScreenshot(cdp, 'w12m6_camera_800x600_vi.png');

        // Exercise inline confirmation reset (DELETE /api/camera)
        await cdp.evaluate(() => document.getElementById('w12-cam-reset-btn').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-cam-reset-confirm-yes'))));
        await cdp.evaluate(() => document.getElementById('w12-cam-reset-confirm-yes').click());
        await waitUntil(() => cdp.evaluate(async () => {
          const j = await (await fetch('/api/camera', { cache: 'no-store' })).json();
          return j.camera.enabled === false && j.camera.cameras.length === 1 && j.camera.shots.length === 0;
        }), 8000);
      }, { width: 1440, height: 900 });

      assert.equal(consoleErrors.length, 0, `Unexpected browser exceptions: ${consoleErrors.join(' | ')}`);

      // Live HTTP X-Fremion-Agent-Token auth enforcement against real server.js (#1)
      const agentHeaders = {
        'Content-Type': 'application/json',
        'X-Fremion-Agent-Token': 'w12m6-agent-token-1234',
      };
      const seedRes = await fetch(`${srv.url}/api/camera/keyframes`, {
        method: 'POST',
        headers: agentHeaders,
        body: JSON.stringify({ id: 'kf_live_1', cameraId: 'cam_main', frame: 10, x: 5, y: 5 }),
      });
      assert.equal(seedRes.status, 201);
      const rDisable = await fetch(`${srv.url}/api/camera`, {
        method: 'PATCH',
        headers: agentHeaders,
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(rDisable.status, 403);
      const rDisableCam = await fetch(`${srv.url}/api/camera`, {
        method: 'PATCH',
        headers: agentHeaders,
        body: JSON.stringify({ camera: { id: 'cam_main', enabled: false } }),
      });
      assert.equal(rDisableCam.status, 403);
      const rOmitKf = await fetch(`${srv.url}/api/camera`, {
        method: 'PATCH',
        headers: agentHeaders,
        body: JSON.stringify({ cameras: [{ id: 'cam_main', name: 'Attempt Wipe' }] }),
      });
      assert.equal(rOmitKf.status, 403);
      const rReplacePreset = await fetch(`${srv.url}/api/camera/presets/apply`, {
        method: 'POST',
        headers: agentHeaders,
        body: JSON.stringify({ presetId: 'reveal-pan', replace: true }),
      });
      assert.equal(rReplacePreset.status, 403);
      const rAppendPreset = await fetch(`${srv.url}/api/camera/presets/apply`, {
        method: 'POST',
        headers: agentHeaders,
        body: JSON.stringify({ presetId: 'reveal-pan', startFrame: 60, endFrame: 120 }),
      });
      assert.equal(rAppendPreset.status, 200);
      const appendBody = await rAppendPreset.json();
      assert.equal(appendBody.camera.cameras[0].keyframes.length, 3, 'Agent preset apply without replace must append non-destructively');
      assert.equal(sseEvents.includes('scene-reloaded'), false, 'Live HTTP agent camera writes must not trigger fs.watch scene-reloaded');

      // Real headless render parity test: baseline vs zoomed/panned .camera.json
      const parityScene = path.join(sceneDir, 'cam-parity.js');
      const idxHref = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
      await fs.writeFile(
        parityScene,
        [
          `import { VectorPath } from '${idxHref}';`,
          "export const id = 'w12m6-cam-parity';",
          'export const width = 640;',
          'export const height = 360;',
          'export const fps = 30;',
          'export const durationInFrames = 30;',
          'export function setup({ stage }) {',
          "  stage.add(VectorPath.rect(-120, -70, 240, 140, { id: 'card_main', fill: '#18181F', stroke: '#EAB308', strokeWidth: 4 }));",
          '}',
          'export function evaluate() {}',
          'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
          '',
        ].join('\n'),
        'utf8',
      );
      const baseFrames = await captureSceneFrames(parityScene, {
        frames: [0],
        camera: false,
      });
      const camDoc = createDefaultCameraSidecar(1);
      camDoc.enabled = true;
      camDoc.cameras[0].transform = { x: 110, y: -55, zoom: 1.85, rotation: 0.14 };

      const camFramesA = await captureSceneFrames(parityScene, {
        frames: [0],
        camera: camDoc,
      });
      const camFramesB = await captureSceneFrames(parityScene, {
        frames: [0],
        camera: camDoc,
      });

      const hashBase = sha256(baseFrames[0].buffer);
      const hashCamA = sha256(camFramesA[0].buffer);
      const hashCamB = sha256(camFramesB[0].buffer);

      assert.notEqual(hashBase, hashCamA, 'Headless render MUST reflect .camera.json zoom/pan/rotation transform');
      assert.equal(hashCamA, hashCamB, 'Headless render with identical .camera.json MUST be bit-identical across runs');

      // Real headless render parity test on a Viewport3D / Camera3D scene (Wave 13 3D seam!)
      const parity3dScene = path.join(sceneDir, 'cam3d-parity.js');
      await fs.writeFile(
        parity3dScene,
        [
          `import { Viewport3D, Camera3D, ThreeDAxes, ParametricSurface3D } from '${idxHref}';`,
          "export const id = 'w12m6-cam3d-parity';",
          'export const width = 640;',
          'export const height = 360;',
          'export const fps = 30;',
          'export const durationInFrames = 30;',
          'export function setup({ stage }) {',
          "  const cam3d = new Camera3D({ phi: 1.15, theta: -0.6, distance: 8, projection: 'perspective', target: [0, 0, 0] });",
          "  const vp = new Viewport3D({ id: 'vp_main', camera3d: cam3d, width: 600, height: 320, borderColor: '#32323A', borderWidth: 1 });",
          "  vp.add3D(new ThreeDAxes({ xRange: [-2.5, 2.5, 1], yRange: [-2.5, 2.5, 1], zRange: [-1.5, 1.5, 1] }));",
          "  vp.add3D(new ParametricSurface3D({ fn: (u, v) => [u, v, 0.45 * Math.cos(u) * Math.sin(v)], uRange: [-2, 2], vRange: [-2, 2], uSteps: 10, vSteps: 10, fill: '#60A5FA', stroke: '#F5F5F7' }));",
          '  stage.add(vp);',
          '}',
          'export function evaluate() {}',
          'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
          '',
        ].join('\n'),
        'utf8',
      );
      const base3d = await captureSceneFrames(parity3dScene, { frames: [0], camera: false });
      const perspDoc = createDefaultCameraSidecar(1);
      perspDoc.enabled = true;
      perspDoc.cameras[0].projection = 'perspective3d';
      perspDoc.cameras[0].camera3d = {
        controlMode: 'orbit',
        pos3d: [9, -5, 4],
        target3d: [0, 0, 0],
        up3d: [0, 0, 1],
        fovDeg: 40,
        near: 0.25,
        far: 500,
        orbit: { azimuthDeg: 55, elevationDeg: 35, distance: 10.5 },
      };
      const orthoDoc = structuredClone(perspDoc);
      orthoDoc.cameras[0].projection = 'orthographic3d';

      const perspFramesA = await captureSceneFrames(parity3dScene, { frames: [0], camera: perspDoc });
      const perspFramesB = await captureSceneFrames(parity3dScene, { frames: [0], camera: perspDoc });
      const orthoFrames = await captureSceneFrames(parity3dScene, { frames: [0], camera: orthoDoc });

      const h3dBase = sha256(base3d[0].buffer);
      const h3dPerspA = sha256(perspFramesA[0].buffer);
      const h3dPerspB = sha256(perspFramesB[0].buffer);
      const h3dOrtho = sha256(orthoFrames[0].buffer);

      assert.notEqual(h3dBase, h3dPerspA, 'Headless 3D render MUST reflect perspective3d .camera.json orbit');
      assert.equal(h3dPerspA, h3dPerspB, 'Headless 3D render with identical perspective3d .camera.json MUST be bit-identical');
      assert.notEqual(h3dPerspA, h3dOrtho, 'Headless 3D render MUST distinguish orthographic3d from perspective3d');
    } finally {
      sseAc.abort();
      await sseReaderTask;
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
    }
  });
});

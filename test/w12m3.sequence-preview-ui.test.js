/**
 * W12-M3 (ADR-057): Headless Chrome CDP UI & responsive integration test
 * for System 7 (Sequence & Shot Manager) + System 11 (Preview & Playback Theater).
 * Runs in CI `linux-integration`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_W12M3_SCREENSHOT_DIR || '';
const BASE_SCENE = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');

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

describe('W12-M3: Sequence Manager & Preview Theater UI (Headless Chrome CDP)', () => {
  it('supports Sequence CRUD, batch, continuity jump, Preview Theater transport, A/B wipe, Theater mode, Jump to Edit, VI/EN & 1440/1280/800 single-line topbar', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m3-ui-'));
    const projectsRoot = path.join(tmpRoot, 'projects');
    const packagesRoot = path.join(tmpRoot, 'packages');
    const registryPath = path.join(tmpRoot, 'sessions.json');
    const srcLinkPath = path.join(tmpRoot, 'src');
    await fs.mkdir(projectsRoot, { recursive: true });
    await fs.mkdir(packagesRoot, { recursive: true });
    await fs.symlink(path.join(REPO_ROOT, 'src'), srcLinkPath, process.platform === 'win32' ? 'junction' : 'dir');

    const srv = await startStudioServer(BASE_SCENE, {
      port: 0,
      host: '127.0.0.1',
      desktopMode: true,
      desktopToken: 'w12m3-desktop-token-1234',
      agentToken: 'w12m3-agent-token-1234',
      projectsRoot,
      packagesRoot,
      sessionRegistryPath: registryPath,
    });

    const consoleErrors = [];

    try {
      await srv.projectStore.createProject({
        slug: 'giai-tich-tap-1',
        title: 'Giải tích — Tập 1: Đạo hàm',
        description: 'Trình tự nhiều cảnh quay minh họa khái niệm đạo hàm.',
        template: 'calculus_riemann',
        tags: ['giải-tích', 'sequence'],
        pinned: true,
      });

      const { chapter: ch1 } = await srv.sequenceStore.addChapter('giai-tich-tap-1', {
        title: 'Hồi 1 — Câu hỏi mở đầu',
        color: '#EAB308',
      });
      const initSeq = await srv.sequenceStore.getSequence('giai-tich-tap-1');
      await srv.sequenceStore.updateShot('giai-tich-tap-1', initSeq.shots[0].id, {
        title: 'Cảnh 1: Tốc độ tức thời',
        chapterId: ch1.id,
        status: 'animating',
        goal: 'Đặt câu hỏi trung tâm bằng hình ảnh',
        tags: ['hook', 'obsidian'],
      });
      await srv.sequenceStore.addShot('giai-tich-tap-1', {
        title: 'Cảnh 2: Tiếp tuyến & Giới hạn',
        shotSlug: 'shot-tangent',
        scaffoldTemplate: 'manim_proof',
        chapterId: ch1.id,
        durationFrames: 240,
        fps: 60,
        transitionIn: { type: 'fade', durationFrames: 30 },
        status: 'review',
        goal: 'Chuyển từ dây cung sang tiếp tuyến',
        tags: ['proof'],
      });
      await srv.sequenceStore.addShot('giai-tich-tap-1', {
        title: 'Cảnh 3: Lỗi FPS test',
        sceneRelPath: 'scene.js',
        durationFrames: 120,
        fps: 30, // triggers fps-mismatch warning for continuity audit UI test
        transitionIn: { type: 'dipToBlack', durationFrames: 15 },
        status: 'draft',
      });

      await withCdpBrowser(async (cdp) => {
        await cdp.send('Runtime.enable');
        cdp.on?.('Runtime.exceptionThrown', (ev) => {
          consoleErrors.push(ev?.exceptionDetails?.text || 'Runtime exception');
        });
        cdp.on?.('Runtime.consoleAPICalled', (ev) => {
          if (ev?.type === 'error') {
            consoleErrors.push(ev.args?.map((a) => a.value || a.description).join(' ') || 'console.error');
          }
        });

        await cdp.setViewport(1440, 900);
        await cdp.navigate(`${srv.url}/?view=home`);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 20000);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-open-sequence="giai-tich-tap-1"]'))), 10000);

        // 1. Open Sequence Manager from Project Home row
        await cdp.evaluate(() => document.querySelector('[data-open-sequence="giai-tich-tap-1"]').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('sequence-workspace')?.hidden && document.querySelectorAll('.fm-seq-shot-card').length === 3), 10000);

        // Continuity audit expandable issue list & jump
        await cdp.evaluate(() => document.getElementById('seq-continuity-toggle-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('seq-continuity-issues'))), 5000);
        const issueCount = await cdp.evaluate(() => document.querySelectorAll('.fm-seq-issue-row').length);
        assert.ok(issueCount >= 1, 'Expected continuity issues including fps-mismatch');

        await sleep(150);
        await maybeSaveScreenshot(cdp, 'w12m3_sequence_1440x900_vi.png');

        // Reorder test (move first shot down)
        const orderBefore = await cdp.evaluate(() => [...document.querySelectorAll('.fm-seq-shot-card')].map((el) => el.dataset.shotId));
        await cdp.evaluate((id) => document.querySelector(`[data-shot-down="${id}"]`).click(), orderBefore[0]);
        await waitUntil(async () => {
          const cur = await cdp.evaluate(() => [...document.querySelectorAll('.fm-seq-shot-card')].map((el) => el.dataset.shotId));
          return cur[0] !== orderBefore[0];
        }, 8000);

        // Add Chapter via UI modal
        await cdp.evaluate(() => document.getElementById('seq-add-chapter-btn').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('seq-chapter-modal'))), 5000);
        await cdp.evaluate(() => {
          document.getElementById('seq-ch-title').value = 'Hồi 2 — Tổng kết';
          document.getElementById('seq-ch-save-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('.fm-seq-chapter[data-chapter-id]').length === 2), 8000);

        // Batch select 2 shots (asserting focus stays on toggled checkbox) & apply status 'approved'
        const firstCheckId = await cdp.evaluate(() => document.querySelectorAll('[data-shot-check]')[0].dataset.shotCheck);
        await cdp.evaluate(() => document.querySelectorAll('[data-shot-check]')[0].click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('seq-batch-bar'))), 5000);
        const focusedAfterCheck = await cdp.evaluate(() => document.activeElement?.dataset?.shotCheck || null);
        assert.equal(focusedAfterCheck, firstCheckId, 'Checkbox focus must be preserved after toggling');
        await cdp.evaluate(() => document.querySelectorAll('[data-shot-check]')[1].click());
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('[data-shot-check]:checked').length === 2), 5000);
        await cdp.evaluate(() => {
          document.getElementById('seq-batch-status').value = 'approved';
          document.getElementById('seq-batch-apply-btn').click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('.fm-seq-status-pill.is-approved').length >= 2), 8000);

        // Test Open Shot in Stage button (catches ReferenceError: projectId is not defined!)
        // Explicitly open the scaffolded shot-tangent shot so we verify portable ../../../src/index.js import works too!
        const openShotBtnId = await cdp.evaluate(() => {
          const cards = [...document.querySelectorAll('.fm-seq-shot-card')];
          const tangentCard = cards.find((c) => c.textContent?.includes('shot-tangent'));
          return tangentCard?.querySelector('[data-shot-open]')?.dataset?.shotOpen || cards[0]?.querySelector('[data-shot-open]')?.dataset?.shotOpen;
        });
        await cdp.evaluate((id) => document.querySelector(`[data-shot-open="${id}"]`).click(), openShotBtnId);
        await waitUntil(() => cdp.evaluate(() => (
          document.documentElement.dataset.fmWorkspaceMode === 'stage'
          && document.getElementById('sequence-workspace')?.hidden
          && document.documentElement.dataset.fmReady === 'true'
          && (document.getElementById('scene-title')?.textContent || '').includes('shot-tangent')
        )), 15000);
        const openedSceneInfo = await cdp.evaluate(async () => {
          const r = await fetch('/api/scene').then((res) => res.json()).catch(() => ({}));
          return {
            apiId: r?.id || '',
            apiRelPath: r?.relPath || '',
            title: document.getElementById('scene-title')?.textContent || '',
            meta: document.getElementById('scene-meta')?.textContent || '',
          };
        });
        assert.ok(openedSceneInfo.apiId.includes('shot-tangent') || openedSceneInfo.apiId.includes('shot_tangent') || openedSceneInfo.apiRelPath.includes('shot-tangent'), `Expected Stage to open scaffolded shot-tangent scene, got ${JSON.stringify(openedSceneInfo)}`);
        assert.ok(openedSceneInfo.title.includes('shot-tangent'), `Expected Stage UI title to update to shot-tangent, got ${JSON.stringify(openedSceneInfo)}`);

        // Re-open Sequence Manager to launch Preview Theater in sequence scope
        await cdp.evaluate(() => document.getElementById('mode-home-btn').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-open-sequence="giai-tich-tap-1"]'))), 10000);
        await cdp.evaluate(() => document.querySelector('[data-open-sequence="giai-tich-tap-1"]').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('sequence-workspace')?.hidden && document.querySelectorAll('.fm-seq-shot-card').length === 3), 10000);

        // 2. Click "Xem toàn bộ" -> Preview Theater in sequence scope
        await cdp.evaluate(() => document.getElementById('seq-preview-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'preview' && !document.getElementById('preview-workspace')?.hidden), 10000);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('preview-frame-box'))), 8000);
        await sleep(250);

        // Verify scope sequence & shot badge + non-black live canvas pixels + project sequence NOT overwritten
        const seqInfoInPreview = await cdp.evaluate(() => ({
          scopeActive: document.getElementById('preview-scope-sequence')?.classList.contains('is-active'),
          shotBadge: document.getElementById('preview-shot-badge')?.textContent || '',
          segCount: document.querySelectorAll('.fm-preview-shot-seg').length,
        }));
        assert.equal(seqInfoInPreview.scopeActive, true, 'Preview should open in sequence scope');
        assert.equal(seqInfoInPreview.segCount, 3, 'Preview must keep all 3 project sequence shots (not overwrite with standalone /api/sequence/active)');
        await cdp.evaluate(() => {
          const tc = document.getElementById('preview-timecode-input');
          tc.value = '180f';
          tc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await sleep(200);
        // Verify strict timecode rejection leaves valid frame intact
        await cdp.evaluate(() => {
          const tc = document.getElementById('preview-timecode-input');
          tc.value = '00:00:01:99';
          tc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        const badTcBadge = await cdp.evaluate(() => document.getElementById('preview-frame-badge')?.textContent || '');
        assert.ok(badTcBadge.startsWith('180 /'), `Invalid timecode 00:00:01:99 must be rejected, got "${badTcBadge}"`);

        // Verify 5 transport button aria-labels wired
        const transportLabels = await cdp.evaluate(() => ({
          back: document.getElementById('preview-step-back')?.getAttribute('aria-label') || '',
          fwd: document.getElementById('preview-step-fwd')?.getAttribute('aria-label') || '',
          j: document.getElementById('preview-shuttle-j')?.getAttribute('aria-label') || '',
          k: document.getElementById('preview-shuttle-k')?.getAttribute('aria-label') || '',
          l: document.getElementById('preview-shuttle-l')?.getAttribute('aria-label') || '',
        }));
        for (const [k, v] of Object.entries(transportLabels)) {
          assert.ok(v.length > 0, `Transport button "${k}" must have aria-label`);
        }
        const nonBgPixels = await cdp.evaluate(() => {
          const c = document.getElementById('preview-mirror-canvas');
          if (!c || c.width === 0 || c.height === 0) return 0;
          const ctx = c.getContext('2d');
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          let count = 0;
          for (let i = 0; i < data.length; i += 64) {
            if (data[i] > 20 || data[i + 1] > 20 || data[i + 2] > 24) count += 1;
          }
          return count;
        });
        assert.ok(nonBgPixels > 20, `Expected preview canvas to render live scene pixels, got ${nonBgPixels}`);
        await maybeSaveScreenshot(cdp, 'w12m3_preview_1440x900_vi.png');

        // Switch to Scene scope & test transport: +1f, timecode input, In/Out loop
        await cdp.evaluate(() => document.getElementById('preview-scope-scene').click());
        await cdp.evaluate(() => document.getElementById('preview-step-fwd').click());
        await cdp.evaluate(() => {
          const tc = document.getElementById('preview-timecode-input');
          tc.value = '45f';
          tc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await sleep(100);
        const frameAfterTc = await cdp.evaluate(() => document.getElementById('preview-frame-badge')?.textContent || '');
        assert.ok(frameAfterTc.startsWith('45 /'), `Expected frame badge to start with "45 /", got "${frameAfterTc}"`);

        // Set In / Out loop & verify live playback wraps instead of bouncing past O
        await cdp.evaluate(() => document.getElementById('preview-set-in').click());
        await cdp.evaluate(() => {
          const tc = document.getElementById('preview-timecode-input');
          tc.value = '60f';
          tc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await cdp.evaluate(() => document.getElementById('preview-set-out').click());
        const ioText = await cdp.evaluate(() => document.getElementById('preview-io-readout')?.textContent || '');
        assert.equal(ioText, 'I:45 O:60');

        await cdp.evaluate(() => {
          const tc = document.getElementById('preview-timecode-input');
          tc.value = '45f';
          tc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          document.getElementById('preview-loop-btn').click();
          document.getElementById('preview-play-btn').click();
        });
        await sleep(500);
        const loopCheck = await cdp.evaluate(() => {
          const txt = document.getElementById('preview-frame-badge')?.textContent || '0 / 0';
          return parseInt(txt, 10);
        });
        await cdp.evaluate(() => document.getElementById('preview-play-btn').click());
        assert.ok(loopCheck >= 45 && loopCheck <= 60, `I/O loop must wrap inside [45, 60], got frame ${loopCheck}`);

        // Restore O=90 readout check expectation isn't needed; verify quality 0.5x resizes #fm-stage buffer properly!
        await cdp.evaluate(() => {
          const q = document.getElementById('preview-quality-select');
          q.value = '0.5';
          q.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const fidelityText = await cdp.evaluate(() => document.getElementById('preview-fidelity-note')?.textContent || '');
        assert.ok(fidelityText.includes('0.5x'));
        const stageDims05 = await cdp.evaluate(() => {
          const c = document.getElementById('fm-stage');
          return { w: c?.width || 0, h: c?.height || 0 };
        });
        assert.equal(stageDims05.w, 960, `0.5x proxy must resize #fm-stage.width to 960, got ${stageDims05.w}`);
        assert.equal(stageDims05.h, 540, `0.5x proxy must resize #fm-stage.height to 540, got ${stageDims05.h}`);

        // Verify 9:16 aspect centers math mirror vertically inside letterboxed box
        await cdp.evaluate(() => {
          const a = document.getElementById('preview-aspect-select');
          a.value = '9:16';
          a.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await sleep(80);
        const mathY916 = await cdp.evaluate(() => parseFloat(document.getElementById('preview-math-mirror')?.style.getPropertyValue('--fm-math-y') || '0'));
        assert.ok(mathY916 > 10, `Expected 9:16 letterboxed math mirror to center vertically (--fm-math-y > 10), got ${mathY916}`);
        await cdp.evaluate(() => {
          const a = document.getElementById('preview-aspect-select');
          a.value = '16:9';
          a.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await sleep(80);

        // Capture A reference, scrub to frame 120, test BOTH range input AND pointer drag on wipe divider
        await cdp.evaluate(() => document.getElementById('preview-capture-a-btn').click());
        await cdp.evaluate(() => {
          const tc = document.getElementById('preview-timecode-input');
          tc.value = '120f';
          tc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          const wr = document.getElementById('preview-wipe-range');
          wr.value = '62';
          wr.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const abActive = await cdp.evaluate(() => ({
          hasClass: document.getElementById('preview-frame-box')?.classList.contains('is-ab-active'),
          dividerVisible: !document.getElementById('preview-wipe-divider')?.hidden,
          wipePct: document.getElementById('preview-frame-box')?.style.getPropertyValue('--fm-wipe-pct'),
          hasBClip: Boolean(document.getElementById('preview-math-b-clip')),
        }));
        assert.equal(abActive.hasClass, true);
        assert.equal(abActive.dividerVisible, true);
        assert.equal(abActive.wipePct, '62%');
        assert.equal(abActive.hasBClip, true);

        // Pointer drag wipe divider to ~35% and back to 62%
        await cdp.evaluate(() => {
          const box = document.getElementById('preview-frame-box');
          const r = box.getBoundingClientRect();
          box.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + r.width * 0.62, clientY: r.top + r.height / 2, pointerId: 1, bubbles: true }));
          box.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + r.width * 0.35, clientY: r.top + r.height / 2, pointerId: 1, bubbles: true }));
          box.dispatchEvent(new PointerEvent('pointerup', { clientX: r.left + r.width * 0.35, clientY: r.top + r.height / 2, pointerId: 1, bubbles: true }));
        });
        const draggedPct = await cdp.evaluate(() => parseInt(document.getElementById('preview-frame-box')?.style.getPropertyValue('--fm-wipe-pct') || '0', 10));
        assert.ok(draggedPct >= 33 && draggedPct <= 37, `Expected pointer-dragged wipe near 35%, got ${draggedPct}%`);
        await cdp.evaluate(() => {
          const wr = document.getElementById('preview-wipe-range');
          wr.value = '62';
          wr.dispatchEvent(new Event('input', { bubbles: true }));
        });

        // Theater toggle (CSS fallback works cleanly in headless)
        await cdp.evaluate(() => document.getElementById('preview-theater-btn').click());
        assert.equal(await cdp.evaluate(() => document.getElementById('preview-workspace')?.classList.contains('is-theater')), true);
        await cdp.evaluate(() => document.getElementById('preview-theater-btn').click());
        assert.equal(await cdp.evaluate(() => document.getElementById('preview-workspace')?.classList.contains('is-theater')), false);

        // Check 1440x900 VI toolbar height
        const resp1440Vi = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const btns = [...document.querySelectorAll('#workspace-mode-toggle .fm-mode-btn')].map((b) => b.getBoundingClientRect());
          return {
            toolbarH: toolbar.height,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            sameLine: btns.every((r) => Math.abs(r.top - btns[0].top) <= 2),
          };
        });
        assert.equal(resp1440Vi.sameLine, true);
        assert.ok(resp1440Vi.toolbarH <= 56, `Toolbar too tall at 1440x900 VI: ${resp1440Vi.toolbarH}px`);
        assert.equal(resp1440Vi.overflowX, false);

        // Toggle EN language at 1440x900
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(150);
        const resp1440En = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const btns = [...document.querySelectorAll('#workspace-mode-toggle .fm-mode-btn')].map((b) => b.getBoundingClientRect());
          return {
            toolbarH: toolbar.height,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            sameLine: btns.every((r) => Math.abs(r.top - btns[0].top) <= 2),
            boardLabel: document.getElementById('mode-board-btn')?.textContent?.trim(),
          };
        });
        assert.equal(resp1440En.sameLine, true);
        assert.ok(resp1440En.toolbarH <= 56, `Toolbar too tall at 1440x900 EN: ${resp1440En.toolbarH}px`);
        assert.equal(resp1440En.overflowX, false);
        assert.equal(resp1440En.boardLabel, 'Board');

        // 1280x720 EN (and capture A/B screenshot)
        await cdp.setViewport(1280, 720);
        await sleep(200);
        const resp1280 = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const modeToggle = document.getElementById('workspace-mode-toggle').getBoundingClientRect();
          const btns = [...document.querySelectorAll('#workspace-mode-toggle .fm-mode-btn')].map((b) => b.getBoundingClientRect());
          return {
            toolbarH: toolbar.height,
            toolbarRight: toolbar.right,
            modeRight: modeToggle.right,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            sameLine: btns.every((r) => Math.abs(r.top - btns[0].top) <= 2),
            boardLabel: document.getElementById('mode-board-btn')?.textContent?.trim(),
          };
        });
        assert.equal(resp1280.sameLine, true, 'All 4 mode buttons must stay on ONE line at 1280x720 EN');
        assert.ok(resp1280.toolbarH <= 56, `Toolbar wrapped at 1280x720 EN: ${resp1280.toolbarH}px`);
        assert.ok(resp1280.modeRight <= resp1280.toolbarRight + 1);
        assert.equal(resp1280.overflowX, false, 'Zero horizontal overflow at 1280x720 EN');
        assert.equal(resp1280.boardLabel, 'Board');
        await maybeSaveScreenshot(cdp, 'w12m3_preview_ab_1280x720_en.png');

        // 1280x720 VI
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(150);
        const resp1280Vi = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const btns = [...document.querySelectorAll('#workspace-mode-toggle .fm-mode-btn')].map((b) => b.getBoundingClientRect());
          return {
            toolbarH: toolbar.height,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            sameLine: btns.every((r) => Math.abs(r.top - btns[0].top) <= 2),
          };
        });
        assert.equal(resp1280Vi.sameLine, true);
        assert.ok(resp1280Vi.toolbarH <= 56, `Toolbar wrapped at 1280x720 VI: ${resp1280Vi.toolbarH}px`);
        assert.equal(resp1280Vi.overflowX, false);

        // 800x600 VI
        await cdp.setViewport(800, 600);
        await sleep(200);
        const resp800 = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const modeToggle = document.getElementById('workspace-mode-toggle').getBoundingClientRect();
          const btns = [...document.querySelectorAll('#workspace-mode-toggle .fm-mode-btn')].map((b) => b.getBoundingClientRect());
          return {
            toolbarH: toolbar.height,
            toolbarRight: toolbar.right,
            modeRight: modeToggle.right,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            sameLine: btns.every((r) => Math.abs(r.top - btns[0].top) <= 2),
          };
        });
        assert.equal(resp800.sameLine, true, 'All 4 mode buttons must stay on ONE line at 800x600 VI');
        assert.ok(resp800.toolbarH <= 56, `Toolbar too tall at 800x600 VI: ${resp800.toolbarH}px`);
        assert.ok(resp800.modeRight <= resp800.toolbarRight + 1);
        assert.equal(resp800.overflowX, false, 'Zero horizontal overflow at 800x600 VI');
        await maybeSaveScreenshot(cdp, 'w12m3_preview_800x600_vi.png');

        // 800x600 EN
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(150);
        const resp800En = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const btns = [...document.querySelectorAll('#workspace-mode-toggle .fm-mode-btn')].map((b) => b.getBoundingClientRect());
          return {
            toolbarH: toolbar.height,
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            sameLine: btns.every((r) => Math.abs(r.top - btns[0].top) <= 2),
            boardLabel: document.getElementById('mode-board-btn')?.textContent?.trim(),
          };
        });
        assert.equal(resp800En.sameLine, true);
        assert.ok(resp800En.toolbarH <= 56, `Toolbar too tall at 800x600 EN: ${resp800En.toolbarH}px`);
        assert.equal(resp800En.overflowX, false);
        assert.equal(resp800En.boardLabel, 'Board');
        // Back to VI
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(100);

        // Jump to Edit at exact frame (120) AND verify Stage backing buffer restored to 1.0x (1920x1080)!
        await cdp.evaluate(() => document.getElementById('preview-edit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'stage'), 8000);
        await sleep(100);
        const stageRestored = await cdp.evaluate(() => {
          const c = document.getElementById('fm-stage');
          return {
            frameText: document.getElementById('frame-readout')?.textContent || '',
            w: c?.width || 0,
            h: c?.height || 0,
            proxyVal: document.getElementById('proxy-scale-select')?.value || '',
          };
        });
        assert.ok(stageRestored.frameText.includes('120'), `Expected Stage to land on frame 120, got "${stageRestored.frameText}"`);
        assert.equal(stageRestored.w, 1920, `Stage backing buffer width must restore to 1920 after leaving Preview, got ${stageRestored.w}`);
        assert.equal(stageRestored.h, 1080, `Stage backing buffer height must restore to 1080 after leaving Preview, got ${stageRestored.h}`);
        assert.equal(stageRestored.proxyVal, '1', `Proxy scale select must restore to 1 after leaving Preview, got ${stageRestored.proxyVal}`);

        // Verify Ctrl+K suppressed over Sequence overlay, role="dialog", custom fps 25 preserved, and SSE defers while modal open
        await cdp.evaluate(() => document.getElementById('mode-home-btn').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-open-sequence="giai-tich-tap-1"]'))), 10000);
        await cdp.evaluate(() => document.querySelector('[data-open-sequence="giai-tich-tap-1"]').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('sequence-workspace')?.hidden && document.querySelectorAll('.fm-seq-shot-card').length === 3), 10000);
        await cdp.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
        });
        const paletteVisible = await cdp.evaluate(() => {
          const pal = document.getElementById('command-palette');
          return pal ? !pal.hidden : false;
        });
        assert.equal(paletteVisible, false, 'Ctrl+K must NOT open Command Palette behind Sequence overlay');

        // Verify role="dialog" + aria-modal="true" on Add Chapter modal & ArrowRight swatch roving
        await cdp.evaluate(() => document.getElementById('seq-add-chapter-btn').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('seq-chapter-modal'))), 5000);
        const modalA11y = await cdp.evaluate(() => {
          const m = document.getElementById('seq-chapter-modal');
          const swatches = [...m.querySelectorAll('[role="radio"]')];
          swatches[0]?.focus();
          swatches[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          return {
            role: m.getAttribute('role'),
            modal: m.getAttribute('aria-modal'),
            checkedIdx: [...m.querySelectorAll('[role="radio"]')].findIndex((s) => s.getAttribute('aria-checked') === 'true'),
          };
        });
        assert.equal(modalA11y.role, 'dialog');
        assert.equal(modalA11y.modal, 'true');
        assert.equal(modalA11y.checkedIdx, 1, 'ArrowRight must advance selected chapter color swatch');

        // Verify background SSE sequence-updated does NOT wipe open modal input focus
        await cdp.evaluate(() => {
          const inp = document.getElementById('seq-ch-title');
          inp.focus();
          inp.value = 'Đang gõ dở';
        });
        const sseChRes = await fetch(`${srv.url}/api/projects/giai-tich-tap-1/sequence/chapters`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-agent-token': 'w12m3-agent-token-1234',
          },
          body: JSON.stringify({ title: 'ChSSE', color: '#14B8A6' }),
        });
        assert.equal(sseChRes.status, 201, `Expected SSE test chapter POST to return 201, got ${sseChRes.status}`);
        await sleep(300);
        const modalAfterSse = await cdp.evaluate(() => ({
          stillOpen: Boolean(document.getElementById('seq-chapter-modal')),
          val: document.getElementById('seq-ch-title')?.value || '',
          focusedId: document.activeElement?.id || '',
        }));
        assert.equal(modalAfterSse.stillOpen, true, 'Modal must stay open during background SSE');
        assert.equal(modalAfterSse.val, 'Đang gõ dở', 'Modal input value must be preserved during SSE');
        assert.equal(modalAfterSse.focusedId, 'seq-ch-title', 'Modal input focus must be preserved during SSE');
        await cdp.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('seq-chapter-modal')), 5000);

        // Verify custom fps (25) preserved in Edit Shot modal (add via API so SSE updates UI naturally)
        await cdp.evaluate(async () => {
          const r = await fetch('/api/projects/giai-tich-tap-1/sequence/chapters', {
            method: 'GET',
          }).catch(() => null);
          void r;
        });
        const seqAfterCh = await srv.sequenceStore.getSequence('giai-tich-tap-1');
        const targetChId = seqAfterCh.chapters[0]?.id || null;
        const customShotRes = await fetch(`${srv.url}/api/projects/giai-tich-tap-1/sequence/shots`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-agent-token': 'w12m3-agent-token-1234',
          },
          body: JSON.stringify({
            title: 'Custom 25fps',
            sceneRelPath: 'scene.js',
            chapterId: targetChId,
            durationFrames: 100,
            fps: 25,
          }),
        });
        assert.equal(customShotRes.status, 201, `Expected custom 25fps shot POST to return 201, got ${customShotRes.status}`);
        await waitUntil(() => cdp.evaluate(() => document.body.textContent.includes('Custom 25fps')), 8000);
        await cdp.evaluate(() => {
          const card = [...document.querySelectorAll('.fm-seq-shot-card')].find((c) => c.textContent.includes('Custom 25fps'));
          card?.querySelector('[data-shot-edit]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('seq-shot-modal'))), 5000);
        const fps25Val = await cdp.evaluate(() => ({
          role: document.getElementById('seq-shot-modal')?.getAttribute('role'),
          val: document.getElementById('seq-shot-fps')?.value,
        }));
        assert.equal(fps25Val.role, 'dialog');
        assert.equal(fps25Val.val, '25', 'Edit Shot modal must preserve custom fps: 25');
        await cdp.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('seq-shot-modal')), 5000);

        // Verify continuity jump expands a collapsed chapter!
        const ch1Collapse = await cdp.evaluate(() => {
          const ch = document.querySelector(`.fm-seq-chapter[data-chapter-id]`);
          const chId = ch?.dataset?.chapterId;
          ch?.querySelector('.fm-seq-chapter-toggle')?.click();
          return chId;
        });
        await waitUntil(() => cdp.evaluate((id) => {
          const ch = document.querySelector(`.fm-seq-chapter[data-chapter-id="${id}"]`);
          return ch?.querySelector('.fm-seq-chapter-toggle')?.getAttribute('aria-expanded') === 'false';
        }, ch1Collapse), 5000);
        // Open continuity issues if not expanded, then click jump on the fps-mismatch issue for Custom 25fps
        await cdp.evaluate(() => {
          if (!document.getElementById('seq-continuity-issues')) {
            document.getElementById('seq-continuity-toggle-btn')?.click();
          }
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('seq-continuity-issues'))), 5000);
        await cdp.evaluate(() => {
          const row = [...document.querySelectorAll('.fm-seq-issue-row')].find((r) => r.textContent.includes('Custom 25fps'));
          row?.querySelector('button')?.click();
        });
        await waitUntil(() => cdp.evaluate((id) => {
          const ch = document.querySelector(`.fm-seq-chapter[data-chapter-id="${id}"]`);
          return ch?.querySelector('.fm-seq-chapter-toggle')?.getAttribute('aria-expanded') === 'true'
            && document.body.textContent.includes('Custom 25fps');
        }, ch1Collapse), 5000);

        assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
      });
    } finally {
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

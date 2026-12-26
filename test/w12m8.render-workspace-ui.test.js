/**
 * W12-M8 (ADR-062): Headless Chrome CDP UI & Real Render Integration test
 * for System 5 — Render Manager and System 6 — Workspace Customization.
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(fn, timeoutMs = 25000, intervalMs = 80) {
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

describe('W12-M8: Render Manager & Workspace Customization UI (Real Chrome CDP)', () => {
  it('verifies real PNG thumbnail/sequence queue jobs, History preview, Compare split-wipe, all 6 workspace presets, splitters, float/re-dock, tab reorder, Ctrl+K switch & responsive 1440/1280/800 VI/EN', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m8-ui-'));
    const projectsRoot = path.join(tmpRoot, 'projects');
    const projDir = path.join(projectsRoot, 'demo-proj');
    const sceneDir = path.join(projDir, 'scenes');
    await fs.mkdir(sceneDir, { recursive: true });
    await fs.symlink(path.join(REPO_ROOT, 'src'), path.join(tmpRoot, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    await fs.symlink(path.join(REPO_ROOT, 'src'), path.join(projDir, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    const sceneFile = path.join(sceneDir, 'scene.js');
    const sceneFileB = path.join(sceneDir, 'shotB.js');
    await fs.writeFile(
      sceneFile,
      [
        "import { Rectangle, Circle, TextNode, PALETTE } from '../src/index.js';",
        "export const id = 'w12m8-demo';",
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 90;',
        "export const sections = [{ name: 'intro', startFrame: 0, endFrame: 4 }];",
        'let bar, dot;',
        'export function setup({ stage, audio }) {',
        "  stage.add(new TextNode({ id: 'title', text: 'Quản lý Kết xuất & Không gian'.normalize('NFC'), x: 0, y: -90, fontSize: 32, color: PALETTE.ink }));",
        "  stage.add(new TextNode({ id: 'subtitle', text: 'Fremion Studio W12-M8 · Obsidian Editorial'.normalize('NFC'), x: 0, y: -44, fontSize: 18, color: PALETTE.muted }));",
        "  bar = new Rectangle({ id: 'accent_bar', x: -120, y: 20, width: 180, height: 14, fill: '#EAB308', stroke: '#EAB308', strokeWidth: 2 });",
        "  dot = new Circle({ id: 'focus_dot', x: -120, y: 88, radius: 34, fill: '#EAB308', stroke: '#F5F5F7', strokeWidth: 2 });",
        '  stage.add(bar);',
        '  stage.add(dot);',
        "  if (audio) audio.addSfx({ preset: 'tick', gain: 0.35 }, 0.05);",
        '}',
        'export function evaluate(frame) {',
        '  if (bar) { bar.x = -120 + frame * 6; bar.fill = frame >= 25 ? "#60A5FA" : "#EAB308"; bar.stroke = bar.fill; }',
        '  if (dot) { dot.x = -120 + frame * 6; dot.fill = frame >= 25 ? "#60A5FA" : "#EAB308"; }',
        '}',
        'export default { id, width, height, fps, durationInFrames, sections, setup, evaluate };',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      sceneFileB,
      [
        "import { Rectangle, TextNode, PALETTE } from '../src/index.js';",
        "export const id = 'w12m8-shot-b';",
        'export const width = 1920;',
        'export const height = 1080;',
        'export const fps = 60;',
        'export const durationInFrames = 60;',
        'export function setup({ stage }) {',
        "  stage.add(new Rectangle({ id: 'bg_b', x: 0, y: 0, width: 640, height: 360, fill: '#18181F' }));",
        "  stage.add(new TextNode({ id: 'title_b', text: 'Shot B · Sequence'.normalize('NFC'), x: 0, y: 0, fontSize: 32, color: PALETTE.ink }));",
        '}',
        'export function evaluate() {}',
        'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(path.join(projDir, 'fremion.project.json'), JSON.stringify({
      schema: 'fremion.project/v1',
      seq: 1,
      projectId: 'demo-proj',
      title: 'Demo Render Project',
      description: '',
      tags: [],
      pinned: false,
      archived: false,
      template: 'blank',
      locale: 'vi',
      defaultScene: 'scenes/scene.js',
      scenes: ['scenes/scene.js', 'scenes/shotB.js'],
      settings: { aspect: '16:9', fps: 60, width: 1920, height: 1080 },
      lastAuthor: 'human',
      createdSeq: 1,
      updatedSeq: 1,
    }), 'utf8');
    await fs.writeFile(path.join(projDir, 'sequence.json'), JSON.stringify({
      schema: 'fremion.sequence/v1',
      seq: 1,
      projectId: 'demo-proj',
      title: 'Demo Sequence',
      fps: 60,
      nextIdNum: 3,
      chapters: [],
      shots: [
        { id: 'shot_1', title: 'Shot A', sceneRelPath: 'scenes/scene.js', chapterId: null, order: 0, durationFrames: 90, inFrame: 0, outFrame: 3, fps: 60, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft', tags: [], notes: '', goal: '', thumbnailHint: '', templateUsed: null },
        { id: 'shot_2', title: 'Shot B', sceneRelPath: 'scenes/shotB.js', chapterId: null, order: 1, durationFrames: 60, inFrame: 0, outFrame: 3, fps: 60, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft', tags: [], notes: '', goal: '', thumbnailHint: '', templateUsed: null },
      ],
    }), 'utf8');

    const desktopToken = 'w12m8-desktop-token-9876';
    const agentToken = 'w12m8-agent-token-9876';
    const packagesRoot = path.join(tmpRoot, 'packages');
    const srv = await startStudioServer(sceneFile, {
      port: 0,
      host: '127.0.0.1',
      watch: false,
      desktopMode: true,
      desktopToken,
      agentToken,
      projectsRoot,
      userLibraryRoot: path.join(tmpRoot, 'user-lib'),
      packagesRoot,
      sessionRegistryPath: path.join(tmpRoot, 'sessions.json'),
    });

    try {
      // Legacy /api/render/status contract preserved
      const legacyStatus = await fetch(`${srv.url}/api/render/status`);
      assert.equal(legacyStatus.status, 200);
      assert.equal((await legacyStatus.json()).ok, true);

      const authHeaders = {
        'Content-Type': 'application/json',
        'Origin': srv.url,
        'x-fremion-token': srv.csrfToken,
        'x-fremion-desktop-token': desktopToken,
      };

      // Enqueue two real PNG thumbnails at distinct frames (0 & 40) + one real PNG sequence (range 0..2)
      const q1 = await fetch(`${srv.url}/api/render-queue/jobs`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ presetId: 'png-thumbnail', scope: 'frame', frame: 0, width: 640, height: 360 }),
      });
      assert.equal(q1.status, 201);
      const q1Data = await q1.json();
      const thumbJobA = q1Data.createdJobs[0].id;

      const q2 = await fetch(`${srv.url}/api/render-queue/jobs`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ presetId: 'png-thumbnail', scope: 'frame', frame: 40, width: 640, height: 360 }),
      });
      assert.equal(q2.status, 201);
      const thumbJobB = (await q2.json()).createdJobs[0].id;

      const qSeq = await fetch(`${srv.url}/api/render-queue/jobs`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ presetId: 'png-sequence', scope: 'range', startFrame: 0, endFrame: 2, width: 320, height: 180 }),
      });
      assert.equal(qSeq.status, 201);
      const seqJobId = (await qSeq.json()).createdJobs[0].id;

      // Wait for real Chrome renders to complete inside queue
      const finalQueue = await waitUntil(async () => {
        const r = await fetch(`${srv.url}/api/render-queue`);
        const d = await r.json();
        const doneA = d.queue.history.find((h) => h.id === thumbJobA);
        const doneB = d.queue.history.find((h) => h.id === thumbJobB);
        const doneS = d.queue.history.find((h) => h.id === seqJobId);
        if (doneA && doneB && doneS) return d.queue;
        return null;
      }, 60000, 250);

      assert.equal(finalQueue.history.find((h) => h.id === thumbJobA).status, 'completed');
      assert.equal(finalQueue.history.find((h) => h.id === thumbJobB).status, 'completed');
      assert.equal(finalQueue.history.find((h) => h.id === seqJobId).status, 'completed');
      assert.equal(finalQueue.history.find((h) => h.id === seqJobId).durationFrames, 3);

      // Verify real preview PNG served safely
      const prevRes = await fetch(`${srv.url}/api/render-queue/output?jobId=${seqJobId}&variant=preview`);
      assert.equal(prevRes.status, 200);
      assert.equal(prevRes.headers.get('content-type'), 'image/png');
      const pngBytes = Buffer.from(await prevRes.arrayBuffer());
      assert.deepEqual([...pngBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

      // Exercise ALL remaining real backends: bundle, wav (scene + sequence), png-thumbnail (sequence), png-sequence (sequence), mp4 (section + noAudio + sequence)
      const enqueueAndWait = async (body) => {
        const r = await fetch(`${srv.url}/api/render-queue/jobs`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(body),
        });
        assert.equal(r.status, 201, `Enqueue failed for ${JSON.stringify(body)}: ${r.status}`);
        const created = (await r.json()).createdJobs[0];
        return waitUntil(async () => {
          const qr = await fetch(`${srv.url}/api/render-queue`);
          const qd = await qr.json();
          return qd.queue.history.find((h) => h.id === created.id) || null;
        }, 90000, 250);
      };

      const bundleDone = await enqueueAndWait({ presetId: 'project-bundle' });
      assert.equal(bundleDone.status, 'completed', `bundle failed: ${bundleDone.error}`);
      assert.ok(bundleDone.byteSize > 100);
      const leftoverPkgs = await fs.readdir(packagesRoot).catch(() => []);
      assert.deepEqual(leftoverPkgs, [], `packagesRoot must have zero leftover temp bundles: ${leftoverPkgs}`);

      const wavSeqDone = await enqueueAndWait({ presetId: 'wav-audio', scope: 'sequence', fps: 60, mastering: true });
      assert.equal(wavSeqDone.status, 'completed', `wav sequence failed: ${wavSeqDone.error}`);
      assert.equal(wavSeqDone.durationFrames, 6, 'wav sequence must include BOTH shots (3 + 3 frames)');
      const wavRes = await fetch(`${srv.url}/api/render-queue/output?jobId=${wavSeqDone.id}`);
      assert.equal(wavRes.status, 200);
      assert.equal(wavRes.headers.get('content-type'), 'audio/wav');
      const wavBuf = Buffer.from(await wavRes.arrayBuffer());
      assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');

      const thumbSeqDone = await enqueueAndWait({ presetId: 'png-thumbnail', scope: 'sequence', width: 320, height: 180, fps: 60 });
      assert.equal(thumbSeqDone.status, 'completed', `png-thumbnail sequence failed: ${thumbSeqDone.error}`);

      const pngSeqDone = await enqueueAndWait({ presetId: 'png-sequence', scope: 'sequence', width: 320, height: 180, fps: 60 });
      assert.equal(pngSeqDone.status, 'completed', `png-sequence sequence failed: ${pngSeqDone.error}`);
      assert.equal(pngSeqDone.durationFrames, 6, 'png-sequence sequence must capture all 6 frames across both shots');

      const mp4SecDone = await enqueueAndWait({ presetId: 'mp4-1080p60', scope: 'section', section: 'intro', width: 320, height: 180, fps: 30, includeAudio: false, mastering: false });
      assert.equal(mp4SecDone.status, 'completed', `mp4 section failed: ${mp4SecDone.error}`);
      assert.equal(mp4SecDone.durationFrames, 5, 'mp4 section must report section frame count (5), not full scene');

      const mp4SeqDone = await enqueueAndWait({ presetId: 'mp4-1080p60', scope: 'sequence', width: 320, height: 180, fps: 30, includeAudio: true });
      assert.equal(mp4SeqDone.status, 'completed', `mp4 sequence failed: ${mp4SeqDone.error}`);
      // Shots are 3 frames each @ 60fps (0.05s each -> 2 frames each @ 30fps after real-time FPS conforming, #16)
      assert.equal(mp4SeqDone.durationFrames, 4, 'mp4 sequence conformed from 60fps to 30fps must preserve real-time duration (2 + 2 frames)');

      // Launch Browser Studio UI via CDP
      await withCdpBrowser(async (cdp) => {
        const consoleErrors = [];
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.setViewport(1440, 900);
        cdp.on?.('Runtime.consoleAPICalled', (ev) => {
          if (ev.type === 'error') consoleErrors.push(ev.args?.map((a) => a.value || a.description).join(' ') || 'console.error');
        });
        cdp.on?.('Runtime.exceptionThrown', (ev) => {
          consoleErrors.push(ev.exceptionDetails?.text || 'exception');
        });

        await cdp.navigate(srv.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 25000);

        // Helper: check single-line #workspace-mode-toggle
        const checkSingleLineToggle = async (label) => {
          const info = await cdp.evaluate(() => {
            const el = document.getElementById('workspace-mode-toggle');
            if (!el) return null;
            const rect = el.getBoundingClientRect();
            const btns = [...el.querySelectorAll('button')].map((b) => {
              const r = b.getBoundingClientRect();
              return { top: Math.round(r.top), h: Math.round(r.height), text: b.textContent.trim() };
            });
            return { h: Math.round(rect.height), tops: [...new Set(btns.map((b) => b.top))], btns };
          });
          assert.ok(info, `Missing #workspace-mode-toggle (${label})`);
          assert.equal(info.tops.length, 1, `#workspace-mode-toggle wrapped onto multiple rows at ${label}: ${JSON.stringify(info)}`);
        };

        // 1440x900 VI check
        await checkSingleLineToggle('1440x900 VI');
        await cdp.evaluate(() => document.getElementById('right-tab-qa')?.click());
        await cdp.evaluate(() => document.getElementById('open-render-queue-qa-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('#w12-render-queue-modal #w12-rq-enqueue-btn'))));

        // Check 4 single-row tabs
        const tabCheck1440 = await cdp.evaluate(() => {
          const tabs = [...document.querySelectorAll('.fm-w12-rq-tab')].map((t) => Math.round(t.getBoundingClientRect().top));
          return { count: tabs.length, uniqueTops: [...new Set(tabs)].length };
        });
        assert.equal(tabCheck1440.count, 4);
        assert.equal(tabCheck1440.uniqueTops, 1);
        await maybeSaveScreenshot(cdp, 'w12m8_render_queue_1440x900_vi.png');

        // Go to History & verify real image preview loads & decodes
        await cdp.evaluate(() => document.getElementById('w12-rq-tab-history')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-history-job-id]'))));
        await cdp.evaluate((id) => {
          const row = document.querySelector(`[data-history-job-id="${id}"]`);
          const btns = [...(row?.querySelectorAll('button') || [])];
          btns[0]?.click();
        }, thumbJobA);
        await waitUntil(() => cdp.evaluate(async () => {
          const img = document.querySelector('.fm-w12-rq-media-preview');
          if (!img || !img.complete || !img.naturalWidth) return false;
          await img.decode();
          return true;
        }), 15000);

        // Go to Compare (defaults to newest two MP4 runs -> side-by-side video), then switch to PNG pair -> split-wipe
        // Instrument fetch to verify #7 (single compare POST per dropdown change + focus retention) & #12 (localized labels)
        await cdp.evaluate(() => {
          window.__cmpPostCount = 0;
          const origFetch = window.fetch.bind(window);
          window.fetch = (input, init) => {
            const url = typeof input === 'string' ? input : input?.url || '';
            if (url.includes('/api/render-queue/compare') && (init?.method || 'GET').toUpperCase() === 'POST') {
              window.__cmpPostCount += 1;
            }
            return origFetch(input, init);
          };
        });
        await cdp.evaluate(() => document.getElementById('w12-rq-tab-compare')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-rq-cmp-a') && document.getElementById('w12-rq-cmp-b'))));
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-w12-rq-diff-table'))));
        const cmpBeforeChange = await cdp.evaluate(() => window.__cmpPostCount);
        await cdp.evaluate((a) => {
          const sa = document.getElementById('w12-rq-cmp-a');
          if (sa) {
            sa.focus();
            sa.value = a;
            sa.dispatchEvent(new Event('change'));
          }
        }, thumbJobA);
        await sleep(120);
        const cmpAfterA = await cdp.evaluate(() => ({
          count: window.__cmpPostCount,
          focusedId: document.activeElement?.id || '',
        }));
        assert.equal(cmpAfterA.count - cmpBeforeChange, 1, `Changing #w12-rq-cmp-a must issue exactly 1 compare POST (got ${cmpAfterA.count - cmpBeforeChange})`);
        assert.equal(cmpAfterA.focusedId, 'w12-rq-cmp-a', 'Changing #w12-rq-cmp-a must preserve focus');
        await cdp.evaluate((b) => {
          const sb = document.getElementById('w12-rq-cmp-b');
          if (sb) {
            sb.focus();
            sb.value = b;
            sb.dispatchEvent(new Event('change'));
          }
        }, thumbJobB);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-rq-wipe-stage'))), 15000);
        const cmpCheck = await cdp.evaluate(() => ({
          count: window.__cmpPostCount,
          focusedId: document.activeElement?.id || '',
          diffText: document.querySelector('.fm-w12-rq-diff-table')?.textContent || '',
          optAText: document.querySelector('#w12-rq-cmp-a option')?.textContent || '',
        }));
        assert.equal(cmpCheck.count - cmpAfterA.count, 1, 'Changing #w12-rq-cmp-b must issue exactly 1 compare POST');
        assert.equal(cmpCheck.focusedId, 'w12-rq-cmp-b', 'Changing #w12-rq-cmp-b must preserve focus');
        assert.equal(cmpCheck.diffText.includes('png-thumbnail'), false, 'Compare diff table must localize format/presetId tokens (#12)');
        assert.equal(cmpCheck.optAText.includes('png-thumbnail'), false, 'Compare select options must localize presetId tokens (#12)');
        await waitUntil(() => cdp.evaluate(async ({ expectedA, expectedB }) => {
          const stage = document.getElementById('w12-rq-wipe-stage');
          if (!stage) return false;
          const imgs = [...stage.querySelectorAll('img')];
          if (imgs.length !== 2) return false;
          const overlayImg = stage.querySelector('.fm-w12-rq-wipe-overlay img');
          const baseImg = stage.querySelector(':scope > img');
          if (!overlayImg?.src.includes(`jobId=${expectedA}`) || !baseImg?.src.includes(`jobId=${expectedB}`)) return false;
          if (!imgs.every((im) => im.complete && im.naturalWidth > 0)) return false;
          await Promise.all(imgs.map((im) => im.decode()));
          // Confirm BOTH source images have non-background content pixels
          const hasContent = (imgEl) => {
            const c = document.createElement('canvas');
            c.width = 64;
            c.height = 36;
            const ctx = c.getContext('2d');
            ctx.drawImage(imgEl, 0, 0, 64, 36);
            const data = ctx.getImageData(0, 0, 64, 36).data;
            let lit = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] + data[i + 1] + data[i + 2] > 60) lit += 1;
            }
            return lit > 5;
          };
          return hasContent(overlayImg) && hasContent(baseImg);
        }, { expectedA: thumbJobA, expectedB: thumbJobB }), 15000);
        // Allow compositor frame to commit decoded clip-path layer before screenshot
        await cdp.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await maybeSaveScreenshot(cdp, 'w12m8_render_compare_1440x900_vi.png');

        // Verify #19: cancelling inline confirm restores focus to exact delete button
        await cdp.evaluate(() => document.getElementById('w12-rq-tab-history')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-rq-delete-job]'))));
        const delJobId = await cdp.evaluate(() => {
          const btn = document.querySelector('[data-rq-delete-job]');
          btn?.click();
          return btn?.getAttribute('data-rq-delete-job') || '';
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-w12-inline-confirm .fm-w12-btn'))));
        await cdp.evaluate(() => document.querySelector('.fm-w12-inline-confirm .fm-w12-btn')?.click());
        await sleep(80);
        const restoredAttr = await cdp.evaluate(() => document.activeElement?.getAttribute?.('data-rq-delete-job') || '');
        assert.equal(restoredAttr, delJobId, 'Cancelling inline confirm must restore focus to exact delete button (#19)');

        // Pause queue, enqueue via Queue UI tab, then resume
        await cdp.evaluate(() => document.getElementById('w12-rq-tab-queue')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('w12-rq-pause-resume-btn'))));
        await cdp.evaluate(() => document.getElementById('w12-rq-pause-resume-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-w12-rq-pill.is-paused'))));
        await cdp.evaluate(() => document.getElementById('w12-rq-pause-resume-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => !document.querySelector('.fm-w12-rq-pill.is-paused')));

        // Close Render Manager
        await cdp.evaluate(() => document.getElementById('w12-rq-close-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-render-queue-backdrop')?.hidden === true));

        // Resize right dock via keyboard AND real pointer drag on #w12-right-resizer
        const beforeR = await cdp.evaluate(() => Number(document.getElementById('w12-right-resizer')?.getAttribute('aria-valuenow')));
        await cdp.evaluate(() => {
          const rr = document.getElementById('w12-right-resizer');
          rr?.focus();
          rr?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        });
        await sleep(150);
        const afterR = await cdp.evaluate(() => Number(document.getElementById('w12-right-resizer')?.getAttribute('aria-valuenow')));
        assert.ok(afterR > beforeR, `Expected right splitter width to grow on ArrowLeft (${beforeR} -> ${afterR})`);

        const rBox = await cdp.evaluate(() => {
          const r = document.getElementById('w12-right-resizer')?.getBoundingClientRect();
          return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
        });
        assert.ok(rBox, 'Missing #w12-right-resizer rect');
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rBox.x, y: rBox.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rBox.x - 40, y: rBox.y, button: 'left' });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rBox.x - 40, y: rBox.y, button: 'left', clickCount: 1 });
        await sleep(200);
        const afterDragR = await cdp.evaluate(() => Number(document.getElementById('w12-right-resizer')?.getAttribute('aria-valuenow')));
        assert.ok(afterDragR > afterR, `Expected right splitter drag left to widen dock (${afterR} -> ${afterDragR})`);

        // Float & drag floating header & re-dock right dock
        await cdp.evaluate(() => document.getElementById('dock-float-btn')?.click());
        assert.equal(await cdp.evaluate(() => document.getElementById('inspector-panel')?.classList.contains('is-floating')), true);
        await cdp.evaluate(() => document.getElementById('dock-float-btn')?.click());
        assert.equal(await cdp.evaluate(() => document.getElementById('inspector-panel')?.classList.contains('is-floating')), false);

        // Reorder right tabs while preserving IDs
        await cdp.evaluate(() => {
          document.getElementById('right-tab-inspector')?.click();
          document.getElementById('dock-tab-move-right-btn')?.click();
        });
        const orderAfter = await cdp.evaluate(() => [...document.querySelectorAll('.fm-dock-tabs [data-right-tab]')].map((b) => b.id));
        assert.deepEqual([...orderAfter].sort(), ['right-tab-collab', 'right-tab-inspector', 'right-tab-qa']);
        assert.equal(orderAfter[1], 'right-tab-inspector');

        // Verify 1440x900 EN + 1280x720 VI & EN
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
        await sleep(120);
        await checkSingleLineToggle('1440x900 EN');
        await cdp.setViewport(1280, 720);
        await sleep(120);
        await checkSingleLineToggle('1280x720 EN');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
        await sleep(120);
        await checkSingleLineToggle('1280x720 VI');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn')?.click());
        await sleep(150);
        await cdp.evaluate(() => document.getElementById('dock-workspace-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('[data-layout-preset-id]').length === 6));
        await maybeSaveScreenshot(cdp, 'w12m8_workspace_presets_1280x720_en.png');

        // Save custom layout preset
        await cdp.evaluate(() => {
          const inp = document.getElementById('w12-ws-new-name');
          inp.value = 'Director Custom';
          inp.dispatchEvent(new Event('input'));
          document.getElementById('w12-ws-save-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('[data-layout-preset-id]').length === 7));
        await cdp.evaluate(() => document.getElementById('w12-ws-close-btn')?.click());

        // Ctrl+K Command Palette instant switch to default preset
        await cdp.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })));
        await cdp.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })));
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-palette-input'))));
        await cdp.evaluate(() => {
          const inp = document.querySelector('.fm-palette-input');
          inp.value = 'Authoring / Default';
          inp.dispatchEvent(new Event('input'));
        });
        await sleep(120);
        await cdp.evaluate(() => {
          const banner = document.getElementById('status-banner');
          if (banner) banner.textContent = '';
          document.querySelector('.fm-palette-item')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => /Workspace layout applied|Đã áp dụng bố cục/.test(document.getElementById('status-banner')?.textContent || '')), 8000);

        // Verify #17: zero-drag click on #timeline-resizer does NOT un-collapse collapsed timeline
        await cdp.evaluate(() => document.getElementById('timeline-bar')?.classList.add('is-collapsed-timeline'));
        const tBox = await cdp.evaluate(() => {
          const r = document.getElementById('timeline-resizer')?.getBoundingClientRect();
          return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
        });
        if (tBox) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tBox.x, y: tBox.y, button: 'left', clickCount: 1 });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tBox.x, y: tBox.y, button: 'left', clickCount: 1 });
          await sleep(80);
          assert.equal(await cdp.evaluate(() => document.getElementById('timeline-bar')?.classList.contains('is-collapsed-timeline')), true, 'Zero-drag click on #timeline-resizer must not un-collapse timeline (#17)');
        }
        await cdp.evaluate(() => document.getElementById('timeline-bar')?.classList.remove('is-collapsed-timeline'));

        // Verify custom preset persists across page reload & test Rename autofocus/Escape + inline confirm delete (#20)
        await cdp.navigate(srv.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 25000);
        await cdp.evaluate(() => document.getElementById('dock-workspace-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('[data-layout-preset-id]').length === 7));
        await cdp.evaluate(() => {
          const cards = [...document.querySelectorAll('[data-layout-preset-id]')];
          const custom = cards.find((c) => !['default', 'storyboard', 'character-animation', 'camera-layout', 'preview-review', 'production'].includes(c.dataset.layoutPresetId));
          const btns = [...(custom?.querySelectorAll('button') || [])];
          const renBtn = btns.find((b) => !b.classList.contains('fm-w12-btn-danger') && /Rename|Đổi tên/.test(b.textContent));
          renBtn?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-w12-ws-rename-row input'))));
        assert.equal(await cdp.evaluate(() => document.activeElement?.closest('.fm-w12-ws-rename-row') !== null), true, 'Rename input must autofocus (#20)');
        await cdp.evaluate(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        await sleep(80);
        assert.equal(await cdp.evaluate(() => document.getElementById('w12-workspace-layout-backdrop')?.hidden), false, 'Escape inside rename input must cancel rename without closing modal (#20)');
        assert.equal(await cdp.evaluate(() => Boolean(document.querySelector('.fm-w12-ws-rename-row'))), false);
        await cdp.evaluate(() => {
          const cards = [...document.querySelectorAll('[data-layout-preset-id]')];
          const custom = cards.find((c) => !['default', 'storyboard', 'character-animation', 'camera-layout', 'preview-review', 'production'].includes(c.dataset.layoutPresetId));
          const delBtn = custom?.querySelector('.fm-w12-btn-danger');
          delBtn?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('.fm-w12-inline-confirm .fm-w12-btn-danger'))));
        await cdp.evaluate(() => document.querySelector('.fm-w12-inline-confirm .fm-w12-btn-danger')?.click());
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('[data-layout-preset-id]').length === 6));
        await cdp.evaluate(() => document.getElementById('w12-ws-close-btn')?.click());

        // Switch back to VI at 800x600 & verify EN/VI responsive layout + single-line toggle
        await cdp.setViewport(800, 600);
        await cdp.evaluate(() => window.dispatchEvent(new Event('resize')));
        await sleep(150);
        await checkSingleLineToggle('800x600 EN');
        await cdp.evaluate(() => {
          const btn = document.getElementById('lang-toggle-btn');
          if (document.documentElement.lang !== 'vi') btn?.click();
        });
        await sleep(200);
        await checkSingleLineToggle('800x600 VI');
        assert.equal(await cdp.evaluate(() => document.getElementById('inspector-panel')?.classList.contains('is-floating')), false);
        const overflow800 = await cdp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.equal(overflow800, false, '800x600 must not overflow horizontally');
        await maybeSaveScreenshot(cdp, 'w12m8_workspace_800x600_vi.png');

        // Also check Render Manager 4 tabs stay single-row at 800x600 VI
        await cdp.evaluate(() => document.getElementById('open-render-queue-tools-btn')?.click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('w12-render-queue-backdrop')?.hidden === false));
        const tabs800 = await cdp.evaluate(() => {
          const tabs = [...document.querySelectorAll('.fm-w12-rq-tab')].map((t) => Math.round(t.getBoundingClientRect().top));
          return { count: tabs.length, uniqueTops: [...new Set(tabs)].length };
        });
        assert.equal(tabs800.count, 4);
        assert.equal(tabs800.uniqueTops, 1, 'Render Manager tabs must remain single-row at 800x600');
        await cdp.evaluate(() => document.getElementById('w12-rq-close-btn')?.click());

        assert.deepEqual(consoleErrors, [], `Unexpected console/page errors: ${consoleErrors.join('; ')}`);
      });
    } finally {
      await srv.close();
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  });
});

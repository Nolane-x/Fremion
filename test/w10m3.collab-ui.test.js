import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { startStudioServer } from '../src/studio/server.js';
import { CollabStore } from '../src/studio/collab-store.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
const BASE_SCENE = path.join(REPO_ROOT, 'scenes', 'examples', 'manim', '02-math-tex-and-matching.js');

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

async function createTempSceneCopy() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w10m3-'));
  const raw = await fs.readFile(BASE_SCENE, 'utf8');
  const rewritten = raw.replace("from '../../../src/index.js';", `from '${SRC_INDEX_URL}';`);
  const scenePath = path.join(dir, 'scene.js');
  await fs.writeFile(scenePath, rewritten, 'utf8');
  return {
    dir,
    scenePath,
    layoutPath: path.join(dir, 'scene.layout.json'),
    collabPath: path.join(dir, 'scene.collab.json'),
    cleanup: () => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  };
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

describe('W10-M3 / ADR-045 — Human + AI Co-Creation UI Constitutional Hygiene & Route', () => {
  it('enforces zero Math.random(), Date.now(), Georgia, external URLs, unsafe DOM sinks, and NFC across ALL src/studio/ui/*', async () => {
    const uiDir = path.join(REPO_ROOT, 'src', 'studio', 'ui');
    const entries = (await fs.readdir(uiDir)).filter((f) => /\.(js|mjs|css|html)$/i.test(f)).sort();
    assert.ok(entries.includes('collab-panel.js'), 'Missing src/studio/ui/collab-panel.js');

    for (const file of entries) {
      const text = await fs.readFile(path.join(uiDir, file), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(text), false, `${file} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(text), false, `${file} must not use Date.now()`);
      assert.equal(/\bGeorgia\b/i.test(text), false, `${file} must not reference Georgia`);
      assert.equal(/https?:\/\//i.test(text), false, `${file} must not contain external http(s) URLs`);
      assert.equal(
        /\.(innerHTML|outerHTML|insertAdjacentHTML|cssText)\b|\bdocument\.write\s*\(|\bcreateContextualFragment\s*\(|\bsetAttribute\s*\(\s*['"]on[a-z]+['"]|\bjavascript:|\bsrcdoc\b|\beval\s*\(|new\s+Function\b/i.test(text),
        false,
        `${file} must not use unsafe DOM sinks`,
      );
      assert.equal(text.normalize('NFC'), text, `${file} must be strictly NFC-normalized`);
    }
  });

  it('serves /collab-panel.js with application/javascript, nosniff, and no-store headers', async () => {
    const tmp = await createTempSceneCopy();
    let studio = null;
    try {
      studio = await startStudioServer(tmp.scenePath, { port: 0, watch: false });
      const res = await fetch(`${studio.url}/collab-panel.js`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/javascript/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      if (studio) await studio.close();
      await tmp.cleanup();
    }
  });

  it('serializes concurrent CollabStore undo/redo and rolls back state on save failure (LOW #18)', async () => {
    const tmp = await createTempSceneCopy();
    try {
      const store = new CollabStore(tmp.scenePath);
      store.recordHistory({
        actor: { role: 'human', name: 'u' },
        summary: 'e1',
        target: 'layout',
        before: { layout: { version: 1, nodes: {}, waypoints: {} } },
        after: { layout: { version: 1, nodes: { a: { x: 10 } }, waypoints: {} } },
      });
      store.recordHistory({
        actor: { role: 'human', name: 'u' },
        summary: 'e2',
        target: 'layout',
        before: { layout: { version: 1, nodes: { a: { x: 10 } }, waypoints: {} } },
        after: { layout: { version: 1, nodes: { a: { x: 20 } }, waypoints: {} } },
      });
      const events = [];
      await Promise.all([
        store.undo(async (_p, e) => {
          events.push(`start:${e.summary}`);
          await sleep(20);
          events.push(`end:${e.summary}`);
        }),
        store.undo(async (_p, e) => {
          events.push(`start:${e.summary}`);
          await sleep(5);
          events.push(`end:${e.summary}`);
        }),
      ]);
      assert.deepEqual(events, ['start:e2', 'end:e2', 'start:e1', 'end:e1'], 'Concurrent undo must serialize strictly');
      assert.equal(store.getHistory().cursor, 0);

      // Simulate save failure on redo -> must roll back cursor AND invoke outcome.rollback()
      let rolledBack = false;
      const origSave = store.save.bind(store);
      store.save = async () => { throw new Error('disk full'); };
      await assert.rejects(
        () => store.redo(async () => ({ rollback: async () => { rolledBack = true; } })),
        /disk full/,
      );
      store.save = origSave;
      assert.equal(rolledBack, true, 'Rollback hook must execute when save() throws after applyCallback');
      assert.equal(store.getHistory().cursor, 0, 'historyCursor must revert when save() throws');
      // Verify server timings rollback path preserves pre-mutation timings (checked via HTTP mock/unit)
      const beforeTimings = { version: 1, fps: 60, markers: { m0: 0.5 } };
      let liveTimings = structuredClone(beforeTimings);
      store.recordHistory({
        actor: { role: 'human', name: 'u' },
        summary: 't1',
        target: 'timings',
        before: { timings: beforeTimings },
        after: { timings: { version: 1, fps: 60, markers: { m0: 2.0 } } },
      });
      store.save = async () => { throw new Error('timings save fail'); };
      await assert.rejects(
        () => store.undo(async (restorePayload) => {
          const prev = structuredClone(liveTimings);
          liveTimings = structuredClone(restorePayload.timings);
          return { rollback: async () => { liveTimings = prev; } };
        }),
        /timings save fail/,
      );
      store.save = origSave;
      assert.equal(liveTimings.markers.m0, 0.5, 'Rollback must restore pre-mutation timings');
    } finally {
      await tmp.cleanup();
    }
  });
});

describe('W10-M3 / ADR-045 — Interactive Human + AI Co-Creation Flow in Headless Chrome CDP', () => {
  it('verifies live AI presence/seek/proposal SSE, Pin Drop Mode (P), Preview/Approve/Undo persistence, Thread, MCP Config & XSS safety', async () => {
    const tmp = await createTempSceneCopy();
    let studio = null;
    try {
      studio = await startStudioServer(tmp.scenePath, { port: 0, watch: false });
      const agentHeaders = {
        'Content-Type': 'application/json',
        'X-Fremion-Agent-Token': studio.agentToken,
      };

      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        await cdp.setViewport(1440, 900);
        const monitor = attachNetworkMonitor(cdp);
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        // Ensure AI Co-Op dock tab is mounted cleanly and sub-tabs work with keyboard arrows
        await cdp.evaluate(() => {
          document.getElementById('right-tab-collab')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('collab-subtab-proposals'))), 5000);

        const tabCheck = await cdp.evaluate(() => {
          const pTab = document.getElementById('collab-subtab-proposals');
          pTab.focus();
          pTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          const pinsSelected = document.getElementById('collab-subtab-pins')?.getAttribute('aria-selected') === 'true';
          document.getElementById('collab-subtab-proposals')?.click();
          return { pinsSelected };
        });
        assert.equal(tabCheck.pinsSelected, true, 'Expected ArrowRight to move focus & select Pins sub-tab');

        // 1. External AI agent posts presence, layout proposal & seek via X-Fremion-Agent-Token
        const presRes = await fetch(`${studio.url}/api/collab/presence`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            id: 'claude-agent-w10m3',
            role: 'agent',
            name: 'Claude Director',
            activeFrame: 48,
            activeNodeId: 'tut02_eq1',
            status: 'proposing',
          }),
        });
        assert.equal(presRes.status, 200);

        const propRes = await fetch(`${studio.url}/api/collab/proposals`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            author: { role: 'agent', name: 'Claude Director' },
            title: 'Shift Pythagoras Equation Left',
            rationale: 'Leave extra breathing room on the right margin.',
            target: 'layout',
            patch: {
              version: 1,
              nodes: {
                tut02_eq1: { x: -120, y: -150 },
              },
            },
          }),
        });
        assert.equal(propRes.status, 201);
        const { proposal } = await propRes.json();

        const seekRes = await fetch(`${studio.url}/api/collab/seek`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            frame: 48,
            note: 'Inspecting equation beat',
            author: { role: 'agent', name: 'Claude Director' },
          }),
        });
        assert.equal(seekRes.status, 200);

        // Verify Studio UI updates live via SSE
        const liveState = await waitUntil(async () => {
          return cdp.evaluate((propId) => {
            const pill = document.getElementById('collab-presence-pill');
            const pillText = document.getElementById('collab-presence-text')?.textContent || '';
            const badge = document.getElementById('collab-badge')?.textContent || '0';
            const card = document.querySelector(`[data-proposal-id="${propId}"]`);
            const diffText = card?.querySelector('.fm-diff-table')?.textContent || '';
            const frameVal = Number(document.getElementById('frame-scrubber')?.value || 0);
            const statusText = document.getElementById('status-banner')?.textContent || '';
            if (pill?.dataset.collabState === 'agent' && pillText.includes('1 AI') && card && frameVal === 48) {
              return { pillText, badge, diffText, frameVal, statusText };
            }
            return null;
          }, proposal.id);
        }, 8000);
        assert.equal(liveState.pillText, '1 AI');
        assert.equal(liveState.badge, '1');
        assert.equal(liveState.frameVal, 48);
        assert.ok(liveState.diffText.includes('tut02_eq1.x'), `Expected diff row tut02_eq1.x, got "${liveState.diffText}"`);
        assert.ok(liveState.diffText.includes('-120'), `Expected proposed x=-120 in diff, got "${liveState.diffText}"`);
        assert.ok(liveState.statusText.includes('48'), `Expected seek toast mentioning frame 48, got "${liveState.statusText}"`);

        // Clicking the agent presence chip seeks to activeFrame
        await cdp.evaluate(() => {
          const scrubber = document.getElementById('frame-scrubber');
          scrubber.value = '0';
          scrubber.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-presence-id="claude-agent-w10m3"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Number(document.getElementById('frame-scrubber')?.value) === 48), 5000);

        // 2. Preview proposal live WITHOUT writing to disk -> verify diff still shows 0 -> -120
        await cdp.evaluate((propId) => {
          document.querySelector(`[data-proposal-id="${propId}"] [data-action="preview-proposal"]`)?.click();
        }, proposal.id);
        const previewCheck = await waitUntil(async () => {
          return cdp.evaluate((propId) => {
            const banner = document.getElementById('collab-preview-banner');
            const diffText = document.querySelector(`[data-proposal-id="${propId}"] .fm-diff-table`)?.textContent || '';
            if (banner && !banner.hidden) {
              return { bannerText: banner.textContent || '', diffText };
            }
            return null;
          }, proposal.id);
        }, 5000);
        assert.ok(previewCheck.bannerText.includes('Shift Pythagoras Equation Left'));
        assert.ok(previewCheck.diffText.includes('0'), `Expected pre-preview before value 0 preserved, got "${previewCheck.diffText}"`);
        // Disk sidecar MUST NOT exist while only previewing
        const layoutExistsDuringPreview = await fs.access(tmp.layoutPath).then(() => true, () => false);
        assert.equal(layoutExistsDuringPreview, false, 'Preview must NOT write scene.layout.json to disk');

        // 3. Approve proposal -> persists scene.layout.json on disk & enables Undo
        await cdp.evaluate((propId) => {
          document.querySelector(`[data-proposal-id="${propId}"] [data-action="approve-proposal"]`)?.click();
        }, proposal.id);
        await waitUntil(async () => {
          const exists = await fs.access(tmp.layoutPath).then(() => true, () => false);
          if (!exists) return false;
          const saved = JSON.parse(await fs.readFile(tmp.layoutPath, 'utf8'));
          return saved?.nodes?.tut02_eq1?.x === -120;
        }, 8000);

        // Verify proposal card transitioned to approved and top-bar Undo is enabled
        await waitUntil(() => cdp.evaluate((propId) => {
          const card = document.querySelector(`[data-proposal-id="${propId}"]`);
          const undoBtn = document.getElementById('undo-btn');
          return card?.dataset.proposalStatus === 'approved' && undoBtn && !undoBtn.disabled;
        }, proposal.id), 6000);

        // 4. Undo via History tab -> restores exact prior state on disk
        await cdp.evaluate(() => {
          document.getElementById('collab-subtab-history')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('collab-undo-btn')?.disabled), 5000);
        await cdp.evaluate(() => {
          document.getElementById('collab-undo-btn')?.click();
        });
        await waitUntil(async () => {
          const exists = await fs.access(tmp.layoutPath).then(() => true, () => false);
          if (!exists) return true;
          const saved = JSON.parse(await fs.readFile(tmp.layoutPath, 'utf8'));
          return saved?.nodes?.tut02_eq1?.x !== -120;
        }, 8000);

        // 5. Pin Drop Mode via keyboard 'P', click on #pin-overlay, submit Vietnamese NFC review pin
        await cdp.evaluate(() => {
          document.body.focus();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('pin-overlay')?.dataset.pinMode === 'true'), 5000);

        // Click directly on center-ish of #pin-overlay to open composer popover
        const pinTextNfc = 'Cần chỉnh khoảng cách phương trình cho cân đối'.normalize('NFC');
        await cdp.evaluate(() => {
          const overlay = document.getElementById('pin-overlay');
          const r = overlay.getBoundingClientRect();
          overlay.dispatchEvent(new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            clientX: r.left + r.width * 0.5,
            clientY: r.top + r.height * 0.35,
          }));
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('pin-composer-popover'))), 5000);
        // Set category & start typing, then trigger an external AI presence SSE update -> draft & focus MUST survive!
        await cdp.evaluate((txt) => {
          const ta = document.getElementById('pin-composer-text');
          const cat = document.getElementById('pin-composer-category');
          cat.value = 'layout';
          cat.dispatchEvent(new Event('change', { bubbles: true }));
          ta.value = txt;
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.focus();
        }, pinTextNfc);

        await fetch(`${studio.url}/api/collab/presence`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            id: 'claude-agent-w10m3',
            role: 'agent',
            name: 'Claude Director',
            activeFrame: 48,
            activeNodeId: 'tut02_eq1',
            status: 'inspecting',
          }),
        });
        await waitUntil(() => cdp.evaluate(() => {
          const chip = document.querySelector('[data-presence-id="claude-agent-w10m3"] .fm-presence-chip-status');
          return chip && (chip.textContent.includes('xem') || chip.textContent.includes('inspecting'));
        }), 5000);

        const draftPreserved = await cdp.evaluate(() => ({
          val: document.getElementById('pin-composer-text')?.value || '',
          cat: document.getElementById('pin-composer-category')?.value || '',
          activeId: document.activeElement?.id || '',
        }));
        assert.equal(draftPreserved.val, pinTextNfc, 'SSE presence update must NOT wipe composer text');
        assert.equal(draftPreserved.cat, 'layout', 'SSE presence update must NOT reset composer category');
        assert.equal(draftPreserved.activeId, 'pin-composer-text', 'SSE presence update must NOT steal composer focus');

        await cdp.evaluate(() => {
          const ta = document.getElementById('pin-composer-text');
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
        });

        const savedPin = await waitUntil(async () => {
          const res = await fetch(`${studio.url}/api/collab/annotations`, { headers: agentHeaders });
          const json = await res.json();
          const hit = (json.annotations || []).find((a) => a.text === pinTextNfc);
          return hit || null;
        }, 6000);
        assert.equal(savedPin.category, 'layout');
        assert.equal(savedPin.frame, 48);

        // Verify numbered marker renders on #pin-overlay AND dot renders on #waveform-marker-track
        const pinDom = await waitUntil(() => cdp.evaluate((annId) => {
          const canvasPin = document.querySelector(`.fm-canvas-pin[data-annotation-id="${annId}"]`);
          const timelinePin = document.querySelector(`.fm-wf-review-pin[data-annotation-id="${annId}"]`);
          if (canvasPin && timelinePin) {
            return { canvasNum: canvasPin.dataset.pinNum, timelineNum: timelinePin.dataset.pinNum };
          }
          return null;
        }, savedPin.id), 5000);
        assert.equal(pinDom.canvasNum, '1');
        assert.equal(pinDom.timelineNum, '1');

        // AI agent replies to the pin via API; human sees reply live and resolves pin
        const replyRes = await fetch(`${studio.url}/api/collab/annotations/${encodeURIComponent(savedPin.id)}/reply`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            author: { role: 'agent', name: 'Claude Director' },
            text: 'Đã ghi nhận và chuẩn bị đề xuất mới.',
          }),
        });
        assert.equal(replyRes.status, 201);

        await waitUntil(() => cdp.evaluate((annId) => {
          const card = document.querySelector(`.fm-pin-card[data-annotation-id="${annId}"]`);
          return card?.textContent?.includes('Đã ghi nhận và chuẩn bị đề xuất mới.');
        }, savedPin.id), 6000);

        await cdp.evaluate((annId) => {
          document.querySelector(`.fm-pin-card[data-annotation-id="${annId}"] [data-action="toggle-pin-status"]`)?.click();
        }, savedPin.id);
        await waitUntil(async () => {
          const res = await fetch(`${studio.url}/api/collab/annotations`, { headers: agentHeaders });
          const json = await res.json();
          return (json.annotations || []).find((a) => a.id === savedPin.id)?.status === 'resolved';
        }, 6000);

        // 6. Shared Thread message + Copy MCP Config + XSS Immunity
        await cdp.evaluate(() => {
          document.getElementById('collab-subtab-thread')?.click();
        });
        await cdp.evaluate(() => {
          const ta = document.getElementById('collab-thread-input');
          ta.value = 'Xin chào AI, hãy giữ font chữ rõ nét ở frame 48!';
          document.getElementById('collab-thread-send-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => {
          return document.getElementById('collab-messages-list')?.textContent?.includes('Xin chào AI, hãy giữ font chữ rõ nét ở frame 48!');
        }), 6000);

        // Post malicious XSS payload in pin, proposal, and message
        const xssPayload = '<img src=x onerror="window.__fmXssHit=true">';
        await fetch(`${studio.url}/api/collab/messages`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({ author: { role: 'agent', name: 'XSS Probe' }, kind: 'chat', text: xssPayload }),
        });
        await fetch(`${studio.url}/api/collab/annotations`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({ author: { role: 'agent', name: 'XSS Probe' }, frame: 48, worldX: 40, worldY: 40, category: 'general', text: xssPayload }),
        });
        await fetch(`${studio.url}/api/collab/proposals`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            author: { role: 'agent', name: 'XSS Probe' },
            title: xssPayload,
            rationale: xssPayload,
            target: 'annotation',
            patch: { action: 'create', text: xssPayload, frame: 48 },
          }),
        });

        await waitUntil(() => cdp.evaluate((payload) => {
          return document.getElementById('collab-messages-list')?.textContent?.includes(payload);
        }, xssPayload), 6000);

        const xssCheck = await cdp.evaluate(() => ({
          hit: Boolean(window.__fmXssHit),
          injectedImgs: document.querySelectorAll('#collab-dock-root img, #pin-overlay img').length,
        }));
        assert.equal(xssCheck.hit, false, 'XSS payload must never execute');
        assert.equal(xssCheck.injectedImgs, 0, 'XSS payload must never inject <img> elements');

        // Verify same-frame timeline review pin dots do NOT overlap (both pins at f48 are spread apart)
        const dotSpread = await cdp.evaluate(() => {
          const dots = Array.from(document.querySelectorAll('.fm-wf-review-pin'));
          return dots.map((d) => ({
            num: d.dataset.pinNum,
            left: d.getBoundingClientRect().left,
            width: d.getBoundingClientRect().width,
          })).sort((a, b) => a.left - b.left);
        });
        assert.ok(dotSpread.length >= 2, 'Expected at least 2 timeline review pin dots at frame 48');
        assert.ok(
          Math.abs(dotSpread[1].left - dotSpread[0].left) >= 6,
          `Same-frame timeline dots must not overlap: ${JSON.stringify(dotSpread)}`,
        );

        // Verify rejecting a proposal with a Vietnamese NFC note persists & renders decisionNote
        const rejNote = 'Giữ nguyên vị trí hiện tại để tránh che chữ';
        const rejPropRes = await fetch(`${studio.url}/api/collab/proposals`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            author: { role: 'agent', name: 'Claude Director' },
            title: 'Reject Me Proposal',
            target: 'timings',
            patch: { version: 1, fps: 60 },
          }),
        });
        assert.equal(rejPropRes.status, 201);
        const { proposal: rejProp } = await rejPropRes.json();

        await cdp.evaluate(() => {
          document.getElementById('collab-subtab-proposals')?.click();
        });
        await waitUntil(() => cdp.evaluate((id) => Boolean(document.querySelector(`[data-proposal-id="${id}"]`)), rejProp.id), 5000);
        await cdp.evaluate(({ id, note }) => {
          const card = document.querySelector(`[data-proposal-id="${id}"]`);
          const inp = card.querySelector('.fm-proposal-note-input');
          inp.value = note;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          card.querySelector('[data-action="reject-proposal"]')?.click();
        }, { id: rejProp.id, note: rejNote });

        await waitUntil(() => cdp.evaluate(({ id, note }) => {
          const card = document.querySelector(`[data-proposal-id="${id}"]`);
          return card?.dataset.proposalStatus === 'rejected' && card?.textContent?.includes(note);
        }, { id: rejProp.id, note: rejNote }), 6000);

        // Verify Auto-Fix QA button works cleanly without errors
        await cdp.evaluate(() => {
          document.getElementById('collab-auto-repair-btn')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => {
          const btn = document.getElementById('collab-auto-repair-btn');
          return btn && !btn.disabled;
        }), 8000);

        // Verify Copy MCP Config JSON snippet (via popover fallback or clipboard) using waitUntil
        await cdp.evaluate(() => {
          document.getElementById('collab-copy-mcp-btn')?.click();
        });
        const mcpCheck = await waitUntil(() => cdp.evaluate(() => {
          const pre = document.getElementById('collab-mcp-pre');
          const txt = pre?.textContent || '';
          return txt.includes('fremion-studio') ? txt : null;
        }), 5000);
        const parsedMcp = JSON.parse(mcpCheck);
        assert.equal(parsedMcp?.mcpServers?.['fremion-studio']?.command, 'node');
        assert.deepEqual(parsedMcp?.mcpServers?.['fremion-studio']?.args, ['bin/fremion-mcp.js']);

        // Close MCP popover if open
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });

        // Verify mcpEntryPath exposed from /api/scene and /api/collab/state (LOW #15)
        const sceneJson = await (await fetch(`${studio.url}/api/scene`)).json();
        const collabStateJson = await (await fetch(`${studio.url}/api/collab/state`, { headers: agentHeaders })).json();
        assert.ok(sceneJson.mcpEntryPath?.endsWith(path.join('bin', 'fremion-mcp.js')), 'Expected mcpEntryPath in /api/scene');
        assert.equal(collabStateJson.mcpEntryPath, sceneJson.mcpEntryPath, 'Expected mcpEntryPath in /api/collab/state');

        // Verify aria-modal="true", 'P' suppressed behind open #collab-mcp-popover, and focus restore on close (MEDIUM #6)
        const mcpModalCheck = await cdp.evaluate(async () => {
          const trigger = document.getElementById('collab-copy-mcp-btn');
          trigger.focus();
          const prevClip = navigator.clipboard?.writeText;
          // Force popover open by testing Escape/P gating while open
          const mod = await import('/collab-panel.js');
          const pop = document.getElementById('collab-mcp-popover');
          const card = pop?.querySelector('[role="dialog"]');
          const hadAriaModal = card?.getAttribute('aria-modal') === 'true';
          // Trigger fallback open via failed clipboard
          if (navigator.clipboard) {
            Object.defineProperty(navigator.clipboard, 'writeText', {
              configurable: true,
              value: () => Promise.reject(new Error('blocked')),
            });
          }
          trigger.click();
          await new Promise((r) => setTimeout(r, 40));
          const opened = pop && !pop.hidden;
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
          const pinModeLeaked = document.getElementById('pin-overlay')?.dataset.pinMode === 'true';
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const closedAfterEsc = pop?.hidden === true;
          const focusRestored = document.activeElement === trigger;
          if (navigator.clipboard && prevClip) {
            Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: prevClip });
          }
          return { hadAriaModal, opened, pinModeLeaked, closedAfterEsc, focusRestored, hasExports: typeof mod.findHitNodeId === 'function' };
        });
        assert.equal(mcpModalCheck.hadAriaModal, true, '#collab-mcp-popover dialog must set aria-modal="true"');
        assert.equal(mcpModalCheck.opened, true, 'Expected MCP popover to open when clipboard fails');
        assert.equal(mcpModalCheck.pinModeLeaked, false, 'P shortcut must be suppressed while #collab-mcp-popover is open');
        assert.equal(mcpModalCheck.closedAfterEsc, true, 'Escape must close #collab-mcp-popover');
        assert.equal(mcpModalCheck.focusRestored, true, 'Focus must return to trigger after closing #collab-mcp-popover');

        // Verify Escape closes #curve-editor-popover BEFORE cancelling Pin Mode (MEDIUM #6)
        const escOrderCheck = await cdp.evaluate(() => {
          const curvePop = document.getElementById('curve-editor-popover');
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
          const pinOn = document.getElementById('pin-overlay')?.dataset.pinMode === 'true';
          if (curvePop) curvePop.hidden = false;
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const curveClosedFirst = curvePop?.hidden === true;
          const pinStillOn = document.getElementById('pin-overlay')?.dataset.pinMode === 'true';
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const pinOffAfterSecondEsc = document.getElementById('pin-overlay')?.dataset.pinMode === 'false';
          return { pinOn, curveClosedFirst, pinStillOn, pinOffAfterSecondEsc };
        });
        assert.equal(escOrderCheck.pinOn, true);
        assert.equal(escOrderCheck.curveClosedFirst, true, 'First Escape must close #curve-editor-popover');
        assert.equal(escOrderCheck.pinStillOn, true, 'Pin Mode must remain active after first Escape closes curve popover');
        assert.equal(escOrderCheck.pinOffAfterSecondEsc, true, 'Second Escape must cancel Pin Mode');

        // Verify remote-reject reverts live preview (HIGH #2) & A->B switch & Stop Preview revert
        const pARes = await fetch(`${studio.url}/api/collab/proposals`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            author: { role: 'agent', name: 'Claude Director' },
            title: 'Preview A',
            target: 'layout',
            patch: { version: 1, nodes: { tut02_eq1: { x: 240, y: 0 } } },
          }),
        });
        const { proposal: propA } = await pARes.json();
        const pBRes = await fetch(`${studio.url}/api/collab/proposals`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            author: { role: 'agent', name: 'Claude Director' },
            title: 'Preview B',
            target: 'layout',
            patch: { version: 1, nodes: { tut02_eq1: { x: -240, y: 0 } } },
          }),
        });
        const { proposal: propB } = await pBRes.json();

        await cdp.evaluate(() => document.getElementById('collab-subtab-proposals')?.click());
        await waitUntil(() => cdp.evaluate(({ a, b }) => (
          Boolean(document.querySelector(`[data-proposal-id="${a}"]`))
          && Boolean(document.querySelector(`[data-proposal-id="${b}"]`))
        ), { a: propA.id, b: propB.id }), 5000);

        // Preview A -> Preview B -> Stop Preview
        await cdp.evaluate((id) => {
          document.querySelector(`[data-proposal-id="${id}"] [data-action="preview-proposal"]`)?.click();
        }, propA.id);
        await waitUntil(() => cdp.evaluate((id) => (
          document.querySelector(`[data-proposal-id="${id}"]`)?.classList.contains('is-previewing')
        ), propA.id), 4000);
        await cdp.evaluate((id) => {
          document.querySelector(`[data-proposal-id="${id}"] [data-action="preview-proposal"]`)?.click();
        }, propB.id);
        await waitUntil(() => cdp.evaluate(({ a, b }) => (
          !document.querySelector(`[data-proposal-id="${a}"]`)?.classList.contains('is-previewing')
          && document.querySelector(`[data-proposal-id="${b}"]`)?.classList.contains('is-previewing')
        ), { a: propA.id, b: propB.id }), 4000);
        // Remote reject of propB MUST hide preview banner AND restore non-previewing state (HIGH #2)
        const remoteRejRes = await fetch(`${studio.url}/api/collab/proposals/${encodeURIComponent(propB.id)}/reject`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({ decidedBy: { role: 'agent', name: 'Claude Director' }, note: 'superseded remotely' }),
        });
        assert.equal(remoteRejRes.status, 200);
        await waitUntil(() => cdp.evaluate(() => (
          document.getElementById('collab-preview-banner')?.hidden === true
        )), 5000);

        // Check reject-note input & pin-reply input have localized aria-labels (MEDIUM #10)
        const ariaCheck = await cdp.evaluate(() => {
          const rejectLbl = document.querySelector('.fm-proposal-note-input')?.getAttribute('aria-label') || '';
          document.getElementById('collab-subtab-pins')?.click();
          const replyLbl = document.querySelector('[data-reply-for-pin]')?.getAttribute('aria-label') || '';
          document.getElementById('collab-subtab-proposals')?.click();
          return { rejectLbl, replyLbl };
        });
        assert.ok(ariaCheck.rejectLbl.length > 0, 'Reject note input must have localized aria-label');
        assert.ok(ariaCheck.replyLbl.length > 0, 'Pin reply input must have localized aria-label');

        // Verify near-frame timeline pins (f48 vs f49) do NOT overlap (MEDIUM #9)
        const nearPinRes = await fetch(`${studio.url}/api/collab/annotations`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({
            author: { role: 'agent', name: 'Claude Director' },
            frame: 49,
            worldX: 80,
            worldY: -20,
            category: 'timing',
            text: 'Pin at frame 49',
          }),
        });
        assert.equal(nearPinRes.status, 201);
        const { annotation: pin49 } = await nearPinRes.json();
        const nearSpread = await waitUntil(() => cdp.evaluate((id49) => {
          const p49 = document.querySelector(`.fm-wf-review-pin[data-annotation-id="${id49}"]`);
          if (!p49) return null;
          const dots = Array.from(document.querySelectorAll('.fm-wf-review-pin'))
            .map((d) => ({ id: d.dataset.annotationId, left: d.getBoundingClientRect().left }))
            .sort((a, b) => a.left - b.left);
          return dots;
        }, pin49.id), 5000);
        for (let i = 1; i < nearSpread.length; i++) {
          assert.ok(
            nearSpread[i].left - nearSpread[i - 1].left >= 8,
            `Near-frame timeline pins must not overlap: ${JSON.stringify(nearSpread)}`,
          );
        }

        // Verify AI Co-Op remains usable at compact 800x600 viewport with subtabs INSIDE dock rect (MEDIUM #8)
        await cdp.setViewport(800, 600);
        const compactCheck = await waitUntil(() => cdp.evaluate(() => {
          const dock = document.querySelector('.fm-right-dock');
          const subtabs = document.querySelector('.fm-collab-subtabs');
          if (!dock || !subtabs) return null;
          const dr = dock.getBoundingClientRect();
          const sr = subtabs.getBoundingClientRect();
          const subtabsInsideDock = sr.height > 0 && sr.top >= dr.top - 1 && sr.bottom <= dr.bottom + 1;
          document.getElementById('collab-subtab-thread')?.click();
          const threadVisible = Boolean(document.getElementById('collab-thread-input')?.getBoundingClientRect().height > 0);
          document.getElementById('collab-subtab-history')?.click();
          const undoVisible = Boolean(document.getElementById('collab-undo-btn')?.getBoundingClientRect().height > 0);
          return {
            subtabsInsideDock,
            dockRect: { top: dr.top, bottom: dr.bottom, height: dr.height },
            subtabsRect: { top: sr.top, bottom: sr.bottom, height: sr.height },
            threadVisible,
            undoVisible,
          };
        }), 5000);
        assert.equal(compactCheck.subtabsInsideDock, true, `Expected .fm-collab-subtabs visible inside .fm-right-dock at 800x600: ${JSON.stringify(compactCheck)}`);
        assert.equal(compactCheck.threadVisible, true, 'Thread composer must remain visible at 800x600');
        assert.equal(compactCheck.undoVisible, true, 'History undo button must remain visible at 800x600');

        // Verify findHitNodeId (HUD priority, hidden/transparent/depth-sorted MultiPlaneMedia planes, container skip),
        // buildProposalDiffRows (list content diff + annotation actual before value),
        // and renderCanvasPins memoization (no redundant DOM rebuild on identical frame/camera)
        const moduleCheck = await cdp.evaluate(async () => {
          const { findHitNodeId, buildProposalDiffRows, CollabPanelController } = await import('/collab-panel.js');
          const camera = {
            getTransformMatrix: (w, h, _t, parallax = 1) => (
              parallax === 0 ? [1, 0, 0, 1, w * 0.5, h * 0.5] : [1, 0, 0, 1, w * 0.5 - 100, h * 0.5]
            ),
          };
          const hudBadge = {
            id: 'hud_badge',
            visible: true,
            opacity: 1,
            _isHud: true,
            getWorldMatrix: () => [1, 0, 0, 1, 0, 0],
            getLocalBounds: () => ({ x: -40, y: -20, width: 80, height: 40 }),
            children: [],
          };
          const worldBehindHud = {
            id: 'world_behind_hud',
            visible: true,
            opacity: 1,
            getWorldMatrix: () => [1, 0, 0, 1, 100, 0],
            getLocalBounds: () => ({ x: -20, y: -10, width: 40, height: 20 }),
            children: [],
          };
          const skipGroup = {
            id: 'skip_group',
            type: 'Group',
            visible: true,
            opacity: 1,
            getWorldMatrix: () => [1, 0, 0, 1, 100, 0],
            getLocalBounds: () => ({ x: -5, y: -5, width: 10, height: 10 }),
            children: [],
          };
          const planeHidden = {
            id: 'plane_hidden',
            visible: true,
            opacity: 1,
            getWorldMatrix: () => [1, 0, 0, 1, 0, 0],
            getLocalBounds: () => ({ x: -10, y: -10, width: 20, height: 20 }),
            children: [],
          };
          const planeBack = {
            id: 'plane_back',
            visible: true,
            opacity: 1,
            getWorldMatrix: () => [1, 0, 0, 1, 0, 0],
            getLocalBounds: () => ({ x: -50, y: -30, width: 100, height: 60 }),
            children: [],
          };
          const planeFront = {
            id: 'plane_front',
            visible: true,
            opacity: 1,
            getWorldMatrix: () => [1, 0, 0, 1, 0, 0],
            getLocalBounds: () => ({ x: -50, y: -30, width: 100, height: 60 }),
            children: [],
          };
          const mpm = {
            id: 'mpm_group',
            visible: true,
            opacity: 1,
            planes: [
              { id: 'front', x: 200, y: 100, depth: 0, order: 1, visible: true, opacity: 1 },
              { id: 'back', x: 200, y: 100, depth: 2, order: 0, visible: true, opacity: 1 },
              { id: 'hidden', x: 200, y: 100, depth: -1, order: 2, visible: false, opacity: 1 },
            ],
            _planeNodes: new Map([['front', planeFront], ['back', planeBack], ['hidden', planeHidden]]),
            _computePlaneParallaxOffset: () => ({ dx: 20, dy: -10 }),
            getWorldMatrix: () => [1, 0, 0, 1, 0, 0],
            getEffectiveParallax: () => 1,
            children: [],
          };
          const stage = {
            camera,
            root: { id: 'stage_root', visible: true, opacity: 1, children: [mpm, worldBehindHud, skipGroup] },
            hud: { id: 'stage_hud', visible: true, opacity: 1, children: [hudBadge] },
          };
          hudBadge.parent = stage.hud;

          const t = (k, v) => {
            if (k === 'collab.diffCurrent') return 'hiện tại';
            if (k === 'collab.diffCount') return `${v.count} mục`;
            return k;
          };
          const diffRows = buildProposalDiffRows({
            target: 'timings',
            patch: { fps: 60, markers: { intro: 2.5, outro: 5 }, beats: [{ id: 'b1', start: 0.5 }, { id: 'b2', start: 2 }] },
          }, { timeline: { fps: 60, markers: new Map([['intro', 1.25]]), beats: [{ id: 'b1', start: 0 }] }, t });

          const sameCountEditRows = buildProposalDiffRows({
            target: 'timings',
            patch: { beats: [{ id: 'b1', start: 1.5 }] },
          }, { timeline: { fps: 60, beats: new Map([['b1', { id: 'b1', start: 0 }]]) }, t });

          const annDiffRows = buildProposalDiffRows({
            target: 'annotation',
            annotationId: 'ann_9',
            patch: { status: 'resolved' },
          }, { annotations: [{ id: 'ann_9', status: 'in_progress' }], t });

          const protoDiffRows = buildProposalDiffRows({
            target: 'layout',
            patch: { nodes: { n1: { toString: 42, constructor: 99, x: 10 } } },
          }, { layoutSidecar: { nodes: { n1: { x: 0 } }, waypoints: {} }, t });

          // renderCanvasPins memoization check
          const fakeOverlay = document.createElement('div');
          const fakeTrack = document.createElement('div');
          fakeTrack.style.cssText = 'position:relative;width:400px;height:20px;';
          document.body.appendChild(fakeTrack);
          const fakeCtrl = new CollabPanelController({
            rootEl: document.createElement('div'),
            pinOverlayEl: fakeOverlay,
            timelinePinTrackEl: fakeTrack,
            getSceneContext: () => ({ stage, width: 1920, height: 1080, fps: 60, currentFrame: 10, durationInFrames: 120 }),
          });
          fakeCtrl.setState({
            annotations: [
              { id: 'ann_f0', frame: 0, worldX: 0, worldY: 0, status: 'open', author: { role: 'human', name: 'u' }, text: 'f0' },
              { id: 'ann_f1', frame: 1, worldX: 0, worldY: 0, status: 'open', author: { role: 'human', name: 'u' }, text: 'f1' },
            ],
            proposals: [], messages: [], presence: [], history: { cursor: 0, total: 0, canUndo: false, canRedo: false, entries: [] },
          });
          const f0Left = fakeTrack.querySelector('[data-annotation-id="ann_f0"]')?.getBoundingClientRect().left ?? -999;
          const trackLeft = fakeTrack.getBoundingClientRect().left;
          const edgeClamped = f0Left >= trackLeft - 1;
          fakeTrack.remove();

          fakeCtrl.setState({
            annotations: [{ id: 'ann_m', frame: 10, worldX: 0, worldY: 0, status: 'open', author: { role: 'human', name: 'u' }, text: 'm' }],
            proposals: [], messages: [], presence: [], history: { cursor: 0, total: 0, canUndo: false, canRedo: false, entries: [] },
          });
          const firstPinEl = fakeOverlay.querySelector('.fm-canvas-pin');
          fakeCtrl.renderCanvasPins();
          const secondPinEl = fakeOverlay.querySelector('.fm-canvas-pin');

          // clearPreview() must defer _renderProposals() while a reject-note input inside proposalsList is focused
          const deferRoot = document.createElement('div');
          document.body.appendChild(deferRoot);
          let previewClearedCount = 0;
          const deferCtrl = new CollabPanelController({
            rootEl: deferRoot,
            getSceneContext: () => ({ stage, width: 1920, height: 1080, fps: 60, currentFrame: 10, durationInFrames: 120 }),
            onPreviewLayout: (p) => { if (p === null) previewClearedCount += 1; },
          });
          const pDef = {
            id: 'prop_defer',
            status: 'pending',
            target: 'layout',
            title: 'Defer Test',
            author: { role: 'agent', name: 'AI' },
            patch: { version: 1, nodes: { tut02_eq1: { x: 123 } } },
          };
          deferCtrl.setState({ annotations: [], proposals: [pDef], messages: [], presence: [], history: { cursor: 0, total: 0, canUndo: false, canRedo: false, entries: [] } });
          deferCtrl.togglePreviewProposal(pDef);
          const noteInput = deferRoot.querySelector('.fm-proposal-note-input');
          noteInput.focus();
          noteInput.value = 'đang gõ';
          noteInput.dispatchEvent(new Event('input', { bubbles: true }));
          deferCtrl.clearPreview();
          const keptFocusOnClearPreview = document.activeElement === noteInput && noteInput.value === 'đang gõ';
          const bannerHiddenImmediately = deferRoot.querySelector('#collab-preview-banner')?.hidden === true;
          deferCtrl.dispose();
          deferRoot.remove();
          fakeCtrl.dispose();

          return {
            hudHit: findHitNodeId(stage, 960, 540, 1920, 1080, 0),
            hudMiss: findHitNodeId(stage, 0, 0, 1920, 1080, 0),
            mpmHit: findHitNodeId(stage, 1080, 630, 1920, 1080, 0),
            diffRows,
            sameCountEditRows,
            annDiffRows,
            protoDiffRows,
            edgeClamped,
            keptFocusOnClearPreview,
            bannerHiddenImmediately,
            previewClearedCount,
            pinDomReused: Boolean(firstPinEl && firstPinEl === secondPinEl),
          };
        });
        assert.equal(moduleCheck.hudHit, 'hud_badge', 'HUD node must beat overlapping world node & skip Group container at (960, 540)');
        assert.equal(moduleCheck.hudMiss, null, 'HUD node must NOT hit-test at origin (0, 0)');
        assert.equal(moduleCheck.mpmHit, 'plane_front', 'Depth-sorted MultiPlaneMedia must return front visible plane and skip hidden plane');
        assert.equal(moduleCheck.pinDomReused, true, 'renderCanvasPins must skip DOM rebuild when frame/camera/annotations are unchanged');
        const byProp = new Map(moduleCheck.diffRows.map((r) => [r.prop, r]));
        assert.equal(byProp.get('fps')?.changed, false);
        assert.equal(byProp.get('marker:intro')?.before, '1.25s');
        assert.equal(byProp.get('marker:intro')?.after, '2.5s');
        assert.equal(byProp.get('marker:outro')?.before, '—');
        assert.equal(byProp.get('marker:outro')?.after, '5s');
        assert.equal(byProp.get('beats')?.before, '1 mục');
        assert.equal(byProp.get('beats')?.after, '2 mục');
        assert.equal(moduleCheck.sameCountEditRows[0]?.changed, true, 'Same-count edited beats list must report changed=true');
        assert.equal(moduleCheck.annDiffRows[0]?.before, 'in_progress', 'Annotation diff must show actual before status');
        assert.equal(moduleCheck.annDiffRows[0]?.after, 'resolved');
        assert.equal(moduleCheck.protoDiffRows.some((r) => r.prop.includes('constructor')), false, 'buildProposalDiffRows must skip forbidden prototype keys');
        assert.equal(moduleCheck.protoDiffRows.find((r) => r.prop.endsWith('.toString'))?.before, '—', 'buildProposalDiffRows must not leak Object.prototype.toString as before value');
        assert.equal(moduleCheck.edgeClamped, true, 'Clustered timeline pin at f0 must stay clamped inside track left edge');
        assert.equal(moduleCheck.keptFocusOnClearPreview, true, 'clearPreview must defer proposals DOM rebuild while reject-note input is focused');
        assert.equal(moduleCheck.bannerHiddenImmediately, true, 'clearPreview must still hide preview banner immediately');
        assert.equal(moduleCheck.previewClearedCount, 1, 'clearPreview must still restore Stage immediately');

        // Verify HIGH #1: local /api/layout commit with X-Fremion-Client-Id echoes clientId cleanly without breaking server undo
        const preHistCount = (await (await fetch(`${studio.url}/api/collab/history`, { headers: agentHeaders })).json()).cursor;
        const csrfToken = await cdp.evaluate(() => document.querySelector('meta[name="fremion-csrf-token"]')?.getAttribute('content') || '');
        const selfClientId = await cdp.evaluate(() => window.sessionStorage.getItem('fremion.studio.humanId') || 'test-client-1');
        const layoutCommitRes = await fetch(`${studio.url}/api/layout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': csrfToken,
            'X-Fremion-Client-Id': selfClientId,
          },
          body: JSON.stringify({ version: 1, nodes: { tut02_eq1: { x: 40, y: 0 } }, waypoints: {} }),
        });
        assert.equal(layoutCommitRes.status, 200);
        const layoutCommitJson = await layoutCommitRes.json();
        assert.ok(layoutCommitJson.historyEntry?.id, 'Expected /api/layout to return historyEntry');
        await waitUntil(() => cdp.evaluate((expectedCursor) => {
          const curText = document.getElementById('collab-history-cursor')?.textContent || '';
          return curText.startsWith(`${expectedCursor} /`);
        }, preHistCount + 1), 5000);
        // Undo that server entry back so disk stays clean
        const undoRes = await fetch(`${studio.url}/api/collab/undo`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': csrfToken,
            'X-Fremion-Client-Id': selfClientId,
          },
          body: '{}',
        });
        assert.equal(undoRes.status, 200);
        await waitUntil(() => cdp.evaluate((expectedCursor) => {
          const curText = document.getElementById('collab-history-cursor')?.textContent || '';
          return curText.startsWith(`${expectedCursor} /`);
        }, preHistCount), 5000);

        // Verify local Undo/Redo count does NOT double-count serverSynced layout entries and clears on scene switch (HIGH #1)
        const undoCountCheck = await cdp.evaluate(() => {
          const undoBtn = document.getElementById('undo-btn');
          return Number(undoBtn?.dataset?.undoCount || '0');
        });
        assert.equal(undoCountCheck, preHistCount, `Expected undoCount=${preHistCount} without double-counting, got ${undoCountCheck}`);

        assertCleanPage(cdp, monitor, 'W10-M3 Co-Creation UI');
      });
    } finally {
      if (studio) await studio.close();
      await tmp.cleanup();
    }
  });
});

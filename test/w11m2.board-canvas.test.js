/**
 * Fremion Wave 11 Milestone 2 (`W11-M2`, `ADR-050`) — Infinite Storyboard Canvas UI Test Suite
 *
 * Real Headless Chrome CDP integration suite covering:
 * 1. Constitutional hygiene across `src/studio/ui/*` + `/board-canvas.js` static headers + `workspace-mode` slot
 * 2. `Board` <-> `Stage` toggle preserves all legacy DOM IDs & cleanly isolates workspace/timeline/shortcuts
 * 3. Real pointer drawing of `Frame 16:9`, `Rect`, `Ellipse`, `Diamond`, `Line`, `Arrow`,
 *    Vietnamese NFC `Text` (with IME composition simulation!), and `Freedraw` -> persisted to `board.excalidraw`
 * 4. Selection, move, resize (8 handles), rotate, duplicate, delete + mode-scoped Undo/Redo isolated from `CollabStore`
 * 5. Live AI agent sketch (`POST /api/board/draw` with agentToken) triggers SSE `board-updated`,
 *    preserves active inline `<textarea>` typing during SSE arrival, and `Accept AI Drafts` clears drafts
 * 6. Honest 1-way `Compile -> Scene` modal (with Vietnamese NFC `title`, `unapproved-drafts` warning,
 *    `overwrite` unchecked by default, `node --check` on compiled output, original `scene.js` untouched)
 * 7. Corrupted `board.excalidraw` read-only alert banner disables destructive mutations
 * 8. Real Headless Chrome `GET /api/board/capture.png?frame=all` and `?frame=0` PNG validation
 * 9. Responsive overflow & clipping audit across `1440x900`, `1280x720`, and `800x600` (`VI` & `EN`)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_W11M2_SCREENSHOT_DIR || '';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs = 10000, intervalMs = 40) {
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

function assertCleanPage(cdp, monitor, label, { allowHttpErrors = false } = {}) {
  const events = cdp.getConsoleEvents();
  const errors = events.filter((e) => e.kind === 'exception' || e.type === 'error');
  const warnings = events.filter((e) => e.type === 'warning');
  assert.equal(errors.length, 0, `${label}: unexpected console/page errors: ${JSON.stringify(errors)}`);
  assert.equal(warnings.length, 0, `${label}: unexpected console warnings: ${JSON.stringify(warnings)}`);
  assert.equal(monitor.failedRequests.length, 0, `${label}: failed requests: ${JSON.stringify(monitor.failedRequests)}`);
  if (!allowHttpErrors) {
    assert.equal(monitor.httpErrors.length, 0, `${label}: HTTP >=400 responses: ${JSON.stringify(monitor.httpErrors)}`);
  }
}

async function createTempScene(prefix) {
  const dirName = `_w11m2_${prefix}_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
  const sceneDir = path.join(REPO_ROOT, 'scenes', dirName);
  await fs.mkdir(sceneDir, { recursive: true });
  const scenePath = path.join(sceneDir, 'scene.js');
  const source = [
    "import { TextNode, PALETTE } from '../../src/index.js';",
    `export const id = '${dirName}';`,
    'export const width = 1920;',
    'export const height = 1080;',
    'export const fps = 60;',
    'export const durationInFrames = 120;',
    'export function setup({ stage }) {',
    `  stage.add(new TextNode({ id: 'hero_title', text: 'Gốc ${dirName}'.normalize('NFC'), x: 960, y: 540, fontSize: 56, color: PALETTE.ink }));`,
    '}',
    'export function evaluate() {}',
    'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
    '',
  ].join('\n');
  await fs.writeFile(scenePath, source.normalize('NFC'), 'utf8');
  return {
    dirName,
    sceneDir,
    scenePath,
    relPath: `scenes/${dirName}/scene.js`,
    source,
  };
}

async function maybeSaveScreenshot(cdp, fileName) {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const out = path.join(SCREENSHOT_DIR, fileName);
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(out, Buffer.from(res.data, 'base64'));
}

async function readPngDims(buf) {
  assert.ok(buf.length > 24, 'PNG buffer too short');
  assert.equal(buf[0], 0x89);
  assert.equal(buf[1], 0x50);
  assert.equal(buf[2], 0x4e);
  assert.equal(buf[3], 0x47);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('W11-M2 / ADR-050 — Board Canvas Hygiene, Registry Slot & Static Serving', () => {
  it('enforces zero Math.random, Date.now, Georgia, external URLs, unsafe DOM sinks, and strict NFC in board-canvas.js and UI', async () => {
    const uiDir = path.join(REPO_ROOT, 'src', 'studio', 'ui');
    const files = (await fs.readdir(uiDir)).filter((f) => /\.(js|mjs|css|html)$/i.test(f)).sort();
    assert.ok(files.includes('board-canvas.js'), 'Missing src/studio/ui/board-canvas.js');

    for (const file of files) {
      const text = await fs.readFile(path.join(uiDir, file), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(text), false, `${file} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(text), false, `${file} must not use Date.now()`);
      assert.equal(/\bGeorgia\b/i.test(text), false, `${file} must not reference Georgia`);
      assert.equal(/https?:\/\//i.test(text), false, `${file} must not contain external http(s) URLs`);
      assert.equal(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(|new\s+Function\s*\(|document\.write\s*\(|\.cssText\b|javascript:|srcdoc/i.test(text), false, `${file} must not use unsafe DOM sinks`);
      assert.equal(text.normalize('NFC'), text, `${file} must be strictly NFC-normalized`);
    }

    const panelRegSrc = await fs.readFile(path.join(uiDir, 'panel-registry.js'), 'utf8');
    assert.match(panelRegSrc, /'workspace-mode'/);
    for (const slot of ['left-rail', 'right-dock', 'inspector-section', 'stage-overlay']) {
      assert.match(panelRegSrc, new RegExp(`'${slot}'`), `panel-registry must preserve slot '${slot}'`);
    }
  });

  it('serves /board-canvas.js with nosniff and no-store headers', async () => {
    const tmp = await createTempScene('route');
    let studio = null;
    try {
      studio = await startStudioServer(tmp.scenePath, { port: 0, watch: false });
      const res = await fetch(`${studio.url}/board-canvas.js`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/javascript/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await studio?.close();
      await fs.rm(tmp.sceneDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

describe('W11-M2 / ADR-050 — Interactive Infinite Board Canvas in Headless Chrome CDP', () => {
  it('verifies Board<->Stage mode toggle, all drawing tools, Vietnamese NFC IME editing, undo/redo isolation, live AI SSE drafts, 1-way compile, PNG capture & responsive layouts', async () => {
    const tmp = await createTempScene('cdp');
    const compiledDirName = `_w11m2_compiled_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
    const compiledRel = `scenes/${compiledDirName}/scene.js`;
    const compiledAbsDir = path.join(REPO_ROOT, 'scenes', compiledDirName);

    let studio = null;
    try {
      studio = await startStudioServer(tmp.scenePath, { port: 0, watch: false });
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        const monitor = attachNetworkMonitor(cdp);
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        // 1. Verify legacy DOM IDs preserved & Stage mode active by default
        const initState = await cdp.evaluate(() => {
          const legacyIds = [
            'scene-title', 'scene-switcher', 'scene-meta', 'cmd-palette-btn',
            'collab-presence-pill', 'undo-btn', 'redo-btn', 'lang-toggle-btn',
            'render-thumb-btn', 'render-mp4-btn', 'left-rail', 'left-drawer',
            'stage-viewport', 'fm-stage', 'fm-math-layer', 'inspector-panel',
            'timeline-bar', 'frame-scrubber', 'dope-sheet-panel',
          ];
          const missing = legacyIds.filter((id) => !document.getElementById(id));
          return {
            missing,
            mode: document.documentElement.dataset.fmWorkspaceMode,
            stageActive: document.getElementById('mode-stage-btn')?.getAttribute('aria-selected'),
            boardActive: document.getElementById('mode-board-btn')?.getAttribute('aria-selected'),
            boardHidden: document.getElementById('board-workspace')?.hidden,
            workspaceHidden: document.getElementById('fm-workspace-main')?.hidden,
            timelineHidden: document.getElementById('timeline-bar')?.hidden,
          };
        });
        assert.deepEqual(initState.missing, [], `Missing legacy DOM IDs: ${initState.missing.join(', ')}`);
        assert.equal(initState.mode, 'stage');
        assert.equal(initState.stageActive, 'true');
        assert.equal(initState.boardActive, 'false');
        assert.equal(initState.boardHidden, true);
        assert.equal(initState.workspaceHidden, false);
        assert.equal(initState.timelineHidden, false);

        // Switch to Board mode
        await cdp.evaluate(() => document.getElementById('mode-board-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('board-workspace')?.hidden === false), 5000);
        const boardOnState = await cdp.evaluate(() => ({
          mode: document.documentElement.dataset.fmWorkspaceMode,
          workspaceHidden: document.getElementById('fm-workspace-main')?.hidden,
          timelineHidden: document.getElementById('timeline-bar')?.hidden,
          canvasW: document.getElementById('fm-board-canvas')?.width || 0,
          canvasH: document.getElementById('fm-board-canvas')?.height || 0,
        }));
        assert.equal(boardOnState.mode, 'board');
        assert.equal(boardOnState.workspaceHidden, true);
        assert.equal(boardOnState.timelineHidden, true);
        assert.ok(boardOnState.canvasW > 600 && boardOnState.canvasH > 400);

        // 2. Add Frame 16:9 via quick button + draw Rect, Ellipse, Diamond, Line, Arrow, Freedraw via real pointer gestures
        await cdp.evaluate(() => document.getElementById('board-add-frame-btn').click());
        await waitUntil(async () => {
          const b = await (await fetch(`${studio.url}/api/board`)).json();
          return b.frames?.length === 1;
        }, 5000);

        const drawShape = async (tool, x1, y1, x2, y2, steps = 4) => {
          await cdp.evaluate(({ t, a, b, c, d, n }) => {
            document.querySelector(`[data-board-tool="${t}"]`).click();
            const canvas = document.getElementById('fm-board-canvas');
            const rect = canvas.getBoundingClientRect();
            const mk = (type, x, y, buttons) => new PointerEvent(type, {
              bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons,
              clientX: rect.left + x, clientY: rect.top + y, pressure: 0.6,
            });
            canvas.dispatchEvent(mk('pointerdown', a, b, 1));
            for (let i = 1; i <= n; i++) {
              const p = i / n;
              canvas.dispatchEvent(mk('pointermove', a + (c - a) * p, b + (d - b) * p, 1));
            }
            canvas.dispatchEvent(mk('pointerup', c, d, 0));
          }, { t: tool, a: x1, b: y1, c: x2, d: y2, n: steps });
          await sleep(160);
        };

        await drawShape('rectangle', 320, 260, 560, 390);
        await drawShape('ellipse', 620, 260, 820, 390);
        await drawShape('diamond', 880, 250, 1060, 400);
        await drawShape('line', 320, 470, 560, 470);
        await drawShape('arrow', 580, 470, 820, 470);
        await drawShape('freedraw', 880, 460, 1080, 520, 8);

        // 3. Text (T) tool with Vietnamese NFC + IME composition protection
        await cdp.evaluate(() => {
          document.querySelector('[data-board-tool="text"]').click();
          const canvas = document.getElementById('fm-board-canvas');
          const rect = canvas.getBoundingClientRect();
          canvas.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 2, button: 0, buttons: 1,
            clientX: rect.left + 360, clientY: rect.top + 560,
          }));
          canvas.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 2, button: 0, buttons: 0,
            clientX: rect.left + 360, clientY: rect.top + 560,
          }));
          const ed = document.getElementById('board-inline-editor');
          if (!ed) throw new Error('Inline text editor failed to open');
          ed.dispatchEvent(new Event('compositionstart', { bubbles: true }));
          ed.value = 'Đạo hà'.normalize('NFD');
          // Enter during IME composition MUST NOT commit or close the editor!
          ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
          if (!document.getElementById('board-inline-editor')) {
            throw new Error('IME composition Enter prematurely closed inline editor!');
          }
          ed.value = 'Đạo hàm & Tích phân'.normalize('NFD');
          ed.dispatchEvent(new Event('compositionend', { bubbles: true }));
          ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        });

        await waitUntil(async () => {
          const b = await (await fetch(`${studio.url}/api/board`)).json();
          const types = new Set(b.board.elements.filter((e) => !e.isDeleted).map((e) => e.type));
          return ['frame', 'rectangle', 'ellipse', 'diamond', 'line', 'arrow', 'freedraw', 'text'].every((t) => types.has(t));
        }, 6000);

        // Verify disk persistence & NFC Vietnamese normalization
        const boardDisk = JSON.parse(await fs.readFile(path.join(tmp.sceneDir, 'board.excalidraw'), 'utf8'));
        const textEl = boardDisk.elements.find((e) => !e.isDeleted && e.type === 'text');
        assert.ok(textEl, 'Expected text element persisted in board.excalidraw');
        assert.equal(textEl.text, 'Đạo hàm & Tích phân'.normalize('NFC'));

        // Rename Frame #1 via Board API & wait for SSE refresh
        const firstFrameId = boardDisk.elements.find((e) => !e.isDeleted && e.type === 'frame').id;
        const csrfToken = await cdp.evaluate(() => document.querySelector('meta[name="fremion-csrf-token"]')?.content || '');
        const renameRes = await fetch(`${studio.url}/api/board/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrfToken },
          body: JSON.stringify({
            elements: [{ ...boardDisk.elements.find((e) => e.id === firstFrameId), name: 'Mở đầu: Đạo hàm & Tích phân' }],
            author: 'human',
            draft: false,
          }),
        });
        assert.equal(renameRes.status, 200);
        await waitUntil(async () => {
          const b = await (await fetch(`${studio.url}/api/board`)).json();
          return b.frames?.[0]?.name === 'Mở đầu: Đạo hàm & Tích phân'.normalize('NFC');
        }, 5000);
        await sleep(200);

        await waitUntil(() => cdp.evaluate(() => {
          const chips = Array.from(document.querySelectorAll('.fm-board-frame-chip-name')).map((el) => el.textContent);
          return chips.some((c) => c.includes('Mở đầu'));
        }), 5000);

        // 4. Test Mode-Scoped Undo / Redo (does NOT touch CollabStore history!)
        const collabBefore = await (await fetch(`${studio.url}/api/collab/state`)).json();
        const countBeforeUndo = (await (await fetch(`${studio.url}/api/board`)).json()).board.elements.filter((e) => !e.isDeleted).length;
        await cdp.evaluate(() => document.getElementById('undo-btn').click());
        await waitUntil(async () => {
          const b = await (await fetch(`${studio.url}/api/board`)).json();
          const btnReady = await cdp.evaluate(() => document.getElementById('redo-btn')?.disabled === false);
          return b.canRedo === true && btnReady;
        }, 5000);
        await cdp.evaluate(() => document.getElementById('redo-btn').click());
        await waitUntil(async () => {
          const b = await (await fetch(`${studio.url}/api/board`)).json();
          return b.frames?.[0]?.name === 'Mở đầu: Đạo hàm & Tích phân'.normalize('NFC')
            && b.board.elements.filter((e) => !e.isDeleted).length === countBeforeUndo;
        }, 5000);
        const collabAfter = await (await fetch(`${studio.url}/api/collab/state`)).json();
        assert.equal(collabAfter.history?.total ?? 0, collabBefore.history?.total ?? 0, 'Board Undo/Redo must NOT mutate CollabStore history');

        // 5. Open inline editor, send live AI agent sketch via agentToken -> verify SSE preserves active typing!
        await cdp.evaluate(() => {
          document.querySelector('[data-board-tool="text"]').click();
          const canvas = document.getElementById('fm-board-canvas');
          const rect = canvas.getBoundingClientRect();
          canvas.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 3, button: 0, buttons: 1,
            clientX: rect.left + 480, clientY: rect.top + 610,
          }));
          canvas.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 3, button: 0, buttons: 0,
            clientX: rect.left + 480, clientY: rect.top + 610,
          }));
          const ed = document.getElementById('board-inline-editor');
          ed.value = 'Đang gõ chưa lưu';
        });

        // AI sketches 2 draft elements while human is actively typing
        const aiRes = await fetch(`${studio.url}/api/board/draw`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': studio.agentToken,
          },
          body: JSON.stringify({
            elements: [
              { id: 'ai_box_1', type: 'rectangle', x: 1280, y: 180, width: 480, height: 260, strokeColor: '#60A5FA', backgroundColor: '#0B1D33', strokeWidth: 3 },
              { id: 'ai_txt_1', type: 'text', x: 1320, y: 245, width: 400, height: 120, text: 'Phác thảo AI: Ý tưởng đồ thị f\'(x)', fontSize: 32, strokeColor: '#60A5FA' },
            ],
            note: 'AI sketch',
          }),
        });
        assert.equal(aiRes.status, 200);
        await sleep(250);

        // Inline editor MUST still be mounted with exact user text!
        const stillEditing = await cdp.evaluate(() => {
          const ed = document.getElementById('board-inline-editor');
          return ed ? ed.value : null;
        });
        assert.equal(stillEditing, 'Đang gõ chưa lưu', 'SSE board-updated MUST NOT clobber active inline editing!');

        // Cancel inline editor -> queued SSE refresh runs immediately and draft badge updates to 2
        await cdp.evaluate(() => {
          const ed = document.getElementById('board-inline-editor');
          ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('board-draft-badge')?.textContent?.trim() === '2'), 5000);

        // Fit board cleanly & take 1440x900 screenshot WITH AI draft highlight visible!
        await cdp.evaluate(() => document.getElementById('board-fit-btn').click());
        await sleep(200);
        await maybeSaveScreenshot(cdp, 'w11m2_board_1440x900.png');

        // Responsive check: 1440x900, 1280x720, 800x600 (VI and EN) + Frame selected zero-overlap audit
        await cdp.evaluate(() => {
          const firstChip = document.querySelector('.fm-board-frame-chip');
          firstChip?.click();
        });
        await sleep(260);
        const assertNoBarOverlap = async (label) => {
          const m = await cdp.evaluate(() => {
            const sb = document.getElementById('board-style-bar');
            const as = document.getElementById('board-action-strip');
            const sr = sb && !sb.hidden ? sb.getBoundingClientRect() : null;
            const ar = as ? as.getBoundingClientRect() : null;
            const overlaps = Boolean(
              sr && ar
              && sr.right > ar.left + 1
              && sr.left < ar.right - 1
              && sr.bottom > ar.top + 1
              && sr.top < ar.bottom - 1,
            );
            return { overlaps, sr: sr ? { l: sr.left, r: sr.right, t: sr.top, b: sr.bottom } : null, ar: ar ? { l: ar.left, r: ar.right, t: ar.top, b: ar.bottom } : null };
          });
          assert.equal(m.overlaps, false, `${label}: #board-style-bar overlaps #board-action-strip: ${JSON.stringify(m)}`);
        };
        await assertNoBarOverlap('1440x900 VI frame-selected');

        // Also re-save 1440x900 screenshot with Frame selected showing clean non-overlapping bars
        await cdp.evaluate(() => document.getElementById('board-fit-btn').click());
        await sleep(140);
        await maybeSaveScreenshot(cdp, 'w11m2_board_1440x900.png');

        // Responsive check: 1280x720 (VI & EN with Frame selected!)
        await cdp.setViewport(1280, 720);
        await sleep(160);
        await cdp.evaluate(() => document.getElementById('board-fit-btn').click());
        await sleep(140);
        const resp1280 = await cdp.evaluate(() => {
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const modeToggle = document.getElementById('workspace-mode-toggle').getBoundingClientRect();
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            toolbarH: toolbar.height,
            modeRight: modeToggle.right,
            toolbarRight: toolbar.right,
          };
        });
        assert.ok(resp1280.scrollW <= resp1280.innerW + 1, `Horizontal overflow at 1280x720: ${resp1280.scrollW}`);
        assert.ok(resp1280.toolbarH <= 56, `Toolbar wrapped at 1280x720: ${resp1280.toolbarH}px`);
        assert.ok(resp1280.modeRight <= resp1280.toolbarRight + 1);
        await assertNoBarOverlap('1280x720 VI frame-selected');
        await maybeSaveScreenshot(cdp, 'w11m2_board_1280x720.png');

        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(120);
        await assertNoBarOverlap('1280x720 EN frame-selected');
        // MEDIUM #17 + live toast re-translation: verify EN i18n parity
        const i18nEnCheck = await cdp.evaluate(() => ({
          opacityAria: document.getElementById('board-opacity-slider')?.getAttribute('aria-label') || '',
          frameTitleAria: document.getElementById('board-frame-title-input')?.getAttribute('aria-label') || '',
          width1Aria: document.querySelector('[data-stroke-width="1"]')?.getAttribute('aria-label') || '',
          acceptAria: document.getElementById('board-accept-drafts-btn')?.getAttribute('aria-label') || '',
          capAlt: document.getElementById('board-capture-img')?.getAttribute('alt') || '',
          transparentTitle: document.querySelector('[data-fill-color="transparent"]')?.getAttribute('title') || '',
          strokeHasAriaPressed: Array.from(document.querySelectorAll('[data-stroke-color]')).every((b) => b.hasAttribute('aria-pressed')),
          fillHasAriaPressed: Array.from(document.querySelectorAll('[data-fill-color]')).every((b) => b.hasAttribute('aria-pressed')),
          widthHasAriaPressed: Array.from(document.querySelectorAll('[data-stroke-width]')).every((b) => b.hasAttribute('aria-pressed')),
          chipCurrent: document.querySelector('.fm-board-frame-chip.is-active')?.getAttribute('aria-current') || '',
          stagePanelRole: document.getElementById('fm-workspace-main')?.getAttribute('role') || '',
          boardPanelRole: document.getElementById('board-workspace')?.getAttribute('role') || '',
          outDescBy: document.getElementById('board-compile-outpath')?.getAttribute('aria-describedby') || '',
          toastVisible: !document.getElementById('board-toast')?.hidden,
          toastText: document.getElementById('board-toast')?.textContent || '',
        }));
        assert.equal(i18nEnCheck.opacityAria, 'Opacity');
        assert.equal(i18nEnCheck.frameTitleAria, 'Frame');
        assert.equal(i18nEnCheck.width1Aria, 'Stroke width 1px');
        assert.match(i18nEnCheck.acceptAria, /Accept 2 AI draft/);
        assert.equal(i18nEnCheck.capAlt, 'Board PNG Capture');
        assert.equal(i18nEnCheck.transparentTitle, 'Transparent');
        assert.equal(i18nEnCheck.strokeHasAriaPressed, true);
        assert.equal(i18nEnCheck.fillHasAriaPressed, true);
        assert.equal(i18nEnCheck.widthHasAriaPressed, true);
        assert.equal(i18nEnCheck.chipCurrent, 'true');
        assert.equal(i18nEnCheck.stagePanelRole, 'tabpanel');
        assert.equal(i18nEnCheck.boardPanelRole, 'tabpanel');
        assert.equal(i18nEnCheck.outDescBy, 'board-compile-feedback');
        if (i18nEnCheck.toastVisible) {
          assert.match(i18nEnCheck.toastText, /AI sketched 2 draft/, `Active toast must re-translate to EN, got: ${i18nEnCheck.toastText}`);
        }
        await maybeSaveScreenshot(cdp, 'w11m2_board_1280x720_en.png');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(80);

        // Responsive check: 800x600 (VI and EN) with Frame selected + crisp AI accept pill
        await cdp.setViewport(800, 600);
        await sleep(180);
        await cdp.evaluate(() => document.getElementById('board-fit-btn').click());
        await sleep(160);
        const resp800Vi = await cdp.evaluate(() => {
          const mode = document.getElementById('workspace-mode-toggle').getBoundingClientRect();
          const toolbar = document.querySelector('.fm-toolbar').getBoundingClientRect();
          const stageBtn = document.getElementById('mode-stage-btn').getBoundingClientRect();
          const boardBtn = document.getElementById('mode-board-btn').getBoundingClientRect();
          const acceptShort = document.querySelector('.fm-board-accept-short');
          const acceptShortStyle = acceptShort ? getComputedStyle(acceptShort).display : 'none';
          const acceptAria = document.getElementById('board-accept-drafts-btn')?.getAttribute('aria-label') || '';
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            sameLine: Math.abs(stageBtn.top - boardBtn.top) <= 2,
            modeRight: mode.right,
            toolbarRight: toolbar.right,
            acceptShortText: acceptShort?.textContent?.trim() || '',
            acceptShortVisible: acceptShortStyle !== 'none',
            acceptAria,
          };
        });
        assert.ok(resp800Vi.scrollW <= resp800Vi.innerW + 1, `Horizontal overflow at 800x600 VI: ${resp800Vi.scrollW}`);
        assert.equal(resp800Vi.sameLine, true, 'Mode toggle must stay single-line at 800x600 VI');
        assert.ok(resp800Vi.modeRight <= resp800Vi.toolbarRight + 1);
        assert.equal(resp800Vi.acceptShortText, 'AI');
        assert.equal(resp800Vi.acceptShortVisible, true, 'Compact AI prefix must be visible at 800x600');
        assert.ok(resp800Vi.acceptAria.length > 0, 'Accept button must have descriptive aria-label');
        await maybeSaveScreenshot(cdp, 'w11m2_board_800x600.png');

        // Toggle EN and verify zero overflow at 800x600
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await sleep(100);
        const resp800En = await cdp.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          boardLabel: document.getElementById('mode-board-btn')?.textContent?.trim(),
        }));
        assert.equal(resp800En.boardLabel, 'Board');
        assert.ok(resp800En.scrollW <= resp800En.innerW + 1, `Horizontal overflow at 800x600 EN: ${resp800En.scrollW}`);
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await cdp.setViewport(1440, 900);
        await sleep(150);

        // 6. Test 1-way Compile -> Scene modal (keeps overwrite UNCHECKED by default, special chars title, includeDrafts=false 409, unapproved-drafts warning, 1-click Open in Stage!)
        await cdp.evaluate(() => document.getElementById('board-compile-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('board-compile-modal-backdrop')?.hidden), 3000);
        const modalInit = await cdp.evaluate(() => ({
          overwriteChecked: document.getElementById('board-compile-overwrite').checked,
          noticeText: document.getElementById('board-compile-oneway-notice').textContent,
        }));
        assert.equal(modalInit.overwriteChecked, false, 'Overwrite checkbox MUST default to unchecked');
        assert.match(modalInit.noticeText, /1 chiều/i);

        // Verify includeDrafts: false refuses compile when AI drafts exist (HTTP 409)
        const rejectDraftsRes = await fetch(`${studio.url}/api/board/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrfToken },
          body: JSON.stringify({ outPath: compiledRel, includeDrafts: false }),
        });
        assert.equal(rejectDraftsRes.status, 409, 'Expected HTTP 409 when includeDrafts: false with active drafts');

        const specialTitle = 'Bài giảng "Đạo hàm" $& Tích phân'.normalize('NFD');
        await cdp.evaluate(({ rel, sId, ttl }) => {
          const outInp = document.getElementById('board-compile-outpath');
          outInp.value = rel;
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('board-compile-scene-id').value = sId;
          document.getElementById('board-compile-title').value = ttl;
          document.getElementById('board-compile-submit-btn').click();
        }, { rel: compiledRel, sId: compiledDirName, ttl: specialTitle });

        await waitUntil(() => cdp.evaluate(() => !document.getElementById('board-compile-open-stage-btn').hidden), 8000);
        const compileFb = await cdp.evaluate(() => document.getElementById('board-compile-feedback').textContent);
        assert.match(compileFb, /unapproved-drafts/);
        const ctaHierarchy = await cdp.evaluate(() => ({
          openPrimary: document.getElementById('board-compile-open-stage-btn').classList.contains('fm-btn-primary'),
          submitPrimary: document.getElementById('board-compile-submit-btn').classList.contains('fm-btn-primary'),
        }));
        assert.equal(ctaHierarchy.openPrimary, true, 'Open in Stage must be primary CTA after compile');
        assert.equal(ctaHierarchy.submitPrimary, false, 'Compile button must demote after compile');
        await maybeSaveScreenshot(cdp, 'w11m2_board_compile_modal_1440x900.png');

        // Verify compiled scene file parses cleanly, NFC + $& preserved verbatim, and original scene.js is UNTOUCHED
        const compiledAbsPath = path.join(REPO_ROOT, compiledRel);
        execFileSync(process.execPath, ['--check', compiledAbsPath], { stdio: 'inherit' });
        const compiledSrc = await fs.readFile(compiledAbsPath, 'utf8');
        assert.ok(compiledSrc.includes(JSON.stringify(specialTitle.normalize('NFC'))), 'Expected exact NFC + $& + quotes title exported');
        assert.equal(await fs.readFile(tmp.scenePath, 'utf8'), tmp.source, 'Original scene.js must remain untouched by 1-way compile');

        // HIGH #4: Test Tab / Shift+Tab focus trap inside #board-compile-modal
        const compileTrap = await cdp.evaluate(() => {
          const dlg = document.getElementById('board-compile-modal');
          const sel = 'a[href]:not([aria-disabled="true"]):not([tabindex="-1"]),button:not(:disabled):not([tabindex="-1"]),input:not(:disabled):not([type="hidden"]):not([tabindex="-1"]),select:not(:disabled):not([tabindex="-1"]),textarea:not(:disabled):not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])';
          const focusables = Array.from(dlg.querySelectorAll(sel)).filter((el) => !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0);
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          last.focus();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
          const wrappedForward = document.activeElement === first;
          first.focus();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
          const wrappedBackward = document.activeElement === last;
          return { count: focusables.length, wrappedForward, wrappedBackward };
        });
        assert.ok(compileTrap.count >= 4, 'Expected focusable controls inside compile modal');
        assert.equal(compileTrap.wrappedForward, true, 'Tab on last compile modal element must wrap to first');
        assert.equal(compileTrap.wrappedBackward, true, 'Shift+Tab on first compile modal element must wrap to last');

        // Verify stale Open in Stage button hides when user edits path to invalid
        await cdp.evaluate(() => {
          const outInp = document.getElementById('board-compile-outpath');
          outInp.value = '../escape.js';
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
        });
        assert.equal(await cdp.evaluate(() => document.getElementById('board-compile-open-stage-btn').hidden), true, 'Open in Stage must hide when outPath edited to invalid');

        // HIGH #3 + #4: Test Capture PNG modal real HTTP error handling (404/503), Blob URL, Retry, and Tab focus trap
        await cdp.evaluate(() => document.getElementById('board-compile-close-btn').click());
        const captureErrCheck = await cdp.evaluate(async () => {
          const origFetch = window.fetch.bind(window);
          let mode = '503';
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/board/capture.png')) {
              if (mode === '503') {
                return new Response(JSON.stringify({ ok: false, error: 'Storyboard capture already in progress' }), {
                  status: 503,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
              if (mode === '404') {
                return new Response(JSON.stringify({ ok: false, error: 'Frame 99 not found' }), {
                  status: 404,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
            return origFetch(url, init);
          };
          try {
            document.getElementById('board-capture-btn').click();
            await new Promise((r) => setTimeout(r, 120));
            const s503 = {
              statusText: document.getElementById('board-capture-status').textContent,
              dlDisabled: document.getElementById('board-capture-download-link').getAttribute('aria-disabled'),
              dlHref: document.getElementById('board-capture-download-link').getAttribute('href'),
              retryVisible: !document.getElementById('board-capture-retry-btn').hidden,
            };
            // Verify Tab focus trap inside Capture modal
            const dlg = document.getElementById('board-capture-modal');
            const focusables = Array.from(dlg.querySelectorAll('button:not(:disabled),a[href]:not([aria-disabled="true"])')).filter((el) => !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0);
            focusables[focusables.length - 1].focus();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
            const capWrappedFwd = document.activeElement === focusables[0];
            focusables[0].focus();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
            const capWrappedBwd = document.activeElement === focusables[focusables.length - 1];

            mode = '404';
            document.getElementById('board-capture-retry-btn').click();
            await new Promise((r) => setTimeout(r, 120));
            const s404 = {
              statusText: document.getElementById('board-capture-status').textContent,
              dlDisabled: document.getElementById('board-capture-download-link').getAttribute('aria-disabled'),
            };
            return { s503, s404, capWrappedFwd, capWrappedBwd, capFocusCount: focusables.length };
          } finally {
            window.fetch = origFetch;
          }
        });
        assert.match(captureErrCheck.s503.statusText, /chụp PNG khác|already in progress/i);
        assert.equal(captureErrCheck.s503.dlDisabled, 'true');
        assert.equal(captureErrCheck.s503.dlHref, null);
        assert.equal(captureErrCheck.s503.retryVisible, true);
        assert.ok(captureErrCheck.capFocusCount >= 2);
        assert.equal(captureErrCheck.capWrappedFwd, true, 'Tab on last capture modal element must wrap to first');
        assert.equal(captureErrCheck.capWrappedBwd, true, 'Shift+Tab on first capture modal element must wrap to last');
        assert.match(captureErrCheck.s404.statusText, /Frame 99 not found/);
        assert.equal(captureErrCheck.s404.dlDisabled, 'true');

        // Retry against REAL server -> loads Blob URL for BOTH img.src and download link!
        await cdp.evaluate(() => document.getElementById('board-capture-retry-btn').click());
        await waitUntil(() => cdp.evaluate(() => {
          const img = document.getElementById('board-capture-img');
          return Boolean(img && !img.hidden && img.complete && img.naturalWidth === 1280);
        }), 20000);
        const capBlobCheck = await cdp.evaluate(() => ({
          imgSrc: document.getElementById('board-capture-img').src,
          dlHref: document.getElementById('board-capture-download-link').href,
          dlDisabled: document.getElementById('board-capture-download-link').getAttribute('aria-disabled'),
        }));
        assert.match(capBlobCheck.imgSrc, /^blob:/, 'Capture preview image must use Blob URL');
        assert.equal(capBlobCheck.dlHref, capBlobCheck.imgSrc, 'Download link must reuse exact Blob URL (no 2nd render)');
        assert.equal(capBlobCheck.dlDisabled, 'false');
        await cdp.evaluate(() => document.getElementById('board-capture-close-btn').click());

        // Accept AI Drafts -> draftCount returns to 0
        await cdp.evaluate(() => document.getElementById('board-accept-drafts-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('board-draft-badge')?.textContent?.trim() === '0'), 5000);

        // 7. Real Headless Chrome capture.png checks (?frame=all & ?frame=0)
        const capAll = await fetch(`${studio.url}/api/board/capture.png?frame=all&width=1280&height=720`);
        assert.equal(capAll.status, 200);
        assert.deepEqual(await readPngDims(Buffer.from(await capAll.arrayBuffer())), { width: 1280, height: 720 });

        const cap0 = await fetch(`${studio.url}/api/board/capture.png?frame=0&width=1280&height=720`);
        assert.equal(cap0.status, 200);
        assert.deepEqual(await readPngDims(Buffer.from(await cap0.arrayBuffer())), { width: 1280, height: 720 });

        // 8. Test 1-click "Mở trong Stage" transition from compile modal (switches cleanly back to Stage & resets board state for new scene!)
        await cdp.evaluate(() => document.getElementById('board-compile-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('board-compile-modal-backdrop')?.hidden), 3000);
        await cdp.evaluate(({ rel, sId }) => {
          const outInp = document.getElementById('board-compile-outpath');
          outInp.value = rel;
          outInp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('board-compile-scene-id').value = sId;
          document.getElementById('board-compile-overwrite').checked = true;
          document.getElementById('board-compile-submit-btn').click();
        }, { rel: compiledRel, sId: compiledDirName });
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('board-compile-open-stage-btn').hidden), 8000);
        await cdp.evaluate(() => document.getElementById('board-compile-open-stage-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmWorkspaceMode === 'stage' && document.getElementById('scene-title')?.textContent?.includes('_w11m2_compiled_')), 8000);

        const backStage = await cdp.evaluate(() => ({
          mode: document.documentElement.dataset.fmWorkspaceMode,
          boardHidden: document.getElementById('board-workspace').hidden,
          workspaceHidden: document.getElementById('fm-workspace-main').hidden,
          timelineHidden: document.getElementById('timeline-bar').hidden,
        }));
        assert.equal(backStage.mode, 'stage');
        assert.equal(backStage.boardHidden, true);
        assert.equal(backStage.workspaceHidden, false);
        assert.equal(backStage.timelineHidden, false);

        assertCleanPage(cdp, monitor, 'W11-M2 Board Canvas CDP', { allowHttpErrors: true });
      }, { width: 1440, height: 900, workspacePrefix: 'fm-w11m2-' });
    } finally {
      await studio?.close();
      await fs.rm(tmp.sceneDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      await fs.rm(compiledAbsDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('displays degraded read-only warning banner, blocks shortcuts, and recovers when Reload is clicked after fixing board.excalidraw', async () => {
    const cleanTmp = await createTempScene('clean');
    const tmp = await createTempScene('corrupt');
    await fs.writeFile(path.join(tmp.sceneDir, 'board.excalidraw'), '{not valid json!!!', 'utf8');
    let studio = null;
    try {
      studio = await startStudioServer(cleanTmp.scenePath, { port: 0, watch: false });
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        const monitor = attachNetworkMonitor(cdp);
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        const csrfToken = await cdp.evaluate(() => document.querySelector('meta[name="fremion-csrf-token"]')?.content || '');
        const switchRes = await fetch(`${studio.url}/api/scene/select`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrfToken },
          body: JSON.stringify({ relPath: tmp.relPath }),
        });
        assert.equal(switchRes.status, 200);
        const switchJson = await switchRes.json();
        assert.ok(switchJson.boardError, 'Expected scene/select to report boardError for corrupted board.excalidraw');

        await cdp.evaluate(() => document.getElementById('mode-board-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('board-corrupted-banner')?.hidden === false), 5000);

        // Press 'r' (rectangle tool) while corrupted -> MUST stay on select/hand!
        await cdp.evaluate(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
        });

        const corruptState = await cdp.evaluate(() => ({
          bannerVisible: !document.getElementById('board-corrupted-banner').hidden,
          detailText: document.getElementById('board-corrupted-detail')?.textContent || '',
          addFrameDisabled: document.getElementById('board-add-frame-btn').disabled,
          compileDisabled: document.getElementById('board-compile-btn').disabled,
          rectToolDisabled: document.querySelector('[data-board-tool="rectangle"]').disabled,
          rectToolPressed: document.querySelector('[data-board-tool="rectangle"]').getAttribute('aria-pressed'),
          handToolEnabled: !document.querySelector('[data-board-tool="hand"]').disabled,
        }));
        assert.equal(corruptState.bannerVisible, true);
        assert.ok(corruptState.detailText.length > 0, 'Expected corrupted error details in banner');
        assert.equal(corruptState.addFrameDisabled, true);
        assert.equal(corruptState.compileDisabled, true);
        assert.equal(corruptState.rectToolDisabled, true);
        assert.equal(corruptState.rectToolPressed, 'false', 'Shortcut R must NOT activate disabled tool when corrupted');
        assert.equal(corruptState.handToolEnabled, true);

        // HIGH #5: Verify 800x600 corrupted banner clears #board-action-strip and hides #board-empty-hint
        await cdp.setViewport(800, 600);
        await sleep(180);
        const corrupt800 = await cdp.evaluate(() => {
          const banner = document.getElementById('board-corrupted-banner').getBoundingClientRect();
          const strip = document.getElementById('board-action-strip').getBoundingClientRect();
          const emptyHidden = document.getElementById('board-empty-hint').hidden;
          return { bannerTop: banner.top, stripBottom: strip.bottom, emptyHidden };
        });
        assert.ok(corrupt800.bannerTop >= corrupt800.stripBottom - 1, `Corrupted banner (${corrupt800.bannerTop}px) overlaps action strip (${corrupt800.stripBottom}px) at 800x600`);
        assert.equal(corrupt800.emptyHidden, true, '#board-empty-hint must stay hidden in corrupted mode');
        await maybeSaveScreenshot(cdp, 'w11m2_board_800x600_corrupt.png');

        // HIGH #1 (TOCTOU): Fresh page load directly onto corrupted board preserves read-only state via GET /api/scene boardError
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        await cdp.evaluate(() => document.getElementById('mode-board-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('board-corrupted-banner')?.hidden === false), 5000);
        assert.equal(await cdp.evaluate(() => document.getElementById('board-empty-hint').hidden), true);

        // Verify GET /api/board directly returns HTTP 500 corrupted, while UI skipped redundant /api/board fetch!
        const directBadBoard = await fetch(`${studio.url}/api/board`);
        assert.equal(directBadBoard.status, 500);
        const directBadJson = await directBadBoard.json();
        assert.equal(directBadJson.corrupted, true);
        assert.equal(monitor.httpErrors.some((e) => e.url.includes('/api/board') && e.status === 500), false, 'UI must skip redundant GET /api/board when boardError is already set');

        // Repair board.excalidraw on disk & click Reload button (POST /api/board/reload) -> MUST recover cleanly!
        await fs.writeFile(
          path.join(tmp.sceneDir, 'board.excalidraw'),
          JSON.stringify({
            type: 'excalidraw',
            version: 2,
            source: 'fremion-studio-board',
            elements: [],
            appState: { viewBackgroundColor: '#060608', gridSize: 20, fremionBoard: { formatVersion: 1, frameWidth: 1920, frameHeight: 1080, seq: 0 } },
            files: {},
          }),
          'utf8',
        );
        await cdp.evaluate(() => document.getElementById('board-reload-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('board-corrupted-banner')?.hidden === true), 5000);
        const recovered = await cdp.evaluate(() => ({
          addFrameDisabled: document.getElementById('board-add-frame-btn').disabled,
          rectToolDisabled: document.querySelector('[data-board-tool="rectangle"]').disabled,
        }));
        assert.equal(recovered.addFrameDisabled, false, 'Add Frame must re-enable after Reload recovery');
        assert.equal(recovered.rectToolDisabled, false, 'Drawing tools must re-enable after Reload recovery');
      }, { width: 1280, height: 720, workspacePrefix: 'fm-w11m2-corrupt-' });
    } finally {
      await studio?.close();
      await fs.rm(cleanTmp.sceneDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      await fs.rm(tmp.sceneDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('supports marquee select, Ctrl+D duplicate, Shift+Arrow nudge, rotated resize anchor pin, and HTTP 500 rollback', async () => {
    const tmp = await createTempScene('gestures');
    let studio = null;
    try {
      studio = await startStudioServer(tmp.scenePath, { port: 0, watch: false });
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        const monitor = attachNetworkMonitor(cdp);
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);

        const csrfToken = await cdp.evaluate(() => document.querySelector('meta[name="fremion-csrf-token"]')?.content || '');
        const seedRes = await fetch(`${studio.url}/api/board/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrfToken },
          body: JSON.stringify({
            elements: [
              { id: 'rot_rect', type: 'rectangle', x: 200, y: 200, width: 200, height: 100, angle: Math.PI / 4, strokeColor: '#EAB308' },
            ],
            author: 'human',
            draft: false,
          }),
        });
        assert.equal(seedRes.status, 200);

        await cdp.evaluate(() => document.getElementById('mode-board-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('board-workspace')?.hidden === false), 5000);
        await sleep(200);

        // Select rotated rect via marquee drag covering viewport, then verify duplicate + nudge + delete HTTP 500 rollback
        const afterDupNudge = await cdp.evaluate(async () => {
          const canvas = document.getElementById('fm-board-canvas');
          const rect = canvas.getBoundingClientRect();
          const mk = (type, x, y, buttons) => new PointerEvent(type, {
            bubbles: true, cancelable: true, pointerId: 11, button: 0, buttons,
            clientX: rect.left + x, clientY: rect.top + y,
          });
          canvas.dispatchEvent(mk('pointerdown', 10, 10, 1));
          canvas.dispatchEvent(mk('pointermove', rect.width - 10, rect.height - 10, 1));
          canvas.dispatchEvent(mk('pointerup', rect.width - 10, rect.height - 10, 0));

          const waitApi = async (predicate) => {
            const deadline = performance.now() + 5000;
            while (performance.now() < deadline) {
              const res = await (await fetch('/api/board')).json();
              const els = res.board.elements.filter((e) => !e.isDeleted);
              if (predicate(els)) return els;
              await new Promise((r) => setTimeout(r, 40));
            }
            const res = await (await fetch('/api/board')).json();
            return res.board.elements.filter((e) => !e.isDeleted);
          };

          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }));
          await waitApi((els) => els.length === 2);
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
          const els = await waitApi((items) => items.some((e) => e.x > 240));
          return { count: els.length, xs: els.map((e) => e.x) };
        });
        assert.equal(afterDupNudge.count, 2, 'Ctrl+D duplicate should create a second element');
        assert.ok(afterDupNudge.xs.some((x) => x > 240), 'Shift+ArrowRight should nudge duplicated element');

        // Test HTTP 500 rollback on Delete (temporarily intercept window.fetch for /api/board/draw)
        const rollbackResult = await cdp.evaluate(async () => {
          const origFetch = window.fetch.bind(window);
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/board/draw')) {
              return new Response(JSON.stringify({ ok: false, error: 'Simulated 500' }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, init);
          };
          try {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
            await new Promise((r) => setTimeout(r, 150));
            return {
              styleBarHidden: document.getElementById('board-style-bar').hidden,
              toastText: document.getElementById('board-toast').textContent,
              toastClass: document.getElementById('board-toast').className,
            };
          } finally {
            window.fetch = origFetch;
          }
        });
        assert.equal(rollbackResult.styleBarHidden, false, 'Rollback must restore selectedIds so style bar remains visible');
        assert.match(rollbackResult.toastClass, /is-error/);
        assert.match(rollbackResult.toastText, /Simulated 500/);

        // Verify rotated element resize anchor-pin math directly with BoardCanvasController on live DOM
        const anchorDrift = await cdp.evaluate(async () => {
          const mod = await import('/board-canvas.js');
          const dummy = document.createElement('div');
          const ctrl = new mod.BoardCanvasController({ rootEl: dummy });
          ctrl.active = true;
          ctrl.snapGrid = 0;
          ctrl.camera = { x: 0, y: 0, zoom: 1 };
          const origEl = { id: 'r1', type: 'rectangle', x: 200, y: 200, width: 200, height: 100, angle: Math.PI / 4, isDeleted: false };
          ctrl.doc = { type: 'excalidraw', version: 2, elements: [JSON.parse(JSON.stringify(origEl))], appState: {}, files: {} };
          const cx0 = origEl.x + origEl.width / 2;
          const cy0 = origEl.y + origEl.height / 2;
          const rot = (px, py, cx, cy, a) => {
            const dx = px - cx;
            const dy = py - cy;
            return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) };
          };
          const wCornerBefore = rot(origEl.x, origEl.y, cx0, cy0, origEl.angle);
          const seStart = rot(origEl.x + origEl.width, origEl.y + origEl.height, cx0, cy0, origEl.angle);
          // Drag SE handle outward by (+120, +60) in world space
          ctrl._gesture = {
            kind: 'resize', pointerId: 1, id: 'r1', handle: 'se',
            orig: JSON.parse(JSON.stringify(origEl)),
            rollbackDoc: JSON.parse(JSON.stringify(ctrl.doc)),
            startWorld: seStart, moved: false,
          };
          ctrl._dom.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 });
          ctrl._onPointerMove({ clientX: seStart.x + 120, clientY: seStart.y + 60, shiftKey: false });
          const after = ctrl.doc.elements[0];
          const cx1 = after.x + after.width / 2;
          const cy1 = after.y + after.height / 2;
          const wCornerAfter = rot(after.x, after.y, cx1, cy1, after.angle);
          const driftSe = Math.hypot(wCornerAfter.x - wCornerBefore.x, wCornerAfter.y - wCornerBefore.y);

          // Test negative Shift drag on NW handle (must NOT flip to huge positive width/height!)
          ctrl.doc.elements[0] = JSON.parse(JSON.stringify(origEl));
          const nwStart = rot(origEl.x, origEl.y, cx0, cy0, origEl.angle);
          const seCornerBefore = rot(origEl.x + origEl.width, origEl.y + origEl.height, cx0, cy0, origEl.angle);
          ctrl._gesture = {
            kind: 'resize', pointerId: 2, id: 'r1', handle: 'nw',
            orig: JSON.parse(JSON.stringify(origEl)),
            rollbackDoc: JSON.parse(JSON.stringify(ctrl.doc)),
            startWorld: nwStart, moved: false,
          };
          ctrl._onPointerMove({ clientX: seCornerBefore.x + 200, clientY: seCornerBefore.y + 200, shiftKey: true });
          const negAfter = ctrl.doc.elements[0];

          // HIGH #2: Hollow shape (backgroundColor: 'transparent') hit-test ignores interior, hits perimeter
          const hollowRect = { id: 'hr', type: 'rectangle', x: 0, y: 0, width: 300, height: 200, backgroundColor: 'transparent', angle: 0, isDeleted: false };
          const hollowEllipse = { id: 'he', type: 'ellipse', x: 0, y: 0, width: 300, height: 200, backgroundColor: 'transparent', angle: 0, isDeleted: false };
          const hollowDiamond = { id: 'hd', type: 'diamond', x: 0, y: 0, width: 300, height: 200, backgroundColor: 'transparent', angle: 0, isDeleted: false };
          const solidRect = { id: 'sr', type: 'rectangle', x: 0, y: 0, width: 300, height: 200, backgroundColor: '#18181F', angle: 0, isDeleted: false };
          const hollowChecks = {
            rectCenter: ctrl._pointHitsElement(150, 100, hollowRect, 10),
            rectEdge: ctrl._pointHitsElement(0, 100, hollowRect, 10),
            ellipseCenter: ctrl._pointHitsElement(150, 100, hollowEllipse, 10),
            ellipseEdge: ctrl._pointHitsElement(150, 0, hollowEllipse, 10),
            diamondCenter: ctrl._pointHitsElement(150, 100, hollowDiamond, 10),
            diamondEdge: ctrl._pointHitsElement(150, 0, hollowDiamond, 10),
            solidCenter: ctrl._pointHitsElement(150, 100, solidRect, 10),
          };

          // MEDIUM #13: Malformed points never throw
          const badPts = { id: 'bp', type: 'line', x: 0, y: 0, width: 50, height: 0, points: [null, ['bad', 1], [0, NaN], [0, 0], [50, 0]] };
          const badPtsHit = ctrl._pointHitsElement(25, 0, badPts, 10);

          // MEDIUM #8 + #9: Escape in frame title input cancels rename even if change fires after blur, & composition flags reset safely
          const origFetch = window.fetch.bind(window);
          let drawCalls = 0;
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/board/draw')) {
              drawCalls += 1;
              return new Response(JSON.stringify({ ok: true, board: ctrl.doc, frames: [], draftCount: 0, canUndo: false, canRedo: false, seq: 1 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, init);
          };
          const fEl = { id: 'f_esc', type: 'frame', name: 'Original Frame', x: 0, y: 0, width: 1920, height: 1080, angle: 0, isDeleted: false };
          ctrl.doc = { type: 'excalidraw', version: 2, elements: [fEl], appState: {}, files: {} };
          ctrl.selectedIds = new Set(['f_esc']);
          ctrl._syncStyleBarUi();
          const ti = ctrl._dom.frameTitleInput;
          ti.dispatchEvent(new Event('compositionstart'));
          const composingTrue = ctrl.isEditing;
          ti.dispatchEvent(new Event('blur'));
          const composingResetAfterBlur = !ctrl.isEditing;
          ti.dispatchEvent(new Event('focus'));
          ti.value = 'Should Be Cancelled';
          ti.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          const escRestoredVal = ti.value;
          // Simulate browser firing change right after blur with a different value
          ti.value = 'Should Still Be Cancelled';
          ti.dispatchEvent(new Event('change'));
          const escDrawCalls = drawCalls;

          // MEDIUM #11 + #14: Escape during drag cancels gesture, min-zoom snap commits 10px & ignores 0px jitter, window.blur cancels gesture
          const mvEl = { id: 'm1', type: 'rectangle', x: 100, y: 100, width: 120, height: 80, angle: 0, isDeleted: false };
          ctrl.doc = { type: 'excalidraw', version: 2, elements: [JSON.parse(JSON.stringify(mvEl))], appState: {}, files: {} };
          const rollback = JSON.parse(JSON.stringify(ctrl.doc));
          ctrl.doc.elements[0].x = 555;
          ctrl._gesture = { kind: 'move', pointerId: 9, startWorld: { x: 100, y: 100 }, origById: new Map([['m1', mvEl]]), rollbackDoc: rollback, moved: false };
          ctrl.handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          const escDragRestoredX = ctrl.doc.elements[0].x;
          const escDragCleared = ctrl._gesture === null;

          ctrl.doc.elements[0].x = 777;
          ctrl._gesture = { kind: 'move', pointerId: 10, startWorld: { x: 100, y: 100 }, origById: new Map([['m1', mvEl]]), rollbackDoc: rollback, moved: false };
          ctrl._onPointerUp({ pointerId: 10 });
          const unmovedUpRestoredX = ctrl.doc.elements[0].x;

          // window.blur cancels active gesture
          ctrl.doc.elements[0].x = 666;
          ctrl._gesture = { kind: 'move', pointerId: 12, startWorld: { x: 100, y: 100 }, origById: new Map([['m1', mvEl]]), rollbackDoc: rollback, moved: true };
          window.dispatchEvent(new Event('blur'));
          const blurRestoredX = ctrl.doc.elements[0].x;
          const blurCleared = ctrl._gesture === null;

          // Minimum zoom (0.05) snap move commits 10px snapped delta; 2px jitter at zoom=1 stays moved=false
          ctrl.snapGrid = 10;
          ctrl.camera = { x: 0, y: 0, zoom: 0.05 };
          ctrl._gesture = { kind: 'move', pointerId: 13, startWorld: { x: 100, y: 100 }, origById: new Map([['m1', mvEl]]), rollbackDoc: rollback, moved: false };
          ctrl._onPointerMove({ clientX: (100 + 10) * 0.05, clientY: 100 * 0.05, shiftKey: false });
          const minZoomMoved = ctrl._gesture.moved;
          const minZoomX = ctrl.doc.elements[0].x;
          ctrl._gesture = null;

          ctrl.camera = { x: 0, y: 0, zoom: 1 };
          ctrl.doc.elements[0].x = 100;
          ctrl._gesture = { kind: 'move', pointerId: 14, startWorld: { x: 100, y: 100 }, origById: new Map([['m1', mvEl]]), rollbackDoc: rollback, moved: false };
          ctrl._onPointerMove({ clientX: 102, clientY: 100, shiftKey: false });
          const jitterMoved = ctrl._gesture.moved;
          ctrl._gesture = null;

          // Shift+R shortcut must NOT switch tool; Shift-click deselect must NOT start move gesture
          ctrl.activeTool = 'select';
          ctrl.handleKeyDown(new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true, cancelable: true }));
          const shiftRTool = ctrl.activeTool;
          ctrl.selectedIds = new Set(['m1']);
          ctrl._gesture = null;
          ctrl._onPointerDown({ button: 0, pointerId: 15, clientX: 110, clientY: 110, shiftKey: true, preventDefault() {} });
          const shiftDeselectNoGesture = ctrl._gesture === null && !ctrl.selectedIds.has('m1');

          // MEDIUM #15: Wheel pan & zoom repositions active inline editor
          ctrl.camera = { x: 0, y: 0, zoom: 1 };
          ctrl._openInlineTextEditor({ kind: 'text', isNew: true, x: 200, y: 200, width: 280, height: 44, fontSize: 32, text: 'Test' });
          const edBefore = { left: ctrl._editing.el.style.left, top: ctrl._editing.el.style.top };
          ctrl._onWheel({ deltaX: -50, deltaY: -40, deltaMode: 0, clientX: 200, clientY: 200, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault() {} });
          const edAfterPan = { left: ctrl._editing.el.style.left, top: ctrl._editing.el.style.top };
          ctrl._cancelInlineEditor();

          // MEDIUM #18: Rapid double Ctrl+Z only sends 1 request & no spurious 409 toast
          let undoCalls = 0;
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/board/undo')) {
              undoCalls += 1;
              await new Promise((r) => setTimeout(r, 30));
              return new Response(JSON.stringify({ ok: true, board: ctrl.doc, frames: [], draftCount: 0, canUndo: false, canRedo: true, seq: 2 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, init);
          };
          ctrl.canUndo = true;
          ctrl._dom.toast.hidden = true;
          await Promise.all([ctrl.undo(), ctrl.undo()]);
          const doubleUndoToastClass = ctrl._dom.toast.className;

          // MEDIUM #10: Opacity slider input preview defers SSE refresh until change + mutation completes
          let getBoardCalls = 0;
          let resolveDraw;
          const opacityEvents = [];
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/board/draw')) {
              opacityEvents.push('draw-start');
              return await new Promise((resolve) => {
                resolveDraw = () => {
                  opacityEvents.push('draw-end');
                  resolve(new Response(JSON.stringify({ ok: true, board: ctrl.doc, frames: [], draftCount: 0, canUndo: true, canRedo: false, seq: 3 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                  }));
                };
              });
            }
            if (typeof url === 'string' && url.endsWith('/api/board')) {
              getBoardCalls += 1;
              opacityEvents.push('refresh');
              return new Response(JSON.stringify({ ok: true, board: ctrl.doc, frames: [], draftCount: 0, canUndo: true, canRedo: false, seq: 3 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, init);
          };
          ctrl.selectedIds = new Set(['m1']);
          ctrl._dom.opacitySlider.value = '50';
          ctrl._dom.opacitySlider.dispatchEvent(new Event('input'));
          ctrl.handleServerUpdate({ reason: 'draw', draftCount: 0 });
          const midDragRefreshes = getBoardCalls;
          ctrl._dom.opacitySlider.dispatchEvent(new Event('change'));
          await new Promise((r) => setTimeout(r, 15));
          const preSettleRefreshes = getBoardCalls;
          resolveDraw?.();
          await new Promise((r) => setTimeout(r, 40));
          const postSettleRefreshes = getBoardCalls;

          // MEDIUM #12: ensureLoaded retries after transient null failure
          let boardLoadAttempts = 0;
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.endsWith('/api/board')) {
              boardLoadAttempts += 1;
              if (boardLoadAttempts === 1) {
                return new Response(JSON.stringify({ ok: false, error: 'Transient 502' }), {
                  status: 502,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
              return new Response(JSON.stringify({ ok: true, board: ctrl.doc, frames: [], draftCount: 0, canUndo: false, canRedo: false, seq: 4 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, init);
          };
          ctrl.resetForScene();
          const load1 = await ctrl.ensureLoaded();
          const load2 = await ctrl.ensureLoaded();

          // MEDIUM #19: Stale _submitCompile ignored after resetForScene()
          let resolveCompile;
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/board/compile')) {
              return await new Promise((resolve) => {
                resolveCompile = () => resolve(new Response(JSON.stringify({ ok: true, relPath: 'scenes/stale/scene.js', draftCount: 0 }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }));
              });
            }
            return origFetch(url, init);
          };
          ctrl.doc = { type: 'excalidraw', version: 2, elements: [JSON.parse(JSON.stringify(mvEl))], appState: {}, files: {} };
          ctrl._dom.outInput.value = 'scenes/stale/scene.js';
          const compPromise = ctrl._submitCompile();
          ctrl.resetForScene();
          resolveCompile?.();
          await compPromise;
          const staleCompileResult = ctrl._compileResult;

          // HIGH #3: Capture modal closed mid-flight aborts cleanly
          let captureAborted = false;
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/board/capture.png')) {
              return await new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                  captureAborted = true;
                  reject(new DOMException('Aborted', 'AbortError'));
                });
              });
            }
            return origFetch(url, init);
          };
          ctrl.openCaptureModal();
          await new Promise((r) => setTimeout(r, 10));
          ctrl.closeCaptureModal({ restoreFocus: false });
          await new Promise((r) => setTimeout(r, 10));

          window.fetch = origFetch;
          ctrl.dispose();
          return {
            driftSe, negW: negAfter.width, negH: negAfter.height,
            hollowChecks, badPtsHit,
            composingTrue, composingResetAfterBlur, escRestoredVal, escDrawCalls,
            escDragRestoredX, escDragCleared, unmovedUpRestoredX,
            blurRestoredX, blurCleared,
            minZoomMoved, minZoomX, jitterMoved,
            shiftRTool, shiftDeselectNoGesture,
            edBefore, edAfterPan,
            undoCalls, doubleUndoToastClass,
            midDragRefreshes, preSettleRefreshes, postSettleRefreshes,
            load1Null: load1 === null, load2Ok: Boolean(load2?.ok), boardLoadAttempts,
            staleCompileResult, captureAborted,
          };
        });
        assert.ok(anchorDrift.driftSe < 0.01, `Rotated resize drifted pinned NW corner by ${anchorDrift.driftSe}px`);
        assert.ok(anchorDrift.negW <= 30 && anchorDrift.negH <= 30, `Negative Shift drag flipped/jumped size: ${anchorDrift.negW}x${anchorDrift.negH}`);
        assert.deepEqual(anchorDrift.hollowChecks, {
          rectCenter: false,
          rectEdge: true,
          ellipseCenter: false,
          ellipseEdge: true,
          diamondCenter: false,
          diamondEdge: true,
          solidCenter: true,
        }, 'Hollow shapes must hit only perimeter, never interior');
        assert.equal(anchorDrift.badPtsHit, true, 'Malformed points must be skipped safely');
        assert.equal(anchorDrift.composingTrue, true);
        assert.equal(anchorDrift.composingResetAfterBlur, true);
        assert.equal(anchorDrift.escRestoredVal, 'Original Frame');
        assert.equal(anchorDrift.escDrawCalls, 0, 'Escape + change on frame title input must NOT save rename');
        assert.equal(anchorDrift.escDragRestoredX, 100);
        assert.equal(anchorDrift.escDragCleared, true);
        assert.equal(anchorDrift.unmovedUpRestoredX, 100);
        assert.equal(anchorDrift.blurRestoredX, 100, 'window.blur must restore rollbackDoc');
        assert.equal(anchorDrift.blurCleared, true, 'window.blur must clear active gesture');
        assert.equal(anchorDrift.minZoomMoved, true, 'min-zoom snapped 10px move must set moved=true');
        assert.equal(anchorDrift.minZoomX, 110, 'min-zoom snapped move must update x to 110');
        assert.equal(anchorDrift.jitterMoved, false, '0px snapped jitter must keep moved=false');
        assert.equal(anchorDrift.shiftRTool, 'select', 'Shift+R must not activate rectangle tool');
        assert.equal(anchorDrift.shiftDeselectNoGesture, true, 'Shift-click deselect must not start move gesture');
        assert.notDeepEqual(anchorDrift.edBefore, anchorDrift.edAfterPan, 'Wheel pan must reposition active inline editor');
        assert.equal(anchorDrift.undoCalls, 1, 'Rapid double Ctrl+Z must issue only 1 undo request');
        assert.doesNotMatch(anchorDrift.doubleUndoToastClass, /is-error/, 'Rapid double Ctrl+Z must not show spurious error toast');
        assert.equal(anchorDrift.midDragRefreshes, 0, 'SSE refresh must be deferred while dragging opacity slider');
        assert.equal(anchorDrift.preSettleRefreshes, 0, 'SSE refresh must wait until queued opacity mutation finishes');
        assert.equal(anchorDrift.postSettleRefreshes, 1, 'Deferred SSE refresh must flush after opacity mutation finishes');
        assert.equal(anchorDrift.load1Null, true);
        assert.equal(anchorDrift.load2Ok, true, 'ensureLoaded must retry after transient failure');
        assert.equal(anchorDrift.boardLoadAttempts, 2);
        assert.equal(anchorDrift.staleCompileResult, null, 'Stale _submitCompile completion after resetForScene must be ignored');
        assert.equal(anchorDrift.captureAborted, true, 'Closing capture modal mid-flight must abort fetch');
        assertCleanPage(cdp, monitor, 'W11-M2 gestures & rollback', { allowHttpErrors: true });
      }, { width: 1280, height: 720, workspacePrefix: 'fm-w11m2-gest-' });
    } finally {
      await studio?.close();
      await fs.rm(tmp.sceneDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { FOLEY_PRESETS } from '../src/audio/foley.js';
import { Signal, Stage, TextNode, Timeline } from '../src/index.js';
import { applyContentSidecar, analyzeNodeEditability, isOverrideKeyBlocked } from '../src/studio/content-sidecar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs = 10000, intervalMs = 30) {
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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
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

function assertCleanPage(cdp, monitor, label, { allowHttp403 = false } = {}) {
  const events = cdp.getConsoleEvents();
  const errors = events.filter((e) => e.kind === 'exception' || e.type === 'error');
  const warnings = events.filter((e) => e.type === 'warning');
  const filteredErrors = allowHttp403
    ? errors.filter((e) => !/403|Failed to load resource/i.test(String(e.text || '')))
    : errors;
  const filteredHttp = allowHttp403
    ? monitor.httpErrors.filter((h) => h.status !== 403)
    : monitor.httpErrors;
  assert.equal(filteredErrors.length, 0, `${label}: unexpected console/page errors: ${JSON.stringify(filteredErrors)}`);
  assert.equal(warnings.length, 0, `${label}: unexpected console warnings: ${JSON.stringify(warnings)}`);
  assert.equal(monitor.failedRequests.length, 0, `${label}: failed requests: ${JSON.stringify(monitor.failedRequests)}`);
  assert.equal(filteredHttp.length, 0, `${label}: HTTP >=400 responses: ${JSON.stringify(filteredHttp)}`);
}

async function setValueAndInput(cdp, selector, value) {
  await cdp.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`Missing element: ${sel}`);
    el.focus();
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { sel: selector, val: value });
}

async function capturePngToDir(cdp, outDir, filename) {
  if (!outDir) return;
  await fs.mkdir(outDir, { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(outDir, filename), Buffer.from(shot.data, 'base64'));
}

async function createTempSceneFixture() {
  const tmpDir = await fs.mkdtemp(path.join(REPO_ROOT, 'scenes', '.tmp-w11m5-'));
  const scenePath = path.join(tmpDir, 'scene.js');
  const contentPath = path.join(tmpDir, 'scene.content.json');
  // Tiny valid 1x1 PNG for testing the `image` node kind locally without 404s
  const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await fs.writeFile(path.join(tmpDir, 'tiny.png'), Buffer.from(tinyPngBase64, 'base64'));
  const relImport = path.relative(tmpDir, path.join(REPO_ROOT, 'src', 'index.js')).split(path.sep).join('/');
  const source = `import {
  PALETTE,
  Scene,
  defineScene,
  Text,
  TextNode,
  MathExpr,
  AlwaysRedraw,
  VectorPath,
  TimelineRuler,
  Signal,
  DashedLine,
  DecimalNumber,
} from ${JSON.stringify(relImport)};

export class W11M5TestScene extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.2;

    const title = new Text('Tiêu đề gốc W11-M5'.normalize('NFC'), {
      id: 'hero_title',
      x: 0,
      y: -220,
      fontSize: 44,
      color: PALETTE.inkPure,
    });
    this.stage.add(title);

    const eq = new MathExpr({
      id: 'hero_eq',
      latex: 'f(x) = x^2 + 1',
      displayMode: true,
      x: 0,
      y: -80,
      fontSize: 42,
      color: PALETTE.inkSoft,
    });
    this.stage.add(eq);

    const reactive = new AlwaysRedraw(() => VectorPath.circle(0, 0, 56, {
      stroke: PALETTE.accentAmber,
      strokeWidth: 3,
      fill: 'transparent',
    }), {
      id: 'reactive_ring',
      x: -420,
      y: 120,
    });
    this.stage.add(reactive);

    const updaterNode = new TextNode({ id: 'upd_node', text: 'Dynamic', x: 0, y: 340, fontSize: 18, color: PALETTE.inkSoft });
    updaterNode.addUpdater((n, t) => { n.x = t * 10; });
    this.stage.add(updaterNode);

    const sigNode = new TextNode({ id: 'sig_node', text: 'Sig', x: 200, y: 340, fontSize: 18, color: PALETTE.inkSoft });
    sigNode.scaleX = new Signal(1);
    this.stage.add(sigNode);

    const dashed = new DashedLine({ id: 'dashed_line', start: [-100, 380], end: [100, 380] });
    this.stage.add(dashed);

    const decNum = new DecimalNumber({ id: 'dec_num', value: 3.14, x: 320, y: 340 });
    this.stage.add(decNum);

    const ruler = new TimelineRuler({
      id: 'scene_ruler',
      timeline: this.timeline,
      durationSec: 4.0,
      chapters: [{ title: 'CHƯƠNG 1'.normalize('NFC'), time: 0 }],
    });
    this.stage.addHud(ruler);
    this.wait(4.0);
  }
}

export default defineScene(W11M5TestScene, {
  id: 'w11m5_test_scene',
  fps: 60,
});
`.normalize('NFC');
  await fs.writeFile(scenePath, source, 'utf8');
  return { tmpDir, scenePath, contentPath, initialHash: sha256(await fs.readFile(scenePath)) };
}

describe('W11-M5 / ADR-053 — Content Editor UI Constitutional Hygiene & Static Route', () => {
  it('enforces zero Math.random, Date.now, Georgia, external URLs, unsafe DOM sinks, and strict NFC in content-editor.js', async () => {
    const filePath = path.join(REPO_ROOT, 'src', 'studio', 'ui', 'content-editor.js');
    const text = await fs.readFile(filePath, 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(text), false, 'Must not use Math.random()');
    assert.equal(/\bDate\.now\s*\(/.test(text), false, 'Must not use Date.now()');
    assert.equal(/\bGeorgia\b/i.test(text), false, 'Must not reference Georgia');
    assert.equal(/https?:\/\//i.test(text), false, 'Must not contain external http(s) URLs');
    assert.equal(/\bnode:/.test(text), false, 'Must not import node:* modules');
    assert.equal(
      /\.(innerHTML|outerHTML|insertAdjacentHTML|cssText)\b|setAttribute\s*\(\s*['"`]on|\beval\s*\(|new\s+Function\b|document\.write\b|createContextualFragment\b|javascript:|srcdoc\b/i.test(text),
      false,
      'Must not use unsafe DOM sinks',
    );
    assert.equal(text.normalize('NFC'), text, 'content-editor.js must be strictly NFC-normalized');
  });

  it('serves /content-editor.js with nosniff and no-store headers and enforces 403 on missing CSRF token', async () => {
    const fx = await createTempSceneFixture();
    const studio = await startStudioServer(fx.scenePath, { port: 0, watch: false });
    try {
      const res = await fetch(`${studio.url}/content-editor.js`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/javascript/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

      const badCsrf = await fetch(`${studio.url}/api/content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, addedNodes: [], nodeOverrides: {}, deletedNodeIds: [], sfxCues: [] }),
      });
      assert.equal(badCsrf.status, 403, 'POST /api/content without CSRF token must return 403');

      // [L7] Trailing slash in sidecar path must return 400
      const trailingSlash = await fetch(`${studio.url}/api/content?path=${encodeURIComponent('foo.content.json/')}`);
      assert.equal(trailingSlash.status, 400, 'GET /api/content?path=foo.content.json/ must return 400');

      // Fetch CSRF token from Studio HTML
      const html = await (await fetch(studio.url)).text();
      const tokenMatch = html.match(/name="fremion-csrf-token"\s+content="([^"]+)"/);
      assert.ok(tokenMatch, 'Studio HTML must include CSRF meta token');
      const csrf = tokenMatch[1];

      // [H3] Reserved IDs & slash in IDs must return 400
      for (const badId of ['stage_root', 'stage_hud', 'a/b', 'a\\b']) {
        const resBad = await fetch(`${studio.url}/api/content`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
          body: JSON.stringify({
            version: 1,
            addedNodes: [{ id: badId, kind: 'text', text: 'bad' }],
            nodeOverrides: {},
            deletedNodeIds: [],
            sfxCues: [],
          }),
        });
        assert.equal(resBad.status, 400, `Expected 400 for reserved/invalid id "${badId}"`);
      }

      // [H3] + [H4] Forged addedNodes entry cannot promote AlwaysRedraw & blocked field override returns 400
      const blockedRes = await fetch(`${studio.url}/api/content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
        body: JSON.stringify({
          version: 1,
          addedNodes: [{ id: 'reactive_ring', kind: 'circle', radius: 20 }],
          nodeOverrides: { reactive_ring: { fill: '#FF0000' } },
          deletedNodeIds: [],
          sfxCues: [],
        }),
      });
      assert.equal(blockedRes.status, 400, 'POST /api/content must reject blocked field override on imperative-guarded node even if forged in addedNodes');

      const blockedDirect = await fetch(`${studio.url}/api/content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
        body: JSON.stringify({
          version: 1,
          addedNodes: [],
          nodeOverrides: { reactive_ring: { fill: '#FF0000' } },
          deletedNodeIds: [],
          sfxCues: [],
        }),
      });
      assert.equal(blockedDirect.status, 400, 'POST /api/content must reject blocked field override on imperative-guarded node');

      // [H4] Alias override bypasses must ALSO be rejected with 400
      const blockedColorAlias = await fetch(`${studio.url}/api/content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
        body: JSON.stringify({
          version: 1,
          addedNodes: [],
          nodeOverrides: { upd_node: { color: '#FF0000' } },
          deletedNodeIds: [],
          sfxCues: [],
        }),
      });
      assert.equal(blockedColorAlias.status, 400, 'POST /api/content must reject color alias override when fill/stroke are blocked on updater node');

      const blockedScaleAlias = await fetch(`${studio.url}/api/content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrf },
        body: JSON.stringify({
          version: 1,
          addedNodes: [],
          nodeOverrides: { sig_node: { scale: 2 } },
          deletedNodeIds: [],
          sfxCues: [],
        }),
      });
      assert.equal(blockedScaleAlias.status, 400, 'POST /api/content must reject scale alias override when scaleX is Signal-bound');

      // [H4] Runtime applyContentSidecar guard leaves Signal and updater color untouched
      const rtStage = new Stage({ width: 1920, height: 1080 });
      const rtTl = new Timeline({ fps: 60, seed: 1, duration: 4 });
      const rtUpd = new TextNode({ id: 'rt_upd', text: 'U' });
      rtUpd.color = '#FFFFFF';
      rtUpd.addUpdater((n, t) => { n.x = t * 5; });
      rtStage.add(rtUpd);
      const rtSig = new TextNode({ id: 'rt_sig', text: 'S' });
      const origSig = new Signal(1);
      rtSig.scaleX = origSig;
      rtStage.add(rtSig);
      assert.equal(isOverrideKeyBlocked('color', new Set(analyzeNodeEditability(rtUpd).blockedFields), rtUpd), true);
      assert.equal(isOverrideKeyBlocked('scale', new Set(analyzeNodeEditability(rtSig).blockedFields), rtSig), true);
      applyContentSidecar(rtStage, rtTl, {
        version: 1,
        addedNodes: [],
        nodeOverrides: {
          rt_upd: { color: '#FF0000' },
          rt_sig: { scale: 3 },
        },
        deletedNodeIds: [],
        sfxCues: [],
      });
      assert.equal(rtUpd.color, '#FFFFFF', 'applyContentSidecar must not mutate color when fill/stroke blocked on updater node');
      assert.equal(rtSig.scaleX, origSig, 'applyContentSidecar must not overwrite Signal-bound scaleX via scale alias');

      // [L3] project-hub.js audition volume clamp must align to [0, 1]
      const hubSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'project-hub.js'), 'utf8');
      assert.match(hubSrc, /Math\.max\(0,\s*Math\.min\(1,\s*opts\.volume\)\)/, 'project-hub.js must clamp audition volume to [0, 1]');
    } finally {
      await studio.close();
      await fs.rm(fx.tmpDir, { recursive: true, force: true });
    }
  });
});

describe('W11-M5 / ADR-053 — Direct Stage Node Authoring & Inspector Content Editor in Headless Chrome CDP', () => {
  it('covers all node flows, KaTeX trust validation, imperative-guarded banner, Foley SFX, Undo/Redo, Hide/Restore, IME/Focus Trap, VI<->EN, SSE draft preservation & responsive layout', async () => {
    const fx = await createTempSceneFixture();
    const studio = await startStudioServer(fx.scenePath, { port: 0, watch: false });
    const screenshotDir = process.env.FREMION_W11M5_SCREENSHOT_DIR || '';

    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.send('Network.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const monitor = attachNetworkMonitor(cdp);
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        // Wait briefly for /api/assets catalog load
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('content-add-node-btn'))), 5000);
        await sleep(300);

        // 1. Add Node modal accessibility: focus trap + Escape close
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 4000);
        const modalCheck = await cdp.evaluate(() => {
          const dlg = document.getElementById('content-add-node-popover');
          const kinds = Array.from(dlg.querySelectorAll('[data-node-kind]')).map((b) => b.dataset.nodeKind);
          return {
            ariaModal: dlg.getAttribute('aria-modal'),
            role: dlg.getAttribute('role'),
            kinds,
          };
        });
        assert.equal(modalCheck.ariaModal, 'true');
        assert.equal(modalCheck.role, 'dialog');
        assert.deepEqual(modalCheck.kinds, ['text', 'math', 'rect', 'circle', 'line', 'arrow', 'image', 'svg', 'character']);

        // Press Tab repeatedly and ensure focus stays inside dialog
        for (let i = 0; i < 15; i++) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        }
        const focusInside = await cdp.evaluate(() => document.getElementById('content-add-node-popover').contains(document.activeElement));
        assert.equal(focusInside, true, 'Tab focus trap must keep focus inside Add Node dialog');

        // Escape closes modal
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 3000);

        // 2. Add Vietnamese NFC Text node
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await setValueAndInput(cdp, '#content-add-id-input', 'vn_note');
        await setValueAndInput(cdp, '#content-add-text-input', 'Đạo hàm của x² là 2x'.normalize('NFD'));
        await setValueAndInput(cdp, '#content-add-x-input', '0');
        await setValueAndInput(cdp, '#content-add-y-input', '140');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-editability-badge')?.dataset?.tier === 'studio-added'), 5000);

        // 3. Add KaTeX Math node — reject disallowed LaTeX first, then accept valid LaTeX with live preview
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-math').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_math_demo');
        await setValueAndInput(cdp, '#content-add-latex-input', '\\def\\x{\\href{https://evil.example}{x}}\\x');
        const badLatexErr1 = await cdp.evaluate(() => ({
          hidden: document.getElementById('content-add-latex-error').hidden,
          text: document.getElementById('content-add-latex-error').textContent,
        }));
        assert.equal(badLatexErr1.hidden, false, 'Disallowed \\def\\x{\\href...} must show inline error');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await sleep(150);
        assert.equal(await cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), false, 'Forbidden LaTeX must block submit');

        await setValueAndInput(cdp, '#content-add-latex-input', '\\includegraphics{foo.png}');
        assert.equal(await cdp.evaluate(() => document.getElementById('content-add-latex-error').hidden), false, 'Disallowed \\includegraphics must show inline error');

        // [H2] Verify reserved Studio DOM IDs inside \htmlId are rejected by fremionKatexTrust
        await setValueAndInput(cdp, '#content-add-latex-input', '\\htmlId{content-apply-btn}{CLOBBER}');
        assert.equal(await cdp.evaluate(() => document.getElementById('content-add-latex-error').hidden), false, 'Reserved \\htmlId{content-apply-btn}{CLOBBER} must be rejected');

        // [H3] Verify manual ID collision against existing stage node (`reactive_ring`) is blocked
        await setValueAndInput(cdp, '#content-add-latex-input', 'x^2');
        await setValueAndInput(cdp, '#content-add-id-input', 'reactive_ring');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-error').hidden), 3000);
        assert.equal(await cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), false, 'Manual ID collision on reactive_ring must block submit');
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_math_demo');

        await setValueAndInput(cdp, '#content-add-latex-input', '\\int_{0}^{1} x^2 \\, dx = \\frac{1}{3}');
        await setValueAndInput(cdp, '#content-add-x-input', '360');
        await setValueAndInput(cdp, '#content-add-y-input', '140');
        const goodPrevHtml = await cdp.evaluate(() => Boolean(document.querySelector('#content-add-latex-preview .katex')));
        assert.equal(goodPrevHtml, true, 'Valid LaTeX must render live KaTeX preview');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('#fm-math-layer [data-node-id="studio_math_demo"]'))), 5000);

        // 4. Add remaining 7 kinds: Rect, Circle, Line, Arrow, Image, SVG (picker + inline), Character 2D (all 9 kinds!)
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-rect').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_box');
        await setValueAndInput(cdp, '#content-add-x-input', '0');
        await setValueAndInput(cdp, '#content-add-y-input', '250');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-circle').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_circle');
        await setValueAndInput(cdp, '#content-add-x-input', '-260');
        await setValueAndInput(cdp, '#content-add-y-input', '220');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-line').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_line');
        await setValueAndInput(cdp, '#content-add-x-input', '-180');
        await setValueAndInput(cdp, '#content-add-y-input', '310');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-arrow').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_arrow');
        await setValueAndInput(cdp, '#content-add-label-input', 'suy ra');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        // Image kind (using local tiny.png in temp scene dir)
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-image').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_image');
        await setValueAndInput(cdp, '#content-add-src-input', '/__scene_dir/tiny.png');
        await setValueAndInput(cdp, '#content-add-x-input', '260');
        await setValueAndInput(cdp, '#content-add-y-input', '220');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        // SVG picker mode
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-svg').click());
        await waitUntil(() => cdp.evaluate(() => (document.getElementById('content-add-svg-picker')?.options?.length || 0) > 1), 5000);
        const svgOptionsCount = await cdp.evaluate(() => document.getElementById('content-add-svg-picker')?.options?.length || 0);
        assert.ok(svgOptionsCount > 1, 'SVG picker should list offline .svg icons from /api/assets');
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_svg');
        await setValueAndInput(cdp, '#content-add-x-input', '-360');
        await setValueAndInput(cdp, '#content-add-y-input', '-180');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        // SVG inline mode
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-svg').click());
        await cdp.evaluate(() => document.getElementById('content-svg-mode-inline').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_svg_inline');
        await setValueAndInput(cdp, '#content-add-svgXml-input', '<svg viewBox="0 0 60 60"><rect x="6" y="6" width="48" height="48" fill="none" stroke="#14B8A6" stroke-width="4"/></svg>');
        await setValueAndInput(cdp, '#content-add-x-input', '-480');
        await setValueAndInput(cdp, '#content-add-y-input', '-180');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        // Character 2D kind
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await cdp.evaluate(() => document.getElementById('content-kind-character').click());
        await setValueAndInput(cdp, '#content-add-id-input', 'studio_char');
        await setValueAndInput(cdp, '#content-add-x-input', '420');
        await setValueAndInput(cdp, '#content-add-y-input', '-150');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 5000);

        // Verify persisted content sidecar & scene.js byte-identical
        const savedAfterAdd = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
        assert.equal(savedAfterAdd.addedNodes.length, 10, 'Expected all 9 kinds (10 nodes incl. inline SVG) persisted');
        const vnSpec = savedAfterAdd.addedNodes.find((n) => n.id === 'vn_note');
        assert.equal(vnSpec.text, vnSpec.text.normalize('NFC'), 'Saved Vietnamese text must be NFC-normalized');
        assert.equal(sha256(await fs.readFile(fx.scenePath)), fx.initialHash, 'scene.js must remain byte-identical');

        // 4b. [H1] Verify paint controls per node kind & `new Text(...)` opacity Apply preserves visibility (no `fill: 'transparent'`)
        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="hero_title"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-field-text') !== null), 4000);
        const textControls = await cdp.evaluate(() => ({
          hasColor: Boolean(document.getElementById('content-field-color-hex')),
          colorVal: document.getElementById('content-field-color-hex')?.value,
          hasStroke: Boolean(document.getElementById('content-field-stroke-hex')),
          hasStrokeWidth: Boolean(document.getElementById('content-field-strokewidth')),
        }));
        assert.equal(textControls.hasColor, true, 'Text node must expose color control');
        assert.notEqual(textControls.colorVal, 'transparent', 'Text node color must not default to transparent');
        assert.equal(textControls.hasStroke, false, 'Text node must omit stroke control');
        assert.equal(textControls.hasStrokeWidth, false, 'Text node must omit strokeWidth control');
        await setValueAndInput(cdp, '#content-field-opacity', '0.85');
        await cdp.evaluate(() => document.getElementById('content-apply-btn').click());
        await waitUntil(async () => {
          const cur = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
          return cur.nodeOverrides?.hero_title?.opacity === 0.85;
        }, 4000);
        const heroOv = JSON.parse(await fs.readFile(fx.contentPath, 'utf8')).nodeOverrides.hero_title;
        assert.equal(heroOv.fill, undefined, 'Applying opacity on new Text(...) must NEVER write fill: transparent');
        assert.notEqual(heroOv.color, 'transparent', 'Applying opacity on new Text(...) must preserve visible color');

        for (const noFillId of ['studio_line', 'studio_arrow', 'studio_char']) {
          await cdp.evaluate((id) => {
            document.querySelector(`#bounds-inspector .fm-bound-row[data-node-id="${id}"]`)?.click();
          }, noFillId);
          await waitUntil(() => cdp.evaluate((id) => document.querySelector('.fm-content-node-id')?.textContent?.startsWith(id), noFillId), 4000);
          const ctrl = await cdp.evaluate(() => ({
            hasFillOrColor: Boolean(document.getElementById('content-field-color-hex')),
            hasStroke: Boolean(document.getElementById('content-field-stroke-hex')),
            hasStrokeWidth: Boolean(document.getElementById('content-field-strokewidth')),
          }));
          assert.equal(ctrl.hasFillOrColor, false, `${noFillId} must omit fill/color control`);
          assert.equal(ctrl.hasStroke, true, `${noFillId} must show stroke control`);
          assert.equal(ctrl.hasStrokeWidth, true, `${noFillId} must show strokeWidth control`);
        }

        for (const noPaintId of ['studio_image', 'studio_svg', 'studio_svg_inline']) {
          await cdp.evaluate((id) => {
            document.querySelector(`#bounds-inspector .fm-bound-row[data-node-id="${id}"]`)?.click();
          }, noPaintId);
          await waitUntil(() => cdp.evaluate((id) => document.querySelector('.fm-content-node-id')?.textContent?.startsWith(id), noPaintId), 4000);
          const ctrl = await cdp.evaluate(() => ({
            hasFillOrColor: Boolean(document.getElementById('content-field-color-hex')),
            hasStroke: Boolean(document.getElementById('content-field-stroke-hex')),
            hasStrokeWidth: Boolean(document.getElementById('content-field-strokewidth')),
          }));
          assert.equal(ctrl.hasFillOrColor, false, `${noPaintId} must omit fill/color control`);
          assert.equal(ctrl.hasStroke, false, `${noPaintId} must omit stroke control`);
          assert.equal(ctrl.hasStrokeWidth, false, `${noPaintId} must omit strokeWidth control`);
        }

        // [H1] DashedLine omits fill control; DecimalNumber uses color only
        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="dashed_line"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelector('.fm-content-node-id')?.textContent?.startsWith('dashed_line')), 4000);
        const dashedCtrl = await cdp.evaluate(() => ({
          hasFillOrColor: Boolean(document.getElementById('content-field-color-hex')),
          hasStroke: Boolean(document.getElementById('content-field-stroke-hex')),
        }));
        assert.equal(dashedCtrl.hasFillOrColor, false, 'DashedLine must omit fill/color control');
        assert.equal(dashedCtrl.hasStroke, true, 'DashedLine must show stroke control');

        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="dec_num"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.querySelector('.fm-content-node-id')?.textContent?.startsWith('dec_num')), 4000);
        const decCtrl = await cdp.evaluate(() => ({
          hasColor: Boolean(document.getElementById('content-field-color-hex')),
          hasStroke: Boolean(document.getElementById('content-field-stroke-hex')),
          hasStrokeWidth: Boolean(document.getElementById('content-field-strokewidth')),
        }));
        assert.equal(decCtrl.hasColor, true, 'DecimalNumber must show color control');
        assert.equal(decCtrl.hasStroke, false, 'DecimalNumber must omit stroke control');
        assert.equal(decCtrl.hasStrokeWidth, false, 'DecimalNumber must omit strokeWidth control');

        // 5. Select studio_math_demo, edit latex/color/opacity/timing, verify all 28 FOLEY_PRESETS & add Foley cue + audition
        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="studio_math_demo"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-field-latex') !== null), 4000);

        const presetCount = await cdp.evaluate(() => document.getElementById('content-sfx-preset-select')?.options?.length || 0);
        assert.equal(presetCount, FOLEY_PRESETS.length, `Expected all ${FOLEY_PRESETS.length} FOLEY_PRESETS in dropdown`);

        await setValueAndInput(cdp, '#content-field-latex', '\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}');
        await setValueAndInput(cdp, '#content-field-color-hex', '#EAB308');
        await setValueAndInput(cdp, '#content-field-opacity', '0.9');
        await setValueAndInput(cdp, '#content-field-enterAt', '0');
        await setValueAndInput(cdp, '#content-field-enterDuration', '0.4');
        await setValueAndInput(cdp, '#content-field-exitAt', '3.5');
        await setValueAndInput(cdp, '#content-field-ease', 'power3.out');
        await cdp.evaluate(() => document.getElementById('content-apply-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-dirty-badge') || document.getElementById('content-dirty-badge').hidden), 4000);

        // Add Foley cue & test audition button doesn't throw
        await setValueAndInput(cdp, '#content-sfx-preset-select', 'chime');
        await setValueAndInput(cdp, '#content-sfx-time-input', '0.25');
        await cdp.evaluate(() => document.getElementById('content-sfx-audition-btn').click());
        await cdp.evaluate(() => document.getElementById('content-sfx-add-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.querySelectorAll('.fm-content-sfx-row').length === 1), 4000);

        // Capture 1440x900 screenshot showing Vietnamese Text + KaTeX Math + Inspector open w/ live preview & Foley cue!
        await cdp.evaluate(() => document.getElementById('inspector-content-section')?.scrollIntoView?.({ block: 'start' }));
        await sleep(200);
        await capturePngToDir(cdp, screenshotDir, 'w11m5_content_editor_1440x900.png');

        // 6. Test IME composition safety & shortcut suppression inside #inspector-content-section
        const shortcutRes = await cdp.evaluate(() => {
          const ta = document.getElementById('content-field-latex');
          ta.focus();
          ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'd' }));
          const beforeFrame = document.getElementById('frame-readout')?.textContent;
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
          const paletteOpen = !document.getElementById('command-palette-overlay')?.hidden;
          ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'đ' }));
          const afterFrame = document.getElementById('frame-readout')?.textContent;
          return { beforeFrame, afterFrame, paletteOpen };
        });
        assert.equal(shortcutRes.paletteOpen, false, 'Ctrl+K must be suppressed while typing in Content Editor');
        assert.equal(shortcutRes.afterFrame, shortcutRes.beforeFrame, 'ArrowRight/Space must be suppressed while typing in Content Editor');

        // 7. Test SSE mid-typing preservation (external /api/content POST must NOT clobber dirty draft)
        await setValueAndInput(cdp, '#content-field-latex', '\\alpha + \\beta');
        const csrfMeta = await cdp.evaluate(() => document.querySelector('meta[name="fremion-csrf-token"]')?.content || '');
        const extPayload = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
        extPayload.nodeOverrides.vn_note = { opacity: 0.85 };
        const extRes = await fetch(`${studio.url}/api/content`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': csrfMeta },
          body: JSON.stringify(extPayload),
        });
        assert.equal(extRes.status, 200);
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-sse-notice')?.hidden), 4000);
        const keptDraft = await cdp.evaluate(() => document.getElementById('content-field-latex')?.value);
        assert.equal(keptDraft, '\\alpha + \\beta', 'SSE sidecar-updated must preserve active draft');

        // 8. Reload page and verify persistence of edited node & SFX cue
        await cdp.navigate(studio.url);
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true'), 15000);
        await sleep(250);
        const reloaded = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
        assert.equal(reloaded.nodeOverrides.studio_math_demo.color, '#EAB308');
        assert.equal(reloaded.nodeOverrides.studio_math_demo.ease, 'power3.out');
        assert.equal(reloaded.sfxCues.length, 1);
        assert.equal(reloaded.sfxCues[0].preset, 'chime');

        // 9. Select AlwaysRedraw node (`reactive_ring`) -> amber imperative-guarded banner + disabled blocked inputs + Open AI Co-Op button
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1280,
          height: 720,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="reactive_ring"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('content-guarded-banner'))), 4000);
        const guardInfo = await cdp.evaluate(() => ({
          tier: document.getElementById('content-editability-badge')?.dataset?.tier,
          fillDisabled: document.getElementById('content-field-color-hex')?.disabled,
          opacityDisabled: document.getElementById('content-field-opacity')?.disabled,
          visibleDisabled: document.getElementById('content-field-visible')?.disabled,
          bannerText: document.getElementById('content-guarded-banner')?.textContent || '',
        }));
        assert.equal(guardInfo.tier, 'imperative-guarded');
        assert.equal(guardInfo.fillDisabled, true, 'Blocked field fill must be disabled on AlwaysRedraw');
        assert.equal(guardInfo.opacityDisabled, false, 'Opacity remains editable on imperative-guarded');
        assert.equal(guardInfo.visibleDisabled, false, 'Visible remains editable on imperative-guarded');
        assert.match(guardInfo.bannerText, /fill|geometry|builder/i);

        await sleep(200);
        await capturePngToDir(cdp, screenshotDir, 'w11m5_content_editor_1280x720.png');

        // Clicking "Open AI Co-Op" switches cleanly to AI Co-Op dock tab
        await cdp.evaluate(() => document.getElementById('content-open-coop-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('right-panel-collab')?.hidden), 3000);

        // Switch back to Inspector
        await cdp.evaluate(() => document.getElementById('right-tab-inspector').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('right-panel-inspector')?.hidden), 3000);

        // 10. Non-destructive Hide & Restore of hand-written scene.js node (`hero_title`)
        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="hero_title"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-editability-badge')?.dataset?.tier === 'sidecar-editable'), 4000);
        await cdp.evaluate(() => document.getElementById('content-delete-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('[data-restore-node-id="hero_title"]'))), 4000);
        let diskAfterHide = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
        assert.ok(diskAfterHide.deletedNodeIds.includes('hero_title'));

        await cdp.evaluate(() => document.querySelector('[data-restore-node-id="hero_title"]').click());
        await waitUntil(() => cdp.evaluate(() => !document.querySelector('[data-restore-node-id="hero_title"]')), 4000);
        diskAfterHide = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
        assert.equal(diskAfterHide.deletedNodeIds.includes('hero_title'), false);

        // 11. [M1] Clear enterAt/ease on studio_math_demo and verify removal from disk
        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="studio_math_demo"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-field-enterAt') !== null), 4000);
        await setValueAndInput(cdp, '#content-field-enterAt', '');
        await setValueAndInput(cdp, '#content-field-ease', '');
        await cdp.evaluate(() => document.getElementById('content-apply-btn').click());
        await waitUntil(async () => {
          const cur = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
          return cur.nodeOverrides?.studio_math_demo?.enterAt === undefined
            && cur.nodeOverrides?.studio_math_demo?.ease === undefined;
        }, 4000);
        await waitUntil(() => cdp.evaluate(() => {
          const btn = document.getElementById('content-apply-btn');
          const badge = document.getElementById('content-dirty-badge');
          return Boolean(btn && !btn.disabled && badge && badge.hidden === true);
        }), 4000);

        // [M2] SFX draft inputs survive VI <-> EN even when _draftDirty is false
        await setValueAndInput(cdp, '#content-sfx-preset-select', 'whoosh');
        await setValueAndInput(cdp, '#content-sfx-volume-input', '0.45');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmLocale === 'en'), 3000);
        const sfxKept = await cdp.evaluate(() => ({
          preset: document.getElementById('content-sfx-preset-select')?.value,
          vol: document.getElementById('content-sfx-volume-input')?.value,
        }));
        assert.equal(sfxKept.preset, 'whoosh', 'SFX preset draft must survive VI->EN toggle');
        assert.equal(sfxKept.vol, '0.45', 'SFX volume draft must survive VI->EN toggle');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmLocale === 'vi'), 3000);

        // [HIGH-1] Unsaved SFX draft survives clicking #content-apply-btn (node property save) AND VI <-> EN toggle
        await setValueAndInput(cdp, '#content-field-enterAt', '0.25');
        await cdp.evaluate(() => document.getElementById('content-apply-btn').click());
        await waitUntil(async () => {
          const cur = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
          return cur.nodeOverrides?.studio_math_demo?.enterAt === 0.25;
        }, 4000);
        await waitUntil(() => cdp.evaluate(() => {
          const btn = document.getElementById('content-apply-btn');
          const badge = document.getElementById('content-dirty-badge');
          return Boolean(btn && !btn.disabled && badge && badge.hidden === true);
        }), 4000);
        const sfxAfterApply = await cdp.evaluate(() => ({
          preset: document.getElementById('content-sfx-preset-select')?.value,
          vol: document.getElementById('content-sfx-volume-input')?.value,
        }));
        assert.equal(sfxAfterApply.preset, 'whoosh', 'Unsaved SFX preset draft must survive clicking Apply');
        assert.equal(sfxAfterApply.vol, '0.45', 'Unsaved SFX volume draft must survive clicking Apply');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmLocale === 'en'), 3000);
        const sfxAfterApplyEn = await cdp.evaluate(() => ({
          preset: document.getElementById('content-sfx-preset-select')?.value,
          vol: document.getElementById('content-sfx-volume-input')?.value,
        }));
        assert.equal(sfxAfterApplyEn.preset, 'whoosh', 'Unsaved SFX preset draft must survive Apply + VI->EN toggle');
        assert.equal(sfxAfterApplyEn.vol, '0.45', 'Unsaved SFX volume draft must survive Apply + VI->EN toggle');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmLocale === 'vi'), 3000);

        // [M2] Invalid SFX submission releases busy state cleanly & valid SFX add preserves unsaved Inspector draft
        await setValueAndInput(cdp, '#content-field-enterAt', '0.35');
        await setValueAndInput(cdp, '#content-sfx-volume-input', '9');
        await cdp.evaluate(() => document.getElementById('content-sfx-add-btn').click());
        await waitUntil(() => cdp.evaluate(() => {
          const err = document.getElementById('content-inspector-error');
          const addBtn = document.getElementById('content-sfx-add-btn');
          const enterInput = document.getElementById('content-field-enterAt');
          return Boolean(err && !err.hidden && addBtn && !addBtn.disabled && enterInput && !enterInput.disabled);
        }), 3000);
        await setValueAndInput(cdp, '#content-sfx-volume-input', '0.5');
        await setValueAndInput(cdp, '#content-sfx-time-input', '0.4');
        await cdp.evaluate(() => document.getElementById('content-sfx-add-btn').click());
        await waitUntil(async () => {
          const cur = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
          return (cur.sfxCues || []).some((c) => c.targetNodeId === 'studio_math_demo' && c.preset === 'whoosh');
        }, 4000);
        await waitUntil(() => cdp.evaluate(() => {
          const addBtn = document.getElementById('content-sfx-add-btn');
          return Boolean(addBtn && !addBtn.disabled);
        }), 3000);
        const draftAfterSfxAdd = await cdp.evaluate(() => ({
          enterAt: document.getElementById('content-field-enterAt')?.value,
          dirtyHidden: document.getElementById('content-dirty-badge')?.hidden,
        }));
        assert.equal(draftAfterSfxAdd.enterAt, '0.35', 'Unsaved Inspector draft must survive adding SFX cue');
        assert.equal(draftAfterSfxAdd.dirtyHidden, false, 'Dirty badge must remain visible after adding SFX cue');

        // [M2] VI <-> EN preserves unsaved Inspector draft
        await setValueAndInput(cdp, '#content-field-latex', 'a^2 + b^2 = c^2');
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmLocale === 'en'), 3000);
        const draftAfterEn = await cdp.evaluate(() => ({
          val: document.getElementById('content-field-latex')?.value,
          dirtyHidden: document.getElementById('content-dirty-badge')?.hidden,
        }));
        assert.equal(draftAfterEn.val, 'a^2 + b^2 = c^2', 'VI->EN toggle must preserve unsaved Inspector draft');
        assert.equal(draftAfterEn.dirtyHidden, false, 'Dirty badge must remain visible after VI->EN toggle');

        // [M5] Escape reverts unsaved Inspector draft
        await cdp.evaluate(() => document.getElementById('content-field-latex')?.focus());
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await waitUntil(() => cdp.evaluate(() => Boolean(document.getElementById('content-dirty-badge')?.hidden)), 3000);
        const revertedLatex = await cdp.evaluate(() => document.getElementById('content-field-latex')?.value);
        assert.notEqual(revertedLatex, 'a^2 + b^2 = c^2', 'Escape must revert unsaved Inspector draft');

        // [M3] Switching node mid-IME resets composing state so shortcuts work cleanly on next node
        await cdp.evaluate(() => {
          const ta = document.getElementById('content-field-latex');
          ta.focus();
          ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'a' }));
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="hero_title"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-field-text') !== null), 4000);
        // If _isComposing were still stuck true, submitting Add Node form would be silently ignored
        await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
        await setValueAndInput(cdp, '#content-add-id-input', 'ime_check_node');
        await setValueAndInput(cdp, '#content-add-text-input', 'IME OK');
        await cdp.evaluate(() => document.getElementById('content-add-submit-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 4000);

        // Toggle back to VI for remaining checks
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmLocale === 'vi'), 3000);

        // 11b. [M7] Open Outliner, delete studio-added node (`studio_box`) -> Undo restores -> Redo removes & Outliner syncs
        await cdp.evaluate(() => document.querySelector('[data-left-tab="outliner"]')?.click());
        await waitUntil(() => cdp.evaluate(() => !document.getElementById('left-panel-outliner')?.hidden), 3000);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('#left-outliner-list [data-outliner-node-id="studio_box"]'))), 4000);

        await cdp.evaluate(() => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="studio_box"]')?.click();
        });
        await waitUntil(() => cdp.evaluate(() => document.getElementById('content-editability-badge')?.dataset?.tier === 'studio-added'), 4000);
        await cdp.evaluate(() => document.getElementById('content-delete-node-btn').click());
        await waitUntil(async () => {
          const cur = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
          return !cur.addedNodes.some((n) => n.id === 'studio_box');
        }, 4000);
        await waitUntil(() => cdp.evaluate(() => !document.querySelector('#left-outliner-list [data-outliner-node-id="studio_box"]')), 4000);

        await waitUntil(() => cdp.evaluate(() => !document.getElementById('undo-btn')?.disabled), 4000);
        await cdp.evaluate(() => document.getElementById('undo-btn').click());
        await waitUntil(async () => {
          const cur = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
          return cur.addedNodes.some((n) => n.id === 'studio_box');
        }, 4000);
        await waitUntil(() => cdp.evaluate(() => Boolean(document.querySelector('#left-outliner-list [data-outliner-node-id="studio_box"]'))), 4000);

        await waitUntil(() => cdp.evaluate(() => !document.getElementById('redo-btn')?.disabled), 4000);
        await cdp.evaluate(() => document.getElementById('redo-btn').click());
        await waitUntil(async () => {
          const cur = JSON.parse(await fs.readFile(fx.contentPath, 'utf8'));
          return !cur.addedNodes.some((n) => n.id === 'studio_box');
        }, 4000);
        await waitUntil(() => cdp.evaluate(() => !document.querySelector('#left-outliner-list [data-outliner-node-id="studio_box"]')), 4000);

        // 12. VI <-> EN toggle parity + responsive overflow check (closed & open Add Node modal) at 1440x900, 1280x720, 800x600
        for (const loc of ['vi', 'en']) {
          if (loc === 'en') {
            await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
            await waitUntil(() => cdp.evaluate(() => document.documentElement.dataset.fmLocale === 'en'), 3000);
          }
          for (const vp of [
            { width: 1440, height: 900 },
            { width: 1280, height: 720 },
            { width: 800, height: 600 },
          ]) {
            await cdp.send('Emulation.setDeviceMetricsOverride', {
              ...vp,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await sleep(80);
            const overflow = await cdp.evaluate(() => ({
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
              addBtnRect: document.getElementById('content-add-node-btn')?.getBoundingClientRect().toJSON() || null,
            }));
            assert.ok(
              overflow.scrollW <= overflow.innerW + 2,
              `Horizontal overflow at ${vp.width}x${vp.height} (${loc}): ${overflow.scrollW} > ${overflow.innerW}`,
            );
            assert.ok(overflow.addBtnRect && overflow.addBtnRect.width > 0, `Add Node button must remain visible at ${vp.width}x${vp.height} (${loc})`);

            // Open Add Node modal and verify zero horizontal overflow & dialog fits viewport
            await cdp.evaluate(() => document.getElementById('content-add-node-btn').click());
            await waitUntil(() => cdp.evaluate(() => !document.getElementById('content-add-node-backdrop').hidden), 3000);
            await sleep(50);
            const modalOverflow = await cdp.evaluate(() => {
              const dlg = document.getElementById('content-add-node-popover');
              const r = dlg?.getBoundingClientRect();
              return {
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth,
                left: r?.left ?? 0,
                right: r?.right ?? 0,
              };
            });
            assert.ok(
              modalOverflow.scrollW <= modalOverflow.innerW + 2,
              `Open modal horizontal overflow at ${vp.width}x${vp.height} (${loc}): ${modalOverflow.scrollW} > ${modalOverflow.innerW}`,
            );
            assert.ok(
              modalOverflow.left >= -2 && modalOverflow.right <= vp.width + 2,
              `Add Node dialog clipped horizontally at ${vp.width}x${vp.height} (${loc}): [${modalOverflow.left}, ${modalOverflow.right}]`,
            );
            await cdp.evaluate(() => document.getElementById('content-add-close-btn').click());
            await waitUntil(() => cdp.evaluate(() => document.getElementById('content-add-node-backdrop').hidden), 3000);
          }
        }

        // Verify scene.js SHA-256 unchanged after entire flow
        assert.equal(sha256(await fs.readFile(fx.scenePath)), fx.initialHash, 'scene.js must remain byte-identical after full W11-M5 flow');
        assertCleanPage(cdp, monitor, 'W11-M5 full CDP flow');
      });
    } finally {
      await studio.close();
      await fs.rm(fx.tmpDir, { recursive: true, force: true });
    }
  });
});

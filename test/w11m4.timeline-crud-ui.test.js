/**
 * Fremion Wave 11 Milestone 4 (`W11-M4`, `ADR-052`) — Direct Timeline CRUD UI Test Suite
 *
 * Real Headless Chrome CDP integration suite covering:
 * 1. Constitutional hygiene across `src/studio/ui/*` + `/timeline-editor.js` static headers + `VI`/`EN` i18n parity
 * 2. Full CRUD (`Add`, `Rename`/`Edit`, `Jump-to`, `Delete`) for `Marker`, `Chapter`, and `Beat`
 *    with Vietnamese NFC (`"Nhịp mở đầu — Đạo hàm"`), IME composition, bidirectional `timeSec`↔`frame`
 *    and `durationSec`↔`endSec` sync, real `EASINGS` dropdown, and Obsidian color swatches
 * 3. Persisted `<scene>.timings.json` integrity (`deletedBeats`/`deletedChapters`/`deletedMarkers`,
 *    preserved `tweens`/`voiceTracks`), reload persistence, and byte-identical `scene.js` SHA-256
 * 4. Client-side validation rejection, `Escape` cancel, `Tab` focus trap, shortcut suppression,
 *    and `#undo-btn` / `#redo-btn` round-trip (including `scene.js`-defined item delete + undo)
 * 5. Live `VI` ↔ `EN` toggle, Command Palette (`Ctrl+K`) entries, and `collab-panel.js` Review Pin coexistence
 * 6. Responsive overflow & clipping audit across `1440×900`, `1280×720`, and `800×600` (`VI` & `EN`)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EASINGS } from '../src/core/easing.js';
import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.FREMION_W11M4_SCREENSHOT_DIR || '';
const REAL_EASINGS = Object.keys(EASINGS).sort();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function waitUntil(fn, timeoutMs = 10000, intervalMs = 35) {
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

let _tempSceneSeq = 0;

async function createTempScene(prefix) {
  _tempSceneSeq += 1;
  const nonce = crypto.randomBytes(4).toString('hex');
  const dirName = `_w11m4_${prefix}_${process.pid}_${_tempSceneSeq}_${nonce}`;
  const sceneDir = path.join(REPO_ROOT, 'scenes', dirName);
  await fs.mkdir(sceneDir, { recursive: true });
  const scenePath = path.join(sceneDir, 'scene.js');
    const source = [
    "import { TextNode, PALETTE } from '../../src/index.js';",
    `export const id = '${dirName}';`,
    'export const width = 1920;',
    'export const height = 1080;',
    'export const fps = 60;',
    'export const durationInFrames = 360;',
    'export function setup({ stage, timeline }) {',
    "  const title = new TextNode({ id: 'hero_title', text: 'Giải tích — Đạo hàm'.normalize('NFC'), x: 960, y: 420, fontSize: 56, color: PALETTE.ink });",
    '  stage.add(title);',
    "  timeline.addChapter('Chương gốc', 0);",
    "  timeline.beats.set('beat_goc', { id: 'beat_goc', label: 'Nhãn riêng của nhịp'.normalize('NFC'), start: 0, end: 2.0, duration: 2.0, text: 'Nhịp gốc trong scene.js'.normalize('NFC'), chapter: 'Chương gốc' });",
    "  timeline.addMarker('moc_goc', 1.5);",
    '  timeline.to(title, { y: 460 }, { duration: 1.0, ease: \'power2.out\', label: \'intro_slide\' });',
    '}',
    'export function evaluate() {}',
    'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
    '',
  ].join('\n').normalize('NFC');
  await fs.writeFile(scenePath, source, 'utf8');
  return {
    dirName,
    sceneDir,
    scenePath,
    timingsPath: path.join(sceneDir, 'scene.timings.json'),
    sourceHash: sha256(await fs.readFile(scenePath)),
  };
}

async function readTimingsJson(timingsPath) {
  const raw = await fs.readFile(timingsPath, 'utf8');
  return JSON.parse(raw);
}

async function waitForStudioReady(cdp) {
  await waitUntil(async () => {
    const ok = await cdp.evaluate(() => (
      document.documentElement.dataset.fmReady === 'true'
      && Boolean(document.getElementById('timeline-add-beat-btn'))
      && Boolean(document.getElementById('timeline-add-chapter-btn'))
      && Boolean(document.getElementById('timeline-add-marker-btn'))
      && Boolean(document.getElementById('timeline-editor-toggle-btn'))
    ));
    return ok;
  }, 12000);
}

async function saveScreenshot(cdp, fileName) {
  if (!SCREENSHOT_DIR) return;
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(SCREENSHOT_DIR, fileName), Buffer.from(shot.data, 'base64'));
}

describe('W11-M4 / ADR-052 — Direct Timeline CRUD UI (Beat / Chapter / Marker)', () => {
  it('enforces constitutional hygiene across src/studio/ui/* and serves /timeline-editor.js cleanly', async () => {
    const uiDir = path.join(REPO_ROOT, 'src', 'studio', 'ui');
    const entries = (await fs.readdir(uiDir)).filter((f) => /\.(js|mjs|css|html)$/i.test(f)).sort();
    assert.ok(entries.includes('timeline-editor.js'), 'Missing src/studio/ui/timeline-editor.js');

    for (const file of entries) {
      const text = await fs.readFile(path.join(uiDir, file), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(text), false, `${file} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(text), false, `${file} must not use Date.now()`);
      assert.equal(/\bGeorgia\b/i.test(text), false, `${file} must not reference Georgia`);
      assert.equal(/https?:\/\//i.test(text), false, `${file} must not contain external URLs`);
      assert.equal(
        /\.(innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(|new\s+Function\b|document\.write\b|\.cssText\b|createContextualFragment\b|javascript:|srcdoc\b|setAttribute\s*\(\s*['"]on/i.test(text),
        false,
        `${file} must not contain unsafe DOM sinks`,
      );
      assert.equal(text.normalize('NFC'), text, `${file} must be strictly NFC-normalized`);
    }

    const tlEditorSrc = await fs.readFile(path.join(uiDir, 'timeline-editor.js'), 'utf8');
    assert.equal(/\bnode:/i.test(tlEditorSrc), false, 'timeline-editor.js must not import node:*');
    assert.equal(/window\.(confirm|prompt|alert)\s*\(/.test(tlEditorSrc), false, 'timeline-editor.js must not use native dialogs');

    // Programmatic VI <-> EN i18n key-set, placeholder, and NFC parity check
    const i18nSrc = await fs.readFile(path.join(uiDir, 'i18n.js'), 'utf8');
    const dictMatch = i18nSrc.match(/const RAW_DICTIONARY = (\{[\s\S]*?\n\});/);
    assert.ok(dictMatch, 'Could not locate RAW_DICTIONARY in i18n.js');
    // Parse safely via node vm/JSON? Use dynamic import of a helper — just regex extract keys & placeholders
    const parseLocaleBlock = (blockText) => {
      const map = new Map();
      for (const line of blockText.split(/\r?\n/)) {
        const m = line.match(/^\s*'([^']+)':\s*'((?:\\'|[^'])*)'\s*,?\s*$/);
        if (m) map.set(m[1], m[2].replace(/\\'/g, "'"));
      }
      return map;
    };
    const viStart = dictMatch[1].indexOf('vi: {');
    const enStart = dictMatch[1].indexOf('en: {');
    assert.ok(viStart >= 0 && enStart > viStart, 'Expected vi and en blocks in RAW_DICTIONARY');
    const viMap = parseLocaleBlock(dictMatch[1].slice(viStart, enStart));
    const enMap = parseLocaleBlock(dictMatch[1].slice(enStart));
    assert.deepEqual([...viMap.keys()].sort(), [...enMap.keys()].sort(), 'VI and EN i18n key sets must match 1:1');
    const placeholdersOf = (s) => (String(s).match(/\{[a-zA-Z0-9_]+\}/g) || []).sort().join(',');
    for (const [k, viVal] of viMap.entries()) {
      assert.equal(viVal.normalize('NFC'), viVal, `i18n vi key "${k}" must be NFC`);
      assert.equal(placeholdersOf(viVal), placeholdersOf(enMap.get(k)), `i18n placeholder mismatch for "${k}"`);
    }

    // Verify static serving headers for /timeline-editor.js
    const temp = await createTempScene('headers');
    const studio = await startStudioServer(temp.scenePath, { port: 0, watch: false });
    try {
      const res = await fetch(`${studio.url}/timeline-editor.js`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/javascript/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await studio.close();
      await fs.rm(temp.sceneDir, { recursive: true, force: true });
    }
  });

  it('exercises full Beat/Chapter/Marker CRUD, validation, IME/shortcuts, Undo/Redo, VI/EN toggle, Review Pin coexistence, and responsive layouts in Chrome CDP', async () => {
    const temp = await createTempScene('crud');
    // Pre-seed sidecar with preserved tweens + voiceTracks so we prove CRUD never clobbers them
    const seedSidecar = {
      version: 1,
      fps: 60,
      tweens: [{ order: 0, label: 'intro_slide', easeName: 'power2.out' }],
      voiceTracks: [{ index: 0, time: 0.25, durationSec: 1.0, beatId: 'beat_goc', text: 'Lời dẫn mẫu' }],
    };
    await fs.writeFile(temp.timingsPath, JSON.stringify(seedSidecar, null, 2), 'utf8');

    const studio = await startStudioServer(temp.scenePath, { port: 0, watch: false });
    try {
      const meta = await (await fetch(`${studio.url}/api/scene`)).json();

      // Pre-seed a Review Pin via collab API so we verify coexistence on #waveform-marker-track
      const pinRes = await fetch(`${studio.url}/api/collab/annotations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Fremion-Token': meta.csrfToken,
        },
        body: JSON.stringify({
          author: { role: 'agent', name: 'Test Reviewer' },
          frame: 60,
          worldX: 0,
          worldY: 0,
          text: 'Ghim kiểm tra song song'.normalize('NFC'),
          category: 'timing',
        }),
      });
      assert.equal(pinRes.status, 201);

      await withCdpBrowser(async (cdp) => {
        const monitor = attachNetworkMonitor(cdp);
        await cdp.send('Network.enable');
        await cdp.setViewport(1440, 900);
        await cdp.send('Page.navigate', { url: studio.url });
        await waitForStudioReady(cdp);

        // 1. Verify legacy DOM IDs + Review Pin dot exist on initial load
        const initState = await cdp.evaluate(() => ({
          hasTimelineBar: Boolean(document.getElementById('timeline-bar')),
          hasMarkerTrack: Boolean(document.getElementById('waveform-marker-track')),
          hasDopeSheet: Boolean(document.getElementById('dope-sheet-panel')),
          hasMarkersList: Boolean(document.getElementById('markers-list')),
          pinDots: document.querySelectorAll('#waveform-marker-track .fm-wf-review-pin').length,
          toggleText: document.getElementById('timeline-editor-toggle-btn')?.textContent || '',
        }));
        assert.equal(initState.hasTimelineBar, true);
        assert.equal(initState.hasMarkerTrack, true);
        assert.equal(initState.hasDopeSheet, true);
        assert.equal(initState.hasMarkersList, true);
        assert.ok(initState.pinDots >= 1, `Expected Review Pin dot on #waveform-marker-track, got ${initState.pinDots}`);
        assert.match(initState.toggleText, /1B\s+1C\s+1M/);

        // 2. Open Timeline Editor Panel & verify scene.js origin badges
        await cdp.evaluate(() => document.getElementById('timeline-editor-toggle-btn').click());
        const panelOrigins = await cdp.evaluate(() => {
          const panel = document.getElementById('timeline-editor-panel');
          return {
            hidden: panel.hidden,
            beatOrigin: panel.querySelector('[data-tl-kind="beat"][data-tl-key="beat_goc"] .fm-tl-origin-badge')?.dataset.origin,
            chapterOrigin: panel.querySelector('[data-tl-kind="chapter"][data-tl-key="Chương gốc"] .fm-tl-origin-badge')?.dataset.origin,
            markerOrigin: panel.querySelector('[data-tl-kind="marker"][data-tl-key="moc_goc"] .fm-tl-origin-badge')?.dataset.origin,
          };
        });
        assert.equal(panelOrigins.hidden, false);
        assert.equal(panelOrigins.beatOrigin, 'scene');
        assert.equal(panelOrigins.chapterOrigin, 'scene');
        assert.equal(panelOrigins.markerOrigin, 'scene');

        // 3. MARKER CRUD: Add with timeSec <-> frame sync, Obsidian swatch, NFC label; edit; jump-to
        await cdp.evaluate(() => {
          const scrub = document.getElementById('frame-scrubber');
          scrub.value = '90';
          scrub.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('timeline-add-marker-btn').click();
        });
        const markerFormSync = await cdp.evaluate(() => {
          const nameEl = document.getElementById('tl-crud-name');
          const timeEl = document.getElementById('tl-crud-time-sec');
          const frameEl = document.getElementById('tl-crud-frame');
          const initialTime = Number(timeEl.value);
          const initialFrame = Number(frameEl.value);
          // Test frame -> timeSec sync
          frameEl.value = '180';
          frameEl.dispatchEvent(new Event('input', { bubbles: true }));
          const timeFromFrame = Number(timeEl.value);
          // Test timeSec -> frame sync
          timeEl.value = '2.5';
          timeEl.dispatchEvent(new Event('input', { bubbles: true }));
          const frameFromTime = Number(frameEl.value);
          // Select #60A5FA swatch
          document.querySelector('#timeline-crud-popover .fm-tl-swatch[data-color="#60A5FA"]').click();
          // Set NFC Vietnamese name
          nameEl.value = 'Điểm nhấn — Đạo hàm'.normalize('NFD');
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          return {
            initialTime,
            initialFrame,
            timeFromFrame,
            frameFromTime,
            saveDisabled: document.getElementById('tl-crud-save-btn').disabled,
          };
        });
        assert.equal(markerFormSync.initialFrame, 90);
        assert.equal(markerFormSync.initialTime, 1.5);
        assert.equal(markerFormSync.timeFromFrame, 3);
        assert.equal(markerFormSync.frameFromTime, 150);
        assert.equal(markerFormSync.saveDisabled, false);

        // Test shortcut suppression ('r', ' ', 'p', 'ArrowRight', Ctrl+K) while typing inside popover
        const shortcutCheck = await cdp.evaluate(() => {
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.focus();
          for (const key of ['r', ' ', 'p', 'ArrowRight']) {
            nameEl.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
          }
          const ctrlKEv = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
          nameEl.dispatchEvent(ctrlKEv);
          return {
            playing: document.getElementById('play-btn').getAttribute('aria-pressed') === 'true',
            pinMode: document.documentElement.dataset.fmPinMode === 'true',
            paletteOpen: (() => {
              const el = document.getElementById('command-palette-overlay');
              return Boolean(el && !el.hidden);
            })(),
            ctrlKPrevented: ctrlKEv.defaultPrevented,
            frameReadout: document.getElementById('frame-readout').textContent || '',
          };
        });
        assert.equal(shortcutCheck.playing, false, 'Space inside popover must NOT trigger playback');
        assert.equal(shortcutCheck.pinMode, false, 'P inside popover must NOT toggle Pin mode');
        assert.equal(shortcutCheck.paletteOpen, false, 'Ctrl+K inside popover must NOT open Command Palette');
        assert.equal(shortcutCheck.ctrlKPrevented, true, 'L2: Ctrl+K inside popover MUST call ev.preventDefault()');
        assert.match(shortcutCheck.frameReadout, /^Frame 90\b/, 'ArrowRight inside popover must NOT step frame');

        // Test non-integer frame, empty name, and duplicate name validation rejections
        const markerValChecks = await cdp.evaluate(() => {
          const nameEl = document.getElementById('tl-crud-name');
          const frameEl = document.getElementById('tl-crud-frame');
          const saveBtn = document.getElementById('tl-crud-save-btn');
          const errEl = document.getElementById('tl-crud-error');

          const origName = nameEl.value;
          const origFrame = frameEl.value;

          nameEl.value = '   ';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          const emptyBlocked = saveBtn.disabled && !errEl.hidden;

          nameEl.value = 'moc_goc';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          const dupBlocked = saveBtn.disabled && !errEl.hidden;

          nameEl.value = origName;
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          frameEl.value = '1.5';
          frameEl.dispatchEvent(new Event('input', { bubbles: true }));
          const floatFrameBlocked = saveBtn.disabled && !errEl.hidden;

          frameEl.value = origFrame;
          frameEl.dispatchEvent(new Event('input', { bubbles: true }));
          return { emptyBlocked, dupBlocked, floatFrameBlocked, restoredOk: !saveBtn.disabled && errEl.hidden };
        });
        assert.equal(markerValChecks.emptyBlocked, true, 'Empty/whitespace marker name must be rejected');
        assert.equal(markerValChecks.dupBlocked, true, 'Duplicate marker name must be rejected');
        assert.equal(markerValChecks.floatFrameBlocked, true, 'Non-integer frame (1.5) must be rejected');
        assert.equal(markerValChecks.restoredOk, true);

        // Test Tab focus trap inside popover
        const trapCheck = await cdp.evaluate(() => {
          const pop = document.getElementById('timeline-crud-popover');
          const closeBtn = document.getElementById('tl-crud-close-btn');
          const saveBtn = document.getElementById('tl-crud-save-btn');
          saveBtn.focus();
          saveBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
          const wrappedFwd = pop.contains(document.activeElement) && document.activeElement === closeBtn;
          closeBtn.focus();
          closeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
          const wrappedBack = pop.contains(document.activeElement) && document.activeElement === saveBtn;
          return { wrappedFwd, wrappedBack };
        });
        assert.equal(trapCheck.wrappedFwd, true, 'Tab should wrap forward inside popover');
        assert.equal(trapCheck.wrappedBack, true, 'Shift+Tab should wrap backward inside popover');

        // Save Marker
        await cdp.evaluate(() => document.getElementById('tl-crud-save-btn').click());
        await waitUntil(async () => cdp.evaluate(() => (
          document.getElementById('timeline-crud-popover').hidden
          && Boolean(document.querySelector('#waveform-marker-track .fm-wf-marker[data-marker-name="Điểm nhấn — Đạo hàm"]'))
        )));
        let disk = await readTimingsJson(temp.timingsPath);
        const savedMarker = disk.markers.find((m) => m.name === 'Điểm nhấn — Đạo hàm');
        assert.ok(savedMarker, 'Expected NFC marker persisted in scene.timings.json');
        assert.equal(savedMarker.time, 2.5);
        assert.equal(savedMarker.color, '#60A5FA');
        assert.deepEqual(disk.voiceTracks, seedSidecar.voiceTracks, 'voiceTracks must be preserved untouched');
        assert.deepEqual(disk.tweens, seedSidecar.tweens, 'tweens must be preserved untouched');

        // Jump-to marker click
        await cdp.evaluate(() => {
          document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="Điểm nhấn — Đạo hàm"] .fm-tl-row-main').click();
        });
        const jumpedFrame = await cdp.evaluate(() => document.getElementById('frame-readout').textContent || '');
        assert.match(jumpedFrame, /^Frame 150\b/, `Expected jump to frame 150, got "${jumpedFrame}"`);

        // 4. CHAPTER CRUD: Add with durationSec <-> endSec sync + validation rejection (end <= start)
        await cdp.evaluate(() => document.getElementById('timeline-add-chapter-btn').click());
        const chValidation = await cdp.evaluate(() => {
          const nameEl = document.getElementById('tl-crud-name');
          const startEl = document.getElementById('tl-crud-start-sec');
          const durEl = document.getElementById('tl-crud-duration-sec');
          const endEl = document.getElementById('tl-crud-end-sec');
          const saveBtn = document.getElementById('tl-crud-save-btn');
          const errEl = document.getElementById('tl-crud-error');

          nameEl.value = 'Chương 2 — Ứng dụng';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          startEl.value = '2.0';
          startEl.dispatchEvent(new Event('input', { bubbles: true }));
          endEl.value = '1.5'; // invalid: end <= start
          endEl.dispatchEvent(new Event('input', { bubbles: true }));
          const invalidState = { disabled: saveBtn.disabled, errHidden: errEl.hidden, errText: errEl.textContent || '' };

          // Fix with duration -> end sync
          durEl.value = '3.5';
          durEl.dispatchEvent(new Event('input', { bubbles: true }));
          const endFromDur = Number(endEl.value);

          // Fix with end -> duration sync
          endEl.value = '4.5';
          endEl.dispatchEvent(new Event('input', { bubbles: true }));
          const durFromEnd = Number(durEl.value);

          return { invalidState, endFromDur, durFromEnd, fixedDisabled: saveBtn.disabled };
        });
        assert.equal(chValidation.invalidState.disabled, true);
        assert.equal(chValidation.invalidState.errHidden, false);
        assert.match(chValidation.invalidState.errText, /kết thúc|greater than/i, `Expected end-before-start error, got "${chValidation.invalidState.errText}"`);
        assert.equal(chValidation.endFromDur, 5.5);
        assert.equal(chValidation.durFromEnd, 2.5);
        assert.equal(chValidation.fixedDisabled, false);

        // Also test duration <= 0 and tiny duration (< 0.001) rejection explicitly (M6)
        const zeroDurBlocked = await cdp.evaluate(() => {
          const startEl = document.getElementById('tl-crud-start-sec');
          const durEl = document.getElementById('tl-crud-duration-sec');
          const endEl = document.getElementById('tl-crud-end-sec');
          const saveBtn = document.getElementById('tl-crud-save-btn');
          const errEl = document.getElementById('tl-crud-error');
          durEl.value = '0';
          durEl.dispatchEvent(new Event('input', { bubbles: true }));
          const blocked = saveBtn.disabled && !errEl.hidden;

          // Tiny positive duration (< 0.001) must show duration error, NOT end-before-start
          startEl.value = '2.0001';
          startEl.dispatchEvent(new Event('input', { bubbles: true }));
          endEl.value = '2.0004';
          endEl.dispatchEvent(new Event('input', { bubbles: true }));
          const tinyBlocked = saveBtn.disabled && !errEl.hidden;
          const tinyErrText = errEl.textContent || '';

          startEl.value = '2.0';
          startEl.dispatchEvent(new Event('input', { bubbles: true }));
          durEl.value = '2.5';
          durEl.dispatchEvent(new Event('input', { bubbles: true }));
          return { blocked, tinyBlocked, tinyErrText, restored: !saveBtn.disabled && errEl.hidden };
        });
        assert.equal(zeroDurBlocked.blocked, true, 'duration <= 0 must be rejected');
        assert.equal(zeroDurBlocked.tinyBlocked, true, 'M6: tiny duration (< 0.001) must be rejected');
        assert.match(zeroDurBlocked.tinyErrText, /Thời lượng|Duration/i, `M6: expected duration error for tiny span, got "${zeroDurBlocked.tinyErrText}"`);
        assert.equal(zeroDurBlocked.restored, true);

        await cdp.evaluate(() => document.getElementById('tl-crud-save-btn').click());
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden));
        disk = await readTimingsJson(temp.timingsPath);
        const savedCh = disk.chapters.find((c) => c.title === 'Chương 2 — Ứng dụng');
        assert.ok(savedCh, 'Expected chapter persisted in scene.timings.json');
        assert.equal(savedCh.time, 2);
        assert.equal(savedCh.end, 4.5);
        assert.equal(savedCh.duration, 2.5);

        // 5. BEAT CRUD: Add with Vietnamese IME composition, real EASINGS dropdown check, and keep open for screenshot!
        await cdp.evaluate(() => document.getElementById('timeline-add-beat-btn').click());
        const beatEaseOptions = await cdp.evaluate(() => {
          const sel = document.getElementById('tl-crud-ease');
          return Array.from(sel.options).map((o) => o.value).filter(Boolean).sort();
        });
        assert.deepEqual(beatEaseOptions, REAL_EASINGS, 'Beat easing dropdown must match src/core/easing.js EASINGS 1:1');

        // Simulate Vietnamese Telex/VNI IME composition
        await cdp.evaluate(() => {
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.focus();
          nameEl.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'N' }));
          nameEl.value = 'Nhip mo dau';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          // Escape during composition must NOT close popover
          nameEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, keyCode: 229, bubbles: true }));
          nameEl.value = 'Nhịp mở đầu — Đạo hàm';
          nameEl.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'Nhịp mở đầu — Đạo hàm' }));
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));

          const startEl = document.getElementById('tl-crud-start-sec');
          const durEl = document.getElementById('tl-crud-duration-sec');
          startEl.value = '1.0';
          startEl.dispatchEvent(new Event('input', { bubbles: true }));
          durEl.value = '2.25';
          durEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-ease').value = 'power3.out';
          document.getElementById('tl-crud-ease').dispatchEvent(new Event('change', { bubbles: true }));
          document.getElementById('tl-crud-note').value = 'Giải thích trực quan ý nghĩa hình học của đạo hàm.';
        });
        const popStillOpen = await cdp.evaluate(() => !document.getElementById('timeline-crud-popover').hidden);
        assert.equal(popStillOpen, true, 'Escape during IME composition must not close popover');

        // Screenshot 1: 1440x900 showing Timeline Editor Panel + open Beat CRUD popover side-by-side (zero overlap)
        await sleep(80);
        const sideBySide = await cdp.evaluate(() => {
          const panel = document.getElementById('timeline-editor-panel').getBoundingClientRect();
          const pop = document.getElementById('timeline-crud-popover').getBoundingClientRect();
          return {
            panelRight: panel.right,
            popLeft: pop.left,
            popRight: pop.right,
            innerW: window.innerWidth,
            noOverlap: pop.left >= panel.right + 4,
          };
        });
        assert.equal(sideBySide.noOverlap, true, `Panel and popover should sit side-by-side at 1440x900: ${JSON.stringify(sideBySide)}`);
        assert.ok(sideBySide.popRight <= sideBySide.innerW + 1);
        await saveScreenshot(cdp, 'w11m4_timeline_crud_1440x900.png');

        // Save Beat
        await cdp.evaluate(() => document.getElementById('tl-crud-save-btn').click());
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden));
        disk = await readTimingsJson(temp.timingsPath);
        const savedBeat = disk.beats.find((b) => b.id === 'Nhịp mở đầu — Đạo hàm');
        assert.ok(savedBeat, 'Expected NFC beat persisted in scene.timings.json');
        assert.equal(savedBeat.start, 1);
        assert.equal(savedBeat.end, 3.25);
        assert.equal(savedBeat.duration, 2.25);
        assert.equal(savedBeat.ease, 'power3.out');

        // 6. Test Escape cancels edit without saving and restores focus to opener
        const escCheck = await cdp.evaluate(() => {
          const editBtn = document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="Nhịp mở đầu — Đạo hàm"] .fm-tl-row-edit');
          editBtn.focus();
          editBtn.click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'KHÔNG ĐƯỢC LƯU';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          nameEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          return {
            popHidden: document.getElementById('timeline-crud-popover').hidden,
            focusRestored: document.activeElement === editBtn,
          };
        });
        assert.equal(escCheck.popHidden, true);
        assert.equal(escCheck.focusRestored, true, 'Closing popover must restore focus to opener');
        disk = await readTimingsJson(temp.timingsPath);
        assert.equal(disk.beats.some((b) => b.id === 'KHÔNG ĐƯỢC LƯU'), false);

        // 7. Edit scene.js-defined beat duration without renaming -> verify distinct label is preserved!
        await cdp.evaluate(() => {
          document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc"] .fm-tl-row-edit').click();
          const durEl = document.getElementById('tl-crud-duration-sec');
          durEl.value = '2.1';
          durEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden));
        disk = await readTimingsJson(temp.timingsPath);
        const editedSceneBeat = disk.beats.find((b) => b.id === 'beat_goc');
        assert.ok(editedSceneBeat, 'Expected edited scene beat in scene.timings.json');
        assert.equal(editedSceneBeat.label, 'Nhãn riêng của nhịp', 'Editing beat duration must NOT clobber distinct beat.label');
        assert.equal(editedSceneBeat.duration, 2.1);

        // 7b. Delete scene.js-defined beat, chapter, AND marker -> verify deleted* on disk + focus fallback
        for (const [kind, key] of [['beat', 'beat_goc'], ['chapter', 'Chương gốc'], ['marker', 'moc_goc']]) {
          await cdp.evaluate(({ k, id }) => {
            document.querySelector(`#timeline-editor-panel [data-tl-kind="${k}"][data-tl-key="${id}"] .fm-tl-row-edit`).click();
          }, { k: kind, id: key });
          await cdp.evaluate(() => document.getElementById('tl-crud-delete-btn').click());
          await waitUntil(async () => cdp.evaluate(({ k, id }) => (
            document.getElementById('timeline-crud-popover').hidden
            && !document.querySelector(`#timeline-editor-panel [data-tl-kind="${k}"][data-tl-key="${id}"]`)
          ), { k: kind, id: key }));
          const focusOk = await cdp.evaluate(() => document.activeElement !== document.body && document.activeElement !== null);
          assert.equal(focusOk, true, `Deleting ${kind}:${key} should restore focus to a connected control, not body`);
        }
        disk = await readTimingsJson(temp.timingsPath);
        assert.ok(disk.deletedBeats?.includes('beat_goc'), 'deletedBeats must contain beat_goc');
        assert.ok(disk.deletedChapters?.includes('Chương gốc'), 'deletedChapters must contain Chương gốc');
        assert.ok(disk.deletedMarkers?.includes('moc_goc'), 'deletedMarkers must contain moc_goc');

        // 7c. Drag sidecar beat in DopeSheet -> verify deleted* survive and NO deleted scene.js item resurrects!
        await cdp.evaluate(() => {
          const item = document.querySelector('#dope-sheet-panel .fm-ds-block.fm-ds-beat[data-ds-beat="Nhịp mở đầu — Đạo hàm"]');
          const rect = item.getBoundingClientRect();
          const startX = rect.left + rect.width / 2;
          const startY = rect.top + rect.height / 2;
          item.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: startX, clientY: startY, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: startX + 45, clientY: startY, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: startX + 45, clientY: startY, bubbles: true }));
        });
        await waitUntil(async () => {
          const cur = await readTimingsJson(temp.timingsPath);
          const b = cur.beats?.find((x) => x.id === 'Nhịp mở đầu — Đạo hàm');
          const domMeta = await cdp.evaluate(() => (
            document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="Nhịp mở đầu — Đạo hàm"] .fm-tl-row-meta')?.textContent || ''
          ));
          return Boolean(b && Math.abs(b.start - 1) > 0.05 && domMeta && !domMeta.startsWith('1s–'));
        }, 8000);
        disk = await readTimingsJson(temp.timingsPath);
        assert.ok(disk.deletedBeats?.includes('beat_goc'), 'DopeSheet nudge MUST preserve deletedBeats');
        assert.ok(disk.deletedChapters?.includes('Chương gốc'), 'DopeSheet nudge MUST preserve deletedChapters');
        assert.ok(disk.deletedMarkers?.includes('moc_goc'), 'DopeSheet nudge MUST preserve deletedMarkers');
        assert.equal(disk.beats.some((b) => b.id === 'beat_goc'), false, 'Deleted beat_goc must NOT resurrect after DopeSheet nudge');
        assert.equal(disk.chapters.some((c) => c.title === 'Chương gốc'), false, 'Deleted Chương gốc must NOT resurrect after DopeSheet nudge');
        assert.equal(disk.markers.some((m) => m.name === 'moc_goc'), false, 'Deleted moc_goc must NOT resurrect after DopeSheet nudge');

        // Undo DopeSheet nudge so step 8 tests Undo of deleting moc_goc cleanly
        await cdp.evaluate(() => document.getElementById('undo-btn').click());
        await waitUntil(async () => {
          const cur = await readTimingsJson(temp.timingsPath);
          const b = cur.beats?.find((x) => x.id === 'Nhịp mở đầu — Đạo hàm');
          const stateOk = await cdp.evaluate(() => {
            const meta = document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="Nhịp mở đầu — Đạo hàm"] .fm-tl-row-meta')?.textContent || '';
            return !document.getElementById('undo-btn').disabled && meta.startsWith('1s–');
          });
          return Boolean(b && Math.abs(b.start - 1) < 0.01 && stateOk);
        }, 8000);

        // 8. Undo/Redo reverts & restores deleted scene.js marker on disk + UI!
        await cdp.evaluate(() => document.getElementById('undo-btn').click());
        await waitUntil(async () => cdp.evaluate(() => (
          Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"]'))
          && !document.getElementById('redo-btn').disabled
        )), 8000);
        disk = await readTimingsJson(temp.timingsPath);
        assert.equal(Boolean(disk.deletedMarkers?.includes('moc_goc')), false, 'Undo must restore moc_goc');

        await cdp.evaluate(() => document.getElementById('redo-btn').click());
        await waitUntil(async () => cdp.evaluate(() => (
          !document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"]')
          && !document.getElementById('undo-btn').disabled
        )), 8000);
        disk = await readTimingsJson(temp.timingsPath);
        assert.ok(disk.deletedMarkers?.includes('moc_goc'), 'Redo must delete moc_goc again');

        // 9. Verify Review Pin dots still coexist on #waveform-marker-track after all edits
        const pinCountAfter = await cdp.evaluate(() => (
          document.querySelectorAll('#waveform-marker-track .fm-wf-review-pin').length
        ));
        assert.ok(pinCountAfter >= 1, `Review Pin dot disappeared after timeline edits (${pinCountAfter})`);

        // 10. Reload page & confirm deleted scene.js items stay deleted and sidecar items persist!
        await cdp.send('Page.navigate', { url: studio.url });
        await waitForStudioReady(cdp);
        await cdp.evaluate(() => document.getElementById('timeline-editor-toggle-btn').click());
        const afterReload = await cdp.evaluate(() => ({
          hasDeletedBeat: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc"]')),
          hasDeletedChapter: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="chapter"][data-tl-key="Chương gốc"]')),
          hasDeletedMarker: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"]')),
          hasAddedBeat: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="Nhịp mở đầu — Đạo hàm"]')),
          hasAddedChapter: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="chapter"][data-tl-key="Chương 2 — Ứng dụng"]')),
          hasAddedMarker: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="Điểm nhấn — Đạo hàm"]')),
        }));
        assert.equal(afterReload.hasDeletedBeat, false);
        assert.equal(afterReload.hasDeletedChapter, false);
        assert.equal(afterReload.hasDeletedMarker, false);
        assert.equal(afterReload.hasAddedBeat, true);
        assert.equal(afterReload.hasAddedChapter, true);
        assert.equal(afterReload.hasAddedMarker, true);

        // 11. Command Palette entries check
        await cdp.evaluate(() => document.getElementById('cmd-palette-btn').click());
        const palIds = await cdp.evaluate(() => (
          Array.from(document.querySelectorAll('#command-palette-list [data-command-id]')).map((el) => el.dataset.commandId)
        ));
        for (const id of ['tl-add-marker', 'tl-add-beat', 'tl-add-chapter', 'tl-open-editor']) {
          assert.ok(palIds.includes(id), `Missing Command Palette entry "${id}"`);
        }
        await cdp.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));

        // 12. VI <-> EN live locale toggle check
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click());
        const enLabels = await cdp.evaluate(() => ({
          lang: document.documentElement.lang,
          addBeat: document.getElementById('timeline-add-beat-btn').textContent,
          addChapter: document.getElementById('timeline-add-chapter-btn').textContent,
          addMarker: document.getElementById('timeline-add-marker-btn').textContent,
          panelTitle: document.querySelector('#timeline-editor-panel .fm-panel-heading').textContent,
        }));
        assert.equal(enLabels.lang, 'en');
        assert.equal(enLabels.addBeat, '+ Beat');
        assert.equal(enLabels.addChapter, '+ Chapter');
        assert.equal(enLabels.addMarker, '+ Marker');
        assert.equal(enLabels.panelTitle, 'Timeline Editor');

        // 13. Responsive overflow & clipping audit across 1440x900, 1280x720, 800x600 (EN & VI)
        for (const [w, h] of [[1440, 900], [1280, 720], [800, 600]]) {
          await cdp.setViewport(w, h);
          await sleep(80);
          const layout = await cdp.evaluate(() => {
            const bar = document.getElementById('timeline-bar').getBoundingClientRect();
            const scrub = document.getElementById('frame-scrubber').getBoundingClientRect();
            const hdr = document.getElementById('timeline-dock-header').getBoundingClientRect();
            const panel = document.getElementById('timeline-editor-panel').getBoundingClientRect();
            return {
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
              hdrInside: hdr.height > 0 && hdr.right <= bar.right + 1,
              scrubInside: scrub.height > 0 && scrub.bottom <= bar.bottom + 1,
              panelFits: panel.left >= 0 && panel.right <= window.innerWidth + 1 && panel.top >= 0,
            };
          });
          assert.ok(layout.scrollW <= layout.innerW + 1, `Horizontal overflow at ${w}x${h}: ${JSON.stringify(layout)}`);
          assert.equal(layout.hdrInside, true, `Timeline dock header clipped at ${w}x${h}`);
          assert.equal(layout.scrubInside, true, `Frame scrubber clipped at ${w}x${h}`);
          assert.equal(layout.panelFits, true, `Timeline editor panel clipped at ${w}x${h}: ${JSON.stringify(layout)}`);
        }

        // Open Beat edit popover at 800x600 & save screenshot 2
        await cdp.evaluate(() => document.getElementById('lang-toggle-btn').click()); // back to VI
        await cdp.evaluate(() => {
          document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="Nhịp mở đầu — Đạo hàm"] .fm-tl-row-edit').click();
        });
        await sleep(80);
        const pop800 = await cdp.evaluate(() => {
          const r = document.getElementById('timeline-crud-popover').getBoundingClientRect();
          return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            innerW: window.innerWidth,
            innerH: window.innerHeight,
          };
        });
        assert.ok(pop800.left >= -1 && pop800.right <= pop800.innerW + 1 && pop800.top >= -1 && pop800.bottom <= pop800.innerH + 1,
          `CRUD popover clipped at 800x600: ${JSON.stringify(pop800)}`);
        await saveScreenshot(cdp, 'w11m4_timeline_crud_800x600.png');
        await cdp.evaluate(() => document.getElementById('tl-crud-cancel-btn').click());

        // 14. HTTP 400 / 403 / 500 error recovery inside popover (keeps popover open + inline role="alert" + no disk mutation)
        const preErrDiskRaw = await fs.readFile(temp.timingsPath, 'utf8');
        for (const errStatus of [400, 403, 500]) {
          await cdp.evaluate((status) => {
            if (!window.__origFetch) window.__origFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
              const url = typeof input === 'string' ? input : (input?.url || '');
              if (url.includes('/api/timings') && String(init?.method || 'GET').toUpperCase() === 'POST') {
                return new Response(JSON.stringify({ ok: false, error: `Injected HTTP ${status}` }), {
                  status,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
              return window.__origFetch(input, init);
            };
            document.getElementById('timeline-add-marker-btn').click();
            const nameEl = document.getElementById('tl-crud-name');
            nameEl.value = `moc_err_${status}`;
            nameEl.dispatchEvent(new Event('input', { bubbles: true }));
            document.getElementById('tl-crud-save-btn').click();
          }, errStatus);
          await waitUntil(async () => cdp.evaluate(() => {
            const errEl = document.getElementById('tl-crud-error');
            return !errEl.hidden && errEl.textContent.includes('Injected HTTP');
          }), 5000);
          const errState = await cdp.evaluate((status) => ({
            popHidden: document.getElementById('timeline-crud-popover').hidden,
            errRole: document.getElementById('tl-crud-error').getAttribute('role'),
            errText: document.getElementById('tl-crud-error').textContent || '',
            saveEnabled: !document.getElementById('tl-crud-save-btn').disabled,
            hasStatus: (document.getElementById('tl-crud-error').textContent || '').includes(String(status)),
          }), errStatus);
          assert.equal(errState.popHidden, false, `Popover must stay open on HTTP ${errStatus}`);
          assert.equal(errState.errRole, 'alert');
          assert.equal(errState.hasStatus, true, `Expected status ${errStatus} in "${errState.errText}"`);
          assert.equal(errState.saveEnabled, true, `Save button must re-enable after HTTP ${errStatus}`);
          await cdp.evaluate(() => document.getElementById('tl-crud-cancel-btn').click());
        }
        await cdp.evaluate(() => {
          if (window.__origFetch) {
            window.fetch = window.__origFetch;
            delete window.__origFetch;
          }
        });
        assert.equal(await fs.readFile(temp.timingsPath, 'utf8'), preErrDiskRaw, 'Failed HTTP saves must not mutate timings.json');

        // 15. External SSE sidecar-updated arriving mid-IME composition keeps popover, focus, and typing intact
        await cdp.evaluate(() => {
          document.getElementById('timeline-add-marker-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.focus();
          nameEl.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'Đ' }));
          nameEl.value = 'Đang gõ IME';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const extDisk = await readTimingsJson(temp.timingsPath);
        const extPayload = {
          ...extDisk,
          markers: [...(extDisk.markers || []), { name: 'moc_ngoai_sse', time: 4.2, color: '#14B8A6' }],
        };
        const extRes = await fetch(`${studio.url}/api/timings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': meta.csrfToken,
          },
          body: JSON.stringify(extPayload),
        });
        assert.equal(extRes.status, 200, 'External POST /api/timings should succeed');
        await waitUntil(async () => cdp.evaluate(() => (
          Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_ngoai_sse"]'))
        )), 8000);
        const midImeState = await cdp.evaluate(() => ({
          popHidden: document.getElementById('timeline-crud-popover').hidden,
          nameVal: document.getElementById('tl-crud-name').value,
          focused: document.activeElement === document.getElementById('tl-crud-name'),
        }));
        assert.equal(midImeState.popHidden, false, 'External SSE must NOT close active CRUD popover');
        assert.equal(midImeState.nameVal, 'Đang gõ IME', 'External SSE must NOT wipe active typed text');
        assert.equal(midImeState.focused, true, 'External SSE must NOT steal focus from active input');
        await cdp.evaluate(() => {
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'Đang gõ IME' }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden));
        disk = await readTimingsJson(temp.timingsPath);
        assert.ok(disk.markers.some((m) => m.name === 'moc_ngoai_sse'), 'Saving after external SSE must preserve moc_ngoai_sse');
        assert.ok(disk.markers.some((m) => m.name === 'Đang gõ IME'), 'Saving after external SSE must persist user marker');

        // 16. M8: Modal backdrop intercepts background clicks & closes popover cleanly
        const backdropCheck = await cdp.evaluate(() => {
          document.getElementById('timeline-add-marker-btn').click();
          const backdrop = document.getElementById('timeline-crud-backdrop');
          const langBtn = document.getElementById('lang-toggle-btn');
          const langRect = langBtn.getBoundingClientRect();
          const hitEl = document.elementFromPoint(langRect.left + langRect.width / 2, langRect.top + langRect.height / 2);
          const bgBlocked = Boolean(backdrop && !backdrop.hidden && hitEl === backdrop);
          const prevLang = document.documentElement.lang;
          backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          return {
            bgBlocked,
            langUnchanged: document.documentElement.lang === prevLang,
            popClosedOnBackdrop: document.getElementById('timeline-crud-popover').hidden && backdrop.hidden,
          };
        });
        assert.equal(backdropCheck.bgBlocked, true, 'M8: #timeline-crud-backdrop must sit above background controls');
        assert.equal(backdropCheck.langUnchanged, true, 'M8: clicking backdrop must NOT trigger #lang-toggle-btn');
        assert.equal(backdropCheck.popClosedOnBackdrop, true, 'M8: clicking backdrop must close popover');

        // 17. L8: Saving an edit in the open editor panel restores focus to the saved row's Edit button
        await cdp.evaluate(() => {
          const rowEdit = document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="Đang gõ IME"] .fm-tl-row-edit');
          rowEdit.click();
          const noteEl = document.getElementById('tl-crud-note');
          noteEl.value = 'Ghi chú kiểm tra focus';
          noteEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden));
        const restoredToRow = await cdp.evaluate(() => {
          const rowEdit = document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="Đang gõ IME"] .fm-tl-row-edit');
          return Boolean(rowEdit && document.activeElement === rowEdit);
        });
        assert.equal(restoredToRow, true, 'L8: saving a row must restore focus to the saved row Edit button');

        assertCleanPage(cdp, monitor, 'W11-M4 CRUD UI');
      }, { width: 1440, height: 900 });

      // Verify scene.js is 100% byte-identical!
      const finalHash = sha256(await fs.readFile(temp.scenePath));
      assert.equal(finalHash, temp.sourceHash, 'scene.js MUST remain byte-identical!');
    } finally {
      await studio.close();
      await fs.rm(temp.sceneDir, { recursive: true, force: true });
    }
  });

  it('verifies H1/H2/H3 sidecar sync, M1/M2/M7/M9 editor guards, real 403/400 API rejections, and scene.js in-place rename + reload + Undo/Redo', async () => {
    const temp = await createTempScene('regressions');
    const studio = await startStudioServer(temp.scenePath, { port: 0, watch: false });
    try {
      const initScene = await (await fetch(`${studio.url}/api/scene`)).json();

      // 1. Real un-mocked HTTP 403 (missing CSRF token) & HTTP 400 (invalid payload) on POST /api/timings
      const csrf403 = await fetch(`${studio.url}/api/timings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, fps: 60, markers: [] }),
      });
      assert.equal(csrf403.status, 403, 'Missing X-Fremion-Token MUST return real HTTP 403');

      const bad400 = await fetch(`${studio.url}/api/timings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': initScene.csrfToken },
        body: JSON.stringify({ version: 1, fps: 60, beats: [{ id: 'bad', start: 3, end: 1 }] }),
      });
      assert.equal(bad400.status, 400, 'Invalid beat span MUST return real HTTP 400');

      // 2. H3: buildScenePayload (/api/scene) preserves chapter duration/end & beat label/ease
      const seedRes = await fetch(`${studio.url}/api/timings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': initScene.csrfToken },
        body: JSON.stringify({
          version: 1,
          fps: 60,
          markers: [{ name: 'moc_khoa', time: 1.2, locked: true, color: '#EAB308' }],
          beats: [{ id: 'beat_meta', label: 'Nhãn kiểm tra', start: 0.5, end: 2.0, duration: 1.5, ease: 'power3.out', text: 'nội dung' }],
          chapters: [{ id: 'ch_meta', title: 'Chương kiểm tra', time: 0.5, duration: 3.0, end: 3.5 }],
          deletedMarkers: ['da_xoa'],
          deletedBeats: ['beat_xoa'],
          deletedChapters: ['ch_xoa'],
        }),
      });
      assert.equal(seedRes.status, 200);
      const afterSeedScene = await (await fetch(`${studio.url}/api/scene`)).json();
      const chMeta = afterSeedScene.chapters.find((c) => c.title === 'Chương kiểm tra');
      assert.ok(chMeta, 'Expected chMeta in /api/scene');
      assert.equal(chMeta.id, 'ch_meta');
      assert.equal(chMeta.duration, 3);
      assert.equal(chMeta.end, 3.5);
      const beatMeta = afterSeedScene.beats.find((b) => b.id === 'beat_meta');
      assert.ok(beatMeta, 'Expected beatMeta in /api/scene');
      assert.equal(beatMeta.label, 'Nhãn kiểm tra');
      assert.equal(beatMeta.ease, 'power3.out');

      // 3. H1: POST /api/timeline/markers updates timingsSidecar preserving deleted* + beats + chapters + returns timingsSidecar
      const mRes = await fetch(`${studio.url}/api/timeline/markers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': initScene.csrfToken },
        body: JSON.stringify({ markerName: 'moc_goc', time: 2.8, ripple: false }),
      });
      assert.equal(mRes.status, 200);
      const mJson = await mRes.json();
      assert.ok(mJson.timings && mJson.timingsSidecar, 'H1: response must include timings & timingsSidecar');
      assert.equal(mJson.timingsSidecar.markers.find((m) => m.name === 'moc_goc')?.time, 2.8);
      assert.deepEqual(mJson.timingsSidecar.deletedMarkers, ['da_xoa']);
      assert.deepEqual(mJson.timingsSidecar.deletedBeats, ['beat_xoa']);
      assert.deepEqual(mJson.timingsSidecar.deletedChapters, ['ch_xoa']);
      assert.ok(mJson.timingsSidecar.beats.some((b) => b.id === 'beat_meta'));
      assert.ok(mJson.timingsSidecar.chapters.some((c) => c.title === 'Chương kiểm tra'));

      // 4. H2: POST /api/timeline/easing updates timingsSidecar preserving deleted* + markers + beats + chapters + returns timingsSidecar
      const eRes = await fetch(`${studio.url}/api/timeline/easing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': initScene.csrfToken },
        body: JSON.stringify({ order: 0, ease: 'expo.out' }),
      });
      assert.equal(eRes.status, 200);
      const eJson = await eRes.json();
      assert.ok(eJson.timings && eJson.timingsSidecar, 'H2: response must include timings & timingsSidecar');
      assert.equal(eJson.timingsSidecar.tweens.find((tw) => tw.order === 0)?.easeName, 'expo.out');
      assert.equal(eJson.timingsSidecar.markers.find((m) => m.name === 'moc_goc')?.time, 2.8, 'H2 must preserve H1 dragged marker time');
      assert.deepEqual(eJson.timingsSidecar.deletedMarkers, ['da_xoa']);
      assert.deepEqual(eJson.timingsSidecar.deletedBeats, ['beat_xoa']);
      assert.deepEqual(eJson.timingsSidecar.deletedChapters, ['ch_xoa']);

      // 5. Reset clean sidecar for browser tests (M9 locked marker, M1/M2/M7, in-place rename of scene.js items + reload + Undo/Redo)
      await fetch(`${studio.url}/api/timings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': initScene.csrfToken },
        body: JSON.stringify({
          version: 1,
          fps: 60,
          markers: [{ name: 'moc_khoa', time: 1.2, locked: true, color: '#EAB308', note: 'không xóa' }],
        }),
      });

      await withCdpBrowser(async (cdp) => {
        const monitor = attachNetworkMonitor(cdp);
        await cdp.send('Network.enable');
        await cdp.setViewport(1440, 900);
        await cdp.send('Page.navigate', { url: studio.url });
        await waitForStudioReady(cdp);

        // Open editor panel
        await cdp.evaluate(() => document.getElementById('timeline-editor-toggle-btn').click());

        // M9: locked marker shows badge, disables Delete, preserves locked: true across rename
        const lockUi = await cdp.evaluate(() => {
          const row = document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_khoa"]');
          const rowHasLock = Boolean(row?.querySelector('.fm-tl-locked-badge'));
          row.querySelector('.fm-tl-row-edit').click();
          const badgeVisible = !document.getElementById('tl-crud-locked-badge').hidden;
          const delDisabled = document.getElementById('tl-crud-delete-btn').disabled;
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'moc_khoa_doi_ten';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
          return { rowHasLock, badgeVisible, delDisabled };
        });
        assert.equal(lockUi.rowHasLock, true, 'M9: locked marker row should show lock badge');
        assert.equal(lockUi.badgeVisible, true, 'M9: popover should show locked warning badge');
        assert.equal(lockUi.delDisabled, true, 'M9: Delete button must be disabled for locked marker');
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden));
        let disk = await readTimingsJson(temp.timingsPath);
        const renamedLock = disk.markers.find((m) => m.name === 'moc_khoa_doi_ten');
        assert.ok(renamedLock, 'Expected renamed locked marker on disk');
        assert.equal(renamedLock.locked, true, 'M9: locked: true MUST be preserved on rename');

        // M2: External SSE duplicate name while typing (NOT composing) immediately disables Save & shows error
        await cdp.evaluate(() => {
          document.getElementById('timeline-add-marker-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.focus();
          nameEl.value = 'moc_trung_sse';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const curDisk = await readTimingsJson(temp.timingsPath);
        await fetch(`${studio.url}/api/timings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': initScene.csrfToken },
          body: JSON.stringify({
            ...curDisk,
            markers: [...curDisk.markers, { name: 'moc_trung_sse', time: 2.0 }],
          }),
        });
        await waitUntil(async () => cdp.evaluate(() => (
          document.getElementById('tl-crud-save-btn').disabled === true
          && !document.getElementById('tl-crud-error').hidden
        )), 8000);
        const m2State = await cdp.evaluate(() => ({
          nameVal: document.getElementById('tl-crud-name').value,
          focused: document.activeElement === document.getElementById('tl-crud-name'),
          errText: document.getElementById('tl-crud-error').textContent || '',
        }));
        assert.equal(m2State.nameVal, 'moc_trung_sse', 'M2 must NOT wipe user input');
        assert.equal(m2State.focused, true, 'M2 must NOT steal focus');
        assert.match(m2State.errText, /đã tồn tại|already exists/i, 'M2 must show duplicate validation error live on SSE');
        await cdp.evaluate(() => document.getElementById('tl-crud-cancel-btn').click());

        // M1 + M7: while a POST /api/timings save is in-flight, close button is disabled & openAdd cannot hijack popover
        await cdp.evaluate(() => {
          window.__holdTimingsResolve = null;
          window.__origFetchHold = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : (input?.url || '');
            if (url.includes('/api/timings') && String(init?.method || 'GET').toUpperCase() === 'POST') {
              await new Promise((r) => { window.__holdTimingsResolve = r; });
              return new Response(JSON.stringify({ ok: false, error: 'Simulated fail' }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return window.__origFetchHold(input, init);
          };
          document.getElementById('timeline-add-marker-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'moc_dang_luu';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => Boolean(window.__holdTimingsResolve)), 5000);
        const busyChecks = await cdp.evaluate(() => {
          const closeDisabled = document.getElementById('tl-crud-close-btn').disabled;
          document.getElementById('timeline-add-chapter-btn').click();
          const stillMarker = document.getElementById('timeline-crud-popover').dataset.tlMode === 'marker';
          // Invalidate name while in-flight so finally must keep Save disabled
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = '';
          window.__holdTimingsResolve();
          return { closeDisabled, stillMarker };
        });
        assert.equal(busyChecks.closeDisabled, true, 'M1: popCloseBtn MUST be disabled while _busy');
        assert.equal(busyChecks.stillMarker, true, 'M7: openAdd MUST be blocked while _busy');
        await waitUntil(async () => cdp.evaluate(() => !document.getElementById('tl-crud-close-btn').disabled), 5000);
        const postBusySaveDisabled = await cdp.evaluate(() => document.getElementById('tl-crud-save-btn').disabled);
        assert.equal(postBusySaveDisabled, true, 'M1: finally must re-run _validateForm and keep Save disabled when form is invalid');
        await cdp.evaluate(() => {
          if (window.__origFetchHold) {
            window.fetch = window.__origFetchHold;
            delete window.__origFetchHold;
          }
          delete window.__holdTimingsResolve;
          document.getElementById('tl-crud-cancel-btn').click();
        });

        // In-place rename of scene.js-defined marker, chapter, and beat across reload + Undo/Redo
        for (const [kind, oldKey, newKey] of [
          ['marker', 'moc_goc', 'moc_goc_moi'],
          ['chapter', 'Chương gốc', 'Chương gốc mới'],
          ['beat', 'beat_goc', 'beat_goc_moi'],
        ]) {
          await cdp.evaluate(({ k, o, n }) => {
            document.querySelector(`#timeline-editor-panel [data-tl-kind="${k}"][data-tl-key="${o}"] .fm-tl-row-edit`).click();
            const nameEl = document.getElementById('tl-crud-name');
            nameEl.value = n;
            nameEl.dispatchEvent(new Event('input', { bubbles: true }));
            document.getElementById('tl-crud-save-btn').click();
          }, { k: kind, o: oldKey, n: newKey });
          await waitUntil(async () => cdp.evaluate(({ k, o, n }) => (
            document.getElementById('timeline-crud-popover').hidden
            && !document.querySelector(`#timeline-editor-panel [data-tl-kind="${k}"][data-tl-key="${o}"]`)
            && Boolean(document.querySelector(`#timeline-editor-panel [data-tl-kind="${k}"][data-tl-key="${n}"]`))
          ), { k: kind, o: oldKey, n: newKey }), 8000);
        }

        // Undo beat rename -> beat_goc returns, beat_goc_moi disappears; Redo -> beat_goc_moi returns
        await cdp.evaluate(() => document.getElementById('undo-btn').click());
        await waitUntil(async () => cdp.evaluate(() => (
          Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc"]'))
          && !document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc_moi"]')
          && !document.getElementById('redo-btn').disabled
        )), 8000);
        await cdp.evaluate(() => document.getElementById('redo-btn').click());
        await waitUntil(async () => cdp.evaluate(() => (
          Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc_moi"]'))
          && !document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc"]')
          && !document.getElementById('undo-btn').disabled
        )), 8000);

        // Reload and verify all 3 renamed scene.js items persist and originals stay gone!
        await cdp.send('Page.navigate', { url: studio.url });
        await waitForStudioReady(cdp);
        await cdp.evaluate(() => document.getElementById('timeline-editor-toggle-btn').click());
        const persisted = await cdp.evaluate(() => ({
          oldM: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"]')),
          newM: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc_moi"]')),
          oldC: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="chapter"][data-tl-key="Chương gốc"]')),
          newC: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="chapter"][data-tl-key="Chương gốc mới"]')),
          oldB: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc"]')),
          newB: Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_goc_moi"]')),
        }));
        assert.deepEqual(persisted, {
          oldM: false,
          newM: true,
          oldC: false,
          newC: true,
          oldB: false,
          newB: true,
        });

        assertCleanPage(cdp, monitor, 'W11-M4 Regressions');
      }, { width: 1440, height: 900 });

      const finalHash = sha256(await fs.readFile(temp.scenePath));
      assert.equal(finalHash, temp.sourceHash, 'scene.js MUST remain byte-identical!');
    } finally {
      await studio.close();
      await fs.rm(temp.sceneDir, { recursive: true, force: true });
    }
  });

  it('verifies M5 synchronous sidecar sync in collab-panel Undo/Redo, L10 stale-alias stripping, and H1/H2/M3/L3 studio wiring', async () => {
    // 1. M5: test CollabPanelController source contract & live execution with minimal stubbed fetch
    const collabSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'collab-panel.js'), 'utf8');
    assert.match(collabSrc, /if \(Object\.hasOwn\(data, 'timingsSidecar'\)\) historyOpts\.timingsSidecar = data\.timingsSidecar;/);
    assert.match(collabSrc, /if \(Object\.hasOwn\(data, 'layoutSidecar'\)\) historyOpts\.layoutSidecar = data\.layoutSidecar;/);
    assert.match(collabSrc, /if \(Object\.hasOwn\(data, 'contentSidecar'\)\) historyOpts\.contentSidecar = data\.contentSidecar;/);
    // Verify callback is invoked BEFORE await this.refreshState()
    const undoFn = collabSrc.slice(collabSrc.indexOf('async performServerUndo('), collabSrc.indexOf('async performServerRedo('));
    assert.ok(undoFn.indexOf('this.onServerHistoryApplied(') < undoFn.indexOf('await this.refreshState()'),
      'M5: onServerHistoryApplied must run synchronously before refreshState() in performServerUndo');
    const redoStart = collabSrc.indexOf('async performServerRedo(');
    const redoFn = collabSrc.slice(redoStart, collabSrc.indexOf('\n  _renderHistoryButtons(', redoStart));
    assert.ok(redoFn.indexOf('this.onServerHistoryApplied(') < redoFn.indexOf('await this.refreshState()'),
      'M5: onServerHistoryApplied must run synchronously before refreshState() in performServerRedo');

    // 2. Verify studio.js H1/H2/H3/M3/M5/L3 wiring
    const studioSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'studio.js'), 'utf8');
    assert.match(studioSrc, /const startLoadSeq = state\.loadSeq;/, 'M3: onCommitTimings must capture startLoadSeq');
    assert.match(studioSrc, /if \(state\.loadSeq !== startLoadSeq \|\| state\.compCtx\?\.timeline !== tl\)/, 'M3: onCommitTimings must guard against scene switch');
    assert.match(studioSrc, /return \{ \.\.\.data, stale: true \};/, 'M3: onCommitTimings must signal stale response');
    assert.match(studioSrc, /state\.timelineEditor\.dispose\(\);/, 'L3: cleanup() must dispose state.timelineEditor');
    assert.match(studioSrc, /const nextSidecar = \(meta\.timings && typeof meta\.timings === 'object'\)/, 'applyTimelineMetaUpdate must handle meta.timingsSidecar as well as meta.timings');
    assert.match(studioSrc, /opts\.layoutSidecar\s*\?\s*clonePlainJson\(opts\.layoutSidecar\)\s*:\s*\{ version: 1, nodes: \{\}, waypoints: \{\} \}/, 'onServerHistoryApplied must normalize null layoutSidecar');
    const easingCommitBlock = studioSrc.slice(studioSrc.indexOf('onCommitEasing:'), studioSrc.indexOf('onStatus:', studioSrc.indexOf('onCommitEasing:')));
    assert.match(easingCommitBlock, /state\.lastLocalCommitVersion = data\.version;/, 'H3: onCommitEasing must set lastLocalCommitVersion');
    assert.match(easingCommitBlock, /data\.timingsSidecar/, 'H2: onCommitEasing must sync state.timingsSidecar');

    // 3. L10: verify saving an entry pre-seeded with alias keys strips stale alias keys in timings.json
    const temp = await createTempScene('alias_strip');
    await fs.writeFile(temp.timingsPath, JSON.stringify({
      version: 1,
      fps: 60,
      markers: [{ name: 'moc_alias', time: 1.0, timeSec: 9.9, frame: 594, label: 'stale' }],
      chapters: [{ title: 'ch_alias', time: 0.5, startSec: 8.8, startFrame: 528, endSec: 9.9, durationSec: 1.1, label: 'stale_ch' }],
      beats: [{ id: 'beat_alias', start: 0.2, end: 1.2, duration: 1.0, startSec: 7.7, startFrame: 462, endSec: 8.7, durationSec: 1.0, name: 'stale_b' }],
    }, null, 2), 'utf8');

    const studio = await startStudioServer(temp.scenePath, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        const monitor = attachNetworkMonitor(cdp);
        await cdp.send('Network.enable');
        await cdp.setViewport(1440, 900);
        await cdp.send('Page.navigate', { url: studio.url });
        await waitForStudioReady(cdp);

        // Save marker, chapter, beat via UI so L10 strips stale alias keys
        await cdp.evaluate(() => document.getElementById('timeline-editor-toggle-btn').click());
        for (const [kind, key] of [['marker', 'moc_alias'], ['chapter', 'ch_alias'], ['beat', 'beat_alias']]) {
          await cdp.evaluate(({ k, id }) => {
            document.querySelector(`#timeline-editor-panel [data-tl-kind="${k}"][data-tl-key="${id}"] .fm-tl-row-edit`).click();
            document.getElementById('tl-crud-save-btn').click();
          }, { k: kind, id: key });
          await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden), 8000);
        }

        const disk = await readTimingsJson(temp.timingsPath);
        const m = disk.markers.find((x) => x.name === 'moc_alias');
        assert.equal(Object.hasOwn(m, 'timeSec'), false);
        assert.equal(Object.hasOwn(m, 'frame'), false);
        assert.equal(Object.hasOwn(m, 'label'), false);
        const ch = disk.chapters.find((x) => x.title === 'ch_alias');
        assert.equal(Object.hasOwn(ch, 'startSec'), false);
        assert.equal(Object.hasOwn(ch, 'startFrame'), false);
        assert.equal(Object.hasOwn(ch, 'endSec'), false);
        assert.equal(Object.hasOwn(ch, 'durationSec'), false);
        assert.equal(Object.hasOwn(ch, 'label'), false);
        const b = disk.beats.find((x) => x.id === 'beat_alias');
        assert.equal(Object.hasOwn(b, 'startSec'), false);
        assert.equal(Object.hasOwn(b, 'startFrame'), false);
        assert.equal(Object.hasOwn(b, 'endSec'), false);
        assert.equal(Object.hasOwn(b, 'durationSec'), false);
        assert.equal(Object.hasOwn(b, 'name'), false);

        // H1 UI round-trip: drag moc_goc on #waveform-marker-track, then save an unrelated marker in TimelineEditor
        // -> dragged moc_goc time MUST NOT revert!
        await cdp.evaluate(() => {
          const pill = document.querySelector('#waveform-marker-track .fm-wf-marker[data-marker-name="moc_goc"]');
          const rect = pill.getBoundingClientRect();
          const startX = rect.left + rect.width / 2;
          const startY = rect.top + rect.height / 2;
          pill.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: startX, clientY: startY, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: startX + 90, clientY: startY, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: startX + 90, clientY: startY, bubbles: true }));
        });
        await waitUntil(async () => cdp.evaluate(() => {
          const meta = document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"] .fm-tl-row-meta')?.textContent || '';
          return meta && !meta.startsWith('1.5s');
        }), 8000);
        const draggedMetaText = await cdp.evaluate(() => (
          document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"] .fm-tl-row-meta')?.textContent || ''
        ));
        // Now add an unrelated marker via TimelineEditor -> moc_goc MUST keep its dragged time!
        await cdp.evaluate(() => {
          document.getElementById('timeline-add-marker-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'moc_khac_h1';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden), 8000);
        const afterSaveMeta = await cdp.evaluate(() => (
          document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"] .fm-tl-row-meta')?.textContent || ''
        ));
        assert.equal(afterSaveMeta, draggedMetaText, 'H1: TimelineEditor save MUST NOT revert dragged marker time');

        // M2 origin badge sync: edit scene.js-defined marker via external API while popover is open (NOT composing)
        await cdp.evaluate(() => {
          document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"] .fm-tl-row-edit').click();
        });
        const initBadge = await cdp.evaluate(() => document.getElementById('tl-crud-origin-badge')?.dataset.origin);
        assert.equal(initBadge, 'edited');
        // Clear moc_goc from sidecar via external API (returns to 'scene') while popover stays open
        const curSidecar = await readTimingsJson(temp.timingsPath);
        const sceneMeta = await (await fetch(`${studio.url}/api/scene`)).json();
        await fetch(`${studio.url}/api/timings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': sceneMeta.csrfToken },
          body: JSON.stringify({
            ...curSidecar,
            markers: curSidecar.markers.filter((m) => m.name !== 'moc_goc'),
          }),
        });
        await waitUntil(async () => cdp.evaluate(() => (
          document.getElementById('tl-crud-origin-badge')?.dataset.origin === 'scene'
        )), 8000);

        // Close popover from M2 check
        await cdp.evaluate(() => document.getElementById('tl-crud-cancel-btn').click());

        // H2 UI end-to-end: commit easing preset via CurveEditorPopover, then save unrelated marker via TimelineEditor
        await cdp.evaluate(() => {
          document.getElementById('curve-editor-btn').click();
          const presetSel = document.getElementById('curve-preset-select');
          presetSel.value = 'expo.out';
          presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await waitUntil(async () => cdp.evaluate(() => (
          (document.getElementById('status-banner')?.textContent || '').includes('expo.out')
        )), 8000);
        await cdp.evaluate(() => {
          document.getElementById('curve-editor-btn').click(); // close popover
          document.getElementById('timeline-add-marker-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'moc_sau_h2';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden), 8000);
        const diskAfterH2 = await readTimingsJson(temp.timingsPath);
        assert.equal(
          diskAfterH2.tweens?.find((tw) => tw.order === 0)?.easeName,
          'expo.out',
          `H2: TimelineEditor save MUST preserve CurveEditor easing commit (tweens=${JSON.stringify(diskAfterH2.tweens)})`,
        );

        // H1 with ripple: true followed by unrelated TimelineEditor save
        // Create a beat starting at 1.5s (> moc_goc reset at 1.0s), then ripple moc_goc 1.0s -> 2.2s (+1.2s)
        // -> beat_sau MUST shift 1.5..2.5s -> 2.7..3.7s and survive a subsequent TimelineEditor save!
        await cdp.evaluate(() => {
          document.getElementById('timeline-add-beat-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'beat_sau';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          const startEl = document.getElementById('tl-crud-start-sec');
          startEl.value = '1.5';
          startEl.dispatchEvent(new Event('input', { bubbles: true }));
          const durEl = document.getElementById('tl-crud-duration-sec');
          durEl.value = '1.0';
          durEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => (
          document.getElementById('timeline-crud-popover').hidden
          && Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_sau"]'))
        )), 8000);
        const resetRes = await fetch(`${studio.url}/api/timeline/markers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': sceneMeta.csrfToken },
          body: JSON.stringify({ markerName: 'moc_goc', time: 1.0, ripple: false }),
        });
        assert.equal(resetRes.status, 200);
        const rippleRes = await fetch(`${studio.url}/api/timeline/markers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': sceneMeta.csrfToken },
          body: JSON.stringify({ markerName: 'moc_goc', time: 2.2, ripple: true }),
        });
        assert.equal(rippleRes.status, 200);
        const rippleJson = await rippleRes.json();
        const rippledBeatStart = rippleJson.timingsSidecar.beats.find((b) => b.id === 'beat_sau')?.start;
        const rippledBeatEnd = rippleJson.timingsSidecar.beats.find((b) => b.id === 'beat_sau')?.end;
        const rippledMarkerTime = rippleJson.timingsSidecar.markers.find((m) => m.name === 'moc_goc')?.time;
        assert.ok(Math.abs(rippledBeatStart - 2.7) < 0.01, `Expected rippled beat_sau start ~2.7, got ${rippledBeatStart}`);
        assert.ok(Math.abs(rippledBeatEnd - 3.7) < 0.01, `Expected rippled beat_sau end ~3.7, got ${rippledBeatEnd}`);
        assert.equal(rippledMarkerTime, 2.2);
        // Wait for SSE timeline-updated to sync Tab UI before saving unrelated marker
        await waitUntil(async () => cdp.evaluate(() => {
          const mMeta = document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"] .fm-tl-row-meta')?.textContent || '';
          const bMeta = document.querySelector('#timeline-editor-panel [data-tl-kind="beat"][data-tl-key="beat_sau"] .fm-tl-row-meta')?.textContent || '';
          return mMeta.startsWith('2.2s') && bMeta.startsWith('2.7s–3.7s');
        }), 8000);
        await cdp.evaluate(() => {
          document.getElementById('timeline-add-marker-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'moc_sau_ripple';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden), 8000);
        const diskAfterRipple = await readTimingsJson(temp.timingsPath);
        assert.ok(
          Math.abs((diskAfterRipple.beats?.find((b) => b.id === 'beat_sau')?.start ?? -1) - 2.7) < 0.01,
          'H1 ripple: subsequent TimelineEditor save must preserve rippled beat_sau start',
        );
        assert.ok(
          Math.abs((diskAfterRipple.beats?.find((b) => b.id === 'beat_sau')?.end ?? -1) - 3.7) < 0.01,
          'H1 ripple: subsequent TimelineEditor save must preserve rippled beat_sau end',
        );

        // M5 real #collab-undo-btn server Undo immediately followed by TimelineEditor save
        await cdp.evaluate(() => {
          document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"] .fm-tl-row-edit').click();
          document.getElementById('tl-crud-delete-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => (
          document.getElementById('timeline-crud-popover').hidden
          && !document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"]')
        )), 8000);
        const afterDelDisk = await readTimingsJson(temp.timingsPath);
        assert.ok(afterDelDisk.deletedMarkers?.includes('moc_goc'), 'Expected moc_goc in deletedMarkers before M5 undo');

        // Open Collab tab, wait for #collab-undo-btn enabled, click it, and IMMEDIATELY save an unrelated marker
        await cdp.evaluate(() => document.querySelector('[data-right-tab="collab"]')?.click());
        await waitUntil(async () => cdp.evaluate(() => {
          const btn = document.getElementById('collab-undo-btn');
          return Boolean(btn && !btn.disabled);
        }), 8000);
        await cdp.evaluate(() => document.getElementById('collab-undo-btn').click());
        await waitUntil(async () => cdp.evaluate(() => (
          Boolean(document.querySelector('#timeline-editor-panel [data-tl-kind="marker"][data-tl-key="moc_goc"]'))
          && !document.getElementById('collab-redo-btn')?.disabled
        )), 8000);
        await cdp.evaluate(() => {
          document.getElementById('timeline-add-marker-btn').click();
          const nameEl = document.getElementById('tl-crud-name');
          nameEl.value = 'moc_sau_m5_undo';
          nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('tl-crud-save-btn').click();
        });
        await waitUntil(async () => cdp.evaluate(() => document.getElementById('timeline-crud-popover').hidden), 8000);
        const afterM5Disk = await readTimingsJson(temp.timingsPath);
        assert.equal(
          Boolean(afterM5Disk.deletedMarkers?.includes('moc_goc')),
          false,
          'M5: saving right after #collab-undo-btn MUST NOT re-delete moc_goc from stale deletedMarkers',
        );
        assert.ok(afterM5Disk.markers.some((m) => m.name === 'moc_sau_m5_undo'));

        assertCleanPage(cdp, monitor, 'W11-M4 M5/L10/H1/H2');
      }, { width: 1440, height: 900 });
    } finally {
      await studio.close();
      await fs.rm(temp.sceneDir, { recursive: true, force: true });
    }
  });
});

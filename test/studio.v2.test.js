import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { startStudioServer } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { encodeWav } from '../src/audio/wav-encoder.js';
import { Timeline } from '../src/core/timeline.js';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1')), '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function waitUntil(fn, timeoutMs = 5000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (lastErr) throw lastErr;
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

function makeToneWavBuffer({ durationSec = 1.5, freq = 440, sampleRate = 24000 } = {}) {
  const n = Math.max(1, Math.round(durationSec * sampleRate));
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = 0.45 * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    left[i] = s;
    right[i] = s;
  }
  return encodeWav({ left, right, sampleRate }, { sampleRate, applyLimiter: false });
}

function makeChoreoStudioScene({
  id = 'studio-v2-choreo',
  durationInFrames = 180,
  voiceWavPath = null,
  silentOnly = false,
  includeViolationAtFrame90 = false,
} = {}) {
  const voiceBlock = voiceWavPath
    ? `timeline.addVoice({
    time: 0.2,
    audioPath: ${JSON.stringify(voiceWavPath)},
    durationSec: 1.8,
    beatId: 'beat_01',
    wordTimings: [
      { word: 'Đạo'.normalize('NFC'), start: 0.1, end: 0.35 },
      { word: 'hàm'.normalize('NFC'), start: 0.36, end: 0.7 },
      { word: 'tức'.normalize('NFC'), start: 0.8, end: 1.1 },
      { word: 'thời'.normalize('NFC'), start: 1.12, end: 1.5 },
    ],
  });`
    : `timeline.addVoice({
    time: 0.2,
    durationSec: 1.8,
    beatId: 'beat_01',
    wordTimings: [
      { word: 'Đạo'.normalize('NFC'), start: 0.1, end: 0.35 },
      { word: 'hàm'.normalize('NFC'), start: 0.36, end: 0.7 },
    ],
  });`;

  const sfxBlock = silentOnly ? '' : `timeline.sfx('chime', 0.25);`;

  const overlapNodeCode = includeViolationAtFrame90
    ? `
  const overlapBox = new HighlightBox({
    id: 'qa_overlap_box',
    x: 0,
    y: -140,
    width: 420,
    height: 120,
    color: PALETTE.accentCoral,
    opacity: 0,
  });
  stage.add(overlapBox);
  timeline.to(overlapBox, { opacity: 1 }, { at: 1.5, duration: 0.1, ease: 'linear' });`
    : '';

  return `import {
  PALETTE,
  TextNode,
  HighlightBox,
  TimelineRuler,
  all,
  chain,
  waitFor,
  waitUntil,
} from ${JSON.stringify(INDEX_URL)};

const id = ${JSON.stringify(id)};
const width = 1920;
const height = 1080;
const fps = 60;
const durationInFrames = ${durationInFrames};

async function setup(ctx) {
  const { stage, timeline } = ctx;
  timeline.loadBeats({
    chapters: [
      { id: 'ch_01', title: 'ĐẠO HÀM'.normalize('NFC'), startSec: 0 },
    ],
    beats: [
      { id: 'beat_01', chapter: 'ch_01', start: 0, end: 1.5, narration: 'Đạo hàm tức thời'.normalize('NFC') },
      { id: 'beat_02', chapter: 'ch_01', start: 1.5, end: 3.0, narration: 'Tiếp tuyến đồ thị'.normalize('NFC') },
    ],
  });

  ${voiceBlock}
  timeline.addMarker('hook_end', 0.6);
  timeline.addMarker('proof_start', 1.4);
  timeline.addMarker('locked_outro', 2.8, { locked: true });

  const title = new TextNode({
    id: 'v2_title',
    text: 'Đạo hàm tức thời'.normalize('NFC'),
    x: 0,
    y: -140,
    fontSize: 48,
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const sub = new TextNode({
    id: 'v2_sub',
    text: 'Tốc độ biến thiên'.normalize('NFC'),
    x: 0,
    y: 120,
    fontSize: 32,
    color: PALETTE.accentSlate,
    opacity: 0,
  });

  const ruler = new TimelineRuler({
    id: 'v2_ruler',
    timeline,
    durationSec: ${durationInFrames} / 60,
    chapters: timeline.chapters,
  });

  stage.add(title, sub);
  stage.addHud(ruler);

  timeline.choreograph(function* (c) {
    yield* c.to(title, { opacity: 1, y: -120 }, { duration: 0.4, ease: 'power3.out', label: 'title_in' });
    yield* waitUntil('hàm');
    yield* c.marker('word_ham');
    yield* all(
      c.to(sub, { opacity: 1 }, { duration: 0.4, ease: 'cubic-bezier(0.2, 0.8, 0.2, 1)', label: 'sub_in' }),
      chain(
        waitFor(0.2),
        c.to(title, { scaleX: 1.05 }, { duration: 0.3, ease: 'snappy', label: 'title_pulse' }),
      ),
    );
  });

  ${sfxBlock}
  ${overlapNodeCode}
}

export default { id, width, height, fps, durationInFrames, setup };
`;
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

describe('Browser Studio v2 HTTP APIs', () => {
  it('serves v2 UI modules, audio-peaks (audio vs silent 200 vs invalid 400), marker ripple, easing, and timings patch', async () => {
    await withTempDir('fm-studio-v2-api-', async (dir) => {
      const voWav = path.join(dir, 'vo_tone.wav');
      await fs.writeFile(voWav, makeToneWavBuffer({ durationSec: 1.5, freq: 330 }));

      const audioScenePath = path.join(dir, 'audio-scene.mjs');
      await fs.writeFile(audioScenePath, makeChoreoStudioScene({ voiceWavPath: voWav }), 'utf8');

      const silentScenePath = path.join(dir, 'silent-scene.mjs');
      await fs.writeFile(silentScenePath, makeChoreoStudioScene({ id: 'silent-v2', silentOnly: true }), 'utf8');

      // 1. Silent scene -> /api/audio-peaks returns 200 zeroed envelope
      const silentStudio = await startStudioServer(silentScenePath, { port: 0 });
      try {
        const rSilentPeaks = await fetch(`${silentStudio.url}/api/audio-peaks?buckets=128&mode=split`);
        assert.equal(rSilentPeaks.status, 200);
        const silentJson = await rSilentPeaks.json();
        assert.equal(silentJson.ok, true);
        assert.equal(silentJson.hasAudio, false);
        assert.equal(silentJson.buckets, 128);
        assert.equal(silentJson.min.length, 128);
        assert.equal(silentJson.max.length, 128);
        assert.equal(silentJson.rms.length, 128);
        assert.equal(silentJson.voiceRms.length, 128);
        assert.ok(silentJson.max.every((v) => v === 0));

        // Invalid query params -> 400
        assert.equal((await fetch(`${silentStudio.url}/api/audio-peaks?buckets=-5`)).status, 400);
        assert.equal((await fetch(`${silentStudio.url}/api/audio-peaks?buckets=abc`)).status, 400);
        assert.equal((await fetch(`${silentStudio.url}/api/audio-peaks?buckets=99999`)).status, 400);
        assert.equal((await fetch(`${silentStudio.url}/api/audio-peaks?mode=stereo`)).status, 400);
      } finally {
        await silentStudio.close();
      }

      // 2. Audio + choreography scene
      const studio = await startStudioServer(audioScenePath, { port: 0 });
      try {
        // Static v2 module routes + zero external URLs / Georgia
        for (const uiFile of ['/waveform.js', '/curve-editor.js', '/qa-overlay.js']) {
          const r = await fetch(`${studio.url}${uiFile}`);
          assert.equal(r.status, 200, `Expected 200 for ${uiFile}`);
          assert.match(r.headers.get('content-type') || '', /javascript/);
          const code = await r.text();
          assert.doesNotMatch(code, /https?:\/\//i, `${uiFile} must contain zero external URLs`);
          assert.doesNotMatch(code, /Georgia/i, `${uiFile} must never reference Georgia`);
        }

        // /api/scene exposes markers, wordTimings, tweens
        const rScene = await fetch(`${studio.url}/api/scene`);
        assert.equal(rScene.status, 200);
        const sceneJson = await rScene.json();
        assert.ok(Array.isArray(sceneJson.markers) && sceneJson.markers.length >= 3);
        assert.ok(Array.isArray(sceneJson.wordTimings) && sceneJson.wordTimings.length === 4);
        assert.equal(sceneJson.wordTimings[0].word, 'Đạo');
        assert.ok(Array.isArray(sceneJson.tweens) && sceneJson.tweens.length >= 3);

        // /api/audio-peaks returns non-empty peaks + voiceRms
        const rPeaks = await fetch(`${studio.url}/api/audio-peaks?buckets=240&mode=split`);
        assert.equal(rPeaks.status, 200);
        const peaksJson = await rPeaks.json();
        assert.equal(peaksJson.ok, true);
        assert.equal(peaksJson.hasAudio, true);
        assert.equal(peaksJson.buckets, 240);
        assert.ok(peaksJson.max.some((v) => v > 0.05), 'Expected non-zero audio peaks');
        assert.ok(peaksJson.voiceRms.some((v) => v > 0.05), 'Expected non-zero voiceRms peaks');

        // POST /api/timeline/markers (ripple: false)
        const rMarkerNoRipple = await fetch(`${studio.url}/api/timeline/markers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ markerName: 'hook_end', time: 0.75, ripple: false }),
        });
        assert.equal(rMarkerNoRipple.status, 200);
        const noRippleData = await rMarkerNoRipple.json();
        assert.equal(noRippleData.ok, true);
        const hookAfterNoRipple = noRippleData.markers.find((m) => m.name === 'hook_end');
        const proofAfterNoRipple = noRippleData.markers.find((m) => m.name === 'proof_start');
        assert.ok(Math.abs(hookAfterNoRipple.time - 0.75) < 1e-6);
        assert.ok(Math.abs(proofAfterNoRipple.time - 1.4) < 1e-6, 'Non-ripple move must not shift proof_start');

        // POST /api/timeline/markers (ripple: true -> shifts downstream markers & beats)
        const rMarkerRipple = await fetch(`${studio.url}/api/timeline/markers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ markerName: 'hook_end', time: 1.0, ripple: true }),
        });
        assert.equal(rMarkerRipple.status, 200);
        const rippleData = await rMarkerRipple.json();
        assert.equal(rippleData.ok, true);
        const hookAfterRipple = rippleData.markers.find((m) => m.name === 'hook_end');
        const proofAfterRipple = rippleData.markers.find((m) => m.name === 'proof_start');
        const beat2AfterRipple = rippleData.beats.find((b) => b.id === 'beat_02');
        assert.ok(Math.abs(hookAfterRipple.time - 1.0) < 1e-6);
        assert.ok(Math.abs(proofAfterRipple.time - 1.65) < 1e-6, `Expected proof_start shifted +0.25s to 1.65, got ${proofAfterRipple.time}`);
        assert.ok(Math.abs(beat2AfterRipple.start - 1.75) < 1e-6, `Expected beat_02 shifted +0.25s to 1.75, got ${beat2AfterRipple.start}`);

        // Invalid marker body -> 400
        const rBadMarker = await fetch(`${studio.url}/api/timeline/markers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ markerName: 'hook_end', time: -1 }),
        });
        assert.equal(rBadMarker.status, 400);

        // POST /api/timeline/easing (200, 400, 404)
        const firstTween = sceneJson.tweens[0];
        const rEaseOk = await fetch(`${studio.url}/api/timeline/easing`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            order: firstTween.order,
            choreoKey: firstTween.choreoKey,
            ease: 'cubic-bezier(0.16, 1, 0.3, 1)',
          }),
        });
        assert.equal(rEaseOk.status, 200);
        const easeOkData = await rEaseOk.json();
        assert.equal(easeOkData.ok, true);
        assert.equal(easeOkData.tween.easeSpec.kind, 'cubicBezier');
        assert.equal(easeOkData.tween.easeSpec.x1, 0.16);

        const rEaseSpring = await fetch(`${studio.url}/api/timeline/easing`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            order: firstTween.order,
            choreoKey: firstTween.choreoKey,
            ease: { kind: 'spring', stiffness: 320, damping: 18, mass: 1 },
          }),
        });
        assert.equal(rEaseSpring.status, 200);
        const easeSpringData = await rEaseSpring.json();
        assert.equal(easeSpringData.tween.easeSpec.kind, 'spring');
        assert.equal(easeSpringData.tween.easeSpec.stiffness, 320);

        const rEaseBad = await fetch(`${studio.url}/api/timeline/easing`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ order: firstTween.order, ease: 'not_a_real_preset' }),
        });
        assert.equal(rEaseBad.status, 400);

        const rEaseMissing = await fetch(`${studio.url}/api/timeline/easing`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ order: 99999, ease: 'linear' }),
        });
        assert.equal(rEaseMissing.status, 404);

        // GET /api/timeline/patch matches Timeline.loadTimings contract
        const rPatch = await fetch(`${studio.url}/api/timeline/patch`);
        assert.equal(rPatch.status, 200);
        const patchJson = await rPatch.json();
        assert.equal(patchJson.ok, true);
        assert.equal(patchJson.sceneId, 'studio-v2-choreo');
        const verifyTl = new Timeline({ fps: 60, duration: 3 });
        verifyTl.addMarker('hook_end', 0.6);
        verifyTl.loadTimings(patchJson.patch);
        assert.ok(Math.abs(verifyTl.getMarker('hook_end').time - 1.0) < 1e-6);
      } finally {
        await studio.close();
      }
    });
  });
});

describe('Browser Studio v2 in Headless Chrome CDP', () => {
  it('supports Waveform scrub, draggable markers + ripple, Curve Editor (Bezier + Spring), and Live QA Overlay with 0 errors/warnings at 1280x720 and 800x600', async () => {
    await withTempDir('fm-studio-v2-cdp-', async (dir) => {
      const voWav = path.join(dir, 'vo_cdp.wav');
      await fs.writeFile(voWav, makeToneWavBuffer({ durationSec: 2.0, freq: 380 }));

      const scenePath = path.join(dir, 'v2-scene.mjs');
      await fs.writeFile(
        scenePath,
        makeChoreoStudioScene({
          id: 'cdp-v2-scene',
          durationInFrames: 180,
          voiceWavPath: voWav,
          includeViolationAtFrame90: true,
        }),
        'utf8',
      );

      const studio = await startStudioServer(scenePath, { port: 0 });
      try {
        await withCdpBrowser(async (cdp) => {
          await cdp.send('Network.enable');
          const monitor = attachNetworkMonitor(cdp);
          await cdp.navigate(studio.url);

          // Wait until Studio v2 is ready
          const readyInfo = await cdp.evaluate(async () => {
            const deadline = Date.now() + 15000;
            while (document.documentElement.dataset.fmReady !== 'true' && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 25));
            }
            const wf = document.getElementById('waveform-canvas');
            const wfCtx = wf?.getContext('2d');
            const img = wfCtx ? wfCtx.getImageData(0, 0, wf.width, wf.height).data : [];
            let nonBgPixels = 0;
            for (let i = 0; i < img.length; i += 4) {
              if (img[i] !== 6 || img[i + 1] !== 6 || img[i + 2] !== 8) {
                nonBgPixels += 1;
              }
            }
            return {
              fmReady: document.documentElement.dataset.fmReady,
              wfWidth: wf?.width ?? 0,
              wfHeight: wf?.height ?? 0,
              nonBgPixels,
              markerCount: document.querySelectorAll('#waveform-marker-track [data-marker-name]').length,
              popoverHidden: document.getElementById('curve-editor-popover')?.hidden,
            };
          });
          assert.equal(readyInfo.fmReady, 'true');
          assert.ok(readyInfo.wfWidth > 0 && readyInfo.wfHeight > 0);
          assert.ok(readyInfo.nonBgPixels > 50, `Expected non-empty waveform canvas pixels, got ${readyInfo.nonBgPixels}`);
          assert.ok(readyInfo.markerCount >= 2, `Expected draggable marker pills, got ${readyInfo.markerCount}`);
          assert.equal(readyInfo.popoverHidden, true);

          // 1. Click/pointer scrub on #waveform-canvas updates #frame-scrubber
          const scrubAfter = await cdp.evaluate(() => {
            const wf = document.getElementById('waveform-canvas');
            const rect = wf.getBoundingClientRect();
            const targetX = rect.left + rect.width * 0.5;
            const targetY = rect.top + rect.height * 0.5;
            wf.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              pointerId: 1,
              clientX: targetX,
              clientY: targetY,
            }));
            window.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true,
              button: 0,
              pointerId: 1,
              clientX: targetX,
              clientY: targetY,
            }));
            return Number(document.getElementById('frame-scrubber').value);
          });
          assert.ok(scrubAfter >= 80 && scrubAfter <= 100, `Expected waveform mid-scrub near frame 90, got ${scrubAfter}`);

          // 1b. Dragging a locked marker pill must NOT mutate its time; it seeks instead
          const lockedAttempt = await cdp.evaluate(() => {
            const track = document.getElementById('waveform-marker-track');
            const lockedPill = track.querySelector('[data-marker-name="locked_outro"]');
            const tRect = track.getBoundingClientRect();
            const pRect = lockedPill.getBoundingClientRect();
            const startX = pRect.left + pRect.width * 0.5;
            const startY = pRect.top + pRect.height * 0.5;
            const endX = tRect.left + tRect.width * 0.1;

            lockedPill.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              pointerId: 11,
              clientX: startX,
              clientY: startY,
            }));
            window.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 11,
              clientX: endX,
              clientY: startY,
            }));
            window.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true,
              button: 0,
              pointerId: 11,
              clientX: endX,
              clientY: startY,
            }));
            return Number(document.getElementById('frame-scrubber').value);
          });
          assert.ok(lockedAttempt >= 160 && lockedAttempt <= 176, `Expected locked marker click to seek near frame 168, got ${lockedAttempt}`);
          const patchAfterLocked = await (await fetch(`${studio.url}/api/timeline/patch`)).json();
          const lockedMarkerAfter = patchAfterLocked.patch.markers.find((m) => m.name === 'locked_outro');
          assert.ok(Math.abs(lockedMarkerAfter.time - 2.8) < 1e-6, `Locked marker time must remain 2.8s, got ${lockedMarkerAfter.time}`);

          // 2. Toggle Ripple mode ON and drag marker pill [data-marker-name="hook_end"]
          await cdp.evaluate(async () => {
            document.getElementById('ripple-mode-btn').click();
            const track = document.getElementById('waveform-marker-track');
            const pill = track.querySelector('[data-marker-name="hook_end"]');
            const tRect = track.getBoundingClientRect();
            const pRect = pill.getBoundingClientRect();
            const startX = pRect.left + pRect.width * 0.5;
            const startY = pRect.top + pRect.height * 0.5;
            const endX = tRect.left + tRect.width * 0.35; // ~1.05s (up from 0.6s)

            pill.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              pointerId: 2,
              clientX: startX,
              clientY: startY,
            }));
            window.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 2,
              clientX: endX,
              clientY: startY,
            }));
            window.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true,
              button: 0,
              pointerId: 2,
              clientX: endX,
              clientY: startY,
            }));
          });

          const patchAfterDrag = await waitUntil(async () => {
            const res = await (await fetch(`${studio.url}/api/timeline/patch`)).json();
            const hm = res?.patch?.markers?.find((m) => m.name === 'hook_end');
            const pm = res?.patch?.markers?.find((m) => m.name === 'proof_start');
            return hm && hm.time > 0.9 && pm && pm.time > 1.7 ? res : null;
          });
          const draggedHook = patchAfterDrag.patch.markers.find((m) => m.name === 'hook_end');
          const shiftedProof = patchAfterDrag.patch.markers.find((m) => m.name === 'proof_start');
          assert.ok(draggedHook.time > 0.9 && draggedHook.time < 1.2, `Expected hook_end moved near 1.05s, got ${draggedHook.time}`);
          assert.ok(shiftedProof.time > 1.7, `Expected proof_start ripple-shifted past 1.7s, got ${shiftedProof.time}`);

          // 2b. Backward-then-forward ripple drag must return to baseline with zero cumulative drift & no durationOverride inflation
          const sceneAfterForward = await (await fetch(`${studio.url}/api/scene`)).json();
          const baseDurAfterForward = sceneAfterForward.durationSec;
          await cdp.evaluate(() => {
            const track = document.getElementById('waveform-marker-track');
            const pill = track.querySelector('[data-marker-name="hook_end"]');
            const tRect = track.getBoundingClientRect();
            const pRect = pill.getBoundingClientRect();
            const startX = pRect.left + pRect.width * 0.5;
            const startY = pRect.top + pRect.height * 0.5;
            const backX = tRect.left + tRect.width * 0.12;
            const targetRestoreX = tRect.left + tRect.width * (0.6 / 3.0);

            pill.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              pointerId: 3,
              clientX: startX,
              clientY: startY,
            }));
            // Drag left
            window.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 3,
              clientX: backX,
              clientY: startY,
            }));
            // Drag right back toward ~0.6s inside the same gesture (no cumulative drift)
            window.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 3,
              clientX: targetRestoreX,
              clientY: startY,
            }));
            window.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true,
              button: 0,
              pointerId: 3,
              clientX: targetRestoreX,
              clientY: startY,
            }));
          });
          const patchAfterBack = await waitUntil(async () => {
            const res = await (await fetch(`${studio.url}/api/timeline/patch`)).json();
            const hm = res?.patch?.markers?.find((m) => m.name === 'hook_end');
            return hm && hm.time < 0.85 ? res : null;
          });
          const sceneAfterBack = await (await fetch(`${studio.url}/api/scene`)).json();
          const restoredProof = patchAfterBack.patch.markers.find((m) => m.name === 'proof_start');
          assert.ok(restoredProof.time < 1.65, `Expected proof_start to ripple back earlier after backward drag, got ${restoredProof.time}`);
          assert.ok(sceneAfterBack.durationSec <= baseDurAfterForward + 1e-6, `Expected durationSec not inflated (${sceneAfterBack.durationSec} vs ${baseDurAfterForward})`);

          // 3. Open Curve Editor, test Cubic-Bezier & Spring updates + 800x600 fit
          await cdp.evaluate(() => document.getElementById('curve-editor-btn').click());
          const bezierCheck = await cdp.evaluate(() => {
            const pop = document.getElementById('curve-editor-popover');
            const bezTab = pop.querySelector('[data-curve-mode="cubicBezier"]');
            bezTab.click();
            const x1Input = document.getElementById('curve-x1');
            x1Input.value = '0.18';
            x1Input.dispatchEvent(new Event('input', { bubbles: true }));
            x1Input.dispatchEvent(new Event('change', { bubbles: true }));
            const bezSnippet = document.getElementById('curve-snippet')?.textContent || '';

            const springTab = pop.querySelector('[data-curve-mode="spring"]');
            springTab.click();
            const stiff = document.getElementById('curve-stiffness');
            stiff.value = '360';
            stiff.dispatchEvent(new Event('input', { bubbles: true }));
            stiff.dispatchEvent(new Event('change', { bubbles: true }));
            return {
              isOpen: !pop.hidden,
              bezSnippet,
              springSnippet: document.getElementById('curve-snippet')?.textContent || '',
              settleText: document.getElementById('curve-settle-badge')?.textContent || '',
            };
          });
          assert.equal(bezierCheck.isOpen, true);
          assert.match(bezierCheck.bezSnippet, /cubicBezier\(0\.18,/);
          assert.match(bezierCheck.springSnippet, /springEasing\(\{ stiffness: 360,/);
          assert.match(bezierCheck.settleText, /Settling:/);

          const patchAfterCurve = await waitUntil(async () => {
            const res = await (await fetch(`${studio.url}/api/timeline/patch`)).json();
            const tw = res?.patch?.tweens?.[0];
            return tw?.easeSpec?.kind === 'spring' && tw?.easeSpec?.stiffness === 360 ? res : null;
          });
          assert.equal(patchAfterCurve.patch.tweens[0].easeSpec.kind, 'spring');
          assert.equal(patchAfterCurve.patch.tweens[0].easeSpec.stiffness, 360);

          // Close curve editor before 800x600 layout check (and also verify open popover fits cleanly)
          await cdp.setViewport(800, 600);
          const narrowWithPopover = await waitUntil(async () => {
            return cdp.evaluate(() => {
              const popRect = document.getElementById('curve-editor-popover').getBoundingClientRect();
              if (popRect.right <= 800 && popRect.bottom <= 600) {
                return { right: popRect.right, bottom: popRect.bottom };
              }
              return null;
            });
          });
          assert.ok(narrowWithPopover.right <= 800, `Curve popover overflowed right at 800x600: ${narrowWithPopover.right}`);
          assert.ok(narrowWithPopover.bottom <= 600, `Curve popover overflowed bottom at 800x600: ${narrowWithPopover.bottom}`);

          await cdp.evaluate(() => document.getElementById('curve-close-btn').click());
          const narrowStage = await cdp.evaluate(() => {
            const c = document.getElementById('fm-stage').getBoundingClientRect();
            const r = document.getElementById('frame-scrubber').getBoundingClientRect();
            const wf = document.getElementById('waveform-canvas').getBoundingClientRect();
            return {
              cw: c.width,
              ch: c.height,
              cRight: c.right,
              rw: r.width,
              wfw: wf.width,
              wfh: wf.height,
              docScrollW: document.documentElement.scrollWidth,
            };
          });
          assert.ok(narrowStage.cw > 0 && narrowStage.ch > 0);
          assert.ok(narrowStage.cRight <= 801);
          assert.ok(narrowStage.rw > 0 && narrowStage.wfw > 0 && narrowStage.wfh > 0);
          assert.ok(narrowStage.docScrollW <= 801, `Horizontal scroll overflow at 800x600: ${narrowStage.docScrollW}`);

          // 4. Live VisualAuditor Overlay at 1280x720 (frame 0 PASS -> frame 150 FAIL overlap)
          await cdp.setViewport(1280, 720);
          await cdp.evaluate(() => {
            const s = document.getElementById('frame-scrubber');
            s.value = '0';
            s.dispatchEvent(new Event('input', { bubbles: true }));
            document.getElementById('qa-overlay-btn').click();
          });

          const qaFrame0 = await waitUntil(async () => {
            return cdp.evaluate(() => {
              const hidden = document.getElementById('qa-overlay').hidden;
              const summaryText = document.getElementById('qa-summary')?.innerText || '';
              if (!hidden && /Neg space:/.test(summaryText)) {
                return { overlayHidden: hidden, summaryText };
              }
              return null;
            });
          });
          assert.equal(qaFrame0.overlayHidden, false);
          assert.match(qaFrame0.summaryText, /PASS|FAIL/);
          assert.match(qaFrame0.summaryText, /Neg space:/);
          assert.match(qaFrame0.summaryText, /Accents:/);

          const qaFrame150 = await cdp.evaluate(() => {
            const s = document.getElementById('frame-scrubber');
            s.value = '150';
            s.dispatchEvent(new Event('input', { bubbles: true }));
            const ov = document.getElementById('qa-overlay');
            const ctx = ov.getContext('2d');
            const data = ctx.getImageData(0, 0, ov.width, ov.height).data;
            let painted = 0;
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 0) {
                painted += 1;
                if (painted > 50) break;
              }
            }
            return {
              summaryText: document.getElementById('qa-summary')?.innerText || '',
              painted,
            };
          });
          assert.match(qaFrame150.summaryText, /FAIL/);
          assert.match(qaFrame150.summaryText, /overlap/i);
          assert.ok(qaFrame150.painted > 50, 'Expected non-empty #qa-overlay drawings');

          assertCleanPage(cdp, monitor, 'Studio v2 CDP');
        }, { width: 1280, height: 720, workspacePrefix: 'fm-studio-v2-' });
      } finally {
        await studio.close();
      }
    });
  });
});

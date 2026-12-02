import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { startStudioServer, validateStudioScene } from '../src/studio/server.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';
import { encodeWav } from '../src/audio/wav-encoder.js';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1')), '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

async function assertPortClosed(port, host = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    sock.once('connect', () => {
      sock.destroy();
      reject(new Error(`Port ${host}:${port} remained open after validation failure`));
    });
    sock.once('error', () => resolve());
  });
}

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeRichSceneSource({
  id = 'studio-test-scene',
  durationInFrames = 120,
  extraAudioPath = null,
} = {}) {
  const tickPath = path.join(REPO_ROOT, 'assets', 'sfx', 'clock_tick.wav');
  const ambientPath = path.join(REPO_ROOT, 'assets', 'sfx', 'ambient_pad.mp3');
  return `import { PALETTE, TextNode, MathExpr, Axes, TimelineRuler } from ${JSON.stringify(INDEX_URL)};

const id = ${JSON.stringify(id)};
const width = 1920;
const height = 1080;
const fps = 60;
const durationInFrames = ${durationInFrames};

async function setup(ctx) {
  const { stage, camera, timeline, audio } = ctx;
  timeline.loadBeats({
    chapters: [
      { id: 'ch_01', title: 'NGHỊCH LÝ 0/0', startSec: 0 },
      { id: 'ch_02', title: 'CÁT TUYẾN HỘI TỤ', startSec: 1.0 },
    ],
    beats: [
      { id: 'beat_01', chapter: 'ch_01', start: 0, end: 1.0, narration: 'Khởi đầu giới hạn'.normalize('NFC') },
      { id: 'beat_02', chapter: 'ch_02', start: 1.0, end: 2.0, narration: 'Hội tụ tiếp tuyến'.normalize('NFC') },
    ],
  });

  const heading = new TextNode({
    id: 'heading',
    text: 'Đạo hàm & Tiếp tuyến'.normalize('NFC'),
    x: 0,
    y: -260,
    fontSize: 44,
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const eq = new MathExpr({
    id: 'equation',
    latex: "\\\\frac{df}{dx} = \\\\lim_{h \\\\to 0} \\\\frac{f(x+h)-f(x)}{h}",
    x: 0,
    y: -80,
    fontSize: 40,
    color: PALETTE.ink,
    opacity: 0,
  });

  const axes = new Axes({
    id: 'axes_main',
    x: 0,
    y: 170,
    width: 680,
    height: 260,
    xRange: [-2, 2, 1],
    yRange: [-1, 4, 1],
  });
  axes.plot((x) => x * x, { stroke: PALETTE.accentSlate, strokeWidth: 2.5 });

  const ruler = new TimelineRuler({
    id: 'studio_ruler',
    timeline,
    durationSec: ${durationInFrames} / 60,
    chapters: timeline.chapters,
  });

  stage.add(heading, eq, axes);
  stage.addHud(ruler);

  timeline.to(heading, { opacity: 1 }, { at: 0, duration: 0.4, ease: 'expo.out' });
  timeline.to(eq, { opacity: 1 }, { at: 0.3, duration: 0.5, ease: 'power3.inOut' });
  timeline.to(camera, { zoom: 1.15, x: 40 }, { at: 0.5, duration: 1.0, ease: 'power2.inOut' });

  timeline.sfx('chime', 0.2);
  timeline.sfx({ sampleId: ${JSON.stringify(tickPath)}, volume: 0.6 }, 0.5);
  ${extraAudioPath ? `audio?.addVoiceover?.({ time: 0.1, audioPath: ${JSON.stringify(extraAudioPath)}, durationSec: 0.3, volume: 0.8 });` : ''}
  audio?.addBgm?.({ time: 0, audioPath: ${JSON.stringify(ambientPath)}, volume: 0.12, duckTo: 0.28, loop: true });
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

describe('Studio HTTP Server & Pre-Bind Validation', () => {
  it('rejects missing file, syntax error, empty contract, and invalid port BEFORE binding port', async () => {
    await withTempDir('fm-studio-prebind-', async (dir) => {
      const missingPath = path.join(dir, 'does-not-exist.js');
      const portA = await getFreePort();
      await assert.rejects(() => validateStudioScene(missingPath), /not found|enoent/i);
      await assert.rejects(() => startStudioServer(missingPath, { port: portA }), /not found|enoent/i);
      await assertPortClosed(portA);

      const dirAsScene = path.join(dir, 'subdir');
      await fs.mkdir(dirAsScene);
      const portDir = await getFreePort();
      await assert.rejects(() => startStudioServer(dirAsScene, { port: portDir }), /not a file/i);
      await assertPortClosed(portDir);

      const badSyntax = path.join(dir, 'bad-syntax.js');
      await fs.writeFile(badSyntax, 'export const = broken;\n', 'utf8');
      const portB = await getFreePort();
      await assert.rejects(() => startStudioServer(badSyntax, { port: portB }), SyntaxError);
      await assertPortClosed(portB);

      const emptyContract = path.join(dir, 'empty.js');
      await fs.writeFile(emptyContract, 'export default {};\n', 'utf8');
      const portC = await getFreePort();
      await assert.rejects(() => startStudioServer(emptyContract, { port: portC }), /setup/i);
      await assertPortClosed(portC);

      const validScene = path.join(dir, 'valid.js');
      await fs.writeFile(validScene, makeRichSceneSource(), 'utf8');
      await assert.rejects(() => startStudioServer(validScene, { port: 70000 }), /port/i);
    });
  });

  it('serves static assets, blocks path traversal, rewrites scene ESM & audio, and supports Excalidraw import/export + reload', async () => {
    await withTempDir('fm-studio-routes-', async (dir) => {
      const sceneSubdir = path.join(dir, 'scene_pkg');
      const externalAudioDir = path.join(dir, 'external_vo');
      await fs.mkdir(sceneSubdir, { recursive: true });
      await fs.mkdir(externalAudioDir, { recursive: true });

      const customVo = path.join(externalAudioDir, 'custom_vo.wav');
      const silent = new Float32Array(4800);
      await fs.writeFile(customVo, encodeWav({ left: silent, right: silent, sampleRate: 48000 }, { sampleRate: 48000, applyLimiter: false }));

      const helperPath = path.join(sceneSubdir, 'helper.mjs');
      await fs.writeFile(helperPath, 'export const HELPER_LABEL = "Trợ giúp".normalize("NFC");\n', 'utf8');

      const scenePath = path.join(sceneSubdir, 'scene.mjs');
      const raw = makeRichSceneSource({ id: 'route-test', durationInFrames: 120, extraAudioPath: customVo })
        .replace('async function setup(ctx) {', 'import { HELPER_LABEL } from "./helper.mjs";\nasync function setup(ctx) {');
      await fs.writeFile(scenePath, raw, 'utf8');

      const studio = await startStudioServer(scenePath, { port: 0 });
      try {
        assert.match(studio.url, /^http:\/\/127\.0\.0\.1:\d+$/);

        const rRoot = await fetch(`${studio.url}/`);
        assert.equal(rRoot.status, 200);
        const html = await rRoot.text();
        assert.match(html, /#fm-stage|id="fm-stage"/);
        assert.doesNotMatch(html, /https?:\/\//i);
        assert.doesNotMatch(html, /Georgia/i);

        const rCss = await fetch(`${studio.url}/studio.css`);
        assert.equal(rCss.status, 200);
        const cssText = await rCss.text();
        assert.doesNotMatch(cssText, /Georgia/i);

        const rFav = await fetch(`${studio.url}/favicon.ico`);
        assert.equal(rFav.status, 204);

        const rFontCss = await fetch(`${studio.url}/assets/fonts/fonts.css`);
        assert.equal(rFontCss.status, 200);
        const rKatexCss = await fetch(`${studio.url}/assets/katex/katex.min.css`);
        assert.equal(rKatexCss.status, 200);
        const rWoff2 = await fetch(`${studio.url}/assets/katex/fonts/KaTeX_Main-Regular.woff2`);
        assert.equal(rWoff2.status, 200);
        assert.equal(rWoff2.headers.get('content-type'), 'font/woff2');

        const rWav = await fetch(`${studio.url}/assets/sfx/clock_tick.wav`);
        assert.equal(rWav.status, 200);
        assert.equal(rWav.headers.get('content-type'), 'audio/wav');

        const rSrc = await fetch(`${studio.url}/src/index.js`);
        assert.equal(rSrc.status, 200);
        assert.match(rSrc.headers.get('content-type') || '', /javascript/);

        // Path traversal & missing route protections
        const rMissing = await fetch(`${studio.url}/assets/fonts/nonexistent.woff2`);
        assert.equal(rMissing.status, 404);
        const rUnknown = await fetch(`${studio.url}/does-not-exist`);
        assert.equal(rUnknown.status, 404);
        const rTrav1 = await fetch(`${studio.url}/assets/%2e%2e/package.json`);
        assert.ok(rTrav1.status === 403 || rTrav1.status === 404);
        const rTrav2 = await fetch(`${studio.url}/src/%2e%2e/package.json`);
        assert.ok(rTrav2.status === 403 || rTrav2.status === 404);

        // Whitelisted local audio vs forbidden arbitrary path
        const rVo = await fetch(`${studio.url}/api/local-audio?path=${encodeURIComponent(customVo)}`);
        assert.equal(rVo.status, 200);
        const rForbiddenAudio = await fetch(`${studio.url}/api/local-audio?path=${encodeURIComponent(path.join(REPO_ROOT, 'package.json'))}`);
        assert.equal(rForbiddenAudio.status, 403);
        const rUnlistedAudio = await fetch(`${studio.url}/api/local-audio?path=${encodeURIComponent('C:\\Windows\\Media\\chimes.wav')}`);
        assert.equal(rUnlistedAudio.status, 403);

        // /api/scene-module rewrites
        const rMod = await fetch(`${studio.url}/api/scene-module`);
        assert.equal(rMod.status, 200);
        assert.equal(rMod.headers.get('cache-control'), 'no-store');
        const modText = await rMod.text();
        assert.match(modText, /"\/src\/index\.js"/);
        assert.match(modText, /"\/__scene_dir\/helper\.mjs"/);
        assert.match(modText, /"\/assets\/sfx\/clock_tick\.wav"/);
        assert.match(modText, /"\/assets\/sfx\/ambient_pad\.mp3"/);
        assert.match(modText, /\/api\/local-audio\?path=/);

        // /api/scene & /api/excalidraw/export
        const rScene = await fetch(`${studio.url}/api/scene`);
        assert.equal(rScene.status, 200);
        const sceneJson = await rScene.json();
        assert.equal(sceneJson.id, 'route-test');
        assert.equal(sceneJson.width, 1920);
        assert.equal(sceneJson.height, 1080);
        assert.equal(sceneJson.fps, 60);
        assert.equal(sceneJson.durationInFrames, 120);
        assert.equal(sceneJson.chapters.length, 2);
        assert.equal(sceneJson.beats.length, 2);

        const rExport = await fetch(`${studio.url}/api/excalidraw/export`);
        assert.equal(rExport.status, 200);
        const exported = await rExport.json();
        assert.equal(exported.type, 'excalidraw');
        assert.equal(exported.version, 2);

        // Malformed Excalidraw import -> 400/422, server stays alive
        const rBadJson = await fetch(`${studio.url}/api/excalidraw/import`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{broken json',
        });
        assert.equal(rBadJson.status, 400);

        const rBadSchema = await fetch(`${studio.url}/api/excalidraw/import`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'wrong', version: 2, elements: [] }),
        });
        assert.equal(rBadSchema.status, 422);

        // Valid Excalidraw import updates /api/scene & /api/excalidraw/export
        const importedBoard = {
          ...exported,
          elements: [
            ...exported.elements,
            {
              id: 'injected_node_box',
              type: 'rectangle',
              x: 660,
              y: 640,
              width: 600,
              height: 110,
              angle: 0,
              strokeColor: '#EAB308',
              backgroundColor: 'transparent',
              opacity: 100,
              isDeleted: false,
              customData: {
                fremion: {
                  nodeType: 'HighlightBox',
                  nodeId: 'injected_node_box',
                  enterAt: 0,
                  duration: 1.0,
                },
              },
            },
          ],
        };
        const rGoodImport = await fetch(`${studio.url}/api/excalidraw/import`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(importedBoard),
        });
        assert.equal(rGoodImport.status, 200);

        const rSceneAfter = await fetch(`${studio.url}/api/scene`);
        const sceneAfterText = await rSceneAfter.text();
        assert.ok(sceneAfterText.includes('injected_node_box'));

        const rExportAfter = await fetch(`${studio.url}/api/excalidraw/export`);
        const exportedAfter = await rExportAfter.json();
        assert.ok(exportedAfter.elements.some((e) => e.id === 'injected_node_box'));

        // reload() restores original file scene
        const reloaded = await studio.reload();
        assert.equal(reloaded.id, 'route-test');
      } finally {
        await studio.close();
      }
    });
  });
});

describe('Studio UI in Headless Chrome CDP', () => {
  it('renders Dual-Layer Stage, interactive controls, markers, inspector, and live SSE import with 0 errors/warnings at 1280x720 and 800x600', async () => {
    await withTempDir('fm-studio-cdp-', async (dir) => {
      const scenePath = path.join(dir, 'scene.mjs');
      await fs.writeFile(scenePath, makeRichSceneSource({ id: 'cdp-studio-scene', durationInFrames: 120 }), 'utf8');

      const studio = await startStudioServer(scenePath, { port: 0 });
      try {
        await withCdpBrowser(async (cdp) => {
          await cdp.send('Network.enable');
          const monitor = attachNetworkMonitor(cdp);
          await cdp.navigate(studio.url);

          const initInfo = await cdp.evaluate(async () => {
            const deadline = Date.now() + 15000;
            while (document.documentElement.dataset.fmReady !== 'true' && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 25));
            }
            await document.fonts.ready;
            const canvas = document.getElementById('fm-stage');
            const mathLayer = document.getElementById('fm-math-layer');
            const scrubber = document.querySelector('input[type="range"]');
            return {
              fmReady: document.documentElement.dataset.fmReady,
              hasCanvas: Boolean(canvas),
              width: canvas?.width,
              height: canvas?.height,
              hasMathLayer: Boolean(mathLayer),
              katexCount: document.querySelectorAll('#fm-math-layer .katex').length,
              beVietnam: document.fonts.check('16px "Be Vietnam Pro"', 'Đạo hàm'),
              katexFont: document.fonts.check('16px "KaTeX_Main"'),
              scrubberMin: scrubber?.min,
              scrubberMax: scrubber?.max,
              bodyText: (document.body.innerText || '').normalize('NFC'),
            };
          });

          assert.equal(initInfo.fmReady, 'true');

          assert.equal(initInfo.hasCanvas, true);
          assert.equal(initInfo.width, 1920);
          assert.equal(initInfo.height, 1080);
          assert.equal(initInfo.hasMathLayer, true);
          assert.ok(initInfo.katexCount >= 1);
          assert.equal(initInfo.beVietnam, true);
          assert.equal(initInfo.katexFont, true);
          assert.equal(initInfo.scrubberMin, '0');
          assert.equal(initInfo.scrubberMax, '119');
          assert.ok(initInfo.bodyText.includes('NGHỊCH LÝ 0/0'));
          assert.ok(initInfo.bodyText.includes('CÁT TUYẾN HỘI TỤ'));
          assert.ok(initInfo.bodyText.includes('beat_01'));
          assert.ok(initInfo.bodyText.includes('beat_02'));
          assert.equal(/\bNaN\b|\bInfinity\b|\bundefined\b/.test(initInfo.bodyText), false);

          // Scrubber seek + clamping + deterministic parity
          const seekTo = async (frame) => {
            await cdp.evaluate((f) => {
              const s = document.querySelector('input[type="range"]');
              s.value = String(f);
              s.dispatchEvent(new Event('input', { bubbles: true }));
              s.dispatchEvent(new Event('change', { bubbles: true }));
            }, frame);
            await new Promise((r) => setTimeout(r, 40));
          };

          await seekTo(0);
          const shot0 = await cdp.captureScreenshot();

          await seekTo(45);
          const transformA = await cdp.evaluate(() => document.querySelector('#fm-math-layer .fm-math-node')?.style.transform || '');
          assert.ok(transformA.includes('matrix('));
          const shot45A = await cdp.captureScreenshot();
          assert.notEqual(Buffer.compare(shot0, shot45A), 0);

          // Out-of-range clamping
          const clampInfo = await cdp.evaluate(() => {
            const s = document.querySelector('input[type="range"]');
            s.value = '-10';
            s.dispatchEvent(new Event('input', { bubbles: true }));
            const low = Number(s.value);
            s.value = '9999';
            s.dispatchEvent(new Event('input', { bubbles: true }));
            const high = Number(s.value);
            return { low, high };
          });
          assert.equal(clampInfo.low, 0);
          assert.equal(clampInfo.high, 119);

          // Play / Pause + Audio toggle + Safe Grid toggle
          await seekTo(10);
          const frameBeforePlay = await cdp.evaluate(() => Number(document.querySelector('input[type="range"]').value));
          assert.equal(frameBeforePlay, 10);

          const playState = await cdp.evaluate(async () => {
            const s = document.querySelector('input[type="range"]');
            const playBtn = document.getElementById('play-btn');
            playBtn.click();
            const deadline = Date.now() + 3000;
            while (
              Number(s.value) <= 10 &&
              playBtn.getAttribute('aria-pressed') === 'true' &&
              Date.now() < deadline
            ) {
              await new Promise((r) => setTimeout(r, 20));
            }
            if (playBtn.getAttribute('aria-pressed') === 'true') {
              playBtn.click();
            }
            return {
              framePaused: Number(s.value),
              ariaPressed: playBtn.getAttribute('aria-pressed'),
            };
          });
          assert.equal(playState.ariaPressed, 'false');
          const framePaused = playState.framePaused;
          assert.ok(framePaused > 10, `Expected play to advance frame beyond 10, got ${framePaused}`);
          await new Promise((r) => setTimeout(r, 150));
          const frameAfterPause = await cdp.evaluate(() => Number(document.querySelector('input[type="range"]').value));
          assert.equal(frameAfterPause, framePaused);

          // Wrap-to-0 immediate render when clicking Play from maxFrame (119)
          await seekTo(119);
          const wrapCheck = await cdp.evaluate(() => {
            const s = document.querySelector('input[type="range"]');
            const playBtn = document.getElementById('play-btn');
            const eqMetaBefore = document.querySelector('[data-node-id="equation"] .fm-bound-meta')?.textContent || '';
            const beforeFrame = Number(s.value);
            playBtn.click();
            const immediateFrame = Number(s.value);
            const immediateReadout = document.getElementById('frame-readout')?.textContent || '';
            const eqMetaImmediate = document.querySelector('[data-node-id="equation"] .fm-bound-meta')?.textContent || '';
            if (playBtn.getAttribute('aria-pressed') === 'true') {
              playBtn.click();
            }
            return {
              beforeFrame,
              eqMetaBefore,
              immediateFrame,
              immediateReadout,
              eqMetaImmediate,
              ariaPressedAfterPause: playBtn.getAttribute('aria-pressed'),
            };
          });
          assert.equal(wrapCheck.beforeFrame, 119);
          assert.match(wrapCheck.eqMetaBefore, /^op:1\b/);
          assert.equal(wrapCheck.immediateFrame, 0);
          assert.match(wrapCheck.immediateReadout, /^Frame 0 \/ 119\b/);
          assert.match(wrapCheck.eqMetaImmediate, /^op:0\b/);
          assert.equal(wrapCheck.ariaPressedAfterPause, 'false');

          // change-only seek pauses playback, and input+change at same frame renders only once
          const scrubberChangeCheck = await cdp.evaluate(() => {
            const s = document.querySelector('input[type="range"]');
            const playBtn = document.getElementById('play-btn');
            const readout = document.getElementById('frame-readout');

            // 1. input + change at frame 25 should trigger only 1 renderInspector update
            let renderCount = 0;
            const obs = new MutationObserver(() => {
              renderCount += 1;
            });
            obs.observe(readout, { childList: true, characterData: true, subtree: true });
            s.value = '25';
            s.dispatchEvent(new Event('input', { bubbles: true }));
            s.dispatchEvent(new Event('change', { bubbles: true }));
            const recordsAfterInputChange = obs.takeRecords().length;
            obs.disconnect();

            // 2. change-only while playing should pause and seek to frame 30
            playBtn.click();
            const playingBeforeChange = playBtn.getAttribute('aria-pressed');
            s.value = '30';
            s.dispatchEvent(new Event('change', { bubbles: true }));
            return {
              renderCount: renderCount + recordsAfterInputChange,
              frameAt25Or30: Number(s.value),
              playingBeforeChange,
              playingAfterChange: playBtn.getAttribute('aria-pressed'),
              readoutAfterChange: readout.textContent || '',
            };
          });
          assert.equal(scrubberChangeCheck.renderCount, 1);
          assert.equal(scrubberChangeCheck.playingBeforeChange, 'true');
          assert.equal(scrubberChangeCheck.playingAfterChange, 'false');
          assert.equal(scrubberChangeCheck.frameAt25Or30, 30);
          assert.match(scrubberChangeCheck.readoutAfterChange, /^Frame 30 \/ 119\b/);

          // Rapid click burst on play & audio button
          await cdp.evaluate(() => {
            const play = document.getElementById('play-btn');
            const audio = document.getElementById('audio-btn');
            for (let i = 0; i < 6; i++) play.click();
            audio.click();
            audio.click();
          });

          // Deterministic return to frame 45
          await seekTo(45);
          const transformB = await cdp.evaluate(() => document.querySelector('#fm-math-layer .fm-math-node')?.style.transform || '');
          const shot45B = await cdp.captureScreenshot();
          assert.equal(transformB, transformA);
          assert.equal(Buffer.compare(shot45A, shot45B), 0);

          // Safe-grid toggle changes visual stage
          await cdp.evaluate(() => document.getElementById('safe-grid-btn').click());
          const shotGrid = await cdp.captureScreenshot();
          assert.notEqual(Buffer.compare(shot45A, shotGrid), 0);
          await cdp.evaluate(() => document.getElementById('safe-grid-btn').click());

          // Click beat marker seeks cleanly
          await cdp.evaluate(() => document.querySelector('[data-beat-id="beat_02"]').click());
          const beatFrame = await cdp.evaluate(() => Number(document.querySelector('input[type="range"]').value));
          assert.equal(beatFrame, 60);

          // Live SSE update on external POST /api/excalidraw/import
          await seekTo(0);
          const beforeImportShot = await cdp.captureScreenshot();
          const exp = await (await fetch(`${studio.url}/api/excalidraw/export`)).json();
          const mutated = {
            ...exp,
            elements: [
              ...exp.elements,
              {
                id: 'sse_live_box',
                type: 'rectangle',
                x: 660,
                y: 640,
                width: 600,
                height: 110,
                angle: 0,
                strokeColor: '#EAB308',
                backgroundColor: 'transparent',
                opacity: 100,
                isDeleted: false,
                customData: {
                  fremion: {
                    nodeType: 'HighlightBox',
                    nodeId: 'sse_live_box',
                    enterAt: 0,
                    duration: 1.0,
                  },
                },
              },
            ],
          };
          const impRes = await fetch(`${studio.url}/api/excalidraw/import`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(mutated),
          });
          assert.equal(impRes.status, 200);
          const sseReady = await cdp.evaluate(async () => {
            const deadline = Date.now() + 8000;
            while (
              (document.documentElement.dataset.fmReady !== 'true' || !document.querySelector('[data-node-id="sse_live_box"]')) &&
              Date.now() < deadline
            ) {
              await new Promise((r) => setTimeout(r, 25));
            }
            return {
              fmReady: document.documentElement.dataset.fmReady,
              hasBox: Boolean(document.querySelector('[data-node-id="sse_live_box"]')),
            };
          });
          assert.equal(sseReady.fmReady, 'true');
          assert.equal(sseReady.hasBox, true);
          const afterImportShot = await cdp.captureScreenshot();
          assert.notEqual(Buffer.compare(beforeImportShot, afterImportShot), 0);

          // Responsive 800x600 viewport check
          await cdp.setViewport(800, 600);
          await new Promise((r) => setTimeout(r, 80));
          const narrowLayout = await cdp.evaluate(() => {
            const c = document.getElementById('fm-stage').getBoundingClientRect();
            const r = document.querySelector('input[type="range"]').getBoundingClientRect();
            const bodyText = document.body.innerText || '';
            return {
              cw: c.width,
              ch: c.height,
              cRight: c.right,
              rw: r.width,
              rh: r.height,
              hasNaN: /\bNaN\b|\bInfinity\b|\bundefined\b/.test(bodyText),
            };
          });
          assert.ok(narrowLayout.cw > 0 && narrowLayout.ch > 0);
          assert.ok(narrowLayout.cRight <= 801, `Stage overflowed 800x600: right=${narrowLayout.cRight}`);
          assert.ok(narrowLayout.rw > 0 && narrowLayout.rh > 0);
          assert.equal(narrowLayout.hasNaN, false);

          assertCleanPage(cdp, monitor, '1280x720 & 800x600 Studio UI');
        }, { width: 1280, height: 720, workspacePrefix: 'fm-studio-test-' });
      } finally {
        await studio.close();
      }
    });
  });

  it('handles 1-frame scene (durationInFrames: 1) cleanly without NaN/Infinity or console warnings', async () => {
    await withTempDir('fm-studio-1f-', async (dir) => {
      const scenePath = path.join(dir, 'one-frame.mjs');
      await fs.writeFile(scenePath, makeRichSceneSource({ id: 'one-frame-scene', durationInFrames: 1 }), 'utf8');

      const studio = await startStudioServer(scenePath, { port: 0 });
      try {
        await withCdpBrowser(async (cdp) => {
          await cdp.send('Network.enable');
          const monitor = attachNetworkMonitor(cdp);
          await cdp.navigate(studio.url);

          const info = await cdp.evaluate(async () => {
            const deadline = Date.now() + 15000;
            while (document.documentElement.dataset.fmReady !== 'true' && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 25));
            }
            const range = document.querySelector('input[type="range"]');
            const playBtn = document.getElementById('play-btn');
            playBtn.click();
            playBtn.click();
            const bodyText = document.body.innerText || '';
            const mathTransforms = Array.from(document.querySelectorAll('#fm-math-layer .fm-math-node')).map(
              (el) => el.style.transform || '',
            );
            return {
              fmReady: document.documentElement.dataset.fmReady,
              max: Number(range.max),
              value: Number(range.value),
              hasNaNText: /\bNaN\b|\bInfinity\b|\bundefined\b/.test(bodyText),
              hasNaNTransform: mathTransforms.some((t) => /NaN|Infinity/.test(t)),
            };
          });

          assert.equal(info.fmReady, 'true');

          assert.equal(info.max, 0);
          assert.equal(info.value, 0);
          assert.equal(info.hasNaNText, false);
          assert.equal(info.hasNaNTransform, false);
          assertCleanPage(cdp, monitor, '1-frame Studio UI');
        }, { width: 1280, height: 720, workspacePrefix: 'fm-studio-1f-' });
      } finally {
        await studio.close();
      }
    });
  });
});

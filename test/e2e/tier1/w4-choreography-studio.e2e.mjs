import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

function makeToneWavBuffer({ encodeWav, durationSec = 2.4, freq = 360, sampleRate = 48000 }) {
  const n = Math.max(1, Math.round(durationSec * sampleRate));
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = 0.42 * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    left[i] = s;
    right[i] = s;
  }
  return encodeWav({ left, right, sampleRate }, { sampleRate, applyLimiter: false });
}

async function pollUntil(fn, timeoutMs = 5000, intervalMs = 25) {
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
  throw new Error(`pollUntil timed out after ${timeoutMs}ms`);
}

export const tests = [
  {
    id: 't1-w4-choreography-studio',
    tier: 1,
    feature: 'W4-M4-choreography-studio',
    name: 'Voice-locked choreography DSL + Studio v2 ripple/curve/QA + MP4 & loadTimings round-trip',
    timeoutMs: 240_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const indexHref = srcUrl(ctx.repoRoot, 'src/index.js');
      const { encodeWav } = await import(srcUrl(ctx.repoRoot, 'src/audio/wav-encoder.js'));
      const { Timeline } = await import(indexHref);
      const { auditSceneGeometry } = await import(srcUrl(ctx.repoRoot, 'src/qa/visual-auditor.js'));

      const voPath = path.join(ctx.tempDir, 'vi-voice.wav');
      await fs.writeFile(voPath, makeToneWavBuffer({ encodeWav, durationSec: 2.2, freq: 340, sampleRate: 48000 }));

      const scenePath = path.join(ctx.tempDir, 'w4-choreo-e2e.scene.js');
      const sceneSource = `import {
  PALETTE,
  TextNode,
  MathExpr,
  HighlightBox,
  TimelineRuler,
  cubicBezier,
  springEasing,
  all,
  chain,
  sequence,
  waitFor,
  waitUntil,
} from ${JSON.stringify(indexHref)};

const id = 't1-w4-choreo-studio';
const width = 1920;
const height = 1080;
const fps = 60;
const durationInFrames = 180;

async function setup(ctx) {
  const { stage, timeline } = ctx;
  timeline.loadBeats({
    chapters: [
      { id: 'ch_hook', title: 'MỞ ĐẦU'.normalize('NFC'), startSec: 0 },
      { id: 'ch_proof', title: 'CHỨNG MINH'.normalize('NFC'), startSec: 1.4 },
    ],
    beats: [
      { id: 'beat_01', chapter: 'ch_hook', start: 0, end: 1.4, narration: 'Đạo hàm tức thời'.normalize('NFC') },
      { id: 'beat_02', chapter: 'ch_proof', start: 1.4, end: 2.8, narration: 'Hệ số góc tiếp tuyến'.normalize('NFC') },
    ],
  });

  timeline.addVoice({
    time: 0.15,
    audioPath: ${JSON.stringify(voPath)},
    durationSec: 2.2,
    beatId: 'beat_01',
    wordTimings: [
      { word: 'Đạo'.normalize('NFC'), start: 0.10, end: 0.30 },
      { word: 'hàm'.normalize('NFC'), start: 0.32, end: 0.65 },
      { word: 'tức'.normalize('NFC'), start: 0.72, end: 1.00 },
      { word: 'thời'.normalize('NFC'), start: 1.05, end: 1.45 },
    ],
  });

  timeline.addMarker('hook_end', 0.65);
  timeline.addMarker('proof_start', 1.40);
  timeline.addMarker('locked_end', 2.75, { locked: true });

  const heading = new TextNode({
    id: 'choreo_heading',
    text: 'Đạo hàm tức thời'.normalize('NFC'),
    x: 0,
    y: -220,
    fontSize: 56,
    color: PALETTE.inkPure,
    opacity: 0,
  });

  const formula = new MathExpr({
    id: 'choreo_formula',
    latex: 'f\\\\prime(x) = \\\\lim_{h \\\\to 0} \\\\frac{f(x+h)-f(x)}{h}',
    x: 0,
    y: 40,
    fontSize: 42,
    color: PALETTE.accentSlate,
    opacity: 0,
  });

  const frameBox = new HighlightBox({
    id: 'choreo_box',
    x: 0,
    y: 220,
    width: 460,
    height: 84,
    color: PALETTE.accentAmber,
    opacity: 0,
  });

  const ruler = new TimelineRuler({
    id: 'choreo_ruler',
    timeline,
    durationSec: 3.0,
    chapters: timeline.chapters,
  });

  stage.add(heading, formula, frameBox);
  stage.addHud(ruler);

  const springPop = springEasing({ stiffness: 280, damping: 22 });
  const curveOut = cubicBezier(0.22, 1, 0.36, 1);

  timeline.choreograph(function* (c) {
    yield* c.to(heading, { opacity: 1, y: -200 }, { duration: 0.35, ease: curveOut, label: 'heading_in' });
    yield* waitUntil('hàm');
    yield* all(
      c.to(formula, { opacity: 1 }, { duration: 0.45, ease: springPop, label: 'formula_in' }),
      chain(
        waitFor(0.15),
        sequence(
          0.12,
          c.to(frameBox, { opacity: 1 }, { duration: 0.3, ease: 'smooth', label: 'box_in' }),
          c.to(heading, { scaleX: 1.04 }, { duration: 0.25, ease: 'snappy', label: 'heading_pulse' }),
        ),
      ),
    );
  });

  timeline.sfx('chime', 0.2, { target: heading });
}

export default { id, width, height, fps, durationInFrames, setup };
`;
      await fs.writeFile(scenePath, sceneSource, 'utf8');

      // 1. Verify seek invariance (0 -> 150 -> 45 -> 150) & Pass-1 geometry audit directly
      const mod = await import(pathToFileURL(scenePath).href);
      const sceneDef = mod.default;
      const { Composition } = await import(indexHref);
      const cInst = new Composition({
        id: sceneDef.id,
        width: sceneDef.width,
        height: sceneDef.height,
        fps: sceneDef.fps,
        durationInFrames: sceneDef.durationInFrames,
        setup: sceneDef.setup,
      });
      const builtCtx = await cInst.setup();
      cInst.evaluate(0, builtCtx);
      cInst.evaluate(150, builtCtx);
      const snap150A = builtCtx.stage.root.children.map((n) => [n.id, n.x, n.y, n.scaleX, n.opacity]);
      cInst.evaluate(45, builtCtx);
      cInst.evaluate(150, builtCtx);
      const snap150B = builtCtx.stage.root.children.map((n) => [n.id, n.x, n.y, n.scaleX, n.opacity]);
      assert.deepEqual(snap150A, snap150B, 'Choreography timeline must be 100% seek-invariant across 0 -> 150 -> 45 -> 150');

      const geoAudit = auditSceneGeometry(builtCtx.stage, builtCtx.timeline, [0, 60, 120, 179]);
      assert.equal(geoAudit.passed, true, `Geometry audit failed: ${JSON.stringify(geoAudit.violations)}`);

      // 2. Render to MP4 & audit CLI end-to-end
      const outMp4 = path.join(ctx.tempDir, 'w4-choreo-e2e.mp4');
      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 240_000 });
      assert.equal(renderRes.code, 0, `fremion render failed:\n${renderRes.stderr}`);
      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        hasVideo: true,
        hasAudio: true,
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 3.0,
        maxAvSyncDeltaSec: 0.1,
      });

      const auditRes = await ctx.cli.runFremion(['audit', scenePath], { timeoutMs: 120_000 });
      assert.equal(auditRes.code, 0, `fremion audit failed:\n${auditRes.stderr}\n${auditRes.stdout}`);

      // 3. Browser Studio v2 interactive workflow + .timings.json round-trip
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.waitForSelector('#waveform-canvas');
          await page.waitForSelector('#waveform-marker-track [data-marker-name]');

          const initialWf = await page.evaluate(() => {
            const wf = document.getElementById('waveform-canvas');
            const ctx2d = wf.getContext('2d');
            const data = ctx2d.getImageData(0, 0, wf.width, wf.height).data;
            let lit = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] !== 6 || data[i + 1] !== 6 || data[i + 2] !== 8) {
                lit += 1;
                if (lit > 60) break;
              }
            }
            return { lit };
          });
          assert.ok(initialWf.lit > 50, 'Expected visible audio waveform peaks on Studio v2 strip');

          // Ripple drag hook_end -> proof_start shifts downstream
          await page.evaluate(() => {
            document.getElementById('ripple-mode-btn').click();
            const track = document.getElementById('waveform-marker-track');
            const pill = track.querySelector('[data-marker-name="hook_end"]');
            const tRect = track.getBoundingClientRect();
            const pRect = pill.getBoundingClientRect();
            const sx = pRect.left + pRect.width * 0.5;
            const sy = pRect.top + pRect.height * 0.5;
            const ex = tRect.left + tRect.width * 0.35;

            pill.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 4, clientX: sx, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 4, clientX: ex, clientY: sy }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 4, clientX: ex, clientY: sy }));
          });

          const patchAfterRipple = await pollUntil(async () => {
            const r = await fetch(`${studio.baseUrl}/api/timeline/patch`);
            const j = await r.json();
            const hm = j?.patch?.markers?.find((m) => m.name === 'hook_end');
            const pm = j?.patch?.markers?.find((m) => m.name === 'proof_start');
            return hm && hm.time > 0.9 && pm && pm.time > 1.65 ? j : null;
          });
          assert.ok(patchAfterRipple.patch.markers.find((m) => m.name === 'hook_end').time > 0.9);
          assert.ok(patchAfterRipple.patch.markers.find((m) => m.name === 'proof_start').time > 1.65);

          // Curve editor switch to spring
          await page.evaluate(() => {
            document.getElementById('curve-editor-btn').click();
            const pop = document.getElementById('curve-editor-popover');
            pop.querySelector('[data-curve-mode="spring"]').click();
            const stiff = document.getElementById('curve-stiffness');
            stiff.value = '340';
            stiff.dispatchEvent(new Event('input', { bubbles: true }));
            stiff.dispatchEvent(new Event('change', { bubbles: true }));
          });

          const patchAfterCurve = await pollUntil(async () => {
            const r = await fetch(`${studio.baseUrl}/api/timeline/patch`);
            const j = await r.json();
            const tw = j?.patch?.tweens?.[0];
            return tw?.easeSpec?.kind === 'spring' && tw?.easeSpec?.stiffness === 340 ? j : null;
          });

          // Save .timings.json and verify loadTimings() reload parity
          const timingsPath = path.join(ctx.tempDir, 'w4-choreo.timings.json');
          await fs.writeFile(timingsPath, JSON.stringify(patchAfterCurve.patch, null, 2), 'utf8');
          const loadedPatch = JSON.parse(await fs.readFile(timingsPath, 'utf8'));
          const reloadTl = new Timeline({ fps: 60, duration: 3.0 });
          reloadTl.addMarker('hook_end', 0.65);
          reloadTl.addMarker('proof_start', 1.40);
          reloadTl.loadTimings(loadedPatch);
          assert.ok(
            Math.abs(reloadTl.getMarker('proof_start').time - patchAfterRipple.patch.markers.find((m) => m.name === 'proof_start').time) < 1e-6,
            'loadTimings() must preserve Studio ripple-shifted marker time',
          );

          // Toggle Live QA Overlay & verify painted output
          await page.evaluate(() => {
            document.getElementById('curve-close-btn').click();
            document.getElementById('qa-overlay-btn').click();
          });
          const qaState = await pollUntil(async () => page.evaluate(() => {
            const ov = document.getElementById('qa-overlay');
            const summary = document.getElementById('qa-summary')?.innerText || '';
            if (!ov.hidden && /PASS|FAIL/.test(summary)) {
              return { hidden: ov.hidden, summary };
            }
            return null;
          }));
          assert.equal(qaState.hidden, false);
          assert.match(qaState.summary, /PASS/);

          ctx.assert.assertZeroConsoleErrors(page);
          assert.equal(page.consoleWarnings.length, 0, `Unexpected console warnings: ${JSON.stringify(page.consoleWarnings)}`);
        });
      } finally {
        await studio.stop();
      }
    },
  },
];

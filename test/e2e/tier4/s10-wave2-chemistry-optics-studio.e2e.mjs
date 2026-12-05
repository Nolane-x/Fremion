import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function seekStudioFrame(page, frame) {
  const result = await page.evaluate((targetFrame) => {
    const scrubber =
      document.querySelector('#frame-scrubber') ||
      document.querySelector('input[type="range"][aria-label*="frame" i]') ||
      document.querySelector('input[type="range"]');

    if (!scrubber) {
      return { ok: false, reason: 'Studio UI missing #frame-scrubber' };
    }

    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(scrubber, String(targetFrame));
    else scrubber.value = String(targetFrame);
    scrubber.dispatchEvent(new Event('input', { bubbles: true }));
    scrubber.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: Number(scrubber.value) };
  }, frame);

  assert.equal(result.ok, true, result.reason);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 140)))),
  );
  return result.value;
}

export const tests = [
  {
    id: 'T4-S10-wave2-chemistry-optics-studio',
    tier: 4,
    feature: 'W2-CHEM+W2-OPTICS+W2-ISO3D+R4-R5-GATES',
    name: 'Wave-2 Chemistry + Optics + Iso3D Studio Interactive Workflow (KaTeX, NFC, Excalidraw round-trip, OfflineMixer parity)',
    timeoutMs: 540_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const sdk = await import(sdkUrl);

      const scenePath = path.join(ctx.tempDir, 's10-wave2-studio-scene.mjs');
      const auditJsonPath = path.join(ctx.tempDir, 's10-audit.json');

      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  LAYOUT,
  TextNode,
  MathExpr,
  Molecule2D,
  WaveOptics,
  Iso3D,
} from ${JSON.stringify(sdkUrl)};

export const id = 't4-s10-wave2-chemistry-optics-studio';
export const width = LAYOUT.width;
export const height = LAYOUT.height;
export const fps = LAYOUT.fps;
export const durationInFrames = 150;

export async function setup({ stage, timeline, audio, renderGate }) {
  const title = new TextNode({
    id: 's10_title_vi',
    text: 'Phản ứng Hóa học & Giao thoa Sóng'.normalize('NFC'),
    x: 0,
    y: -380,
    fontSize: 38,
    fontWeight: 700,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
  });

  const mol = new Molecule2D({
    id: 's10_molecule',
    x: -460,
    y: -90,
    atoms: [
      { id: 'Nu', element: 'O', x: -115, y: 25, charge: -1, lonePairs: 2 },
      { id: 'C1', element: 'C', x: 0, y: 0 },
      { id: 'Br', element: 'Br', x: 115, y: 0, lonePairs: 3 },
    ],
    bonds: [{ from: 'C1', to: 'Br', type: 'single' }],
    electronArrows: [
      { from: { atomId: 'Nu' }, to: { atomId: 'C1' }, electrons: 2, curvature: 28, color: PALETTE.accentAmber },
    ],
    color: PALETTE.inkPure,
    bondColor: PALETTE.ink,
    chargeColor: PALETTE.accentAmber,
    arrowColor: PALETTE.accentAmber,
    drawProgress: 0,
    electronProgress: 0,
  });

  const optics = new WaveOptics({
    id: 's10_wave_optics',
    x: 340,
    y: -80,
    width: 560,
    height: 280,
    slitCount: 2,
    wavelength: 1.0,
    slitWidth: 0.45,
    slitSeparation: 2.2,
    screenDistance: 10,
    screenY: -4,
    envelopeColor: PALETTE.accentSlate,
    intensityColor: PALETTE.accentSlate,
    phasorSecondaryColor: PALETTE.accentSlate,
    phasorResultColor: PALETTE.accentAmber,
  });

  const conicTorque = new Iso3D({
    id: 's10_iso3d_conic',
    shape: 'doublecone',
    x: -440,
    y: 220,
    size: 165,
    conicPreset: 'ellipse',
    sliceColor: PALETTE.accentSlate,
    sliceCurveColor: PALETTE.accentSlate,
    strokeColor: PALETTE.ink,
    torqueSpec: {
      r: [1.1, 0.2, 0],
      F: [0, 0, 1.3],
      rColor: PALETTE.inkPure,
      fColor: PALETTE.accentSlate,
      tauColor: PALETTE.accentAmber,
    },
  });

  const formula = new MathExpr({
    id: 's10_katex_formula',
    latex: '\\\\Delta G^\\\\ddagger < 0,\\\\; I(\\\\theta) = I_0 \\\\cos^2(\\\\delta / 2)',
    displayMode: true,
    x: 340,
    y: 220,
    fontSize: 34,
    color: PALETTE.inkPure,
    renderGate,
  });

  stage.add(title, mol, optics, conicTorque, formula);

  mol.animateMechanism(timeline, { start: 0.05, bondDuration: 0.5, arrowDelay: 0.05, arrowDuration: 0.55 });
  optics.animateScreenScan(timeline, -4, 4, { at: 0.2, duration: 1.8, ease: 'power3.inOut' });
  timeline.to(conicTorque, { rotY: Math.PI * 0.45 }, { at: 0.1, duration: 2.0, ease: 'linear' });

  if (audio && typeof audio.addSfx === 'function') {
    audio.addSfx({ time: 0.25, preset: 'chime', volume: 0.6, seed: 101 });
    audio.addSfx({ time: 1.15, preset: 'tick', volume: 0.55, seed: 102 });
  }
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      // 1. CLI Visual Audit Gate
      const auditRes = await ctx.cli.runFremion(
        ['audit', scenePath, '--out', auditJsonPath],
        { timeoutMs: 120_000 },
      );
      assert.equal(auditRes.code, 0, `s10 audit failed:\n${auditRes.stderr}\n${auditRes.stdout}`);
      const auditReport = JSON.parse(await fs.readFile(auditJsonPath, 'utf8'));
      assert.equal(auditReport.passed, true, `s10 audit failed: ${JSON.stringify(auditReport.violations)}`);
      assert.ok(
        auditReport.metrics.minNegativeSpaceRatio >= 0.60,
        `Expected >= 60% negative space, got ${auditReport.metrics.minNegativeSpaceRatio}`,
      );
      assert.ok(
        auditReport.metrics.maxOverlapAreaPx <= 4,
        `Expected maxOverlapAreaPx <= 4, got ${auditReport.metrics.maxOverlapAreaPx}`,
      );

      // 2. OfflineMixer 48kHz Stereo Deterministic WAV Parity
      const mod = await import(pathToFileURL(scenePath).href);
      const sceneDef = { ...mod.default, ...mod };
      const comp = new sdk.Composition(sceneDef);
      const timeline = new sdk.Timeline({ fps: 60, seed: 1010, duration: 2.5 });
      const audioBridge = sdk.createTimelineAudioBridge(timeline);
      await comp.setup({}, { timeline, audio: audioBridge, readyOptions: { checkFonts: false, checkMedia: false } });
      const audioGraph = timeline.toAudioEventGraph();
      assert.equal(audioGraph.sampleRate, 48000);
      assert.equal(audioGraph.channels, 2);
      assert.ok(audioGraph.sfxEvents.length >= 2, `Expected >= 2 motion-coupled SFX cues, got ${audioGraph.sfxEvents.length}`);

      const mixer = new sdk.OfflineMixer({ baseDir: ctx.repoRoot });
      const mixA = await mixer.mix(audioGraph);
      const mixB = await mixer.mix(audioGraph);
      ctx.assert.assertBufferEqualDeterministic(mixA.wavBytes, mixB.wavBytes, 's10-OfflineMixer-WAV-parity');

      const parsedWav = ctx.mediaProbe.parseWavBuffer(mixA.wavBytes);
      ctx.assert.assertValidWav(parsedWav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        minDurationSec: 2.4,
        nonSilent: true,
        maxClippingCount: 0,
      });

      // 3. Browser Studio Interactive Preview, KaTeX DOM, Seeking & Excalidraw Export/Import Round-Trip
      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage', { visible: true, timeoutMs: 10_000 });
          await page.waitForSelector('#fm-math-layer .katex', { timeoutMs: 15_000 });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 20_000 });

          const studioInfo = await page.evaluate(async () => {
            await document.fonts.ready;
            const canvas = document.querySelector('#fm-stage');
            const mathLayer = document.querySelector('#fm-math-layer');
            const fontFamilies = [];
            const failedFonts = [];
            for (const f of document.fonts) {
              fontFamilies.push(String(f.family || ''));
              if (f.status === 'error') failedFonts.push(f.family);
            }
            return {
              canvasWidth: canvas?.width ?? 0,
              canvasHeight: canvas?.height ?? 0,
              katexCount: mathLayer?.querySelectorAll('.katex').length ?? 0,
              fontCount: document.fonts.size,
              hasGeorgia: fontFamilies.some((fam) => /georgia/i.test(fam)),
              failedFonts,
            };
          });

          assert.equal(studioInfo.canvasWidth, 1920, 'Expected Studio #fm-stage width 1920');
          assert.equal(studioInfo.canvasHeight, 1080, 'Expected Studio #fm-stage height 1080');
          assert.ok(studioInfo.katexCount >= 1, 'Expected KaTeX .katex DOM rendered inside #fm-math-layer');
          assert.ok(studioInfo.fontCount > 0, 'Expected bundled fonts loaded');
          assert.equal(studioInfo.hasGeorgia, false, 'Georgia font must NEVER be loaded');
          assert.equal(studioInfo.failedFonts.length, 0, `Failed fonts: ${studioInfo.failedFonts.join(', ')}`);

          // Play button check
          await page.click('#play-btn');
          await new Promise((r) => setTimeout(r, 250));
          await page.click('#play-btn');

          // Scrubber seeking & determinism check (0 vs 135 progression; 135 -> 0 -> 135 parity)
          await seekStudioFrame(page, 0);
          const shot0 = await page.screenshot();
          await seekStudioFrame(page, 135);
          const shot135A = await page.screenshot();
          await seekStudioFrame(page, 0);
          await seekStudioFrame(page, 135);
          const shot135B = await page.screenshot();

          assert.notEqual(
            Buffer.compare(shot0, shot135A),
            0,
            'Expected Studio seek from frame 0 to 135 to advance Wave 2 visuals',
          );
          ctx.assert.assertBufferEqualDeterministic(shot135A, shot135B, 's10-studio-seek-135-parity');

          // /api/excalidraw/export & POST /api/excalidraw/import round-trip
          const exportResp = await fetch(`${studio.baseUrl}/api/excalidraw/export?frame=90`);
          assert.equal(exportResp.status, 200, `Expected HTTP 200 from /api/excalidraw/export, got ${exportResp.status}`);
          const exportedBoard = await exportResp.json();
          assert.equal(exportedBoard.type, 'excalidraw');
          assert.equal(exportedBoard.version, 2);
          assert.ok(Array.isArray(exportedBoard.elements) && exportedBoard.elements.length >= 4);

          const titleEl = exportedBoard.elements.find((el) => el.id === 's10_title_vi' || el.type === 'text');
          assert.ok(titleEl, 'Expected text element in exported Excalidraw JSON');
          const editedTitle = 'Phản ứng & Giao thoa Quang học'.normalize('NFC');
          titleEl.text = editedTitle;
          titleEl.originalText = editedTitle;

          const importResp = await fetch(`${studio.baseUrl}/api/excalidraw/import`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(exportedBoard),
          });
          assert.equal(importResp.status, 200, `Expected HTTP 200 from /api/excalidraw/import, got ${importResp.status}`);
          const importPayload = await importResp.json();
          assert.equal(importPayload.ok, true, `Expected import { ok: true }, got ${JSON.stringify(importPayload)}`);

          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },
];

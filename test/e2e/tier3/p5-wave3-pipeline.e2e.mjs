import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

async function ensureEntrypointsExist(repoRoot) {
  await fs.access(path.join(repoRoot, 'bin', 'fremion.js'));
  await fs.access(path.join(repoRoot, 'src', 'index.js'));
}

async function discoverBundledAssets(repoRoot) {
  const mapsDir = path.join(repoRoot, 'assets', 'maps');
  const archivalDir = path.join(repoRoot, 'assets', 'archival');
  const mapEntries = await fs.readdir(mapsDir, { withFileTypes: true });
  const archivalEntries = await fs.readdir(archivalDir, { withFileTypes: true });
  const mapFiles = mapEntries
    .filter((e) => e.isFile() && /\.(geo)?json$|\.svg$/i.test(e.name))
    .map((e) => e.name)
    .sort();
  const archivalFiles = archivalEntries
    .filter((e) => e.isFile() && /\.(png|jpe?g|svg)$/i.test(e.name))
    .map((e) => e.name)
    .sort();

  assert.ok(mapFiles.length > 0, 'assets/maps/ must contain at least 1 bundled offline map file');
  assert.ok(archivalFiles.length > 0, 'assets/archival/ must contain at least 1 bundled offline archival file');

  const preferredMap = mapFiles.find((f) => /eurasia|silk/i.test(f)) ?? mapFiles[0];
  const preferredArchival = archivalFiles.find((f) => /portrait/i.test(f)) ?? archivalFiles[0];

  return {
    mapFile: preferredMap,
    mapUrl: pathToFileURL(path.join(mapsDir, preferredMap)).href,
    mapRelUrl: `/assets/maps/${preferredMap}`,
    archivalFile: preferredArchival,
    archivalUrl: pathToFileURL(path.join(archivalDir, preferredArchival)).href,
    archivalRelUrl: `/assets/archival/${preferredArchival}`,
  };
}

async function demuxMp4AudioToWav(ffmpegPath, mp4Path, wavOutPath) {
  await execFileAsync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp4Path, '-vn', '-acodec', 'pcm_s16le', '-ar', '48000', '-ac', '2', wavOutPath],
    { shell: false, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
  );
  return wavOutPath;
}

function computeWindowRms(wav, startSec, endSec) {
  const { samples, sampleRate, channels } = wav;
  const startFrame = Math.max(0, Math.floor(startSec * sampleRate));
  const endFrame = Math.min(Math.floor(samples.length / channels), Math.floor(endSec * sampleRate));
  let sumSq = 0;
  let count = 0;
  for (let f = startFrame; f < endFrame; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const s = samples[f * channels + ch];
      sumSq += s * s;
      count++;
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

async function seekStudioFrame(page, frame) {
  const result = await page.evaluate((targetFrame) => {
    const scrubber =
      document.querySelector('input[type="range"][aria-label*="frame" i]') ||
      document.querySelector('input[type="range"][data-testid*="scrubber" i]') ||
      document.querySelector('input[type="range"]') ||
      document.querySelector('[role="slider"]');

    if (!scrubber) {
      return { ok: false, reason: 'Studio UI missing frame scrubber control (input[type="range"] / [role="slider"])' };
    }

    if (scrubber.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(scrubber, String(targetFrame));
      else scrubber.value = String(targetFrame);
      scrubber.dispatchEvent(new Event('input', { bubbles: true }));
      scrubber.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      scrubber.setAttribute('aria-valuenow', String(targetFrame));
      scrubber.dispatchEvent(new Event('input', { bubbles: true }));
      scrubber.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { ok: true, value: scrubber.value ?? scrubber.getAttribute('aria-valuenow') };
  }, frame);

  if (!result.ok) {
    throw new Error(result.reason);
  }
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 120)))),
  );
}

function createMockAudioContext(sampleRate = 48000) {
  const scheduledStarts = [];
  const makeParam = (initial = 1) => ({
    value: initial,
    events: [],
    setValueAtTime(v, t) { this.events.push({ type: 'set', v, t }); },
    linearRampToValueAtTime(v, t) { this.events.push({ type: 'ramp', v, t }); },
    cancelScheduledValues(t) { this.events.push({ type: 'cancel', t }); },
  });
  return {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: { kind: 'destination' },
    scheduledStarts,
    resume: async () => {},
    close: async () => {},
    createGain: () => ({ gain: makeParam(1), connect() {}, disconnect() {} }),
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (ch) => data[ch],
        copyToChannel: (src, ch) => data[ch].set(src),
      };
    },
    createBufferSource() {
      const node = {
        buffer: null,
        loop: false,
        onended: null,
        connect() {},
        disconnect() {},
        start(when = 0, offset = 0) {
          scheduledStarts.push({ when, offset, duration: node.buffer?.duration ?? 0 });
        },
        stop() {},
      };
      return node;
    },
  };
}

export const tests = [
  {
    id: 'T3-P5-01',
    tier: 3,
    feature: 'W3-FIN+W3-HIST',
    name: 'DataSeries compounding + Table/MathExpr + offline GeoMap2D + ArchivalMedia + TimelineRuler pass audit and 1080p60 MP4 render',
    timeoutMs: 420_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const assets = await discoverBundledAssets(ctx.repoRoot);
      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p5-01-scene.mjs');
      const preJson = path.join(ctx.tempDir, 't3-p5-01-pre-audit.json');
      const outMp4 = path.join(ctx.tempDir, 't3-p5-01.mp4');
      const mp4Json = path.join(ctx.tempDir, 't3-p5-01-mp4-audit.json');

      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  DataSeries,
  GeoMap2D,
  ArchivalMedia,
  TimelineRuler,
} from ${JSON.stringify(sdkUrl)};

export const id = 't3-p5-01-fin-hist';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline, renderGate }) {
  const series = new DataSeries({
    id: 'fin_compounding_combo',
    mode: 'compounding',
    x: -390,
    y: -90,
    width: 480,
    height: 260,
    xRange: [0, 10, 2],
    yRange: [0, 260, 50],
    xLabel: 'Năm'.normalize('NFC'),
    yLabel: 'Vốn'.normalize('NFC'),
    drawProgress: 0,
    data: {
      principal: 100,
      rate: 0.08,
      years: 10,
      compoundingsPerPeriod: 4,
      showLinearBaseline: true,
    },
    curveColor: PALETTE.inkPure,
    secondaryColor: PALETTE.accentAmber,
    accentColor: PALETTE.accentAmber,
    bearColor: PALETTE.inkDim,
    negativeColor: PALETTE.inkDim,
    table: {
      headers: ['Kỳ hạn', 'Giá trị'],
      rows: [['5 năm', '148.6'], ['10 năm', '220.8']],
      position: 'bottom',
      gap: 28,
    },
    formula: {
      latex: 'A(t) = P(1+r/n)^{nt}',
      position: 'top-left',
      fontSize: 28,
      color: PALETTE.inkPure,
      renderGate,
    },
  });

  const map = new GeoMap2D({
    id: 'hist_map_combo',
    src: ${JSON.stringify(assets.mapUrl)},
    projection: 'equirectangular',
    x: 340,
    y: -150,
    width: 520,
    height: 250,
    landStroke: PALETTE.inkMuted,
    borderColor: PALETTE.inkMuted,
    strokeWidth: 1.6,
    routeColor: PALETTE.accentAmber,
    secondaryRouteColor: PALETTE.accentAmber,
    highlightStroke: PALETTE.accentAmber,
    routeProgress: 0,
    routes: [
      {
        id: 'maritime_trade',
        points: [{ lon: -10, lat: 36 }, { lon: 55, lat: 25 }, { lon: 108, lat: 16 }],
        color: PALETTE.accentAmber,
      },
    ],
    markers: [
      { id: 'hoi_an', lon: 108.33, lat: 15.88, label: 'Hội An'.normalize('NFC'), color: PALETTE.inkPure, radius: 5 },
    ],
    renderGate,
  });

  const plate = new ArchivalMedia({
    id: 'hist_plate_combo',
    src: ${JSON.stringify(assets.archivalUrl)},
    grayscale: true,
    vignette: true,
    x: 340,
    y: 150,
    width: 240,
    height: 180,
    renderGate,
  });

  const ruler = new TimelineRuler({
    id: 'p5_01_ruler',
    timeline,
    durationSec: 1.5,
    chapters: [
      { title: 'LÃI SUẤT KÉP', time: 0 },
      { title: 'GIAO THƯƠNG LỊCH SỬ', time: 0.75 },
    ],
  });

  stage.add(series, map, plate);
  stage.addHud(ruler);

  timeline.to(series, { drawProgress: 1 }, { at: 0, duration: 1.2, ease: 'power3.inOut' });
  map.animateRoute(timeline, 'maritime_trade', { at: 0, duration: 1.2, ease: 'power3.inOut' });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const preAudit = await ctx.cli.runFremion(['audit', scenePath, '--out', preJson], { timeoutMs: 90_000 });
      assert.equal(preAudit.code, 0, `pre-audit failed:\n${preAudit.stderr}\n${preAudit.stdout}`);
      const preReport = JSON.parse(await fs.readFile(preJson, 'utf8'));
      assert.equal(preReport.passed, true, `Expected pre-audit passed=true, got ${JSON.stringify(preReport.violations)}`);
      assert.ok(preReport.metrics.minNegativeSpaceRatio >= 0.60, `Expected >=60% negative space, got ${preReport.metrics.minNegativeSpaceRatio}`);
      assert.ok(preReport.metrics.maxOverlapAreaPx <= 4, `Expected maxOverlapAreaPx <= 4, got ${preReport.metrics.maxOverlapAreaPx}`);

      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { expectedDurationSec: 1.5, maxAvSyncDeltaSec: 0.1 });

      const mp4Audit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', mp4Json], { timeoutMs: 90_000 });
      assert.equal(mp4Audit.code, 0, `audit --mp4 failed:\n${mp4Audit.stderr}\n${mp4Audit.stdout}`);
      const mp4Report = JSON.parse(await fs.readFile(mp4Json, 'utf8'));
      assert.equal(mp4Report.passed, true, `Expected mp4-audit passed=true, got ${JSON.stringify(mp4Report.violations)}`);
      assert.ok(mp4Report.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${mp4Report.metrics.minContrast}`);

      const kfDir = path.join(ctx.tempDir, 'p5-01-kf');
      const keyframes = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [0, 45, 89] }, kfDir);
      assert.equal(keyframes.length, 3);
      for (const kf of keyframes) {
        ctx.assert.assertNoEdgeBleed(await ctx.mediaProbe.analyzePng(kf), 4);
      }
    },
  },

  {
    id: 'T3-P5-02',
    tier: 3,
    feature: 'W3-HIST+R4-R5-GATES',
    name: 'Studio offline /assets/maps/*.geojson serving, zero external network, zero Canvas2D taint, and scrubber seek parity',
    timeoutMs: 180_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const assets = await discoverBundledAssets(ctx.repoRoot);
      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p5-02-scene.mjs');

      await fs.writeFile(
        scenePath,
        `import { PALETTE, GeoMap2D, ArchivalMedia, TimelineRuler } from ${JSON.stringify(sdkUrl)};

export const id = 't3-p5-02-hist-studio-offline';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline, renderGate }) {
  const map = new GeoMap2D({
    id: 'studio_hist_map',
    src: ${JSON.stringify(assets.mapUrl)},
    projection: 'equirectangular',
    x: -220,
    y: -30,
    width: 720,
    height: 380,
    graticule: true,
    graticuleColor: PALETTE.inkFaint,
    landStroke: PALETTE.inkMuted,
    borderColor: PALETTE.inkMuted,
    highlightRegions: ['Eurasia', 'Asia', 'Europe'],
    routeProgress: 0,
    routes: [
      {
        id: 'silk_route',
        points: [{ lon: 12, lat: 42 }, { lon: 65, lat: 40 }, { lon: 108, lat: 34 }],
        color: PALETTE.accentAmber,
      },
    ],
    markers: [
      { id: 'thang_long', lon: 105.85, lat: 21.03, label: 'Thăng Long'.normalize('NFD'), color: PALETTE.inkPure, radius: 5 },
    ],
    renderGate,
  });

  const media = new ArchivalMedia({
    id: 'studio_hist_plate',
    src: ${JSON.stringify(assets.archivalUrl)},
    strictOffline: true,
    kenBurns: true,
    grayscale: true,
    vignette: true,
    x: 420,
    y: -30,
    width: 300,
    height: 280,
    renderGate,
  });

  const ruler = new TimelineRuler({
    id: 'studio_hist_ruler',
    timeline,
    durationSec: 1.5,
    chapters: [{ title: 'TƯ LIỆU NGOẠI TUYẾN', time: 0 }],
  });

  stage.add(map, media);
  stage.addHud(ruler);
  timeline.to(map, { routeProgress: 1 }, { at: 0, duration: 1.4, ease: 'linear' });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        const assetRes = await fetch(`${studio.baseUrl}${assets.mapRelUrl}`);
        assert.equal(assetRes.status, 200, `Expected HTTP 200 for ${assets.mapRelUrl}, got ${assetRes.status}`);
        const ct = assetRes.headers.get('content-type') || '';
        assert.match(ct, /geo\+json|json|svg/i, `Unexpected Content-Type "${ct}" for ${assets.mapRelUrl}`);
        const mapText = await assetRes.text();
        if (assets.mapFile.toLowerCase().endsWith('json')) {
          const parsed = JSON.parse(mapText);
          assert.ok(parsed && typeof parsed === 'object', 'Bundled GeoJSON must parse cleanly');
        }

        const session = await ctx.browser.launch();
        try {
          const { page } = session;
          const capturedUrls = [];
          const externalUrls = [];

          page.on('Network.requestWillBeSent', (params) => {
            const reqUrl = params?.request?.url;
            if (!reqUrl) return;
            capturedUrls.push(reqUrl);
            if (reqUrl.startsWith(studio.baseUrl) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
              return;
            }
            externalUrls.push(reqUrl);
          });

          await page.navigate(studio.baseUrl);
          await page.waitForSelector('#fm-stage', { visible: true });
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.evaluate(() => document.fonts.ready);

          assert.equal(
            externalUrls.length,
            0,
            `Expected zero external network requests in Studio offline mode, got: ${JSON.stringify(externalUrls)}`,
          );
          assert.ok(
            capturedUrls.some((u) => u.startsWith(`${studio.baseUrl}/assets/`)),
            'Expected Studio page to load /assets/* over local origin',
          );

          const dataUrlPrefix = await page.evaluate(() => {
            const c = document.getElementById('fm-stage');
            return c.toDataURL('image/png').slice(0, 22);
          });
          assert.equal(dataUrlPrefix, 'data:image/png;base64,', 'Canvas2D must remain untainted');

          await seekStudioFrame(page, 60);
          const shot60A = await page.screenshot();
          await seekStudioFrame(page, 0);
          await seekStudioFrame(page, 60);
          const shot60B = await page.screenshot();

          ctx.assert.assertBufferEqualDeterministic(shot60A, shot60B, 'T3-P5-02 Studio seek 60->0->60 parity');
          ctx.assert.assertZeroConsoleErrors(page);
        } finally {
          await session.close();
        }
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 'T3-P5-03',
    tier: 3,
    feature: 'W3-STORY+W3-FIN',
    name: 'StickCharacterRig pushes MathExpr & climbs Axes alongside DataSeries supply-demand shift under VisualAuditor & MP4 render',
    timeoutMs: 420_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const sdk = await import(sdkUrl);

      // Node-side contract check: joint positions finite + pushNode displaces MathExpr
      const comp = new sdk.Composition({ id: 't3-p5-03-node-check', durationInFrames: 90, fps: 60 });
      let rigNode;
      let exprNode;
      const evalCtx = await comp.setup(
        {},
        {
          setup({ stage, timeline }) {
            exprNode = new sdk.MathExpr({ id: 'node_eq', latex: 'P^* = Q^*', x: -320, y: -120, fontSize: 38, color: sdk.PALETTE.accentAmber });
            rigNode = new sdk.StickCharacterRig({ id: 'node_rig', x: -460, y: -120, height: 180 });
            stage.add(rigNode, exprNode);
            rigNode.pushNode(timeline, exprNode, 180, { at: 0, duration: 1.0 });
          },
        },
      );
      const startEqX = exprNode.x;
      comp.evaluate(60, evalCtx);
      assert.ok(exprNode.x > startEqX + 100, `Expected pushNode to displace MathExpr.x (${startEqX} -> ${exprNode.x})`);
      for (const [k, pt] of Object.entries(rigNode.getJointPositions())) {
        assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y), `Non-finite joint ${k}: ${JSON.stringify(pt)}`);
      }

      const scenePath = path.join(ctx.tempDir, 't3-p5-03-scene.mjs');
      const auditJson = path.join(ctx.tempDir, 't3-p5-03-audit.json');
      const outMp4 = path.join(ctx.tempDir, 't3-p5-03.mp4');
      const mp4AuditJson = path.join(ctx.tempDir, 't3-p5-03-mp4-audit.json');

      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  Axes,
  MathExpr,
  DataSeries,
  StickCharacterRig,
  squashStretch,
} from ${JSON.stringify(sdkUrl)};

export const id = 't3-p5-03-story-fin';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline }) {
  const pushEq = new MathExpr({
    id: 'pushed_eq',
    latex: 'P_s(Q) = P_d(Q)',
    x: -360,
    y: -250,
    fontSize: 38,
    color: PALETTE.accentAmber,
  });

  const pusher = new StickCharacterRig({
    id: 'pusher_rig',
    x: -540,
    y: -250,
    height: 150,
    stroke: PALETTE.inkPure,
    meta: { allowOverlap: true },
  });

  const climbAxes = new Axes({
    id: 'story_axes',
    x: -420,
    y: 120,
    width: 420,
    height: 240,
    xRange: [0, 4, 1],
    yRange: [0, 8, 2],
  });
  climbAxes.plot((x) => 0.5 * x * x, { stroke: PALETTE.inkMuted, strokeWidth: 3 });

  const startPt = climbAxes.c2p(2, 0.5);
  const climber = new StickCharacterRig({
    id: 'climber_rig',
    x: climbAxes.x + startPt.x,
    y: climbAxes.y + startPt.y - 75,
    height: 140,
    stroke: PALETTE.inkPure,
    meta: { allowOverlap: true },
  });

  const market = new DataSeries({
    id: 'fin_eq_combo',
    mode: 'supply-demand',
    x: 340,
    y: 10,
    width: 560,
    height: 360,
    xRange: [0, 10, 2],
    yRange: [0, 14, 2],
    xLabel: 'Q',
    yLabel: 'P',
    drawProgress: 1,
    shiftProgress: 0,
    data: {
      supply: [{ x: 1, y: 1 }, { x: 9, y: 9 }],
      demand: [{ x: 1, y: 9 }, { x: 9, y: 1 }],
      shiftedDemand: [{ x: 1, y: 12 }, { x: 9, y: 4 }],
      showEquilibrium: true,
    },
    curveColor: PALETTE.inkPure,
    secondaryColor: PALETTE.accentAmber,
    negativeColor: PALETTE.accentCoral,
  });

  stage.add(pushEq, pusher, climbAxes, climber, market);

  pusher.pushNode(timeline, pushEq, 180, { at: 0, duration: 1.0, ease: 'power3.inOut' });
  squashStretch(pusher, 1.15, { at: 0.1, duration: 0.4, timeline, anchor: 'bottom' });
  climber.climbAxes(timeline, climbAxes, 2, 0.5, 6.5, { at: 0, duration: 1.3 });
  timeline.to(market, { shiftProgress: 1 }, { at: 0, duration: 1.3, ease: 'power3.inOut' });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const preAudit = await ctx.cli.runFremion(['audit', scenePath, '--out', auditJson], { timeoutMs: 90_000 });
      assert.equal(preAudit.code, 0, `audit failed:\n${preAudit.stderr}\n${preAudit.stdout}`);
      const report = JSON.parse(await fs.readFile(auditJson, 'utf8'));
      assert.equal(report.passed, true, `Expected VisualAuditor passed=true, got ${JSON.stringify(report.violations)}`);
      assert.equal(
        report.violations.filter((v) => v.rule === 'overlap' && v.severity === 'error').length,
        0,
        'Expected 0 spurious joint/sibling overlap errors',
      );

      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { expectedDurationSec: 1.5, maxAvSyncDeltaSec: 0.1 });

      const mp4Audit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', mp4AuditJson], { timeoutMs: 90_000 });
      assert.equal(mp4Audit.code, 0, `audit --mp4 failed:\n${mp4Audit.stderr}\n${mp4Audit.stdout}`);

      const kfDir = path.join(ctx.tempDir, 'p5-03-kf');
      const [kf15, kf75] = await ctx.mediaProbe.extractKeyframes(outMp4, { frames: [15, 75] }, kfDir);
      const [buf15, buf75] = await Promise.all([fs.readFile(kf15), fs.readFile(kf75)]);
      assert.notEqual(Buffer.compare(buf15, buf75), 0, 'Expected motion visible between frame 15 and frame 75');
      ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(buf75), 4);
    },
  },

  {
    id: 'T3-P5-04',
    tier: 3,
    feature: 'W3-CS+W3-STORY',
    name: 'SystemArchitecture (tape + packets) + StickCharacterRig (jumpTo + followThrough) atomic Excalidraw round-trip & thumbnail seek parity',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const sdk = await import(sdkUrl);

      const comp = new sdk.Composition({ id: 't3-p5-04-excalidraw', durationInFrames: 90, fps: 60 });
      const compCtx = await comp.setup(
        {},
        {
          setup({ stage, timeline }) {
            const tape = new sdk.SystemArchitecture({
              id: 'cs_tape_rt',
              mode: 'tape',
              x: -360,
              y: -150,
              width: 480,
              height: 160,
              cells: ['0', '1', '1', '0', '_'],
              headIndex: 1,
              headColor: sdk.PALETTE.accentAmber,
            });
            const net = new sdk.SystemArchitecture({
              id: 'cs_net_rt',
              mode: 'architecture',
              x: 360,
              y: -150,
              width: 480,
              height: 200,
              nodes: [
                { id: 'n0', label: 'Queue', x: -130, y: 0 },
                { id: 'n1', label: 'Worker', x: 130, y: 0 },
              ],
              edges: [{ id: 'e0', from: 'n0', to: 'n1', curvature: -24, color: sdk.PALETTE.accentSlate }],
              packets: [{ id: 'pkt0', edgeId: 'e0', tStart: 0, duration: 1.4, color: sdk.PALETTE.accentAmber }],
            });
            const actor = new sdk.StickCharacterRig({
              id: 'story_actor_rt',
              x: -180,
              y: 160,
              height: 160,
              stroke: sdk.PALETTE.inkPure,
            });
            stage.add(tape, net, actor);
            actor.jumpTo(timeline, { x: 180, y: 160 }, { at: 0, duration: 1.2, arcHeight: 70 });
          },
        },
      );
      comp.evaluate(30, compCtx);

      const exported = sdk.sceneToExcalidraw(compCtx.stage, compCtx.timeline, { frame: 30, includeMeta: true });
      const spec = sdk.excalidrawToSceneSpec(exported);
      const generatedCode = sdk.generateSceneModule(spec);
      assert.equal(
        (generatedCode.match(/new SystemArchitecture\s*\(/g) || []).length,
        2,
        'Excalidraw round-trip must export 2 atomic SystemArchitecture nodes without duplicating cells/axes',
      );
      assert.equal(
        (generatedCode.match(/new StickCharacterRig\s*\(/g) || []).length,
        1,
        'Excalidraw round-trip must export 1 atomic StickCharacterRig without duplicating 15 child joints',
      );

      const scenePath = path.join(ctx.tempDir, 't3-p5-04-scene.mjs');
      const auditJson = path.join(ctx.tempDir, 't3-p5-04-audit.json');
      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  SystemArchitecture,
  StickCharacterRig,
  TimelineRuler,
  VectorPath,
  followThrough,
} from ${JSON.stringify(sdkUrl)};

export const id = 't3-p5-04-cs-story';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup({ stage, timeline }) {
  const tape = new SystemArchitecture({
    id: 'p5_tape',
    mode: 'tape',
    x: -360,
    y: -150,
    width: 480,
    height: 160,
    cells: ['0', '1', '1', '0', '_'],
    headIndex: 0,
    headColor: PALETTE.accentAmber,
  });

  const arch = new SystemArchitecture({
    id: 'p5_arch',
    mode: 'architecture',
    x: 340,
    y: -150,
    width: 520,
    height: 200,
    nodes: [
      { id: 'in', label: 'Input', x: -150, y: 0 },
      { id: 'cpu', label: 'CPU', x: 150, y: 0 },
    ],
    edges: [{ id: 'e_in', from: 'in', to: 'cpu', curvature: -30, color: PALETTE.accentSlate }],
    packets: [{ id: 'p_in', edgeId: 'e_in', tStart: 0, duration: 1.4, color: PALETTE.accentAmber }],
    drawProgress: 0,
  });

  const actor = new StickCharacterRig({
    id: 'p5_actor',
    x: -220,
    y: 160,
    height: 160,
    stroke: PALETTE.inkPure,
  });
  const orb = VectorPath.circle(10, {
    id: 'p5_orb',
    x: -270,
    y: 120,
    fill: PALETTE.accentAmber,
    meta: { allowOverlap: true },
  });

  const ruler = new TimelineRuler({
    id: 'p5_04_ruler',
    timeline,
    durationSec: 1.5,
    chapters: [{ title: 'BĂNG TURING & NHÂN VẬT', time: 0 }],
  });

  stage.add(tape, arch, actor, orb);
  stage.addHud(ruler);

  timeline.to(tape, { headIndex: 3 }, { at: 0, duration: 1.2, ease: 'linear' });
  timeline.to(arch, { drawProgress: 1 }, { at: 0, duration: 1.0, ease: 'linear' });
  actor.walkCycle(0.4);
  actor.jumpTo(timeline, { x: 220, y: 160 }, { at: 0.1, duration: 1.1, arcHeight: 70 });
  followThrough(orb, actor, { at: 0.1, duration: 1.2, timeline, lagFrames: 5, offsetX: -65, offsetY: -40 });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--out', auditJson], { timeoutMs: 90_000 });
      assert.equal(auditRes.code, 0, `audit failed:\n${auditRes.stderr}\n${auditRes.stdout}`);
      const auditReport = JSON.parse(await fs.readFile(auditJson, 'utf8'));
      assert.equal(auditReport.passed, true, `Expected audit pass, got ${JSON.stringify(auditReport.violations)}`);

      const frames = [0, 80, 20, 80];
      const shots = [];
      for (let i = 0; i < frames.length; i++) {
        const outPng = path.join(ctx.tempDir, `p5-04-${i}-f${frames[i]}.png`);
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(frames[i]), '--out', outPng], { timeoutMs: 90_000 });
        assert.equal(res.code, 0, `thumbnail ${frames[i]} failed:\n${res.stderr}`);
        shots.push(await fs.readFile(outPng));
      }

      ctx.assert.assertBufferEqualDeterministic(shots[1], shots[3], 'T3-P5-04 seek 0->80->20->80 parity');
      assert.notEqual(Buffer.compare(shots[2], shots[3]), 0, 'Expected frame 20 and frame 80 renders to differ');
      ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(shots[3]), 4);
    },
  },

  {
    id: 'T3-P5-05',
    tier: 3,
    feature: 'W3-CS+W3-FIN+R4-R5-GATES',
    name: 'Big-O overflow safety + DataSeries candlestick/Table + FileAudio/MockSilent VoiceoverAdapter + BGM sidechain ducking + WebAudioPlayer parity',
    timeoutMs: 420_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const {
        Timeline,
        FileAudioVoiceAdapter,
        MockSilentVoiceAdapter,
        WebAudioPlayer,
        assertVoiceoverResult,
      } = await import(sdkUrl);

      // Verify FileAudioVoiceAdapter on real temp WAV
      const voWav = await ctx.fixtures.writeTempWav(ctx.tempDir, { fileName: 'p5-file-vo.wav', durationSec: 0.4, frequency: 440 });
      const fileVo = new FileAudioVoiceAdapter({ manifest: { p5_beat: { audioPath: voWav } } });
      const fileVoRes = await fileVo.synthesize({
        beatId: 'p5_beat',
        text: 'Kiểm thử giọng đọc',
        language: 'vi',
        outputDir: path.join(ctx.tempDir, 'p5-file-vo-out'),
      });
      assertVoiceoverResult(fileVoRes);

      const steadyBgmPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'p5-steady-bgm.wav',
        durationSec: 3.0,
        frequency: 220,
        amplitude: 0.4,
      });
      const voOutDir = path.join(ctx.tempDir, 'p5-05-vo');

      const scenePath = path.join(ctx.tempDir, 't3-p5-05-scene.mjs');
      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  SystemArchitecture,
  DataSeries,
  MockSilentVoiceAdapter,
} from ${JSON.stringify(sdkUrl)};

export const id = 't3-p5-05-cs-fin-audio';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 150;

export async function setup({ stage, timeline, audio }) {
  const bigO = new SystemArchitecture({
    id: 'p5_bigo',
    mode: 'big-o',
    x: -360,
    y: -20,
    width: 520,
    height: 320,
    xRange: [0, 16, 4],
    yRange: [0, 100, 25],
    curves: ['O(1)', 'O(log n)', 'O(n log n)', 'O(2^n)', 'O(n!)'],
    highlightCurve: 'O(2^n)',
    activeColor: PALETTE.accentAmber,
    pulseColor: PALETTE.accentAmber,
    secondaryColor: PALETTE.inkMuted,
    drawProgress: 0,
  });

  const ohlc = new DataSeries({
    id: 'p5_ohlc',
    mode: 'candlestick',
    x: 340,
    y: -60,
    width: 500,
    height: 240,
    drawProgress: 0,
    data: [
      { x: 0, label: 'Q1', open: 100, high: 114, low: 96, close: 112 },
      { x: 1, label: 'Q2', open: 112, high: 116, low: 101, close: 103 },
      { x: 2, label: 'Q3', open: 103, high: 124, low: 100, close: 122 },
    ],
    bullColor: PALETTE.accentAmber,
    bearColor: PALETTE.accentCoral,
    secondaryColor: PALETTE.accentAmber,
    negativeColor: PALETTE.accentCoral,
    accentColor: PALETTE.accentAmber,
    table: {
      headers: ['Quý', 'Đóng cửa'],
      rows: [['Q1', '112'], ['Q2', '103'], ['Q3', '122']],
      position: 'bottom',
      gap: 24,
    },
  });

  stage.add(bigO, ohlc);

  bigO.attachSfxCues(timeline, { at: 0, duration: 1.0, ease: 'power3.inOut' });
  ohlc.attachSfxCues(timeline, { at: 0.2, duration: 1.0, ease: 'power3.inOut' });
  timeline.to(bigO, { drawProgress: 1 }, { at: 0, duration: 1.0, ease: 'power3.inOut' });
  timeline.to(ohlc, { drawProgress: 1 }, { at: 0.2, duration: 1.0, ease: 'power3.inOut' });

  const voAdapter = new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });
  const voRes = await voAdapter.synthesize({
    text: 'Một hai ba bốn',
    language: 'vi',
    outputDir: ${JSON.stringify(voOutDir)},
  });

  const voiceTrack = { time: 0.85, adapterResult: voRes, durationSec: 1.0, volume: 1.0 };
  const bgmTrack = {
    time: 0,
    audioPath: ${JSON.stringify(steadyBgmPath)},
    volume: 0.5,
    duckTo: 0.25,
    loop: true,
    fadeIn: 0.05,
    fadeOut: 0.05,
  };

  if (audio && typeof audio.addBgm === 'function') {
    audio.addVoiceover?.(voiceTrack);
    audio.addBgm(bgmTrack);
  } else {
    timeline.addVoice(voiceTrack);
    timeline.addBgm(bgmTrack);
  }
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      // Verify WebAudioPlayer schedules the scene's AudioEventGraph cleanly
      const sceneMod = await import(pathToFileURL(scenePath).href);
      const { Composition } = await import(sdkUrl);
      const comp = new Composition(sceneMod.default);
      const compCtx = await comp.setup();
      const mockCtx = createMockAudioContext(48000);
      const player = new WebAudioPlayer({ audioContext: mockCtx, lookaheadSec: 2.0 });
      await player.prepareGraph(compCtx.timeline.toAudioEventGraph());
      player.play(0);
      assert.ok(mockCtx.scheduledStarts.length >= 2, 'WebAudioPlayer must schedule SFX + voice/BGM from AudioEventGraph');
      player.dispose();

      const auditJson = path.join(ctx.tempDir, 't3-p5-05-audit.json');
      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--out', auditJson], { timeoutMs: 90_000 });
      assert.equal(auditRes.code, 0, `audit failed:\n${auditRes.stderr}\n${auditRes.stdout}`);
      const auditRep = JSON.parse(await fs.readFile(auditJson, 'utf8'));
      assert.equal(auditRep.passed, true, `Expected audit pass, got ${JSON.stringify(auditRep.violations)}`);

      const outMp4 = path.join(ctx.tempDir, 't3-p5-05.mp4');
      const renderRes = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(renderRes.code, 0, `render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, { expectedDurationSec: 2.5, maxAvSyncDeltaSec: 0.1 });

      const demuxWav = path.join(ctx.tempDir, 't3-p5-05-demux.wav');
      await demuxMp4AudioToWav(ctx.toolchain.ffmpeg.path, outMp4, demuxWav);
      const wav = await ctx.mediaProbe.parseWav(demuxWav);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxClippingCount: 0,
        maxPeak: 0.985,
      });

      const duckedRms = computeWindowRms(wav, 1.0, 1.7);
      const unduckedRms = computeWindowRms(wav, 2.1, 2.4);
      assert.ok(unduckedRms > 0.02, `Expected audible unducked BGM RMS, got ${unduckedRms}`);
      assert.ok(
        duckedRms < 0.55 * unduckedRms,
        `Expected sidechain ducking in [1.0s, 1.7s]: ducked=${duckedRms.toFixed(4)} vs unducked=${unduckedRms.toFixed(4)}`,
      );
    },
  },

  {
    id: 'T3-P5-06',
    tier: 3,
    feature: 'W3-HIST+W3-CS+W3-STORY+R4-R5-GATES',
    name: 'Full Wave 3 integration (GeoMap2D + FSM + StickCharacterRig + TimelineRuler NFC) passes VisualAuditor and dual-render MP4 determinism',
    timeoutMs: 480_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const assets = await discoverBundledAssets(ctx.repoRoot);
      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't3-p5-06-scene.mjs');
      const auditJson = path.join(ctx.tempDir, 't3-p5-06-audit.json');
      const outA = path.join(ctx.tempDir, 't3-p5-06-a.mp4');
      const outB = path.join(ctx.tempDir, 't3-p5-06-b.mp4');
      const mp4AuditJson = path.join(ctx.tempDir, 't3-p5-06-mp4-audit.json');

      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  GeoMap2D,
  SystemArchitecture,
  StickCharacterRig,
  TimelineRuler,
} from ${JSON.stringify(sdkUrl)};

export const id = 't3-p5-06-wave3-full';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;

export async function setup({ stage, timeline, renderGate }) {
  const map = new GeoMap2D({
    id: 'full_map',
    src: ${JSON.stringify(assets.mapUrl)},
    projection: 'equirectangular',
    x: -380,
    y: -40,
    width: 500,
    height: 280,
    landStroke: PALETTE.inkMuted,
    borderColor: PALETTE.inkMuted,
    routeColor: PALETTE.accentAmber,
    routeProgress: 0,
    routes: [{ id: 'silk', points: [{ lon: 20, lat: 38 }, { lon: 108, lat: 34 }], color: PALETTE.accentAmber }],
    renderGate,
  });

  const fsm = new SystemArchitecture({
    id: 'full_fsm',
    mode: 'fsm',
    x: 220,
    y: -40,
    width: 440,
    height: 240,
    edgeColor: PALETTE.inkMuted,
    activeColor: PALETTE.accentAmber,
    nodes: [
      { id: 'q0', label: 'Khởi đầu'.normalize('NFC'), x: -130, y: 0, shape: 'circle', initial: true },
      { id: 'q1', label: 'Đích'.normalize('NFC'), x: 110, y: 0, shape: 'circle', accepting: true },
    ],
    edges: [
      { id: 'e01', from: 'q0', to: 'q1', label: 'chuyển', color: PALETTE.accentAmber },
      { id: 'e11', from: 'q1', to: 'q1', label: 'lặp', color: PALETTE.accentSlate },
    ],
  });

  const rig = new StickCharacterRig({
    id: 'full_rig',
    x: 640,
    y: 20,
    height: 170,
    pose: 'point',
    stroke: PALETTE.inkPure,
    accentColor: PALETTE.accentSlate,
    showAccentBand: true,
  });

  const ruler = new TimelineRuler({
    id: 'full_ruler',
    timeline,
    durationSec: 1.0,
    chapters: [
      { title: 'CON ĐƯỜNG TƠ LỤA', time: 0 },
      { title: 'TRẠNG THÁI HỮU HẠN', time: 0.5 },
    ],
  });

  stage.add(map, fsm, rig);
  stage.addHud(ruler);

  timeline.to(map, { routeProgress: 1 }, { at: 0, duration: 0.85, ease: 'power3.inOut' });
  timeline.sfx('chime', 0.5);
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const preAudit = await ctx.cli.runFremion(['audit', scenePath, '--out', auditJson], { timeoutMs: 90_000 });
      assert.equal(preAudit.code, 0, `audit failed:\n${preAudit.stderr}\n${preAudit.stdout}`);
      const auditReport = JSON.parse(await fs.readFile(auditJson, 'utf8'));
      assert.equal(auditReport.passed, true, `Expected audit pass, got ${JSON.stringify(auditReport.violations)}`);
      assert.ok(auditReport.metrics.minNegativeSpaceRatio >= 0.60, `Expected >=60% negative space, got ${auditReport.metrics.minNegativeSpaceRatio}`);

      const resA = await ctx.cli.runFremion(['render', scenePath, '--out', outA], { timeoutMs: 300_000 });
      assert.equal(resA.code, 0, `render A failed:\n${resA.stderr}\n${resA.stdout}`);
      const resB = await ctx.cli.runFremion(['render', scenePath, '--out', outB], { timeoutMs: 300_000 });
      assert.equal(resB.code, 0, `render B failed:\n${resB.stderr}\n${resB.stdout}`);

      const [probeA, probeB] = await Promise.all([
        ctx.mediaProbe.probeMp4(outA),
        ctx.mediaProbe.probeMp4(outB),
      ]);
      ctx.assert.assertValidMp4(probeA, { expectedDurationSec: 1.0, maxAvSyncDeltaSec: 0.1 });
      ctx.assert.assertValidMp4(probeB, { expectedDurationSec: 1.0, maxAvSyncDeltaSec: 0.1 });

      const mp4Audit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outA, '--out', mp4AuditJson], { timeoutMs: 90_000 });
      assert.equal(mp4Audit.code, 0, `audit --mp4 failed:\n${mp4Audit.stderr}\n${mp4Audit.stdout}`);

      const [kfA] = await ctx.mediaProbe.extractKeyframes(outA, { frames: [30] }, path.join(ctx.tempDir, 'p5-06-kfA'));
      const [kfB] = await ctx.mediaProbe.extractKeyframes(outB, { frames: [30] }, path.join(ctx.tempDir, 'p5-06-kfB'));
      const [bufA, bufB] = await Promise.all([fs.readFile(kfA), fs.readFile(kfB)]);
      ctx.assert.assertBufferEqualDeterministic(bufA, bufB, 'T3-P5-06 dual-render parity');
      ctx.assert.assertNoEdgeBleed(ctx.mediaProbe.analyzePngBuffer(bufA), 4);
    },
  },
];

/**
 * W5-M5 Track 5C End-to-End Integration Test Suite
 *
 * Verifies opaque-box CLI & HeadlessRenderer contracts from ADR-019:
 * 1. `computeSceneCacheKey` ('w5-m5') invalidation on `.layout.json` / `.timings.json` edits + sidecar validation
 * 2. `fremion audit <scene> --full --out <json>` passing on a multi-domain W5 scene (Visual, Audio, Sim, Asset)
 * 3. `fremion audit <scene> --full` catching injected faults across all 4 domains cleanly (exit 1 + JSON report)
 * 4. Studio v3 CSRF + sidecar round-trip -> `fremion render --timings <path> --mastering` -> pixel & audio verification -> `fremion audit --full --mp4`
 * 5. Zero-leak guarantee in `finally`: `ORPHAN_PROCS: 0` & `NEW_TEMP_DIRS: 0`
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parsePngBuffer, runVisualAudit } from '../src/qa/visual-auditor.js';
import { discoverFfmpegBinary, probeMedia } from '../src/render/ffmpeg-muxer.js';
import {
  computeSceneCacheKey,
  resolveSceneSidecars,
} from '../src/render/headless-renderer.js';
import { startStudioServer } from '../src/studio/server.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const FREMION_BIN = path.join(REPO_ROOT, 'bin', 'fremion.js');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function runCli(args, { cwd = REPO_ROOT, env = process.env, timeoutMs = 240_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [FREMION_BIN, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (process.platform === 'win32' && child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5000,
          });
        } catch {
          // ignore
        }
      } else {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      reject(new Error(`CLI timed out after ${timeoutMs}ms: ${JSON.stringify(args)}\n${stderr}`));
    }, timeoutMs);

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function countOrphanProcessesForMarker(marker) {
  if (!marker) return 0;
  if (process.platform === 'win32') {
    try {
      const ps = [
        '$m = $env:_FM_MARKER',
        '@(Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\' OR Name=\'ffmpeg.exe\' OR Name=\'ffprobe.exe\'" -Property ProcessId,CommandLine -ErrorAction SilentlyContinue |',
        '  Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($m, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count',
      ].join('\n');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { env: { ...process.env, _FM_MARKER: marker }, windowsHide: true, timeout: 15_000 },
      );
      const count = Number.parseInt(String(stdout).trim(), 10);
      return Number.isFinite(count) ? count : 0;
    } catch {
      return 0;
    }
  }
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid,args'], { timeout: 10_000 });
    return String(stdout)
      .split(/\r?\n/)
      .filter((line) => line.includes(marker) && /(?:chrome|chromium|msedge|ffmpeg|ffprobe)/i.test(line))
      .length;
  } catch {
    return 0;
  }
}

async function extractFramePng(mp4Path, frameIndex, outPngPath) {
  const ffmpegPath = await discoverFfmpegBinary();
  await execFileAsync(
    ffmpegPath,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `select='eq(n\\,${frameIndex})'`,
      '-frames:v',
      '1',
      outPngPath,
    ],
    { windowsHide: true, timeout: 30_000 },
  );
  return parsePngBuffer(await fs.readFile(outPngPath));
}

function sampleRegionMeanRgb(parsedPng, cx, cy, halfW = 30, halfH = 30) {
  const { width, height, rgbaBuffer } = parsedPng;
  const x0 = Math.max(0, Math.floor(cx - halfW));
  const x1 = Math.min(width - 1, Math.ceil(cx + halfW));
  const y0 = Math.max(0, Math.floor(cy - halfH));
  const y1 = Math.min(height - 1, Math.ceil(cy + halfH));
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * width + x) * 4;
      sumR += rgbaBuffer[idx];
      sumG += rgbaBuffer[idx + 1];
      sumB += rgbaBuffer[idx + 2];
      count += 1;
    }
  }
  return count > 0
    ? { r: sumR / count, g: sumG / count, b: sumB / count }
    : { r: 0, g: 0, b: 0 };
}

function buildMultiDomainW5Scene({
  id = 'w5m5-multi-domain',
  durationInFrames = 60,
  fault = null,
} = {}) {
  const titleText = 'Đạo hàm & Không gian Pha'.normalize('NFC');
  const bannedFont = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);
  const titleFont = fault === 'asset-font' ? JSON.stringify(`"${bannedFont}", serif`) : "'sans'";
  const titleY = fault === 'visual-overlap' ? 0 : -340;
  const simBadInject = fault === 'sim-nan'
    ? `if (phys.trace && phys.trace.data.length > 5) { phys.trace.data[4] = Number.NaN; }`
    : '';
  const assetBadNode = fault === 'asset-remote'
    ? `const remoteLeak = new Node({ id: 'remote_leak', opacity: 0, visible: false }); remoteLeak.src = 'https://cdn.example.com/bad.png'; stage.add(remoteLeak);`
    : '';
  const audioBlock = fault === 'audio-silent'
    ? ''
    : fault === 'audio-vo-overlap'
      ? `timeline.loadBeats([
    { id: 'b1', start: 0, end: 0.4, text: 'Một'.normalize('NFC') },
    { id: 'b2', start: 0.4, end: 1.0, text: 'Hai'.normalize('NFC') },
  ]);
  timeline.addVoice({ beatId: 'b1', time: 0.0, durationSec: 0.75, volume: 0.8 });
  timeline.addVoice({ beatId: 'b2', time: 0.45, durationSec: 0.5, volume: 0.8 });
  timeline.addAmbientScore({ preset: 'minimal-clarity', seed: 9, durationSec: ${durationInFrames / 60} }, { at: 0, volume: 0.25 });`
      : `timeline.addAmbientScore({ preset: 'minimal-clarity', seed: 9, durationSec: ${durationInFrames / 60} }, { at: 0, volume: 0.25 });
  timeline.sfx({ preset: 'chime', volume: 0.5, seed: 7 }, 0.05);`;

  return `import {
  PALETTE,
  Node,
  Group,
  TextNode,
  MathExpr,
  VectorPath,
  EditorialCallout,
  SvgIcon,
  TimelineRuler,
  PhysicsWorld2D,
  AgentSim2D,
  SpatialWorld,
  CameraJourney,
} from ${JSON.stringify(INDEX_URL)};

export const id = ${JSON.stringify(id)};
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = ${durationInFrames};

export async function setup(ctx) {
  const { stage, camera, timeline, assets, renderGate } = ctx;

  timeline.addMarker('cue_focus', 0.35);

  const world = new SpatialWorld({ id: 'w5m5_world', layout: 'horizontal-strip' });
  world.autoPlaceZones([
    { id: 'zone_01', label: 'PHA I'.normalize('NFC'), x: 0, y: 0, accentColor: PALETTE.accentAmber },
  ]);

  const journey = new CameraJourney({ dwellDriftAmp: 0 });
  journey.addWaypoint({
    id: 'wp_01',
    zoneId: 'zone_01',
    at: 0,
    flightDuration: 0,
    dwellDuration: ${durationInFrames / 60},
    x: 0,
    y: 0,
    zoom: 1.0,
    driftAmp: 0,
  });
  journey.schedule(timeline, camera);
  stage.meta = stage.meta || {};
  stage.meta.fremionSpatialWorld = world.toJSON();
  stage.meta.fremionSpatialWorld.waypoints = journey.waypoints.map((w) => ({ ...w }));
  stage.meta.cameraJourney = journey;

  const heading = new TextNode({
    id: 'w5_heading',
    text: ${JSON.stringify(titleText)},
    x: 0,
    y: ${titleY},
    fontSize: 44,
    fontFamily: ${titleFont},
    color: PALETTE.inkPure,
    opacity: 1,
    renderGate,
  });

  const eq = new MathExpr({
    id: 'w5_math',
    latex: "f'(x) = \\\\lim_{h \\\\to 0} \\\\frac{f(x+h)-f(x)}{h}",
    x: -360,
    y: -150,
    fontSize: 38,
    color: PALETTE.inkPure,
    opacity: 1,
    renderGate,
  });

  const callout = new EditorialCallout({
    id: 'w5_callout',
    kicker: 'ĐỊNH LÝ'.normalize('NFC'),
    title: 'Độ dốc tức thời'.normalize('NFC'),
    body: 'Hệ bảo toàn năng lượng và động lượng.'.normalize('NFC'),
    x: -360,
    y: 110,
    width: 440,
  });

  const icon = new SvgIcon({
    id: 'w5_icon',
    icon: 'book-open',
    registry: assets,
    x: 360,
    y: -250,
    size: 40,
    color: PALETTE.accentAmber,
  });

  const markerBox = VectorPath.rect(-60, -35, 120, 70, {
    id: 'w5_marker_box',
    x: 0,
    y: 0,
    fill: PALETTE.accentAmber,
    fillOpacity: 1,
    stroke: PALETTE.accentAmber,
    strokeWidth: 2,
  });

  const phys = new PhysicsWorld2D({
    id: 'w5_phys',
    x: 360,
    y: -40,
    width: 340,
    height: 200,
    fps: 60,
    durationInFrames: ${durationInFrames},
    seed: 19,
  });
  phys.addBody({ id: 'b1', shape: 'circle', x: -30, y: -30, radius: 14, mass: 1 });
  phys.addWall({ id: 'floor', x1: -140, y1: 70, x2: 140, y2: 70 });
  phys.bake();
  ${simBadInject}

  const market = new AgentSim2D({
    id: 'w5_market',
    mode: 'market',
    agentCount: 14,
    x: 360,
    y: 220,
    width: 320,
    height: 160,
    durationInFrames: ${durationInFrames},
    seed: 31,
  });
  market.bake();

  const ruler = new TimelineRuler({
    id: 'w5_ruler',
    timeline,
    durationSec: ${durationInFrames / 60},
    chapters: [{ title: 'CHƯƠNG 1'.normalize('NFC'), time: 0 }],
  });

  stage.add(heading, eq, callout, icon, markerBox, phys, market);
  stage.addHud(ruler);
  ${assetBadNode}

  timeline.to(heading, { y: ${titleY - 8} }, { at: 0, duration: 0.45, ease: 'expo.out' });
  timeline.to(markerBox, { scaleX: 1.08, scaleY: 1.08 }, { at: 0.1, duration: 0.4, ease: 'power2.out', label: 'box_pulse' });
  ${audioBlock}
}

export function evaluate(_frame, _ctx) {}
export default { id, width, height, fps, durationInFrames, setup, evaluate };
`;
}

test('W5-M5 Track 5C: computeSceneCacheKey (w5-m5) & resolveSceneSidecars validate schemas, reject traversal/malformed JSON, and invalidate on sidecar edits', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w5m5-cache-'));
  try {
    const scenePath = path.join(dir, 'demo.scene.mjs');
    await fs.writeFile(scenePath, buildMultiDomainW5Scene({ durationInFrames: 30 }), 'utf8');

    const sceneDef = {
      id: 'w5m5-cache',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 30,
      scenePath,
      sceneDir: dir,
    };
    const baseParams = {
      crf: 18,
      preset: 'fast',
      imageFormat: 'jpeg',
      jpegQuality: 94,
      dedupStaticFrames: true,
      dedupGrain: false,
      mastering: false,
      reverb: null,
      proxy: 1,
    };

    const keyBaseline = await computeSceneCacheKey(sceneDef, baseParams, {}, { repoRoot: REPO_ROOT });
    const keyBaselineRepeat = await computeSceneCacheKey(sceneDef, baseParams, {}, { repoRoot: REPO_ROOT });
    assert.equal(keyBaseline.length, 24);
    assert.equal(keyBaseline, keyBaselineRepeat);

    // 1. Auto-discovered <stem>.layout.json invalidates cache key
    const layoutPath = path.join(dir, 'demo.scene.layout.json');
    await fs.writeFile(
      layoutPath,
      JSON.stringify({ version: 1, nodes: { w5_marker_box: { x: 180, y: 90 } }, waypoints: {} }),
      'utf8',
    );
    const keyAfterLayoutCreate = await computeSceneCacheKey(sceneDef, baseParams, {}, { repoRoot: REPO_ROOT });
    assert.notEqual(keyAfterLayoutCreate, keyBaseline, 'Creating .layout.json must invalidate computeSceneCacheKey');

    await fs.writeFile(
      layoutPath,
      JSON.stringify({ version: 1, nodes: { w5_marker_box: { x: -200, y: 120 } }, waypoints: {} }),
      'utf8',
    );
    const keyAfterLayoutEdit = await computeSceneCacheKey(sceneDef, baseParams, {}, { repoRoot: REPO_ROOT });
    assert.notEqual(keyAfterLayoutEdit, keyAfterLayoutCreate, 'Editing .layout.json must invalidate computeSceneCacheKey');

    // 2. Auto-discovered <stem>.timings.json invalidates cache key
    const timingsPath = path.join(dir, 'demo.scene.timings.json');
    await fs.writeFile(
      timingsPath,
      JSON.stringify({ version: 1, markers: [{ name: 'cue_focus', time: 0.42, locked: false, source: 'manual' }] }),
      'utf8',
    );
    const keyAfterTimingsCreate = await computeSceneCacheKey(sceneDef, baseParams, {}, { repoRoot: REPO_ROOT });
    assert.notEqual(keyAfterTimingsCreate, keyAfterLayoutEdit, 'Creating .timings.json must invalidate computeSceneCacheKey');

    await fs.writeFile(
      timingsPath,
      JSON.stringify({ version: 1, markers: [{ name: 'cue_focus', time: 0.48, locked: false, source: 'manual' }] }),
      'utf8',
    );
    const keyAfterTimingsEdit = await computeSceneCacheKey(sceneDef, baseParams, {}, { repoRoot: REPO_ROOT });
    assert.notEqual(keyAfterTimingsEdit, keyAfterTimingsCreate, 'Editing .timings.json must invalidate computeSceneCacheKey');

    // 3. Explicit timingsPath override changes cache key
    const customTimings = path.join(dir, 'custom.timings.json');
    await fs.writeFile(
      customTimings,
      JSON.stringify({ version: 1, markers: [{ name: 'cue_focus', time: 0.15, locked: false, source: 'manual' }] }),
      'utf8',
    );
    const keyCustomTimings = await computeSceneCacheKey(
      sceneDef,
      { ...baseParams, timingsPath: customTimings },
      {},
      { repoRoot: REPO_ROOT },
    );
    assert.notEqual(keyCustomTimings, keyAfterTimingsEdit);

    // 4. Reject invalid args, missing explicit sidecar, null-byte / encoded traversal path, malformed JSON, and invalid schema
    await assert.rejects(() => resolveSceneSidecars(null), TypeError);
    await assert.rejects(() => resolveSceneSidecars('   '), TypeError);
    await assert.rejects(() => resolveSceneSidecars(scenePath, 'bad'), TypeError);
    await assert.rejects(() => resolveSceneSidecars(scenePath, { layout: 123 }), TypeError);
    await assert.rejects(() => resolveSceneSidecars(scenePath, { timings: [] }), TypeError);
    await assert.rejects(
      () => resolveSceneSidecars(scenePath, { timingsPath: path.join(dir, 'does-not-exist.json') }),
      /not found|ENOENT/i,
    );
    await assert.rejects(
      () => resolveSceneSidecars(scenePath, { layoutPath: path.join(dir, 'missing.layout.json') }),
      /not found|ENOENT/i,
    );
    await assert.rejects(
      () => resolveSceneSidecars(scenePath, { timingsPath: 'bad\0timings.json' }),
      /null byte|invalid/i,
    );
    await assert.rejects(
      () => resolveSceneSidecars(scenePath, { layoutPath: '%2e%2e/escape.layout.json' }),
      /traversal|invalid/i,
    );

    const badJsonPath = path.join(dir, 'broken.timings.json');
    await fs.writeFile(badJsonPath, '{ broken json', 'utf8');
    await assert.rejects(
      () => resolveSceneSidecars(scenePath, { timingsPath: badJsonPath }),
      SyntaxError,
    );

    await fs.writeFile(layoutPath, JSON.stringify({ version: 1, nodes: { a: { x: 'NaN' } } }), 'utf8');
    await assert.rejects(
      () => resolveSceneSidecars(scenePath),
      /finite number|400/i,
    );

    // Explicit layoutPath overrides broken/different auto-discovered <stem>.layout.json cleanly
    const customLayout = path.join(dir, 'custom.layout.json');
    await fs.writeFile(
      customLayout,
      JSON.stringify({ version: 1, nodes: { w5_marker_box: { x: 40, y: -20 } }, waypoints: {} }),
      'utf8',
    );
    const customResolved = await resolveSceneSidecars(scenePath, { layoutPath: customLayout });
    assert.equal(customResolved.layoutSource, 'explicit');
    assert.equal(customResolved.layout.nodes.w5_marker_box.x, 40);
    const keyCustomLayout = await computeSceneCacheKey(
      sceneDef,
      { ...baseParams, layoutPath: customLayout, timingsPath: customTimings },
      {},
      { repoRoot: REPO_ROOT },
    );
    assert.notEqual(keyCustomLayout, keyCustomTimings);

    await assert.rejects(
      () => runVisualAudit(scenePath, { layoutSidecar: { version: 99 } }),
      /version must be 1|400/i,
    );
    await assert.rejects(
      () => runVisualAudit(scenePath, { timingsSidecar: { version: 1, markers: [{ name: 'm', time: -1 }] } }),
      /Invalid marker|400/i,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('W5-M5 Track 5C End-to-End: fremion audit --full, fault injection, Studio v3 sidecar -> render --timings -> audit --full --mp4 with 0 leaks', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser?.ok || !tc.ffmpeg?.ok || !tc.ffprobe?.ok) {
    t.skip('Chrome/Edge or FFmpeg/FFprobe unavailable for W5-M5 E2E integration test');
    return;
  }

  const baseTmp = os.tmpdir();
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  const prevTmpDir = process.env.TMPDIR;
  const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, 'fm-w5m5-e2e-'));
  const marker = path.basename(isolatedTmp);
  const childEnv = {
    ...process.env,
    TEMP: isolatedTmp,
    TMP: isolatedTmp,
    TMPDIR: isolatedTmp,
  };

  try {
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;
    process.env.TMPDIR = isolatedTmp;

    const workDir = await fs.mkdtemp(path.join(isolatedTmp, 'work-'));
    const cleanScenePath = path.join(workDir, 'clean-w5.mjs');
    await fs.writeFile(cleanScenePath, buildMultiDomainW5Scene({ id: 'w5m5-clean', durationInFrames: 36 }), 'utf8');

    // 1. Real `fremion audit <scene> --full --out <json>` passes all 4 auditors
    const cleanReportPath = path.join(workDir, 'clean-full-report.json');
    const cleanAuditRes = await runCli(['audit', cleanScenePath, '--full', '--out', cleanReportPath], { env: childEnv });
    assert.equal(
      cleanAuditRes.code,
      0,
      `Expected clean fremion audit --full exit 0, got ${cleanAuditRes.code}:\nSTDOUT:\n${cleanAuditRes.stdout}\nSTDERR:\n${cleanAuditRes.stderr}`,
    );
    const cleanReport = JSON.parse(await fs.readFile(cleanReportPath, 'utf8'));
    assert.equal(cleanReport.passed, true);
    assert.equal(cleanReport.visual.passed, true);
    assert.equal(cleanReport.visual.metrics.spatialPanActive, true);
    assert.ok(cleanReport.visual.metrics.spatialPanWindows >= 1);
    assert.equal(cleanReport.audio.passed, true);
    assert.equal(cleanReport.sim.passed, true);
    assert.equal(cleanReport.asset.passed, true);
    assert.ok(cleanReport.asset.metrics.manifestAssetCount > 0, 'Expected loaded AssetRegistry manifest assets in CLI audit --full');
    assert.ok(cleanReport.sim.metrics.simNodeCount >= 2);
    assert.ok(Math.abs(cleanReport.audio.metrics.integratedLufs - (-14.0)) <= 1.0);

    // 2. Inject faults across all 4 auditors and verify `fremion audit --full` exits 1 & records failure cleanly
    const faultCases = [
      ['visual-overlap', 'visual', /overlap/i],
      ['audio-vo-overlap', 'audio', /audio-vo-overlap/i],
      ['sim-nan', 'sim', /sim-non-finite-trace/i],
      ['asset-remote', 'asset', /asset-remote-url-forbidden/i],
    ];

    for (const [faultKind, expectedSection, expectedRuleRe] of faultCases) {
      const faultScene = path.join(workDir, `fault-${faultKind}.mjs`);
      const faultReportPath = path.join(workDir, `fault-${faultKind}-report.json`);
      await fs.writeFile(
        faultScene,
        buildMultiDomainW5Scene({ id: `w5m5-${faultKind}`, durationInFrames: 30, fault: faultKind }),
        'utf8',
      );
      const res = await runCli(['audit', faultScene, '--full', '--out', faultReportPath], { env: childEnv });
      assert.equal(res.code, 1, `Expected exit 1 for fault=${faultKind}, got ${res.code}`);
      const rpt = JSON.parse(await fs.readFile(faultReportPath, 'utf8'));
      assert.equal(rpt.passed, false);
      assert.equal(rpt[expectedSection].passed, false, `Expected ${expectedSection}.passed === false for ${faultKind}`);
      assert.ok(
        rpt[expectedSection].errors.some((e) => expectedRuleRe.test(e.rule)),
        `Expected ${expectedRuleRe} in ${expectedSection}.errors for ${faultKind}, got ${JSON.stringify(rpt[expectedSection].errors)}`,
      );
    }

    // 3. Studio v3 CSRF + sidecar save -> `fremion render --timings <path> --mastering` -> pixel check + `fremion audit --full --mp4`
    const studioScenePath = path.join(workDir, 'studio-to-render.mjs');
    await fs.writeFile(studioScenePath, buildMultiDomainW5Scene({ id: 'w5m5-sidecar-render', durationInFrames: 36 }), 'utf8');

    // Capture baseline frame 18 BEFORE layout sidecar using DEFAULT mastering (MED-11: fremion render masters by default)
    const baselineMp4 = path.join(workDir, 'baseline.mp4');
    const baseRenderRes = await runCli(
      ['render', studioScenePath, '--out', baselineMp4],
      { env: childEnv },
    );
    assert.equal(baseRenderRes.code, 0, `Baseline render failed:\n${baseRenderRes.stderr}`);
    const baseFullAuditRes = await runCli(
      ['audit', studioScenePath, '--full', '--mp4', baselineMp4],
      { env: childEnv },
    );
    assert.equal(baseFullAuditRes.code, 0, `Default render must pass audit --full --mp4:\n${baseFullAuditRes.stderr}`);
    const basePng = await extractFramePng(baselineMp4, 18, path.join(workDir, 'base-f18.png'));
    const baseCenterRgb = sampleRegionMeanRgb(basePng, 960, 540, 20, 16);
    const baseTargetRgb = sampleRegionMeanRgb(basePng, 960, 540 + 210, 20, 16);
    assert.ok(baseCenterRgb.r > 120, `Expected Amber markerBox at center (960, 540) in baseline, got ${JSON.stringify(baseCenterRgb)}`);
    assert.ok(baseTargetRgb.r < 30, `Expected dark bg at (960, 750) in baseline, got ${JSON.stringify(baseTargetRgb)}`);

    // Persist <stem>.layout.json via Studio v3 authenticated POST /api/layout
    const studio = await startStudioServer(studioScenePath, { port: 0 });
    try {
      const sceneMeta = await (await fetch(`${studio.url}/api/scene`)).json();
      const layoutRes = await fetch(`${studio.url}/api/layout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Fremion-Token': sceneMeta.csrfToken,
        },
        body: JSON.stringify({
          version: 1,
          nodes: {
            w5_marker_box: { x: 0, y: 210, scaleX: 1.2, scaleY: 1.2, rotation: 0 },
          },
          waypoints: {},
        }),
      });
      assert.equal(layoutRes.status, 200);
    } finally {
      await studio.close();
    }

    // Write explicit override timings file outside <stem>.timings.json
    const explicitTimingsPath = path.join(workDir, 'override.timings.json');
    await fs.writeFile(
      explicitTimingsPath,
      JSON.stringify({
        version: 1,
        markers: [{ name: 'cue_focus', time: 0.45, locked: false, source: 'manual' }],
        tweens: [{ order: 1, easeName: 'linear', easeSpec: { kind: 'preset', name: 'linear' } }],
      }, null, 2),
      'utf8',
    );

    const cacheDir = path.join(workDir, 'render-cache');
    const sidecarMp4 = path.join(workDir, 'sidecar-rendered.mp4');
    const sidecarRenderRes = await runCli(
      [
        'render',
        studioScenePath,
        '--timings',
        explicitTimingsPath,
        '--mastering',
        '--chunks',
        '--chunk-frames',
        '18',
        '--resume',
        '--cache-dir',
        cacheDir,
        '--out',
        sidecarMp4,
      ],
      { env: childEnv },
    );
    assert.equal(
      sidecarRenderRes.code,
      0,
      `Sidecar render failed:\n${sidecarRenderRes.stderr}\n${sidecarRenderRes.stdout}`,
    );

    const sidecarProbe = await probeMedia(sidecarMp4);
    assert.equal(sidecarProbe.hasVideo, true);
    assert.equal(sidecarProbe.hasAudio, true);
    assert.equal(sidecarProbe.width, 1920);
    assert.equal(sidecarProbe.height, 1080);
    assert.ok(Math.abs(sidecarProbe.fps - 60) <= 0.05);
    assert.equal(sidecarProbe.videoCodec, 'h264');
    assert.equal(sidecarProbe.audioCodec, 'aac');
    assert.ok(sidecarProbe.avSyncDelta <= 0.1, `Expected avSyncDelta <= 0.1, got ${sidecarProbe.avSyncDelta}`);

    // Verify rendered pixels actually moved markerBox from (960, 540) -> (960, 750)
    const sidecarPng = await extractFramePng(sidecarMp4, 18, path.join(workDir, 'sidecar-f18.png'));
    const movedCenterRgb = sampleRegionMeanRgb(sidecarPng, 960, 540, 20, 16);
    const movedTargetRgb = sampleRegionMeanRgb(sidecarPng, 960, 540 + 210, 20, 16);
    assert.ok(movedCenterRgb.r < 30, `Expected center (960, 540) vacated after layout sidecar, got ${JSON.stringify(movedCenterRgb)}`);
    assert.ok(movedTargetRgb.r > 120, `Expected Amber markerBox at (960, 750) after layout sidecar, got ${JSON.stringify(movedTargetRgb)}`);

    // Verify `fremion audit <scene> --full --timings <path> --mp4 <out.mp4>` passes (-14 LUFS, A/V sync)
    const mp4FullReportPath = path.join(workDir, 'sidecar-mp4-full-report.json');
    const mp4AuditRes = await runCli(
      [
        'audit',
        studioScenePath,
        '--full',
        '--timings',
        explicitTimingsPath,
        '--mp4',
        sidecarMp4,
        '--out',
        mp4FullReportPath,
      ],
      { env: childEnv },
    );
    assert.equal(
      mp4AuditRes.code,
      0,
      `Expected fremion audit --full --mp4 exit 0, got ${mp4AuditRes.code}:\nSTDOUT:\n${mp4AuditRes.stdout}\nSTDERR:\n${mp4AuditRes.stderr}`,
    );
    const mp4Report = JSON.parse(await fs.readFile(mp4FullReportPath, 'utf8'));
    assert.equal(mp4Report.passed, true);
    assert.equal(mp4Report.sidecars.layoutApplied, true);
    assert.equal(mp4Report.sidecars.timingsApplied, true);
    assert.equal(mp4Report.visual.passed, true);
    assert.equal(mp4Report.audio.passed, true);
    assert.equal(mp4Report.audio.metrics.audioSource, 'mp4');
    assert.ok(Math.abs(mp4Report.audio.metrics.integratedLufs - (-14.0)) <= 1.0);
    assert.ok(Math.abs(mp4Report.audio.metrics.avSyncDeltaSec) <= 0.10);
    assert.equal(mp4Report.sim.passed, true);
    assert.equal(mp4Report.asset.passed, true);

    // Verify editing explicit timings invalidates chunk cache on resume
    await fs.writeFile(
      explicitTimingsPath,
      JSON.stringify({
        version: 1,
        markers: [{ name: 'cue_focus', time: 0.52, locked: false, source: 'manual' }],
        tweens: [{ order: 1, easeName: 'expo.out', easeSpec: { kind: 'preset', name: 'expo.out' } }],
      }, null, 2),
      'utf8',
    );
    const rerunRes = await runCli(
      [
        'render',
        studioScenePath,
        '--timings',
        explicitTimingsPath,
        '--mastering',
        '--chunks',
        '--chunk-frames',
        '18',
        '--resume',
        '--cache-dir',
        cacheDir,
        '--out',
        path.join(workDir, 'sidecar-rerendered.mp4'),
      ],
      { env: childEnv },
    );
    assert.equal(rerunRes.code, 0, rerunRes.stderr);
    assert.match(rerunRes.stdout, /chunks=0\/2 cached/, `Expected chunk cache invalidation after timings edit, got: ${rerunRes.stdout}`);

    // Verify explicit --layout <path> overrides <stem>.layout.json in both render and audit --full --mp4
    const overrideLayoutPath = path.join(workDir, 'override.layout.json');
    await fs.writeFile(
      overrideLayoutPath,
      JSON.stringify({
        version: 1,
        nodes: { w5_marker_box: { x: 0, y: -210, scaleX: 1.1, scaleY: 1.1, rotation: 0 } },
        waypoints: {},
      }, null, 2),
      'utf8',
    );
    const overrideMp4 = path.join(workDir, 'override-layout.mp4');
    const overrideRenderRes = await runCli(
      [
        'render',
        studioScenePath,
        '--layout',
        overrideLayoutPath,
        '--timings',
        explicitTimingsPath,
        '--mastering',
        '--out',
        overrideMp4,
      ],
      { env: childEnv },
    );
    assert.equal(overrideRenderRes.code, 0, `Override --layout render failed:\n${overrideRenderRes.stderr}`);
    const overridePng = await extractFramePng(overrideMp4, 18, path.join(workDir, 'override-f18.png'));
    const overPrevTargetRgb = sampleRegionMeanRgb(overridePng, 960, 540 + 210, 20, 16);
    const overNewTargetRgb = sampleRegionMeanRgb(overridePng, 960, 540 - 210, 20, 16);
    assert.ok(overPrevTargetRgb.r < 30, `Expected (960, 750) vacated by --layout override, got ${JSON.stringify(overPrevTargetRgb)}`);
    assert.ok(overNewTargetRgb.r > 120, `Expected Amber markerBox at (960, 330) via --layout override, got ${JSON.stringify(overNewTargetRgb)}`);

    const overrideAuditRes = await runCli(
      [
        'audit',
        studioScenePath,
        '--full',
        '--layout',
        overrideLayoutPath,
        '--timings',
        explicitTimingsPath,
        '--mp4',
        overrideMp4,
      ],
      { env: childEnv },
    );
    assert.equal(overrideAuditRes.code, 0, `Override --layout audit failed:\n${overrideAuditRes.stderr}`);

    // Missing explicit --layout fails cleanly before writing --out report
    const missingLayoutReport = path.join(workDir, 'missing-layout-report.json');
    const badLayoutCliRes = await runCli(
      ['audit', studioScenePath, '--full', '--layout', path.join(workDir, 'nonexistent.layout.json'), '--out', missingLayoutReport],
      { env: childEnv },
    );
    assert.notEqual(badLayoutCliRes.code, 0);
    await assert.rejects(() => fs.access(missingLayoutReport), { code: 'ENOENT' });

    // HIGH-1: fremion audit --full catches unmanifested local asset reference cleanly via default AssetRegistry
    const unmanifestedScene = path.join(workDir, 'unmanifested-asset.mjs');
    const unmanifestedImg = path.join(workDir, 'local-unmanifested.png');
    await fs.writeFile(
      unmanifestedImg,
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8kUAAAAASUVORK5CYII=', 'base64'),
    );
    await fs.writeFile(
      unmanifestedScene,
      `import { ArchivalMedia, PALETTE, TextNode } from ${JSON.stringify(INDEX_URL)};
export const id = 'high1-unmanifested';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 24;
export async function setup(ctx) {
  const txt = new TextNode({ id: 'h1_txt', text: 'Kiểm tra manifest'.normalize('NFC'), x: 0, y: -260, fontSize: 36, color: PALETTE.inkPure });
  const img = new ArchivalMedia({ id: 'h1_img', src: 'local-unmanifested.png', x: 0, y: 40, width: 120, height: 120, strictOffline: false });
  ctx.stage.add(txt, img);
  ctx.timeline.to(txt, { y: -264 }, { at: 0, duration: 0.4, ease: 'linear' });
  ctx.audio?.addSfx({ time: 0.05, preset: 'chime', volume: 0.6, seed: 3 });
}
export function evaluate() {}
export default { id, width, height, fps, durationInFrames, setup, evaluate };
`,
      'utf8',
    );
    const unmanifestedReportPath = path.join(workDir, 'unmanifested-report.json');
    const unmanifestedAuditRes = await runCli(
      ['audit', unmanifestedScene, '--full', '--out', unmanifestedReportPath],
      { env: childEnv },
    );
    assert.equal(unmanifestedAuditRes.code, 1);
    const unmanifestedReport = JSON.parse(await fs.readFile(unmanifestedReportPath, 'utf8'));
    assert.equal(unmanifestedReport.asset.passed, false);
    assert.ok(unmanifestedReport.asset.errors.some((e) => e.rule === 'asset-missing-manifest-entry'));

    // MED-11: --no-mastering render + --no-mastering audit --full --mp4 parity
    const unmasteredMp4 = path.join(workDir, 'unmastered.mp4');
    const unmasteredRenderRes = await runCli(
      ['render', studioScenePath, '--no-mastering', '--out', unmasteredMp4],
      { env: childEnv },
    );
    assert.equal(unmasteredRenderRes.code, 0, unmasteredRenderRes.stderr);
    const unmasteredAuditRes = await runCli(
      ['audit', studioScenePath, '--full', '--no-mastering', '--mp4', unmasteredMp4],
      { env: childEnv },
    );
    assert.equal(unmasteredAuditRes.code, 0, `Expected --no-mastering render + --no-mastering audit parity:\n${unmasteredAuditRes.stderr}`);
  } finally {
    process.env.TEMP = prevTemp;
    process.env.TMP = prevTmp;
    process.env.TMPDIR = prevTmpDir;

    const leftoverDirs = (await fs.readdir(isolatedTmp).catch(() => []))
      .filter((entry) => entry.startsWith('fremion-'));
    const orphanProcs = await countOrphanProcessesForMarker(marker);
    await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });

    assert.equal(leftoverDirs.length, 0, `NEW_TEMP_DIRS must be 0, found: ${JSON.stringify(leftoverDirs)}`);
    assert.equal(orphanProcs, 0, `ORPHAN_PROCS must be 0, found ${orphanProcs} process(es)`);
  }
});

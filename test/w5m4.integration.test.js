/**
 * W5-M4 Track 4C Integration Test Suite
 *
 * Covers:
 * - Offline AssetManifest + Newsreader/Playpen Sans Vietnamese NFC font coverage gate
 * - ExcalidrawCodec Mode 2 round-trip (< 0.05px bounds) for EditorialCallout, LowerThird,
 *   CitationBadge, SourceWatermark, SvgIcon, SubtitleTrack (including silent frames & isHud)
 * - Director v3 Domain-Native Synthesis (DOMAIN_PRESETS, scoreRetentionPacing, autoSlack opt-in vs default ON)
 * - VisualAuditor Track 4B contrast/safe-margin/accent-budget checks & GeoMap2D unused river gating
 * - HeadlessRenderer computeSceneCacheKey ('w5-m4') & StudioServer .srt/.vtt/AmbientScore wiring
 * - Real Headless Chrome CDP multi-feature scene: VisualAuditor Pass 1 + Pass 2,
 *   Newsreader/Playpen Sans/Be Vietnam Pro document.fonts check, 0 -> 120 -> 30 -> 120 SHA-256
 *   seek invariance, OfflineMixer -14.0 LUFS / <= -1.0 dBTP audio parity, zero temp/proc leaks.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

import {
  PALETTE,
  LAYOUT,
  Stage,
  Timeline,
  Composition,
  RenderGate,
  resolveSceneMetadata,
  createDefaultAssetRegistry,
  TextNode,
  GeoMap2D,
  TimelineRuler,
  EditorialCallout,
  LowerThird,
  CitationBadge,
  SourceWatermark,
  SvgIcon,
  SubtitleTrack,
  AmbientScore,
  MockSilentVoiceAdapter,
  OfflineMixer,
  decodeWav,
  measureLoudnessLufs,
  sceneToExcalidraw,
  excalidrawToSceneSpec,
  generateSceneModule,
  DOMAIN_PRESETS,
  resolveDomainPreset,
  scoreRetentionPacing,
  briefToSpatialWorld,
  directorV2SceneModule,
  runDirectorV2Pipeline,
  repairSceneBlueprint,
  DirectorPipeline,
  auditSceneGeometry,
  runVisualAudit,
} from '../src/index.js';
import {
  verifyAssetManifestDisk,
  verifyFontVietnameseNfcCoverage,
} from '../src/assets/manifest-verifier.js';
import {
  captureSceneFrames,
  computeSceneCacheKey,
  loadSceneDefinition,
} from '../src/render/headless-renderer.js';
import { startStudioServer } from '../src/studio/server.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function findChromeProcsByMarker(marker) {
  if (process.platform !== 'win32') return [];
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:_FM_MARKER, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { $_.ProcessId }) -join ","`,
      ],
      {
        env: { ...process.env, _FM_MARKER: marker },
        windowsHide: true,
        timeout: 10_000,
      },
    );
    return String(stdout || '').trim().split(',').filter(Boolean);
  } catch {
    return [];
  }
}

function makeSampleBrief(overrides = {}) {
  return {
    id: 'w5m4_brief_vi',
    title: 'Định lý cơ bản của Giải tích',
    domain: 'history',
    language: 'vi',
    fps: 60,
    width: 1920,
    height: 1080,
    hookParadox: 'Tại sao tổng các lát cắt vô cùng nhỏ lại cho ra diện tích chính xác?',
    accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
    chapters: [
      { id: 'ch_1', title: 'Khởi nguồn', startSec: 0 },
      { id: 'ch_2', title: 'Bước ngoặt', startSec: 3.2 },
    ],
    beats: [
      {
        id: 'b1',
        chapter: 'ch_1',
        start: 0,
        end: 3.2,
        narration: 'Dòng sông Hồng uốn lượn qua vùng đồng bằng Bắc Bộ trong lịch sử.',
        visualIntent: 'Bản đồ vùng đồng bằng sông Hồng',
        sfx: ['whoosh'],
      },
      {
        id: 'b2',
        chapter: 'ch_2',
        start: 3.2,
        end: 5.6,
        narration: 'Khi chia nhỏ miền tính, sai số dần tiến về không tuyệt đối.',
        visualIntent: 'Phép tính vi phân và tích phân hội tụ',
        sfx: ['chime'],
      },
      {
        id: 'b3',
        chapter: 'ch_2',
        start: 5.6,
        end: 9.2,
        narration: 'Tích phân nối liền biến thiên cục bộ với đại lượng toàn phần.',
        visualIntent: 'Tổng kết định lý hội tụ',
        sfx: ['impact'],
      },
    ],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Offline Asset Manifest & Bundled Editorial Fonts NFC Coverage Gate
// ---------------------------------------------------------------------------

test('W5-M4 offline asset manifest and Newsreader/Playpen Sans Vietnamese NFC coverage pass 100%', async () => {
  const manifestRes = await verifyAssetManifestDisk(REPO_ROOT);
  assert.equal(
    manifestRes.valid,
    true,
    `verifyAssetManifestDisk errors: ${JSON.stringify(manifestRes.errors)}`,
  );
  assert.ok(manifestRes.checked >= 80, `Expected >= 80 manifest entries, checked ${manifestRes.checked}`);

  const fontRes = await verifyFontVietnameseNfcCoverage(
    path.join(REPO_ROOT, 'assets', 'fonts', 'fonts.css'),
    path.join(REPO_ROOT, 'assets', 'fonts'),
  );
  assert.equal(
    fontRes.valid,
    true,
    `verifyFontVietnameseNfcCoverage errors: ${JSON.stringify(fontRes.errors)}`,
  );
  for (const fam of ['Be Vietnam Pro', 'Inter', 'JetBrains Mono', 'Newsreader', 'Playpen Sans']) {
    assert.ok(fontRes.familiesChecked.includes(fam), `Expected font family "${fam}" to be checked`);
    assert.equal(fontRes.missingByFamily[fam], undefined, `Missing NFC chars in "${fam}"`);
    assert.equal(fontRes.missingCmapByFamily[fam], undefined, `Missing cmap chars in "${fam}"`);
  }
});

// ---------------------------------------------------------------------------
// 2. ExcalidrawCodec Mode 2 Round-Trip (< 0.05px Bounds Fidelity)
// ---------------------------------------------------------------------------

test('ExcalidrawCodec Mode 2 round-trips all 6 Track 4B primitives within < 0.05px and handles silent SubtitleTrack + SvgIcon.size', async () => {
  const stage = new Stage({ width: LAYOUT.width, height: LAYOUT.height });
  const tl = new Timeline({ fps: 60, duration: 5.0 });
  tl.registerRoot(stage.root);
  tl.registerRoot(stage.hud);

  const callout = new EditorialCallout({
    id: 'rt_callout',
    kicker: 'ĐỊNH LÝ CƠ BẢN',
    title: 'Đạo hàm và Tích phân',
    body: 'Hai phép toán ngược nhau kết nối trực tiếp biến thiên tức thời.',
    icon: 'sigma',
    width: 540,
    x: -260,
    y: -120,
    titleFontFamily: 'editorialSerif',
  });
  const lowerThird = new LowerThird({
    id: 'rt_lower',
    name: 'Nguyễn Văn A',
    role: 'Nhà nghiên cứu',
    organization: 'Viện Toán học',
    icon: 'compass',
    anchorSafe: true,
    hasTimelineRuler: true,
  });
  const citation = new CitationBadge({
    id: 'rt_cit',
    source: 'Euler, Introductio',
    year: '1748',
    detail: 'Chương IV',
    icon: 'book-open',
    x: -540,
    y: -430,
  });
  const citationNoIcon = new CitationBadge({
    id: 'rt_cit_noicon',
    source: 'Cauchy',
    year: '1821',
    icon: null,
    x: 240,
    y: -430,
  });
  const watermark = new SourceWatermark({
    id: 'rt_wm',
    prefix: 'FREMION',
    text: 'Thử nghiệm NFC Tiếng Việt',
    corner: 'top-right',
    hasTimelineRuler: true,
  });
  const svgIconFile = new SvgIcon({
    id: 'rt_icon_atom',
    icon: 'atom',
    size: 48,
    strokeWidth: 2,
    color: PALETTE.accentAmber,
    x: 340,
    y: -80,
  });
  const svgIconRawD = new SvgIcon({
    id: 'rt_icon_d',
    d: 'M 2 2 L 22 2 L 12 22 Z',
    size: 36,
    strokeWidth: 1.5,
    color: PALETTE.inkPure,
    x: 420,
    y: -80,
  });
  const subs = new SubtitleTrack({
    id: 'rt_subs',
    cues: [
      { start: 0.25, end: 2.0, text: 'Tiếp tuyến hội tụ tại một điểm duy nhất trên đường cong.' },
      { start: 2.2, end: 4.5, text: 'Không gian âm giữ bố cục rõ ràng và sắc nét.' },
    ],
    hasTimelineRuler: true,
  });

  stage.add(callout);
  stage.add(citation);
  stage.add(citationNoIcon);
  stage.add(svgIconFile);
  stage.add(svgIconRawD);
  stage.addHud(lowerThird);
  stage.addHud(watermark);
  stage.addHud(subs);

  tl.bake();
  tl.evaluateFrame(30); // t = 0.5s (active subtitle cue)

  // Check silent frame (frame 0) with previewActiveSubtitle: false preserves 0x0 without 400x260 fallback
  const exSilent = sceneToExcalidraw(stage, tl, {
    frame: 0,
    includeHud: true,
    previewActiveSubtitle: false,
  });
  const silentSpec = excalidrawToSceneSpec(exSilent);
  const silentSubNode = silentSpec.nodes.find((n) => n.id === 'rt_subs');
  assert.ok(silentSubNode, 'Expected rt_subs in silent excalidrawToSceneSpec');
  assert.equal(silentSubNode.width, 0);
  assert.equal(silentSubNode.height, 0);

  // Check silent frame with default previewActiveSubtitle: true captures non-zero preview box
  const exPreview = sceneToExcalidraw(stage, tl, { frame: 0, includeHud: true });
  const previewSpec = excalidrawToSceneSpec(exPreview);
  const previewSubNode = previewSpec.nodes.find((n) => n.id === 'rt_subs');
  assert.ok(previewSubNode.width > 50 && previewSubNode.height > 20);

  // Active frame round-trip + generated module import (both explicitImport and URL imports)
  const exActive = sceneToExcalidraw(stage, tl, { frame: 30, includeHud: true });
  const activeSpec = excalidrawToSceneSpec(exActive);
  const explicitModSrc = generateSceneModule(activeSpec, {
    id: 'rt_explicit',
    importFrom: '../src/index.js',
  });
  assert.ok(explicitModSrc.includes('EditorialCallout, LowerThird, CitationBadge, SourceWatermark, SvgIcon, SubtitleTrack'));

  const urlModSrc = generateSceneModule(activeSpec, { id: 'rt_url' });
  assert.ok(urlModSrc.includes('editorial-kit.js'));
  assert.ok(urlModSrc.includes('subtitle-track.js'));
  assert.ok(urlModSrc.includes('stage.addHud('));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w5m4-codec-'));
  try {
    const rtPath = path.join(tmpDir, 'roundtrip_scene.mjs');
    await fs.writeFile(rtPath, urlModSrc, 'utf8');
    const imported = await import(`${pathToFileURL(rtPath).href}?v=1`);
    const comp = new Composition(imported);
    const rtTimeline = new Timeline({ fps: 60, duration: imported.durationInFrames / 60 });
    const ctx = await comp.setup({}, { timeline: rtTimeline });
    rtTimeline.bake();
    rtTimeline.evaluateFrame(30);

    const worldBoxOf = (node) => {
      const m = node.getWorldMatrix();
      const lb = node.getLocalBounds();
      return {
        x: m[4] + lb.x,
        y: m[5] + lb.y,
        width: lb.width,
        height: lb.height,
      };
    };

    const origById = new Map();
    for (const n of [...stage.root.children, ...stage.hud.children]) {
      origById.set(n.id, n);
    }
    const rtById = new Map();
    for (const n of [...ctx.stage.root.children, ...ctx.stage.hud.children]) {
      rtById.set(n.id, n);
    }

    // Verify HUD membership preserved
    assert.ok(ctx.stage.hud.children.some((n) => n.id === 'rt_subs'), 'SubtitleTrack must stay on stage.hud');
    assert.ok(ctx.stage.hud.children.some((n) => n.id === 'rt_lower'), 'LowerThird must stay on stage.hud');
    assert.ok(ctx.stage.hud.children.some((n) => n.id === 'rt_wm'), 'SourceWatermark must stay on stage.hud');

    // Verify SvgIcon.size preserved accurately
    assert.equal(rtById.get('rt_icon_atom').size, 48);
    assert.equal(rtById.get('rt_icon_d').size, 36);
    assert.equal(rtById.get('rt_cit_noicon').icon, null);

    // Verify < 0.05px world bounds fidelity across all 8 nodes
    for (const nodeId of ['rt_callout', 'rt_lower', 'rt_cit', 'rt_cit_noicon', 'rt_wm', 'rt_icon_atom', 'rt_icon_d', 'rt_subs']) {
      const a = worldBoxOf(origById.get(nodeId));
      const b = worldBoxOf(rtById.get(nodeId));
      assert.ok(Math.abs(a.x - b.x) < 0.05, `${nodeId} x drift ${Math.abs(a.x - b.x)} >= 0.05`);
      assert.ok(Math.abs(a.y - b.y) < 0.05, `${nodeId} y drift ${Math.abs(a.y - b.y)} >= 0.05`);
      assert.ok(Math.abs(a.width - b.width) < 0.05, `${nodeId} width drift ${Math.abs(a.width - b.width)} >= 0.05`);
      assert.ok(Math.abs(a.height - b.height) < 0.05, `${nodeId} height drift ${Math.abs(a.height - b.height)} >= 0.05`);
    }

    // Also verify SubtitleTrack at frame 0 (silent) remains 0x0 on round-tripped scene
    rtTimeline.evaluateFrame(0);
    const rtSubSilent = rtById.get('rt_subs').getLocalBounds();
    assert.equal(rtSubSilent.width, 0);
    assert.equal(rtSubSilent.height, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Director v3 DOMAIN_PRESETS, scoreRetentionPacing, autoSlack & Synthesis
// ---------------------------------------------------------------------------

test('DOMAIN_PRESETS, scoreRetentionPacing, and opt-in vs v3 autoSlack behave deterministically', async () => {
  assert.ok(Object.keys(DOMAIN_PRESETS).length >= 5);
  for (const key of ['stem', 'history', 'finance', 'cs', 'editorial']) {
    assert.ok(key in DOMAIN_PRESETS, `Expected core domain preset "${key}"`);
  }
  assert.equal(resolveDomainPreset('physics').id, 'stem');
  assert.equal(resolveDomainPreset('geography').id, 'history');
  assert.equal(resolveDomainPreset('macroeconomics').id, 'finance');
  assert.equal(resolveDomainPreset('algorithms').id, 'cs');
  assert.equal(resolveDomainPreset('storytelling').id, 'editorial');

  const goodBrief = makeSampleBrief();
  const goodScore = scoreRetentionPacing(goodBrief);
  assert.ok(goodScore.score >= 88, `Expected >= 88 on strong brief, got ${goodScore.score} (${goodScore.warnings})`);
  assert.equal(goodScore.grade, 'A');
  assert.ok(goodScore.curve.length >= 10);

  const weakBrief = {
    id: 'weak',
    title: 'Weak',
    hookParadox: '',
    beats: [
      { id: 'w1', start: 4.0, end: 13.0, narration: 'Hold', sfx: [] },
      { id: 'w2', start: 13.0, end: 22.0, narration: 'Hold', sfx: [] },
      { id: 'w3', start: 22.0, end: 31.0, narration: 'Hold', sfx: [] },
    ],
  };
  const weakScore = scoreRetentionPacing(weakBrief);
  assert.ok(weakScore.score < 60, `Expected < 60 on weak brief, got ${weakScore.score}`);
  assert.ok(weakScore.warnings.length >= 3);
  assert.ok(weakScore.metrics.maxStaticHoldSec >= 9.0);
  assert.throws(() => scoreRetentionPacing(null), TypeError);

  // Short beat windows with long narration to exercise autoSlack opt-in vs default
  const tightBrief = makeSampleBrief({
    beats: [
      {
        id: 't1',
        chapter: 'ch_1',
        start: 0,
        end: 1.0,
        narration: 'Đây là một câu thuyết minh rất dài về dòng chảy lịch sử qua nhiều thế kỷ trên đồng bằng sông Hồng.',
        sfx: ['whoosh'],
      },
      {
        id: 't2',
        chapter: 'ch_2',
        start: 1.0,
        end: 2.0,
        narration: 'Và đây là câu thuyết minh thứ hai cũng khá dài đòi hỏi thời lượng tự động giãn ra hợp lý.',
        sfx: ['chime'],
      },
    ],
  });

  // Mode 2 default: autoSlack OFF (beat timings untouched)
  const mode2World = briefToSpatialWorld(tightBrief);
  assert.equal(mode2World.autoSlack, undefined);
  assert.equal(mode2World.brief.beats[0].end, 1.0);
  assert.equal(mode2World.brief.beats[1].end, 2.0);

  // Explicit autoSlack: true on Mode 2
  const slackedWorld = briefToSpatialWorld(tightBrief, { autoSlack: true });
  assert.equal(slackedWorld.autoSlack.enabled, true);
  assert.equal(slackedWorld.autoSlack.reflowed, true);
  assert.ok(slackedWorld.brief.beats[0].end > 2.5);
  assert.ok(slackedWorld.brief.beats[1].start >= slackedWorld.brief.beats[0].end);

  // Director v3 domain synthesis (history -> GeoMap2D + AmbientScore + EditorialKit + SubtitleTrack + autoSlack default ON)
  const v3World = briefToSpatialWorld(tightBrief, { enableDomainSynthesis: true });
  assert.equal(v3World.autoSlack.enabled, true);
  assert.equal(v3World.domainSynthesis.enabled, true);
  assert.equal(v3World.domainSynthesis.preset.id, 'history');
  assert.equal(v3World.domainSynthesis.ambientScoreRecipe.preset, 'documentary-pulse');

  const pipe = new DirectorPipeline();
  const v3Src = pipe.toDirectorV3Scene(goodBrief);
  assert.ok(v3Src.includes('calculateMetadata'));
  assert.ok(v3Src.includes('timeline.autoSlackVoiceover'));
  assert.ok(v3Src.includes('new GeoMap2D'));
  assert.ok(v3Src.includes('new EditorialCallout'));
  assert.ok(v3Src.includes('new LowerThird'));
  assert.ok(v3Src.includes('new CitationBadge'));
  assert.ok(v3Src.includes('new SourceWatermark'));
  assert.ok(v3Src.includes('new SubtitleTrack'));
  assert.ok(v3Src.includes('new AmbientScore'));

  // Run generated Director v3 scene setup + Pass 1 geometry audit cleanly
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w5m4-v3-'));
  try {
    const v3Path = path.join(tmpDir, 'v3_history.mjs');
    await fs.writeFile(v3Path, v3Src, 'utf8');
    const v3Mod = await import(`${pathToFileURL(v3Path).href}?v=1`);
    const resolvedMeta = await resolveSceneMetadata(v3Mod, { scenePath: v3Path });
    assert.ok(resolvedMeta.durationInFrames >= v3Mod.durationInFrames);

    const comp = new Composition({ ...v3Mod, ...resolvedMeta });
    const tl = new Timeline({ fps: resolvedMeta.fps, duration: resolvedMeta.durationInFrames / resolvedMeta.fps });
    const ctx = await comp.setup(resolvedMeta.props, { timeline: tl });
    await ctx.renderGate.waitForReady();

    assert.equal(tl.ambientScores.length, 1);
    assert.ok(tl.voiceTracks.length === 3);

    const audit = auditSceneGeometry(ctx.stage, tl, [0, 60, 200, 320], {
      checkStaticHolds: false,
    });
    assert.equal(
      audit.passed,
      true,
      `Director v3 scene audit violations: ${JSON.stringify(audit.violations)}`,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. VisualAuditor Track 4B Wiring, HeadlessRenderer Cache Key & Studio .srt/.vtt
// ---------------------------------------------------------------------------

test('VisualAuditor enforces Track 4B contrast/safe-margins/unused-river gating & StudioServer serves .srt/.vtt/AmbientScore', async () => {
  // 4a. VisualAuditor safe-margin + contrast + unused GeoMap2D riverStroke gating
  const stage = new Stage({ width: LAYOUT.width, height: LAYOUT.height });
  const tl = new Timeline({ fps: 60, duration: 2.0 });
  tl.registerRoot(stage.root);
  tl.registerRoot(stage.hud);

  const geoPolygonOnly = new GeoMap2D({
    id: 'poly_map',
    geojson: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Box' },
          geometry: { type: 'Polygon', coordinates: [[[104, 10], [108, 10], [108, 14], [104, 14], [104, 10]]] },
        },
      ],
    },
    riverStroke: PALETTE.accentSlate,
    highlightRegions: ['Box'],
    highlightStroke: PALETTE.accentAmber,
    routes: [
      { id: 'r1', points: [[104, 11], [107, 13]], color: PALETTE.accentCoral },
    ],
  });
  // Off-safe-margin EditorialCallout + TimelineRuler
  const offSafeCallout = new EditorialCallout({
    id: 'bad_callout',
    title: 'Ngoài vùng an toàn',
    body: 'Kiểm tra safe-margin',
    width: 400,
    x: -760, // left edge at -960 (breaches safeX = 120)
    y: 0,
  });
  stage.add(geoPolygonOnly);
  stage.add(offSafeCallout);
  stage.addHud(new TimelineRuler({ id: 'r', timeline: tl, durationSec: 2.0 }));

  const geoAudit = auditSceneGeometry(stage, tl, [0], { checkStaticHolds: false });
  const safeErrors = geoAudit.violations.filter((v) => v.rule === 'safe-margin' && v.nodeIds.includes('bad_callout'));
  assert.ok(safeErrors.length >= 1, 'EditorialCallout must trigger safe-margin error');

  // Unused riverStroke on polygon-only GeoMap2D must NOT trigger >2 accent-budget error
  const accentErrors = geoAudit.violations.filter((v) => v.rule === 'accent-budget');
  assert.equal(accentErrors.length, 0, `Unused riverStroke must not bloat accent-budget: ${JSON.stringify(accentErrors)}`);

  // 4b. computeSceneCacheKey includes w5-m4
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w5m4-srv-'));
  try {
    const srtContent = '1\n00:00:00,100 --> 00:00:01,500\nXin chào từ tệp phụ đề SRT.\n';
    const vttContent = 'WEBVTT\n\n00:00:00.200 --> 00:00:01.800\nXin chào từ tệp phụ đề VTT.\n';
    await fs.writeFile(path.join(tmpDir, 'captions.srt'), srtContent, 'utf8');
    await fs.writeFile(path.join(tmpDir, 'captions.vtt'), vttContent, 'utf8');

    const scenePath = path.join(tmpDir, 'sub_scene.mjs');
    const sceneSrc = `
import { Stage, SubtitleTrack, AmbientScore, PALETTE } from ${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, 'src/index.js')).href)};
export const id = 'w5m4_srt_vtt';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;
export async function setup({ stage, timeline }) {
  const _srtRef = './captions.srt';
  const _vttRef = './captions.vtt';
  const fsNode = typeof process !== 'undefined' ? process.getBuiltinModule?.('node:fs/promises') : null;
  const srtText = fsNode
    ? await fsNode.readFile(new URL(_srtRef, import.meta.url), 'utf8')
    : await (await fetch(new URL(_srtRef, import.meta.url).href)).text();
  const vttText = fsNode
    ? await fsNode.readFile(new URL(_vttRef, import.meta.url), 'utf8')
    : await (await fetch(new URL(_vttRef, import.meta.url).href)).text();
  const subs = new SubtitleTrack({ id: 'srt_subs', srt: srtText, hasTimelineRuler: false });
  if (!vttText.includes('WEBVTT')) throw new Error('Expected WEBVTT payload');
  stage.addHud(subs);
  timeline.addAmbientScore(new AmbientScore({ preset: 'minimal-clarity', seed: 42 }), { at: 0, volume: 0.2 });
}
`;
    await fs.writeFile(scenePath, sceneSrc, 'utf8');

    const cacheKey = await computeSceneCacheKey(
      { id: 'w5m4_srt_vtt', width: 1920, height: 1080, fps: 60, durationInFrames: 120, scenePath, sceneDir: tmpDir },
      { crf: 18, preset: 'medium', imageFormat: 'png', proxy: 1, audioBitrate: '192k', force: false },
      {},
      { repoRoot: REPO_ROOT },
    );
    assert.equal(typeof cacheKey, 'string');
    assert.match(cacheKey, /^[0-9a-f]{24}$/);
    await fs.writeFile(path.join(tmpDir, 'captions.srt'), `${srtContent}\n2\n00:00:01,550 --> 00:00:01,950\nCập nhật.\n`, 'utf8');
    const cacheKeyEdited = await computeSceneCacheKey(
      { id: 'w5m4_srt_vtt', width: 1920, height: 1080, fps: 60, durationInFrames: 120, scenePath, sceneDir: tmpDir },
      { crf: 18, preset: 'medium', imageFormat: 'png', proxy: 1, audioBitrate: '192k', force: false },
      {},
      { repoRoot: REPO_ROOT },
    );
    assert.notEqual(cacheKeyEdited, cacheKey, '.srt asset edit must invalidate computeSceneCacheKey');
    await fs.writeFile(path.join(tmpDir, 'captions.srt'), srtContent, 'utf8');

    // Verify StudioServer serves .srt/.vtt and reports ambientScores in /api/scene & /api/audio-peaks
    const srv = await startStudioServer(scenePath, {
      port: 0,
      host: '127.0.0.1',
      openBrowser: false,
      sceneSourceOverride: null,
    });
    try {
      const srtRes = await fetch(`${srv.url}/__scene_dir/captions.srt`);
      assert.equal(srtRes.status, 200);
      assert.match(srtRes.headers.get('content-type') || '', /text\/plain/);
      assert.ok((await srtRes.text()).includes('Xin chào từ tệp phụ đề SRT'));

      const vttRes = await fetch(`${srv.url}/__scene_dir/captions.vtt`);
      assert.equal(vttRes.status, 200);
      assert.match(vttRes.headers.get('content-type') || '', /text\/vtt/);

      const sceneRes = await fetch(`${srv.url}/api/scene`);
      assert.equal(sceneRes.status, 200);
      const sceneJson = await sceneRes.json();
      assert.equal(sceneJson.ambientScores.length, 1);

      const peaksRes = await fetch(`${srv.url}/api/audio-peaks?buckets=32`);
      assert.equal(peaksRes.status, 200);
      const peaksJson = await peaksRes.json();
      assert.equal(peaksJson.hasAudio, true);
    } finally {
      await srv.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. Real Headless Chrome CDP + Audio Parity End-to-End Integration
// ---------------------------------------------------------------------------

test('Full W5-M4 multi-feature scene passes real Chrome CDP VisualAudit, 0->120->30->120 seek invariance, and -14 LUFS audio mastering with zero leaks', async (t) => {
  const toolchain = await resolveToolchain();
  if (!toolchain.browser?.ok) {
    t.skip('No Chrome/Edge browser binary available for W5-M4 CDP integration test');
    return;
  }

  const baseTmp = os.tmpdir();
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, 'fm-w5m4-cdp-'));

  try {
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;

    const indexUrl = pathToFileURL(path.join(REPO_ROOT, 'src/index.js')).href;
    const mapUrl = pathToFileURL(path.join(REPO_ROOT, 'assets/maps/vietnam-regions-provinces.geojson')).href;
    const scenePath = path.join(isolatedTmp, 'w5m4_full_showcase.mjs');

    const sceneCode = `
import {
  PALETTE,
  LAYOUT,
  createDefaultAssetRegistry,
  GeoMap2D,
  EditorialCallout,
  LowerThird,
  CitationBadge,
  SourceWatermark,
  SvgIcon,
  TextNode,
  SubtitleTrack,
  TimelineRuler,
  AmbientScore,
  MockSilentVoiceAdapter,
} from ${JSON.stringify(indexUrl)};

export const id = 'w5m4_full_showcase';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 180;
export const defaultProps = {};

export async function setup(ctx) {
  const { stage, timeline, renderGate } = ctx;
  const registry = createDefaultAssetRegistry();
  registry.registerWithRenderGate(renderGate);

  // Voiceover + AmbientScore
  const adapter = new MockSilentVoiceAdapter({ wordsPerMinuteVi: 185 });
  const narration = 'Bản đồ Việt Nam từ đồng bằng sông Hồng đến đồng bằng sông Cửu Long.';
  const vo = await adapter.synthesize({ text: narration, language: 'vi', outputDir: ${JSON.stringify(isolatedTmp)} });
  timeline.addVoice({ beatId: 'b1', time: 0.25, text: narration, adapterResult: vo, volume: 0.9 });
  timeline.addAmbientScore(new AmbientScore({ preset: 'documentary-pulse', seed: 1337 }), {
    at: 0,
    volume: 0.2,
    duckTo: 0.28,
    fadeIn: 0.3,
    fadeOut: 0.4,
  });

  // GeoMap2D with Vietnam GeoJSON + fitBounds()
  const geo = new GeoMap2D({
    id: 'vn_map',
    src: ${JSON.stringify(mapUrl)},
    registry,
    renderGate,
    x: -360,
    y: -115,
    width: 520,
    height: 400,
    autoFitBounds: true,
    fitBoundsPadding: 0.08,
    landStroke: PALETTE.inkDim,
    borderColor: PALETTE.inkFaint,
    riverStroke: PALETTE.accentSlate,
    highlightStroke: PALETTE.accentAmber,
    cityColor: PALETTE.inkPure,
  });
  stage.add(geo);

  // EditorialCallout (Newsreader editorialSerif + Be Vietnam Pro NFC + SvgIcon)
  const callout = new EditorialCallout({
    id: 'ed_callout',
    kicker: 'ĐỊA LÝ LỊCH SỬ',
    title: 'Lưu vực Sông Hồng và Sông Cửu Long',
    body: 'Hai vùng châu thổ tạo nên trục nông nghiệp và giao thương trọng yếu.',
    icon: 'compass',
    registry,
    renderGate,
    width: 580,
    x: 330,
    y: -70,
    titleFontFamily: 'editorialSerif',
    bodyFontFamily: 'sans',
    accentColor: PALETTE.accentAmber,
  });
  stage.add(callout);

  // Sketch Playpen Sans annotation
  const sketchNote = new TextNode({
    id: 'sketch_note',
    text: 'Ghi chú phác thảo: Tỷ lệ địa hình NFC',
    fontFamily: 'sketch',
    fontSize: 22,
    color: PALETTE.ink,
    x: 330,
    y: 120,
    align: 'center',
    verticalAlign: 'middle',
    renderGate,
  });
  stage.add(sketchNote);

  // Standalone SvgIcon from assets/icons/*.svg
  const iconNode = new SvgIcon({
    id: 'icon_landmark',
    icon: 'landmark',
    registry,
    renderGate,
    size: 40,
    color: PALETTE.accentAmber,
    x: 330,
    y: 195,
  });
  stage.add(iconNode);

  // HUD editorial elements + SubtitleTrack + TimelineRuler
  const citation = new CitationBadge({
    id: 'cit_badge',
    source: 'Dữ liệu Địa lý Quốc gia',
    year: '2026',
    icon: 'book-open',
    registry,
    renderGate,
    x: -580,
    y: -435,
    accentColor: PALETTE.accentAmber,
  });
  const watermark = new SourceWatermark({
    id: 'wm_top',
    prefix: 'FREMION',
    text: 'W5-M4 Showcase',
    corner: 'top-right',
    hasTimelineRuler: true,
  });
  const lowerThird = new LowerThird({
    id: 'lt_speaker',
    name: 'Biên tập viên Lịch sử',
    role: 'Chuyên đề Địa lý Việt Nam',
    icon: 'feather',
    registry,
    renderGate,
    x: -540,
    y: 230,
    anchorSafe: false,
    accentColor: PALETTE.accentAmber,
  });
  const subs = new SubtitleTrack({
    id: 'hud_subs',
    voiceTracks: timeline.voiceTracks,
    hasTimelineRuler: true,
    meta: { allowOverlap: true },
  });
  const ruler = new TimelineRuler({ id: 'hud_ruler', timeline, durationSec: 3.0 });

  stage.addHud(citation);
  stage.addHud(watermark);
  stage.addHud(lowerThird);
  stage.addHud(subs);
  stage.addHud(ruler);

  // Motion reveal & fade-out for LowerThird
  timeline.to(sketchNote, { opacity: 0.9 }, { at: 0.4, duration: 0.8, ease: 'power2.inOut' });
  timeline.to(lowerThird, { opacity: 0 }, { at: 1.6, duration: 0.4, ease: 'power2.inOut' });
}

export function evaluate() {}
export default { id, width, height, fps, durationInFrames, defaultProps, setup, evaluate };
`;
    await fs.writeFile(scenePath, sceneCode, 'utf8');

    // 1. VisualAuditor Pass 1 + Pass 2 in real Headless Chrome CDP
    const audit = await runVisualAudit(scenePath, {
      chromePath: toolchain.browser.path,
      frames: [0, 30, 90, 120],
    });
    assert.equal(
      audit.passed,
      true,
      `Expected W5-M4 showcase audit passed=true, got violations: ${JSON.stringify(audit.violations)}`,
    );
    assert.ok(audit.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${audit.metrics.minContrast}`);
    assert.ok(
      audit.metrics.minNegativeSpaceRatio >= 0.60,
      `Expected minNegativeSpaceRatio >= 0.60, got ${audit.metrics.minNegativeSpaceRatio}`,
    );
    assert.ok(
      audit.metrics.maxOverlapAreaPx <= 4,
      `Expected maxOverlapAreaPx <= 4, got ${audit.metrics.maxOverlapAreaPx}`,
    );

    // 2. Real Headless Chrome CDP Seek Invariance (0 -> 120 -> 30 -> 120)
    const captures = await captureSceneFrames(scenePath, {
      chromePath: toolchain.browser.path,
      frames: [0, 120, 30, 120],
    });
    assert.equal(captures.length, 4);
    const hash0 = sha256Hex(captures[0].buffer);
    const hash120a = sha256Hex(captures[1].buffer);
    const hash30 = sha256Hex(captures[2].buffer);
    const hash120b = sha256Hex(captures[3].buffer);
    assert.equal(hash120a, hash120b, 'Frame 120 PNG must be bit-identical after 0 -> 120 -> 30 -> 120 seek');
    assert.notEqual(hash0, hash120a, 'Frame 0 and Frame 120 must show distinct motion state');
    assert.notEqual(hash30, hash120a, 'Frame 30 and Frame 120 must show distinct motion/subtitle state');

    // 3. OfflineMixer -14.0 LUFS / <= -1.0 dBTP mastering parity on the scene's Timeline
    const loadedDef = await loadSceneDefinition(scenePath);
    const comp = new Composition(loadedDef);
    const audioTl = new Timeline({ fps: 60, duration: loadedDef.durationInFrames / 60 });
    const ctx = await comp.setup({}, { timeline: audioTl });
    await ctx.renderGate.waitForReady();

    // Inject audible speech-like tone onto voiceTrack PCM so loudness gate measures -14.0 LUFS
    const sr = 48000;
    const vLen = Math.round((audioTl.voiceTracks[0]?.durationSec ?? 2.2) * sr);
    const voiceTone = Float32Array.from({ length: vLen }, (_, i) => (
      0.16 * Math.sin((2 * Math.PI * 210 * i) / sr) + 0.06 * Math.sin((2 * Math.PI * 630 * i) / sr)
    ));
    audioTl.voiceTracks[0].pcm = { left: voiceTone, right: voiceTone, sampleRate: sr };

    const mixer = new OfflineMixer({
      sampleRate: sr,
      mastering: true,
      targetLufs: -14.0,
      truePeakDb: -1.0,
    });
    const renderedAudio = await mixer.mix(audioTl.toAudioEventGraph());
    const decoded = decodeWav(renderedAudio.wavBytes);
    const loudness = measureLoudnessLufs(decoded);
    assert.ok(
      Math.abs(loudness.integratedLufs - -14.0) <= 0.25,
      `Expected -14.0 LUFS, got ${loudness.integratedLufs}`,
    );
    assert.ok(
      loudness.truePeakDbtp <= -1.0 + 1e-3,
      `Expected truePeakDbtp <= -1.0 dBTP, got ${loudness.truePeakDbtp}`,
    );

    // 4. Temp & Chrome orphan leak audit inside isolated TMP
    const remainingEntries = await fs.readdir(isolatedTmp);
    const leakedDirs = remainingEntries.filter((e) => e.startsWith('fremion-audit-') || e.startsWith('fremion-render-'));
    const leakedProcs = await findChromeProcsByMarker(path.basename(isolatedTmp));
    assert.deepEqual(leakedDirs, [], 'Must not leak fremion-* temp directories');
    assert.deepEqual(leakedProcs, [], 'Must not leak Chrome/Edge child processes');
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = prevTemp;
    if (prevTmp === undefined) delete process.env.TMP;
    else process.env.TMP = prevTmp;
    await fs.rm(isolatedTmp, { recursive: true, force: true });
  }
});

test('MEDIUM-1: resolveDomainPreset uses exact-match and word-boundary passes before substring fallback', () => {
  assert.equal(resolveDomainPreset('explainer').id, 'editorial');
  assert.equal(resolveDomainPreset('portrait').id, 'editorial');
  assert.equal(resolveDomainPreset('ai').id, 'cs');
  assert.equal(resolveDomainPreset('applied-ai').id, 'cs');
  assert.equal(resolveDomainPreset('detail').id, 'stem');
});

test('MEDIUM-4: scoreRetentionPacing incorporates AmbientScore tensionCurve (array, samples, and function)', () => {
  const brief = makeSampleBrief({
    beats: [
      { id: 'b1', chapter: 'ch_1', start: 0, end: 4, narration: 'Mở đầu.', sfx: ['whoosh'] },
      { id: 'b2', chapter: 'ch_1', start: 4, end: 8, narration: 'Phát triển.', sfx: [] },
      { id: 'b3', chapter: 'ch_2', start: 8, end: 12, narration: 'Kết thúc.', sfx: [] },
    ],
  });
  const mkAmb = (tensionCurve) => new AmbientScore({
    id: 'amb_tc',
    preset: 'minimal-clarity',
    durationSec: 12,
    tensionCurve,
  });

  // Array of { time, tension } with a dramatic peak at t=6s
  const resObj = scoreRetentionPacing(brief, {
    duration: 12,
    windowSec: 2,
    ambientScores: [mkAmb([
      { time: 0, tension: 0.1 },
      { time: 6, tension: 0.95 },
      { time: 12, tension: 0.15 },
    ])],
  });
  assert.ok(resObj.curve.length >= 6);
  const peakMid = resObj.curve.find((p) => Math.abs(p.time - 6) < 0.3)?.energy ?? 0;
  const lowEarly = resObj.curve.find((p) => Math.abs(p.time - 2) < 0.3)?.energy ?? 0;
  assert.ok(peakMid > lowEarly, `Expected tensionCurve peak energy at t=6s (${peakMid}) > t=2s (${lowEarly})`);

  // Numeric sample array (supported directly on ambient score recipe passed to scoreRetentionPacing)
  const resNum = scoreRetentionPacing(brief, {
    duration: 12,
    windowSec: 2,
    ambientScores: [{ durationSec: 12, tensionCurve: [0.05, 0.1, 0.95, 0.1] }],
  });
  const numPeak = resNum.curve.find((p) => Math.abs(p.time - 8) < 0.6)?.energy ?? 0;
  const numEarly = resNum.curve.find((p) => Math.abs(p.time - 2) < 0.3)?.energy ?? 0;
  assert.ok(numPeak > numEarly, `Numeric tensionCurve array must elevate late window energy (${numPeak} vs ${numEarly})`);

  // Function tensionCurve(t, dur)
  const resFn = scoreRetentionPacing(brief, {
    duration: 12,
    windowSec: 2,
    ambientScores: [{ durationSec: 12, tensionCurve: (t, dur) => (t / dur > 0.4 && t / dur < 0.7 ? 0.95 : 0.05) }],
  });
  const fnMid = resFn.curve.find((p) => Math.abs(p.time - 6) < 0.3)?.energy ?? 0;
  const fnEarly = resFn.curve.find((p) => Math.abs(p.time - 2) < 0.3)?.energy ?? 0;
  assert.ok(fnMid > fnEarly, `Function tensionCurve must drive pacing energy curve (${fnMid} vs ${fnEarly})`);
});

test('HIGH-1 & HIGH-2: v3 CitationBadge, LowerThird, and GeoMap2D respect safe margins and <=2 chromatic accent budget + repair', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-high12-'));
  const findNodeById = (root, targetId) => {
    if (!root) return null;
    if (root.id === targetId) return root;
    for (const child of root.children || []) {
      const hit = findNodeById(child, targetId);
      if (hit) return hit;
    }
    return null;
  };
  try {
    const brief = makeSampleBrief({
      id: 'high12_history_brief',
      title: 'Khởi Nghĩa Hai Bà Trưng — Tổng Quan Lịch Sử Và Địa Lý Sông Hồng',
      domain: 'history',
      accentBudget: [PALETTE.accentAmber, PALETTE.accentCoral],
      citation: {
        source: 'Đại Việt Sử Ký Toàn Thư (Ngô Sĩ Liên, 1479) — Quyển III bản Chính Hòa 1697',
        year: '1697',
      },
      speaker: {
        name: 'GS. TS. Nguyễn Quang Ngọc — Viện Việt Nam Học & Khoa Học Phát Triển',
        role: 'Chủ biên Bộ Lịch Sử Việt Nam (Tập 2: Thời Kỳ Bắc Thuộc & Khởi Nghĩa)',
      },
      beats: [
        {
          id: 'b1',
          chapter: 'ch_1',
          start: 0,
          end: 4.5,
          narration: 'Lưu vực Sông Hồng và căn cứ Mê Linh tạo nên địa thế chiến lược quan trọng.',
          visualIntent: 'Bản đồ vùng đồng bằng sông Hồng',
          sfx: ['whoosh'],
        },
        {
          id: 'b2',
          chapter: 'ch_2',
          start: 4.5,
          end: 8.5,
          narration: 'Cuộc khởi nghĩa năm 40 mở đầu truyền thống tự chủ lâu dài.',
          visualIntent: 'Khẳng định chủ quyền',
          sfx: ['chime'],
        },
      ],
    });

    const spatial = briefToSpatialWorld(brief, { enableDomainSynthesis: true });
    const modSrc = directorV2SceneModule(brief, {
      _spatial: spatial,
      enableDomainSynthesis: true,
      importFrom: pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href,
      geoMapDataset: 'assets/maps/vietnam-regions-provinces.geojson',
    });
    const modPath = path.join(tmpDir, 'high12-scene.mjs');
    await fs.writeFile(modPath, modSrc, 'utf8');
    const mod = await import(`${pathToFileURL(modPath).href}?t=${Date.now()}`);

    const comp = new Composition(mod);
    const tl = new Timeline({ fps: LAYOUT.fps, duration: mod.durationInFrames / LAYOUT.fps });
    const ctx = await comp.setup({ voiceoverDir: tmpDir }, { timeline: tl });
    await ctx.renderGate.waitForReady();
    tl.bake();

    tl.evaluate(Math.round(1.5 * LAYOUT.fps));

    const citation = findNodeById(ctx.stage.hud, 'director_citation');
    assert.ok(citation, 'director_citation must be mounted on stage.hud');
    const citBounds = citation.getWorldBounds();
    assert.ok(citBounds.y >= -LAYOUT.height / 2 + LAYOUT.safeY - 0.5, `CitationBadge top (${citBounds.y}) must be >= safe top (${-LAYOUT.height / 2 + LAYOUT.safeY})`);
    assert.ok(citBounds.x >= -LAYOUT.width / 2 + LAYOUT.safeX - 0.5, `CitationBadge left (${citBounds.x}) must be >= safe left (${-LAYOUT.width / 2 + LAYOUT.safeX})`);

    // Also verify 3-line CitationBadge with same dynamic placement formula respects safeY
    const cit3 = new CitationBadge({
      id: 'cit_3line_check',
      source: 'Nguồn tư liệu cổ thứ nhất rất dài để kiểm tra tự động xuống dòng ba dòng liên tiếp trong khung an toàn',
      year: '1697',
      maxWidth: 320,
    });
    const cit3BoundsLocal = cit3.getLocalBounds();
    cit3.x = -LAYOUT.width / 2 + LAYOUT.safeX + cit3BoundsLocal.width / 2;
    cit3.y = -LAYOUT.height / 2 + LAYOUT.safeY + cit3BoundsLocal.height / 2 + 8;
    const cit3World = cit3.getWorldBounds();
    assert.ok(cit3World.y >= -LAYOUT.height / 2 + LAYOUT.safeY - 0.5, '3-line CitationBadge top must stay >= safeY');

    const lt = findNodeById(ctx.stage.hud, 'director_lower_third');
    assert.ok(lt, 'director_lower_third must be mounted on stage.hud');
    const ltBounds = lt.getWorldBounds();
    assert.ok(ltBounds.x >= -LAYOUT.width / 2 + LAYOUT.safeX - 0.5, `LowerThird left (${ltBounds.x}) must be >= safe left (${-LAYOUT.width / 2 + LAYOUT.safeX})`);
    assert.ok(ltBounds.y + ltBounds.height <= LAYOUT.height / 2 - LAYOUT.rulerHeight + 0.5, `LowerThird bottom (${ltBounds.y + ltBounds.height}) must stay above TimelineRuler (${LAYOUT.height / 2 - LAYOUT.rulerHeight})`);

    // HIGH-2: GeoMap2D must NOT introduce a 3rd chromatic hue (#60A5FA) when TimelineRuler (#EAB308) + Coral (#F87171) are active
    const geo = findNodeById(ctx.stage.root, 'b1_geomap');
    assert.ok(geo, 'b1_geomap must be mounted');
    assert.notEqual(String(geo.riverStroke).toLowerCase(), PALETTE.accentSlate.toLowerCase(), 'GeoMap2D riverStroke must not add 3rd chromatic hue #60A5FA');

    const geoAudit = auditSceneGeometry(ctx.stage, tl, [0, 60, 90, 300], { checkStaticHolds: false });
    assert.equal(geoAudit.violations.some((v) => v.rule === 'accent-budget'), false, `Unexpected accent-budget violation: ${JSON.stringify(geoAudit.violations)}`);
    assert.equal(geoAudit.violations.some((v) => v.rule === 'safe-margin'), false, `Unexpected safe-margin violation: ${JSON.stringify(geoAudit.violations)}`);

    // Verify repairSceneBlueprint strips excess chromatic accent on GeoMap2D and shifts CitationBadge cleanly
    const fakeBlueprint = {
      id: 'fake_bp',
      width: LAYOUT.width,
      height: LAYOUT.height,
      fps: LAYOUT.fps,
      durationInFrames: 120,
      accentBudget: [PALETTE.accentAmber],
      nodes: [
        {
          id: 'b1_geomap',
          nodeId: 'b1_geomap',
          nodeType: 'GeoMap2D',
          x: 0,
          y: 0,
          width: 600,
          height: 380,
          props: {
            riverStroke: PALETTE.accentSlate,
            highlightStroke: PALETTE.accentTeal,
          },
        },
        {
          id: 'director_citation',
          nodeId: 'director_citation',
          nodeType: 'CitationBadge',
          x: -900,
          y: -520,
          width: 480,
          height: 96,
          props: {},
        },
      ],
    };
    const fakeAudit = {
      violations: [
        { rule: 'accent-budget', severity: 'error', nodeIds: ['b1_geomap'], detail: 'Too many accents' },
        { rule: 'safe-margin', severity: 'error', nodeIds: ['director_citation'], detail: 'Out of safeY' },
      ],
      geometryPerFrame: [{ frame: 0, accents: [PALETTE.accentAmber, PALETTE.accentSlate, PALETTE.accentTeal], nodes: [] }],
    };
    const repaired = repairSceneBlueprint(fakeBlueprint, fakeAudit);
    const repGeo = repaired.nodes.find((n) => n.id === 'b1_geomap');
    const repCit = repaired.nodes.find((n) => n.id === 'director_citation');
    assert.notEqual(String(repGeo.props.riverStroke).toLowerCase(), PALETTE.accentSlate.toLowerCase(), 'Repair must strip excess riverStroke chromatic accent');
    assert.ok(repCit.x > -900 && repCit.y > -520, 'Repair must shift CitationBadge back into safe bounds');

    // End-to-end runDirectorV2Pipeline convergence without no-op-repair-stalled
    const v2Res = await runDirectorV2Pipeline(brief, {
      enableDomainSynthesis: true,
      checkVisualAudit: false,
      checkMomentum: false,
      maxIterations: 3,
      importFrom: pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href,
      geoMapDataset: 'assets/maps/vietnam-regions-provinces.geojson',
    });
    assert.equal(v2Res.passed, true, `runDirectorV2Pipeline failed: ${JSON.stringify(v2Res.escalationReport || v2Res.auditReport)}`);
    assert.notEqual(v2Res.escalationReport?.reason, 'no-op-repair-stalled');

    // Multi-iteration self-repair loop: force y-only safe-margin on CitationBadge & LowerThird + accent-budget on GeoMap2D,
    // then verify iteration 1 preserves unrepaired x safe corner (does NOT reset x to 0!) and strips excess chromatic accent.
    let repairLoopCalls = 0;
    const repairBrief = makeSampleBrief({
      id: 'high12_repair_loop',
      title: 'Khởi Nghĩa Hai Bà Trưng — Tiêu Đề Rất Dài Để Kiểm Tra LowerThird Fallback Không Vượt Safe Margin',
      domain: 'history',
      accentBudget: [PALETTE.accentAmber, PALETTE.accentCoral],
      beats: brief.beats,
    });
    const loopRes = await runDirectorV2Pipeline(repairBrief, {
      enableDomainSynthesis: true,
      maxIterations: 3,
      importFrom: pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href,
      geoMapDataset: 'assets/maps/vietnam-regions-provinces.geojson',
      auditFn: async ({ sceneSource, iteration }) => {
        repairLoopCalls += 1;
        if (iteration === 0) {
          return {
            passed: false,
            sampledFrames: [0],
            violations: [
              {
                frame: 0,
                severity: 'error',
                rule: 'safe-margin',
                nodeIds: ['director_citation'],
                details: { bounds: { x: 120, y: 60, width: 320, height: 64 } },
              },
              {
                frame: 0,
                severity: 'error',
                rule: 'safe-margin',
                nodeIds: ['director_lower_third'],
                details: { bounds: { x: 120, y: 880, width: 560, height: 96 } },
              },
              {
                frame: 0,
                severity: 'error',
                rule: 'accent-budget',
                nodeIds: ['b1_geomap'],
                details: { accents: [PALETTE.accentAmber, PALETTE.accentCoral, PALETTE.accentSlate] },
              },
            ],
            metrics: { minContrast: 16, minNegativeSpaceRatio: 0.75, maxOverlapAreaPx: 0 },
            geometryPerFrame: [],
          };
        }
        const iterFile = path.join(tmpDir, `repair-iter-${iteration}.mjs`);
        await fs.writeFile(iterFile, sceneSource, 'utf8');
        const iterMod = await import(`${pathToFileURL(iterFile).href}?t=${Date.now()}`);
        const iterComp = new Composition(iterMod);
        const iterTl = new Timeline({ fps: LAYOUT.fps, duration: iterMod.durationInFrames / LAYOUT.fps });
        const iterCtx = await iterComp.setup({ voiceoverDir: tmpDir }, { timeline: iterTl });
        await iterCtx.renderGate.waitForReady();
        iterTl.bake();
        iterTl.evaluate(Math.round(0.5 * LAYOUT.fps));

        const repCitation = findNodeById(iterCtx.stage.hud, 'director_citation');
        const repLt = findNodeById(iterCtx.stage.hud, 'director_lower_third');
        const repCitW = repCitation.getWorldBounds();
        const repLtW = repLt.getWorldBounds();
        assert.ok(repCitW.x >= -LAYOUT.width / 2 + LAYOUT.safeX - 0.5 && repCitW.x < -200, `Partial y-only repair must keep CitationBadge safe left (got x=${repCitW.x})`);
        assert.ok(repLtW.x >= -LAYOUT.width / 2 + LAYOUT.safeX - 0.5 && repLtW.x < -200, `Partial y-only repair must keep LowerThird safe left (got x=${repLtW.x})`);
        assert.ok(repLtW.width <= 680 + 0.5, `LowerThird fallback width (${repLtW.width}) must stay <= 680`);

        return auditSceneGeometry(iterCtx.stage, iterTl, [0, 60], { checkStaticHolds: false });
      },
    });
    assert.equal(repairLoopCalls, 2);
    assert.equal(loopRes.passed, true, `Multi-iteration repair failed: ${JSON.stringify(loopRes.escalationReport || loopRes.auditReport)}`);
    assert.equal(loopRes.iterations, 2);
    assert.equal(loopRes.repairHistory.length, 1);
  } finally {
    await fs.rm(path.join(os.tmpdir(), 'fremion-vo-high12_history_brief'), { recursive: true, force: true });
    await fs.rm(path.join(os.tmpdir(), 'fremion-vo-high12_repair_loop'), { recursive: true, force: true });
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('MEDIUM-3: v3 directorV2SceneModule exports calculateMetadata & expands duration/waypoints/transitions on voiceResults', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-medium3-'));
  try {
    const brief = makeSampleBrief({
      id: 'medium3_brief',
      title: 'Medium 3 Alignment Test',
      domain: 'editorial',
      beats: [
        {
          id: 'b1',
          chapter: 'ch_1',
          start: 0,
          end: 2.5,
          narration: 'Đoạn một ngắn gọn.',
          visualIntent: 'Phần 1',
          sfx: ['whoosh'],
        },
        {
          id: 'b2',
          chapter: 'ch_2',
          start: 2.5,
          end: 5.0,
          narration: 'Đoạn hai mở rộng.',
          visualIntent: 'Phần 2',
          sfx: ['chime'],
        },
      ],
    });
    const spatial = briefToSpatialWorld(brief, { enableDomainSynthesis: true, autoSlack: true });
    const modSrc = directorV2SceneModule(brief, {
      _spatial: spatial,
      enableDomainSynthesis: true,
      autoSlack: true,
      useTransitionSeries: true,
      importFrom: pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href,
    });
    const modPath = path.join(tmpDir, 'medium3-scene.mjs');
    await fs.writeFile(modPath, modSrc, 'utf8');
    const mod = await import(`${pathToFileURL(modPath).href}?t=${Date.now()}`);

    assert.equal(typeof mod.default.calculateMetadata, 'function', 'v3 module must export calculateMetadata');

    // Voice results longer than initial 3s per beat -> forces autoSlack expansion
    const voiceResults = [
      { beatId: 'b1', durationSec: 5.5, audioDurationSec: 5.5 },
      { beatId: 'b2', durationSec: 4.5, audioDurationSec: 4.5 },
    ];

    const resolvedMeta = await resolveSceneMetadata(mod, { scenePath: modPath, props: { voiceResults } });
    assert.ok(resolvedMeta.durationInFrames > mod.durationInFrames, `calculateMetadata durationInFrames (${resolvedMeta.durationInFrames}) must expand past baseline (${mod.durationInFrames})`);
    assert.ok(Array.isArray(resolvedMeta.props._alignedBeats) && resolvedMeta.props._alignedBeats.length === 2);

    // Path A: setup with calculateMetadata props
    const compA = new Composition({ ...mod, ...resolvedMeta });
    const tlA = new Timeline({ fps: resolvedMeta.fps, duration: resolvedMeta.durationInFrames / resolvedMeta.fps });
    const ctxA = await compA.setup({ ...resolvedMeta.props, voiceoverDir: tmpDir }, { timeline: tlA });
    await ctxA.renderGate.waitForReady();
    const ambA = tlA.ambientScores[0];
    const rulerA = ctxA.stage.hud.children.find((n) => n.id === 'director_ruler');
    assert.ok(ambA && ambA.recipe.durationSec >= (resolvedMeta.durationInFrames / resolvedMeta.fps) - 0.1, 'AmbientScore durationSec must match expanded metadata');
    assert.ok(rulerA && rulerA.duration >= (resolvedMeta.durationInFrames / resolvedMeta.fps) - 0.1, 'TimelineRuler duration must match expanded metadata');

    // Path B: direct setup({ voiceResults }) without calculateMetadata
    const compB = new Composition(mod);
    const tlB = new Timeline({ fps: mod.fps, duration: mod.durationInFrames / mod.fps });
    const ctxB = await compB.setup({ voiceResults, voiceoverDir: tmpDir }, { timeline: tlB });
    await ctxB.renderGate.waitForReady();
    const ambB = tlB.ambientScores[0];
    const rulerB = ctxB.stage.hud.children.find((n) => n.id === 'director_ruler');
    assert.ok(ambB && Math.abs(ambB.recipe.durationSec - ambA.recipe.durationSec) < 0.05, 'Direct runtime autoSlack must match calculateMetadata duration');
    assert.ok(rulerB && Math.abs(rulerB.duration - rulerA.duration) < 0.05, 'Direct runtime TimelineRuler duration must match calculateMetadata duration');
    assert.ok(tlB.getDuration() >= (resolvedMeta.durationInFrames / resolvedMeta.fps) - 0.1, 'Timeline duration must expand for direct runtime voiceResults');

    // Chapters on TimelineRuler must stay aligned between calculateMetadata and direct runtime autoSlack
    const ch2A = rulerA.chapters.find((c) => c.title === 'BƯỚC NGOẶT');
    const ch2B = rulerB.chapters.find((c) => c.title === 'BƯỚC NGOẶT');
    assert.ok(ch2A && ch2B && ch2A.time > 5.0, `Expected ch_2 chapter start > 5.0s after expansion, got ${ch2A?.time}`);
    assert.ok(Math.abs(ch2B.time - ch2A.time) < 0.05, `Direct runtime chapter time (${ch2B.time}) must match calculateMetadata (${ch2A.time})`);

    // Keyed object voiceResults ({ b1, b2 }) also works cleanly in calculateMetadata
    const keyedMeta = await resolveSceneMetadata(mod, {
      scenePath: modPath,
      props: { voiceResults: { b1: { durationSec: 5.5 }, b2: { durationSec: 4.5 } } },
    });
    assert.equal(keyedMeta.durationInFrames, resolvedMeta.durationInFrames);

    // Verify non-autoSlack Wave 4 static codegen stays clean without calculateMetadata
    const wave4Spatial = briefToSpatialWorld(brief);
    const wave4Src = directorV2SceneModule(brief, {
      _spatial: wave4Spatial,
      importFrom: pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href,
    });
    assert.equal(wave4Src.includes('calculateMetadata'), false, 'Wave 4 static codegen must stay untouched when autoSlack is not enabled');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('LOW-4: computeSceneCacheKey scans backtick template literals and bare SvgIcon IDs', async () => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-low4-cache-'));
  try {
    const assetsDir = path.join(tmpRepo, 'assets');
    const iconsDir = path.join(assetsDir, 'icons');
    await fs.mkdir(iconsDir, { recursive: true });
    await fs.writeFile(
      path.join(assetsDir, 'manifest.json'),
      JSON.stringify({
        icons: {
          'custom-glyph': 'assets/icons/custom-glyph.svg',
        },
      }),
      'utf8',
    );
    const svgPath = path.join(iconsDir, 'custom-glyph.svg');
    await fs.writeFile(svgPath, '<svg viewBox="0 0 24 24"><path d="M 2 2 L 22 22" /></svg>', 'utf8');

    const sceneDir = path.join(tmpRepo, 'scenes');
    await fs.mkdir(sceneDir, { recursive: true });
    const srtPath = path.join(sceneDir, 'captions.srt');
    await fs.writeFile(srtPath, '1\n00:00:00,000 --> 00:00:01,000\nFirst caption\n', 'utf8');

    const scenePath = path.join(sceneDir, 'scene.mjs');
    await fs.writeFile(
      scenePath,
      [
        `import { Stage, SvgIcon } from ${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, 'src/index.js')).href)};`,
        `const captionUrl = \`./captions.srt\`;`,
        `export const id = 'low4-cache-scene';`,
        `export const width = 1920;`,
        `export const height = 1080;`,
        `export const fps = 60;`,
        `export const durationInFrames = 60;`,
        `export function setup(ctx) {`,
        `  const icon = new SvgIcon({ icon: 'custom-glyph', size: 32 });`,
        `  ctx.stage.add(icon);`,
        `  void captionUrl;`,
        `}`,
      ].join('\n'),
      'utf8',
    );

    const sceneDef = { id: 'low4-cache-scene', width: 1920, height: 1080, fps: 60, durationInFrames: 60, scenePath, sceneDir };
    const key1 = await computeSceneCacheKey(sceneDef, {}, {}, { repoRoot: tmpRepo });

    // Mutate backtick-referenced ./captions.srt -> cache key MUST change
    await fs.writeFile(srtPath, '1\n00:00:00,000 --> 00:00:01,000\nUpdated caption\n', 'utf8');
    const key2 = await computeSceneCacheKey(sceneDef, {}, {}, { repoRoot: tmpRepo });
    assert.notEqual(key2, key1, 'Cache key must invalidate when static backtick template literal ./captions.srt changes');

    // Mutate bare SvgIcon ID target assets/icons/custom-glyph.svg -> cache key MUST change
    await fs.writeFile(svgPath, '<svg viewBox="0 0 24 24"><path d="M 4 4 L 20 20" /></svg>', 'utf8');
    const key3 = await computeSceneCacheKey(sceneDef, {}, {}, { repoRoot: tmpRepo });
    assert.notEqual(key3, key2, 'Cache key must invalidate when bare SvgIcon ID SVG asset changes');
  } finally {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
});

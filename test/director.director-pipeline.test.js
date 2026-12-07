import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PALETTE } from '../src/core/palette.js';
import { Composition } from '../src/core/composition.js';
import { excalidrawToSceneSpec, generateSceneModule } from '../src/bridge/excalidraw-codec.js';
import {
  DirectorValidationError,
  DirectorPipeline,
  DEFAULT_REPAIR_OPTIONS,
  validateDirectorBrief,
  briefToExcalidraw,
  briefToSceneBlueprint,
  briefToSceneModule,
  generateDirectorScene,
  repairSceneBlueprint,
  runDirectorPipeline,
  scoreRetentionPacing,
} from '../src/director/director-pipeline.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import { makeDirectorBrief } from './e2e/lib/fixtures.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

test('director-pipeline.js obeys browser-safety invariants (zero static node: imports, zero Math.random, zero Georgia)', async () => {
  const srcPath = path.join(REPO_ROOT, 'src', 'director', 'director-pipeline.js');
  const code = await fs.readFile(srcPath, 'utf8');

  assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(code), false, 'Must not contain top-level static node:* imports');
  assert.equal(/\bMath\.random\s*\(/.test(code), false, 'Must not use Math.random()');
  assert.equal(/\bGeorgia\b/i.test(code), false, 'Must not reference Georgia font');

  assert.equal(typeof DirectorValidationError, 'function');
  assert.equal(typeof DirectorPipeline, 'function');
  assert.equal(typeof validateDirectorBrief, 'function');
  assert.equal(typeof briefToExcalidraw, 'function');
  assert.equal(typeof briefToSceneBlueprint, 'function');
  assert.equal(typeof briefToSceneModule, 'function');
  assert.equal(generateDirectorScene, briefToSceneModule);
  assert.equal(typeof runDirectorPipeline, 'function');
});

test('validateDirectorBrief rejects malformed JSON, null, arrays, non-objects, and invalid metadata', () => {
  const invalidRootInputs = [
    '{ "id": broken',
    'null',
    '[]',
    null,
    [],
    42,
    true,
    undefined,
    'not json',
  ];
  for (const bad of invalidRootInputs) {
    assert.throws(
      () => validateDirectorBrief(bad),
      (err) => err instanceof DirectorValidationError && /json|brief|object|invalid/i.test(err.message),
      `Expected DirectorValidationError for root input: ${String(bad)}`,
    );
  }

  // Missing / blank required fields
  const fieldMutations = [
    ['missing-id', (b) => { delete b.id; }],
    ['blank-id', (b) => { b.id = '   '; }],
    ['missing-title', (b) => { delete b.title; }],
    ['blank-title', (b) => { b.title = '  \t '; }],
    ['missing-hookParadox', (b) => { delete b.hookParadox; }],
    ['empty-hookParadox', (b) => { b.hookParadox = ''; }],
    ['bad-language', (b) => { b.language = 'fr'; }],
    ['nonstring-language', (b) => { b.language = 123; }],
    ['fps-30', (b) => { b.fps = 30; }],
    ['fps-0', (b) => { b.fps = 0; }],
    ['dim-720p', (b) => { b.width = 1280; b.height = 720; }],
    ['neg-width', (b) => { b.width = -1920; }],
    ['missing-beats', (b) => { delete b.beats; }],
    ['empty-beats', (b) => { b.beats = []; }],
    ['empty-narration', (b) => { b.beats[0].narration = ''; }],
    ['whitespace-narration', (b) => { b.beats[0].narration = '   '; }],
  ];
  for (const [label, mutate] of fieldMutations) {
    const brief = makeDirectorBrief({ language: 'vi' });
    mutate(brief);
    assert.throws(
      () => validateDirectorBrief(brief),
      DirectorValidationError,
      `Expected DirectorValidationError for ${label}`,
    );
  }
});

test('validateDirectorBrief enforces accentBudget, beat pacing, R5 domain guard, and chapters', () => {
  // Accent budget rejections
  assert.throws(
    () => validateDirectorBrief(makeDirectorBrief({ accentBudget: ['#EAB308', '#60A5FA', '#F87171'] })),
    (err) => err instanceof DirectorValidationError && /accent/i.test(err.message),
  );
  assert.throws(
    () => validateDirectorBrief(makeDirectorBrief({ accentBudget: ['#FF00FF'] })),
    (err) => err instanceof DirectorValidationError && /palette|color/i.test(err.message),
  );
  assert.throws(
    () => validateDirectorBrief(makeDirectorBrief({ accentBudget: 'none' })),
    DirectorValidationError,
  );

  // Beat pacing rejections
  const base = makeDirectorBrief();
  const b0 = base.beats[0];
  const b1 = base.beats[1];

  const badBeatCases = [
    ['hook-after-10s', [{ ...b0, start: 10.5, end: 13.0 }]],
    ['negative-start', [{ ...b0, start: -1, end: 2 }]],
    ['inverted-beat', [{ ...b0, start: 4, end: 2 }]],
    ['equal-start-end', [{ ...b0, start: 2, end: 2 }]],
    ['overlapping-beats', [{ ...b0, start: 0, end: 3.5 }, { ...b1, start: 2.5, end: 5.0 }]],
    ['hold-over-8s', [{ ...b0, start: 0, end: 8.5 }]],
    ['empty-sfx', [{ ...b0, sfx: [] }]],
    ['missing-sfx', [{ ...b0, sfx: undefined }]],
  ];
  for (const [label, beats] of badBeatCases) {
    assert.throws(
      () => validateDirectorBrief(makeDirectorBrief({ beats })),
      DirectorValidationError,
      `Expected DirectorValidationError for ${label}`,
    );
  }

  // R5 domain guard
  for (const badDomain of ['general-nle-3d-lut', 'karaoke-auto', 'PowerPoint-Slop', 'card-grid-template']) {
    const brief = makeDirectorBrief();
    brief.domain = badDomain;
    assert.throws(
      () => validateDirectorBrief(brief),
      (err) => err instanceof DirectorValidationError && /domain|r5|slop/i.test(err.message),
      `Expected R5 domain rejection for "${badDomain}"`,
    );
  }

  // Chapters validation
  const badChapBrief = makeDirectorBrief({ chapters: [{ id: 'c1', title: 'OK', startSec: -1 }] });
  assert.throws(() => validateDirectorBrief(badChapBrief), DirectorValidationError);
});

test('validateDirectorBrief normalizes NFD Vietnamese text to NFC and accepts minimal monochrome + omitted language', () => {
  const nfdTitle = 'Đạo hàm & Tích phân — Ơ Ư Ả Ạ'.normalize('NFD');
  const nfdHook = 'Khi Δt tiến về 0, phép chia 0/0 hội tụ.'.normalize('NFD');
  const nfdChapter = 'NGHỊCH LÝ 0/0'.normalize('NFD');
  const nfdNarration = 'Đạo hàm tức thời bằng giới hạn thương số sai phân.'.normalize('NFD');

  const raw = {
    id: 'minimal-mono-vi',
    title: nfdTitle,
    fps: 60,
    width: 1920,
    height: 1080,
    hookParadox: nfdHook,
    accentBudget: [],
    chapters: [{ id: 'ch_01', title: nfdChapter, startSec: 0 }],
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0,
        end: 2.0,
        text: nfdNarration,
        sfx: ['chime'],
      },
    ],
  };

  const validated = validateDirectorBrief(JSON.stringify(raw));
  assert.equal(validated.language, 'vi');
  assert.deepEqual(validated.accentBudget, []);
  assert.equal(validated.title, nfdTitle.normalize('NFC'));
  assert.equal(validated.hookParadox, nfdHook.normalize('NFC'));
  assert.equal(validated.chapters[0].title, nfdChapter.normalize('NFC'));
  assert.equal(validated.beats[0].narration, nfdNarration.normalize('NFC'));
});

test('briefToExcalidraw & briefToSceneModule are deterministic, NFC-normalized, and obey palette/anti-slop rules', () => {
  const brief = makeDirectorBrief({ language: 'vi', accentBudget: ['#eab308', '#60a5fa'] });
  const boardA = briefToExcalidraw(brief);
  const boardB = briefToExcalidraw(brief);

  assert.equal(JSON.stringify(boardA), JSON.stringify(boardB), 'briefToExcalidraw must be deterministic');
  assert.equal(boardA.type, 'excalidraw');
  assert.equal(boardA.version, 2);
  assert.equal(boardA.source, 'fremion-studio');
  assert.equal(boardA.appState.viewBackgroundColor, '#060608');
  assert.equal(boardA.appState.theme, 'dark');
  assert.ok(boardA.elements.some((e) => e.type === 'frame' && e.width === 1920 && e.height === 1080));
  assert.equal(boardA.elements.some((e) => e.isDeleted === true), false);

  const serializedBoard = JSON.stringify(boardA);
  assert.equal(serializedBoard, serializedBoard.normalize('NFC'));

  // Monochrome brief produces zero chromatic accents in storyboard elements
  const monoBrief = makeDirectorBrief({ language: 'vi', accentBudget: [] });
  const monoBoard = briefToExcalidraw(monoBrief);
  const allowedMonoColors = new Set([
    PALETTE.inkPure.toLowerCase(),
    PALETTE.ink.toLowerCase(),
    PALETTE.inkMuted.toLowerCase(),
    PALETTE.inkDim.toLowerCase(),
    PALETTE.inkFaint.toLowerCase(),
    'transparent',
  ]);
  for (const el of monoBoard.elements) {
    if (el.strokeColor) {
      assert.ok(
        allowedMonoColors.has(el.strokeColor.toLowerCase()),
        `Unexpected chromatic strokeColor "${el.strokeColor}" on monochrome storyboard element "${el.id}"`,
      );
    }
  }

  const codeA = briefToSceneModule(brief);
  const codeB = generateDirectorScene(brief);
  assert.equal(codeA, codeB, 'briefToSceneModule must be deterministic');
  assert.equal(/\bMath\.random\s*\(/.test(codeA), false);
  assert.equal(/\bGeorgia\b/i.test(codeA), false);
  assert.equal(codeA, codeA.normalize('NFC'));
});

test('full brief -> .excalidraw -> excalidrawToSceneSpec -> generateSceneModule -> Composition registers chapters once and preserves SFX', async () => {
  const brief = makeDirectorBrief({ language: 'vi' });
  const storyboard = briefToExcalidraw(brief);
  const blueprint = excalidrawToSceneSpec(storyboard);
  const sceneSource = generateSceneModule(blueprint);

  assert.deepEqual(blueprint, briefToSceneBlueprint(brief));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-director-rt-'));
  try {
    const scenePath = path.join(tmpDir, 'director-scene.mjs');
    await fs.writeFile(scenePath, sceneSource, 'utf8');
    await execFileAsync(process.execPath, ['--check', scenePath], { windowsHide: true });

    const mod = await import(pathToFileURL(scenePath).href);
    const sceneDef = mod.default ?? mod;
    const comp = new Composition(sceneDef);
    assert.equal(comp.width, 1920);
    assert.equal(comp.height, 1080);
    assert.equal(comp.fps, 60);
    assert.ok(comp.durationInFrames >= 360, `Expected >= 360 frames for 6s brief, got ${comp.durationInFrames}`);

    const ctx = await comp.setup();
    comp.evaluate(0, ctx);
    comp.evaluate(180, ctx);
    comp.evaluate(300, ctx);

    const ch1Count = ctx.timeline.chapters.filter((c) => c.title === 'NGHỊCH LÝ 0/0').length;
    const ch2Count = ctx.timeline.chapters.filter((c) => c.title === 'CÁT TUYẾN HỘI TỤ').length;
    assert.equal(ch1Count, 1, `Expected chapter "NGHỊCH LÝ 0/0" registered once, got ${ch1Count}`);
    assert.equal(ch2Count, 1, `Expected chapter "CÁT TUYẾN HỘI TỤ" registered once, got ${ch2Count}`);
    assert.ok(ctx.timeline.sfxEvents.length >= 3, `Expected >= 3 sfxEvents, got ${ctx.timeline.sfxEvents.length}`);

    // Geometry-only pipeline audit + class wrapper check across monochrome & multi-beat briefs
    const pipeline = new DirectorPipeline({ auditMode: 'geometry' });
    const geoRes = await pipeline.run(brief);
    assert.equal(geoRes.auditReport.passed, true, `Geometry audit failed: ${JSON.stringify(geoRes.auditReport.violations)}`);
    assert.ok(geoRes.auditReport.metrics.minNegativeSpaceRatio >= 0.60);
    assert.ok(geoRes.auditReport.metrics.maxOverlapAreaPx <= 4);

    const monoRes = await runDirectorPipeline(
      makeDirectorBrief({ id: 'mono-geo', language: 'vi', accentBudget: [] }),
      { auditMode: 'geometry' },
    );
    assert.equal(monoRes.auditReport.passed, true);

    const threeBeatNonAmber = makeDirectorBrief({
      id: 'three-beat-non-amber',
      language: 'en',
      accentBudget: ['#60A5FA', '#F87171'],
      chapters: [
        { id: 'ch_01', title: 'THE 0/0 PARADOX', startSec: 0.0 },
        { id: 'ch_02', title: 'CONVERGENCE', startSec: 1.8 },
      ],
      beats: [
        {
          id: 'beat_01',
          chapter: 'ch_01',
          start: 0.0,
          end: 1.8,
          narration: 'Divide zero distance by zero time and arithmetic breaks down.',
          visualIntent: 'Center equation v = Δs/Δt = 0/0',
          sfx: ['subDrop'],
        },
        {
          id: 'beat_02',
          chapter: 'ch_02',
          start: 1.8,
          end: 3.2,
          narration: 'As the interval shrinks toward zero, the secant converges to the tangent.',
          visualIntent: 'Plot s(t) = t^2 with converging secant',
          sfx: ['whoosh'],
        },
        {
          id: 'beat_03',
          chapter: 'ch_02',
          start: 3.2,
          end: 4.5,
          narration: 'The derivative is the exact limit of that ratio.',
          visualIntent: 'Display limit formula v(t) = lim Δs/Δt',
          sfx: ['chime'],
        },
      ],
    });
    const threeRes = await runDirectorPipeline(threeBeatNonAmber, { auditMode: 'geometry' });
    assert.equal(threeRes.auditReport.passed, true);

    const noAuditRes = await runDirectorPipeline(brief, { audit: false });
    assert.equal(noAuditRes.auditReport, null);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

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

test('runDirectorPipeline passes real 2-pass runVisualAudit in Headless Chrome CDP with zero leaks', async (t) => {
  const toolchain = await resolveToolchain();
  if (!toolchain.browser?.ok) {
    t.skip('No Chrome/Edge browser binary available for CDP visual audit');
    return;
  }

  const baseTmp = os.tmpdir();
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, 'fm-director-cdp-'));

  try {
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;

    const brief = makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308', '#60A5FA'] });
    const result = await runDirectorPipeline(brief, {
      chromePath: toolchain.browser.path,
      sampleCount: 5,
    });

    assert.ok(result.auditReport, 'Missing auditReport');
    assert.equal(
      result.auditReport.passed,
      true,
      `Expected passed=true, got violations: ${JSON.stringify(result.auditReport.violations)}`,
    );
    assert.ok(
      result.auditReport.metrics.minContrast >= 4.5,
      `Expected minContrast >= 4.5, got ${result.auditReport.metrics.minContrast}`,
    );
    assert.ok(
      result.auditReport.metrics.minNegativeSpaceRatio >= 0.60,
      `Expected minNegativeSpaceRatio >= 0.60, got ${result.auditReport.metrics.minNegativeSpaceRatio}`,
    );
    assert.ok(
      result.auditReport.metrics.maxOverlapAreaPx <= 4,
      `Expected maxOverlapAreaPx <= 4, got ${result.auditReport.metrics.maxOverlapAreaPx}`,
    );

    const remainingEntries = await fs.readdir(isolatedTmp);
    const leakedDirs = remainingEntries.filter((e) => e.startsWith('fremion-audit-'));
    const leakedProcs = await findChromeProcsByMarker(path.basename(isolatedTmp));
    assert.deepEqual(leakedDirs, [], 'Must not leak fremion-audit-* temp directories');
    assert.deepEqual(leakedProcs, [], 'Must not leak Chrome/Edge child processes');
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = prevTemp;
    if (prevTmp === undefined) delete process.env.TMP;
    else process.env.TMP = prevTmp;
    await fs.rm(isolatedTmp, { recursive: true, force: true });
  }
});

test('DirectorValidationError and pipeline APIs safely handle null and primitive options', async () => {
  for (const opts of [null, undefined, 42, 'bad', true]) {
    const err = new DirectorValidationError('bad brief', opts);
    assert.equal(err.name, 'DirectorValidationError');
    assert.equal(err.message, 'bad brief');
    assert.equal(err.field, undefined);
  }

  const brief = makeDirectorBrief({ language: 'vi' });
  for (const opts of [null, 42, 'str']) {
    const board = briefToExcalidraw(brief, opts);
    assert.equal(board.type, 'excalidraw');
    assert.equal(board.version, 2);

    const bp = briefToSceneBlueprint(brief, opts);
    assert.equal(bp.id, brief.id);

    const modSrc = briefToSceneModule(brief, opts);
    assert.ok(modSrc.includes('export async function setup'));

    const pipe = new DirectorPipeline(opts);
    const pipeBoard = pipe.toExcalidraw(brief, opts);
    assert.equal(pipeBoard.version, 2);
    const pipeBp = pipe.toSceneBlueprint(brief, opts);
    assert.equal(pipeBp.id, brief.id);
    const pipeMod = pipe.toSceneModule(brief, opts);
    assert.ok(pipeMod.includes('export async function setup'));
  }

  // runDirectorPipeline with null options when browser is available (or check geometry via DirectorPipeline)
  const tc = await resolveToolchain();
  if (tc.browser?.ok) {
    const baseTmp = os.tmpdir();
    const prevTemp = process.env.TEMP;
    const prevTmp = process.env.TMP;
    const prevTmpDir = process.env.TMPDIR;
    const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, 'fm-dir-nullopts-'));
    try {
      process.env.TEMP = isolatedTmp;
      process.env.TMP = isolatedTmp;
      process.env.TMPDIR = isolatedTmp;

      const resNull = await runDirectorPipeline(brief, null);
      assert.equal(resNull.auditReport.passed, true);
      const resPrim = await new DirectorPipeline(null).run(brief, 123);
      assert.equal(resPrim.auditReport.passed, true);

      const remainingEntries = await fs.readdir(isolatedTmp);
      assert.deepEqual(remainingEntries.filter((e) => e.startsWith('fremion-audit-')), []);
      assert.deepEqual(await findChromeProcsByMarker(path.basename(isolatedTmp)), []);
    } finally {
      if (prevTemp === undefined) delete process.env.TEMP;
      else process.env.TEMP = prevTemp;
      if (prevTmp === undefined) delete process.env.TMP;
      else process.env.TMP = prevTmp;
      if (prevTmpDir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmpDir;
      await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    }
  } else {
    const resNull = await runDirectorPipeline(brief, { auditMode: 'geometry' });
    assert.equal(resNull.auditReport.passed, true);
  }
});

test('repairSceneBlueprint & runDirectorPipeline validate bounds and resolve overlap/clipping/margin/contrast/negative-space/accent-budget', async () => {
  assert.equal(Object.isFrozen(DEFAULT_REPAIR_OPTIONS), true);
  assert.ok(DEFAULT_REPAIR_OPTIONS.dimOpacity <= 0.15);

  const brief = makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308', '#60A5FA'] });
  const bp = briefToSceneBlueprint(brief);
  assert.throws(() => repairSceneBlueprint(null, {}), TypeError);
  await assert.rejects(() => runDirectorPipeline(brief, { maxIterations: 0, auditMode: 'geometry' }), RangeError);
  await assert.rejects(() => runDirectorPipeline(brief, { minFontSize: 0, auditMode: 'geometry' }), RangeError);
  await assert.rejects(() => runDirectorPipeline(brief, { dimOpacity: 0.18, auditMode: 'geometry' }), RangeError);
  await assert.rejects(() => runDirectorPipeline(brief, { auditFn: 'bad', auditMode: 'geometry' }), TypeError);

  const board = briefToExcalidraw(brief);
  const focal = board.elements.find((e) => e.id === 'beat_01_focal');
  board.elements.push({
    id: 'unit_overlap',
    type: 'text',
    x: focal.x + 10,
    y: focal.y + 10,
    width: focal.width,
    height: focal.height,
    angle: 0,
    strokeColor: '#F5F5F7',
    backgroundColor: 'transparent',
    opacity: 100,
    text: 'Chồng lấn hình học'.normalize('NFC'),
    originalText: 'Chồng lấn hình học'.normalize('NFC'),
    fontSize: 28,
    fontFamily: 1,
    textAlign: 'center',
    verticalAlign: 'middle',
    containerId: null,
    frameId: 'frame_shot_1',
    boundElements: null,
    seed: 42,
    version: 1,
    isDeleted: false,
    customData: { fremion: { nodeType: 'TextNode', nodeId: 'unit_overlap', beatId: 'beat_01', enterAt: 0, duration: 0.2, initialOpacity: 1, targetOpacity: 1 } },
  });

  let curBp = excalidrawToSceneSpec(board);
  const snapBefore = JSON.stringify(curBp);
  let curSrc = generateSceneModule(curBp);
  const evalGeo = async (src) => {
    const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
    const def = mod.default ?? mod;
    const comp = new Composition(def);
    const ctx = await comp.setup();
    return auditSceneGeometry(ctx.stage, ctx.timeline, [0], { evaluateFrame: (f) => comp.evaluate(f, ctx) });
  };
  let rep = await evalGeo(curSrc);
  assert.equal(rep.passed, false);
  const repaired = repairSceneBlueprint(curBp, rep);
  assert.equal(JSON.stringify(curBp), snapBefore, 'repairSceneBlueprint must be immutable');
  curSrc = generateSceneModule(repaired);
  rep = await evalGeo(curSrc);
  assert.equal(rep.passed, true, `Expected overlap repair to pass: ${JSON.stringify(rep.violations)}`);

  // Escalation & anti-stall tests
  const stalled = await runDirectorPipeline(brief, {
    maxIterations: 4,
    auditMode: 'geometry',
    auditFn: async () => ({
      passed: false,
      sampledFrames: [0],
      violations: [{ frame: 0, severity: 'error', rule: 'clipping', nodeIds: ['nonexistent_node'] }],
      metrics: { minContrast: 16, minNegativeSpaceRatio: 0.7, maxOverlapAreaPx: 0 },
      geometryPerFrame: [],
    }),
  });
  assert.equal(stalled.passed, false);
  assert.equal(stalled.escalated, true);
  assert.equal(stalled.escalationReport?.reason, 'no-op-repair-stalled');

  const noRepair = await runDirectorPipeline(brief, {
    selfRepair: false,
    auditMode: 'geometry',
    auditFn: async () => ({
      passed: false,
      sampledFrames: [0],
      violations: [{ frame: 0, severity: 'error', rule: 'contrast', nodeIds: ['beat_01_focal'] }],
      metrics: { minContrast: 1.2, minNegativeSpaceRatio: 0.7, maxOverlapAreaPx: 0 },
      geometryPerFrame: [],
    }),
  });
  assert.equal(noRepair.passed, false);
  assert.equal(noRepair.escalated, false);
  assert.equal(noRepair.iterations, 1);
  assert.deepEqual(noRepair.repairHistory, []);

  assert.ok(bp.nodes.length >= 1);
});

test('scoreRetentionPacing supports Timeline instances with Map beats identically to brief arrays', async () => {
  const brief = makeDirectorBrief({
    language: 'vi',
    beats: [
      { id: 'b1', chapter: 'ch_01', start: 0.0, end: 2.2, narration: 'Câu mở đầu nghịch lý.', visualIntent: 'Eq 1', sfx: ['subDrop'] },
      { id: 'b2', chapter: 'ch_01', start: 2.2, end: 5.5, narration: 'Biến đổi liên tục.', visualIntent: 'Eq 2', sfx: ['whoosh'] },
      { id: 'b3', chapter: 'ch_02', start: 5.5, end: 7.8, narration: 'Hội tụ giới hạn.', visualIntent: 'Eq 3', sfx: ['chime'] },
    ],
  });
  const { Timeline } = await import('../src/core/timeline.js');
  const tl = new Timeline({ fps: 60, duration: 7.8 });
  tl.loadBeats(brief);
  tl.sfx('subDrop', 0.0, { volume: 0.3 });
  tl.sfx('whoosh', 2.2, { volume: 0.3 });
  tl.sfx('chime', 5.5, { volume: 0.3 });

  const briefScore = scoreRetentionPacing(brief);
  const tlScore = scoreRetentionPacing(tl);
  assert.ok(tl.beats instanceof Map);
  assert.equal(tlScore.metrics.meanBeatSec, briefScore.metrics.meanBeatSec);
  assert.equal(tlScore.metrics.beatDurationCv, briefScore.metrics.beatDurationCv);
  assert.ok(tlScore.score >= 85, `Expected Timeline pacing >= 85, got ${tlScore.score}`);
});

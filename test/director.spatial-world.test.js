import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { Composition } from '../src/core/composition.js';
import { applyLayoutSidecar } from '../src/studio/server.js';
import { excalidrawToSceneSpec } from '../src/bridge/excalidraw-codec.js';
import {
  SPATIAL_LAYOUT_PRESETS,
  DEFAULT_SPATIAL_OPTIONS,
  SpatialWorld,
  CameraJourney,
  briefToSpatialWorld,
  briefToSpatialExcalidraw,
  directorV2SceneModule,
  runDirectorV2Pipeline,
} from '../src/director/spatial-world.js';
import * as DirectorPipelineMod from '../src/director/director-pipeline.js';
import {
  DirectorValidationError,
  DirectorPipeline,
  validateDirectorBrief,
  repairSceneBlueprint,
} from '../src/director/director-pipeline.js';
import { makeDirectorBrief } from './e2e/lib/fixtures.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function assertZonesNonOverlapping(zones) {
  for (let i = 0; i < zones.length; i++) {
    const a = zones[i];
    const aL = a.x - a.width * 0.5;
    const aR = a.x + a.width * 0.5;
    const aT = a.y - a.height * 0.5;
    const aB = a.y + a.height * 0.5;
    for (let j = i + 1; j < zones.length; j++) {
      const b = zones[j];
      const bL = b.x - b.width * 0.5;
      const bR = b.x + b.width * 0.5;
      const bT = b.y - b.height * 0.5;
      const bB = b.y + b.height * 0.5;
      const ox = Math.min(aR, bR) - Math.max(aL, bL);
      const oy = Math.min(aB, bB) - Math.max(aT, bT);
      assert.equal(
        ox > 1e-6 && oy > 1e-6,
        false,
        `Zones "${a.id}" and "${b.id}" overlap by (${ox}, ${oy})`,
      );
    }
  }
}

test('Law 1/4/6 & circular import safety: spatial-world.js and director-pipeline.js re-exports', async () => {
  const swPath = path.join(REPO_ROOT, 'src', 'director', 'spatial-world.js');
  const dpPath = path.join(REPO_ROOT, 'src', 'director', 'director-pipeline.js');
  const swCode = await fs.readFile(swPath, 'utf8');
  const dpCode = await fs.readFile(dpPath, 'utf8');

  for (const [name, code] of [['spatial-world.js', swCode], ['director-pipeline.js', dpCode]]) {
    assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(code), false, `${name} must have zero static node:* imports`);
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${name} must have zero Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(code), false, `${name} must have zero Date.now()`);
    assert.equal(/\b_nextId\b/.test(code), false, `${name} must have zero module-global _nextId`);
    assert.equal(/\bGeorgia\b/i.test(code), false, `${name} must have zero Georgia font references`);
  }

  assert.deepEqual(SPATIAL_LAYOUT_PRESETS, ['serpentine', 'horizontal-strip', 'grid', 'spiral']);
  assert.equal(Object.isFrozen(SPATIAL_LAYOUT_PRESETS), true);
  assert.equal(Object.isFrozen(DEFAULT_SPATIAL_OPTIONS), true);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.layout, 'serpentine');
  assert.equal(DEFAULT_SPATIAL_OPTIONS.zoneWidth, 1920);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.zoneHeight, 1080);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.gutterX, 640);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.gutterY, 420);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.columns, 3);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.transitionRatio, 0.28);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.minTransitionSec, 0.45);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.maxTransitionSec, 1.40);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.dwellDriftAmp, 5.0);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.dwellDriftSpeed, 0.42);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.ease, 'power3.inOut');
  assert.equal(DEFAULT_SPATIAL_OPTIONS.panSfx, 'whoosh');
  assert.equal(DEFAULT_SPATIAL_OPTIONS.pathArcRatio, 0.12);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.overviewZoomMin, 0.12);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.overviewZoomMax, 0.45);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.autoTransformMath, true);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.useTransitionSeries, false);
  assert.equal(DEFAULT_SPATIAL_OPTIONS.includeOverviewOutro, true);

  assert.equal(DirectorPipelineMod.SPATIAL_LAYOUT_PRESETS, SPATIAL_LAYOUT_PRESETS);
  assert.equal(DirectorPipelineMod.DEFAULT_SPATIAL_OPTIONS, DEFAULT_SPATIAL_OPTIONS);
  assert.equal(DirectorPipelineMod.SpatialWorld, SpatialWorld);
  assert.equal(DirectorPipelineMod.CameraJourney, CameraJourney);
  assert.equal(DirectorPipelineMod.briefToSpatialWorld, briefToSpatialWorld);
  assert.equal(DirectorPipelineMod.briefToSpatialExcalidraw, briefToSpatialExcalidraw);
  assert.equal(DirectorPipelineMod.directorV2SceneModule, directorV2SceneModule);
  assert.equal(DirectorPipelineMod.runDirectorV2Pipeline, runDirectorV2Pipeline);
});

test('SpatialWorld presets, zero-overlap placement, overview camera bounds, NFC & loud errors', () => {
  const specs = Array.from({ length: 5 }, (_, i) => ({
    id: `zone_0${i + 1}`,
    label: `Chương ${i + 1}: Đạo hàm`.normalize('NFD'),
    beatIds: [`beat_0${i + 1}`],
  }));

  for (const layout of SPATIAL_LAYOUT_PRESETS) {
    const world = new SpatialWorld({ layout });
    world.autoPlaceZones(specs);
    const zones = world.listZones();
    assert.equal(zones.length, 5);
    assertZonesNonOverlapping(zones);
    for (const z of zones) {
      assert.equal(z.label, z.label.normalize('NFC'));
    }

    const overview = world.computeOverviewCamera();
    assert.ok(overview.zoom >= DEFAULT_SPATIAL_OPTIONS.overviewZoomMin);
    assert.ok(overview.zoom <= DEFAULT_SPATIAL_OPTIONS.overviewZoomMax);
    assert.ok(overview.padding >= 140);
    assert.equal(typeof world.getZone('zone_01')?.id, 'string');
    assert.equal(world.getZone('missing_zone'), null);

    const json = world.toJSON();
    assert.equal(json.zones.length, 5);
    assert.equal(json.overviewCamera.zoom, overview.zoom);
  }

  // Serpentine 5-zone exact coordinates matching ADR-014 §6.2
  const serp = new SpatialWorld({ layout: 'serpentine' }).autoPlaceZones(specs);
  const serpCoords = serp.listZones().map((z) => [z.x, z.y]);
  assert.deepEqual(serpCoords, [
    [-2560, -750],
    [0, -750],
    [2560, -750],
    [1280, 750],
    [-1280, 750],
  ]);

  // Manual overlap & validation errors
  const manual = new SpatialWorld();
  manual.addZone({ id: 'z_a', x: 0, y: 0, width: 1920, height: 1080 });
  assert.throws(() => manual.addZone(null), TypeError);
  assert.throws(() => manual.addZone([]), TypeError);
  assert.throws(() => manual.addZone({ id: 'z_bad_dim', x: 3000, y: 0, width: 0, height: 100 }), RangeError);
  assert.throws(() => manual.addZone({ id: 'z_bad_nan', x: NaN, y: 0 }), RangeError);
  assert.throws(() => manual.addZone({ id: 'z_bad_zoom', x: 3000, y: 0, zoom: 0.05 }), RangeError);
  assert.throws(() => manual.addZone({ id: 'z_a', x: 3000, y: 0 }), RangeError);
  assert.throws(
    () => manual.addZone({ id: 'z_overlap', x: 500, y: 0, width: 1920, height: 1080 }),
    RangeError,
  );
  manual.addZone({ id: 'z_overlap_ok', x: 500, y: 0, width: 1920, height: 1080 }, { allowZoneOverlap: true });
  assert.equal(manual.listZones().length, 2);
});

test('CameraJourney logarithmic zoom midpoint, Bezier pathArc, dwell drift, seek-invariance & loud errors', () => {
  const journey = new CameraJourney();
  journey.addWaypoint({
    id: 'wp0',
    at: 0,
    flightDuration: 0,
    dwellDuration: 2.0,
    x: -2560,
    y: 0,
    zoom: 0.25,
    ease: 'linear',
    driftAmp: 5.0,
    driftSpeed: 0.42,
  });
  journey.addWaypoint({
    id: 'wp1',
    at: 2.0,
    flightDuration: 2.0,
    dwellDuration: 2.0,
    x: 0,
    y: 0,
    zoom: 1.0,
    ease: 'linear',
    pathArc: 200,
    driftAmp: 5.0,
    driftSpeed: 0.42,
    dwellZoomDelta: 0.04,
    sfx: 'whoosh',
  });

  // Midpoint t = 3.0 -> u = 0.5, e = 0.5:
  // log zoom midpoint sqrt(0.25 * 1.0) = 0.5; Bezier perpendicular bulge = 0.5 * 200 = 100; driftAmp = 0
  const mid = journey.evaluateAt(3.0);
  assert.equal(mid.phase, 'flight');
  assert.ok(Math.abs(mid.zoom - 0.5) < 1e-6, `Expected log zoom midpoint 0.5, got ${mid.zoom}`);
  assert.ok(Math.abs(mid.x - (-1280)) < 1e-6, `Expected x = -1280, got ${mid.x}`);
  assert.ok(Math.abs(mid.y - 100) < 1e-6, `Expected Bezier arc y = 100, got ${mid.y}`);
  assert.ok(Math.abs(mid.driftAmp) < 1e-6, `Expected driftAmp attenuated to 0 at mid-flight, got ${mid.driftAmp}`);

  // Mid-dwell t = 5.0 -> full driftAmp + gentle zoom push
  const dwell = journey.evaluateAt(5.0);
  assert.equal(dwell.phase, 'dwell');
  assert.equal(dwell.driftAmp, 5.0);
  assert.ok(Math.abs(dwell.zoom - 1.02) < 1e-6, `Expected dwellZoomDelta 1.02, got ${dwell.zoom}`);

  // Timeline seek-invariance: 0 -> 300 -> 120 -> 300 (60fps, t=5s is frame 300)
  const cam = new Camera({ seed: 1337 });
  const tl = new Timeline({ fps: 60, seed: 1337, duration: 6 });
  tl.registerCamera(cam);
  journey.schedule(tl, cam);
  tl.bake();

  tl.evaluateFrame(0);
  const snap0 = { x: cam.x, y: cam.y, zoom: cam.zoom, driftAmp: cam.driftAmp };
  assert.equal(snap0.x, -2560);
  assert.equal(snap0.zoom, 0.25);

  tl.evaluateFrame(300);
  const snap300A = {
    x: cam.x,
    y: cam.y,
    zoom: cam.zoom,
    rotation: cam.rotation,
    driftAmp: cam.driftAmp,
    driftSpeed: cam.driftSpeed,
    mat: cam.getTransformMatrix(1920, 1080, 300 / 60),
  };

  tl.evaluateFrame(120);
  tl.evaluateFrame(300);
  const snap300B = {
    x: cam.x,
    y: cam.y,
    zoom: cam.zoom,
    rotation: cam.rotation,
    driftAmp: cam.driftAmp,
    driftSpeed: cam.driftSpeed,
    mat: cam.getTransformMatrix(1920, 1080, 300 / 60),
  };
  assert.deepEqual(snap300B, snap300A);
  assert.ok(tl.sfxEvents.some((ev) => ev.preset === 'whoosh'));

  // Loud validation errors
  const bad = new CameraJourney();
  assert.throws(() => bad.addWaypoint(null), TypeError);
  assert.throws(() => bad.addWaypoint({ at: 0, zoom: 0.05 }), RangeError);
  assert.throws(() => bad.addWaypoint({ at: 0, zoom: 10.5 }), RangeError);
  assert.throws(() => bad.addWaypoint({ at: 0, flightDuration: -0.1, zoom: 1 }), RangeError);
  assert.throws(() => bad.addWaypoint({ at: 0, dwellDuration: -1, zoom: 1 }), RangeError);
  assert.throws(() => bad.addWaypoint({ at: 0, x: Infinity, zoom: 1 }), RangeError);
  assert.throws(() => bad.addWaypoint({ at: 0, zoom: 1, ease: 'nonexistent.ease' }), Error);

  bad.addWaypoint({ at: 2.0, flightDuration: 1.0, dwellDuration: 1.0, zoom: 1 });
  assert.throws(() => bad.addWaypoint({ at: 1.5, zoom: 1 }), RangeError);
  assert.throws(() => bad.addWaypoint({ at: 2.5, zoom: 1 }), RangeError);
});

test('validateDirectorBrief spatialZone & allowStaticHold, briefToSpatialWorld TransformMatchingMath & briefToSpatialExcalidraw round-trip', () => {
  const nfdZone = 'khu_vực_đạo_hàm'.normalize('NFD');
  const brief = makeDirectorBrief({
    language: 'vi',
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        spatialZone: nfdZone,
        allowStaticHold: false,
        start: 0.0,
        end: 3.0,
        narration: 'Xét thương số sai phân tiến với khoảng h tiến về 0.'.normalize('NFD'),
        latex: '\\frac{(x+h)^2 - x^2}{h}',
        sfx: ['subDrop'],
      },
      {
        id: 'beat_02',
        chapter: 'ch_02',
        start: 3.0,
        end: 6.0,
        narration: 'Khai triển tử số và rút gọn thừa số h chung.'.normalize('NFC'),
        latex: '\\frac{2xh + h^2}{h} = 2x + h',
        sfx: ['whoosh'],
      },
    ],
  });

  const validated = validateDirectorBrief(brief);
  assert.equal(validated.beats[0].spatialZone, nfdZone.normalize('NFC'));
  assert.equal(validated.beats[0].allowStaticHold, false);

  assert.throws(
    () => validateDirectorBrief({ ...makeDirectorBrief(), allowStaticHold: 'yes' }),
    DirectorValidationError,
  );
  assert.throws(
    () => validateDirectorBrief({ ...brief, beats: [{ ...brief.beats[0], spatialZone: '   ' }] }),
    DirectorValidationError,
  );

  const spatial = briefToSpatialWorld(brief);
  assert.equal(spatial.zones.length, 2);
  assertZonesNonOverlapping(spatial.zones);
  assert.equal(spatial.mathMorphs.length, 1);
  assert.equal(spatial.mathMorphs[0].fromBeatId, 'beat_01');
  assert.equal(spatial.mathMorphs[0].toBeatId, 'beat_02');
  assert.ok(spatial.mathMorphs[0].sharedTokens.length >= 2);
  assert.equal(spatial.brief.beats[1].transformMath.source, '\\frac{(x+h)^2 - x^2}{h}');

  // Excalidraw v2 spatial export + round-trip via excalidrawToSceneSpec
  const board = briefToSpatialExcalidraw(brief);
  assert.equal(board.type, 'excalidraw');
  assert.equal(board.version, 2);
  const frames = board.elements.filter((e) => e.type === 'frame');
  assert.equal(frames.length, 2);
  assert.ok(frames.every((f) => f.customData?.fremion?.worldFrame === true));
  assert.ok(board.appState?.fremionSpatialWorld);
  assert.equal(board.appState.fremionSpatialWorld.zones.length, 2);

  const spec = excalidrawToSceneSpec(board);
  const groupNodes = spec.nodes.filter((n) => n.nodeType === 'Group');
  assert.equal(groupNodes.length, 2);
  assert.ok(groupNodes.every((g) => g.fremion?.worldFrame === true));
  assert.equal(groupNodes[0].props.stageOffsetX, spatial.zones[0].x);
  assert.equal(groupNodes[1].props.stageOffsetX, spatial.zones[1].x);
});

test('directorV2SceneModule emits browser-safe NFC ESM with SpatialWorld, CameraJourney, TimelineRuler, MockSilentVoiceAdapter, optional local/choreo/TransitionSeries', async () => {
  const brief = makeDirectorBrief({
    language: 'vi',
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0.0,
        end: 3.0,
        narration: 'Đạo hàm tại một điểm là độ dốc tiếp tuyến.'.normalize('NFD'),
        latex: '\\frac{(x+h)^2 - x^2}{h}',
        sfx: ['subDrop'],
      },
      {
        id: 'beat_02',
        chapter: 'ch_02',
        start: 3.0,
        end: 6.0,
        narration: 'Khi h tiến về không, biểu thức hội tụ về 2x.'.normalize('NFC'),
        latex: '2x + h \\to 2x',
        sfx: ['whoosh'],
      },
    ],
  });

  const codeDefault = directorV2SceneModule(brief);
  assert.equal(codeDefault, codeDefault.normalize('NFC'));
  assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(codeDefault), false);
  assert.equal(/\bMath\.random\s*\(/.test(codeDefault), false);
  assert.equal(/\bDate\.now\s*\(/.test(codeDefault), false);
  assert.equal(/\bGeorgia\b/i.test(codeDefault), false);
  assert.ok(codeDefault.includes('TransformMatchingMath'));
  assert.ok(codeDefault.includes('CameraJourney'));
  assert.ok(codeDefault.includes('TimelineRuler'));
  assert.ok(codeDefault.includes('MockSilentVoiceAdapter'));
  assert.equal(codeDefault.includes('loadLocalVoiceoverAdapter'), false);
  assert.ok(codeDefault.includes('timeline.choreograph'));

  const codeOptional = directorV2SceneModule(brief, {
    voiceover: 'local-optional',
    useTransitionSeries: true,
  });
  assert.ok(codeOptional.includes('loadLocalVoiceoverAdapter'));
  assert.ok(codeOptional.includes('createTransitionSeries'));
  assert.equal(codeOptional.includes('trOverlay_'), false, 'useTransitionSeries must not emit hollow trOverlay_* groups');
  assert.equal(codeOptional.includes('tr_overlay_'), false, 'useTransitionSeries must not emit hollow tr_overlay_* backdrops');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-spatial-v2-'));
  try {
    const scenePath = path.join(tmpDir, 'spatial-scene.mjs');
    await fs.writeFile(scenePath, codeDefault, 'utf8');
    await execFileAsync(process.execPath, ['--check', scenePath], { windowsHide: true });

    const mod = await import(pathToFileURL(scenePath).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup({ voiceoverDir: path.join(tmpDir, 'vo') });

    const zoneGroups = ctx.stage.root.children.filter((n) => n.meta?.spatialZone);
    assert.equal(zoneGroups.length, 2);
    assert.ok(ctx.stage.hud.children.some((n) => n.type === 'TimelineRuler'));
    assert.equal(ctx.timeline.voiceTracks.length, 2);

    comp.evaluate(0, ctx);
    const xAt0 = ctx.camera.x;
    comp.evaluate(240, ctx);
    assert.notEqual(ctx.camera.x, xAt0);

    // Non-hollow TransitionSeries zone attachments verification
    const trScenePath = path.join(tmpDir, 'spatial-tr-scene.mjs');
    await fs.writeFile(trScenePath, codeOptional, 'utf8');
    await execFileAsync(process.execPath, ['--check', trScenePath], { windowsHide: true });

    const trMod = await import(pathToFileURL(trScenePath).href);
    const trComp = new Composition(trMod.default ?? trMod);
    const trCtx = await trComp.setup({ voiceoverDir: path.join(tmpDir, 'vo-tr') });

    assert.equal(trCtx.series.length, 1);
    const trSeries = trCtx.series[0];
    assert.equal(trSeries.sequences.length, 2);
    assert.equal(trSeries.transitions.length, 1);
    const trZones = trCtx.stage.root.children.filter((n) => n.meta?.spatialZone);
    assert.equal(trZones.length, 2, 'Stage must contain only the 2 real zone Groups, zero hollow overlay Groups');
    for (let i = 0; i < trSeries.sequences.length; i++) {
      const seqNode = trSeries.sequences[i].node;
      assert.strictEqual(seqNode, trZones[i], `TransitionSeries sequence[${i}] must bind real zone Group`);
      assert.ok(seqNode.children.length > 0, `TransitionSeries zone[${i}] must have non-empty content children`);
    }

    const trMidFrame = Math.floor((trSeries.transitions[0].startFrame + trSeries.transitions[0].endFrame) * 0.5);
    trComp.evaluate(0, trCtx);
    assert.equal(trZones[0].visible, true);
    assert.equal(trZones[1].visible, false);
    trComp.evaluate(trMidFrame, trCtx);
    assert.equal(trZones[0].visible, true);
    assert.equal(trZones[1].visible, true);
    assert.ok(trZones[0].opacity > 0 && trZones[0].opacity < 1, `Expected crossfade prev opacity in (0,1), got ${trZones[0].opacity}`);
    assert.ok(trZones[1].opacity > 0 && trZones[1].opacity < 1, `Expected crossfade next opacity in (0,1), got ${trZones[1].opacity}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('runDirectorV2Pipeline, DirectorPipeline v2 methods & Priority 6 visual-momentum repair', async () => {
  const brief = makeDirectorBrief({ language: 'vi' });

  // 1. Direct repairSceneBlueprint Priority 6 (visual-momentum warning + error)
  const bpNoDrift = {
    id: brief.id,
    width: 1920,
    height: 1080,
    fps: 60,
    durationInFrames: 600,
    brief,
    camera: { x: 0, y: 0, zoom: 1, driftAmp: 0, driftSpeed: 0 },
    spatialWorld: {
      waypoints: [{ id: 'wp_01', at: 0, flightDuration: 0, dwellDuration: 10, x: 0, y: 0, zoom: 1, driftAmp: 0, driftSpeed: 0 }],
    },
    nodes: [],
  };
  const bpBefore = JSON.stringify(bpNoDrift);
  const repairedDrift = repairSceneBlueprint(bpNoDrift, {
    passed: false,
    violations: [{ frame: 0, severity: 'warning', rule: 'visual-momentum', nodeIds: [] }],
  });
  assert.equal(JSON.stringify(bpNoDrift), bpBefore, 'repairSceneBlueprint must not mutate input');
  assert.equal(repairedDrift.camera.driftAmp, 5);
  assert.equal(repairedDrift.camera.driftSpeed, 0.42);
  assert.equal(repairedDrift.spatialWorld.waypoints[0].driftAmp, 5);

  const repairedPush = repairSceneBlueprint(repairedDrift, {
    passed: false,
    violations: [{ frame: 0, severity: 'error', rule: 'visual-momentum', nodeIds: [] }],
  });
  assert.equal(repairedPush.camera.dwellZoomDelta, 0.03);
  assert.equal(repairedPush.spatialWorld.waypoints[0].dwellZoomDelta, 0.03);

  // 2. Closed-loop runDirectorV2Pipeline with injected visual-momentum auditFn
  let calls = 0;
  const repairedRun = await runDirectorV2Pipeline(brief, {
    maxIterations: 3,
    auditFn: async ({ blueprint, sceneSource }) => {
      calls++;
      assert.ok(sceneSource.includes('CameraJourney'));
      if (calls === 1) {
        return {
          passed: false,
          sampledFrames: [0],
          violations: [{ frame: 0, severity: 'warning', rule: 'visual-momentum', nodeIds: [] }],
          metrics: { minContrast: 16, minNegativeSpaceRatio: 0.75, maxOverlapAreaPx: 0 },
          geometryPerFrame: [],
        };
      }
      assert.ok(blueprint.camera.dwellZoomDelta >= 0.03 || blueprint.camera.driftAmp >= 5);
      return {
        passed: true,
        sampledFrames: [0],
        violations: [],
        metrics: { minContrast: 16, minNegativeSpaceRatio: 0.75, maxOverlapAreaPx: 0 },
        geometryPerFrame: [],
      };
    },
  });
  assert.equal(repairedRun.passed, true);
  assert.equal(repairedRun.iterations, 2);
  assert.equal(repairedRun.repairHistory.length, 1);

  // 3. Full geometry audit via DirectorPipeline v2 methods
  const pipe = new DirectorPipeline({ auditMode: 'geometry', sampleCount: 6 });
  const sw = pipe.toSpatialWorld(brief);
  assert.equal(sw.zones.length, 2);
  const src = pipe.toDirectorV2Scene(brief);
  assert.ok(src.includes('SpatialWorld'));

  const v2Res = await pipe.runV2(brief);
  assert.equal(
    v2Res.passed,
    true,
    `Expected DirectorPipeline.runV2 geometry audit to pass, got violations: ${JSON.stringify(v2Res.auditReport?.violations)}`,
  );
  assert.ok(v2Res.auditReport.metrics.minNegativeSpaceRatio >= 0.60);
  assert.ok(v2Res.auditReport.metrics.maxOverlapAreaPx <= 4);
});

test('directorV2SceneModule with useTransitionSeries aligns staggered VOICE_BEATS and keeps all zones visible during overview outro', async () => {
  const brief = makeDirectorBrief({
    language: 'vi',
    durationSec: 11.0,
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0.5,
        end: 2.5,
        narration: 'Nhịp một bắt đầu tại 0.5 giây.'.normalize('NFC'),
        latex: 'f(x) = x^2',
        sfx: ['subDrop'],
      },
      {
        id: 'beat_02',
        chapter: 'ch_02',
        start: 3.5,
        end: 6.0,
        narration: 'Nhịp hai bắt đầu tại 3.5 giây sau khoảng nghỉ.'.normalize('NFC'),
        latex: "f'(x) = 2x",
        sfx: ['whoosh'],
      },
      {
        id: 'beat_03',
        chapter: 'ch_03',
        start: 6.5,
        end: 9.0,
        narration: 'Nhịp ba kết thúc trước phần toàn cảnh.'.normalize('NFC'),
        latex: "f'(3) = 6",
        sfx: ['chime'],
      },
    ],
  });

  const code = directorV2SceneModule(brief, {
    useTransitionSeries: true,
    includeOverviewOutro: true,
  });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-spatial-overview-'));
  try {
    const scenePath = path.join(tmpDir, 'staggered-tr.mjs');
    await fs.writeFile(scenePath, code, 'utf8');
    await execFileAsync(process.execPath, ['--check', scenePath], { windowsHide: true });

    const mod = await import(pathToFileURL(scenePath).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup({ voiceoverDir: path.join(tmpDir, 'vo') });

    assert.equal(ctx.series.length, 1);
    const ts = ctx.series[0];
    assert.equal(ts.sequences.length, 3);
    // Zone 0 starts at 0.5s (frame 30) matching beat_01.start
    assert.equal(ts.sequences[0].from, 30);
    // Zone 1 finishes crossfade at 3.5s (frame 210) matching beat_02.start
    assert.equal(ts.transitions[0].endFrame, 210);
    // Zone 2 finishes crossfade at 6.5s (frame 390) matching beat_03.start
    assert.equal(ts.transitions[1].endFrame, 390);

    const zones = ctx.stage.root.children.filter((n) => n.meta?.spatialZone);
    assert.equal(zones.length, 3);

    // Before beat_01 start (frame 0): zone 0 not yet active in TransitionSeries
    comp.evaluate(0, ctx);
    assert.equal(zones[0].visible, false);

    // Active during beat_02 (frame 250): zone 1 visible, others hidden
    comp.evaluate(250, ctx);
    assert.equal(zones[0].visible, false);
    assert.equal(zones[1].visible, true);
    assert.equal(zones[2].visible, false);

    // During final overview outro (t = 10.5s -> frame 630): ALL spatial zones remain visible === true
    comp.evaluate(630, ctx);
    for (let i = 0; i < zones.length; i++) {
      assert.equal(zones[i].visible, true, `Zone ${i} must remain visible during overview outro`);
    }

    // Backward seek to frame 250 restores TransitionSeries isolation cleanly
    comp.evaluate(250, ctx);
    assert.equal(zones[0].visible, false);
    assert.equal(zones[1].visible, true);
    assert.equal(zones[2].visible, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('directorV2SceneModule with useTransitionSeries avoids blackout before delayed overview outro and handles short/clamped zone beats', async () => {
  const brief = makeDirectorBrief({
    language: 'vi',
    durationSec: 6.0,
    beats: [
      { id: 'b1', chapter: 'ch_01', start: 0, end: 0.08, narration: 'Ngắn'.normalize('NFC'), latex: 'x=1', sfx: ['subDrop'] },
      { id: 'b2', chapter: 'ch_02', start: 0.08, end: 0.18, narration: 'Kế tiếp'.normalize('NFC'), latex: 'x=2', sfx: ['whoosh'] },
      { id: 'b3', chapter: 'ch_03', start: 0.18, end: 2.5, narration: 'Vùng ba'.normalize('NFC'), latex: 'x=3', sfx: ['chime'] },
    ],
  });

  const spatial = briefToSpatialWorld(brief);
  const delayedWaypoints = spatial.waypoints.map((w) => (
    w.zoneId === 'overview' ? { ...w, at: 4.5, flightDuration: 0.6, dwellDuration: 0.9 } : w
  ));

  const code = directorV2SceneModule(brief, {
    useTransitionSeries: true,
    includeOverviewOutro: true,
    spatialWorld: { waypoints: delayedWaypoints },
  });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-spatial-gap-'));
  try {
    const scenePath = path.join(tmpDir, 'overlap-gap-tr.mjs');
    await fs.writeFile(scenePath, code, 'utf8');
    await execFileAsync(process.execPath, ['--check', scenePath], { windowsHide: true });

    const mod = await import(pathToFileURL(scenePath).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup({ voiceoverDir: path.join(tmpDir, 'vo') });
    const zones = ctx.stage.root.children.filter((n) => n.meta?.spatialZone);
    assert.equal(zones.length, 3);

    // Every sampled frame (including between last beat end 2.5s and delayed overview 4.5s) has >= 1 visible zone
    for (let f = 0; f < comp.durationInFrames; f += 10) {
      comp.evaluate(f, ctx);
      assert.ok(
        zones.some((z) => z.visible === true),
        `Expected at least one visible zone at frame ${f} (no blackout gap)`,
      );
    }

    // Delayed overview frame keeps all zones visible === true
    comp.evaluate(Math.round(4.6 * 60), ctx);
    for (const z of zones) {
      assert.equal(z.visible, true);
    }

    // HIGH-3: directorV2SceneModule attaches stage.meta.cameraJourney + fremionSpatialWorld,
    // and layout waypoint overrides steer live camera evaluation.
    assert.ok(ctx.stage.meta?.cameraJourney instanceof CameraJourney);
    assert.ok(Array.isArray(ctx.stage.meta?.fremionSpatialWorld?.waypoints));
    const targetWp = ctx.stage.meta.cameraJourney.waypoints[2] ?? ctx.stage.meta.cameraJourney.waypoints[1];
    assert.ok(targetWp?.id);
    const overrideX = 4321;
    const overrideY = -765;
    applyLayoutSidecar(ctx.stage, ctx.timeline, {
      version: 1,
      nodes: {},
      waypoints: { [targetWp.id]: { x: overrideX, y: overrideY, zoom: 1.35 } },
    });
    const wpSampleFrame = Math.round((targetWp.at + targetWp.flightDuration + 0.2) * comp.fps);
    comp.evaluate(wpSampleFrame, ctx);
    assert.ok(Math.abs(ctx.camera.x - overrideX) < 1e-6, `Expected camera.x=${overrideX} after waypoint override, got ${ctx.camera.x}`);
    assert.ok(Math.abs(ctx.camera.y - overrideY) < 1e-6, `Expected camera.y=${overrideY} after waypoint override, got ${ctx.camera.y}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

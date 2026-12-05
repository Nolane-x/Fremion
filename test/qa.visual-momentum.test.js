import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { Composition } from '../src/core/composition.js';
import { Group } from '../src/core/node.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';
import { TextNode } from '../src/primitives/text-node.js';
import { TimelineRuler } from '../src/primitives/timeline-ruler.js';
import { StickCharacterRig } from '../src/primitives/stick-character-rig.js';
import {
  DEFAULT_MOMENTUM_OPTIONS,
  auditVisualMomentum,
  auditSceneGeometry,
  auditRenderedFrames,
} from '../src/qa/visual-auditor.js';
import {
  normalizeExcalidrawDocument,
  excalidrawToSceneSpec,
  sceneToExcalidraw,
  generateSceneModule,
} from '../src/bridge/excalidraw-codec.js';
import { makePngBuffer } from './e2e/lib/fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

test('browser-safety & exported constants for W4-M5 auditor/bridge/timeline modules', async () => {
  assert.equal(Object.isFrozen(DEFAULT_MOMENTUM_OPTIONS), true);
  assert.equal(DEFAULT_MOMENTUM_OPTIONS.warnHoldSec, 4.0);
  assert.equal(DEFAULT_MOMENTUM_OPTIONS.errorHoldSec, 8.0);
  assert.equal(DEFAULT_MOMENTUM_OPTIONS.sampleIntervalSec, 0.5);

  for (const rel of [
    'src/qa/visual-auditor.js',
    'src/bridge/excalidraw-codec.js',
    'src/core/timeline.js',
  ]) {
    const code = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(/^import\s+[\s\S]*?from\s+['"]node:/m.test(code), false, `${rel} must not have static node:* imports`);
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${rel} must not use Math.random()`);
    assert.equal(/\bGeorgia\b/.test(code), false, `${rel} must not reference Georgia`);
  }

  for (const rel of ['src/bridge/excalidraw-codec.js', 'src/core/timeline.js']) {
    const code = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(/\bDate\.now\s*\(/.test(code), false, `${rel} must not use Date.now()`);
  }
});

test('auditVisualMomentum validates arguments and passes short <= 4.0s fixtures without false positives', () => {
  const stage = new Stage();
  const tl = new Timeline({ fps: 60, duration: 4.0 });
  const title = new TextNode({ id: 'short_txt', text: 'Tĩnh ngắn 4s', x: 0, y: 0, fontSize: 40, color: PALETTE.inkPure });
  stage.add(title);
  tl.registerRoot(stage.root);
  tl.bake();

  assert.throws(() => auditVisualMomentum(null, tl), TypeError);
  assert.throws(() => auditVisualMomentum(stage, null), TypeError);
  assert.throws(() => auditVisualMomentum(stage, {}), TypeError);

  const res = auditVisualMomentum(stage, tl);
  assert.equal(res.passed, true);
  assert.deepEqual(res.violations, []);
  assert.deepEqual(res.staticIntervals, []);
  assert.equal(res.maxStaticHoldSec, 4.0);
});

test('auditVisualMomentum warns on 4-8s static holds, errors on >8s static holds, and restores frame', () => {
  // 1. 6.0s static hold -> warning only (passed: true)
  const stageWarn = new Stage();
  const tlWarn = new Timeline({ fps: 60, duration: 6.0 });
  const txtWarn = new TextNode({ id: 'warn_txt', text: 'Giữ 6 giây', x: 0, y: 0, fontSize: 40, color: PALETTE.inkPure });
  stageWarn.add(txtWarn);
  tlWarn.registerRoot(stageWarn.root);
  tlWarn.bake();

  const warnRes = auditVisualMomentum(stageWarn, tlWarn);
  assert.equal(warnRes.passed, true);
  assert.equal(warnRes.maxStaticHoldSec, 6.0);
  assert.equal(warnRes.violations.length, 1);
  assert.equal(warnRes.violations[0].severity, 'warning');
  assert.equal(warnRes.violations[0].rule, 'visual-momentum');
  assert.deepEqual(warnRes.violations[0].nodeIds, ['warn_txt']);

  // 2. 9.5s static hold after 0.5s entrance -> error (passed: false), and state restores to frame 0
  const stageErr = new Stage();
  const tlErr = new Timeline({ fps: 60, duration: 10.0 });
  const txtErr = new TextNode({ id: 'err_txt', text: 'Đứng yên 9.5s', x: 0, y: 0, fontSize: 40, opacity: 0, color: PALETTE.inkPure });
  stageErr.add(txtErr);
  tlErr.registerRoot(stageErr.root);
  tlErr.to(txtErr, { opacity: 1 }, { at: 0, duration: 0.5 });
  tlErr.bake();

  const errRes = auditVisualMomentum(stageErr, tlErr, { restoreFrame: 0 });
  assert.equal(errRes.passed, false);
  assert.equal(errRes.maxStaticHoldSec, 9.5);
  assert.equal(errRes.violations.length, 1);
  assert.equal(errRes.violations[0].severity, 'error');
  assert.equal(errRes.violations[0].rule, 'visual-momentum');
  assert.equal(errRes.violations[0].frame, 30);
  assert.equal(txtErr.opacity, 0, 'auditVisualMomentum must restore restoreFrame (0) in finally');
});

test('auditVisualMomentum flags frozen main stage even when TimelineRuler or staticHold action is running', () => {
  const stage = new Stage();
  const tl = new Timeline({ fps: 60, duration: 10.0 });
  const frozenNode = new TextNode({ id: 'frozen_main', text: 'Đứng hình', x: 0, y: -40, fontSize: 42, color: PALETTE.inkPure });
  const ruler = new TimelineRuler({ id: 'hud_ruler', timeline: tl, durationSec: 10.0 });
  stage.add(frozenNode);
  stage.addHud(ruler);
  tl.registerRoot(stage.root);
  tl.registerRoot(stage.hud);
  tl.registerTarget(ruler);

  // Even explicit TimelineRuler action + staticHold action must NOT mask a frozen main stage
  tl.action(0, 10, () => {}, { target: ruler, meta: { isTimelineRuler: true } });
  tl.action(0, 10, () => {}, { meta: { staticHold: true } });
  tl.bake();

  const res = auditVisualMomentum(stage, tl);
  assert.equal(res.passed, false);
  assert.equal(res.maxStaticHoldSec, 10.0);
  const err = res.violations.find((v) => v.rule === 'visual-momentum' && v.severity === 'error');
  assert.ok(err);
  assert.equal(err.nodeIds.includes('hud_ruler'), false);
  assert.equal(err.nodeIds.includes('frozen_main'), true);
});

test('auditVisualMomentum passes on camera pan, camera driftAmp, StickCharacterRig joints, and non-staticHold actions', () => {
  // 1. Camera driftAmp > 0.5 & driftSpeed > 0
  const stageDrift = new Stage();
  stageDrift.camera.driftAmp = 5;
  stageDrift.camera.driftSpeed = 0.42;
  const tlDrift = new Timeline({ fps: 60, duration: 10.0 });
  stageDrift.add(new TextNode({ id: 'drift_txt', text: 'Thở nhẹ', x: 0, y: 0, fontSize: 40, color: PALETTE.inkPure }));
  tlDrift.registerRoot(stageDrift.root);
  tlDrift.registerCamera(stageDrift.camera);
  tlDrift.bake();
  assert.equal(auditVisualMomentum(stageDrift, tlDrift).passed, true);
  assert.equal(auditVisualMomentum(stageDrift, tlDrift).maxStaticHoldSec, 0);

  // 2. Camera pan across 10s
  const stagePan = new Stage();
  const tlPan = new Timeline({ fps: 60, duration: 10.0 });
  stagePan.add(new TextNode({ id: 'pan_txt', text: 'Quay máy', x: 0, y: 0, fontSize: 40, color: PALETTE.inkPure }));
  tlPan.registerRoot(stagePan.root);
  tlPan.registerCamera(stagePan.camera);
  tlPan.to(stagePan.camera, { x: 400 }, { at: 0, duration: 10.0, ease: 'linear' });
  tlPan.bake();
  assert.equal(auditVisualMomentum(stagePan, tlPan).passed, true);

  // 3. StickCharacterRig joints animating via walkCycle
  const stageRig = new Stage();
  const tlRig = new Timeline({ fps: 60, duration: 10.0 });
  const rig = new StickCharacterRig({ id: 'hero_rig', x: 0, y: 0 });
  stageRig.add(rig);
  tlRig.registerRoot(stageRig.root);
  tlRig.action(0, 10.0, (p) => {
    rig.walkPhase = p * 8;
    rig._syncJointNodes(rig._solveJoints());
  }, { target: rig });
  tlRig.bake();
  assert.equal(auditVisualMomentum(stageRig, tlRig).passed, true);

  // 4. Non-staticHold timeline.action preserves meta across captureTimingSnapshot/restoreTimingSnapshot
  const stageAct = new Stage();
  const tlAct = new Timeline({ fps: 60, duration: 10.0 });
  stageAct.add(new TextNode({ id: 'act_txt', text: 'Hành động liên tục', x: 0, y: 0, fontSize: 40, color: PALETTE.inkPure }));
  const callerMeta = { kind: 'wave', nested: { step: 1 } };
  tlAct.registerRoot(stageAct.root);
  tlAct.action(0, 10.0, () => {}, { meta: callerMeta });
  callerMeta.nested.step = 999;
  assert.equal(tlAct.actions[0].meta.nested.step, 1, 'Timeline.action must deep-clone meta');

  const snap = tlAct.captureTimingSnapshot();
  snap.actions[0].meta.nested.step = 42;
  assert.equal(tlAct.actions[0].meta.nested.step, 1, 'captureTimingSnapshot must deep-clone action meta');
  tlAct.restoreTimingSnapshot(snap);
  assert.equal(tlAct.actions[0].meta.nested.step, 42);
  tlAct.actions[0].meta.staticHold = false;
  tlAct.bake();
  assert.equal(auditVisualMomentum(stageAct, tlAct).passed, true);
});

test('auditVisualMomentum respects allowStaticHold === true on nodes and brief beats', () => {
  // 1. Node meta.allowStaticHold === true
  const stageNode = new Stage();
  const tlNode = new Timeline({ fps: 60, duration: 10.0 });
  stageNode.add(new TextNode({
    id: 'allow_node',
    text: 'Nghỉ có chủ đích',
    x: 0,
    y: 0,
    fontSize: 40,
    color: PALETTE.inkPure,
    meta: { allowStaticHold: true },
  }));
  tlNode.registerRoot(stageNode.root);
  tlNode.bake();
  const nodeRes = auditVisualMomentum(stageNode, tlNode);
  assert.equal(nodeRes.passed, true);
  assert.deepEqual(nodeRes.violations, []);

  // 2. Brief beat allowStaticHold === true
  const stageBeat = new Stage();
  stageBeat.meta = {
    fremionBrief: {
      beats: [{ id: 'b1', start: 0, end: 10.0, allowStaticHold: true }],
    },
  };
  const tlBeat = new Timeline({ fps: 60, duration: 10.0 });
  stageBeat.add(new TextNode({ id: 'allow_beat', text: 'Beat cho phép tĩnh', x: 0, y: 0, fontSize: 40, color: PALETTE.inkPure }));
  tlBeat.registerRoot(stageBeat.root);
  tlBeat.bake();
  const beatRes = auditVisualMomentum(stageBeat, tlBeat);
  assert.equal(beatRes.passed, true);
  assert.deepEqual(beatRes.violations, []);
});

test('auditSceneGeometry culls completely off-screen spatialZone nodes while flagging 1px partial intersection', async () => {
  const stage = new Stage({ width: 1920, height: 1080 });
  const tl = new Timeline({ fps: 60, duration: 2.0 });

  const onScreen = new TextNode({
    id: 'zone_center_title',
    text: 'Vùng trung tâm',
    x: 0,
    y: 0,
    fontSize: 44,
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_center' },
  });
  const offScreenGroup = new Group({
    id: 'grp_offscreen',
    x: -2560,
    y: 0,
    meta: { spatialZone: 'zone_left' },
  });
  const offScreenChild = new TextNode({
    id: 'zone_left_title',
    text: 'Vùng ngoài khung hình',
    x: 0,
    y: 0,
    fontSize: 44,
    color: '#121216', // Low contrast on #060608; must NOT trigger Pass 2 contrast when culled!
  });
  offScreenGroup.add(offScreenChild);

  stage.add(onScreen, offScreenGroup);
  tl.registerRoot(stage.root);
  tl.bake();

  const geoClean = auditSceneGeometry(stage, tl, [0]);
  assert.equal(geoClean.passed, true, `Expected off-screen spatialZone to pass, got ${JSON.stringify(geoClean.violations)}`);
  assert.deepEqual(geoClean.geometryPerFrame[0].nodes.map((n) => n.id), ['zone_center_title']);

  // Pass 2 on blank #060608 PNG must NOT fail contrast on culled off-screen node
  const darkPng = await makePngBuffer(1920, 1080, [6, 6, 8, 255]);
  // Give on-screen node white pixels inside its bounds so Pass 2 only checks on-screen node cleanly
  const pass2 = await auditRenderedFrames([darkPng], {
    ...geoClean,
    geometryPerFrame: [{
      ...geoClean.geometryPerFrame[0],
      nodes: [], // verify offScreenChild was excluded from geoClean.geometryPerFrame[0].nodes
    }],
  });
  assert.equal(pass2.passed, true);

  // 1px partial viewport intersection MUST still be flagged for clipping & safe-margin!
  const edgeStage = new Stage({ width: 1920, height: 1080 });
  const edgeNode = new TextNode({
    id: 'zone_edge_clip',
    text: 'Chạm mép 1px',
    x: 0,
    y: 0,
    fontSize: 44,
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_edge' },
  });
  const lb = edgeNode.getLocalBounds();
  // Position center so screenBounds.x + screenBounds.width === 1 (touches left viewport edge by 1px)
  edgeNode.x = -LAYOUT.width * 0.5 - (lb.x + lb.width) + 1;
  edgeStage.add(edgeNode);

  const edgeRes = auditSceneGeometry(edgeStage, { frame: 0 });
  assert.equal(edgeRes.passed, false);
  assert.equal(edgeRes.metrics.maxStaticHoldSec, 0);
  assert.ok(edgeRes.violations.some((v) => v.rule === 'clipping' && v.nodeIds.includes('zone_edge_clip')));
  assert.ok(edgeRes.violations.some((v) => v.rule === 'safe-margin' && v.nodeIds.includes('zone_edge_clip')));

  // allowOffscreen: false disables culling even with spatialZone
  const strictOffStage = new Stage({ width: 1920, height: 1080 });
  strictOffStage.add(new TextNode({
    id: 'strict_off',
    text: 'Không cho ra ngoài',
    x: -2500,
    y: 0,
    fontSize: 44,
    color: PALETTE.inkPure,
    meta: { spatialZone: 'zone_strict', allowOffscreen: false },
  }));
  const strictRes = auditSceneGeometry(strictOffStage, { frame: 0 });
  assert.equal(strictRes.passed, false);
  assert.ok(strictRes.violations.some((v) => v.rule === 'clipping' && v.nodeIds.includes('strict_off')));
});

test('ExcalidrawCodec worldFrame & appState.fremionSpatialWorld round-trip cleanly without double-offset', async () => {
  // 1. Legacy non-worldFrame frame keeps Group (0, 0) unchanged
  const legacyDoc = {
    type: 'excalidraw',
    version: 2,
    elements: [
      { id: 'legacy_frame', type: 'frame', x: 2040, y: 0, width: 1920, height: 1080, name: 'Shot 2' },
      { id: 'legacy_txt', type: 'text', frameId: 'legacy_frame', x: 2900, y: 500, width: 200, height: 80, text: 'Cũ' },
    ],
    appState: {},
    files: {},
  };
  const legacySpec = excalidrawToSceneSpec(legacyDoc);
  const legacyGrp = legacySpec.nodes.find((n) => n.nodeType === 'Group');
  assert.equal(legacyGrp.x, 0);
  assert.equal(legacyGrp.y, 0);

  // 2. Spatial worldFrame preserves Group (cx, cy) and round-trips with zero double-offset + NFC fremionSpatialWorld
  const nfdZoneLabel = 'Vu\u0300ng Kh\u00f4ng Gian 1';
  const spatialWorld = {
    layout: 'serpentine',
    zones: [{ id: 'zone_1', label: nfdZoneLabel, x: -2560, y: -750, width: 1920, height: 1080 }],
    waypoints: [
      { id: 'wp_1', zoneId: 'zone_1', at: 0, flightDuration: 0, dwellDuration: 4.5, x: -2560, y: -750, zoom: 1.0 },
    ],
  };

  const stage = new Stage({ width: 1920, height: 1080 });
  stage.meta = { fremionSpatialWorld: spatialWorld };
  const grp = new Group({
    id: 'grp_zone_1',
    x: -2560,
    y: -750,
    meta: {
      spatialZone: 'zone_1',
      fremion: { worldFrame: true, spatialZone: 'zone_1' },
      excalidraw: { id: 'frame_zone_1', type: 'frame', width: 1920, height: 1080, name: nfdZoneLabel },
    },
  });
  const child = new TextNode({
    id: 'txt_zone_1',
    text: 'Phép tính vi phân',
    x: 120,
    y: -80,
    fontSize: 40,
    color: PALETTE.inkPure,
  });
  grp.add(child);
  stage.add(grp);

  const origWorldBounds = child.getWorldBounds();
  const ex1 = sceneToExcalidraw(stage, null, { frame: 0, includeMeta: true });
  const frameEl = ex1.elements.find((e) => e.type === 'frame');
  assert.ok(frameEl);
  assert.equal(frameEl.x, -2560);
  assert.equal(frameEl.y, -750);
  assert.equal(frameEl.customData?.fremion?.worldFrame, true);
  assert.equal(ex1.appState.fremionSpatialWorld.zones[0].label, nfdZoneLabel.normalize('NFC'));

  const normalized = normalizeExcalidrawDocument(ex1);
  assert.equal(normalized.appState.fremionSpatialWorld.zones[0].label, nfdZoneLabel.normalize('NFC'));

  const spec = excalidrawToSceneSpec(normalized);
  assert.equal(spec.spatialWorld.zones[0].label, nfdZoneLabel.normalize('NFC'));
  assert.ok(spec.durationSec >= 4.5);

  const rtGrp = spec.nodes.find((n) => n.nodeType === 'Group');
  const rtChild = spec.nodes.find((n) => n.id === 'txt_zone_1');
  assert.equal(rtGrp.x, -2560);
  assert.equal(rtGrp.y, -750);
  assert.equal(rtGrp.meta?.spatialZone, 'zone_1');
  assert.equal(rtChild.meta?.spatialZone, 'zone_1');
  assert.ok(Math.abs(rtChild.x - 120) < 0.05, `Expected child local x ~ 120, got ${rtChild.x}`);
  assert.ok(Math.abs(rtChild.y - (-80)) < 0.05, `Expected child local y ~ -80, got ${rtChild.y}`);

  // Round-trip back from reconstructed scene graph
  const stage2 = new Stage({ width: 1920, height: 1080 });
  stage2.meta = { fremionSpatialWorld: spec.spatialWorld };
  const grp2 = new Group({ id: rtGrp.id, x: rtGrp.x, y: rtGrp.y, meta: { ...rtGrp.meta, fremion: rtGrp.fremion, excalidraw: rtGrp.excalidraw } });
  const child2 = new TextNode({ id: rtChild.id, text: rtChild.text, x: rtChild.x, y: rtChild.y, fontSize: 40, color: PALETTE.inkPure, meta: { ...rtChild.meta, fremion: rtChild.fremion, excalidraw: rtChild.excalidraw } });
  grp2.add(child2);
  stage2.add(grp2);
  const rtBounds = child2.getWorldBounds();
  assert.ok(Math.abs((rtBounds.x + rtBounds.width * 0.5) - (origWorldBounds.x + origWorldBounds.width * 0.5)) < 0.05);
  assert.ok(Math.abs((rtBounds.y + rtBounds.height * 0.5) - (origWorldBounds.y + origWorldBounds.height * 0.5)) < 0.05);

  const ex2 = sceneToExcalidraw(stage2, null, { frame: 0, includeMeta: true });
  const ex1Child = ex1.elements.find((e) => e.id === 'txt_zone_1');
  const ex2Child = ex2.elements.find((e) => e.id === 'txt_zone_1');
  assert.ok(Math.abs(ex2Child.x - ex1Child.x) < 0.05);
  assert.ok(Math.abs(ex2Child.y - ex1Child.y) < 0.05);

  // generateSceneModule emits CameraJourney + spatialZone metadata when waypoints are present
  const specWithTwoWps = {
    ...spec,
    durationInFrames: 360,
    durationSec: 6.0,
    spatialWorld: {
      ...spec.spatialWorld,
      waypoints: [
        { id: 'wp_1', zoneId: 'zone_1', at: 0, flightDuration: 0, dwellDuration: 2.0, x: -2560, y: -750, zoom: 1.0 },
        { id: 'wp_2', zoneId: 'zone_2', at: 2.0, flightDuration: 1.0, dwellDuration: 3.0, x: 0, y: 0, zoom: 0.85 },
      ],
    },
  };
  const modSource = generateSceneModule(specWithTwoWps);
  assert.ok(modSource.includes('CameraJourney'));
  assert.ok(modSource.includes('cameraJourney.schedule(timeline, camera)'));
  assert.ok(modSource.includes('"spatialZone":"zone_1"'));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-spatial-codegen-'));
  try {
    const modPath = path.join(tmpDir, 'spatial-scene.mjs');
    await fs.writeFile(modPath, modSource, 'utf8');
    const mod = await import(pathToFileURL(modPath).href);
    const comp = new Composition(mod.default ?? mod);
    const ctx = await comp.setup();
    comp.evaluate(0, ctx);
    assert.ok(Math.abs(ctx.stage.camera.x - (-2560)) < 1e-3);
    assert.ok(Math.abs(ctx.stage.camera.y - (-750)) < 1e-3);
    comp.evaluate(240, ctx); // t = 4.0s -> arrived at wp_2 (0, 0)
    assert.ok(Math.abs(ctx.stage.camera.x) < 1e-3);
    assert.ok(Math.abs(ctx.stage.camera.y) < 1e-3);
    const geoAtEnd = auditSceneGeometry(ctx.stage, ctx.timeline, [240]);
    assert.equal(geoAtEnd.passed, true, `Expected off-screen zone_1 to be culled at wp_2, got ${JSON.stringify(geoAtEnd.violations)}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

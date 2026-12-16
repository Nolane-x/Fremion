/**
 * W8-M6 / ADR-036 Integration & Determinism Suite
 * Validates «Vũ Trụ Toán Học Fremion · Wave 8 Manim Mastery»
 * (55.0s / 3,300 frames @ 1920x1080, 60fps).
 *
 * Covers:
 * - Constitutional invariants (zero Math.random, Date.now, legacy serif, external URLs, personal paths, NFC)
 * - director-brief.json schema & retention pacing (>= 85)
 * - captions.vtt NFC byte parity & WebVTT cue parsing
 * - Core Wave 8 primitive mounting (ValueTracker, AlwaysRedraw, LinearTransformGrid v2, TransformMatchingMath v2,
 *   MathExpr v2, MatrixNode RREF, ComplexPlane, dual Viewport3D + Euler C60, FourierEpicycles, Taylor, Secant,
 *   DiGraph Dijkstra + live MatrixNode sync, SampleSpace Bayes, UnitInterval, GeometryKit + Cutout(2 holes))
 * - Chaos seek-invariance (0 -> 1800 -> 450 -> 2850 -> 450)
 * - AssetAuditor (0 errors) & dense 5-act geometry sweep including every act transition boundary (0 errors, 0px overlap)
 * - Broadcast audio mastering (-14.0 ± 0.5 LUFS / <= -1.0 dBTP) & AudioAuditor (0 errors, 0 warnings)
 * - VisualAuditor across all 5 acts in real Headless Chrome CDP (0 errors)
 * - Rendered output.mp4 ffprobe stream verification (1920x1080, 60fps, ~55s, H.264 + AAC 48kHz stereo, < 45 MB)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  Composition,
  parseVtt,
  validateDirectorBrief,
  scoreRetentionPacing,
  auditAssets,
  auditAudioMix,
  auditSceneGeometry,
  OfflineMixer,
  measureLoudnessLufs,
  measureTruePeak,
  runVisualAudit,
} from '../src/index.js';
import { probeMedia } from '../src/render/ffmpeg-muxer.js';
import * as sceneMod from '../scenes/wave8-manim-masterpiece/scene.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCENE_DIR = path.join(REPO_ROOT, 'scenes', 'wave8-manim-masterpiece');
const SCENE_PATH = path.join(SCENE_DIR, 'scene.js');
const BRIEF_PATH = path.join(SCENE_DIR, 'director-brief.json');
const VTT_PATH = path.join(SCENE_DIR, 'captions.vtt');
const MP4_PATH = path.join(SCENE_DIR, 'output.mp4');
const BANNED_SERIF = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);

function findNodesById(root) {
  const map = new Map();
  const walk = (n) => {
    if (!n) return;
    if (n.id) map.set(n.id, n);
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(root);
  return map;
}

function snapshotSceneState(nodes, camera, trackers) {
  const a1Grid = nodes.get('a1_ltgrid');
  const a1Tmath = nodes.get('a1_tmath');
  const a1MatOut = nodes.get('a1_mat_out');
  const a1Rref = nodes.get('a1_mat_rref');
  const a2Plane = nodes.get('a2_cplane');
  const a3Saddle = nodes.get('a3_vp_saddle');
  const a3Lorenz = nodes.get('a3_vp_lorenz');
  const a4Fourier = nodes.get('a4_fourier');
  const a4Taylor = nodes.get('a4_taylor');
  const a4Secant = nodes.get('a4_secant');
  const a4Graph = nodes.get('a4_digraph');
  const a4Adj = nodes.get('a4_adj_mat');
  const a4Bayes = nodes.get('a4_bayes');
  const a5Inter = nodes.get('a5_bool_inter');

  return {
    camera: { x: camera.x, y: camera.y, zoom: camera.zoom },
    trackers: {
      det_t: trackers.get('det_t')?.getValue(),
      theta_z: trackers.get('theta_z')?.getValue(),
    },
    a1: {
      gridProgress: a1Grid.progress,
      gridVisible: a1Grid.visible,
      gridOpacity: a1Grid.opacity,
      tmathProgress: a1Tmath.progress,
      matOutRows: a1MatOut.rows.map((r) => [...r]),
      rrefRows: a1Rref.rows.map((r) => [...r]),
    },
    a2: {
      mapProgress: a2Plane.mapProgress,
      visible: a2Plane.visible,
      opacity: a2Plane.opacity,
    },
    a3: {
      saddleCam: {
        phi: a3Saddle.camera3d.phi,
        theta: a3Saddle.camera3d.theta,
      },
      saddleVisible: a3Saddle.visible,
      tangentU0: a3Saddle.objects3d[2]?.u0,
      tangentV0: a3Saddle.objects3d[2]?.v0,
      lorenzCam: {
        phi: a3Lorenz.camera3d.phi,
        theta: a3Lorenz.camera3d.theta,
      },
      lorenzProgress: a3Lorenz.objects3d[0]?.progress,
      lorenzOpacity: a3Lorenz.objects3d[0]?.opacity,
      polyVisible: a3Lorenz.objects3d[1]?.visible,
      polyOpacity: a3Lorenz.objects3d[1]?.opacity,
      polyRotation: a3Lorenz.objects3d[1]?.rotation ? [...a3Lorenz.objects3d[1].rotation] : null,
      polyExplode: a3Lorenz.objects3d[1]?.explode,
    },
    a4: {
      fourierProgress: a4Fourier.progress,
      taylorOrder: a4Taylor.order,
      secantDx: a4Secant.dx,
      graphProgress: a4Graph.progress,
      adjHighlightCount: a4Adj.cellHighlights.length,
      bayesWeights: a4Bayes.tree.weights ? [...a4Bayes.tree.weights] : null,
    },
    a5: {
      interScaleX: a5Inter.scaleX,
      interVisible: a5Inter.visible,
      interOpacity: a5Inter.opacity,
    },
  };
}

test('W8-M6: constitutional hygiene, browser purity, director-brief.json schema, and NFC captions.vtt parity', async () => {
  const sceneSrc = await fs.readFile(SCENE_PATH, 'utf8');
  const briefRaw = await fs.readFile(BRIEF_PATH, 'utf8');
  const vttRaw = await fs.readFile(VTT_PATH, 'utf8');

  // Strict browser-safe imports & determinism invariants
  assert.equal(/^\s*import\s+[^;]*['"]node:/m.test(sceneSrc), false, 'scene.js must not statically import node:*');
  assert.equal(
    /^\s*import\s+[^;]*['"]\.\.\/\.\.\/src\/(?:render|studio)\//m.test(sceneSrc),
    false,
    'scene.js must not import render/* or studio/*',
  );
  assert.equal(/\bMath\.random\s*\(|\bDate\.now\s*\(|\b_nextId\b/.test(sceneSrc), false, 'scene.js must be deterministic');
  assert.equal(/https?:\/\/|wss?:\/\/|ftp:\/\//i.test(sceneSrc), false, 'scene.js must not embed external URLs');

  for (const [label, content] of [
    ['scene.js', sceneSrc],
    ['director-brief.json', briefRaw],
    ['captions.vtt', vttRaw],
  ]) {
    assert.equal(content.toLowerCase().includes(BANNED_SERIF.toLowerCase()), false, `${label} must not reference legacy serif`);
    assert.equal(/(?:[A-Z]:(?:\\|\/)Users(?:\\|\/)|\/(?:Users|home)\/[A-Za-z0-9._-]+\/)/i.test(content), false, `${label} must not leak personal paths`);
    assert.equal(content, content.normalize('NFC'), `${label} must be strictly NFC normalized`);
  }

  // DirectorBrief schema & pacing gates
  const brief = JSON.parse(briefRaw);
  const validated = validateDirectorBrief(brief);
  assert.equal(validated.id, 'wave8-manim-masterpiece');
  assert.equal(validated.width, 1920);
  assert.equal(validated.height, 1080);
  assert.equal(validated.fps, 60);
  assert.equal(validated.durationSec, 55);
  assert.equal(validated.chapters.length, 5);
  assert.equal(validated.beats.length, 20);

  const pacing = scoreRetentionPacing(brief);
  assert.ok(pacing.score >= 85, `Expected pacing score >= 85, got ${pacing.score}`);
  assert.ok(pacing.metrics.maxStaticHoldSec <= 8.0, `Expected maxStaticHoldSec <= 8.0, got ${pacing.metrics.maxStaticHoldSec}`);

  // captions.vtt NFC parity with INLINE_VTT
  assert.equal(sceneMod.INLINE_VTT.replace(/\r\n/g, '\n'), vttRaw.replace(/\r\n/g, '\n'));
  const cues = parseVtt(vttRaw);
  assert.equal(cues.length, 20);
  assert.equal(cues[0].start, 0.5);
  assert.equal(cues[cues.length - 1].end, 54.5);
  for (const cue of cues) {
    assert.equal(cue.text, cue.text.normalize('NFC'));
  }
});

test('W8-M6: Wave 8 primitives, chaos seek-invariance (0 -> 1800 -> 450 -> 2850 -> 450), dense geometry, AssetAuditor & -14 LUFS audio mastering', async () => {
  const comp = await Composition.fromScene(sceneMod);
  assert.equal(comp.id, 'wave8-manim-masterpiece');
  assert.equal(comp.width, 1920);
  assert.equal(comp.height, 1080);
  assert.equal(comp.fps, 60);
  assert.equal(comp.durationInFrames, 3300);

  const ctx = await comp.setup();
  await ctx.renderGate.waitForReady();
  const nodes = findNodesById(ctx.stage.root);
  const trackers = ctx.stage.getTrackers();

  // Verify registered ValueTrackers for Studio v6 #fm-tracker-panel
  assert.ok(trackers.size >= 2, `Expected >= 2 registered ValueTrackers, got ${trackers.size}`);
  assert.ok(trackers.has('det_t'), 'Expected registered tracker det_t');
  assert.ok(trackers.has('theta_z'), 'Expected registered tracker theta_z');

  // Verify core Wave 8 flagship primitives are mounted
  assert.equal(nodes.get('a1_ltgrid').interpolation, 'polar');
  assert.equal(nodes.get('a1_ltgrid').showEigenvectors, true);
  assert.equal(nodes.get('a1_ltgrid').showDeterminantArea, true);
  assert.equal(nodes.get('a1_ltgrid').showDeterminantLabel, true);
  assert.equal(nodes.get('a1_tmath').constructor.name, 'TransformMatchingMath');
  const tmathPlan = nodes.get('a1_tmath')._getMatchPlan();
  assert.ok(tmathPlan.matched.length >= 2, `Expected a1_tmath to match >= 2 isolated tokens (A and =), got ${tmathPlan.matched.length}`);
  assert.equal(nodes.get('a1_tmath')._targetExpr.color, '#EAB308', 'Expected a1_tmath target expression to preserve accentAmber color');
  assert.ok(Array.isArray(nodes.get('a1_eigen_eq').substringsToIsolate) && nodes.get('a1_eigen_eq').substringsToIsolate.length >= 3);
  assert.equal(nodes.get('a1_mat_rref').augmentedCol, 2);

  assert.equal(nodes.get('a2_cplane').constructor.name, 'ComplexPlane');
  assert.equal(nodes.get('a2_phasor_reactive').constructor.name, 'AlwaysRedraw');
  assert.equal(nodes.get('a2_readout_reactive').constructor.name, 'AlwaysRedraw');
  assert.ok(Array.isArray(nodes.get('a2_euler_eq').substringsToIsolate) && nodes.get('a2_euler_eq').substringsToIsolate.length >= 3);

  const vpSaddle = nodes.get('a3_vp_saddle');
  const vpLorenz = nodes.get('a3_vp_lorenz');
  assert.equal(vpSaddle.constructor.name, 'Viewport3D');
  assert.equal(vpLorenz.constructor.name, 'Viewport3D');
  assert.equal(nodes.get('a3_normal_katex')._pinnedViewport, vpSaddle);
  const polyTopo = vpLorenz.objects3d[1].getTopology();
  assert.deepEqual(polyTopo, { V: 60, E: 90, F: 32, eulerCharacteristic: 2 });
  const lorenzPts = vpLorenz.objects3d[0].getSampledPoints();
  let lorenzPosX = 0;
  let lorenzNegX = 0;
  let lorenzCrossings = 0;
  for (let i = 0; i < lorenzPts.length; i++) {
    if (lorenzPts[i][0] > 0.2) lorenzPosX++;
    if (lorenzPts[i][0] < -0.2) lorenzNegX++;
    if (i > 0 && Math.sign(lorenzPts[i][0]) !== Math.sign(lorenzPts[i - 1][0]) && Math.abs(lorenzPts[i][0] - lorenzPts[i - 1][0]) > 0.01) {
      lorenzCrossings++;
    }
  }
  assert.ok(
    lorenzPosX > 100 && lorenzNegX > 100 && lorenzCrossings >= 4,
    `Expected true dual-wing Lorenz butterfly (posX=${lorenzPosX}, negX=${lorenzNegX}, crossings=${lorenzCrossings})`,
  );

  assert.equal(nodes.get('a4_fourier').constructor.name, 'FourierEpicycles');
  assert.equal(nodes.get('a4_taylor').constructor.name, 'TaylorApproximation');
  assert.equal(nodes.get('a4_secant').constructor.name, 'SecantSlopeGroup');
  assert.equal(nodes.get('a4_digraph').constructor.name, 'DiGraph');
  assert.equal(nodes.get('a4_bayes').constructor.name, 'SampleSpace');
  assert.equal(nodes.get('a4_unit').constructor.name, 'UnitInterval');

  assert.equal(nodes.get('a5_cutout').subpathBreaks.length, 3, 'Cutout(2 holes) must produce 3 subpaths');

  // Verify live adjacency matrix sync in Act 4B
  comp.evaluate(2550, ctx);
  assert.ok(nodes.get('a4_adj_mat').cellHighlights.length > 0, 'Expected live adjacency matrix highlights during Act 4B Dijkstra');

  // Exact chaos seek-invariance sequence: 0 -> 1800 -> 450 -> 2850 -> 450
  comp.evaluate(0, ctx);
  comp.evaluate(1800, ctx);
  const snap1800 = snapshotSceneState(nodes, ctx.camera, trackers);
  assert.equal(snap1800.a3.saddleVisible, true);
  assert.ok(Number.isFinite(snap1800.a3.tangentU0) && Number.isFinite(snap1800.a3.tangentV0));
  assert.ok(snap1800.a3.lorenzOpacity < 1, `Expected Lorenz dimmed during C60 entry at f=1800, got ${snap1800.a3.lorenzOpacity}`);
  assert.equal(snap1800.a3.polyVisible, true);
  assert.ok(snap1800.a3.polyOpacity > 0);
  assert.equal(snap1800.a3.polyRotation.length, 3);
  assert.ok(snap1800.a3.polyExplode > 0, 'Expected truncatedIcosahedron exploding at frame 1800 (t=30s)');

  comp.evaluate(450, ctx);
  const snap450First = snapshotSceneState(nodes, ctx.camera, trackers);
  assert.equal(snap450First.a1.gridVisible, true);
  assert.equal(snap450First.a1.tmathProgress, 1, 'Expected Act 1 TransformMatchingMath completed by t=7.5s');

  comp.evaluate(2850, ctx);
  const snap2850 = snapshotSceneState(nodes, ctx.camera, trackers);
  assert.equal(snap2850.a5.interVisible, true);

  comp.evaluate(450, ctx);
  const snap450Second = snapshotSceneState(nodes, ctx.camera, trackers);
  assert.deepEqual(snap450Second, snap450First, 'Frame 450 state drifted after 0 -> 1800 -> 450 -> 2850 -> 450 chaos seek');

  // Backward seek-invariance into Act 2 (1140 -> 840) and Act 3 (1860 -> 1500) + Lorenz->Euler caption handoff
  comp.evaluate(840, ctx);
  const snap840First = snapshotSceneState(nodes, ctx.camera, trackers);
  comp.evaluate(1140, ctx);
  comp.evaluate(840, ctx);
  assert.deepEqual(snapshotSceneState(nodes, ctx.camera, trackers), snap840First, 'Frame 840 drifted after backward seek 1140 -> 840');

  comp.evaluate(1500, ctx);
  const snap1500First = snapshotSceneState(nodes, ctx.camera, trackers);
  assert.equal(nodes.get('a3_lorenz_eq').visible, true, 'Expected a3_lorenz_eq visible during Lorenz sweep (f=1500)');
  assert.equal(nodes.get('a3_euler_poly_eq').visible, false, 'Expected a3_euler_poly_eq hidden during Lorenz sweep (f=1500)');
  comp.evaluate(1860, ctx);
  assert.equal(nodes.get('a3_lorenz_eq').visible, false, 'Expected a3_lorenz_eq hidden during C60 Euler phase (f=1860)');
  assert.equal(nodes.get('a3_euler_poly_eq').visible, true, 'Expected a3_euler_poly_eq visible during C60 Euler phase (f=1860)');
  comp.evaluate(1500, ctx);
  assert.deepEqual(snapshotSceneState(nodes, ctx.camera, trackers), snap1500First, 'Frame 1500 drifted after backward seek 1860 -> 1500');

  // AssetAuditor
  const assetAudit = await auditAssets({
    stage: ctx.stage,
    timeline: ctx.timeline,
    rootDir: REPO_ROOT,
    sceneDir: SCENE_DIR,
  });
  assert.equal(assetAudit.passed, true, `AssetAuditor failed: ${JSON.stringify(assetAudit.errors)}`);
  assert.equal((assetAudit.errors ?? []).length, 0);

  // Dense geometry sweep across all 5 acts + every act transition boundary (zero cross-act overlap!)
  const denseSet = new Set();
  for (let f = 0; f < comp.durationInFrames; f += 15) denseSet.add(f);
  for (const boundary of [654, 655, 659, 660, 1314, 1315, 1319, 1320, 2034, 2035, 2039, 2040, 2363, 2364, 2369, 2370, 2693, 2694, 2699, 2700, 3023, 3024, 3029, 3030, 3299]) {
    denseSet.add(boundary);
  }
  const denseFrames = [...denseSet].sort((a, b) => a - b);
  const denseGeo = auditSceneGeometry(ctx.stage, ctx.timeline, denseFrames, { checkMomentum: false });
  const denseErrors = (denseGeo.violations ?? []).filter((v) => v.severity === 'error');
  assert.equal(denseGeo.passed, true, `Dense auditSceneGeometry failed: ${JSON.stringify(denseErrors.slice(0, 5))}`);
  assert.equal(denseErrors.length, 0, `Expected 0 dense geometry errors, got ${denseErrors.length}`);
  assert.equal(denseGeo.metrics.maxOverlapAreaPx, 0, `Expected maxOverlapAreaPx === 0, got ${denseGeo.metrics.maxOverlapAreaPx}`);
  assert.ok(denseGeo.metrics.minNegativeSpaceRatio >= 0.60, `Expected negativeSpace >= 0.60, got ${denseGeo.metrics.minNegativeSpaceRatio}`);

  // Broadcast audio mastering (-14.0 ± 0.5 LUFS / <= -1.0 dBTP, 0 errors & 0 warnings)
  const mixer = new OfflineMixer({ sampleRate: 48000, mastering: true });
  const mixed = await mixer.mix(ctx.timeline, { durationSec: 55 });
  const audioAudit = auditAudioMix(mixed, ctx.timeline.toAudioEventGraph());
  assert.equal(audioAudit.passed, true, `AudioAuditor failed: ${JSON.stringify(audioAudit.errors)}`);
  assert.equal((audioAudit.errors ?? []).length, 0);
  assert.equal((audioAudit.warnings ?? []).length, 0, `AudioAuditor warnings: ${JSON.stringify(audioAudit.warnings)}`);

  const lufs = audioAudit.metrics.integratedLufs;
  const truePeakDb = audioAudit.metrics.truePeakDbtp;
  assert.ok(lufs >= -14.5 && lufs <= -13.5, `Expected integrated loudness within -14.0 ± 0.5 LUFS, got ${lufs}`);
  assert.ok(truePeakDb <= -1.0 + 1e-6, `Expected true peak <= -1.0 dBTP, got ${truePeakDb}`);

  const tpDirect = measureTruePeak(mixed.left, mixed.right);
  assert.ok(tpDirect.truePeakDbtp <= -1.0 + 1e-6, `Direct measureTruePeak exceeded -1.0 dBTP: ${tpDirect.truePeakDbtp}`);
  const lufsDirect = measureLoudnessLufs(mixed, mixed.sampleRate);
  assert.ok(
    lufsDirect.integratedLufs >= -14.5 && lufsDirect.integratedLufs <= -13.5,
    `Direct measureLoudnessLufs out of -14.0 ± 0.5 LUFS range: ${lufsDirect.integratedLufs}`,
  );
});

test('W8-M6: VisualAuditor across all 5 acts in Chrome CDP and output.mp4 ffprobe stream compliance (< 45 MB)', async () => {
  // 1. Real Headless Chrome 2-pass VisualAuditor across all 5 acts (isolated tmpdir avoids CI concurrency races)
  const isolatedTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'w8m6-iso-'));
  const prevEnv = {
    TMPDIR: process.env.TMPDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  };
  let vis;
  try {
    process.env.TMPDIR = isolatedTmp;
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;

    vis = await runVisualAudit(SCENE_PATH, {
      frames: [180, 840, 1500, 2190, 2550, 2850, 3150],
      checkMomentum: true,
    });
    const errors = (vis.violations ?? []).filter((v) => v.severity === 'error');
    assert.equal(vis.passed, true, `VisualAuditor failed across 5 acts: ${JSON.stringify(errors)}`);
    assert.equal(errors.length, 0);
    assert.equal(vis.metrics.maxOverlapAreaPx, 0);
    assert.ok(vis.metrics.minNegativeSpaceRatio >= 0.60, `Expected negativeSpace >= 0.60, got ${vis.metrics.minNegativeSpaceRatio}`);
    assert.ok(vis.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${vis.metrics.minContrast}`);

    const leaked = (await fs.readdir(isolatedTmp)).filter((name) => name.startsWith('fremion-'));
    assert.equal(leaked.length, 0, `Leaked fremion-* temp dirs: ${leaked.join(', ')}`);
  } finally {
    for (const key of ['TMPDIR', 'TEMP', 'TMP']) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key];
    }
    await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  // 2. Rendered output.mp4 existence, size (< 45 MB), and ffprobe streams
  const st = await fs.stat(MP4_PATH);
  assert.equal(st.isFile(), true, 'scenes/wave8-manim-masterpiece/output.mp4 must exist');
  assert.ok(st.size > 100 * 1024, `output.mp4 suspiciously small: ${st.size} bytes`);
  assert.ok(st.size < 45 * 1024 * 1024, `output.mp4 exceeds 45 MB ceiling: ${(st.size / (1024 * 1024)).toFixed(2)} MB`);

  const probe = await probeMedia(MP4_PATH);
  assert.equal(probe.hasVideo, true);
  assert.equal(probe.hasAudio, true);
  assert.equal(probe.width, 1920);
  assert.equal(probe.height, 1080);
  assert.ok(Math.abs(probe.fps - 60) < 0.05, `Expected 60fps, got ${probe.fps}`);
  assert.equal(probe.videoCodec, 'h264');
  assert.equal(probe.audioCodec, 'aac');
  assert.equal(probe.sampleRate, 48000);
  assert.equal(probe.channels, 2);
  assert.ok(Math.abs(probe.duration - 55) <= 0.35, `Expected ~55s duration, got ${probe.duration}s`);
  assert.ok(probe.avSyncDelta !== null && probe.avSyncDelta <= 0.15, `A/V sync delta too large: ${probe.avSyncDelta}s`);
});

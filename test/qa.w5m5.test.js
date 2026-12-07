import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { PALETTE, LAYOUT } from '../src/core/palette.js';
import { Node, Group } from '../src/core/node.js';
import { AssetRegistry } from '../src/core/asset-registry.js';
import { TextNode } from '../src/primitives/text-node.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { Axes } from '../src/primitives/axes.js';
import { EditorialCallout, LowerThird, CitationBadge, SvgIcon } from '../src/primitives/editorial-kit.js';
import { Molecule2D } from '../src/primitives/molecule-2d.js';
import { VectorField2D } from '../src/primitives/vector-field-2d.js';
import { SpringRibbon } from '../src/primitives/spring-ribbon.js';
import { MultiPlaneMedia } from '../src/primitives/multi-plane-media.js';
import { LiveHistogram } from '../src/primitives/live-histogram.js';
import { ArchivalMedia } from '../src/primitives/archival-media.js';
import { SimTrace } from '../src/sim/sim-trace.js';
import { PhysicsWorld2D } from '../src/sim/physics-world-2d.js';
import { AgentSim2D } from '../src/sim/agent-sim-2d.js';
import { AlgoTrace } from '../src/sim/algo-trace.js';
import { NeuralNetViz } from '../src/sim/neural-net-viz.js';
import { SpatialWorld, CameraJourney } from '../src/director/spatial-world.js';
import { masterAudioBuffer } from '../src/audio/loudness.js';

import { AudioAuditor, auditAudioMix, auditAudioGraph } from '../src/qa/audio-auditor.js';
import { SimAuditor, auditSimulations } from '../src/qa/sim-auditor.js';
import { AssetAuditor, auditAssets } from '../src/qa/asset-auditor.js';
import {
  auditCompoundSubBounds,
  auditSpatialPanWindows,
  auditSceneGeometry,
} from '../src/qa/visual-auditor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const BANNED_SERIF_FONT = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);

function extractStaticModuleSpecifiers(code) {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const specifiers = [];
  const re = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    specifiers.push(m[1]);
  }
  return specifiers;
}

function makeMasteredSineStereo({ durationSec = 1.5, sampleRate = 48000, freqHz = 440 } = {}) {
  const len = Math.round(durationSec * sampleRate);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const v = 0.25 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    left[i] = v;
    right[i] = v;
  }
  const mastered = masterAudioBuffer({ left, right, sampleRate }, { targetLufs: -14.0, truePeakDb: -1.0 });
  return {
    left: mastered.left,
    right: mastered.right,
    sampleRate,
    durationSec,
  };
}

function makeMasteredSineMono({ durationSec = 1.5, sampleRate = 48000, freqHz = 440 } = {}) {
  const len = Math.round(durationSec * sampleRate);
  const mono = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    mono[i] = 0.25 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  const mastered = masterAudioBuffer({ mono, sampleRate, channels: 1 }, { targetLufs: -14.0, truePeakDb: -1.0 });
  return {
    samples: mastered.left,
    sampleRate,
    durationSec,
  };
}

// ---------------------------------------------------------------------------
// 1. Browser-Safe Static Purity & Determinism Invariants
// ---------------------------------------------------------------------------

test('Track 5A QA modules obey 100% browser-safe static purity and determinism invariants', async () => {
  const bannedFontRe = new RegExp(`\\b${BANNED_SERIF_FONT}\\b`, 'i');
  const newModules = new Set([
    'src/qa/audio-auditor.js',
    'src/qa/sim-auditor.js',
    'src/qa/asset-auditor.js',
  ]);
  const files = [
    'src/qa/audio-auditor.js',
    'src/qa/sim-auditor.js',
    'src/qa/asset-auditor.js',
    'src/qa/visual-auditor.js',
  ];

  for (const rel of files) {
    const code = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
    const specs = extractStaticModuleSpecifiers(code);

    for (const spec of specs) {
      assert.equal(spec.startsWith('node:'), false, `${rel} must not statically import "${spec}"`);
      assert.equal(
        /(?:^|\/)(?:render|studio)(?:\/|$)/.test(spec) || /manifest-verifier\.js/i.test(spec),
        false,
        `${rel} must not statically import Node-only "${spec}"`,
      );
    }
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${rel} must not use Math.random()`);
    if (newModules.has(rel)) {
      assert.equal(/\bDate\.now\s*\(/.test(code), false, `${rel} must not use Date.now()`);
    }
    assert.equal(/\b_nextId\b/.test(code), false, `${rel} must not use module-global _nextId`);
    assert.equal(bannedFontRe.test(code), false, `${rel} must not reference banned legacy serif font`);
  }

  assert.equal(typeof AudioAuditor, 'function');
  assert.equal(typeof auditAudioMix, 'function');
  assert.equal(typeof auditAudioGraph, 'function');
  assert.equal(typeof SimAuditor, 'function');
  assert.equal(typeof auditSimulations, 'function');
  assert.equal(typeof AssetAuditor, 'function');
  assert.equal(typeof auditAssets, 'function');
  assert.equal(typeof auditCompoundSubBounds, 'function');
  assert.equal(typeof auditSpatialPanWindows, 'function');
});

// ---------------------------------------------------------------------------
// 2. AudioAuditor Tests
// ---------------------------------------------------------------------------

test('AudioAuditor validates input types/ranges loudly and passes compliant mastered mixes', () => {
  const validStereo = makeMasteredSineStereo({ durationSec: 1.5 });

  assert.throws(() => auditAudioMix(null), TypeError);
  assert.throws(() => auditAudioMix('bad'), TypeError);
  assert.throws(() => auditAudioMix([]), TypeError);
  assert.throws(() => auditAudioMix({}), TypeError);
  assert.throws(() => auditAudioMix({ left: [0, 1] }), TypeError);
  assert.throws(() => auditAudioMix({ left: new Float32Array(10), right: new Float32Array(8) }), RangeError);
  assert.throws(() => auditAudioMix({ left: new Float32Array(10), sampleRate: 0 }), RangeError);
  assert.throws(() => auditAudioMix({ left: new Float32Array(10), sampleRate: -48000 }), RangeError);
  assert.throws(() => auditAudioMix(validStereo, 'invalid-graph'), TypeError);
  assert.throws(() => auditAudioMix(validStereo, null, { targetLufs: NaN }), RangeError);
  assert.throws(() => auditAudioMix(validStereo, null, { lufsTolerance: -1 }), RangeError);
  assert.throws(() => auditAudioMix(validStereo, null, { maxTruePeakDb: 1 }), RangeError);
  assert.throws(() => auditAudioMix(validStereo, null, { avSyncToleranceSec: -0.5 }), RangeError);
  assert.throws(() => auditAudioGraph(null), TypeError);
  assert.throws(() => auditAudioGraph({ foo: 1 }), TypeError);
  assert.throws(() => new AudioAuditor('bad'), TypeError);
  assert.throws(() => new AudioAuditor({ targetLufs: 5 }), RangeError);

  const tl = new Timeline({ fps: 60, duration: 1.5 });
  tl.loadBeats([
    { id: 'b1', start: 0, end: 0.7, text: 'Câu một'.normalize('NFC') },
    { id: 'b2', start: 0.8, end: 1.5, text: 'Câu hai'.normalize('NFC') },
  ]);
  tl.addVoice({ beatId: 'b1', time: 0.0, durationSec: 0.55, volume: 0.85 });
  tl.addVoice({ beatId: 'b2', time: 0.85, durationSec: 0.55, volume: 0.85 });
  tl.addBgm({ time: 0, end: 1.5, audioPath: 'assets/sfx/ambient_pad.mp3', volume: 0.16, duckTo: 0.28 });
  tl.sfx('chime', 0.2, { volume: 0.5 });
  tl.bake();

  const auditor = new AudioAuditor();
  const mixReport = auditor.audit(validStereo, tl);
  assert.equal(mixReport.auditor, 'audio');
  assert.equal(mixReport.passed, true, `Expected clean audio pass, got ${JSON.stringify(mixReport.errors)}`);
  assert.equal(mixReport.errors.length, 0);
  assert.equal(mixReport.warnings.length, 0);
  assert.ok(Math.abs(mixReport.metrics.integratedLufs - (-14.0)) <= 1.0);
  assert.ok(mixReport.metrics.truePeakDbtp <= -1.0);

  // Also test { samples: Float32Array, sampleRate } input shape
  const validMono = makeMasteredSineMono({ durationSec: 1.5 });
  const monoReport = auditor.auditMix(validMono);
  assert.equal(monoReport.auditor, 'audio');
  assert.equal(monoReport.passed, true, `Expected mono samples pass, got ${JSON.stringify(monoReport.errors)}`);

  // Plain AudioEventGraph from toAudioEventGraph() without beats or durationSec skips beat-grid check cleanly
  const plainGraphReport = auditAudioGraph(tl.toAudioEventGraph());
  assert.equal(plainGraphReport.passed, true, `Expected plain graph pass, got ${JSON.stringify(plainGraphReport.errors)}`);
});

test('AudioAuditor detects 100% of injected audio defects (silence, LUFS, true-peak, clipping, NaN, VO overlap, bed gain, A/V drift)', () => {
  const sr = 48000;
  const len = sr; // 1.0s

  // 1. Silent mix / dead air
  const silent = { left: new Float32Array(len), right: new Float32Array(len), sampleRate: sr };
  const silentRes = auditAudioMix(silent);
  assert.equal(silentRes.passed, false);
  assert.ok(silentRes.errors.some((e) => e.rule === 'audio-silent-mix'));
  assert.equal(auditAudioMix(silent, null, { allowSilence: true }).passed, true);

  // 2. Integrated LUFS out of range (-26 LUFS vs -14 LUFS target)
  const quiet = new Float32Array(len);
  for (let i = 0; i < len; i++) quiet[i] = 0.05 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const quietRes = auditAudioMix({ left: quiet, right: new Float32Array(quiet), sampleRate: sr });
  assert.equal(quietRes.passed, false);
  assert.ok(quietRes.errors.some((e) => e.rule === 'audio-lufs-out-of-range'));
  const nonStrictLufs = auditAudioMix({ left: quiet, right: new Float32Array(quiet), sampleRate: sr }, null, { strictLoudness: false });
  assert.equal(nonStrictLufs.passed, true);
  assert.ok(nonStrictLufs.warnings.some((w) => w.rule === 'audio-lufs-out-of-range'));

  // 3. True peak hot (-1.0 < dBTP <= -0.3) and severe (> -0.3 dBTP)
  const baseMastered = makeMasteredSineStereo({ durationSec: 1.0 });
  const hotL = new Float32Array(baseMastered.left);
  const hotR = new Float32Array(baseMastered.right);
  hotL[24000] = 0.93;
  hotR[24000] = 0.93;
  const hotRes = auditAudioMix({ left: hotL, right: hotR, sampleRate: sr });
  assert.equal(hotRes.passed, true, `Expected hot true-peak warning-only pass, got ${JSON.stringify(hotRes.errors)}`);
  assert.ok(hotRes.warnings.some((w) => w.rule === 'audio-true-peak-hot'));
  const hotStrict = auditAudioMix({ left: hotL, right: hotR, sampleRate: sr }, null, { strictTruePeak: true });
  assert.equal(hotStrict.passed, false);
  assert.ok(hotStrict.errors.some((e) => e.rule === 'audio-true-peak-hot'));

  const severeL = new Float32Array(baseMastered.left);
  const severeR = new Float32Array(baseMastered.right);
  severeL[24000] = 0.985;
  severeR[24000] = 0.985;
  const severeRes = auditAudioMix({ left: severeL, right: severeR, sampleRate: sr });
  assert.equal(severeRes.passed, false);
  assert.ok(severeRes.errors.some((e) => e.rule === 'audio-true-peak-severe'));

  // 4. Int16 clipping (>= 1.0) & non-finite sample (NaN)
  const validStereo = makeMasteredSineStereo({ durationSec: 1.0 });
  const clipped = new Float32Array(validStereo.left);
  clipped[120] = 1.02;
  const clipRes = auditAudioMix({ left: clipped, right: validStereo.right, sampleRate: sr });
  assert.equal(clipRes.passed, false);
  assert.ok(clipRes.errors.some((e) => e.rule === 'audio-sample-clipping'));

  const nanBuf = new Float32Array(validStereo.left);
  nanBuf[240] = Number.NaN;
  const nanRes = auditAudioMix({ left: nanBuf, right: validStereo.right, sampleRate: sr });
  assert.equal(nanRes.passed, false);
  assert.ok(nanRes.errors.some((e) => e.rule === 'audio-non-finite-sample'));

  // 5. VO beat overlap + concurrent bed gain clipping risk + invalid negative gain
  const badTl = new Timeline({ fps: 60, duration: 2.0 });
  badTl.loadBeats([
    { id: 'b1', start: 0, end: 0.8, text: 'Một'.normalize('NFC') },
    { id: 'b2', start: 0.8, end: 2.0, text: 'Hai'.normalize('NFC') },
  ]);
  badTl.addVoice({ beatId: 'b1', time: 0.0, durationSec: 1.1, volume: 0.9 });
  badTl.addVoice({ beatId: 'b2', time: 0.9, durationSec: 0.7, volume: 0.9 });
  badTl.bake();

  const voGraphRes = auditAudioGraph(badTl);
  assert.equal(voGraphRes.passed, false);
  assert.ok(voGraphRes.errors.some((e) => e.rule === 'audio-vo-overlap'));

  const hotBedGraph = {
    durationSec: 2.0,
    sampleRate: sr,
    bgmTracks: [{ time: 0, end: 2.0, volume: 0.85, duckTo: 1.0 }],
    ambientScores: [{ time: 0, durationSec: 2.0, volume: 0.65, duckTo: 1.0 }],
    sfxEvents: [],
    voiceTracks: [],
  };
  const bedRes = auditAudioGraph(hotBedGraph);
  assert.equal(bedRes.passed, true);
  assert.ok(bedRes.warnings.some((w) => w.rule === 'audio-bed-clipping-risk'));

  const negGainGraph = {
    durationSec: 1.0,
    sampleRate: sr,
    bgmTracks: [{ time: 0, end: 1.0, volume: -0.2 }],
    ambientScores: [],
    sfxEvents: [],
    voiceTracks: [],
  };
  const negGainRes = auditAudioGraph(negGainGraph);
  assert.equal(negGainRes.passed, false);
  assert.ok(negGainRes.errors.some((e) => e.rule === 'audio-invalid-gain'));

  // 6. A/V duration sync drift (> 0.10s)
  const driftRes = auditAudioMix(validStereo, { durationSec: 1.5, sfxEvents: [] });
  assert.equal(driftRes.passed, false);
  assert.ok(driftRes.errors.some((e) => e.rule === 'audio-av-sync-drift'));
});

// ---------------------------------------------------------------------------
// 3. SimAuditor Tests
// ---------------------------------------------------------------------------

test('SimAuditor validates inputs loudly and passes all 5 valid Wave 5 sim/trace nodes cleanly', () => {
  assert.throws(() => auditSimulations(null), TypeError);
  assert.throws(() => auditSimulations('bad'), TypeError);
  assert.throws(() => auditSimulations({}), TypeError);
  assert.throws(() => auditSimulations([], { maxCoord: -1 }), RangeError);
  assert.throws(() => auditSimulations([], { channelBounds: { p: [1, 0] } }), RangeError);
  assert.throws(() => new SimAuditor('bad'), TypeError);

  const emptyStage = new Stage();
  assert.equal(auditSimulations(emptyStage).passed, true);
  assert.equal(auditSimulations(emptyStage).metrics.simNodeCount, 0);
  const reqEmpty = auditSimulations(emptyStage, { requireSimNodes: true });
  assert.equal(reqEmpty.passed, false);
  assert.ok(reqEmpty.errors.some((e) => e.rule === 'sim-no-nodes'));

  const stage = new Stage();
  const physics = new PhysicsWorld2D({ id: 'qa_phys', fps: 60, durationInFrames: 60, seed: 11 });
  physics.addBody({ id: 'ball', shape: 'circle', x: 0, y: -120, radius: 18, mass: 1 });
  physics.addWall({ id: 'floor', x1: -200, y1: 120, x2: 200, y2: 120 });
  physics.bake();

  const sirAgents = new AgentSim2D({ id: 'qa_sir', mode: 'sir', agentCount: 24, durationInFrames: 60, seed: 22 });
  sirAgents.bake();

  const marketAgents = new AgentSim2D({ id: 'qa_market', mode: 'market', agentCount: 20, durationInFrames: 60, seed: 33 });
  marketAgents.bake();

  const algoSort = new AlgoTrace({ id: 'qa_sort', algorithm: 'quicksort', count: 8, durationInFrames: 60, seed: 44 });
  const algoGraph = new AlgoTrace({ id: 'qa_astar', algorithm: 'astar', cols: 5, rows: 4, durationInFrames: 60, seed: 55 });
  const algoHeap = new AlgoTrace({ id: 'qa_heap', algorithm: 'binary-heap', durationInFrames: 60, seed: 66 });

  const nn = new NeuralNetViz({ id: 'qa_nn', dataset: 'xor', durationInFrames: 45, stepsPerFrame: 2, seed: 77 });
  const ribbon = new SpringRibbon({ id: 'qa_rib', durationInFrames: 45, seed: 88 });
  ribbon.bake();

  const nestedGroup = new Group({ id: 'qa_grp' });
  nestedGroup.add(marketAgents, algoGraph);
  stage.add(physics, sirAgents, algoSort, algoHeap, nn, ribbon, nestedGroup);

  const auditor = new SimAuditor();
  const res = auditor.audit(stage, { verifyRebake: true });
  assert.equal(res.auditor, 'sim');
  assert.equal(res.passed, true, `Expected all 8 valid sim nodes to pass, got ${JSON.stringify(res.errors)}`);
  assert.equal(res.errors.length, 0);
  assert.equal(res.metrics.simNodeCount, 8);
});

test('SimAuditor detects 100% of injected sim defects (NaN, coord explosion, prob bounds, conservation, seek/rebake drift)', () => {
  // 1. Non-finite trace + non-finite event
  const nanTrace = new SimTrace({
    fps: 60,
    durationInFrames: 20,
    entityCount: 2,
    channels: ['x', 'y'],
    data: new Float32Array(20 * 2 * 2),
  });
  nanTrace.data[7] = Number.NaN;
  const nanNode = { id: 'bad_nan', getTrace: () => nanTrace };
  const nanRes = auditSimulations([nanNode]);
  assert.equal(nanRes.passed, false);
  assert.ok(nanRes.errors.some((e) => e.rule === 'sim-non-finite-trace'));

  // 2. Coordinate explosion (> maxCoord)
  const expTrace = new SimTrace({
    fps: 60,
    durationInFrames: 12,
    entityCount: 1,
    channels: ['x', 'y'],
    data: new Float32Array(12 * 2),
  });
  expTrace.data[10] = 2.5e5;
  const expRes = auditSimulations([{ id: 'bad_coord', trace: expTrace }]);
  assert.equal(expRes.passed, false);
  assert.ok(expRes.errors.some((e) => e.rule === 'sim-coord-out-of-bounds'));

  // 3. Probability / Normalized channel out-of-bounds
  const probData = new Float32Array(10 * 2);
  probData.fill(0.5);
  probData[9] = 1.45; // 'accuracy' > 1
  const probTrace = new SimTrace({
    fps: 60,
    durationInFrames: 10,
    entityCount: 1,
    channels: ['loss', 'accuracy'],
    data: probData,
  });
  const probRes = auditSimulations([{ id: 'bad_prob', trace: probTrace }]);
  assert.equal(probRes.passed, false);
  assert.ok(probRes.errors.some((e) => e.rule === 'sim-channel-out-of-bounds'));

  // Custom channelBounds check
  const customBoundRes = auditSimulations([{ id: 'bad_custom', trace: probTrace }], {
    channelBounds: { loss: [0, 0.25] },
  });
  assert.equal(customBoundRes.passed, false);
  assert.ok(customBoundRes.errors.some((e) => e.rule === 'sim-channel-out-of-bounds'));

  // 4. Conservation violation on AgentSim2D market wealth & custom conserveChannels
  const market = new AgentSim2D({ id: 'bad_market', mode: 'market', agentCount: 10, durationInFrames: 20, seed: 99 });
  market.bake();
  // Inject artificial wealth creation at frame 10, entity 0, channel 'value' (index 4)
  market.trace.data[10 * market.trace.entityCount * market.trace.stride + 4] += 50.0;
  const marketRes = auditSimulations([market]);
  assert.equal(marketRes.passed, false);
  assert.ok(marketRes.errors.some((e) => e.rule === 'sim-conservation-violation'));

  const hookFailNode = {
    id: 'bad_hook',
    trace: new SimTrace({ fps: 60, durationInFrames: 10, entityCount: 1, channels: ['mass'], data: new Float32Array(10).fill(1) }),
    auditConservation: () => false,
  };
  const hookRes = auditSimulations([hookFailNode]);
  assert.equal(hookRes.passed, false);
  assert.ok(hookRes.errors.some((e) => e.rule === 'sim-conservation-violation'));

  // 5. Seek non-determinism (0 -> N -> M -> N returns different Float32 readout) + rebake drift
  let callsToN = 0;
  const targetN = Math.floor(20 * 0.25);
  const backing = new Float32Array(20 * 2).fill(1);
  const flakyTrace = {
    frameCount: 20,
    entityCount: 1,
    stride: 2,
    channels: ['x', 'y'],
    data: backing,
    events: [],
    validate: () => ({ valid: true, nonFiniteCount: 0, firstNonFinite: null }),
    sampleAtFrame: (f) => {
      const vals = new Float32Array([f, f * 2]);
      if (f === targetN) {
        callsToN += 1;
        if (callsToN > 1) vals[0] += 0.5;
      }
      return { frame: f, values: vals };
    },
    computeHash: () => '0123456789abcdef',
  };
  let bakeCounter = 0;
  const flakyNode = {
    id: 'bad_seek',
    trace: flakyTrace,
    bake: () => {
      bakeCounter += 1;
      return {
        ...flakyTrace,
        computeHash: () => (bakeCounter === 1 ? 'aaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbb'),
      };
    },
  };
  const seekRes = auditSimulations([flakyNode], { verifyRebake: true });
  assert.equal(seekRes.passed, false);
  assert.ok(seekRes.errors.some((e) => e.rule === 'sim-seek-non-deterministic'));
  assert.ok(seekRes.errors.some((e) => e.rule === 'sim-rebake-non-deterministic'));
});

// ---------------------------------------------------------------------------
// 4. AssetAuditor Tests
// ---------------------------------------------------------------------------

test('AssetAuditor validates options, passes real repository manifest + Vietnamese NFC WOFF2 fonts, and inspects Stage + AssetRegistry', async () => {
  await assert.rejects(() => auditAssets('bad'), TypeError);
  await assert.rejects(() => auditAssets({ manifest: 'bad' }), TypeError);
  await assert.rejects(() => auditAssets({ registry: {} }), TypeError);
  assert.throws(() => new AssetAuditor('bad'), TypeError);

  // Real repository audit (disk manifest 199 assets + 87 WOFF2 Vietnamese NFC faces)
  const repoReport = await auditAssets({ rootDir: REPO_ROOT });
  assert.equal(repoReport.auditor, 'asset');
  assert.equal(repoReport.passed, true, `Expected repo asset audit pass, got ${JSON.stringify(repoReport.errors)}`);
  assert.equal(repoReport.errors.length, 0);
  assert.ok(repoReport.metrics.diskCheckedCount >= 190);
  assert.ok(repoReport.metrics.woff2Count >= 80);
  assert.ok(repoReport.metrics.vietnameseCodepointsChecked >= 134);

  // Stage + AssetRegistry pass (with bundled icon & archival plate)
  const manifestJson = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'assets', 'manifest.json'), 'utf8'));
  const registry = new AssetRegistry({ manifest: manifestJson });
  const stage = new Stage();
  const label = new TextNode({
    id: 'vn_label',
    text: 'Phương trình vi phân'.normalize('NFC'),
    fontFamily: 'sans',
    x: 0,
    y: -120,
  });
  const icon = new SvgIcon({ id: 'ic_book', icon: 'book-open', registry, x: 0, y: 40 });
  const archival = new ArchivalMedia({
    id: 'arch_plate',
    src: 'assets/archival/archival-grid-plate.png',
    width: 320,
    height: 200,
    x: 0,
    y: 220,
  });
  stage.add(label, icon, archival);

  const stageReport = await new AssetAuditor({ checkDisk: false, checkFonts: false }).audit({
    stage,
    registry,
  });
  assert.equal(stageReport.passed, true, `Expected stage asset pass, got ${JSON.stringify(stageReport.errors)}`);
});

test('AssetAuditor detects 100% of injected asset defects (remote URLs, banned font, missing manifest entry, checksum mismatch, corrupt zero-byte file, missing VN NFC glyphs)', async () => {
  // 1. Remote URLs (https://, //, scriptable data: SVG, remote CSS @font-face) + banned serif font
  const stageBad = new Stage();
  const mockRemote = { id: 'remote_img', type: 'ArchivalMedia', src: 'https://cdn.example.com/leak.png' };
  const mockProtoRel = { id: 'proto_rel', type: 'ArchivalMedia', imageSrc: '//evil.example.com/a.png' };
  const mockDataScript = {
    id: 'xss_svg',
    type: 'SvgIcon',
    src: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  };
  const badFontNode = new TextNode({
    id: 'bad_font',
    text: 'Tiếng Việt'.normalize('NFC'),
    fontFamily: `"${BANNED_SERIF_FONT}", serif`,
  });
  stageBad.add(badFontNode);
  stageBad.root.children.push(mockRemote, mockProtoRel, mockDataScript);

  const badRes = await auditAssets({
    stage: stageBad,
    css: `@font-face { font-family: "${BANNED_SERIF_FONT}"; src: url(https://fonts.example.com/g.woff2); }`,
    checkDisk: false,
    checkFonts: false,
  });
  assert.equal(badRes.passed, false);
  const remoteErrors = badRes.errors.filter((e) => e.rule === 'asset-remote-url-forbidden');
  assert.ok(remoteErrors.length >= 4, `Expected >= 4 remote URL errors, got ${remoteErrors.length}`);
  assert.ok(badRes.errors.some((e) => e.rule === 'asset-banned-font'));

  // 2. Missing manifest entry & SHA-256 checksum mismatch via browser-safe fetchFn
  const goodPayload = new TextEncoder().encode('hello-asset');
  const goodHash = crypto.createHash('sha256').update(goodPayload).digest('hex');
  const testManifest = {
    version: 1,
    assets: [
      {
        id: 'archival/sample',
        path: 'assets/archival/sample.png',
        category: 'archival',
        sha256: goodHash,
        bytes: goodPayload.byteLength,
      },
    ],
  };

  const stageMissing = new Stage();
  stageMissing.root.children.push({
    id: 'missing_ref',
    type: 'ArchivalMedia',
    src: 'assets/archival/not-in-manifest.png',
  });
  const missingEntryRes = await auditAssets({
    stage: stageMissing,
    manifest: testManifest,
    checkDisk: false,
    checkFonts: false,
  });
  assert.equal(missingEntryRes.passed, false);
  assert.ok(missingEntryRes.errors.some((e) => e.rule === 'asset-missing-manifest-entry'));

  const stageMismatch = new Stage();
  stageMismatch.root.children.push({
    id: 'tampered_ref',
    type: 'ArchivalMedia',
    src: 'assets/archival/sample.png',
  });
  const tamperedBytes = new TextEncoder().encode('tampered-xx');
  const mismatchRes = await auditAssets({
    stage: stageMismatch,
    manifest: testManifest,
    verifySha256: true,
    checkDisk: false,
    checkFonts: false,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => tamperedBytes.buffer }),
  });
  assert.equal(mismatchRes.passed, false);
  assert.ok(mismatchRes.errors.some((e) => e.rule === 'asset-checksum-mismatch'));

  // 3. Isolated temp directory tests for Node disk corrupt zero-byte file & broken Vietnamese font coverage
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-asset-qa-'));
  try {
    const archDir = path.join(tmpDir, 'assets', 'archival');
    const fontsDir = path.join(tmpDir, 'assets', 'fonts');
    await fs.mkdir(archDir, { recursive: true });
    await fs.mkdir(fontsDir, { recursive: true });

    // Create zero-byte corrupt file whose manifest expects 100 bytes
    const zeroFile = path.join(archDir, 'corrupt.png');
    await fs.writeFile(zeroFile, Buffer.alloc(0));
    const diskManifest = {
      version: 1,
      assets: [
        {
          id: 'archival/corrupt',
          path: 'assets/archival/corrupt.png',
          category: 'archival',
          sha256: 'a'.repeat(64),
          bytes: 100,
        },
        {
          id: 'archival/gone',
          path: 'assets/archival/gone.png',
          category: 'archival',
          sha256: 'b'.repeat(64),
          bytes: 50,
        },
      ],
    };
    await fs.writeFile(path.join(tmpDir, 'assets', 'manifest.json'), JSON.stringify(diskManifest), 'utf8');

    // Minimal invalid fonts.css referencing missing WOFF2 + banned serif font
    const badCssPath = path.join(fontsDir, 'fonts.css');
    await fs.writeFile(
      badCssPath,
      `@font-face { font-family: "Be Vietnam Pro"; src: url("./missing.woff2"); unicode-range: U+0000-00FF; }\n/* ${BANNED_SERIF_FONT} */\n`,
      'utf8',
    );

    const diskReport = await auditAssets({
      rootDir: tmpDir,
      checkDisk: true,
      checkFonts: true,
    });
    assert.equal(diskReport.passed, false);
    assert.ok(diskReport.errors.some((e) => e.rule === 'asset-corrupt-empty-file'));
    assert.ok(diskReport.errors.some((e) => e.rule === 'asset-checksum-mismatch'));
    assert.ok(diskReport.errors.some((e) => e.rule === 'asset-missing-file'));
    assert.ok(diskReport.errors.some((e) => e.rule === 'asset-banned-font'));
    assert.ok(diskReport.errors.some((e) => e.rule === 'asset-font-missing-vietnamese-nfc'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. VisualAuditor: auditCompoundSubBounds & auditSpatialPanWindows
// ---------------------------------------------------------------------------

test('VisualAuditor auditCompoundSubBounds validates inputs, passes valid compound/sim primitives, and catches collisions + invalid geometry', () => {
  assert.throws(() => auditCompoundSubBounds(null, 0), TypeError);
  assert.throws(() => auditCompoundSubBounds([], -1), RangeError);
  assert.throws(() => auditCompoundSubBounds([], 0.5), RangeError);
  assert.throws(() => auditCompoundSubBounds([], 0, 'bad'), TypeError);

  // Clean passes across compound & sim primitives (intentional overlap whitelists prevent false positives)
  const stage = new Stage();
  const callout = new EditorialCallout({
    id: 'clean_callout',
    kicker: 'ĐỊNH LÝ'.normalize('NFC'),
    title: 'Đạo hàm tại điểm'.normalize('NFC'),
    body: 'Giới hạn tỉ số sai phân khi h tiến tới 0.'.normalize('NFC'),
    x: -420,
    y: -220,
    width: 460,
  });
  const lowerThird = new LowerThird({
    id: 'clean_lt',
    name: 'GS. Toán Học'.normalize('NFC'),
    role: 'Viện Nghiên cứu'.normalize('NFC'),
    x: -420,
    y: 220,
  });
  const citation = new CitationBadge({
    id: 'clean_cit',
    source: 'Euler, Introductio',
    year: '1748',
    x: 400,
    y: -260,
  });
  const mol = new Molecule2D({
    id: 'clean_mol',
    atoms: [
      { id: 'c1', element: 'C', x: -60, y: 0, charge: '+' },
      { id: 'o1', element: 'O', x: 60, y: 0, charge: '-' },
    ],
    bonds: [{ from: 'c1', to: 'o1', order: 2 }],
    curvedArrows: [{ id: 'arr1', from: { atomId: 'o1' }, to: { atomId: 'c1' } }],
    x: 420,
    y: -40,
  });
  const vf = new VectorField2D({
    id: 'clean_vf',
    width: 320,
    height: 220,
    fn: (x, y) => [x - y, x + y],
    jacobianMatrix: [[1, -1], [1, 1]],
    showEigenmodes: true,
    showEigenLabels: true,
    x: 420,
    y: 220,
  });
  const nn = new NeuralNetViz({ id: 'clean_nn', dataset: 'xor', durationInFrames: 20, width: 420, height: 220, x: 0, y: 0 });
  const phys = new PhysicsWorld2D({ id: 'clean_phys', durationInFrames: 20, x: 0, y: -280 });
  phys.addBody({ id: 'p1', shape: 'circle', x: -10, y: 0, radius: 20 });
  phys.addBody({ id: 'p2', shape: 'circle', x: 10, y: 0, radius: 20 }); // intentionally overlapping bodies
  phys.bake();
  const rib = new SpringRibbon({ id: 'clean_rib', durationInFrames: 20, x: 0, y: 260 });
  rib.bake();

  stage.add(callout, lowerThird, citation, mol, vf, nn, phys, rib);

  const cleanSubRes = auditCompoundSubBounds(stage.root.children, 0, {
    width: stage.width,
    height: stage.height,
    camera: stage.camera,
  });
  assert.equal(cleanSubRes.auditor, 'visual');
  assert.equal(cleanSubRes.passed, true, `Expected clean compound sub-bounds pass, got ${JSON.stringify(cleanSubRes.errors)}`);
  assert.ok(cleanSubRes.metrics.nodesWithSubBounds >= 8);

  // Defect 1: Intra-component colliding sibling labels/panels
  const collidingMock = {
    id: 'broken_card',
    type: 'EditorialCallout',
    visible: true,
    opacity: 1,
    getAuditSubBounds: () => [
      { id: 'card_title', kind: 'text', x: 300, y: 200, width: 220, height: 48 },
      { id: 'card_badge', kind: 'label', x: 340, y: 210, width: 120, height: 36 },
    ],
  };
  const overlapRes = auditCompoundSubBounds([collidingMock], 0, { coordinateSpace: 'screen' });
  assert.equal(overlapRes.passed, false);
  assert.ok(overlapRes.errors.some((e) => e.rule === 'compound-subbound-overlap'));

  // Defect 2: Invalid sub-bound geometry (NaN / negative width)
  const invalidSubMock = {
    id: 'broken_geom_node',
    type: 'EditorialCallout',
    visible: true,
    opacity: 1,
    getAuditSubBounds: () => [
      { id: 'bad_box', kind: 'panel', x: 300, y: 200, width: -15, height: Number.NaN },
    ],
  };
  const invalidRes = auditCompoundSubBounds([invalidSubMock], 0, { coordinateSpace: 'screen' });
  assert.equal(invalidRes.passed, false);
  assert.ok(invalidRes.errors.some((e) => e.rule === 'subbound-invalid-geometry'));

  // Defect 3: Sub-bound viewport clipping & safe-margin violation
  const clippedSubMock = {
    id: 'clipped_sub_node',
    type: 'EditorialCallout',
    visible: true,
    opacity: 1,
    getAuditSubBounds: () => [
      { id: 'edge_lbl', kind: 'text', x: 1850, y: 200, width: 120, height: 40 },
    ],
  };
  const clippedRes = auditCompoundSubBounds([clippedSubMock], 0, { coordinateSpace: 'screen' });
  assert.equal(clippedRes.passed, false);
  assert.ok(clippedRes.errors.some((e) => e.rule === 'clipping'));
  assert.ok(clippedRes.errors.some((e) => e.rule === 'safe-margin'));

  // Panel completely enclosing an inner label is intentionally allowed
  const panelContainingLabel = {
    id: 'ok_panel_card',
    type: 'EditorialCallout',
    visible: true,
    opacity: 1,
    getAuditSubBounds: () => [
      { id: 'outer_panel', kind: 'panel', x: 200, y: 200, width: 320, height: 140 },
      { id: 'inner_text', kind: 'text', x: 224, y: 224, width: 240, height: 40 },
    ],
  };
  assert.equal(auditCompoundSubBounds([panelContainingLabel], 0, { coordinateSpace: 'screen' }).passed, true);

  // Integration into auditSceneGeometry()
  const badStage = new Stage();
  const badTl = new Timeline({ fps: 60, duration: 1 });
  const badCompound = new Node({ id: 'bad_compound_wrap' });
  badCompound.type = 'EditorialCallout';
  badCompound.getAuditSubBounds = () => [
    { id: 'sub_a', kind: 'text', x: -120, y: -40, width: 140, height: 48 },
    { id: 'sub_b', kind: 'label', x: -40, y: -20, width: 140, height: 48 },
  ];
  badCompound.getScreenBounds = () => ({ x: 840, y: 500, width: 220, height: 68 });
  badStage.add(badCompound);
  badTl.registerRoot(badStage.root);
  badTl.bake();

  const geoRes = auditSceneGeometry(badStage, badTl, [0]);
  assert.equal(geoRes.passed, false);
  assert.ok(geoRes.violations.some((v) => v.rule === 'compound-subbound-overlap'));
});

test('VisualAuditor auditSpatialPanWindows handles non-spatial scenes, suppresses transient flight crossings, and catches landing clip + dangling labels + midflight occlusion', () => {
  assert.throws(() => auditSpatialPanWindows(null), TypeError);
  assert.throws(() => auditSpatialPanWindows(new Stage(), 'bad'), TypeError);

  // Non-spatial stage returns inactive cleanly
  const plainStage = new Stage();
  const plainTl = new Timeline({ fps: 60, duration: 1 });
  plainTl.bake();
  const inactive = auditSpatialPanWindows(plainStage, plainTl);
  assert.equal(inactive.active, false);
  assert.equal(inactive.passed, true);
  assert.deepEqual(inactive.windows, []);

  // SpatialWorld + CameraJourney.schedule(timeline, camera) (without attaching .journey onto stage)
  const world = new SpatialWorld();
  world.addZone({ id: 'z1', x: -1500, y: 0, width: 1920, height: 1080 });
  world.addZone({ id: 'z2', x: 1500, y: 0, width: 1920, height: 1080 });

  const journey = new CameraJourney();
  journey.addWaypoint({ id: 'wp1', zoneId: 'z1', at: 0.0, flightDuration: 0.0, dwellDuration: 1.0, x: -1500, y: 0, zoom: 1.0, driftAmp: 0 });
  journey.addWaypoint({ id: 'wp2', zoneId: 'z2', at: 1.0, flightDuration: 1.0, dwellDuration: 1.0, x: 1500, y: 0, zoom: 1.0, driftAmp: 0 });

  const stage = new Stage();
  const tl = new Timeline({ fps: 60, duration: 3.0 });
  tl.registerRoot(stage.root);
  tl.registerCamera(stage.camera);
  journey.schedule(tl, stage.camera);

  const z1Title = new TextNode({
    id: 'z1_title',
    text: 'Vùng Một'.normalize('NFC'),
    x: -1500,
    y: 0,
    fontSize: 48,
    color: PALETTE.inkPure,
    meta: { spatialZone: 'z1' },
  });
  const z2Title = new TextNode({
    id: 'z2_title',
    text: 'Vùng Hai'.normalize('NFC'),
    x: 1500,
    y: 0,
    fontSize: 48,
    color: PALETTE.inkPure,
    meta: { spatialZone: 'z2' },
  });
  stage.add(z1Title, z2Title);
  tl.bake();

  // Mid-flight frame 90 (t = 1.5s, camera at x = 0, zones sliding across borders) + landing frames 0, 120
  const cleanPan = auditSpatialPanWindows(stage, tl, [0, 90, 120]);
  assert.equal(cleanPan.auditor, 'visual');
  assert.equal(cleanPan.active, true);
  assert.equal(cleanPan.passed, true, `Expected clean spatial pan pass, got ${JSON.stringify(cleanPan.errors)}`);
  assert.equal(cleanPan.metrics.flightCount, 1);
  assert.equal(cleanPan.metrics.dwellCount, 2);

  // Also check a flight frame right as z1Title crosses the left safe/viewport edge (t ~ 1.40s, frame 84)
  const crossingPan = auditSpatialPanWindows(stage, tl, [0, 84, 120]);
  assert.equal(crossingPan.passed, true);
  assert.ok(crossingPan.metrics.suppressedFlightCrossings > 0, 'Expected mid-flight border crossing to be suppressed');

  // Integrated auditSceneGeometry suppresses transient flight edge crossing too
  const geoDuringFlight = auditSceneGeometry(stage, tl, [0, 84, 120]);
  assert.equal(geoDuringFlight.passed, true, `Expected auditSceneGeometry to suppress transient flight crossing, got ${JSON.stringify(geoDuringFlight.violations)}`);

  // Defect 1: Dangling label outside safe margin on landing (x = 1500 + 820 = 2320 -> screen x > 1800)
  const danglingLabel = new TextNode({
    id: 'z2_dangling',
    text: 'Nhãn lệch lề'.normalize('NFC'),
    x: 2310,
    y: 0,
    fontSize: 36,
    color: PALETTE.inkPure,
    meta: { spatialZone: 'z2' },
  });
  stage.add(danglingLabel);
  tl.bake();
  const danglingRes = auditSpatialPanWindows(stage, tl, [120]);
  assert.equal(danglingRes.passed, false);
  assert.ok(danglingRes.errors.some((e) => e.rule === 'spatial-pan-dangling-label' && e.nodeIds.includes('z2_dangling')));

  // Defect 2: Partially cropped label at viewport border on landing
  stage.root.children = stage.root.children.filter((n) => n !== danglingLabel);
  const clippedLabel = new TextNode({
    id: 'z2_clipped',
    text: 'Nhãn cắt mép'.normalize('NFC'),
    x: 2440,
    y: 0,
    fontSize: 36,
    color: PALETTE.inkPure,
    meta: { spatialZone: 'z2' },
  });
  stage.add(clippedLabel);
  tl.bake();
  const clipRes = auditSpatialPanWindows(stage, tl, [120]);
  assert.equal(clipRes.passed, false);
  assert.ok(clipRes.errors.some((e) => e.rule === 'spatial-pan-landing-clip' && e.nodeIds.includes('z2_clipped')));

  // Defect 3: Text occluded mid-canvas behind foreground box during active flight
  stage.root.children = stage.root.children.filter((n) => n !== clippedLabel);
  const flightText = new TextNode({
    id: 'midflight_txt',
    text: 'Che khuất giữa khung'.normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 40,
    color: PALETTE.inkPure,
  });
  const flightBox = VectorPath.rect(-180, -60, 360, 120, {
    id: 'midflight_box',
    x: 0,
    y: 0,
    fill: PALETTE.bgElevated,
    stroke: PALETTE.inkFaint,
  });
  stage.add(flightText, flightBox);
  tl.bake();
  const occlRes = auditSpatialPanWindows(stage, tl, [90]);
  assert.equal(occlRes.passed, false);
  assert.ok(occlRes.errors.some((e) => e.rule === 'spatial-pan-midflight-occlusion'));
});

// ---------------------------------------------------------------------------
// 6. Edge-Case & Regression Tests (Review Fixes)
// ---------------------------------------------------------------------------

test('Track 5A edge-case regressions: AssetAuditor relative/VO paths & CSS XSS, AudioAuditor buffer sync & nested VO gaps, SimAuditor multi-channel & malformed readout, VisualAuditor rotation flight & Axes exemption', async () => {
  // 1. AssetAuditor: scene-relative '../../assets/...' without sceneDir + VoiceoverAdapter temp WAV path + CSS @import / data SVG
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-qa-edge-'));
  try {
    const voWavPath = path.join(tmpDir, 'vo_cached.wav');
    await fs.writeFile(voWavPath, Buffer.alloc(64, 1));
    const missingVoPath = path.join(tmpDir, 'vo_missing.wav');

    const tlGood = new Timeline({ fps: 60, duration: 2.0 });
    tlGood.addBgm({ time: 0, end: 2.0, audioPath: '../../assets/sfx/ambient_pad.mp3', volume: 0.14 });
    tlGood.addVoice({ time: 0, durationSec: 1.0, audioPath: voWavPath, volume: 0.85 });
    const stageGood = new Stage();
    const resGood = await auditAssets({ stage: stageGood, timeline: tlGood, rootDir: REPO_ROOT });
    assert.equal(resGood.passed, true, `Expected relative ../../assets + valid temp VO WAV to pass, got ${JSON.stringify(resGood.errors)}`);

    const tlMissingVo = new Timeline({ fps: 60, duration: 2.0 });
    tlMissingVo.addVoice({ time: 0, durationSec: 1.0, audioPath: missingVoPath, volume: 0.85 });
    const resMissingVo = await auditAssets({ stage: stageGood, timeline: tlMissingVo, rootDir: REPO_ROOT });
    assert.equal(resMissingVo.passed, false);
    assert.ok(resMissingVo.errors.some((e) => e.rule === 'asset-missing-file'));

    const badCssRes = await auditAssets({
      css: '@import "//cdn.example.com/theme.css"; .x { background: url("data:image/svg+xml,<svg onload=alert(1)></svg>"); }',
      checkDisk: false,
      checkFonts: false,
    });
    assert.equal(badCssRes.passed, false);
    assert.ok(badCssRes.errors.filter((e) => e.rule === 'asset-remote-url-forbidden').length >= 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // 2. AudioAuditor: truncated PCM buffer with lying durationSec still caught by A/V sync + nested VO minBreathingGapSec
  const truncatedMix = makeMasteredSineStereo({ durationSec: 1.0 });
  truncatedMix.durationSec = 2.5; // stale metadata claiming 2.5s while PCM is 1.0s
  const syncRes = auditAudioMix(truncatedMix, null, { expectedDurationSec: 2.5 });
  assert.equal(syncRes.passed, false);
  assert.ok(syncRes.errors.some((e) => e.rule === 'audio-av-sync-drift'));

  const nestedVoGraph = {
    durationSec: 4.0,
    sampleRate: 48000,
    voiceTracks: [
      { beatId: 'v_long', time: 0.0, durationSec: 2.08, volume: 0.85 },
      { beatId: 'v_short_nested', time: 0.2, durationSec: 0.5, volume: 0.85 },
      { beatId: 'v_next', time: 2.10, durationSec: 0.8, volume: 0.85 },
    ],
    bgmTracks: [],
    ambientScores: [],
    sfxEvents: [],
  };
  const gapRes = auditAudioGraph(nestedVoGraph, { minBreathingGapSec: 0.15, voToleranceSec: 0.5 });
  assert.equal(gapRes.passed, false);
  assert.ok(
    gapRes.errors.some((e) => e.rule === 'audio-vo-overlap' && e.details?.type === 'insufficient-gap' && e.details?.beatId === 'v_long'),
    'Expected insufficient breathing gap between v_long (end 2.08s) and v_next (start 2.10s)',
  );

  // 3. SimAuditor: multi-channel bounds reporting + malformed sampleAtFrame readout
  const multiData = new Float32Array(6 * 2);
  multiData.fill(0.5);
  multiData[0] = 1.4; // accuracy > 1
  multiData[1] = 25.0; // loss > 10
  const multiTrace = new SimTrace({
    fps: 60,
    durationInFrames: 6,
    entityCount: 1,
    channels: ['accuracy', 'loss'],
    data: multiData,
  });
  const multiRes = auditSimulations([{ id: 'multi_err', trace: multiTrace }], {
    channelBounds: { accuracy: [0, 1], loss: [0, 10] },
  });
  assert.equal(multiRes.passed, false);
  assert.equal(multiRes.errors.filter((e) => e.rule === 'sim-channel-out-of-bounds').length, 2);

  const brokenReadoutNode = {
    id: 'broken_readout',
    trace: {
      frameCount: 10,
      entityCount: 1,
      stride: 1,
      channels: ['x'],
      data: new Float32Array(10),
      events: [],
      validate: () => ({ valid: true, nonFiniteCount: 0, firstNonFinite: null }),
      sampleAtFrame: () => ({ frame: 0 }),
      computeHash: () => '0000000000000000',
    },
  };
  const brokenReadoutRes = auditSimulations([brokenReadoutNode]);
  assert.equal(brokenReadoutRes.passed, false);
  assert.ok(brokenReadoutRes.errors.some((e) => e.rule === 'sim-seek-non-deterministic'));

  // 4. VisualAuditor: rotation-only CameraJourney flight discovery + Axes descendant exemption midflight + HUD sub-bound parallax
  const rotJourney = new CameraJourney();
  rotJourney.addWaypoint({ id: 'r1', at: 0.0, flightDuration: 0.0, dwellDuration: 1.0, x: 0, y: 0, zoom: 1.0, rotation: 0, driftAmp: 0 });
  rotJourney.addWaypoint({ id: 'r2', at: 1.0, flightDuration: 1.0, dwellDuration: 1.0, x: 0, y: 0, zoom: 1.0, rotation: 0.45, driftAmp: 0 });
  const rotStage = new Stage();
  const rotTl = new Timeline({ fps: 60, duration: 3.0 });
  rotTl.registerRoot(rotStage.root);
  rotTl.registerCamera(rotStage.camera);
  rotJourney.schedule(rotTl, rotStage.camera);

  const axes = new Axes({ id: 'pan_axes', xRange: [-2, 2], yRange: [-2, 2], width: 400, height: 300, x: 0, y: 0 });
  const axesCurve = VectorPath.rect(-120, -40, 240, 80, { id: 'axes_curve', stroke: PALETTE.inkFaint, fill: PALETTE.bgElevated });
  const axesLbl = new TextNode({ id: 'axes_lbl', text: 'y = x'.normalize('NFC'), x: 0, y: 0, fontSize: 24, color: PALETTE.inkPure });
  axes.add(axesCurve, axesLbl);
  rotStage.add(axes);
  rotTl.bake();

  const rotPanRes = auditSpatialPanWindows(rotStage, rotTl, [90]);
  assert.equal(rotPanRes.active, true, 'Expected rotation-only CameraJourney action to be discovered as flight');
  assert.equal(rotPanRes.metrics.flightCount, 1);
  assert.equal(rotPanRes.passed, true, `Expected Axes descendant text over sibling Axes curve to be exempt midflight, got ${JSON.stringify(rotPanRes.errors)}`);

  // Duck-typed HUD entry with zoomed camera in auditCompoundSubBounds uses parallax = 0
  const hudCam = rotStage.camera;
  hudCam.x = 5000;
  hudCam.zoom = 0.2;
  const hudEntry = {
    id: 'hud_card',
    type: 'EditorialCallout',
    isHud: true,
    visible: true,
    opacity: 1,
    node: {
      id: 'hud_card',
      type: 'EditorialCallout',
      visible: true,
      opacity: 1,
      getAuditSubBounds: () => [{ id: 'hud_txt', kind: 'text', x: -100, y: -20, width: 200, height: 40 }],
    },
  };
  const hudSubRes = auditCompoundSubBounds([hudEntry], 0, { camera: hudCam, width: 1920, height: 1080 });
  assert.equal(hudSubRes.passed, true, `Expected HUD sub-bound to ignore world camera pan/zoom, got ${JSON.stringify(hudSubRes.errors)}`);
});

test('DeepInvestigator audit regressions: AssetRegistry auto-load & verifyAll, sub-threshold LUFS, BGM default/tween SFX, dwellZoomDelta/draw-order/frame-clamp', async () => {
  // 1. MED-5: unloaded AssetRegistry auto-loads in auditAssets() instead of skipping membership checks
  const unloadedReg = new AssetRegistry({ manifestPath: 'assets/manifest.json', baseUrl: REPO_ROOT });
  assert.equal(unloadedReg.manifest, null);
  const missingRefStage = new Stage();
  missingRefStage.add(new ArchivalMedia({ id: 'missing_reg_img', src: 'assets/does-not-exist-in-manifest.png', strictOffline: false }));
  const regAutoRes = await auditAssets({ stage: missingRefStage, registry: unloadedReg });
  assert.ok(unloadedReg.manifest, 'Expected auditAssets to auto-load unloaded AssetRegistry');
  assert.equal(regAutoRes.passed, false);
  assert.ok(regAutoRes.errors.some((e) => e.rule === 'asset-missing-manifest-entry'));

  // MED-5c: Registry with invalid manifest fails cleanly with asset-invalid-manifest without crashing membership checks
  const corruptReg = new AssetRegistry({ manifestPath: 'assets/manifest.json', baseUrl: REPO_ROOT });
  corruptReg.manifest = { version: 99, assets: 'not-an-array' };
  const corruptRegRes = await auditAssets({
    stage: missingRefStage,
    registry: corruptReg,
    checkDisk: false,
    checkFonts: false,
  });
  assert.equal(corruptRegRes.passed, false);
  assert.ok(corruptRegRes.errors.some((e) => e.rule === 'asset-invalid-manifest'));
  assert.equal(corruptRegRes.errors.some((e) => e.rule === 'asset-missing-manifest-entry'), false);

  // MED-5b: verifySha256: true + fetchFn still invokes registry.verifyAll() even when diskManifestChecked === true
  let fetchCalled = 0;
  const mockFetch = async () => {
    fetchCalled += 1;
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
    };
  };
  const diskWithFetchRes = await auditAssets({
    rootDir: REPO_ROOT,
    checkDisk: true,
    verifySha256: true,
    fetchFn: mockFetch,
  });
  assert.equal(diskWithFetchRes.metrics.diskManifestChecked, true);
  assert.ok(fetchCalled > 0, 'Expected registry.verifyAll() via fetchFn even when diskManifestChecked is true');
  assert.equal(diskWithFetchRes.passed, false);
  assert.ok(diskWithFetchRes.errors.some((e) => e.rule === 'asset-checksum-mismatch'));

  // 2. MED-9: sub--70 LUFS audible signal (rms > 1e-7, integratedLufs === -Infinity) emits audio-lufs-out-of-range, not audio-silent-mix
  const sr = 48000;
  const subThresh = new Float32Array(sr);
  for (let i = 0; i < sr; i++) {
    subThresh[i] = 1e-4 * Math.sin((2 * Math.PI * 440 * i) / sr);
  }
  const subStrict = auditAudioMix({ left: subThresh, right: new Float32Array(subThresh), sampleRate: sr });
  assert.equal(subStrict.passed, false);
  assert.equal(subStrict.errors.some((e) => e.rule === 'audio-silent-mix'), false);
  assert.ok(subStrict.errors.some((e) => e.rule === 'audio-lufs-out-of-range'));

  const subWarnOnly = auditAudioMix(
    { left: subThresh, right: new Float32Array(subThresh), sampleRate: sr },
    null,
    { strictLoudness: false },
  );
  assert.equal(subWarnOnly.passed, true);
  assert.ok(subWarnOnly.warnings.some((w) => w.rule === 'audio-lufs-out-of-range'));

  // 3. MED-10: default BGM gain 0.14, tween duration doesn't inflate SFX concurrency, voiceTracks preserve durationSec/beatId
  const med10Tl = new Timeline({ fps: 60, duration: 4.0 });
  med10Tl.loadBeats([{ id: 'b1', start: 0, end: 2.0, text: 'Kiểm tra'.normalize('NFC') }]);
  med10Tl.addVoice({ beatId: 'b1', time: 0.1, durationSec: 1.2, volume: 0.85 });
  const tweenTarget = new Node({ id: 'tw_node', x: 0 });
  med10Tl.to(tweenTarget, { x: 100 }, { at: 0, duration: 3.0, sfx: 'whoosh' });
  med10Tl.sfx('chime', 2.0, { volume: 0.65 });
  med10Tl.bake();

  const exportedGraph = med10Tl.toAudioEventGraph();
  assert.equal(exportedGraph.voiceTracks[0].durationSec, 1.2);
  assert.equal(exportedGraph.voiceTracks[0].beatId, 'b1');

  const plainBgmRes = auditAudioGraph({
    durationSec: 2.0,
    bgmTracks: [{ time: 0, end: 2.0 }],
    ambientScores: [],
    sfxEvents: [],
    voiceTracks: [],
  });
  assert.ok(Math.abs(plainBgmRes.metrics.peakUnduckedBedGain - 0.14) < 1e-6);

  const med10GraphRes = auditAudioGraph(med10Tl);
  assert.equal(med10GraphRes.warnings.some((w) => w.rule === 'audio-bed-clipping-risk'), false);

  // 4. MED-7, MED-8, LOW-14: dwellZoomDelta > 0.05 + waypoint 0 static dwell + draw order occlusion + auto frame clamp
  const zoomDwellJourney = new CameraJourney();
  zoomDwellJourney.addWaypoint({
    id: 'wp_zoom_dwell',
    at: 0,
    flightDuration: 0,
    dwellDuration: 60.0,
    x: 0,
    y: 0,
    zoom: 1.0,
    dwellZoomDelta: 0.18,
    driftAmp: 0,
  });
  const dzStage = new Stage();
  const dzTl = new Timeline({ fps: 60, duration: 3.0 });
  dzTl.registerRoot(dzStage.root);
  dzTl.registerCamera(dzStage.camera);
  zoomDwellJourney.schedule(dzTl, dzStage.camera);

  const bgBox = VectorPath.rect(-240, -80, 480, 160, {
    id: 'bg_card',
    x: 0,
    y: 0,
    fill: PALETTE.bgElevated,
    stroke: PALETTE.inkFaint,
  });
  const fgText = new TextNode({
    id: 'fg_title',
    text: 'Văn bản phía trước'.normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 32,
    color: PALETTE.inkPure,
  });
  dzStage.add(bgBox, fgText);
  dzTl.bake();

  // Pass Timeline (not Journey) to exercise Timeline.action label preservation & auto frame clamping
  const dzPanRes = auditSpatialPanWindows(dzStage, dzTl, null, { durationInFrames: 180 });
  assert.equal(dzPanRes.active, true);
  assert.equal(dzPanRes.metrics.flightCount, 0, 'Expected dwell with dwellZoomDelta > 0.05 to stay dwell');
  assert.equal(dzPanRes.metrics.dwellCount, 1);
  assert.ok(dzPanRes.sampledFrames.every((f) => f <= 179), `Expected auto sampledFrames <= 179, got ${JSON.stringify(dzPanRes.sampledFrames)}`);

  // MED-8: during active flight, background box drawn BEFORE foreground text is NOT occlusion; box AFTER text IS occlusion
  const occlJourney = new CameraJourney();
  occlJourney.addWaypoint({ id: 'o1', at: 0, flightDuration: 0, dwellDuration: 0.5, x: -300, y: 0, zoom: 1, driftAmp: 0 });
  occlJourney.addWaypoint({ id: 'o2', at: 0.5, flightDuration: 2.0, dwellDuration: 0.5, x: 300, y: 0, zoom: 1, driftAmp: 0 });

  const cleanOrderStage = new Stage();
  const cleanOrderTl = new Timeline({ fps: 60, duration: 3.0 });
  cleanOrderTl.registerRoot(cleanOrderStage.root);
  cleanOrderTl.registerCamera(cleanOrderStage.camera);
  occlJourney.schedule(cleanOrderTl, cleanOrderStage.camera);
  cleanOrderStage.add(
    VectorPath.rect(-180, -60, 360, 120, { id: 'under_box', x: 0, y: 0, fill: PALETTE.bgElevated }),
    new TextNode({ id: 'over_txt', text: 'Nổi phía trên'.normalize('NFC'), x: 0, y: 0, fontSize: 32, color: PALETTE.inkPure }),
  );
  cleanOrderTl.bake();
  const cleanOrderRes = auditSpatialPanWindows(cleanOrderStage, cleanOrderTl, [90]);
  assert.equal(
    cleanOrderRes.errors.some((e) => e.rule === 'spatial-pan-midflight-occlusion'),
    false,
    `Background shape behind text must not trigger occlusion: ${JSON.stringify(cleanOrderRes.errors)}`,
  );
});

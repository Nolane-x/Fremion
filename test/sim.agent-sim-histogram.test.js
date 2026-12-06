import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AGENT_SIM_MAX_AGENTS,
  AGENT_SIM_CHANNELS,
  AGENT_SIM_MODES,
  SpatialHashGrid2D,
  AgentSim2D,
} from '../src/sim/agent-sim-2d.js';
import {
  computeHistogramBins,
  computeSilvermanBandwidth,
  evaluateKde,
  LiveHistogram,
  KdePlot,
  StackedAreaSeries,
} from '../src/primitives/live-histogram.js';
import { SimTrace } from '../src/sim/sim-trace.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';
import { PhysicsWorld2D } from '../src/sim/physics-world-2d.js';
import { Timeline } from '../src/core/timeline.js';
import { Camera } from '../src/core/camera.js';
import { OfflineMixer } from '../src/audio/offline-mixer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function createRecordingCtx() {
  const ops = [];
  const stack = [];
  const state = {
    font: '',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
  };
  const ctx = {
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get lineCap() { return state.lineCap; },
    set lineCap(v) { state.lineCap = v; },
    get lineJoin() { return state.lineJoin; },
    set lineJoin(v) { state.lineJoin = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    save() {
      stack.push({ ...state });
      ops.push(['save']);
    },
    restore() {
      if (stack.length > 0) Object.assign(state, stack.pop());
      ops.push(['restore']);
    },
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    arc(x, y, r, a0, a1) { ops.push(['arc', x, y, r, a0, a1]); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    closePath() { ops.push(['closePath']); },
    fill() { ops.push(['fill', state.fillStyle, state.globalAlpha]); },
    stroke() { ops.push(['stroke', state.strokeStyle, state.lineWidth, state.globalAlpha]); },
    setLineDash(d) { ops.push(['setLineDash', Array.isArray(d) ? [...d] : d]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, state.fillStyle, state.globalAlpha]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h, state.strokeStyle, state.lineWidth]); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y, state.font, state.fillStyle, state.globalAlpha]); },
  };
  return { ctx, ops };
}

test('SpatialHashGrid2D validation, clamping, and deterministic 3x3 neighbor queries', () => {
  assert.throws(() => new SpatialHashGrid2D(0, 100, 10), RangeError);
  assert.throws(() => new SpatialHashGrid2D(100, -5, 10), RangeError);
  assert.throws(() => new SpatialHashGrid2D(100, 100, 0), RangeError);
  assert.throws(() => new SpatialHashGrid2D(Number.NaN, 100, 10), RangeError);

  const grid = new SpatialHashGrid2D(200, 200, 50);
  assert.equal(grid.cols, 4);
  assert.equal(grid.rows, 4);

  grid.insert(0, -10, -10);
  grid.insert(1, 10, 10);
  grid.insert(2, -95, -95);
  // Out-of-bounds clamps safely to border cell
  grid.insert(3, 999, 999);

  const nearCenter = grid.queryNeighbors(0, 0);
  assert.equal(nearCenter.includes(0), true);
  assert.equal(nearCenter.includes(1), true);
  assert.equal(nearCenter.includes(2), false);

  const nearCorner = grid.queryNeighbors(100, 100);
  assert.equal(nearCorner.includes(3), true);

  grid.clear();
  assert.deepEqual(grid.queryNeighbors(0, 0), []);
});

test('AgentSim2D constants, population cap [1, 500], strict validation, and non-enumerable _trace contract', () => {
  assert.equal(AGENT_SIM_MAX_AGENTS, 500);
  assert.deepEqual(AGENT_SIM_CHANNELS, ['x', 'y', 'vx', 'vy', 'value']);
  assert.deepEqual(AGENT_SIM_MODES, ['sir', 'epidemic', 'brownian', 'market', 'evolution']);
  assert.equal(Object.isFrozen(AGENT_SIM_CHANNELS), true);
  assert.equal(Object.isFrozen(AGENT_SIM_MODES), true);

  // Invalid constructor inputs fail loudly
  assert.throws(() => new AgentSim2D('bad'), TypeError);
  assert.throws(() => new AgentSim2D([]), TypeError);
  assert.throws(() => new AgentSim2D({ mode: 123 }), TypeError);
  assert.throws(() => new AgentSim2D({ mode: 'flocking_unknown' }), RangeError);
  assert.throws(() => new AgentSim2D({ agentCount: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ agentCount: -4 }), RangeError);
  assert.throws(() => new AgentSim2D({ agentCount: 12.5 }), RangeError);
  assert.throws(() => new AgentSim2D({ agentCount: 501 }), RangeError);
  assert.throws(() => new AgentSim2D({ agentCount: Number.NaN }), RangeError);
  assert.throws(() => new AgentSim2D({ width: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ height: -10 }), RangeError);
  assert.throws(() => new AgentSim2D({ fps: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ durationInFrames: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ seed: Number.POSITIVE_INFINITY }), TypeError);
  assert.throws(() => new AgentSim2D({ agentRadius: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ interactionRadius: -1 }), RangeError);
  assert.throws(() => new AgentSim2D({ speed: -5 }), RangeError);
  assert.throws(() => new AgentSim2D({ infectionProb: 1.5 }), RangeError);
  assert.throws(() => new AgentSim2D({ recoveryFrames: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ agentCount: 10, initialInfected: 11 }), RangeError);
  assert.throws(() => new AgentSim2D({ initialWealth: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ tradeFraction: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ mutationRate: 1.2 }), RangeError);
  assert.throws(() => new AgentSim2D({ brownianSigma: -1 }), RangeError);
  assert.throws(() => new AgentSim2D({ trailFrames: Number.NaN }), RangeError);
  assert.throws(() => new AgentSim2D({ trailFrames: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ fontSize: 0 }), RangeError);
  assert.throws(() => new AgentSim2D({ fontSize: Number.NaN }), RangeError);
  assert.throws(() => new AgentSim2D({ stateLabels: 'bad' }), TypeError);
  assert.throws(() => new AgentSim2D({ mode: 'sir', stateLabels: ['S', 'I'] }), RangeError);
  assert.throws(() => new AgentSim2D({ stateColors: 'bad' }), TypeError);

  // Boundary agentCounts: N=1 and N=500
  const simOne = new AgentSim2D({ agentCount: 1, durationInFrames: 10, seed: 7 });
  assert.equal(simOne.trace.entityCount, 1);
  assert.equal(simOne.trace.frameCount, 10);

  const simMax = new AgentSim2D({ agentCount: AGENT_SIM_MAX_AGENTS, durationInFrames: 5, seed: 7 });
  assert.equal(simMax.trace.entityCount, 500);
  assert.equal(simMax.trace.validate().valid, true);

  // autoBake: false, NFC normalization, excluded serif filter, non-enumerable _trace
  const nfdTitle = 'Mô pho\u0309ng ta\u0301c nha\u0302n'.normalize('NFD');
  const nfdLabel = 'Nhie\u0302\u0303m be\u0323\u0302nh'.normalize('NFD');
  const excludedSerif = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);
  const sim = new AgentSim2D({
    mode: 'sir',
    agentCount: 24,
    durationInFrames: 30,
    seed: 99,
    autoBake: false,
    title: nfdTitle,
    stateLabels: ['S', nfdLabel, 'R'],
    fontFamily: `${excludedSerif}, monospace`,
    labelFontFamily: excludedSerif,
    x: 50,
    y: -20,
  });

  assert.equal(sim.isTimeDependent, true);
  assert.equal(sim.trace, null);
  assert.equal(sim.title, nfdTitle.normalize('NFC'));
  assert.equal(sim.stateLabels[1], nfdLabel.normalize('NFC'));
  assert.equal(sim.fontFamily.toLowerCase().includes(excludedSerif.toLowerCase()), false);
  assert.equal(sim.labelFontFamily.toLowerCase().includes(excludedSerif.toLowerCase()), false);

  const trace = sim.bake(30);
  assert.ok(trace instanceof SimTrace);
  assert.strictEqual(sim.trace, trace);
  assert.equal(Object.keys(sim).includes('trace'), false);
  assert.equal(Object.keys(sim).includes('_trace'), true);

  sim.captureInitialState();
  assert.equal(Object.hasOwn(sim._initialState, '_trace'), false);
  assert.equal(Object.hasOwn(sim._initialState, '_series'), false);
  assert.equal(Object.hasOwn(sim._initialState, 'trace'), false);
  assert.equal(sim._initialState.x, 50);

  sim.x = 400;
  sim.resetToInitialState();
  assert.equal(sim.x, 50);
  assert.strictEqual(sim.trace, trace);
  assert.throws(() => sim.bake(0), RangeError);
});

test('AgentSim2D all 4 modes (SIR/epidemic, Brownian, Market, Evolution) preserve invariants and emit events', () => {
  // 1. SIR / epidemic alias
  const sir = new AgentSim2D({
    mode: 'epidemic',
    agentCount: 80,
    width: 320,
    height: 240,
    durationInFrames: 180,
    fps: 60,
    interactionRadius: 44,
    speed: 180,
    infectionProb: 0.75,
    recoveryFrames: 45,
    initialInfected: 6,
    seed: 101,
  });
  assert.equal(sir.trace.validate().valid, true);
  for (let f = 0; f < 180; f += 30) {
    const s = sir.getStateCountsAtFrame(f);
    assert.equal(s.total, 80);
    assert.equal(s.counts.reduce((a, b) => a + b, 0), 80);
    assert.equal(s.byLabel.Susceptible + s.byLabel.Infected + s.byLabel.Recovered, 80);
  }
  const sirMid = sir.getStateCountsAtFrame(60);
  const sirEnd = sir.getStateCountsAtFrame(179);
  assert.ok(sirMid.byLabel.Recovered > 0 || sirEnd.byLabel.Recovered > 0, 'Expected recoveries in SIR run');
  assert.ok(sir.trace.events.some((e) => e.type === 'merge' || e.type === 'epoch'));

  // 2. Brownian diffusion: bounded arena + growing RMS displacement
  const brownian = new AgentSim2D({
    mode: 'brownian',
    agentCount: 60,
    width: 400,
    height: 300,
    durationInFrames: 120,
    fps: 60,
    speed: 140,
    brownianSigma: 500,
    seed: 202,
  });
  assert.equal(brownian.trace.validate().valid, true);
  const rmsStart = brownian.getStateCountsAtFrame(0).rmsValue;
  const rmsEnd = brownian.getStateCountsAtFrame(119).rmsValue;
  assert.equal(rmsStart, 0);
  assert.ok(rmsEnd > 15, `Expected Brownian RMS displacement to grow, got ${rmsEnd}`);
  for (let i = 0; i < 60; i++) {
    const r = brownian.trace.sampleAtFrame(119, { view: true });
    const px = r.get(i, 'x');
    const py = r.get(i, 'y');
    assert.ok(Math.abs(px) <= 200 && Math.abs(py) <= 150);
  }
  assert.ok(brownian.trace.events.some((e) => e.type === 'epoch'));

  // 3. Market wealth exchange: exact conservative total wealth & widening dispersion
  const market = new AgentSim2D({
    mode: 'market',
    agentCount: 70,
    width: 300,
    height: 220,
    durationInFrames: 420,
    fps: 60,
    interactionRadius: 36,
    speed: 160,
    initialWealth: 100,
    tradeFraction: 0.75,
    seed: 303,
  });
  assert.equal(market.trace.validate().valid, true);
  const m0 = market.getStateCountsAtFrame(0);
  const mEnd = market.getStateCountsAtFrame(419);
  assert.equal(m0.stdValue, 0);
  assert.ok(mEnd.stdValue > 5, `Expected wealth dispersion to widen, got ${mEnd.stdValue}`);
  const valsEnd = market.getAgentValuesAtFrame(419);
  const sumEnd = valsEnd.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumEnd - 70 * 100) < 0.05, `Expected exact conservative total wealth 7000, got ${sumEnd}`);
  assert.ok(valsEnd.every((v) => v >= 0.01 - 1e-5), 'Expected every agent wealth >= 0.01');
  assert.ok(market.trace.events.some((e) => e.type === 'converge'));

  // 4. Evolution replicator dynamics
  const evo = new AgentSim2D({
    mode: 'evolution',
    agentCount: 60,
    width: 300,
    height: 220,
    durationInFrames: 120,
    fps: 60,
    interactionRadius: 38,
    speed: 150,
    mutationRate: 0.02,
    seed: 404,
  });
  assert.equal(evo.trace.validate().valid, true);
  const evoEnd = evo.getStateCountsAtFrame(119);
  assert.equal(evoEnd.counts.reduce((a, b) => a + b, 0), 60);
  assert.ok(evo.trace.events.some((e) => e.type === 'epoch'));
  assert.ok(evo.trace.events.some((e) => e.type === 'converge'));
});

test('AgentSim2D determinism, chaos seeks, world bounds, bindSfx + OfflineMixer, and Canvas2D draw()', async () => {
  const mk = (seed) => new AgentSim2D({
    mode: 'sir',
    agentCount: 40,
    width: 500,
    height: 300,
    durationInFrames: 90,
    fps: 60,
    interactionRadius: 40,
    speed: 160,
    infectionProb: 0.8,
    recoveryFrames: 30,
    initialInfected: 4,
    showGrid: true,
    showTrails: true,
    trailFrames: 4,
    showInteractions: true,
    showVelocityCues: true,
    title: 'SIR Sim',
    seed,
  });

  const simA = mk(555);
  const simB = mk(555);
  const simDiff = mk(556);
  const hashA = simA.trace.computeHash();
  assert.equal(hashA, simB.trace.computeHash());
  assert.notEqual(hashA, simDiff.trace.computeHash());

  // Chaos seek invariance
  const c0 = simA.getStateCountsAtFrame(75);
  const v0 = Array.from(simA.getAgentValuesAtFrame(75));
  simA.getStateCountsAtFrame(0);
  simA.getStateCountsAtFrame(89);
  simA.getStateCountsAtFrame(22);
  const c1 = simA.getStateCountsAtFrame(75);
  const v1 = Array.from(simA.getAgentValuesAtFrame(75));
  assert.deepEqual(c0, c1);
  assert.deepEqual(v0, v1);
  assert.equal(simA.trace.computeHash(), hashA);
  assert.equal(simA.getSeriesHistory(10).length, 11);

  // World position & audit sub-bounds under Group transform
  const group = new Group({ x: 300, y: -100 });
  group.add(simA);
  const wpNum = simA.getEntityWorldPosition(0, 10);
  const wpStr = simA.getEntityWorldPosition('agent_0', 10);
  const wpIdxStr = simA.getEntityWorldPosition('0', 10);
  assert.deepEqual(wpNum, wpStr);
  assert.deepEqual(wpNum, wpIdxStr);
  const lx = simA.trace.readChannel(10, 0, 'x');
  const ly = simA.trace.readChannel(10, 0, 'y');
  assert.ok(Math.abs(wpNum.x - (300 + lx)) < 1e-4);
  assert.ok(Math.abs(wpNum.y - (-100 + ly)) < 1e-4);

  assert.throws(() => simA.getEntityWorldPosition(-1, 0), RangeError);
  assert.throws(() => simA.getEntityWorldPosition(40, 0), RangeError);
  assert.throws(() => simA.getEntityWorldPosition('unknown_agent', 0), RangeError);
  assert.throws(() => simA.getEntityWorldPosition({}, 0), TypeError);

  assert.deepEqual(simA.getLocalBounds(), { x: -250, y: -150, width: 500, height: 300 });
  const subBoxes = simA.getAuditSubBounds(10);
  assert.equal(subBoxes.length, 40);
  assert.equal(subBoxes[0].id, `${simA.id}_agent_0`);
  assert.ok(subBoxes[0].width >= 1 && subBoxes[0].height >= 1);

  // bindSfx with Timeline, addSfx adapter, sfxEvents adapter, and OfflineMixer
  const tl = new Timeline({ fps: 60, duration: 1.5, seed: 555 });
  const cam = new Camera({ x: 0, y: 0, zoom: 1 });
  tl.registerCamera(cam);
  const bindRes = simA.bindSfx(tl, { minIntervalSec: 0.04 });
  assert.ok(bindRes.boundCount >= 1);
  tl.bake();
  const mixer = new OfflineMixer({ sampleRate: 24000 });
  const mixed = await mixer.mix(tl, { durationSec: 1.5, mastering: false });
  assert.ok(mixed.left.length > 0);

  const addSfxCalls = [];
  simA.bindSfx({ addSfx(cue, t) { addSfxCalls.push({ cue, t }); } }, { minIntervalSec: 0.05 });
  assert.ok(addSfxCalls.length >= 1);
  assert.ok(addSfxCalls.some((c) => Math.abs(c.cue.pan) > 1e-3), 'Expected spatial pan on addSfx adapter');

  const bag = { sfxEvents: [] };
  simA.bindSfx(bag, { minIntervalSec: 0.05 });
  assert.ok(bag.sfxEvents.length >= 1);
  assert.ok(bag.sfxEvents.some((ev) => Math.abs(ev.pan) > 1e-3), 'Expected spatial pan on sfxEvents adapter');
  assert.throws(() => simA.bindSfx({}), TypeError);
  assert.throws(() => simA.bindSfx(bag, 'bad'), TypeError);

  // Canvas2D draw() at t=0.5s + opacity inheritance + cross-fps stage invariance
  const { ctx, ops } = createRecordingCtx();
  ctx.globalAlpha = 0.4;
  simA.draw(ctx, 0.5, { fps: 30 });
  assert.ok(ops.some((op) => op[0] === 'fillRect'));
  assert.ok(ops.some((op) => op[0] === 'strokeRect'));
  assert.ok(ops.some((op) => op[0] === 'arc'));
  const fillCalls = ops.filter((op) => op[0] === 'fill');
  assert.ok(fillCalls.every((op) => Math.abs(op[2] - 0.4) < 1e-9), 'Agent fills must preserve inherited globalAlpha');
  const titleOp = ops.find((op) => op[0] === 'fillText' && op[1] === 'SIR Sim');
  assert.ok(titleOp && Math.abs(titleOp[6] - 0.4) < 1e-9, 'Title must preserve inherited globalAlpha');

  // Verify t=0.5s draws frame 30 (not frame 15) even when stage.fps=30 != sim.fps=60
  const sim30 = new AgentSim2D({
    mode: 'brownian',
    agentCount: 10,
    durationInFrames: 60,
    fps: 30,
    speed: 180,
    seed: 12,
  });
  const { ctx: c30a, ops: ops30a } = createRecordingCtx();
  const { ctx: c30b, ops: ops30b } = createRecordingCtx();
  sim30.draw(c30a, 1.0, { fps: 30 });
  sim30.draw(c30b, 1.0, { fps: 60 });
  assert.deepEqual(
    ops30a.filter((op) => op[0] === 'arc'),
    ops30b.filter((op) => op[0] === 'arc'),
    'AgentSim2D.draw(ctx, t) must evaluate wall-clock seconds regardless of stage.fps',
  );
});

test('computeHistogramBins, computeSilvermanBandwidth, and evaluateKde mathematical accuracy & edge cases', () => {
  // Histogram validation
  assert.throws(() => computeHistogramBins([1, 2], { bins: 1 }), RangeError);
  assert.throws(() => computeHistogramBins([1, 2], { bins: 129 }), RangeError);
  assert.throws(() => computeHistogramBins([1, 2], { bins: 4.5 }), RangeError);
  assert.throws(() => computeHistogramBins([1, 2], { minVal: 10, maxVal: 10 }), RangeError);
  assert.throws(() => computeHistogramBins([1, 2], { minVal: 10, maxVal: 5 }), RangeError);

  // Fixed-domain binning including right endpoint v === maxVal and filtering NaN/Infinity
  const h = computeHistogramBins([0, 0.24, 0.25, 0.75, 1.0, -0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY], {
    bins: 4,
    minVal: 0,
    maxVal: 1,
  });
  assert.deepEqual(h.counts, [2, 1, 0, 2]);
  assert.equal(h.total, 5);
  assert.equal(h.sampleCount, 7);
  assert.equal(h.maxCount, 2);
  assert.equal(h.median, 0.25);
  assert.ok(Math.abs(h.mean - (0 + 0.24 + 0.25 + 0.75 + 1.0) / 5) < 1e-12);

  // clampOutOfRange + normalize + even-length median
  const hc = computeHistogramBins([-5, 1, 3, 20], {
    bins: 4,
    xRange: [0, 4],
    clampOutOfRange: true,
    normalize: true,
  });
  assert.deepEqual(hc.counts, [1, 1, 0, 2]);
  assert.deepEqual(hc.heights, [0.25, 0.25, 0, 0.5]);
  assert.equal(hc.median, 2);

  // Empty histogram
  const hEmpty = computeHistogramBins([], { bins: 4, minVal: 0, maxVal: 10 });
  assert.equal(hEmpty.total, 0);
  assert.equal(hEmpty.mean, 0);
  assert.equal(hEmpty.median, 0);

  // Silverman bandwidth validation & formula
  assert.throws(() => computeSilvermanBandwidth([1, 2], { minBandwidth: 0 }), RangeError);
  const deg0 = computeSilvermanBandwidth([], { minBandwidth: 0.05 });
  assert.equal(deg0.fallbackUsed, true);
  assert.equal(deg0.bandwidth, 0.05);

  const deg1 = computeSilvermanBandwidth([42], { minBandwidth: 0.02 });
  assert.equal(deg1.fallbackUsed, true);
  assert.equal(deg1.bandwidth, 0.02);
  assert.equal(deg1.mean, 42);

  const degZeroVar = computeSilvermanBandwidth([7, 7, 7, 7], { minBandwidth: 0.01 });
  assert.equal(degZeroVar.fallbackUsed, true);
  assert.equal(degZeroVar.sigma, 0);
  assert.equal(degZeroVar.bandwidth, 0.01);

  const samples = [1, 2, 3, 4, 5];
  const sb = computeSilvermanBandwidth(samples);
  const expectedSigma = Math.sqrt(2.5);
  const expectedH = 1.06 * expectedSigma * Math.pow(5, -0.2);
  assert.equal(sb.fallbackUsed, false);
  assert.ok(Math.abs(sb.sigma - expectedSigma) < 1e-12);
  assert.ok(Math.abs(sb.bandwidth - expectedH) < 1e-12);

  // evaluateKde validation & probability density normalization check
  assert.throws(() => evaluateKde([1, 2], { samples: 15 }), RangeError);
  assert.throws(() => evaluateKde([1, 2], { bandwidth: 0 }), RangeError);
  assert.throws(() => evaluateKde([1, 2], { minBandwidth: -1 }), RangeError);
  assert.throws(() => evaluateKde([1, 2], { minVal: 5, maxVal: 2 }), RangeError);

  const kde = evaluateKde([0.4, 0.45, 0.5, 0.55, 0.6], {
    samples: 129,
    minVal: 0,
    maxVal: 1,
    bandwidth: 0.06,
  });
  assert.equal(kde.xs.length, 129);
  assert.equal(kde.densities.length, 129);
  assert.equal(kde.fallbackUsed, false);
  const dx = 1 / 128;
  let integral = 0;
  for (let i = 0; i < kde.densities.length - 1; i++) {
    integral += 0.5 * (kde.densities[i] + kde.densities[i + 1]) * dx;
  }
  assert.ok(Math.abs(integral - 1) < 1e-4, `Expected KDE integral ~1, got ${integral}`);

  const kdeEmpty = evaluateKde([], { samples: 32, minVal: 0, maxVal: 1 });
  assert.equal(kdeEmpty.n, 0);
  assert.equal(kdeEmpty.maxDensity, 0);
  assert.equal(kdeEmpty.fallbackUsed, true);
});

test('LiveHistogram, KdePlot, and StackedAreaSeries sync with AgentSim2D, dataFn, chaos seeks, and Obsidian draw()', () => {
  const sim = new AgentSim2D({
    mode: 'market',
    agentCount: 60,
    width: 360,
    height: 240,
    durationInFrames: 90,
    fps: 60,
    interactionRadius: 40,
    speed: 170,
    initialWealth: 100,
    tradeFraction: 0.3,
    seed: 808,
  });

  // Constructor validations
  assert.throws(() => new LiveHistogram('bad'), TypeError);
  assert.throws(() => new LiveHistogram({ bins: 1 }), RangeError);
  assert.throws(() => new LiveHistogram({ width: 0 }), RangeError);
  assert.throws(() => new LiveHistogram({ yMax: 0 }), RangeError);
  assert.throws(() => new LiveHistogram({ barGap: Number.NaN }), RangeError);
  assert.throws(() => new LiveHistogram({ fontSize: 0 }), RangeError);
  assert.throws(() => new LiveHistogram({ dataFn: 42 }), TypeError);
  assert.throws(() => new LiveHistogram({ source: {} }), TypeError);

  assert.throws(() => new KdePlot('bad'), TypeError);
  assert.throws(() => new KdePlot({ samples: 8 }), RangeError);
  assert.throws(() => new KdePlot({ bandwidth: -0.1 }), RangeError);
  assert.throws(() => new KdePlot({ fillOpacity: -0.1 }), RangeError);
  assert.throws(() => new KdePlot({ strokeWidth: Number.NaN }), RangeError);
  assert.throws(() => new KdePlot({ fontSize: -2 }), RangeError);

  assert.throws(() => new StackedAreaSeries('bad'), TypeError);
  assert.throws(() => new StackedAreaSeries({ durationInFrames: 0 }), RangeError);
  assert.throws(() => new StackedAreaSeries({ areaOpacity: Number.NaN }), RangeError);
  assert.throws(() => new StackedAreaSeries({ series: 'bad' }), TypeError);
  assert.throws(() => new StackedAreaSeries({ labels: 'bad' }), TypeError);
  assert.throws(() => new StackedAreaSeries({ colors: 'bad' }), TypeError);
  assert.throws(() => new StackedAreaSeries({ fontSize: 0 }), RangeError);
  assert.throws(() => new StackedAreaSeries({ source: {} }), TypeError);

  // 1. LiveHistogram bound to AgentSim2D with normalize=true & NFC labels
  const nfdHistTitle = 'Pha\u0302n bo\u0302\u0301 ta\u0300i sa\u0309n'.normalize('NFD');
  const excludedSerif = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);
  const hist = new LiveHistogram({
    source: sim,
    bins: 12,
    minVal: 0,
    maxVal: 250,
    normalize: true,
    showMedian: true,
    title: nfdHistTitle,
    xLabel: 'Wealth',
    yLabel: 'Share',
    fontFamily: `${excludedSerif}, mono`,
    width: 480,
    height: 280,
  });
  assert.equal(hist.isTimeDependent, true);
  assert.equal(hist.title, nfdHistTitle.normalize('NFC'));
  assert.equal(hist.fontFamily.toLowerCase().includes(excludedSerif.toLowerCase()), false);

  const hF60a = hist.getBinsAtFrame(60);
  hist.evaluateAtFrame(0);
  hist.evaluateAtFrame(89);
  const hF60b = hist.getBinsAtFrame(60);
  assert.deepEqual(hF60a, hF60b);

  // Normalized LiveHistogram draw() & getAuditSubBounds() agree on bar heights
  const histBoxes = hist.getAuditSubBounds(60);
  assert.ok(histBoxes.length >= 1);
  const { ctx: hCtx, ops: hOps } = createRecordingCtx();
  hist.draw(hCtx, 1.0, { fps: 60 });
  const barRects = hOps.filter((op) => op[0] === 'fillRect' && op[5] !== PALETTE.bgElevated);
  assert.equal(barRects.length, histBoxes.length);
  const maxBoxH = Math.max(...histBoxes.map((b) => b.height));
  const maxDrawH = Math.max(...barRects.map((op) => op[4]));
  assert.ok(Math.abs(maxBoxH - maxDrawH) < 1e-6, `Expected subBounds height (${maxBoxH}) === draw height (${maxDrawH})`);
  assert.ok(hOps.some((op) => op[0] === 'fillText' && op[1] === nfdHistTitle.normalize('NFC')));

  // Trace-only source binding (no getAgentValuesAtFrame) + captureInitialState/resetToInitialState safety
  const rawTraceSource = { trace: sim.trace };
  const histTraceOnly = new LiveHistogram({
    source: rawTraceSource,
    bins: 8,
    minVal: 0,
    maxVal: 250,
  });
  histTraceOnly.captureInitialState();
  histTraceOnly.resetToInitialState();
  assert.strictEqual(histTraceOnly.source, rawTraceSource);
  assert.equal(histTraceOnly.evaluateAtFrame(30).total > 0, true);

  // valueChannel: 'vx' reads velocity instead of 'value' even when source is AgentSim2D
  const histVx = new LiveHistogram({
    source: sim,
    valueChannel: 'vx',
    bins: 10,
    minVal: -300,
    maxVal: 300,
  });
  const histVxBin = histVx.evaluateAtFrame(30);
  assert.ok(histVxBin.minVal === -300 && histVxBin.total > 0);
  assert.notDeepEqual(
    Array.from(sim.getAgentValuesAtFrame(30, 'vx')),
    Array.from(sim.getAgentValuesAtFrame(30, 'value')),
  );

  // 2. KdePlot with ADR-016 fillOpacity clamp (<= 0.25), showRug, single dataFn call per draw, and empty [0, 1] Y ticks
  let kdeDataFnCalls = 0;
  const kde = new KdePlot({
    dataFn: (f) => {
      kdeDataFnCalls++;
      return sim.getAgentValuesAtFrame(f);
    },
    minVal: 0,
    maxVal: 250,
    samples: 48,
    fillOpacity: 0.9,
    showRug: true,
    showMean: true,
    title: 'KDE Wealth',
  });
  assert.equal(kde.isTimeDependent, true);
  assert.equal(kde.fillOpacity, 0.25);
  const kdeCurve = kde.getCurveAtFrame(60);
  assert.equal(kdeCurve.xs.length, 48);
  assert.ok(kde.getAuditSubBounds(60)[0].width > 0);

  kdeDataFnCalls = 0;
  const { ctx: kCtx, ops: kOps } = createRecordingCtx();
  kde.draw(kCtx, 1.0, { fps: 60 });
  assert.equal(kdeDataFnCalls, 1, 'KdePlot.draw() must evaluate dataFn only once per draw even with showRug');
  const fills = kOps.filter((op) => op[0] === 'fill');
  assert.equal(fills.length, 1);
  assert.ok(fills[0][2] <= 0.25 + 1e-9);
  const curveStroke = kOps.find((op) => op[0] === 'stroke' && op[1] === kde.curveColor && op[2] === kde.strokeWidth);
  assert.ok(curveStroke && Math.abs(curveStroke[3] - 1) < 1e-9, 'Curve stroke must restore globalAlpha to 1 after translucent fill');
  assert.ok(kOps.some((op) => op[0] === 'setLineDash' && op[1].length === 2));
  // showRug draws 6px vertical ticks along bottom axis
  assert.ok(kOps.some((op) => op[0] === 'stroke' && op[1] === kde.curveColor && op[2] === 1));

  // Empty KdePlot uses [0, 1] Y ticks instead of 1e-6
  const emptyKde = new KdePlot({ values: [], minVal: 0, maxVal: 10 });
  const { ctx: ekCtx, ops: ekOps } = createRecordingCtx();
  emptyKde.draw(ekCtx, 0);
  assert.ok(ekOps.some((op) => op[0] === 'fillText' && op[1] === '1'), 'Empty KdePlot should show Y-max tick "1"');
  assert.equal(ekOps.some((op) => op[0] === 'fillText' && String(op[1]).includes('e-7')), false);

  // 3. StackedAreaSeries synchronized to AgentSim2D.getStateCountsAtFrame & trace-only source & cross-fps stage
  const nfdAreaTitle = 'Tie\u0302\u0301n tri\u0309nh'.normalize('NFD');
  const stacked = new StackedAreaSeries({
    source: sim,
    normalize: true,
    title: nfdAreaTitle,
    width: 500,
    height: 300,
  });
  assert.equal(stacked.isTimeDependent, true);
  assert.deepEqual(stacked.labels, ['Low', 'Middle', 'High']);

  const saFrame0 = stacked.evaluateAtFrame(0);
  assert.equal(saFrame0.sampleFrames.length, 1);
  assert.equal(saFrame0.cursorRatio, 0);

  const saFrame75a = stacked.evaluateAtFrame(75);
  stacked.evaluateAtFrame(10);
  const saFrame75b = stacked.evaluateAtFrame(75);
  assert.deepEqual(saFrame75a, saFrame75b);
  const lastIdx = saFrame75a.cumulativeBands[2].length - 1;
  assert.ok(Math.abs(saFrame75a.cumulativeBands[2][lastIdx].y1 - 1.0) < 1e-9);
  assert.equal(stacked.getAuditSubBounds(75)[0].frame, 75);

  const { ctx: sCtx, ops: sOps } = createRecordingCtx();
  stacked.draw(sCtx, 0, { fps: 60 });
  stacked.draw(sCtx, 75 / 60, { fps: 60 });
  assert.ok(sOps.some((op) => op[0] === 'fillText' && op[1] === nfdAreaTitle.normalize('NFC')));
  assert.ok(sOps.some((op) => op[0] === 'fillText' && op[1] === 'High'));

  // StackedAreaSeries with trace-only source & captureInitialState/resetToInitialState
  const stackedTraceOnly = new StackedAreaSeries({
    source: { trace: sim.trace },
    labels: ['Low', 'Middle', 'High'],
    normalize: true,
  });
  stackedTraceOnly.captureInitialState();
  stackedTraceOnly.resetToInitialState();
  assert.equal(stackedTraceOnly.evaluateAtFrame(45).totals[45], 60);

  // Cross-fps stage invariance: sim at 30fps, stage at 60fps, t=0.5s -> frame 15 (not 30)
  const sim30fps = new AgentSim2D({ mode: 'sir', agentCount: 20, fps: 30, durationInFrames: 60, seed: 42 });
  const hist30 = new LiveHistogram({ source: sim30fps, bins: 5, minVal: 0, maxVal: 2 });
  const { ctx: h30a, ops: h30OpsA } = createRecordingCtx();
  const { ctx: h30b, ops: h30OpsB } = createRecordingCtx();
  hist30.draw(h30a, 0.5, { fps: 30 });
  hist30.draw(h30b, 0.5, { fps: 60 });
  assert.deepEqual(h30OpsA, h30OpsB, 'LiveHistogram with source must resolve frame using source.fps regardless of stage.fps');

  // Raw (non-normalized) StackedAreaSeries with static series array
  const rawStacked = new StackedAreaSeries({
    series: [
      [10, 20],
      [15, 25],
      [20, 30],
    ],
    normalize: false,
    labels: ['A', 'B'],
  });
  const rs2 = rawStacked.evaluateAtFrame(2);
  assert.equal(rs2.maxTotal, 50);
  assert.equal(rs2.cumulativeBands[1][2].y1, 50);
});

test('Constitutional Law 1/4/6 static checks on agent-sim-2d.js and live-histogram.js', async () => {
  const files = [
    path.join(REPO_ROOT, 'src/sim/agent-sim-2d.js'),
    path.join(REPO_ROOT, 'src/primitives/live-histogram.js'),
  ];
  const excludedSerifRe = new RegExp(`\\b${String.fromCharCode(71, 101, 111, 114, 103, 105, 97)}\\b`);

  for (const file of files) {
    const src = await fs.readFile(file, 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `${file} must not call Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(src), false, `${file} must not call Date.now()`);
    assert.equal(/\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(src), false, `${file} must not use wall-clock timers`);
    assert.equal(/\b_nextId\b/.test(src), false, `${file} must not use module-global _nextId`);
    assert.equal(excludedSerifRe.test(src), false, `${file} must not reference excluded serif font`);

    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(stripped), false, `${file} must have zero node:* imports`);
    assert.equal(/^\s*(?:import|export)\s+[^'"]*['"][^'"]*\/(?:render|studio)\//m.test(stripped), false, `${file} must not import render/studio`);
  }
});

test('AgentSim2D stateLabels/stateColors defensive clone + freeze across state capture/reset, NFC updates, and deferred bindSfx', () => {
  const rawLabels = ['Nghi\u0309', 'La\u0302y nhi\u0302\u0303m', 'Ho\u0302\u0300i phu\u0323c'];
  const rawColors = [PALETTE.inkMuted, PALETTE.accentCoral, PALETTE.accentTeal];
  const sim = new AgentSim2D({
    id: 'agent_state_freeze',
    mode: 'sir',
    agentCount: 24,
    durationInFrames: 30,
    fps: 60,
    seed: 17,
    title: 'Mo\u0302 pho\u0309ng',
    stateLabels: rawLabels,
    stateColors: rawColors,
  });

  // Mutating original input arrays does not affect sim
  rawLabels[0] = 'MUTATED';
  rawColors[0] = '#00FF00';
  assert.equal(sim.title, 'Mo\u0302 pho\u0309ng'.normalize('NFC'));
  assert.equal(sim.stateLabels[0], 'Nghỉ');
  assert.equal(sim.stateLabels[2], 'Hồi phục');
  assert.equal(sim.stateColors[0], PALETTE.inkMuted);
  assert.ok(Object.isFrozen(sim.stateLabels));
  assert.ok(Object.isFrozen(sim.stateColors));

  // captureInitialState + resetToInitialState preserves frozen arrays and values
  sim.captureInitialState();
  sim.title = 'C\u0061\u0302\u0323p nh\u0061\u0323\u0302t';
  sim.stateLabels = ['A\u0301', 'B', 'C'];
  sim.stateColors = [PALETTE.ink, PALETTE.accentAmber, PALETTE.accentTeal];
  assert.equal(sim.title, 'Cập nhật');
  assert.equal(sim.stateLabels[0], 'Á');
  assert.ok(Object.isFrozen(sim.stateLabels));
  assert.ok(Object.isFrozen(sim.stateColors));

  sim.resetToInitialState();
  assert.equal(sim.title, 'Mo\u0302 pho\u0309ng'.normalize('NFC'));
  assert.equal(sim.stateLabels[0], 'Nghỉ');
  assert.equal(sim.stateColors[0], PALETTE.inkMuted);
  assert.ok(Object.isFrozen(sim.stateLabels));
  assert.ok(Object.isFrozen(sim.stateColors));

  // Deferred bindSfx before timeline.to() and stage.add()
  const tl = new Timeline({ fps: 60, duration: 0.5 });
  const sfxSim = new AgentSim2D({
    id: 'agent_deferred_sfx',
    mode: 'sir',
    agentCount: 16,
    durationInFrames: 30,
    fps: 60,
    seed: 21,
  });
  const bound = sfxSim.bindSfx(tl, { minIntervalSec: 0 });
  if (bound.boundCount > 0) {
    const stage = new Stage({ grainOpacity: 0, camera: new Camera({ x: 0, y: 0 }) });
    stage.add(sfxSim);
    tl.registerRoot(stage.root);
    tl.to(sfxSim, { x: 800 }, { at: 0, duration: 0.5, ease: 'linear' });
    tl.bake();
    const graph = tl.toAudioEventGraph();
    const sfxCue = graph.sfxEvents.find((e) => e.time > 0.05);
    if (sfxCue) {
      assert.ok(sfxCue.pan > 0, `Expected positive deferred pan on AgentSim2D cue, got ${sfxCue.pan}`);
    }
  }

  // Mode-specific minimum stateLabels validation (brownian >= 2, evolution >= 2, market >= 3)
  assert.throws(() => new AgentSim2D({ mode: 'brownian', stateLabels: ['OnlyOne'] }), RangeError);
  assert.throws(() => new AgentSim2D({ mode: 'evolution', stateLabels: ['OnlyOne'] }), RangeError);
  const brownianSim = new AgentSim2D({ mode: 'brownian', agentCount: 8, durationInFrames: 10, stateLabels: ['A', 'B'] });
  brownianSim.captureInitialState();
  assert.throws(() => { brownianSim.stateLabels = ['TooFew']; }, RangeError);
  brownianSim.stateLabels = ['C\u0301', 'D'];
  assert.equal(brownianSim.stateLabels[0], 'C\u0301'.normalize('NFC'));
  brownianSim.resetToInitialState();
  assert.deepEqual(brownianSim.stateLabels, ['A', 'B']);
  assert.ok(Object.isFrozen(brownianSim.stateLabels));
});

test('LiveHistogram/KdePlot/StackedAreaSeries bind cleanly to unbaked autoBake:false sims and respect FPS precedence', () => {
  // 1. Unbaked autoBake: false AgentSim2D & PhysicsWorld2D evaluate empty safely, then populate after .bake()
  const unbakedAgents = new AgentSim2D({
    id: 'unbaked_agents',
    mode: 'sir',
    agentCount: 20,
    durationInFrames: 30,
    fps: 30,
    seed: 9,
    autoBake: false,
  });
  const unbakedPhysics = new PhysicsWorld2D({
    id: 'unbaked_physics',
    fps: 30,
    durationInFrames: 30,
    autoBake: false,
  });
  unbakedPhysics.addBody({ id: 'b0', shape: 'circle', radius: 10, x: 0, y: 0, vx: 100 });

  const hist = new LiveHistogram({ source: unbakedAgents, valueChannel: 'vx', width: 400, height: 200 });
  const kde = new KdePlot({ source: unbakedPhysics, valueChannel: 'vx', width: 400, height: 200 });
  const area = new StackedAreaSeries({ source: unbakedAgents, width: 400, height: 200 });

  assert.equal(unbakedAgents.trace, null, 'Chart construction must not force implicit bake()');
  assert.equal(unbakedPhysics.trace, null, 'Chart construction must not force implicit bake()');

  const emptyCtx = createRecordingCtx();
  const hEmpty = hist.evaluateAtFrame(5);
  hist.draw(emptyCtx.ctx, 5 / 30);
  const kEmpty = kde.evaluateAtFrame(5);
  kde.draw(emptyCtx.ctx, 5 / 30);
  const aEmpty = area.evaluateAtFrame(5);
  area.draw(emptyCtx.ctx, 5 / 30);
  assert.equal(hEmpty.sampleCount, 0);
  assert.equal(kEmpty.n, 0);
  assert.equal(aEmpty.totals.every((v) => v === 0), true);

  unbakedAgents.bake();
  unbakedPhysics.bake();
  const hBaked = hist.evaluateAtFrame(5);
  const kBaked = kde.evaluateAtFrame(5);
  const aBaked = area.evaluateAtFrame(5);
  assert.equal(hBaked.sampleCount, 20);
  assert.equal(kBaked.n, 1);
  assert.equal(aBaked.totals[aBaked.totals.length - 1], 20);

  // Completely invalid sources still throw loudly
  assert.throws(() => new LiveHistogram({ source: {}, channel: 'x' }), TypeError);
  assert.throws(() => new KdePlot({ source: { trace: null }, channel: 'x' }), TypeError);
  assert.throws(() => new StackedAreaSeries({ source: { trace: {} } }), TypeError);

  // 2. FPS precedence: chart without explicit fps on 60fps stage aligns to source.trace.fps (30),
  // whereas explicit chart fps: 60 evaluates 60fps frames mapped via t = frame/60 -> sourceFrame = Math.round(t * 30)
  const stage60 = new Stage({ fps: 60, grainOpacity: 0 });
  const autoChart = new LiveHistogram({ source: unbakedAgents, valueChannel: 'vx', width: 320, height: 180 });
  const explicitChart = new LiveHistogram({ source: unbakedAgents, valueChannel: 'vx', fps: 60, width: 320, height: 180 });
  const explicitArea = new StackedAreaSeries({ source: unbakedAgents, fps: 60, width: 320, height: 180 });
  stage60.add(autoChart, explicitChart, explicitArea);

  const autoRes = autoChart.evaluateAtFrame(15);
  const expRes = explicitChart.evaluateAtFrame(30);
  assert.equal(autoRes.frame, 15);
  assert.equal(expRes.frame, 30);
  // Both evaluate t = 0.5s -> source frame 15
  assert.deepEqual(autoRes.counts, expRes.counts);
  // Explicit 60fps chart scales effective duration from 30-frame 30fps trace -> 60 frames
  const area60 = explicitArea.evaluateAtFrame(59, { fpsOverride: 60 });
  assert.equal(area60.durationInFrames, 60);
  assert.equal(area60.sampleFrames[area60.sampleFrames.length - 1], 59);

  // 3. Excluded font and NFD string hygiene on charts
  const excludedSerif = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);
  const nfcArea = new StackedAreaSeries({
    source: unbakedAgents,
    title: 'Ty\u0309 le\u0323\u0302',
    labels: ['Nghi\u0309', 'La\u0302y'],
    fontFamily: excludedSerif,
    width: 320,
    height: 180,
  });
  assert.equal(nfcArea.title, 'Tỷ lệ');
  assert.equal(nfcArea.labels[0], 'Nghỉ');
  assert.equal(nfcArea.fontFamily.includes(excludedSerif), false);
  assert.equal(nfcArea.fontFamily, TYPOGRAPHY.mono);

  // 4. Dynamic source assignment, setter validation, direct SimTrace binding, and StackedAreaSeries.colors freeze
  const dynHist = new LiveHistogram({ bins: 8, minVal: -300, maxVal: 300, valueChannel: 'vx', width: 320, height: 180 });
  const dynKde = new KdePlot({ minVal: -300, maxVal: 300, valueChannel: 'vx', width: 320, height: 180 });
  const dynArea = new StackedAreaSeries({ width: 320, height: 180, colors: [PALETTE.ink, PALETTE.accentAmber] });
  assert.throws(() => { dynHist.source = {}; }, TypeError);
  assert.throws(() => { dynKde.source = { trace: null }; }, TypeError);
  assert.throws(() => { dynArea.source = { trace: {} }; }, TypeError);

  const sim30Dyn = new AgentSim2D({ mode: 'sir', agentCount: 16, fps: 30, durationInFrames: 40, seed: 31 });
  dynHist.source = sim30Dyn;
  dynKde.source = sim30Dyn;
  assert.equal(dynHist.evaluateAtFrame(15).time, 0.5);
  assert.equal(dynKde.evaluateAtFrame(15).time, 0.5);
  assert.equal(dynKde.evaluateAtFrame(30, 60).time, 0.5);
  assert.deepEqual(dynHist.evaluateAtFrame(15).counts, dynHist.evaluateAtFrame(30, 60).counts);

  // Direct SimTrace binding (source: sim.trace)
  const directHist = new LiveHistogram({ source: sim30Dyn.trace, bins: 8, minVal: -300, maxVal: 300, valueChannel: 'vx' });
  const directKde = new KdePlot({ source: sim30Dyn.trace, minVal: -300, maxVal: 300, valueChannel: 'vx' });
  const directArea = new StackedAreaSeries({ source: sim30Dyn.trace, labels: ['S', 'I', 'R'] });
  assert.equal(directHist.evaluateAtFrame(10).sampleCount, 16);
  assert.equal(directKde.evaluateAtFrame(10).n, 16);
  assert.equal(directArea.evaluateAtFrame(10).totals[10], 16);

  // StackedAreaSeries.colors stays frozen across captureInitialState/resetToInitialState
  dynArea.captureInitialState();
  dynArea.colors = [PALETTE.accentSlate, PALETTE.accentCoral];
  assert.ok(Object.isFrozen(dynArea.colors));
  dynArea.resetToInitialState();
  assert.deepEqual(dynArea.colors, [PALETTE.ink, PALETTE.accentAmber]);
  assert.ok(Object.isFrozen(dynArea.colors));
});

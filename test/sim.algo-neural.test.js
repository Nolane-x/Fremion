import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AlgoTrace,
  ALGO_SORT_ALGORITHMS,
  ALGO_GRAPH_ALGORITHMS,
  ALGO_DS_ALGORITHMS,
  ALGO_TRACE_ALGORITHMS,
} from '../src/sim/algo-trace.js';
import {
  NeuralNetViz,
  NN_DATASETS,
  NN_ACTIVATIONS,
  NN_OPTIMIZERS,
  MAX_HEATMAP_ALPHA,
} from '../src/sim/neural-net-viz.js';
import { SIM_PITCH_SCALES } from '../src/sim/sim-trace.js';
import { Group } from '../src/core/node.js';
import { Stage } from '../src/core/stage.js';
import { PALETTE, TYPOGRAPHY } from '../src/core/palette.js';
import { Timeline } from '../src/core/timeline.js';
import { Camera } from '../src/core/camera.js';
import { OfflineMixer } from '../src/audio/offline-mixer.js';
import { ShutterMotionBlur } from '../src/primitives/cinema-optics.js';
import { computeContrastRatio } from '../src/qa/visual-auditor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function createMockCanvasContext() {
  const stateStack = [];
  let state = {
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  const calls = [];
  const alphasDuringFillRect = [];
  const fontsUsed = [];
  const textsDrawn = [];

  const ctx = {
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get font() { return state.font; },
    set font(v) {
      state.font = v;
      fontsUsed.push(v);
    },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },

    save() {
      stateStack.push({ ...state });
    },
    restore() {
      if (stateStack.length > 0) state = stateStack.pop();
    },
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    setTransform() {},
    resetTransform() {},
    beginPath() { calls.push('beginPath'); },
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() { calls.push('arc'); },
    rect() {},
    roundRect() { calls.push('roundRect'); },
    clip() {},
    setLineDash() {},
    fill() { calls.push('fill'); },
    stroke() { calls.push('stroke'); },
    fillRect(x, y, w, h) {
      calls.push('fillRect');
      alphasDuringFillRect.push({
        x,
        y,
        w,
        h,
        alpha: state.globalAlpha,
        fillStyle: state.fillStyle,
      });
    },
    strokeRect() { calls.push('strokeRect'); },
    fillText(text) {
      textsDrawn.push(String(text));
      calls.push('fillText');
    },
  };

  return { ctx, calls, alphasDuringFillRect, fontsUsed, textsDrawn };
}

function isPentatonicPitchRatio(pitch, basePitch = 1.0) {
  const ratio = pitch / basePitch;
  if (!Number.isFinite(ratio) || ratio <= 0) return false;
  const semitones = Math.round(Math.log2(ratio) * 12);
  const expected = Math.pow(2, semitones / 12);
  if (Math.abs(ratio - expected) > 1e-4) return false;
  const deg = ((semitones % 12) + 12) % 12;
  return SIM_PITCH_SCALES.pentatonic.includes(deg);
}

test('Static browser-safety & Law 1/4/6 checks on src/sim/algo-trace.js and src/sim/neural-net-viz.js', async () => {
  for (const relPath of ['src/sim/algo-trace.js', 'src/sim/neural-net-viz.js']) {
    const src = await fs.readFile(path.join(REPO_ROOT, relPath), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `${relPath} must not call Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(src), false, `${relPath} must not call Date.now()`);
    assert.equal(/\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(src), false, `${relPath} must not use wall-clock timers`);
    assert.equal(/\b_nextId\b/.test(src), false, `${relPath} must not use module-global _nextId`);
    assert.equal(/\bGeorgia\b/i.test(src), false, `${relPath} must not reference Georgia`);

    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(stripped), false, `${relPath} must not import node:*`);
    assert.equal(/^\s*(?:import|export)\s+[^'"]*['"][^'"]*\/(?:render|studio)\//m.test(stripped), false, `${relPath} must not import render/ or studio/`);
  }
});

test('AlgoTrace Node contract, _trace non-enumerability, NFC normalization, bounds, and world transform', () => {
  const nfdTitle = 'Sa\u0306\u0301p xe\u0302\u0301p nhanh'.normalize('NFD');
  const algo = new AlgoTrace({
    algorithm: 'quicksort',
    values: [5, 2, 8, 1, 9, 3],
    title: nfdTitle,
    seed: 101,
  });

  assert.equal(algo.isTimeDependent, true);
  assert.equal(algo.title, nfdTitle.normalize('NFC'));
  assert.ok(algo.trace);
  assert.equal(Object.keys(algo).includes('trace'), false);
  assert.equal(Object.keys(algo).includes('_trace'), true);

  algo.captureInitialState();
  assert.equal(Object.hasOwn(algo._initialState, '_trace'), false);
  assert.equal(Object.hasOwn(algo._initialState, 'trace'), false);

  const lb = algo.getLocalBounds();
  assert.equal(lb.width, algo.width);
  assert.equal(lb.height, algo.height);
  assert.equal(lb.x, -algo.width * 0.5);
  assert.equal(lb.y, -algo.height * 0.5);

  const group = new Group({ x: 300, y: -120 });
  const child = new AlgoTrace({ algorithm: 'insertion', values: [4, 2, 3, 1], x: 50, y: 20 });
  group.add(child);
  const pos0 = child.getEntityWorldPosition(0, 0);
  const sub = child.getAuditSubBounds(0);
  assert.equal(sub.length, 4);
  assert.ok(Math.abs((sub[0].worldBounds.x + sub[0].worldBounds.width * 0.5) - pos0.x) < 1e-4);
  assert.ok(pos0.x > 300 - child.width * 0.5 && pos0.x < 400 + child.width * 0.5);
});

test('AlgoTrace sorting algorithms (quicksort, mergesort, heapsort, insertion) sort accurately, hash deterministically, seek invariantly, and emit pentatonic SFX', () => {
  assert.deepEqual(ALGO_SORT_ALGORITHMS, ['quicksort', 'mergesort', 'heapsort', 'insertion']);

  const testCases = [
    [9, 3, 7, 1, 8, 2, 6, 4, 5],
    [10, -4, 0, 10, 3, -4, 7.5, 2],
    [2, 1],
    [1, 2, 3, 4, 5, 6],
    [6, 5, 4, 3, 2, 1],
    [5, 5, 5, 5, 5],
  ];

  for (const alg of [...ALGO_SORT_ALGORITHMS, 'insertionsort']) {
    for (const input of testCases) {
      const a1 = new AlgoTrace({ algorithm: alg, values: input, seed: 4242, framesPerStep: 3 });
      const a2 = new AlgoTrace({ algorithm: alg, values: input, seed: 4242, framesPerStep: 3 });
      const expected = input.slice().sort((x, y) => x - y);

      assert.equal(a1.trace.validate().valid, true);
      assert.equal(a1.trace.computeHash(), a2.trace.computeHash(), `${alg} hash must be deterministic`);

      const lastFrame = a1.trace.frameCount - 1;
      const finalStep = a1.getStepAtFrame(lastFrame);
      assert.equal(finalStep.type, 'sorted');
      assert.deepEqual(finalStep.array, expected, `${alg} failed to sort ${JSON.stringify(input)}`);
      assert.ok(finalStep.sortedMask.every((m) => m === 1));
      assert.ok(finalStep.comparisons >= input.length - 1);

      // Chaos seek invariance: 0 -> end -> mid -> 0 -> end
      const midFrame = Math.floor(lastFrame / 2);
      const snapMidA = a1.getStepAtFrame(midFrame);
      a1.getStepAtFrame(0);
      a1.getStepAtFrame(lastFrame);
      const snapMidB = a1.getStepAtFrame(midFrame);
      assert.deepEqual(snapMidA, snapMidB);
      assert.equal(a1.trace.computeHash(), a2.trace.computeHash());
    }

    // Seeded default generation + pentatonic SFX + Canvas2D draw
    const seeded = new AlgoTrace({ algorithm: alg, count: 12, seed: 777 });
    const lastStep = seeded.getStepAtFrame(seeded.trace.frameCount - 1);
    assert.deepEqual(lastStep.array, Array.from({ length: 12 }, (_, i) => i + 1));

    const graph = { sfxEvents: [] };
    const sfxRes = seeded.bindSfx(graph, { minIntervalSec: 0 });
    assert.ok(sfxRes.boundCount > 0, `${alg} must bind SFX cues`);
    const swapEvents = seeded.trace.events.filter((ev) => ev.type === 'swap');
    assert.ok(swapEvents.length > 0, `${alg} should record swap/write events`);
    for (const ev of graph.sfxEvents) {
      assert.ok(isPentatonicPitchRatio(ev.pitch), `${alg} pitch ${ev.pitch} must lie on pentatonic scale`);
    }

    // Also verify Timeline.sfx() path
    const tl = new Timeline({ fps: 60, duration: seeded.trace.durationSec + 1 });
    const tlRes = seeded.bindSfx(tl);
    assert.ok(tlRes.boundCount > 0);
    tl.bake();
    assert.equal(tl.toAudioEventGraph().sfxEvents.length, tlRes.boundCount);

    // Mock draw across multiple frames
    const mock = createMockCanvasContext();
    seeded.draw(mock.ctx, 0);
    seeded.draw(mock.ctx, seeded.trace.durationSec * 0.5);
    seeded.draw(mock.ctx, seeded.trace.durationSec);
    assert.ok(mock.calls.includes('roundRect'));
    assert.equal(mock.fontsUsed.some((f) => /georgia/i.test(f)), false);
  }
});

test('AlgoTrace graph traversal (bfs, dfs, dijkstra, astar) finds optimal/valid paths, records relaxations, and binds SFX', () => {
  assert.deepEqual(ALGO_GRAPH_ALGORITHMS, ['bfs', 'dfs', 'dijkstra', 'astar']);

  // Weighted graph where 1-hop direct edge A->D costs 10, while A->B->C->D costs 1+1+1 = 3
  const nodes = [
    { id: 'A', label: 'Đỉnh A', x: 0, y: 0 },
    { id: 'B', label: 'Đỉnh B', x: 100, y: -80 },
    { id: 'C', label: 'Đỉnh C', x: 200, y: -80 },
    { id: 'D', label: 'Đỉnh D', x: 300, y: 0 },
    { id: 'E', label: 'Đỉnh E', x: 150, y: 120 },
  ];
  const edges = [
    { from: 'A', to: 'D', weight: 10 },
    { from: 'A', to: 'B', weight: 1 },
    { from: 'B', to: 'C', weight: 1 },
    { from: 'C', to: 'D', weight: 1 },
    { from: 'A', to: 'E', weight: 2 },
    { from: 'E', to: 'D', weight: 2 },
  ];

  // Build adjacency map to verify DFS path edge validity
  const adjMap = new Map(nodes.map((n) => [n.id, new Set()]));
  for (const e of edges) {
    adjMap.get(e.from).add(e.to);
    adjMap.get(e.to).add(e.from);
  }

  for (const alg of ALGO_GRAPH_ALGORITHMS) {
    const traceNode = new AlgoTrace({
      algorithm: alg,
      nodes,
      edges,
      start: 'A',
      goal: 'D',
      seed: 99,
      framesPerStep: 2,
    });
    const traceNode2 = new AlgoTrace({
      algorithm: alg,
      nodes,
      edges,
      start: 'A',
      goal: 'D',
      seed: 99,
      framesPerStep: 2,
    });

    assert.equal(traceNode.trace.validate().valid, true);
    assert.equal(traceNode.trace.computeHash(), traceNode2.trace.computeHash());

    const last = traceNode.getStepAtFrame(traceNode.trace.frameCount - 1);
    assert.equal(last.type, 'converge');
    assert.equal(last.pathIds[0], 'A');
    assert.equal(last.pathIds[last.pathIds.length - 1], 'D');

    if (alg === 'bfs') {
      // Minimum-hop path is A -> D (2 nodes)
      assert.deepEqual(last.pathIds, ['A', 'D']);
    } else if (alg === 'dijkstra' || alg === 'astar') {
      // Minimum-cost path is A -> B -> C -> D (cost 3)
      assert.deepEqual(last.pathIds, ['A', 'B', 'C', 'D']);
      assert.ok(Math.abs(last.gCost[3] - 3) < 1e-6);
    } else if (alg === 'dfs') {
      // Every consecutive pair in DFS path must be a valid edge, no repeats
      assert.equal(new Set(last.pathIds).size, last.pathIds.length);
      for (let i = 1; i < last.pathIds.length; i++) {
        assert.ok(adjMap.get(last.pathIds[i - 1]).has(last.pathIds[i]));
      }
    }

    // Verify relaxation telemetry exists across steps
    const relaxSteps = [];
    for (let f = 0; f < traceNode.trace.frameCount; f++) {
      const s = traceNode.getStepAtFrame(f);
      if (s.type === 'relax' && s.relaxedEdge) relaxSteps.push(s.relaxedEdge);
    }
    assert.ok(relaxSteps.length > 0, `${alg} should record edge relaxation telemetry`);
    for (const rel of relaxSteps) {
      assert.ok(rel.newCost < rel.oldCost);
    }

    // Entity position lookup by string id and integer index
    const posA = traceNode.getEntityWorldPosition('A', 0);
    const pos0 = traceNode.getEntityWorldPosition(0, 0);
    assert.deepEqual(posA, pos0);
    assert.equal(traceNode.getAuditSubBounds(0).length, nodes.length);

    // SFX binding & draw
    const graph = { sfxEvents: [] };
    const sfx = traceNode.bindSfx(graph, { minIntervalSec: 0 });
    assert.ok(sfx.boundCount > 0);
    for (const ev of graph.sfxEvents) {
      assert.ok(isPentatonicPitchRatio(ev.pitch));
    }

    const mock = createMockCanvasContext();
    traceNode.draw(mock.ctx, traceNode.trace.durationSec);
    assert.ok(mock.calls.includes('arc'));
  }

  // Grid mode with walls and custom weights
  const gridAlgo = new AlgoTrace({
    algorithm: 'astar',
    cols: 5,
    rows: 4,
    start: [0, 0],
    goal: [4, 3],
    walls: [[2, 0], [2, 1], [2, 2]],
    seed: 55,
  });
  const gridEnd = gridAlgo.getStepAtFrame(gridAlgo.trace.frameCount - 1);
  assert.equal(gridEnd.pathIds[0], '0,0');
  assert.equal(gridEnd.pathIds[gridEnd.pathIds.length - 1], '4,3');
  assert.equal(gridEnd.pathIds.includes('2,0'), false);
  assert.equal(gridEnd.pathIds.includes('2,1'), false);
  assert.equal(gridEnd.pathIds.includes('2,2'), false);
  assert.equal(gridEnd.pathIds.includes('2,3'), true);

  // Directed graph respects edge orientation (A -> B -> C works, C -> A is unreachable)
  const dirOk = new AlgoTrace({
    algorithm: 'dijkstra',
    directed: true,
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
    edges: [
      { from: 'A', to: 'B', weight: 2 },
      { from: 'B', to: 'C', weight: 3 },
      { from: 'C', to: 'A', weight: 1 },
    ],
    start: 'A',
    goal: 'C',
  });
  const dirEnd = dirOk.getStepAtFrame(dirOk.trace.frameCount - 1);
  assert.deepEqual(dirEnd.pathIds, ['A', 'B', 'C']);
  assert.ok(Math.abs(dirEnd.gCost[2] - 5) < 1e-6);

  assert.throws(() => new AlgoTrace({
    algorithm: 'bfs',
    directed: true,
    nodes: [{ id: 'A' }, { id: 'B' }],
    edges: [{ from: 'B', to: 'A', weight: 1 }],
    start: 'A',
    goal: 'B',
  }), RangeError);
});

test('AlgoTrace binary-heap maintains min/max heap invariants, dual view bounds, and SFX', () => {
  assert.deepEqual(ALGO_DS_ALGORITHMS, ['binary-heap']);
  assert.equal(ALGO_TRACE_ALGORITHMS.length, 9);

  // Min-heap explicit operations: insert, extractMin, heapify
  const ops = [
    { op: 'insert', value: 42 },
    { op: 'insert', value: 15 },
    { op: 'insert', value: 28 },
    { op: 'insert', value: 7 },
    { op: 'insert', value: 19 },
    { op: 'extractMin' },
    { op: 'extractMin' },
    { op: 'heapify', values: [50, 12, 35, 8, 22, 4, 17] },
    { op: 'extractMin' },
    { op: 'extractMin' },
    { op: 'extractMin' },
  ];

  const minHeap = new AlgoTrace({
    algorithm: 'binary-heap',
    heapType: 'min',
    operations: ops,
    seed: 333,
    framesPerStep: 2,
  });
  const minHeap2 = new AlgoTrace({
    algorithm: 'binary-heap',
    heapType: 'min',
    operations: ops,
    seed: 333,
    framesPerStep: 2,
  });

  assert.equal(minHeap.trace.validate().valid, true);
  assert.equal(minHeap.trace.computeHash(), minHeap2.trace.computeHash());

  const finalStep = minHeap.getStepAtFrame(minHeap.trace.frameCount - 1);
  assert.equal(finalStep.type, 'settled');
  assert.equal(finalStep.invariantValid, true);
  // First two extracts from [42,15,28,7,19] -> 7, 15; after heapify [50,12,35,8,22,4,17] -> 4, 8, 12
  assert.deepEqual(finalStep.extracted, [7, 15, 4, 8, 12]);

  // Every step immediately preceding a new top-level op (or settled) must satisfy heap invariant
  const uniqueSteps = [];
  let prevStepIdx = -1;
  for (let f = 0; f < minHeap.trace.frameCount; f++) {
    const s = minHeap.getStepAtFrame(f);
    if (s.stepIndex !== prevStepIdx) {
      uniqueSteps.push(s);
      prevStepIdx = s.stepIndex;
    }
  }
  assert.ok(uniqueSteps.length >= 5);
  for (let k = 0; k < uniqueSteps.length; k++) {
    const curr = uniqueSteps[k];
    const next = uniqueSteps[k + 1];
    if (!next || next.type === 'insert' || next.type === 'extract' || next.type === 'settled') {
      assert.equal(
        curr.invariantValid,
        true,
        `Heap invariant violated at end of operation before step ${next?.type ?? 'END'} (stepIndex=${curr.stepIndex}, heap=${JSON.stringify(curr.heap)})`,
      );
    }
  }

  // Max-heap via values array
  const maxHeap = new AlgoTrace({
    algorithm: 'binary-heap',
    heapType: 'max',
    values: [10, 40, 20, 90, 50, 30],
    seed: 12,
  });
  const maxEnd = maxHeap.getStepAtFrame(maxHeap.trace.frameCount - 1);
  assert.equal(maxEnd.invariantValid, true);
  assert.deepEqual(maxEnd.extracted, [90, 50, 40]);

  const subBounds = maxHeap.getAuditSubBounds(maxHeap.trace.frameCount - 1);
  assert.equal(subBounds.length, maxEnd.heap.length);
  const pos0 = maxHeap.getEntityWorldPosition(0, 0);
  assert.ok(Number.isFinite(pos0.x) && Number.isFinite(pos0.y));

  const graph = { sfxEvents: [] };
  const sfx = minHeap.bindSfx(graph, { minIntervalSec: 0 });
  assert.ok(sfx.boundCount > 0);
  const mock = createMockCanvasContext();
  minHeap.draw(mock.ctx, minHeap.trace.durationSec * 0.5);
  assert.ok(mock.calls.includes('fillRect'));
  assert.ok(mock.calls.includes('arc'));
});

test('AlgoTrace throws loudly on unknown algorithm names and malformed inputs', () => {
  assert.throws(() => new AlgoTrace(null), TypeError);
  assert.throws(() => new AlgoTrace({ algorithm: 42 }), TypeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'bogosort' }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'quicksort', values: [1] }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'quicksort', values: Array.from({ length: 65 }, (_, i) => i) }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'quicksort', values: [1, Number.NaN, 3] }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'quicksort', values: '123' }), TypeError);

  assert.throws(() => new AlgoTrace({
    algorithm: 'bfs',
    nodes: [{ id: 'A' }],
    edges: [],
    cols: 4,
    rows: 4,
  }), RangeError);
  assert.throws(() => new AlgoTrace({
    algorithm: 'dijkstra',
    nodes: [{ id: 'A' }, { id: 'B' }],
    edges: [{ from: 'A', to: 'B', weight: -1 }],
  }), RangeError);
  assert.throws(() => new AlgoTrace({
    algorithm: 'astar',
    nodes: [{ id: 'A' }, { id: 'B' }],
    edges: [],
    start: 'A',
    goal: 'B',
  }), RangeError);
  assert.throws(() => new AlgoTrace({
    algorithm: 'bfs',
    nodes: [{ id: 'A' }],
    edges: [],
    start: 'MISSING',
  }), RangeError);
  assert.throws(() => new AlgoTrace({
    algorithm: 'bfs',
    cols: 4,
    rows: 4,
    start: [0, 0],
    walls: [[0, 0]],
  }), RangeError);

  assert.throws(() => new AlgoTrace({ algorithm: 'binary-heap', heapType: 'median' }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'binary-heap', operations: [] }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'binary-heap', operations: [{ op: 'extractMin' }] }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'binary-heap', operations: [{ op: 'unknownOp' }] }), RangeError);

  const valid = new AlgoTrace({ algorithm: 'quicksort', values: [3, 1, 2] });
  assert.throws(() => valid.getStepAtFrame(Number.NaN), RangeError);
  assert.throws(() => valid.getEntityWorldPosition(99, 0), RangeError);
  assert.throws(() => valid.getEntityWorldPosition('missing_id', 0), RangeError);
  assert.throws(() => valid.bindSfx({}), TypeError);
});

test('NeuralNetViz trains deterministically across xor, circle, spiral, linear with decreasing loss, heatmap alpha <= 0.38, seek invariance, and SFX', () => {
  assert.deepEqual(NN_DATASETS, ['xor', 'circle', 'spiral', 'linear']);
  assert.deepEqual(NN_ACTIVATIONS, ['tanh', 'relu', 'sigmoid']);
  assert.deepEqual(NN_OPTIMIZERS, ['sgd', 'adam']);
  assert.equal(MAX_HEATMAP_ALPHA, 0.38);

  const datasetConfigs = [
    { dataset: 'linear', layers: [2, 4, 1], activation: 'tanh', optimizer: 'adam', durationInFrames: 90, minAcc: 0.9 },
    { dataset: 'xor', layers: [2, 6, 6, 1], activation: 'tanh', optimizer: 'adam', durationInFrames: 140, minAcc: 0.85 },
    { dataset: 'circle', layers: [2, 6, 6, 1], activation: 'relu', optimizer: 'adam', durationInFrames: 140, minAcc: 0.85 },
    { dataset: 'spiral', layers: [2, 8, 8, 1], activation: 'tanh', optimizer: 'adam', durationInFrames: 240, stepsPerFrame: 6, minAcc: 0.72 },
  ];

  for (const cfg of datasetConfigs) {
    const nn1 = new NeuralNetViz({ ...cfg, seed: 2026 });
    const nn2 = new NeuralNetViz({ ...cfg, seed: 2026 });

    assert.equal(nn1.isTimeDependent, true);
    assert.ok(nn1.trace);
    assert.equal(Object.keys(nn1).includes('trace'), false);
    assert.equal(Object.keys(nn1).includes('_trace'), true);
    assert.equal(nn1.trace.validate().valid, true);
    assert.equal(nn1.trace.computeHash(), nn2.trace.computeHash(), `${cfg.dataset} hash must be deterministic`);

    nn1.captureInitialState();
    assert.equal(Object.hasOwn(nn1._initialState, '_trace'), false);
    assert.equal(Object.hasOwn(nn1._initialState, 'trace'), false);

    const lastFrame = nn1.trace.frameCount - 1;
    const loss0 = nn1.getLossAtFrame(0);
    const lossEnd = nn1.getLossAtFrame(lastFrame);
    const accEnd = nn1.getAccuracyAtFrame(lastFrame);

    assert.ok(
      lossEnd < loss0 * 0.75,
      `${cfg.dataset}: expected final loss (${lossEnd.toFixed(4)}) < 0.75 * initial (${loss0.toFixed(4)})`,
    );
    assert.ok(
      accEnd >= cfg.minAcc,
      `${cfg.dataset}: expected final accuracy (${accEnd.toFixed(3)}) >= ${cfg.minAcc}`,
    );

    // Seek invariance: 0 -> end -> mid -> 0 -> end
    const mid = Math.floor(lastFrame / 2);
    const midStateA = nn1.getNetworkStateAtFrame(mid);
    const midGridA = nn1.getHeatmapGridAtFrame(mid);
    nn1.getNetworkStateAtFrame(0);
    nn1.getNetworkStateAtFrame(lastFrame);
    const midStateB = nn1.getNetworkStateAtFrame(mid);
    const midGridB = nn1.getHeatmapGridAtFrame(mid);
    assert.deepEqual(midStateA, midStateB);
    assert.deepEqual(midGridA.values, midGridB.values);
    assert.ok(midGridA.maxAlpha <= MAX_HEATMAP_ALPHA);

    // Bounds & entity positions
    const sub = nn1.getAuditSubBounds(lastFrame);
    assert.deepEqual(sub.map((s) => s.id), ['heatmap', 'topology', 'loss-curve']);
    const pFirst = nn1.getEntityWorldPosition('L0_0', 0);
    const pIdx0 = nn1.getEntityWorldPosition(0, 0);
    assert.deepEqual(pFirst, pIdx0);

    // SFX binding
    const graph = { sfxEvents: [] };
    const sfxRes = nn1.bindSfx(graph, { minIntervalSec: 0 });
    assert.ok(sfxRes.boundCount >= 2);
    for (const ev of graph.sfxEvents) {
      assert.ok(isPentatonicPitchRatio(ev.pitch));
    }
  }

  // Default-config smoke check across all 4 datasets (including default spiral)
  for (const ds of NN_DATASETS) {
    const defViz = new NeuralNetViz({ dataset: ds, seed: 1337 });
    const l0 = defViz.getLossAtFrame(0);
    const lEnd = defViz.getLossAtFrame(defViz.trace.frameCount - 1);
    assert.ok(lEnd < l0, `Default config ${ds}: expected final loss (${lEnd}) < initial (${l0})`);
  }

  // Test SGD optimizer + sigmoid activation explicitly
  const sgdSigmoid = new NeuralNetViz({
    dataset: 'linear',
    layers: [2, 4, 1],
    activation: 'sigmoid',
    optimizer: 'sgd',
    learningRate: 0.25,
    momentum: 0.9,
    durationInFrames: 120,
    seed: 88,
  });
  assert.ok(sgdSigmoid.getLossAtFrame(119) < sgdSigmoid.getLossAtFrame(0));

  // Enforce heatmap alpha <= 0.38 even when user passes a higher heatmapAlpha
  const clampedAlphaViz = new NeuralNetViz({
    dataset: 'xor',
    heatmapAlpha: 0.95,
    durationInFrames: 40,
    title: 'Ma\u0323ng n\u01a1-ron'.normalize('NFD'),
    seed: 19,
  });
  assert.equal(clampedAlphaViz.heatmapAlpha, MAX_HEATMAP_ALPHA);
  assert.equal(clampedAlphaViz.title, 'Ma\u0323ng n\u01a1-ron'.normalize('NFC'));

  const mock = createMockCanvasContext();
  clampedAlphaViz.draw(mock.ctx, clampedAlphaViz.trace.durationSec);
  const heatmapCells = mock.alphasDuringFillRect.filter((r) => r.fillStyle !== PALETTE.bg);
  assert.ok(heatmapCells.length > 0, 'Expected heatmap cell fillRect draws');
  for (const rect of heatmapCells) {
    assert.ok(
      rect.alpha <= MAX_HEATMAP_ALPHA + 1e-9,
      `Heatmap fillRect alpha ${rect.alpha} exceeded MAX_HEATMAP_ALPHA (${MAX_HEATMAP_ALPHA})`,
    );
  }
  assert.equal(mock.fontsUsed.some((f) => /georgia/i.test(f)), false);
});

test('NeuralNetViz throws loudly on invalid dataset, activation, optimizer, layers, or hyperparameters', () => {
  assert.throws(() => new NeuralNetViz(null), TypeError);
  assert.throws(() => new NeuralNetViz({ dataset: 123 }), TypeError);
  assert.throws(() => new NeuralNetViz({ dataset: 'imagenet' }), RangeError);
  assert.throws(() => new NeuralNetViz({ activation: 'gelu_unknown' }), RangeError);
  assert.throws(() => new NeuralNetViz({ optimizer: 'rmsprop' }), RangeError);
  assert.throws(() => new NeuralNetViz({ layers: '2-4-1' }), TypeError);
  assert.throws(() => new NeuralNetViz({ layers: [2] }), RangeError);
  assert.throws(() => new NeuralNetViz({ layers: [2, 0, 1] }), RangeError);
  assert.throws(() => new NeuralNetViz({ layers: [2, 17, 1] }), RangeError);
  assert.throws(() => new NeuralNetViz({ layers: [3, 4, 1] }), RangeError);
  assert.throws(() => new NeuralNetViz({ layers: [2, 4, 2] }), RangeError);
  assert.throws(() => new NeuralNetViz({ durationInFrames: 1 }), RangeError);
  assert.throws(() => new NeuralNetViz({ learningRate: 0 }), RangeError);
  assert.throws(() => new NeuralNetViz({ momentum: 1.0 }), RangeError);
  assert.throws(() => new NeuralNetViz({ heatmapAlpha: -0.1 }), RangeError);
  assert.throws(() => new NeuralNetViz({ gridRes: 4 }), RangeError);

  const viz = new NeuralNetViz({ dataset: 'linear', durationInFrames: 10 });
  assert.throws(() => viz.getLossAtFrame(Number.NaN), RangeError);
  assert.throws(() => viz.getEntityWorldPosition(999, 0), RangeError);
  assert.throws(() => viz.getEntityWorldPosition('L99_0', 0), RangeError);
  assert.throws(() => viz.bindSfx({}), TypeError);
});

test('Regression: skewed value rank pitch mapping, frame-event alignment, DFS consistency, weights validation, spatial pan, opacity isolation, OfflineMixer & ShutterMotionBlur', async () => {
  // 1. Skewed sort values [1000, 3, 1, 4, 2] must map distinct ordinal ranks (not collapse 1..4 to rank 0)
  const skewed = new AlgoTrace({
    algorithm: 'quicksort',
    values: [1000, 3, 1, 4, 2],
    framesPerStep: 4,
    seed: 11,
  });
  const pitchSteps = new Set(skewed.trace.events.map((e) => e.pitchStep).filter((p) => p !== undefined));
  assert.ok(pitchSteps.size >= 4, `Expected >= 4 distinct ordinal pitchSteps on skewed array, got ${pitchSteps.size}`);

  // 2. Frame-schedule alignment: every SimEvent frame corresponds to its exact stepIndex, and final step holds >= framesPerStep frames
  for (const ev of skewed.trace.events) {
    const stepAtEvFrame = skewed.getStepAtFrame(ev.frame);
    assert.equal(stepAtEvFrame.stepIndex, ev.step, `Event step ${ev.step} fired at frame ${ev.frame} which renders step ${stepAtEvFrame.stepIndex}`);
  }
  const lastIdx = skewed.trace.frameCount - 1;
  assert.equal(skewed.getStepAtFrame(lastIdx).type, 'sorted');
  assert.equal(skewed.getStepAtFrame(lastIdx - 1).type, 'sorted');

  // 3. DFS edge-weight & parent-path consistency when multiple paths reach goal with different weights
  const dfsNodes = [
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 100, y: -50 },
    { id: 'C', x: 200, y: -50 },
    { id: 'D', x: 300, y: 0 },
  ];
  const dfsEdges = [
    { from: 'A', to: 'D', weight: 1 },
    { from: 'A', to: 'B', weight: 2 },
    { from: 'B', to: 'C', weight: 2 },
    { from: 'C', to: 'D', weight: 2 },
  ];
  const dfsTrace = new AlgoTrace({ algorithm: 'dfs', nodes: dfsNodes, edges: dfsEdges, start: 'A', goal: 'D' });
  for (let f = 0; f < dfsTrace.trace.frameCount; f++) {
    const st = dfsTrace.getStepAtFrame(f);
    if (st.type === 'relax' && st.relaxedEdge) {
      assert.ok(st.relaxedEdge.newCost < st.relaxedEdge.oldCost, 'DFS relax telemetry must satisfy newCost < oldCost');
    }
  }
  const dfsEnd = dfsTrace.getStepAtFrame(dfsTrace.trace.frameCount - 1);
  assert.deepEqual(dfsEnd.pathIds, ['A', 'B', 'C', 'D']);
  assert.equal(dfsEnd.gCost[3], 6);

  // 4. Grid weights validation throws loudly
  assert.throws(() => new AlgoTrace({ algorithm: 'dijkstra', cols: 3, rows: 3, weights: 'bad' }), TypeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'dijkstra', cols: 3, rows: 3, weights: [1, 1] }), RangeError);
  assert.throws(() => new AlgoTrace({ algorithm: 'dijkstra', cols: 3, rows: 3, weights: [1, -2, 1, 1, 1, 1, 1, 1, 1] }), RangeError);

  // 5. Spatial panning works via AudioEventGraph { sfxEvents: [] } when node is positioned off-center
  const leftAlgo = new AlgoTrace({ algorithm: 'quicksort', values: [4, 2, 3, 1], x: -600 });
  const rightAlgo = new AlgoTrace({ algorithm: 'quicksort', values: [4, 2, 3, 1], x: 600 });
  const leftGraph = { sfxEvents: [] };
  const rightGraph = { sfxEvents: [] };
  leftAlgo.bindSfx(leftGraph, { minIntervalSec: 0 });
  rightAlgo.bindSfx(rightGraph, { minIntervalSec: 0 });
  assert.ok(leftGraph.sfxEvents.length > 0 && rightGraph.sfxEvents.length > 0);
  const meanLeftPan = leftGraph.sfxEvents.reduce((s, e) => s + e.pan, 0) / leftGraph.sfxEvents.length;
  const meanRightPan = rightGraph.sfxEvents.reduce((s, e) => s + e.pan, 0) / rightGraph.sfxEvents.length;
  assert.ok(meanLeftPan < -0.2, `Expected negative pan for left-shifted AlgoTrace, got ${meanLeftPan}`);
  assert.ok(meanRightPan > 0.2, `Expected positive pan for right-shifted AlgoTrace, got ${meanRightPan}`);

  // 6. NeuralNetViz preserves Node.opacity through Node.render() without clobbering globalAlpha to 1
  const nnFaded = new NeuralNetViz({ dataset: 'xor', durationInFrames: 20, heatmapAlpha: 0.35, opacity: 0.25, seed: 7 });
  const mockFaded = createMockCanvasContext();
  nnFaded.render(mockFaded.ctx, 0.2, null);
  const nonBgRects = mockFaded.alphasDuringFillRect.filter((r) => r.fillStyle !== PALETTE.bg && r.fillStyle !== PALETTE.bgElevated);
  assert.ok(nonBgRects.length > 0);
  for (const r of nonBgRects) {
    assert.ok(r.alpha <= 0.25 * MAX_HEATMAP_ALPHA + 1e-6, `Expected faded heatmap alpha <= ${0.25 * MAX_HEATMAP_ALPHA}, got ${r.alpha}`);
  }

  // 7. OfflineMixer end-to-end deterministic PCM mix with AlgoTrace & NeuralNetViz on Timeline
  const buildAndMix = async () => {
    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 1.5 });
    tl.registerRoot(stage.root);
    const a = new AlgoTrace({ algorithm: 'heapsort', values: [6, 1, 5, 2, 4, 3], x: -320, seed: 88 });
    const n = new NeuralNetViz({ dataset: 'linear', durationInFrames: 45, x: 320, seed: 88 });
    stage.add(a, n);
    a.bindSfx(tl);
    n.bindSfx(tl);
    tl.bake();
    const mixer = new OfflineMixer({ fps: 60, duration: 1.5, sampleRate: 48000 });
    return mixer.mix(tl.toAudioEventGraph());
  };
  const mix1 = await buildAndMix();
  const mix2 = await buildAndMix();
  assert.equal(mix1.left.length, mix2.left.length);
  let peak = 0;
  for (let i = 0; i < mix1.left.length; i++) {
    assert.equal(mix1.left[i], mix2.left[i]);
    assert.equal(mix1.right[i], mix2.right[i]);
    peak = Math.max(peak, Math.abs(mix1.left[i]), Math.abs(mix1.right[i]));
  }
  assert.ok(peak > 0.01, `Expected non-silent OfflineMixer PCM output, got peak ${peak}`);

  // 8. ShutterMotionBlur wrapping AlgoTrace and NeuralNetViz preserves trace & renders sub-frames cleanly
  const stageBlur = new Stage({ radialGlow: 0, vignette: 0, filmGrain: 0 });
  const tlBlur = new Timeline({ fps: 60, duration: 1 });
  tlBlur.registerRoot(stageBlur.root);
  const blurAlgo = new AlgoTrace({ algorithm: 'mergesort', values: [4, 2, 1, 3], framesPerStep: 4, seed: 5 });
  const blurNN = new NeuralNetViz({ dataset: 'xor', durationInFrames: 20, seed: 5 });
  const blurGroup = new ShutterMotionBlur({ samples: 3, timeline: tlBlur });
  blurGroup.add(blurAlgo, blurNN);
  stageBlur.add(blurGroup);
  tlBlur.bake();
  tlBlur.evaluateFrame(5);
  const blurMock = createMockCanvasContext();
  stageBlur.renderFrame(blurMock.ctx, 5 / 60, { frame: 5 });
  assert.ok(blurMock.calls.includes('roundRect'));
  assert.ok(blurMock.calls.includes('fillRect'));
  assert.ok(blurAlgo.trace);
  assert.ok(blurNN.trace);
});

test('W5-M2 QA fixes: AlgoTrace & NeuralNetViz font filtering, duration sync, TypedArray heapify, epochsPerFrame alias, topology layout & WCAG contrast', () => {
  const excludedSerif = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);

  // 1. AlgoTrace: fontFamily strips excluded serif font, NFC title updates, bake(overrideFrames) updates durationInFrames
  const algo = new AlgoTrace({
    algorithm: 'quicksort',
    values: [5, 2, 8, 1, 4],
    framesPerStep: 4,
    fontFamily: excludedSerif,
    title: 'Sa\u0306\u0301p xe\u0302\u0301p',
    seed: 11,
  });
  assert.equal(algo.fontFamily.includes(excludedSerif), false);
  assert.equal(algo.fontFamily, TYPOGRAPHY.mono);
  assert.equal(algo.title, 'Sa\u0306\u0301p xe\u0302\u0301p'.normalize('NFC'));
  algo.title = 'Ti\u0065\u0302u \u0111\u0065\u0302\u0300';
  assert.equal(algo.title, 'Ti\u0065\u0302u \u0111\u0065\u0302\u0300'.normalize('NFC'));

  const initialDur = algo.durationInFrames;
  assert.ok(initialDur > 0);
  algo.bake(120);
  assert.equal(algo.durationInFrames, 120);
  assert.equal(algo.trace.durationInFrames, 120);

  // Verify draw() uses algo.fontFamily
  const algoMock = createMockCanvasContext();
  algo.draw(algoMock.ctx, 10 / 60);
  assert.ok(algoMock.fontsUsed.length > 0);
  assert.ok(algoMock.fontsUsed.every((f) => !f.includes(excludedSerif)));

  // 2. AlgoTrace binary-heap: TypedArray support in values + heapify ops + WCAG >= 4.5 index label contrast
  const heapAlgo = new AlgoTrace({
    algorithm: 'binary-heap',
    values: new Int32Array([9, 3, 7, 1]),
    operations: [
      { op: 'heapify', values: new Float64Array([10, 4, 8, 2, 6]) },
      { op: 'insert', value: 12 },
      { op: 'extract' },
    ],
    framesPerStep: 5,
    seed: 12,
  });
  assert.ok(heapAlgo._steps.length >= 3);
  const heapTextFills = [];
  const baseMock = createMockCanvasContext();
  const wrappedCtx = new Proxy(baseMock.ctx, {
    get(target, prop) {
      if (prop === 'fillText') {
        return (text, x, y) => {
          heapTextFills.push({ text: String(text), fillStyle: target.fillStyle, x, y });
          return target.fillText(text, x, y);
        };
      }
      return Reflect.get(target, prop);
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value);
    },
  });
  heapAlgo.draw(wrappedCtx, 0);
  assert.ok(heapTextFills.length > 0);
  for (const tf of heapTextFills) {
    if (typeof tf.fillStyle === 'string' && tf.fillStyle.startsWith('#')) {
      const crBg = computeContrastRatio(tf.fillStyle, '#060608');
      const crPanel = computeContrastRatio(tf.fillStyle, '#101014');
      assert.ok(crBg >= 4.5, `AlgoTrace label "${tf.text}" fill ${tf.fillStyle} CR=${crBg.toFixed(2)} vs #060608 < 4.5`);
      assert.ok(crPanel >= 4.5, `AlgoTrace label "${tf.text}" fill ${tf.fillStyle} CR=${crPanel.toFixed(2)} vs #101014 < 4.5`);
    }
  }

  // 3. AlgoTrace deferred bindSfx before timeline.to() and stage.add()
  const tlAlgo = new Timeline({ fps: 60, duration: 1 });
  const deferredAlgo = new AlgoTrace({
    algorithm: 'insertion',
    values: [5, 4, 3, 2, 1],
    framesPerStep: 3,
    x: -200,
    seed: 19,
  });
  const boundAlgo = deferredAlgo.bindSfx(tlAlgo, { minIntervalSec: 0 });
  assert.ok(boundAlgo.boundCount >= 2);
  const stageAlgo = new Stage({ grainOpacity: 0, camera: new Camera({ x: 0, y: 0 }) });
  stageAlgo.add(deferredAlgo);
  tlAlgo.registerRoot(stageAlgo.root);
  tlAlgo.to(deferredAlgo, { x: 900 }, { at: 0, duration: 0.75, ease: 'linear' });
  tlAlgo.bake();
  const algoCues = tlAlgo.toAudioEventGraph().sfxEvents;
  assert.ok(algoCues.length >= 2);
  const firstAlgoCue = algoCues[0];
  const lastAlgoCue = algoCues[algoCues.length - 1];
  assert.ok(
    lastAlgoCue.pan > firstAlgoCue.pan + 0.25 && lastAlgoCue.pan > 0,
    `Expected deferred pan to increase rightward from ${firstAlgoCue.pan} to ${lastAlgoCue.pan}`,
  );

  // 4. NeuralNetViz: epochsPerFrame alias + conflict throw + duration sync + font filtering
  assert.throws(
    () => new NeuralNetViz({ dataset: 'xor', stepsPerFrame: 2, epochsPerFrame: 5 }),
    RangeError,
  );
  const nnAlias = new NeuralNetViz({
    dataset: 'xor',
    epochsPerFrame: 6,
    durationInFrames: 24,
    fontFamily: excludedSerif,
    title: 'Ma\u0323ng no\u031b-ron',
    seed: 23,
  });
  assert.equal(nnAlias.stepsPerFrame, 6);
  assert.equal(nnAlias.epochsPerFrame, 6);
  assert.equal(nnAlias.fontFamily.includes(excludedSerif), false);
  assert.equal(nnAlias.fontFamily, TYPOGRAPHY.mono);
  assert.equal(nnAlias.title, 'Mạng nơ-ron');
  nnAlias.bake(48);
  assert.equal(nnAlias.durationInFrames, 48);
  assert.equal(nnAlias.trace.durationInFrames, 48);

  // 5. NeuralNetViz: compact height + dense hidden layer neuron layout clamping & panel label contrast >= 4.5
  const denseNN = new NeuralNetViz({
    dataset: 'spiral',
    layers: [2, 16, 1],
    width: 900,
    height: 250,
    durationInFrames: 20,
    seed: 29,
  });
  const drawnArcs = [];
  const nnTitleDraws = [];
  const nnMock = createMockCanvasContext();
  const nnCtx = new Proxy(nnMock.ctx, {
    get(target, prop) {
      if (prop === 'arc') {
        return (x, y, r, s, e) => {
          drawnArcs.push({ x, y, r });
          return target.arc(x, y, r, s, e);
        };
      }
      if (prop === 'fillText') {
        return (text, x, y) => {
          nnTitleDraws.push({ text: String(text), fillStyle: target.fillStyle, x, y });
          return target.fillText(text, x, y);
        };
      }
      return Reflect.get(target, prop);
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value);
    },
  });
  denseNN.draw(nnCtx, 10 / 60);
  const topoRect = denseNN._layout.topology;
  const neuronArcs = drawnArcs.filter((a) => a.x >= topoRect.x && a.x <= topoRect.x + topoRect.width);
  assert.equal(neuronArcs.length, 2 + 16 + 1);
  for (const a of neuronArcs) {
    assert.ok(a.r >= 2.5 && a.r <= 11, `Expected adaptive radius in [2.5, 11], got ${a.r}`);
    assert.ok(
      a.y - a.r >= topoRect.y + 20,
      `Neuron circle overflows top title band: y=${a.y}, r=${a.r}, topoY=${topoRect.y}`,
    );
    assert.ok(
      a.y + a.r <= topoRect.y + topoRect.height - 6,
      `Neuron circle overflows bottom panel edge: y=${a.y}, r=${a.r}, bottom=${topoRect.y + topoRect.height}`,
    );
  }
  const panelTitles = nnTitleDraws.filter((d) => (
    d.text === 'Biên quyết định 2D'
    || d.text.startsWith('Kiến trúc ')
    || d.text === 'Hàm mất mát (BCE Loss)'
  ));
  assert.equal(panelTitles.length, 3);
  for (const pt of panelTitles) {
    // Worse-case heatmap cell composited over #060608 at alpha=0.38 with #EAB308 (~#5D4808 -> luminance ~0.075 -> contrast with #F5F5F7 > 9)
    const cr = computeContrastRatio(pt.fillStyle, '#5d4808');
    assert.ok(cr >= 4.5, `Panel title "${pt.text}" fill ${pt.fillStyle} CR=${cr.toFixed(2)} < 4.5 over 0.38 heatmap`);
  }

  // 6. NeuralNetViz deferred bindSfx before timeline.to() and stage.add()
  const tlNN = new Timeline({ fps: 60, duration: 1 });
  const deferredNN = new NeuralNetViz({
    dataset: 'xor',
    layers: [2, 3, 1],
    durationInFrames: 48,
    x: -400,
    seed: 31,
  });
  const boundNN = deferredNN.bindSfx(tlNN, { minIntervalSec: 0 });
  assert.ok(boundNN.boundCount >= 2);
  const stageNN = new Stage({ grainOpacity: 0, camera: new Camera({ x: 0, y: 0 }) });
  stageNN.add(deferredNN);
  tlNN.registerRoot(stageNN.root);
  tlNN.to(deferredNN, { x: 800 }, { at: 0, duration: 0.8, ease: 'linear' });
  tlNN.bake();
  const nnCues = tlNN.toAudioEventGraph().sfxEvents;
  assert.ok(nnCues.length >= 2);
  assert.ok(
    nnCues[nnCues.length - 1].pan > nnCues[0].pan + 0.25 && nnCues[nnCues.length - 1].pan > 0,
    `Expected deferred pan on NeuralNetViz to increase rightward from ${nnCues[0].pan} to ${nnCues[nnCues.length - 1].pan}`,
  );
});

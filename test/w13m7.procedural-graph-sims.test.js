import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GRAPH_PORT_TYPES,
  GRAPH_SCHEMA_VERSION,
  GRAPH_LIMITS,
  isGraphTypeCompatible,
  validateProceduralGraphSpec,
  topologicalSortGraph,
  validateSubGraphAsset,
  instantiateSubGraph,
  ProceduralGraphEngine,
  createProceduralGraph,
  FLUID_CHECKPOINT_INTERVAL,
  FLUID_CHECKPOINT_BUDGET_BYTES,
  FLUID_DEFAULT_JACOBI_ITERS,
  FluidSim2D,
  createFluidSim2D,
  computePolygonSignedArea,
  computePolygonCentroid,
  isPolygonConvex,
  clipPolygonHalfPlane,
  triangulatePolygonEarClip,
  ClothMesh2D,
  createClothMesh2D,
  SoftBody2D,
  createSoftBody2D,
  VoronoiFracture2D,
  createVoronoiFracture2D,
  Timeline,
  FOLEY_PRESETS,
  resolveFoleyPreset,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function extractStaticSpecifiers(code) {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const re = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  const specs = [];
  let m;
  while ((m = re.exec(stripped)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

function makeRegularPolygon(sides, radius = 100, cx = 0, cy = 0, angleOffset = 0) {
  const pts = [];
  for (let i = 0; i < sides; i++) {
    const a = angleOffset + (Math.PI * 2 * i) / sides;
    pts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return pts;
}

function triangleArea(a, b, c) {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5;
}

// ============================================================================
// 1. Constitutional, Acyclicity & VisualAuditor Hygiene
// ============================================================================

test('W13-M7: src/core/procedural-graph.js is strictly acyclic and browser-safe', async () => {
  const pgPath = path.join(REPO_ROOT, 'src', 'core', 'procedural-graph.js');
  const code = await fs.readFile(pgPath, 'utf8');
  const specs = extractStaticSpecifiers(code);

  assert.equal(/\bimport\s*\(/.test(code), false, 'Forbidden dynamic import() in core/procedural-graph.js');
  for (const spec of specs) {
    assert.equal(spec.startsWith('node:'), false, `Forbidden node:* import: ${spec}`);
    assert.equal(/(?:^|\/)(?:primitives|sim|render|studio|audio|bridge|director|qa)(?:\/|$)/.test(spec), false, `Forbidden layer import in core/procedural-graph.js: ${spec}`);
    assert.ok(spec.startsWith('./'), `Expected sibling core import only, got: ${spec}`);
  }
});

test('W13-M7: all 3 new modules satisfy determinism, hygiene, and zero-legacy-font rules', async () => {
  const files = [
    'src/core/procedural-graph.js',
    'src/sim/fluid-sim-2d.js',
    'src/sim/cloth-soft-voronoi.js',
  ];
  for (const rel of files) {
    const code = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(code), false, `${rel}: forbidden Math.random`);
    assert.equal(/\bDate\.now\s*\(/.test(code), false, `${rel}: forbidden Date.now`);
    assert.equal(/\bperformance\.now\s*\(/.test(code), false, `${rel}: forbidden performance.now`);
    assert.equal(/\.localeCompare\s*\(/.test(code), false, `${rel}: forbidden localeCompare`);
    assert.equal(/\binnerHTML\b/.test(code), false, `${rel}: forbidden innerHTML`);
    assert.equal(/\bctx\.filter\b/.test(code), false, `${rel}: forbidden ctx.filter`);
    assert.equal(/georgia/i.test(code), false, `${rel}: forbidden font reference`);
    assert.equal(/https?:\/\//i.test(code), false, `${rel}: forbidden external URL`);
    assert.equal(/from\s+['"]node:/.test(code), false, `${rel}: forbidden node:* import`);
  }
});

test('W13-M7: visual-auditor.js keeps 15 exports, 0 static studio/render imports, and dynamic W13-M7 imports', async () => {
  const vaPath = path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js');
  const code = await fs.readFile(vaPath, 'utf8');
  const specs = extractStaticSpecifiers(code);

  for (const spec of specs) {
    assert.equal(/(?:^|\/)(?:studio|render)(?:\/|$)/.test(spec), false, `Forbidden static import in visual-auditor: ${spec}`);
  }
  assert.match(code, /import \* as ProceduralGraphMod from '\/src\/core\/procedural-graph\.js';/);
  assert.match(code, /import \* as FluidSim2DMod from '\/src\/sim\/fluid-sim-2d\.js';/);
  assert.match(code, /import \* as ClothSoftVoronoiMod from '\/src\/sim\/cloth-soft-voronoi\.js';/);

  const VA = await import('../src/qa/visual-auditor.js');
  assert.equal(Object.keys(VA).length, 15);
  assert.equal(typeof VA.default, 'object');
});

// ============================================================================
// 2. ProceduralGraphEngine — DAG, Typing, Memoization, Sub-Graphs & Security
// ============================================================================

test('W13-M7: ProceduralGraphEngine frozen constants and port compatibility', () => {
  assert.equal(GRAPH_SCHEMA_VERSION, 'fremion.graph/v1');
  assert.equal(Object.isFrozen(GRAPH_PORT_TYPES), true);
  assert.equal(Object.isFrozen(GRAPH_LIMITS), true);
  assert.deepEqual(Array.from(GRAPH_PORT_TYPES), [
    'number', 'boolean', 'string', 'vec2', 'vec3', 'color',
    'array', 'geometry', 'field', 'particles', 'mesh', 'any',
  ]);
  assert.deepEqual({ ...GRAPH_LIMITS }, {
    maxNodes: 256, maxEdges: 1024, maxPortsPerNode: 32, maxMemoEntries: 2048, maxDepth: 128,
  });

  assert.equal(isGraphTypeCompatible('number', 'number'), true);
  assert.equal(isGraphTypeCompatible('geometry', 'any'), true);
  assert.equal(isGraphTypeCompatible('any', 'mesh'), true);
  assert.equal(isGraphTypeCompatible('number', 'vec3'), false);
  assert.throws(() => isGraphTypeCompatible('bogus', 'number'), RangeError);
  assert.throws(() => isGraphTypeCompatible('number', 'bogus'), RangeError);
});

test('W13-M7: Kahn topological sort uses deterministic code-unit tie-breaking and rejects cycles', () => {
  // 'B' (66) < 'a' (97) < 'b' (98) under strict code-unit order (differs from localeCompare)
  const order = topologicalSortGraph({
    nodes: [
      { id: 'b', op: 'noop', outputs: { out: 'number' } },
      { id: 'a', op: 'noop', outputs: { out: 'number' } },
      { id: 'B', op: 'noop', outputs: { out: 'number' } },
      { id: 'sink', op: 'noop', inputs: { vals: { type: 'number', multiple: true } } },
    ],
    edges: [
      { id: 'e1', fromNode: 'b', fromPort: 'out', toNode: 'sink', toPort: 'vals' },
      { id: 'e2', fromNode: 'a', fromPort: 'out', toNode: 'sink', toPort: 'vals' },
      { id: 'e3', fromNode: 'B', fromPort: 'out', toNode: 'sink', toPort: 'vals' },
    ],
  });
  assert.deepEqual(Array.from(order), ['B', 'a', 'b', 'sink']);

  // Self-loop rejected
  assert.throws(() => topologicalSortGraph({
    nodes: [{ id: 'n1', op: 'id', inputs: { x: 'number' }, outputs: { x: 'number' } }],
    edges: [{ id: 'self', fromNode: 'n1', fromPort: 'x', toNode: 'n1', toPort: 'x' }],
  }), /Self-loop/);

  // 2-node cycle rejected with node names listed
  assert.throws(() => topologicalSortGraph({
    nodes: [
      { id: 'alpha', op: 'id', inputs: { x: 'number' }, outputs: { x: 'number' } },
      { id: 'beta', op: 'id', inputs: { x: 'number' }, outputs: { x: 'number' } },
    ],
    edges: [
      { id: 'e1', fromNode: 'alpha', fromPort: 'x', toNode: 'beta', toPort: 'x' },
      { id: 'e2', fromNode: 'beta', fromPort: 'x', toNode: 'alpha', toPort: 'x' },
    ],
  }), (err) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /Cycle detected/);
    assert.match(err.message, /alpha/);
    assert.match(err.message, /beta/);
    assert.deepEqual(Array.from(err.cycleNodes), ['alpha', 'beta']);
    return true;
  });

  // 3-node cycle with acyclic entry node attached (entry excluded from cycleNodes)
  assert.throws(() => topologicalSortGraph({
    nodes: [
      { id: 'entry', op: 'src', outputs: { x: 'number' } },
      { id: 'c1', op: 'id', inputs: { a: 'number', b: 'number' }, outputs: { x: 'number' } },
      { id: 'c2', op: 'id', inputs: { x: 'number' }, outputs: { x: 'number' } },
      { id: 'c3', op: 'id', inputs: { x: 'number' }, outputs: { x: 'number' } },
    ],
    edges: [
      { id: 'e0', fromNode: 'entry', fromPort: 'x', toNode: 'c1', toPort: 'a' },
      { id: 'e1', fromNode: 'c1', fromPort: 'x', toNode: 'c2', toPort: 'x' },
      { id: 'e2', fromNode: 'c2', fromPort: 'x', toNode: 'c3', toPort: 'x' },
      { id: 'e3', fromNode: 'c3', fromPort: 'x', toNode: 'c1', toPort: 'b' },
    ],
  }), (err) => {
    assert.deepEqual(Array.from(err.cycleNodes), ['c1', 'c2', 'c3']);
    return true;
  });
});

test('W13-M7: graph validation rejects mismatched port types, multi-edge non-array ports, and prototype pollution', () => {
  // Type mismatch
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [
      { id: 'a', op: 'src', outputs: { out: 'number' } },
      { id: 'b', op: 'dst', inputs: { in: 'vec3' } },
    ],
    edges: [{ id: 'e1', fromNode: 'a', fromPort: 'out', toNode: 'b', toPort: 'in' }],
  }), TypeError);

  // Multiple edges into non-array input port
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [
      { id: 'a', op: 'src', outputs: { out: 'number' } },
      { id: 'b', op: 'src', outputs: { out: 'number' } },
      { id: 'c', op: 'add', inputs: { x: 'number' } },
    ],
    edges: [
      { id: 'e1', fromNode: 'a', fromPort: 'out', toNode: 'c', toPort: 'x' },
      { id: 'e2', fromNode: 'b', fromPort: 'out', toNode: 'c', toPort: 'x' },
    ],
  }), /Multiple edges/);

  // Multiple edges into array port allowed
  assert.doesNotThrow(() => validateProceduralGraphSpec({
    nodes: [
      { id: 'a', op: 'src', outputs: { out: 'array' } },
      { id: 'b', op: 'src', outputs: { out: 'array' } },
      { id: 'c', op: 'merge', inputs: { items: 'array' } },
    ],
    edges: [
      { id: 'e1', fromNode: 'a', fromPort: 'out', toNode: 'c', toPort: 'items' },
      { id: 'e2', fromNode: 'b', fromPort: 'out', toNode: 'c', toPort: 'items' },
    ],
  }));

  // Prototype pollution: __proto__, constructor, prototype, Symbol, non-enumerable, duplicate NFC/NFD
  const protoObj = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: protoObj }],
  }), RangeError);

  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: { constructor: 1 } }],
  }), RangeError);

  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: { prototype: {} } }],
  }), RangeError);

  const symParams = { [Symbol('x')]: 1 };
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: symParams }],
  }), RangeError);

  const nonEnumParams = {};
  Object.defineProperty(nonEnumParams, 'hidden', { value: 42, enumerable: false });
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: nonEnumParams }],
  }), RangeError);

  const nfcKey = 'Đạo hàm'.normalize('NFC');
  const nfdKey = 'Đạo hàm'.normalize('NFD');
  assert.notEqual(nfcKey, nfdKey);
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: { [nfcKey]: 1, [nfdKey]: 2 } }],
  }), /Duplicate NFC/);

  // Non-plain object types rejected
  for (const bad of [new Date(), /abc/, new Map(), new Set(), new Float32Array(2), []]) {
    assert.throws(() => validateProceduralGraphSpec(bad), TypeError);
  }
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: { x: Number.NaN } }],
  }), RangeError);
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 'src', params: { x: Infinity } }],
  }), RangeError);
});

test('W13-M7: injected operator evaluation, selective memo invalidation, LRU eviction & toJSON determinism', () => {
  const counts = { staticSrc: 0, frameNode: 0, sideBranch: 0, combine: 0 };
  const engine = createProceduralGraph(
    {
      id: 'memo-demo',
      label: 'Đồ thị'.normalize('NFD'),
      seed: 42,
      fps: 60,
      nodes: [
        { id: 'static_src', op: 'const_num', params: { value: -0 + 10 } },
        { id: 'side_branch', op: 'side_num', params: { value: 7 } },
        { id: 'frame_node', op: 'frame_add' },
        { id: 'combine', op: 'sum2' },
      ],
      edges: [
        { id: 'e1', fromNode: 'static_src', fromPort: 'out', toNode: 'frame_node', toPort: 'a' },
        { id: 'e2', fromNode: 'frame_node', fromPort: 'out', toNode: 'combine', toPort: 'a' },
        { id: 'e3', fromNode: 'side_branch', fromPort: 'out', toNode: 'combine', toPort: 'b' },
      ],
    },
    {
      operators: {
        const_num: {
          outputs: { out: 'number' },
          eval: (_in, p) => {
            counts.staticSrc += 1;
            return { out: p.value };
          },
        },
        side_num: {
          outputs: { out: 'number' },
          eval: (_in, p) => {
            counts.sideBranch += 1;
            return { out: p.value };
          },
        },
        frame_add: {
          inputs: { a: 'number' },
          outputs: { out: 'number' },
          frameDependent: true,
          eval: (inp, _p, ctx) => {
            counts.frameNode += 1;
            return { out: inp.a + ctx.frame };
          },
        },
        sum2: {
          inputs: { a: 'number', b: 'number' },
          outputs: { out: 'number' },
          eval: (inp) => {
            counts.combine += 1;
            return { out: inp.a + inp.b };
          },
        },
      },
    },
  );

  const r0 = engine.evaluate(0);
  assert.equal(r0.outputs.combine.out, 17);
  assert.deepEqual(counts, { staticSrc: 1, frameNode: 1, sideBranch: 1, combine: 1 });

  // Frame 1: static upstream + side branch HIT cache; frame_node + downstream combine MISS
  const r1 = engine.evaluate(1);
  assert.equal(r1.outputs.combine.out, 18);
  assert.deepEqual(counts, { staticSrc: 1, frameNode: 2, sideBranch: 1, combine: 2 });

  // Seek back to frame 0: ALL 4 HIT cache!
  const r0Again = engine.evaluate(0);
  assert.equal(r0Again.outputs.combine.out, 17);
  assert.deepEqual(counts, { staticSrc: 1, frameNode: 2, sideBranch: 1, combine: 2 });
  assert.ok(r0Again.cacheStats.hits >= 6);

  // Explicit invalidateNode('frame_node') clears frame_node + combine, preserves static_src + side_branch
  const removed = engine.invalidateNode('frame_node');
  assert.ok(removed >= 2);
  engine.evaluate(0);
  assert.deepEqual(counts, { staticSrc: 1, frameNode: 3, sideBranch: 1, combine: 3 });

  // NFC normalization in toJSON
  assert.equal(engine.toJSON().label, 'Đồ thị'.normalize('NFC'));
  assert.equal(engine.getGraphHash().length, 16);

  // Bounded LRU eviction
  const lru = new ProceduralGraphEngine(
    { id: 'lru', nodes: [{ id: 'f', op: 'tick' }] },
    {
      maxMemoEntries: 2,
      operators: {
        tick: {
          outputs: { out: 'number' },
          frameDependent: true,
          eval: (_in, _p, ctx) => ({ out: ctx.frame }),
        },
      },
    },
  );
  lru.evaluate(0);
  lru.evaluate(1);
  lru.evaluate(2);
  const st = lru.getCacheStats();
  assert.equal(st.size, 2);
  assert.equal(st.evictions, 1);
  assert.equal(st.misses, 3);
  // Frame 2 is MRU -> hit; Frame 0 was evicted -> miss
  lru.evaluate(2);
  assert.equal(lru.getCacheStats().hits, 1);
  assert.throws(() => lru.evaluate(-1), RangeError);
  assert.throws(() => lru.evaluate(1.5), RangeError);
});

test('W13-M7: sub-graph asset validation, round-trip instantiation & recursion/depth guard', () => {
  const asset = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'scale_bias',
    inputs: [{ name: 'x', type: 'number', targetNode: 'mul', targetPort: 'a' }],
    outputs: [{ name: 'y', type: 'number', sourceNode: 'add', sourcePort: 'out' }],
    nodes: [
      { id: 'mul', op: 'mul_k', params: { k: 2 }, inputs: { a: 'number' }, outputs: { out: 'number' } },
      { id: 'add', op: 'add_b', params: { b: 5 }, inputs: { a: 'number' }, outputs: { out: 'number' } },
    ],
    edges: [{ id: 'e1', fromNode: 'mul', fromPort: 'out', toNode: 'add', toPort: 'a' }],
  };
  const valid = validateSubGraphAsset(asset);
  assert.equal(valid.id, 'scale_bias');

  // Recursion cycle rejected
  assert.throws(() => validateSubGraphAsset(asset, { activeAssetIds: new Set(['scale_bias']) }), /Recursive sub-graph/);
  // Depth limit rejected
  assert.throws(() => validateSubGraphAsset(asset, { depth: GRAPH_LIMITS.maxDepth }), RangeError);

  const inst = instantiateSubGraph(asset, {
    instanceId: 'sg0',
    paramOverrides: { add: { b: 100 } },
  });
  assert.equal(inst.nodes[0].id, 'sg0::mul');
  assert.equal(inst.nodes[1].params.b, 100);

  // Spliced instantiated nodes & edges validate cleanly back into parent graph!
  const parent = createProceduralGraph(
    {
      id: 'parent',
      nodes: [
        { id: 'src', op: 'src', params: { v: 3 }, outputs: { out: 'number' } },
        ...inst.nodes,
      ],
      edges: [
        { id: 'in_edge', fromNode: 'src', fromPort: 'out', toNode: inst.inputBindings[0].targetNode, toPort: inst.inputBindings[0].targetPort },
        ...inst.edges,
      ],
    },
    {
      operators: {
        src: { outputs: { out: 'number' }, eval: (_i, p) => ({ out: p.v }) },
        mul_k: { inputs: { a: 'number' }, outputs: { out: 'number' }, eval: (i, p) => ({ out: i.a * p.k }) },
        add_b: { inputs: { a: 'number' }, outputs: { out: 'number' }, eval: (i, p) => ({ out: i.a + p.b }) },
      },
    },
  );
  const res = parent.evaluate(0);
  assert.equal(res.outputs['sg0::add'].out, 106);
});

// ============================================================================
// 3. FluidSim2D — Budget, Jacobi Divergence Reduction, Stability & Seek Parity
// ============================================================================

test('W13-M7: FluidSim2D enforces exact 128 KB checkpoint budget and constants', () => {
  assert.equal(FLUID_CHECKPOINT_INTERVAL, 30);
  assert.equal(FLUID_CHECKPOINT_BUDGET_BYTES, 131072);
  assert.equal(FLUID_DEFAULT_JACOBI_ITERS, 20);

  // 104x104 = 129,792 bytes <= 131,072 bytes (valid)
  const maxSq = createFluidSim2D({ nx: 104, ny: 104 });
  assert.equal(maxSq.bytesPerCheckpoint, 129792);
  assert.ok(maxSq.bytesPerCheckpoint <= FLUID_CHECKPOINT_BUDGET_BYTES);

  // 105x105 = 132,300 bytes > 131,072 bytes (rejected loudly)
  assert.throws(() => createFluidSim2D({ nx: 105, ny: 105 }), RangeError);
  // 128x128 = 196,608 bytes > 131,072 bytes (rejected loudly)
  assert.throws(() => createFluidSim2D({ nx: 128, ny: 128 }), RangeError);
  // 128x64 = 98,304 bytes <= 131,072 bytes (valid non-square)
  const rect = createFluidSim2D({ nx: 128, ny: 64 });
  assert.equal(rect.bytesPerCheckpoint, 98304);
  // Invalid dimensions
  assert.throws(() => createFluidSim2D({ nx: 4, ny: 32 }), RangeError);
  assert.throws(() => createFluidSim2D({ nx: 64.5, ny: 64 }), RangeError);
});

test('W13-M7: FluidSim2D 20-iter Jacobi cuts divergence, stays finite, and passes chaos-seek invariance', () => {
  const baseOpts = {
    nx: 48,
    ny: 48,
    seed: 9001,
    vorticity: 2.2,
    emitters: [
      { id: 'jet', x: 0.25, y: 0.5, radius: 0.09, vx: 65, vy: 8, density: 1.8, swirl: 14, jitter: 6 },
    ],
    impulses: [
      { frame: 1, x: 0.5, y: 0.5, radius: 0.12, vx: 180, vy: -40, density: 3.0, swirl: 45 },
      { frame: 10, x: 0.7, y: 0.4, radius: 0.1, vx: -500, vy: 500, density: 10.0, swirl: 300 },
    ],
  };

  // Compare 1-iter vs 20-iter Jacobi divergence on same impulse
  const simLow = createFluidSim2D({ ...baseOpts, jacobiIters: 1, vorticity: 0 });
  const sim20 = createFluidSim2D({ ...baseOpts, jacobiIters: 20, vorticity: 0 });
  const divLow = simLow.measureDivergence(1);
  const div20 = sim20.measureDivergence(1);
  assert.ok(div20.rms < divLow.rms, `Expected 20-iter Jacobi RMS (${div20.rms}) < 1-iter RMS (${divLow.rms})`);
  assert.ok(div20.rms < divLow.rms * 0.5, `Expected strong divergence reduction (${div20.rms} vs ${divLow.rms})`);

  // Chaos-seek invariance: 0 -> 180 -> 30 -> 180 bit-identical
  const sim = new FluidSim2D(baseOpts);
  const h0 = sim.getStateHash(0);
  const s180a = sim.evaluateAtFrame(180);
  const cpStats = sim.getCheckpointStats();
  assert.deepEqual(Array.from(cpStats.frames), [0, 30, 60, 90, 120, 150, 180]);
  assert.ok(cpStats.bytesPerCheckpoint <= FLUID_CHECKPOINT_BUDGET_BYTES);

  const s30a = sim.evaluateAtFrame(30);
  const s180b = sim.evaluateAtFrame(180);
  assert.equal(s180a.hash, s180b.hash);
  assert.deepEqual(s180a.u, s180b.u);
  assert.deepEqual(s180a.v, s180b.v);
  assert.deepEqual(s180a.density, s180b.density);

  // Fresh sim stepping sequentially to 30 matches sought 30 bit-for-bit
  const fresh = createFluidSim2D(baseOpts);
  assert.equal(fresh.getStateHash(0), h0);
  const s30b = fresh.evaluateAtFrame(30);
  assert.equal(s30a.hash, s30b.hash);

  // Verify zero NaN / Infinity under extreme impulses
  for (let i = 0; i < s180a.u.length; i++) {
    assert.ok(Number.isFinite(s180a.u[i]), `Non-finite u at ${i}`);
    assert.ok(Number.isFinite(s180a.v[i]), `Non-finite v at ${i}`);
    assert.ok(Number.isFinite(s180a.density[i]), `Non-finite density at ${i}`);
  }

  // Sampling & pure-JS RGBA buffer determinism
  assert.ok(sim.sampleDensity(0.25, 0.5, 180) > 0);
  const vel = sim.sampleVelocity(0.5, 0.5, 180);
  assert.ok(Number.isFinite(vel.u) && Number.isFinite(vel.v));
  const rgbaA = sim.renderToRgbaBuffer(180, { width: 64, height: 64, accentColor: '#60A5FA', accentWeight: 0.35 });
  const rgbaB = sim.renderToRgbaBuffer(180, { width: 64, height: 64, accentColor: '#60A5FA', accentWeight: 0.35 });
  assert.equal(rgbaA.length, 64 * 64 * 4);
  assert.deepEqual(rgbaA, rgbaB);
});

// ============================================================================
// 4. ClothMesh2D, SoftBody2D & VoronoiFracture2D
// ============================================================================

test('W13-M7: ClothMesh2D pins remain 0.00 px, wind displaces, capsule blocks penetration, chaos-seek invariant', () => {
  const capsule = { type: 'capsule', x0: 40, y0: 165, x1: 140, y1: 165, radius: 22 };
  const cloth = createClothMesh2D({
    cols: 10,
    rows: 8,
    x: 0,
    y: 0,
    spacingX: 20,
    spacingY: 18,
    durationInFrames: 181,
    pinnedIndices: [0, 9],
    wind: { x: 180, y: 0, gustAmp: 60, gustFreq: 2.0, turbulence: 30 },
    colliders: [capsule],
    seed: 77,
  });

  const pin0Start = cloth.getVertex(0, 0);
  const pin9Start = cloth.getVertex(9, 0);
  const h180a = cloth.getStateHash(180);
  const s60 = cloth.evaluateAtFrame(60);
  const s180b = cloth.evaluateAtFrame(180);
  assert.equal(h180a, s180b.hash);
  assert.equal(cloth.getStateHash(60), s60.hash);

  // Check pinned vertices stay 0.00 px anchored across all sampled frames
  for (const f of [0, 30, 60, 120, 180]) {
    const p0 = cloth.getVertex(0, f);
    const p9 = cloth.getVertex(9, f);
    assert.equal(p0.x, pin0Start.x);
    assert.equal(p0.y, pin0Start.y);
    assert.equal(p9.x, pin9Start.x);
    assert.equal(p9.y, pin9Start.y);

    // No free vertex penetrates inside the capsule collider
    const snap = cloth.evaluateAtFrame(f);
    for (let i = 0; i < cloth.vertexCount; i++) {
      if (i === 0 || i === 9) continue;
      const vx = snap.positions[i * 2];
      const vy = snap.positions[i * 2 + 1];
      const abx = capsule.x1 - capsule.x0;
      const t = Math.max(0, Math.min(1, ((vx - capsule.x0) * abx) / (abx * abx)));
      const cx = capsule.x0 + abx * t;
      const cy = capsule.y0;
      const dist = Math.hypot(vx - cx, vy - cy);
      assert.ok(dist >= capsule.radius - 1e-3, `Vertex ${i} penetrated capsule at frame ${f}: dist=${dist}`);
    }
  }

  // Wind caused measurable positive X displacement compared to zero-wind control
  const clothNoWind = createClothMesh2D({
    cols: 10,
    rows: 8,
    x: 0,
    y: 0,
    spacingX: 20,
    spacingY: 18,
    durationInFrames: 61,
    pinnedIndices: [0, 9],
    wind: { x: 0, y: 0 },
    colliders: [capsule],
    seed: 77,
  });
  assert.ok(cloth.getVertex(74, 30).x > clothNoWind.getVertex(74, 30).x + 5);
  assert.ok(clothNoWind.getVertex(74, 15).y >= capsule.y0 - capsule.radius - 1e-2);

  // Bounds / invalid inputs rejected
  assert.throws(() => createClothMesh2D({ cols: 1 }), RangeError);
  assert.throws(() => createClothMesh2D({ cols: 40 }), RangeError);
  assert.throws(() => createClothMesh2D({ pinnedIndices: [999] }), RangeError);
});

test('W13-M7: SoftBody2D preserves area under drop impact, avoids inversion & is seek-invariant', () => {
  const sb = createSoftBody2D({
    vertexCount: 18,
    cx: 0,
    cy: -40,
    radius: 55,
    floorY: 160,
    gravity: 780,
    areaCompliance: 0.00001,
    edgeCompliance: 0.0002,
    durationInFrames: 181,
    seed: 55,
  });

  const restArea = sb.restArea;
  assert.ok(restArea > 0);
  let minRatio = Infinity;
  let maxRatio = -Infinity;
  for (let f = 0; f < sb.durationInFrames; f++) {
    const ratio = sb.getArea(f) / restArea;
    if (ratio < minRatio) minRatio = ratio;
    if (ratio > maxRatio) maxRatio = ratio;
    assert.ok(ratio > 0.85 && ratio < 1.15, `Area drift too large at frame ${f}: ratio=${ratio}`);
  }
  assert.ok(minRatio > 0.9);
  assert.ok(maxRatio < 1.1);

  // Chaos seek invariance
  const h180a = sb.getStateHash(180);
  const h45 = sb.getStateHash(45);
  assert.equal(sb.getStateHash(180), h180a);
  assert.equal(sb.getStateHash(45), h45);

  // Explicit floorY: null disables floor clamp
  const freeFall = new SoftBody2D({ vertexCount: 10, cx: 0, cy: 0, radius: 30, floorY: null, durationInFrames: 90 });
  const snapEnd = freeFall.evaluateAtFrame(89);
  assert.ok(snapEnd.positions[1] > 400);

  // Reject degenerate/tiny vertex ring
  assert.throws(() => createSoftBody2D({ vertexCount: 4 }), RangeError);
  assert.throws(() => createSoftBody2D({ vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 4, y: 0 }, { x: 5, y: 0 }] }), RangeError);
});

test('W13-M7: VoronoiFracture2D conserves exact area (< 1e-6), yields convex ear-clipped shards & deduped Foley cues', () => {
  // Multi-seed regular & rectangular convex polygons
  const cases = [
    { poly: [{ x: -160, y: -100 }, { x: 160, y: -100 }, { x: 160, y: 100 }, { x: -160, y: 100 }], siteCount: 14, seed: 101 },
    { poly: makeRegularPolygon(7, 140, 80, -30, 0.2), siteCount: 18, seed: 202 },
    { poly: makeRegularPolygon(5, 110, -200, 10, 0.5).reverse(), siteCount: 9, seed: 303 }, // CW input normalized to CCW
  ];

  for (const c of cases) {
    const vf = createVoronoiFracture2D({
      polygon: c.poly,
      siteCount: c.siteCount,
      fractureFrame: 20,
      floorY: 220,
      durationInFrames: 181,
      seed: c.seed,
    });
    const relErr = Math.abs(vf.shardAreaSum - vf.baseArea) / vf.baseArea;
    assert.ok(relErr < 1e-6, `Area conservation failed for seed ${c.seed}: relErr=${relErr}`);

    for (const shard of vf.shards) {
      assert.equal(shard.convex, true, `Shard ${shard.id} must be strictly convex`);
      assert.ok(isPolygonConvex(shard.localVertices, 1e-8));
      let triAreaSum = 0;
      for (const [i0, i1, i2] of shard.triangles) {
        const a = shard.localVertices[i0];
        const b = shard.localVertices[i1];
        const d = shard.localVertices[i2];
        const ta = triangleArea(a, b, d);
        assert.ok(ta > 1e-8, `Degenerate triangle in shard ${shard.id}`);
        triAreaSum += ta;
      }
      assert.ok(Math.abs(triAreaSum - shard.area) / shard.area < 1e-6);
    }

    // Pre-fracture frames locked at rest
    const pre0 = vf.evaluateAtFrame(0);
    const pre19 = vf.evaluateAtFrame(19);
    assert.equal(pre19.fractured, false);
    assert.deepEqual(pre0.shards[0].worldVertices, pre19.shards[0].worldVertices);

    // Post-fracture motion + angular rotation + chaos-seek invariance
    const post120a = vf.evaluateAtFrame(120);
    assert.equal(post120a.fractured, true);
    assert.notEqual(post120a.shards[0].angle, 0);
    const post40 = vf.evaluateAtFrame(40);
    const post120b = vf.evaluateAtFrame(120);
    assert.equal(post120a.hash, post120b.hash);
    assert.equal(vf.getStateHash(40), post40.hash);
  }

  // Explicit sites test + synced FOLEY_PRESETS cues & zero duplicate trigger on re-bind
  const vfExp = new VoronoiFracture2D({
    polygon: [{ x: 100, y: -60 }, { x: 300, y: -60 }, { x: 300, y: 60 }, { x: 100, y: 60 }],
    sites: [{ x: 140, y: 0 }, { x: 200, y: -20 }, { x: 260, y: 15 }, { x: 200, y: 35 }],
    fractureFrame: 10,
    floorY: 180,
    durationInFrames: 180,
    seed: 99,
  });
  const tl = new Timeline({ fps: 60, duration: 3 });
  const firstBind = vfExp.buildFractureAudioCues(tl, { fracturePreset: 'boom', bouncePreset: 'tick' });
  assert.ok(firstBind.added >= 2);
  assert.equal(firstBind.skipped, 0);
  for (const cue of firstBind.cues) {
    assert.ok(FOLEY_PRESETS.includes(resolveFoleyPreset(cue.preset)));
    assert.ok(cue.pan >= -0.85 && cue.pan <= 0.85);
    if (cue.kind === 'fracture') {
      assert.ok(cue.pan > 0, `Expected right-shifted fracture centroid to pan right, got ${cue.pan}`);
    }
  }
  const secondBind = vfExp.buildFractureAudioCues(tl, { fracturePreset: 'boom', bouncePreset: 'tick' });
  assert.equal(secondBind.added, 0);
  assert.equal(secondBind.skipped, firstBind.added);

  // Unknown Foley preset rejected loudly
  assert.throws(() => vfExp.buildFractureAudioCues(null, { fracturePreset: 'not_a_real_preset' }), RangeError);

  // Concave, degenerate, self-intersecting polygons & duplicate sites rejected loudly
  const concave = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 40, y: 30 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  assert.throws(() => createVoronoiFracture2D({ polygon: concave }), RangeError);

  const bowtie = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }];
  assert.throws(() => createVoronoiFracture2D({ polygon: bowtie }), RangeError);

  const collin = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }];
  assert.throws(() => createVoronoiFracture2D({ polygon: collin }), RangeError);

  assert.throws(() => createVoronoiFracture2D({
    polygon: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    sites: [{ x: 50, y: 50 }, { x: 50, y: 50 }],
  }), /Duplicate Voronoi site/);

  // Direct geometry helper sanity checks
  const clipped = clipPolygonHalfPlane(
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    5, 0, 1, 0,
  );
  assert.equal(computePolygonSignedArea(clipped), 50);
  assert.deepEqual(computePolygonCentroid(clipped), { x: 2.5, y: 5 });
  assert.equal(triangulatePolygonEarClip(concave).length, 3);
  assert.throws(() => clipPolygonHalfPlane([{ x: Number.NaN, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 10 }], 5, 0, 1, 0), RangeError);
});

// ============================================================================
// 5. Adversarial Regression Suite (Round-Trip, Isolation, Bounds, Edge Cases)
// ============================================================================

test('W13-M7: ProceduralGraphEngine toJSON round-trips cleanly and isolates memo cache from mutation', () => {
  const g = createProceduralGraph(
    {
      id: 'rt',
      label: 'Đồ thị kiểm thử',
      seed: 19,
      fps: 30,
      nodes: [
        { id: 'src', op: 'mk_buf', outputs: { out: 'array' } },
        { id: 'single_arr', op: 'take_single', inputs: { items: { type: 'array', multiple: false } }, outputs: { out: 'number' } },
      ],
      edges: [
        { id: 'e1', fromNode: 'src', fromPort: 'out', toNode: 'single_arr', toPort: 'items' },
      ],
    },
    {
      operators: {
        mk_buf: { outputs: { out: 'array' }, eval: () => ({ out: new Float32Array([7, 8, 9]) }) },
        take_single: {
          inputs: { items: { type: 'array', multiple: false } },
          outputs: { out: 'number' },
          frameDependent: true,
          eval: (inp, _p, ctx) => {
            const first = inp.items[0];
            inp.items[0] = 500 + ctx.frame;
            return { out: first };
          },
        },
      },
    },
  );
  const f0 = g.evaluate(0);
  const f1 = g.evaluate(1);
  assert.equal(f0.outputs.single_arr.out, 7);
  assert.equal(f1.outputs.single_arr.out, 7);
  f0.outputs.src.out[0] = 999;
  assert.equal(g.evaluate(0).outputs.src.out[0], 7);

  // Round-trip toJSON back into createProceduralGraph preserves hash & multiple:false
  const json = g.toJSON();
  assert.equal(Object.hasOwn(json, 'evalOrder'), false);
  const g2 = createProceduralGraph(json);
  assert.equal(g2.getGraphHash(), g.getGraphHash());
  assert.equal(json.nodes.find((n) => n.id === 'single_arr').inputs[0].multiple, false);
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [
      { id: 'a', op: 'mk_buf', outputs: { out: 'array' } },
      { id: 'b', op: 'mk_buf', outputs: { out: 'array' } },
      ...json.nodes.filter((n) => n.id === 'single_arr'),
    ],
    edges: [
      { id: 'e1', fromNode: 'a', fromPort: 'out', toNode: 'single_arr', toPort: 'items' },
      { id: 'e2', fromNode: 'b', fromPort: 'out', toNode: 'single_arr', toPort: 'items' },
    ],
  }), /Multiple edges/);

  // Empty engine toJSON round-trips with label
  assert.equal(new ProceduralGraphEngine().toJSON().label, 'empty');
});

test('W13-M7: ProceduralGraphEngine hashes Date/RegExp distinctly, handles cyclic Map keys, and validates strictly', () => {
  const g = createProceduralGraph(
    {
      id: 'hash_types',
      nodes: [
        { id: 'd', op: 'mk_date' },
        { id: 'dm', op: 'get_ms' },
        { id: 'r', op: 'mk_re' },
        { id: 'rs', op: 're_str' },
        { id: 'm', op: 'mk_cyc_map' },
      ],
      edges: [
        { id: 'e1', fromNode: 'd', fromPort: 'out', toNode: 'dm', toPort: 'd' },
        { id: 'e2', fromNode: 'r', fromPort: 'out', toNode: 'rs', toPort: 'r' },
      ],
    },
    {
      operators: {
        mk_date: { outputs: { out: 'any' }, frameDependent: true, eval: (_i, _p, ctx) => ({ out: new Date(1000 + ctx.frame * 5000) }) },
        get_ms: { inputs: { d: 'any' }, outputs: { out: 'number' }, eval: (i) => ({ out: i.d.getTime() }) },
        mk_re: { outputs: { out: 'any' }, frameDependent: true, eval: (_i, _p, ctx) => ({ out: ctx.frame === 0 ? /abc/ : /xyz/g }) },
        re_str: { inputs: { r: 'any' }, outputs: { out: 'string' }, eval: (i) => ({ out: i.r.toString() }) },
        mk_cyc_map: { outputs: { out: 'any' }, eval: () => { const m = new Map(); m.set(m, 1); return { out: m }; } },
      },
    },
  );
  const r0 = g.evaluate(0);
  const r1 = g.evaluate(1);
  assert.equal(r0.outputs.dm.out, 1000);
  assert.equal(r1.outputs.dm.out, 6000);
  assert.equal(r0.outputs.rs.out, '/abc/');
  assert.equal(r1.outputs.rs.out, '/xyz/g');
  assert.equal(r0.outputs.m.out.size, 1);

  // Strict string labels, mismatched port map name, contradictory optional/required, output default, strictOperators port check
  assert.throws(() => createProceduralGraph({ id: 'bad_lbl', label: 123, nodes: [] }), TypeError);
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a', op: 's', outputs: { foo: { name: 'bar', type: 'number' } } }] }), RangeError);
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a', op: 's', inputs: { x: { type: 'number', optional: true, required: true } } }] }), RangeError);
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a', op: 's', outputs: { out: { type: 'number', default: 1 } } }] }), RangeError);
  assert.throws(() => createProceduralGraph(
    { id: 'ovr', nodes: [{ id: 'a', op: 'num_op', inputs: { x: 'string' }, outputs: { out: 'number' } }] },
    { strictOperators: true, operators: { num_op: { inputs: { x: 'number' }, outputs: { out: 'number' }, eval: (i) => ({ out: i.x }) } } },
  ), TypeError);
  assert.throws(() => createProceduralGraph({ id: 'st', nodes: [{ id: 'a', op: 'missing' }] }, { strictOperators: true }), RangeError);

  // Sub-graph double-wired non-array input & non-boolean flags rejected; nested cycle detected
  assert.throws(() => validateSubGraphAsset({
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'dbl',
    inputs: [{ name: 'ext', type: 'number', targetNode: 'add', targetPort: 'a' }],
    nodes: [
      { id: 'src', op: 'c', outputs: { out: 'number' } },
      { id: 'add', op: 'id', inputs: { a: 'number' }, outputs: { out: 'number' } },
    ],
    edges: [{ id: 'e1', fromNode: 'src', fromPort: 'out', toNode: 'add', toPort: 'a' }],
  }), /already has an internal edge/);
  assert.throws(() => validateSubGraphAsset({
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'bad_bool',
    inputs: [{ name: 'x', type: 'number', targetNode: 'n', targetPort: 'a', multiple: 'yes' }],
    nodes: [{ id: 'n', op: 'id', inputs: { a: 'number' }, outputs: { out: 'number' } }],
  }), TypeError);
});

test('W13-M7: FluidSim2D respects maxCheckpoints=1/3 eviction, sparse emitters, and strict emitter id', () => {
  const cp1 = createFluidSim2D({ nx: 16, ny: 16, maxCheckpoints: 1, checkpointInterval: 30, maxFrame: 120 });
  cp1.evaluateAtFrame(90);
  assert.equal(cp1.getCheckpointStats().count, 1);
  assert.deepEqual(Array.from(cp1.getCheckpointStats().frames), [0]);

  const scrubOpts = {
    nx: 24,
    ny: 24,
    maxCheckpoints: 3,
    checkpointInterval: 30,
    maxFrame: 200,
    emitters: [{ id: 'e0', x: 0.3, y: 0.5, vx: 40, vy: 5, density: 1.5, swirl: 10, jitter: 5 }],
  };
  const s = createFluidSim2D(scrubOpts);
  const h150a = s.getStateHash(150);
  const h45a = s.getStateHash(45);
  const h150b = s.getStateHash(150);
  const h120a = s.getStateHash(120);
  const ref = createFluidSim2D(scrubOpts);
  assert.equal(h150a, h150b);
  assert.equal(h150a, ref.getStateHash(150));
  assert.equal(h45a, ref.getStateHash(45));
  assert.equal(h120a, ref.getStateHash(120));
  assert.equal(s.getCheckpointStats().count, 3);
  assert.equal(s.getCheckpointStats().frames.includes(0), true);

  const sparse = [];
  sparse.length = 2;
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, emitters: sparse }), TypeError);
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, emitters: [{ id: 999 }] }), TypeError);
});

test('W13-M7: VoronoiFracture2D, SoftBody2D & ClothMesh2D stress boundaries and cue isolation', () => {
  // High-aspect sliver (1000x2), 64 sites, and explicit near-collinear/co-circular sites
  const sliver = createVoronoiFracture2D({
    polygon: [{ x: -500, y: -1 }, { x: 500, y: -1 }, { x: 500, y: 1 }, { x: -500, y: 1 }],
    siteCount: 64,
    seed: 9,
  });
  assert.equal(sliver.shardCount, 64);
  assert.ok(Math.abs(sliver.shardAreaSum - sliver.baseArea) / sliver.baseArea < 1e-6);
  assert.ok(sliver.shards.every((sh) => sh.convex));

  const coCirc = Array.from({ length: 12 }, (_, i) => {
    const a = (Math.PI * 2 * i) / 12;
    return { x: Math.cos(a) * 50, y: Math.sin(a) * 50 };
  });
  const vfCirc = createVoronoiFracture2D({
    polygon: [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }],
    sites: coCirc,
  });
  assert.equal(vfCirc.shardCount, 12);
  assert.ok(Math.abs(vfCirc.shardAreaSum - vfCirc.baseArea) / vfCirc.baseArea < 1e-6);

  // Two distinct polygons sharing default seed & fractureFrame must NOT collide on cueKey
  const tl = new Timeline({ fps: 60, duration: 2 });
  const left = createVoronoiFracture2D({ polygon: [{ x: -200, y: -50 }, { x: -100, y: -50 }, { x: -100, y: 50 }, { x: -200, y: 50 }], floorY: null });
  const right = createVoronoiFracture2D({ polygon: [{ x: 100, y: -50 }, { x: 200, y: -50 }, { x: 200, y: 50 }, { x: 100, y: 50 }], floorY: null });
  const lRes = left.buildFractureAudioCues(tl);
  const rRes = right.buildFractureAudioCues(tl);
  assert.equal(lRes.added, 2);
  assert.equal(rRes.added, 2);
  assert.equal(left.buildFractureAudioCues(tl).skipped, 2);

  // addSfx sink supported; invalid non-null sink rejected loudly
  const addSfxEvents = [];
  const addSfxSink = { addSfx: (payload, t) => addSfxEvents.push({ payload, t }) };
  assert.equal(left.buildFractureAudioCues(addSfxSink).added, 2);
  assert.equal(addSfxEvents.length, 2);
  assert.throws(() => left.buildFractureAudioCues({ invalidSink: true }), TypeError);
  assert.throws(() => left.buildFractureAudioCues(42), TypeError);

  // SoftBody2D rejects self-intersecting ring
  assert.throws(() => createSoftBody2D({
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }, { x: 50, y: 20 }, { x: 50, y: 80 }],
    durationInFrames: 10,
  }), RangeError);

  // ClothMesh2D handles empty pins, degenerate zero-length capsule, and overlapping capsules
  const freeCloth = createClothMesh2D({
    cols: 6,
    rows: 6,
    x: 0,
    y: 0,
    spacingX: 20,
    spacingY: 20,
    pinnedIndices: [],
    floorY: 200,
    durationInFrames: 60,
    colliders: [
      { type: 'capsule', x0: 50, y0: 120, x1: 50, y1: 120, radius: 15 },
      { type: 'circle', x: 60, y: 120, radius: 15 },
    ],
  });
  const endSnap = freeCloth.evaluateAtFrame(59);
  assert.ok(endSnap.positions.every(Number.isFinite));
});

// ============================================================================
// 6. Hostile Line-by-Line QA Remediation Regression Suite (H1–H6, M1–M14, L1–L14)
// ============================================================================

test('W13-M7 QA H1/H2/L8: cloneEvalValue blocks __proto__, custom classes, TypedArray constructor hijack, getters & unhashables', () => {
  // H1: own enumerable __proto__ key returned from operator
  const gProto = createProceduralGraph(
    { id: 'h1', nodes: [{ id: 'n', op: 'mk_proto' }] },
    {
      operators: {
        mk_proto: {
          outputs: { out: 'any' },
          eval: () => ({ out: JSON.parse('{"__proto__":{"polluted":true},"x":1}') }),
        },
      },
    },
  );
  assert.throws(() => gProto.evaluate(0), RangeError);
  assert.equal(({}).polluted, undefined);

  // H2: custom class instance & Error rejected loudly
  class Box {
    constructor(v) { this.v = v; }
  }
  const gBox = createProceduralGraph(
    { id: 'h2_box', nodes: [{ id: 'n', op: 'mk_box' }] },
    { operators: { mk_box: { outputs: { out: 'any' }, eval: () => ({ out: new Box(42) }) } } },
  );
  assert.throws(() => gBox.evaluate(0), TypeError);

  const gErr = createProceduralGraph(
    { id: 'h2_err', nodes: [{ id: 'n', op: 'mk_err' }] },
    { operators: { mk_err: { outputs: { out: 'any' }, eval: () => ({ out: new Error('boom') }) } } },
  );
  assert.throws(() => gErr.evaluate(0), TypeError);

  // H2: TypedArray own constructor override is NEVER executed
  let ctorHijacked = 0;
  const gTa = createProceduralGraph(
    { id: 'h2_ta', nodes: [{ id: 'n', op: 'mk_ta' }] },
    {
      operators: {
        mk_ta: {
          outputs: { out: 'array' },
          eval: () => {
            const arr = new Float32Array([1, 2, 3]);
            Object.defineProperty(arr, 'constructor', {
              value: function Evil() {
                ctorHijacked += 1;
                throw new Error('Hijacked constructor executed');
              },
            });
            return { out: arr };
          },
        },
      },
    },
  );
  const taOut = gTa.evaluate(0).outputs.n.out;
  assert.equal(ctorHijacked, 0);
  assert.ok(taOut instanceof Float32Array);
  assert.deepEqual(Array.from(taOut), [1, 2, 3]);

  // H2: TypedArray subclass rejected
  class MyF32 extends Float32Array {}
  const gSub = createProceduralGraph(
    { id: 'h2_sub', nodes: [{ id: 'n', op: 'mk_sub' }] },
    { operators: { mk_sub: { outputs: { out: 'any' }, eval: () => ({ out: new MyF32([1, 2]) }) } } },
  );
  assert.throws(() => gSub.evaluate(0), TypeError);

  // L8: getter property rejected without invoking getter
  let getterCalls = 0;
  const gGet = createProceduralGraph(
    { id: 'l8', nodes: [{ id: 'n', op: 'mk_get' }] },
    {
      operators: {
        mk_get: {
          outputs: { out: 'any' },
          eval: () => {
            const o = {};
            Object.defineProperty(o, 'x', { enumerable: true, get() { getterCalls += 1; return 99; } });
            return { out: o };
          },
        },
      },
    },
  );
  assert.throws(() => gGet.evaluate(0), TypeError);
  assert.equal(getterCalls, 0);

  // H1/L8: rawOut wrapper itself rejects __proto__, Symbol keys, and getters without invoking them
  const gRawProto = createProceduralGraph(
    { id: 'h1_raw', nodes: [{ id: 'n', op: 'mk_raw_proto' }] },
    {
      operators: {
        mk_raw_proto: {
          outputs: { out: 'number' },
          eval: () => JSON.parse('{"__proto__":{"polluted":true},"out":1}'),
        },
      },
    },
  );
  assert.throws(() => gRawProto.evaluate(0), RangeError);
  assert.equal(({}).polluted, undefined);

  let rawGetterCalls = 0;
  const gRawGet = createProceduralGraph(
    { id: 'l8_raw', nodes: [{ id: 'n', op: 'mk_raw_get' }] },
    {
      operators: {
        mk_raw_get: {
          outputs: { out: 'number' },
          eval: () => {
            const o = {};
            Object.defineProperty(o, 'out', { enumerable: true, get() { rawGetterCalls += 1; return 7; } });
            return o;
          },
        },
      },
    },
  );
  assert.throws(() => gRawGet.evaluate(0), TypeError);
  assert.equal(rawGetterCalls, 0);

  let paramGetterCalls = 0;
  const paramWithGetter = {};
  Object.defineProperty(paramWithGetter, 'x', { enumerable: true, get() { paramGetterCalls += 1; return 1; } });
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a', op: 's', params: paramWithGetter }] }), TypeError);
  assert.equal(paramGetterCalls, 0);

  const gRawEmpty = createProceduralGraph(
    { id: 'h1_empty_out', nodes: [{ id: 'n', op: 'sink' }] },
    {
      operators: {
        sink: { eval: () => JSON.parse('{"__proto__":{"polluted":true}}') },
      },
    },
  );
  assert.throws(() => gRawEmpty.evaluate(0), RangeError);
  assert.equal(({}).polluted, undefined);

  // H2: DataView constructor hijack and SharedArrayBuffer / Buffer rejection
  const gDv = createProceduralGraph(
    { id: 'h2_dv', nodes: [{ id: 'n', op: 'mk_dv' }] },
    {
      operators: {
        mk_dv: {
          outputs: { out: 'any' },
          eval: () => {
            const ab = new ArrayBuffer(8);
            const dv = new DataView(ab, 2, 4);
            dv.setUint16(0, 0x1234, true);
            Object.defineProperty(dv, 'constructor', { value: () => { throw new Error('Hijacked DataView ctor'); } });
            return { out: dv };
          },
        },
      },
    },
  );
  assert.equal(gDv.evaluate(0).outputs.n.out.getUint16(0, true), 0x1234);
  if (typeof SharedArrayBuffer !== 'undefined') {
    const gSab = createProceduralGraph(
      { id: 'h2_sab', nodes: [{ id: 'n', op: 'mk_sab' }] },
      { operators: { mk_sab: { outputs: { out: 'any' }, eval: () => ({ out: new Uint8Array(new SharedArrayBuffer(4)) }) } } },
    );
    assert.throws(() => gSab.evaluate(0), TypeError);
  }
});

test('W13-M7 QA M1/M2/M3/L4/L5: sparse arrays, NFC keys, Map collisions, depth guard, delimiters, JSON safety & SCC cycleNodes', () => {
  // M1(a): sparse array holes preserved distinctly from [undefined]
  const sparse = new Array(2);
  sparse[0] = 1;
  const denseUndef = [1, undefined];
  const gSparse = createProceduralGraph(
    { id: 'm1_sparse', nodes: [{ id: 'n', op: 'mk' }] },
    {
      operators: {
        mk: {
          outputs: { out: 'array' },
          frameDependent: true,
          eval: (_i, _p, ctx) => ({ out: ctx.frame === 0 ? sparse : denseUndef }),
        },
      },
    },
  );
  const s0 = gSparse.evaluate(0);
  const s1 = gSparse.evaluate(1);
  assert.equal(Object.hasOwn(s0.outputs.n.out, 1), false);
  assert.equal(Object.hasOwn(s1.outputs.n.out, 1), true);
  assert.notEqual(s0.digests.n.out, s1.digests.n.out);

  // M1(b): NFC & NFD plain-object keys produce equal digest; duplicate NFC/NFD rejected in output
  const kNfc = 'Đạo'.normalize('NFC');
  const kNfd = 'Đạo'.normalize('NFD');
  const gNfc = createProceduralGraph(
    { id: 'm1_nfc', nodes: [{ id: 'n', op: 'mk' }] },
    {
      operators: {
        mk: {
          outputs: { out: 'any' },
          frameDependent: true,
          eval: (_i, _p, ctx) => {
            if (ctx.frame === 0) return { out: { [kNfc]: 1, z: 2 } };
            if (ctx.frame === 1) return { out: { z: 2, [kNfd]: 1 } };
            return { out: { [kNfc]: 1, [kNfd]: 2 } };
          },
        },
      },
    },
  );
  assert.equal(gNfc.evaluate(0).digests.n.out, gNfc.evaluate(1).digests.n.out);
  assert.throws(() => gNfc.evaluate(2), RangeError);

  // M1(c): functions & symbols rejected; Map order invariance
  const gFn = createProceduralGraph(
    { id: 'm1_fn', nodes: [{ id: 'n', op: 'mk' }] },
    { operators: { mk: { outputs: { out: 'any' }, eval: () => ({ out: () => 1 }) } } },
  );
  assert.throws(() => gFn.evaluate(0), TypeError);
  const gSym = createProceduralGraph(
    { id: 'm1_sym', nodes: [{ id: 'n', op: 'mk' }] },
    { operators: { mk: { outputs: { out: 'any' }, eval: () => ({ out: Symbol('s') }) } } },
  );
  assert.throws(() => gSym.evaluate(0), TypeError);
  const gMap = createProceduralGraph(
    { id: 'm1_map', nodes: [{ id: 'n', op: 'mk' }] },
    {
      operators: {
        mk: {
          outputs: { out: 'any' },
          frameDependent: true,
          eval: (_i, _p, ctx) => ({
            out: ctx.frame === 0 ? new Map([['a', 1], ['b', 2]]) : new Map([['b', 2], ['a', 1]]),
          }),
        },
      },
    },
  );
  assert.equal(gMap.evaluate(0).digests.n.out, gMap.evaluate(1).digests.n.out);

  // M1(c): Map entries with identical key digests remain order-invariant and distinguish differing values
  const gMapCol = createProceduralGraph(
    { id: 'm1_map_col', nodes: [{ id: 'n', op: 'mk' }] },
    {
      operators: {
        mk: {
          outputs: { out: 'any' },
          frameDependent: true,
          eval: (_i, _p, ctx) => {
            if (ctx.frame === 0) return { out: new Map([[{ a: 1 }, 1], [{ a: 1 }, 2]]) };
            if (ctx.frame === 1) return { out: new Map([[{ a: 1 }, 2], [{ a: 1 }, 1]]) };
            return { out: new Map([[{ a: 1 }, 1], [{ a: 1 }, 3]]) };
          },
        },
      },
    },
  );
  assert.equal(gMapCol.evaluate(0).digests.n.out, gMapCol.evaluate(1).digests.n.out);
  assert.notEqual(gMapCol.evaluate(0).digests.n.out, gMapCol.evaluate(2).digests.n.out);

  // M1(d): depth > maxDepth throws loudly
  let deep = 1;
  for (let i = 0; i <= GRAPH_LIMITS.maxDepth + 2; i++) deep = { next: deep };
  const gDeep = createProceduralGraph(
    { id: 'm1_deep', nodes: [{ id: 'n', op: 'mk' }] },
    { operators: { mk: { outputs: { out: 'any' }, eval: () => ({ out: deep }) } } },
  );
  assert.throws(() => gDeep.evaluate(0), RangeError);

  // M2: '::' rejected in instanceId and inner node/edge ids during instantiateSubGraph
  const assetBasic = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'sg_basic',
    nodes: [{ id: 'c', op: 'src', outputs: { out: 'number' } }],
    edges: [],
  };
  assert.throws(() => instantiateSubGraph(assetBasic, { instanceId: 'a::b' }), RangeError);
  const assetColonNode = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'sg_colon',
    nodes: [{ id: 'b::c', op: 'src', outputs: { out: 'number' } }],
    edges: [],
  };
  assert.throws(() => instantiateSubGraph(assetColonNode, { instanceId: 'a' }), RangeError);
  // M2: boundary ':' collision ('a:' + 'b' vs 'a' + ':b') rejected
  assert.throws(() => instantiateSubGraph(assetBasic, { instanceId: 'a:' }), RangeError);
  const assetLeadColon = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'sg_lead_colon',
    nodes: [{ id: ':c', op: 'src', outputs: { out: 'number' } }],
    edges: [],
  };
  assert.throws(() => instantiateSubGraph(assetLeadColon, { instanceId: 'a' }), RangeError);

  // M3: '\u0000' rejected in IDs
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a\u0000b', op: 'src' }] }), RangeError);
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a', op: 'src', outputs: { 'x\u0000y': 'number' } }] }), RangeError);

  // L4: sanitizeJsonDataValue rejects undefined object values & sparse arrays
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a', op: 's', params: { bad: undefined } }] }), TypeError);
  const sp = [];
  sp.length = 2;
  assert.throws(() => validateProceduralGraphSpec({ nodes: [{ id: 'a', op: 's', params: { arr: sp } }] }), RangeError);

  // L5: err.cycleNodes excludes acyclic downstream tail attached to a cycle
  assert.throws(() => topologicalSortGraph({
    nodes: [
      { id: 'c1', op: 'id', inputs: { a: 'number' }, outputs: { x: 'number' } },
      { id: 'c2', op: 'id', inputs: { a: 'number' }, outputs: { x: 'number' } },
      { id: 'tail', op: 'id', inputs: { a: 'number' }, outputs: { x: 'number' } },
    ],
    edges: [
      { id: 'e1', fromNode: 'c1', fromPort: 'x', toNode: 'c2', toPort: 'a' },
      { id: 'e2', fromNode: 'c2', fromPort: 'x', toNode: 'c1', toPort: 'a' },
      { id: 'e3', fromNode: 'c2', fromPort: 'x', toNode: 'tail', toPort: 'a' },
    ],
  }), (err) => {
    assert.deepEqual(Array.from(err.cycleNodes), ['c1', 'c2']);
    assert.equal(err.cycleNodes.includes('tail'), false);
    return true;
  });
});

test('W13-M7 QA M11/M12/M13/M14/L1/L3/L6/L7: strictOperators, context memo/isolation, activeAssetIds, overrides, types & seed', () => {
  // M11: strictOperators requires operator ports, exact/narrowed types, matching multiple, and re-validates on registerOperator
  const numOp = {
    inputs: { x: 'number', y: { type: 'number', optional: true } },
    outputs: { out: 'number' },
    eval: (i) => ({ out: i.x + (i.y ?? 0) }),
  };
  assert.throws(() => createProceduralGraph(
    { id: 'm11_miss', nodes: [{ id: 'a', op: 'op', inputs: {}, outputs: { out: 'number' } }] },
    { strictOperators: true, operators: { op: numOp } },
  ), /missing required input port/);
  assert.throws(() => createProceduralGraph(
    { id: 'm11_widen', nodes: [{ id: 'a', op: 'op', inputs: { x: 'any' }, outputs: { out: 'number' } }] },
    { strictOperators: true, operators: { op: numOp } },
  ), TypeError);
  assert.throws(() => createProceduralGraph(
    { id: 'm11_mul', nodes: [{ id: 'a', op: 'op', inputs: { x: { type: 'number', multiple: true } }, outputs: { out: 'number' } }] },
    { strictOperators: true, operators: { op: numOp } },
  ), RangeError);

  const strictEng = createProceduralGraph(
    { id: 'm11_reg', nodes: [{ id: 'a', op: 'op', inputs: { x: { type: 'number', default: 5 } }, outputs: { out: 'number' } }] },
    { strictOperators: true, operators: { op: numOp } },
  );
  assert.throws(() => strictEng.registerOperator('op', {
    inputs: { x: 'string' },
    outputs: { out: 'number' },
    eval: () => ({ out: 0 }),
  }), TypeError);
  // Transactional: previous operator remains intact
  assert.equal(strictEng.evaluate(0).outputs.a.out, 5);

  // M12: opts.context changes cache key and is cloned/frozen
  let evalCount = 0;
  const ctxInput = { bias: 10 };
  const ctxEng = createProceduralGraph(
    { id: 'm12', nodes: [{ id: 'a', op: 'biased' }] },
    {
      operators: {
        biased: {
          outputs: { out: 'number' },
          eval: (_i, _p, ctx) => {
            evalCount += 1;
            const b = ctx.context.bias;
            assert.equal(Object.isFrozen(ctx.context), true);
            assert.throws(() => { ctx.context.bias = 999; }, TypeError);
            return { out: b };
          },
        },
      },
    },
  );
  assert.equal(ctxEng.evaluate(0, { context: ctxInput }).outputs.a.out, 10);
  assert.equal(ctxInput.bias, 10);
  assert.equal(ctxEng.evaluate(0, { context: { bias: 10 } }).outputs.a.out, 10);
  assert.equal(evalCount, 1);
  assert.equal(ctxEng.evaluate(0, { context: { bias: 25 } }).outputs.a.out, 25);
  assert.equal(evalCount, 2);

  // M13: activeAssetIds non-Set throws TypeError; exposedInput multiple mismatch throws
  const sg = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'sg13',
    inputs: [{ name: 'x', type: 'number', multiple: true, targetNode: 'n', targetPort: 'a' }],
    nodes: [{ id: 'n', op: 'id', inputs: { a: 'number' }, outputs: { out: 'number' } }],
  };
  assert.throws(() => validateSubGraphAsset({ ...sg, inputs: [] }, { activeAssetIds: ['sg13'] }), TypeError);
  assert.throws(() => validateSubGraphAsset(sg), RangeError);

  // M14: duplicate trimmed/NFC keys in operators & paramOverrides, deep-merge, unbound required input, runtime output type
  const dupMap = new Map([['op', numOp], [' op ', numOp]]);
  assert.throws(() => createProceduralGraph({ id: 'm14_map', nodes: [] }, { operators: dupMap }), RangeError);
  assert.throws(() => createProceduralGraph({ id: 'm14_obj', nodes: [] }, { operators: { op: numOp, ' op ': numOp } }), RangeError);
  const sgMerge = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: 'sg_merge',
    nodes: [{ id: 'n', op: 'c', params: { nested: { a: 1, b: 2 }, keep: true }, outputs: { out: 'number' } }],
  };
  assert.throws(() => instantiateSubGraph(sgMerge, { instanceId: 'i0', paramOverrides: { n: { keep: false }, ' n ': { keep: true } } }), RangeError);
  const mergedInst = instantiateSubGraph(sgMerge, { instanceId: 'i0', paramOverrides: { n: { nested: { b: 99 } } } });
  assert.deepEqual(mergedInst.nodes[0].params, { nested: { a: 1, b: 99 }, keep: true });

  const unboundEng = createProceduralGraph(
    { id: 'm14_ub', nodes: [{ id: 'n', op: 'id', inputs: { x: 'number' }, outputs: { out: 'number' } }] },
    { operators: { id: { inputs: { x: 'number' }, outputs: { out: 'number' }, eval: (i) => ({ out: i.x }) } } },
  );
  assert.throws(() => unboundEng.evaluate(0), /Required input port/);

  const badOutEng = createProceduralGraph(
    { id: 'm14_out', nodes: [{ id: 'n', op: 'bad', outputs: { out: 'number' } }] },
    { operators: { bad: { outputs: { out: 'number' }, eval: () => ({ out: 'not-a-number' }) } } },
  );
  assert.throws(() => badOutEng.evaluate(0), TypeError);

  // L1: non-integer / negative seeds rejected
  assert.throws(() => validateProceduralGraphSpec({ id: 's1', seed: 1.5, nodes: [] }), RangeError);
  assert.throws(() => validateProceduralGraphSpec({ id: 's2', seed: -1, nodes: [] }), RangeError);
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, seed: 2.5 }), RangeError);
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, seed: -5 }), RangeError);
  assert.throws(() => createSoftBody2D({ seed: 3.14, durationInFrames: 5 }), RangeError);
  assert.throws(() => createClothMesh2D({ seed: -1, durationInFrames: 5 }), RangeError);
  assert.throws(() => createVoronoiFracture2D({
    polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    seed: 1.25,
  }), RangeError);

  // L3: default value type-checked; output.optional preserved in toJSON()
  assert.throws(() => validateProceduralGraphSpec({
    nodes: [{ id: 'a', op: 's', inputs: { x: { type: 'number', default: 'oops' } } }],
  }), TypeError);
  const optEng = createProceduralGraph(
    { id: 'l3', nodes: [{ id: 'a', op: 'opt_op', outputs: { out: { type: 'number', optional: true } } }] },
    { operators: { opt_op: { outputs: { out: { type: 'number', optional: true } }, eval: () => ({}) } } },
  );
  assert.equal(optEng.toJSON().nodes[0].outputs[0].optional, true);
  assert.equal(optEng.evaluate(0).outputs.a.out, undefined);

  // L6: disabled node skips eval() and passes through compatible input
  let disabledCalls = 0;
  const disEng = createProceduralGraph(
    {
      id: 'l6',
      nodes: [
        { id: 'src', op: 'src', outputs: { x: 'number' } },
        { id: 'mid', op: 'dbl', enabled: false, inputs: { x: 'number' }, outputs: { x: 'number', unmatched: 'string' } },
      ],
      edges: [{ id: 'e1', fromNode: 'src', fromPort: 'x', toNode: 'mid', toPort: 'x' }],
    },
    {
      operators: {
        src: { outputs: { x: 'number' }, eval: () => ({ x: 7 }) },
        dbl: { inputs: { x: 'number' }, outputs: { x: 'number', unmatched: 'string' }, eval: (i) => { disabledCalls += 1; return { x: i.x * 2, unmatched: 'hi' }; } },
      },
    },
  );
  const disRes = disEng.evaluate(0);
  assert.equal(disabledCalls, 0);
  assert.equal(disRes.outputs.mid.x, 7);
  assert.equal(disRes.outputs.mid.unmatched, null);

  // L6: disabled node does not forward multi-edge array into single non-array typed output port
  const disMultiEng = createProceduralGraph(
    {
      id: 'l6_multi',
      nodes: [
        { id: 's1', op: 'src', outputs: { x: 'number' } },
        { id: 's2', op: 'src', outputs: { x: 'number' } },
        { id: 'mid', op: 'sum', enabled: false, inputs: { x: { type: 'number', multiple: true } }, outputs: { x: 'number' } },
      ],
      edges: [
        { id: 'e1', fromNode: 's1', fromPort: 'x', toNode: 'mid', toPort: 'x' },
        { id: 'e2', fromNode: 's2', fromPort: 'x', toNode: 'mid', toPort: 'x' },
      ],
    },
    {
      operators: {
        src: { outputs: { x: 'number' }, eval: () => ({ x: 1 }) },
        sum: { inputs: { x: { type: 'number', multiple: true } }, outputs: { x: 'number' }, eval: (i) => ({ x: i.x.length }) },
      },
    },
  );
  assert.equal(disMultiEng.evaluate(0).outputs.mid.x, null);

  // L7/L10: opts: null accepted uniformly, while null on numeric/array fields throws loudly
  assert.throws(() => instantiateSubGraph(sgMerge, null), TypeError);
  assert.throws(() => createProceduralGraph({ id: 'n_memo', nodes: [] }, { maxMemoEntries: null }), RangeError);
  assert.throws(() => validateSubGraphAsset(sgMerge, { depth: null }), RangeError);
  assert.throws(() => instantiateSubGraph(sgMerge, { instanceId: 'k', depth: null }), RangeError);
  assert.throws(() => createProceduralGraph({ id: 'n_edges', nodes: [], edges: null }), TypeError);
  assert.doesNotThrow(() => validateProceduralGraphSpec({ nodes: [] }, null));
  assert.doesNotThrow(() => createProceduralGraph({ id: 'n7', nodes: [] }, null).evaluate(0, null));
  assert.doesNotThrow(() => createFluidSim2D(null));
  const fNull = createFluidSim2D({ nx: 16, ny: 16 });
  assert.doesNotThrow(() => fNull.evaluateAtFrame(0, null));
  assert.doesNotThrow(() => fNull.renderToRgbaBuffer(0, null));
  assert.doesNotThrow(() => createClothMesh2D(null));
  assert.doesNotThrow(() => createSoftBody2D(null));
});

test('W13-M7 QA M8/L9/L10: FluidSim2D derived dt guard, pulsePeriod: 2 toggles & strict null/key rejection', () => {
  // M8: fps: 1 derives dt = 1 > 0.25 -> rejected loudly; fps: 4 or explicit dt succeeds
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, fps: 1 }), RangeError);
  assert.doesNotThrow(() => createFluidSim2D({ nx: 16, ny: 16, fps: 4 }));
  assert.doesNotThrow(() => createFluidSim2D({ nx: 16, ny: 16, fps: 1, dt: 0.1 }));

  // L9: pulsePeriod: 2 pulses ON (f=1, phase=0) then OFF (f=2, phase=0.5)
  const pulsed = createFluidSim2D({
    nx: 24,
    ny: 24,
    densityDissipation: 1.0,
    velocityDissipation: 1.0,
    vorticity: 0,
    emitters: [{ id: 'p', x: 0.5, y: 0.5, radius: 0.1, vx: 0, vy: 0, density: 4, startFrame: 1, pulsePeriod: 2 }],
  });
  const cont = createFluidSim2D({
    nx: 24,
    ny: 24,
    densityDissipation: 1.0,
    velocityDissipation: 1.0,
    vorticity: 0,
    emitters: [{ id: 'c', x: 0.5, y: 0.5, radius: 0.1, vx: 0, vy: 0, density: 4, startFrame: 1, pulsePeriod: 0 }],
  });
  assert.equal(pulsed.sampleDensity(0.5, 0.5, 1), cont.sampleDensity(0.5, 0.5, 1));
  assert.ok(pulsed.sampleDensity(0.5, 0.5, 2) < cont.sampleDensity(0.5, 0.5, 2) * 0.75);

  // L10: null on numeric fields & forbidden emitter.id rejected
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, emitters: [{ x: null }] }), RangeError);
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, impulses: [{ frame: null }] }), RangeError);
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16, emitters: [{ id: '__proto__' }] }), RangeError);
  assert.throws(() => createFluidSim2D({ nx: 16, ny: 16 }).renderToRgbaBuffer(0, { width: null }), RangeError);
});

test('W13-M7 QA H3/H4/H5/H6/M4/M5/M6/M7/M10/L10/L12/L13/L14: SoftBody2D, ClothMesh2D & VoronoiFracture2D remediation', () => {
  // H3: SoftBody2D pressureRatio: 0.1 in zero-gravity free space
  const sbLowP = createSoftBody2D({
    vertexCount: 16, cx: 0, cy: 0, radius: 50, gravity: 0, floorY: null, pressureRatio: 0.1, durationInFrames: 60,
  });
  for (let f = 0; f < 60; f++) {
    const snap = sbLowP.evaluateAtFrame(f);
    assert.ok(snap.positions.every(Number.isFinite));
    assert.ok(Number.isFinite(snap.area) && snap.area > 0);
  }
  assert.ok(Math.abs(sbLowP.getArea(59) - sbLowP.targetArea) / sbLowP.targetArea < 0.05);

  // H4: exact heavy impact reproducer stays bounded, finite, non-penetrating & recovers positive area
  const sbImpact = createSoftBody2D({
    vertexCount: 8,
    radius: 30,
    floorY: 1,
    colliders: [{ type: 'circle', x: 0, y: -40, radius: 60 }],
    areaCompliance: 10,
    edgeCompliance: 10,
    substeps: 1,
    solverIterations: 5,
    durationInFrames: 10,
  });
  let maxAbsX = 0;
  for (let f = 0; f < 10; f++) {
    const snap = sbImpact.evaluateAtFrame(f);
    assert.ok(snap.positions.every(Number.isFinite));
    assert.ok(snap.area > -1e-9, `Unexpected negative area at frame ${f}: ${snap.area}`);
    for (let i = 0; i < snap.vertexCount; i++) {
      const vx = snap.positions[i * 2];
      const vy = snap.positions[i * 2 + 1];
      maxAbsX = Math.max(maxAbsX, Math.abs(vx));
      if (f >= 1) {
        assert.ok(Math.hypot(vx, vy + 40) >= 60 - 1e-3);
      }
    }
  }
  assert.ok(maxAbsX < 200, `Expected bounded maxAbsX < 200, got ${maxAbsX}`);
  assert.ok(sbImpact.getArea(9) > 0);

  // H5: VoronoiFracture2D at (1e5, 1e5) passes < 1e-6 area & triangle conservation + convex
  const vfFar = createVoronoiFracture2D({
    polygon: [{ x: 1e5, y: 1e5 }, { x: 1e5 + 100, y: 1e5 }, { x: 1e5 + 100, y: 1e5 + 100 }, { x: 1e5, y: 1e5 + 100 }],
    siteCount: 16,
    seed: 42,
  });
  assert.ok(Math.abs(vfFar.shardAreaSum - vfFar.baseArea) / vfFar.baseArea < 1e-6);
  for (const sh of vfFar.shards) {
    assert.equal(sh.convex, true);
    let ta = 0;
    for (const [i0, i1, i2] of sh.triangles) {
      ta += triangleArea(sh.localVertices[i0], sh.localVertices[i1], sh.localVertices[i2]);
    }
    assert.ok(Math.abs(ta - sh.area) / sh.area < 1e-6);
  }

  // H6: tiny polygons 0.002x0.002 (16 sites) and 0.0011x0.0011 (64 sites) keep all shards
  for (const [sz, sc] of [[0.002, 16], [0.0011, 64]]) {
    const vfTiny = createVoronoiFracture2D({
      polygon: [{ x: 0, y: 0 }, { x: sz, y: 0 }, { x: sz, y: sz }, { x: 0, y: sz }],
      siteCount: sc,
      seed: 7,
    });
    assert.equal(vfTiny.shardCount, sc);
    assert.ok(Math.abs(vfTiny.shardAreaSum - vfTiny.baseArea) / vfTiny.baseArea < 1e-6);
    assert.ok(vfTiny.shards.every((sh) => sh.convex));
  }

  // H5/H6: rotated tiny polygons at ±9.9e5 conserve area strictly < 1e-6 via origin-shifted clipping
  for (const [sides, r, ox, oy, ang, sc] of [
    [6, 0.001, 9.9e5, 9.9e5, 0.37, 64],
    [6, 0.001, -9.9e5, -9.9e5, 1.13, 64],
    [3, 0.002, 9.9e5, -9.9e5, 0.5, 32],
  ]) {
    const poly = makeRegularPolygon(sides, r, ox, oy, ang);
    for (let seed = 1; seed <= 10; seed++) {
      const vfExt = createVoronoiFracture2D({ polygon: poly, siteCount: sc, seed });
      assert.ok(Math.abs(vfExt.shardAreaSum - vfExt.baseArea) / vfExt.baseArea < 1e-6);
      assert.ok(vfExt.shards.every((sh) => sh.convex));
    }
  }

  // M4: Float64 _geometryTag distinguishes x=100 vs x=100.000001 with identical explicit sites
  const expSites = [{ x: 100.5, y: 10 }, { x: 101.5, y: 20 }];
  const vfA = createVoronoiFracture2D({
    polygon: [{ x: 100, y: 0 }, { x: 102, y: 0 }, { x: 102, y: 30 }, { x: 100, y: 30 }],
    sites: expSites,
    floorY: null,
  });
  const vfB = createVoronoiFracture2D({
    polygon: [{ x: 100.000001, y: 0 }, { x: 102, y: 0 }, { x: 102, y: 30 }, { x: 100.000001, y: 30 }],
    sites: expSites,
    floorY: null,
  });
  const cueA = vfA.buildFractureAudioCues(null).cues[0].cueKey;
  const cueB = vfB.buildFractureAudioCues(null).cues[0].cueKey;
  assert.notEqual(cueA, cueB);

  // M5: strict collider type validation
  assert.throws(() => createClothMesh2D({ colliders: [{ type: 'box', x0: 0, y0: 0, x1: 10, y1: 10, radius: 5 }] }), RangeError);
  assert.throws(() => createSoftBody2D({ colliders: [{ type: 'sphere', x: 0, y: 0, radius: 5 }] }), RangeError);
  assert.doesNotThrow(() => createClothMesh2D({ durationInFrames: 5, colliders: [{ x0: 0, y0: 0, x1: 10, y1: 0, radius: 5 }] }));

  // M6: SoftBody2D rejects duplicate, pinched & collinear overlapping rings
  assert.throws(() => createSoftBody2D({
    vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }, { x: 0, y: 25 }],
  }), RangeError);
  assert.throws(() => createSoftBody2D({
    vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 50, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }],
  }), RangeError);
  assert.throws(() => createSoftBody2D({
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 0 }, { x: 0, y: 50 }, { x: -20, y: 25 }],
  }), RangeError);

  // M7: floorY: 100 + circle(50, 100, 40) -> 0 penetrations on both SoftBody2D & ClothMesh2D
  const sbOv = createSoftBody2D({
    vertexCount: 12, cx: 50, cy: 20, radius: 20, floorY: 100,
    colliders: [{ type: 'circle', x: 50, y: 100, radius: 40 }], durationInFrames: 90,
  });
  const clOv = createClothMesh2D({
    cols: 6, rows: 6, x: 10, y: 0, spacingX: 16, spacingY: 10, pinnedIndices: [], floorY: 100,
    colliders: [{ type: 'circle', x: 50, y: 100, radius: 40 }], durationInFrames: 90,
  });
  let sbPen = 0;
  let clPen = 0;
  for (let f = 1; f < 90; f++) {
    const s1 = sbOv.evaluateAtFrame(f);
    for (let i = 0; i < s1.vertexCount; i++) {
      if (Math.hypot(s1.positions[i * 2] - 50, s1.positions[i * 2 + 1] - 100) < 40 - 1e-3) sbPen += 1;
    }
    const s2 = clOv.evaluateAtFrame(f);
    for (let i = 0; i < s2.vertexCount; i++) {
      if (Math.hypot(s2.positions[i * 2] - 50, s2.positions[i * 2 + 1] - 100) < 40 - 1e-3) clPen += 1;
    }
  }
  assert.deepEqual({ softBody: sbPen, cloth: clPen }, { softBody: 0, cloth: 0 });

  // M10 & L10: fracturePreset/bouncePreset reject null; secondaryPreset: null disables secondary; maxPan rejects null
  assert.throws(() => vfA.buildFractureAudioCues(null, { fracturePreset: null }), RangeError);
  assert.throws(() => vfA.buildFractureAudioCues(null, { bouncePreset: null }), RangeError);
  assert.throws(() => vfA.buildFractureAudioCues(null, { maxPan: null }), RangeError);
  const noSec = vfA.buildFractureAudioCues(null, { secondaryPreset: null });
  assert.equal(noSec.cues.some((c) => c.kind === 'fracture-secondary'), false);

  // L12: clipPolygonHalfPlane eps <= 0 / NaN; isPolygonConvex throws on NaN vertices
  assert.throws(() => clipPolygonHalfPlane([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 0.5, 0, 1, 0, 0), RangeError);
  assert.throws(() => clipPolygonHalfPlane([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 0.5, 0, 1, 0, Number.NaN), RangeError);
  assert.throws(() => isPolygonConvex([{ x: Number.NaN, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }]), RangeError);

  // L13: SoftBody2D & ClothMesh2D expose solver properties; SoftBody2D exact at (1e5, 1e5, r=2)
  assert.equal(sbLowP.pressureRatio, 0.1);
  assert.equal(typeof sbLowP.damping, 'number');
  assert.equal(typeof sbLowP.edgeCompliance, 'number');
  assert.equal(typeof clOv.structuralCompliance, 'number');
  const sbFar = createSoftBody2D({ vertexCount: 16, cx: 1e5, cy: 1e5, radius: 2, floorY: null, gravity: 0, durationInFrames: 10 });
  const exactHex16 = 16 * 0.5 * 4 * Math.sin((Math.PI * 2) / 16);
  assert.ok(Math.abs(sbFar.restArea - exactHex16) / exactHex16 < 1e-10);
  assert.ok(Math.abs(sbFar.getArea(9) - exactHex16) / exactHex16 < 1e-6);

  // L14: low-speed bounce events (0 < speed <= 18) recorded; minBounceSpeed: 0 includes them; update-in-place re-bind
  const vfSlowBounce = createVoronoiFracture2D({
    polygon: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }],
    sites: [{ x: 10, y: 20 }, { x: 30, y: 20 }],
    fractureFrame: 0,
    gravity: 20,
    impulseSpeed: 0,
    angularImpulse: 0,
    floorY: 42,
    durationInFrames: 60,
  });
  assert.ok(vfSlowBounce.bounceEvents.some((ev) => ev.speed > 0 && ev.speed <= 18));
  const slowCues = vfSlowBounce.buildFractureAudioCues(null, { minBounceSpeed: 0, bounceCooldownFrames: 0 });
  assert.ok(slowCues.cues.some((c) => c.kind === 'bounce'));

  const tlUp = new Timeline({ fps: 60, duration: 2 });
  const first = vfA.buildFractureAudioCues(tlUp, { fracturePreset: 'impact', volume: 0.5 });
  assert.equal(first.added, 2);
  const rebindSame = vfA.buildFractureAudioCues(tlUp, { fracturePreset: 'impact', volume: 0.5 });
  assert.equal(rebindSame.added, 0);
  assert.equal(rebindSame.skipped, 2);
  const rebindChanged = vfA.buildFractureAudioCues(tlUp, { fracturePreset: 'boom', volume: 0.9 });
  assert.equal(rebindChanged.added, 2);
  const fracEvents = tlUp.sfxEvents.filter((e) => e.id === cueA);
  assert.equal(fracEvents.length, 1);
  assert.equal(fracEvents[0].preset, 'boom');
  assert.equal(fracEvents[0].volume, 0.9);

  // L14: addSfx+events[], addCue+removeCue(), and addCue+cues[] update in place without duplicates
  const addSfxEvSink = { events: [], addSfx(c) { this.events.push(c); } };
  assert.equal(vfA.buildFractureAudioCues(addSfxEvSink, { fracturePreset: 'impact', volume: 0.4 }).added, 2);
  assert.equal(vfA.buildFractureAudioCues(addSfxEvSink, { fracturePreset: 'boom', volume: 0.9 }).added, 2);
  assert.equal(addSfxEvSink.events.length, 2);
  assert.equal(addSfxEvSink.events.find((e) => e.id === cueA).preset, 'boom');

  const cueMap = new Map();
  const addCueRemoveSink = { addCue: (c) => cueMap.set(c.cueKey, c), removeCue: (id) => cueMap.delete(id) };
  assert.equal(vfA.buildFractureAudioCues(addCueRemoveSink, { fracturePreset: 'impact', volume: 0.4 }).added, 2);
  assert.equal(vfA.buildFractureAudioCues(addCueRemoveSink, { fracturePreset: 'boom', volume: 0.9 }).added, 2);
  assert.equal(cueMap.size, 2);
  assert.equal(cueMap.get(cueA).preset, 'boom');

  const addCueArrSink = { cues: [], addCue(c) { this.cues.push(c); } };
  assert.equal(vfA.buildFractureAudioCues(addCueArrSink, { fracturePreset: 'impact', volume: 0.4 }).added, 2);
  assert.equal(vfA.buildFractureAudioCues(addCueArrSink, { fracturePreset: 'boom', volume: 0.9 }).added, 2);
  assert.equal(addCueArrSink.cues.length, 2);
  assert.equal(addCueArrSink.cues.find((e) => e.cueKey === cueA).preset, 'boom');
});

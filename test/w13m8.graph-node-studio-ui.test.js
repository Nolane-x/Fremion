/**
 * W13-M8 (ADR-074): Pure-Node unit, adversarial, store, route, cache-key, CLI & constitutional test suite
 * for ProceduralGraphNode, `fremion.graph/v1`, `.fremion-graph.json`, Compositor/Graph stores & routes,
 * `VisualAuditor` export/import invariants, and `src/core/procedural-graph.js` acyclicity.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { Stage } from '../src/core/stage.js';
import { ProceduralGraphEngine } from '../src/core/procedural-graph.js';
import { FluidSim2D } from '../src/sim/fluid-sim-2d.js';
import {
  DEFAULT_GRAPH_OPERATORS,
  PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX,
  ProceduralGraphNode,
  createDefaultProceduralGraphOperators,
  createProceduralGraphNode,
} from '../src/primitives/procedural-graph-node.js';
import {
  GRAPH_SCHEMA,
  MANAGED_GRAPH_NODE_ID,
  applyGraphSidecar,
  cloneGraphSidecar,
  createDefaultGraphSidecar,
  evaluateGraphSidecarAtFrame,
  mergeGraphPatch,
  validateFremionGraphAsset,
  validateGraphSidecar,
} from '../src/studio/w12/sidecars/graph-sidecar.js';
import { createDefaultCompositorSidecar } from '../src/studio/w12/sidecars/compositor-sidecar.js';
import { CompositorSidecarStore } from '../src/studio/w12/compositor-sidecar-store.js';
import { createCompositorRoutes } from '../src/studio/w12/compositor-routes.js';
import { GraphSidecarStore } from '../src/studio/w12/graph-sidecar-store.js';
import { createGraphRoutes } from '../src/studio/w12/graph-routes.js';
import { computeSceneCacheKey } from '../src/render/headless-renderer.js';
import { MCP_RESOURCES, MCP_TOOLS, MCP_SERVER_INFO } from '../bin/fremion-mcp.js';
import * as VisualAuditorMod from '../src/qa/visual-auditor.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function makeRichGraphSpec() {
  return {
    schemaVersion: GRAPH_SCHEMA,
    id: 'w13m8_demo_graph',
    name: 'Đồ thị kiểm thử',
    seed: 2026,
    fps: 60,
    nodes: [
      { id: 'num_a', op: 'constNumber', params: { value: 3 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
      { id: 'wave', op: 'waveSine', params: { amplitude: 2, frequency: 1, phase: 0, offset: 5 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
      {
        id: 'sum',
        op: 'mathAdd',
        params: {},
        inputs: [{ name: 'a', type: 'number' }, { name: 'b', type: 'number' }],
        outputs: [{ name: 'value', type: 'number' }],
      },
      {
        id: 'scaled',
        op: 'mathMul',
        params: { b: 10 },
        inputs: [{ name: 'a', type: 'number' }],
        outputs: [{ name: 'value', type: 'number' }],
      },
      {
        id: 'poly',
        op: 'polygonRing',
        params: { sides: 6, cx: 0, cy: 0, rotation: 0 },
        inputs: [{ name: 'radius', type: 'number' }],
        outputs: [{ name: 'geometry', type: 'geometry' }],
      },
      {
        id: 'fluid',
        op: 'fluidSim2D',
        params: { nx: 24, ny: 16, jacobiIters: 8, maxFrame: 240 },
        inputs: [],
        outputs: [{ name: 'field', type: 'field' }],
      },
      {
        id: 'cloth',
        op: 'clothMesh2D',
        params: { cols: 5, rows: 4, durationInFrames: 240 },
        inputs: [],
        outputs: [{ name: 'mesh', type: 'mesh' }],
      },
      {
        id: 'soft',
        op: 'softBody2D',
        params: { vertexCount: 10, radius: 40, durationInFrames: 240 },
        inputs: [],
        outputs: [{ name: 'mesh', type: 'mesh' }],
      },
      {
        id: 'voronoi',
        op: 'voronoiFracture2D',
        params: { siteCount: 5, fractureFrame: 20, durationInFrames: 240 },
        inputs: [],
        outputs: [{ name: 'geometry', type: 'geometry' }],
      },
    ],
    edges: [
      { id: 'e1', fromNode: 'num_a', fromPort: 'value', toNode: 'sum', toPort: 'a' },
      { id: 'e2', fromNode: 'wave', fromPort: 'value', toNode: 'sum', toPort: 'b' },
      { id: 'e3', fromNode: 'sum', fromPort: 'value', toNode: 'scaled', toPort: 'a' },
      { id: 'e4', fromNode: 'scaled', fromPort: 'value', toNode: 'poly', toPort: 'radius' },
    ],
  };
}

function makeTempSceneSource() {
  return [
    "import { TextNode, VectorPath, PALETTE } from '/src/index.js';",
    "export const id = 'w13m8_temp_scene';",
    'export const width = 1920;',
    'export const height = 1080;',
    'export const fps = 60;',
    'export const durationInFrames = 120;',
    'export function setup({ stage, timeline }) {',
    "  const card = VectorPath.rect(-240, -90, 480, 180, { id: 'scene_card', fill: PALETTE.surfaceAlt, stroke: PALETTE.border, strokeWidth: 2 });",
    "  const label = new TextNode({ id: 'scene_title', text: 'Kiểm thử Wave 13', x: 0, y: 0, fontSize: 36, color: PALETTE.inkPure });",
    '  stage.add(card);',
    '  stage.add(label);',
    '  timeline.to(card, { scaleX: 1.04, scaleY: 1.04 }, { start: 0, duration: 1.5, ease: "power2.inOut" });',
    '  timeline.bake();',
    '}',
    'export function evaluate(frame, { timeline }) { timeline.evaluateFrame(frame); }',
    'export default { id, width, height, fps, durationInFrames, setup, evaluate };',
  ].join('\n');
}

describe('W13-M8: ProceduralGraphNode & Operators', () => {
  it('evaluates all 11 default operators deterministically and passes chaos-seek invariance (0 -> 180 -> 30 -> 180)', () => {
    assert.ok(Object.isFrozen(DEFAULT_GRAPH_OPERATORS));
    const expectedOps = [
      'constNumber',
      'constVec2',
      'constColor',
      'mathAdd',
      'mathMul',
      'waveSine',
      'polygonRing',
      'fluidSim2D',
      'clothMesh2D',
      'softBody2D',
      'voronoiFracture2D',
    ];
    for (const op of expectedOps) {
      assert.equal(typeof DEFAULT_GRAPH_OPERATORS[op]?.eval, 'function', `Missing operator "${op}"`);
    }

    const node = createProceduralGraphNode({
      id: 'pg_main',
      name: 'Bộ mô phỏng',
      graph: makeRichGraphSpec(),
      width: 640,
      height: 360,
    });
    assert.equal(node.isTimeDependent, true);
    assert.equal(node.type, 'ProceduralGraphNode');
    assert.deepEqual(node.getLocalBounds(), { x: -320, y: -180, width: 640, height: 360 });

    const f0 = node.evaluateAtFrame(0);
    const f180a = node.evaluateAtFrame(180);
    const f30 = node.evaluateAtFrame(30);
    const f180b = node.evaluateAtFrame(180);

    // Exact bit-identical seek invariance on 0 -> 180 -> 30 -> 180
    assert.deepEqual(f180b.digests, f180a.digests);
    assert.equal(f180b.outputs.fluid.field.hash, f180a.outputs.fluid.field.hash);
    assert.equal(f180b.outputs.cloth.mesh.hash, f180a.outputs.cloth.mesh.hash);
    assert.equal(f180b.outputs.soft.mesh.hash, f180a.outputs.soft.mesh.hash);
    assert.equal(f180b.outputs.voronoi.geometry.hash, f180a.outputs.voronoi.geometry.hash);
    assert.equal(f180b.outputs.poly.geometry.vertices.length, 6);
    assert.notEqual(f30.outputs.fluid.field.hash, f0.outputs.fluid.field.hash);
    assert.equal(f180a.outputs.voronoi.geometry.fractured, true);
    assert.equal(f0.outputs.voronoi.geometry.fractured, false);
    assert.equal(Math.abs(f0.outputs.wave.value - 5) < 1e-12, true);

    // Verify independent instance copy + lightweight snapshotState/captureInitialState/resetToInitialState
    const snap = node.snapshotState();
    assert.equal(snap.type, 'ProceduralGraphNode');
    assert.equal(snap.graphHash, node.getGraphHash());
    node.captureInitialState();
    node.x = 123;
    node.resetToInitialState();
    assert.equal(node.x, 0);
    assert.equal('_simCache' in (node._initialState || {}), false);

    const cloned = node.copy();
    assert.ok(cloned instanceof ProceduralGraphNode);
    assert.notEqual(cloned.id, node.id);
    assert.equal(cloned.getGraphHash(), node.getGraphHash());
    assert.deepEqual(cloned.evaluateAtFrame(180).digests, f180a.digests);
    assert.equal(PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX, '__fm_graph_sidecar_');

    // Ensure draw(ctx, t) converts seconds -> frames (not treating t as frame index)
    const noop = () => {};
    const mockCtx = { save: noop, restore: noop, beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop, fill: noop, stroke: noop, arc: noop, drawImage: noop };
    node.draw(mockCtx, 30 / 60, null);
    assert.equal(node._lastFrame, 30, 'draw(ctx, 30/60) must evaluate frame 30');
    assert.equal(node._lastEval.outputs.voronoi.geometry.fractured, true, 'Voronoi (fractureFrame=20) must be fractured at frame 30');
    node.draw(mockCtx, 15 / 60, null);
    assert.equal(node._lastFrame, 15, 'draw(ctx, 15/60) must evaluate frame 15');
    assert.equal(Math.abs(node._lastEval.outputs.wave.value - 7) < 1e-12, true, 'waveSine(amp=2,freq=1,offset=5) must peak at 7 at frame 15/60');
    node.draw(mockCtx, 120 / 60, null);
    assert.equal(node._lastFrame, 120, 'draw(ctx, 120/60) must evaluate frame 120');
  });

  it('rejects prototype pollution, Symbol/getter/non-enumerable keys, cycles, and bad bounds', () => {
    const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
    assert.throws(() => new ProceduralGraphNode(polluted), /Forbidden prototype key/i);

    const withSym = {};
    withSym[Symbol('s')] = 1;
    assert.throws(() => new ProceduralGraphNode(withSym), /Symbol/i);

    const withGetter = {};
    Object.defineProperty(withGetter, 'width', { enumerable: true, get: () => 100 });
    assert.throws(() => new ProceduralGraphNode(withGetter), /Accessor/i);

    const withHidden = {};
    Object.defineProperty(withHidden, 'hidden', { enumerable: false, value: 1 });
    assert.throws(() => new ProceduralGraphNode(withHidden), /Non-enumerable/i);

    assert.throws(() => new ProceduralGraphNode({ width: 0 }), /width/i);
    assert.throws(() => new ProceduralGraphNode({ width: Number.NaN }), /width/i);
    assert.throws(() => new ProceduralGraphNode({ opacity: 2 }), /opacity/i);
    assert.throws(() => new ProceduralGraphNode({ graph: { schemaVersion: GRAPH_SCHEMA, id: 'cyc', nodes: [{ id: 'a', op: 'mathAdd' }, { id: 'b', op: 'mathAdd' }], edges: [{ id: 'e1', fromNode: 'a', fromPort: 'value', toNode: 'b', toPort: 'a' }, { id: 'e2', fromNode: 'b', fromPort: 'value', toNode: 'a', toPort: 'a' }] } }), /cycle/i);

    // Engine + explicit seed/fps override must keep getGraphSpec() and getGraphHash() consistent without mutating caller engine
    const srcEngine = new ProceduralGraphEngine({
      schemaVersion: GRAPH_SCHEMA,
      id: 'eng_override_test',
      seed: 100,
      fps: 60,
      nodes: [{ id: 'n1', op: 'constNumber', params: { value: 1 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
      edges: [],
    }, { operators: DEFAULT_GRAPH_OPERATORS });
    const nodeOverride = createProceduralGraphNode({ graph: srcEngine, seed: 999, fps: 30 });
    assert.equal(nodeOverride.seed, 999);
    assert.equal(nodeOverride.fps, 30);
    assert.equal(nodeOverride.getGraphSpec().seed, 999);
    assert.equal(nodeOverride.getGraphSpec().fps, 30);
    assert.equal(srcEngine.toJSON().seed, 100, 'caller ProceduralGraphEngine must not be mutated');
    assert.equal(
      nodeOverride.getGraphHash(),
      createProceduralGraphNode({ graph: { ...srcEngine.toJSON(), seed: 999, fps: 30 } }).getGraphHash(),
    );

    // Ensure createDefaultProceduralGraphOperators builds isolated instances
    const opsA = createDefaultProceduralGraphOperators();
    const opsB = createDefaultProceduralGraphOperators();
    assert.notEqual(opsA, opsB);
    const engine = new ProceduralGraphEngine(makeRichGraphSpec(), { operators: DEFAULT_GRAPH_OPERATORS });
    assert.equal(engine.evaluate(10).outputs.sum.value > 0, true);
  });
});

describe('W13-M8: graph-sidecar.js & .fremion-graph.json validation', () => {
  it('validates sidecars, rejects hostile inputs, merges patches preserving undefined keys, and mounts non-destructively', () => {
    const def = createDefaultGraphSidecar(0);
    assert.equal(def.schema, GRAPH_SCHEMA);
    assert.equal(def.nodeId, MANAGED_GRAPH_NODE_ID);

    const polluted = JSON.parse('{"schema":"fremion.graph/v1","__proto__":{"x":1}}');
    assert.throws(() => validateGraphSidecar(polluted), /Forbidden prototype key/i);

    const dupNfc = {
      schema: GRAPH_SCHEMA,
      metadata: {
        ['na\u0301me']: 'a',
        ['n\u00e1me']: 'b',
      },
    };
    assert.throws(() => validateGraphSidecar(dupNfc), /Duplicate NFC/i);

    const getterDoc = { schema: GRAPH_SCHEMA };
    Object.defineProperty(getterDoc, 'seed', { enumerable: true, get: () => 1 });
    assert.throws(() => validateGraphSidecar(getterDoc), /Accessor/i);

    // .fremion-graph.json validation: valid vs cyclic vs deep
    const validAsset = {
      schemaVersion: GRAPH_SCHEMA,
      id: 'pulse_ring',
      name: 'Vòng sóng',
      inputs: [{ name: 'freq', type: 'number', targetNode: 'w', targetPort: 'frequency' }],
      outputs: [{ name: 'out', type: 'number', sourceNode: 'w', sourcePort: 'value' }],
      nodes: [{ id: 'w', op: 'waveSine', inputs: [{ name: 'frequency', type: 'number', optional: true }], outputs: [{ name: 'value', type: 'number' }] }],
      edges: [],
    };
    const checked = validateFremionGraphAsset(validAsset);
    assert.equal(checked.id, 'pulse_ring');

    const cyclicAsset = {
      schemaVersion: GRAPH_SCHEMA,
      id: 'bad_cycle',
      nodes: [
        { id: 'a', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
        { id: 'b', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
      ],
      edges: [
        { id: 'e1', fromNode: 'a', fromPort: 'value', toNode: 'b', toPort: 'a' },
        { id: 'e2', fromNode: 'b', fromPort: 'value', toNode: 'a', toPort: 'a' },
      ],
    };
    assert.throws(() => validateFremionGraphAsset(cyclicAsset), /cycle/i);
    assert.throws(() => validateFremionGraphAsset(validAsset, { depth: 999 }), /depth/i);

    // mergeGraphPatch preserves undefined keys
    const patched = mergeGraphPatch(def, {
      enabled: true,
      seed: 42,
      name: undefined,
      nodes: [{ id: 'poly1', op: 'polygonRing', params: { sides: 5, radius: 80 }, inputs: [], outputs: [{ name: 'geometry', type: 'geometry' }] }],
    });
    assert.equal(patched.enabled, true);
    assert.equal(patched.seed, 42);
    assert.equal(patched.name, def.name);
    assert.equal(cloneGraphSidecar(patched).seed, 42);

    // applyGraphSidecar mounts cleanly alongside scene nodes and removes ONLY managed node when disabled
    const stage = new Stage();
    const authored = createProceduralGraphNode({ id: MANAGED_GRAPH_NODE_ID, name: 'Scene-owned' });
    stage.add(authored);
    const stateOn = applyGraphSidecar(stage, patched, 12);
    assert.equal(stateOn.enabled, true);
    assert.equal(stage._graphState.graphHash, stateOn.graphHash);
    assert.equal(stage.root.children.length, 2);
    assert.equal(stage.root.children[0], authored);
    assert.equal(stage.root.children[1]._fmManagedByGraphSidecar, true);

    const disabled = mergeGraphPatch(patched, { enabled: false });
    applyGraphSidecar(stage, disabled, 12);
    assert.equal(stage.root.children.length, 1);
    assert.equal(stage.root.children[0], authored);
    assert.equal(evaluateGraphSidecarAtFrame(disabled, 12).enabled, false);

    // Deep-merge nested metadata preserving sibling keys & undefined entries
    const metaBase = mergeGraphPatch(def, { metadata: { author: { name: 'An', role: 'Lead' } } });
    const metaNext = mergeGraphPatch(metaBase, { metadata: { author: { name: undefined, role: 'Director' } } });
    assert.deepEqual(metaNext.metadata, { author: { name: 'An', role: 'Director' } });

    // mountToStage: false must still evaluate outputs & digests on stage._graphState without mounting a node
    const unmountedDoc = mergeGraphPatch(patched, { mountToStage: false });
    const unmountedState = applyGraphSidecar(stage, unmountedDoc, 12);
    assert.equal(stage.root.children.length, 1);
    assert.equal(stage.root.children[0], authored);
    assert.ok(Object.keys(unmountedState.outputs).includes('poly1'));
    assert.ok(Object.keys(unmountedState.digests).includes('poly1'));

    // Updating width/x on an existing managed node without graphHash change invalidates bounds
    applyGraphSidecar(stage, patched, 12);
    const managedNode = stage.root.children.find((ch) => ch._fmManagedByGraphSidecar === true);
    assert.ok(managedNode);
    const resized = mergeGraphPatch(patched, { width: 800, height: 500, x: 100 });
    applyGraphSidecar(stage, resized, 12);
    const wb = managedNode.getWorldBounds();
    assert.equal(wb.width, 800);
    assert.equal(wb.height, 500);
    assert.equal(wb.x, -300);

    // Non-string graph.name fails loudly with TypeError
    assert.throws(() => validateGraphSidecar({ schema: GRAPH_SCHEMA, name: 123 }), TypeError);
  });
});

describe('W13-M8: Stores, HTTP Routes, If-Match 412, CSRF 403, Cache Key & CLI Audit', () => {
  it('enforces atomic writes, If-Match 412 / expectedSeq 409, CSRF 403, agent non-destructive 403, and symlink/traversal rejection', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-store-'));
    const scenePath = path.join(tmpDir, 'scene.js');
    await fs.writeFile(scenePath, makeTempSceneSource(), 'utf8');
    let suppressedCount = 0;

    try {
      const compStore = new CompositorSidecarStore({
        workspaceRoot: tmpDir,
        withSuppressedSidecarWrite: async (_p, fn) => {
          suppressedCount += 1;
          await fn();
        },
      });
      const graphStore = new GraphSidecarStore({
        workspaceRoot: tmpDir,
        withSuppressedSidecarWrite: async (_p, fn) => {
          suppressedCount += 1;
          await fn();
        },
      });

      // Traversal rejected
      assert.throws(() => compStore._resolve(path.join(tmpDir, '..', 'evil.js')), /escapes|traversal/i);
      assert.throws(() => graphStore._resolve(path.join(tmpDir, '..', 'evil.js')), /escapes|traversal/i);

      // Symlink rejection (when OS permits symlink creation)
      const outside = path.join(tmpDir, 'outside.json');
      await fs.writeFile(outside, '{}', 'utf8');
      const linkPath = path.join(tmpDir, 'scene.graph.json');
      let symlinkCreated = false;
      try {
        await fs.symlink(outside, linkPath);
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow file symlinks
      }
      if (symlinkCreated) {
        await assert.rejects(() => graphStore.load(scenePath), /symlink/i);
        await fs.unlink(linkPath);
      }

      // Route tests via tiny local HTTP server verifying 403/409/412/400/200
      const CSRF = 'test-token-123';
      const sendJson = (res, status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const readRequestBody = (req) => new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
      });
      const verifyCollabRead = () => ({ ok: true });
      const verifyCreatorMutation = (req) => {
        if (req.headers['x-fremion-token'] !== CSRF) return { ok: false, status: 403, error: 'CSRF mismatch' };
        return { ok: true, actorType: req.headers['x-fremion-actor'] === 'agent' ? 'agent' : 'human' };
      };
      const verifyHumanMutation = (req) => {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) return auth;
        if (auth.actorType === 'agent') return { ok: false, status: 403, error: 'Human auth required' };
        return auth;
      };

      const compHandler = createCompositorRoutes({
        compositorStore: compStore,
        sendJson,
        readRequestBody,
        verifyCollabRead,
        verifyCreatorMutation,
        verifyHumanMutation,
        getActiveScenePath: () => scenePath,
      });
      const graphHandler = createGraphRoutes({
        graphStore,
        sendJson,
        readRequestBody,
        verifyCollabRead,
        verifyCreatorMutation,
        verifyHumanMutation,
        getActiveScenePath: () => scenePath,
      });

      const server = http.createServer(async (req, res) => {
        const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
        if (await compHandler(req, res, pathname)) return;
        if (await graphHandler(req, res, pathname)) return;
        sendJson(res, 404, { ok: false });
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${server.address().port}`;

      try {
        // CSRF 403
        const noCsrf = await fetch(`${base}/api/graph`, { method: 'PATCH', body: '{}' });
        assert.equal(noCsrf.status, 403);

        // Save compositor (seq 0 -> 1)
        const c1 = createDefaultCompositorSidecar(0);
        c1.enabled = true;
        const putC = await fetch(`${base}/api/compositor`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'If-Match': '"0"' },
          body: JSON.stringify(c1),
        });
        assert.equal(putC.status, 200);
        assert.equal((await putC.json()).compositor.seq, 1);

        // Stale If-Match -> 412
        const staleIfMatch = await fetch(`${base}/api/compositor`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'If-Match': '"0"' },
          body: JSON.stringify({ enabled: true }),
        });
        assert.equal(staleIfMatch.status, 412);

        // Stale expectedSeq -> 409
        const staleSeq = await fetch(`${base}/api/compositor`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF },
          body: JSON.stringify({ expectedSeq: 0, enabled: true }),
        });
        assert.equal(staleSeq.status, 409);

        // Agent cannot disable active compositor -> 403
        const agentDisable = await fetch(`${base}/api/compositor`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'X-Fremion-Actor': 'agent', 'If-Match': '"1"' },
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(agentDisable.status, 403);

        // Agent cannot disable authored compositor layer or wipe mask keyframes -> 403
        const c2 = createDefaultCompositorSidecar(1);
        c2.enabled = true;
        c2.layers = [{ id: 'l1', name: 'Main', kind: 'stage', enabled: true, startFrame: 0, endFrame: 120, opacity: 1, blendMode: 'normal', matteMode: 'none' }];
        c2.masks = [{
          id: 'm1',
          name: 'Hero',
          enabled: true,
          keyframes: [{ frame: 0, controlPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }] }],
        }];
        const putC2 = await fetch(`${base}/api/compositor`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'If-Match': '"1"' },
          body: JSON.stringify(c2),
        });
        assert.equal(putC2.status, 200);
        const agentDisableLayer = await fetch(`${base}/api/compositor`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'X-Fremion-Actor': 'agent', 'If-Match': '"2"' },
          body: JSON.stringify({ layers: [{ ...c2.layers[0], enabled: false }] }),
        });
        assert.equal(agentDisableLayer.status, 403);
        const agentWipeMaskKfs = await fetch(`${base}/api/compositor`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'X-Fremion-Actor': 'agent', 'If-Match': '"2"' },
          body: JSON.stringify({ masks: [{ ...c2.masks[0], keyframes: [] }] }),
        });
        assert.equal(agentWipeMaskKfs.status, 403);

        // Graph save + If-Match 412 + agent non-destructive guards + POST /api/graph/validate-asset (zero disk write)
        const g1 = createDefaultGraphSidecar(0);
        g1.enabled = true;
        g1.nodes = [
          { id: 'n1', op: 'constNumber', params: { value: 90 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
          { id: 'p1', op: 'polygonRing', params: { sides: 6 }, inputs: [{ name: 'radius', type: 'number' }], outputs: [{ name: 'geometry', type: 'geometry' }] },
        ];
        g1.edges = [{ id: 'e1', fromNode: 'n1', fromPort: 'value', toNode: 'p1', toPort: 'radius' }];
        const putG = await fetch(`${base}/api/graph`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'If-Match': '"0"' },
          body: JSON.stringify(g1),
        });
        assert.equal(putG.status, 200);
        assert.equal((await putG.json()).graph.seq, 1);

        const agentUnmountG = await fetch(`${base}/api/graph`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'X-Fremion-Actor': 'agent', 'If-Match': '"1"' },
          body: JSON.stringify({ mountToStage: false }),
        });
        assert.equal(agentUnmountG.status, 403);
        const agentDisableNode = await fetch(`${base}/api/graph`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'X-Fremion-Actor': 'agent', 'If-Match': '"1"' },
          body: JSON.stringify({ nodes: [g1.nodes[0], { ...g1.nodes[1], enabled: false }] }),
        });
        assert.equal(agentDisableNode.status, 403);
        const agentDeleteEdge = await fetch(`${base}/api/graph`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'X-Fremion-Actor': 'agent', 'If-Match': '"1"' },
          body: JSON.stringify({ edges: [] }),
        });
        assert.equal(agentDeleteEdge.status, 403);

        const staleG = await fetch(`${base}/api/graph`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF, 'If-Match': '"0"' },
          body: JSON.stringify(g1),
        });
        assert.equal(staleG.status, 412);

        const valOk = await fetch(`${base}/api/graph/validate-asset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF },
          body: JSON.stringify({
            schemaVersion: GRAPH_SCHEMA,
            id: 'ok_sub',
            nodes: [{ id: 'w', op: 'waveSine', inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
            edges: [],
          }),
        });
        assert.equal(valOk.status, 200);
        assert.equal((await valOk.json()).valid, true);

        const valBad = await fetch(`${base}/api/graph/validate-asset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Token': CSRF },
          body: JSON.stringify({
            schemaVersion: GRAPH_SCHEMA,
            id: 'bad_sub',
            nodes: [
              { id: 'a', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
              { id: 'b', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
            ],
            edges: [
              { id: 'e1', fromNode: 'a', fromPort: 'value', toNode: 'b', toPort: 'a' },
              { id: 'e2', fromNode: 'b', fromPort: 'value', toNode: 'a', toPort: 'a' },
            ],
          }),
        });
        assert.equal(valBad.status, 400);
        assert.equal((await valBad.json()).valid, false);
        assert.ok(suppressedCount >= 2);
      } finally {
        await new Promise((r) => server.close(r));
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('changes computeSceneCacheKey() on graph sidecar mutation (R10)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-cache-'));
    const scenePath = path.join(tmpDir, 'demo.js');
    await fs.writeFile(scenePath, makeTempSceneSource(), 'utf8');
    const sceneDef = { id: 'w13m8_temp_scene', scenePath, sceneDir: tmpDir, width: 1920, height: 1080, fps: 60, durationInFrames: 120 };
    const params = { crf: 20, preset: 'veryfast', imageFormat: 'png', dedupStaticFrames: true, proxy: 1 };

    try {
      const keyBase = await computeSceneCacheKey(sceneDef, params, {}, { repoRoot: REPO_ROOT });
      const graphDoc = createDefaultGraphSidecar(1);
      graphDoc.enabled = true;
      graphDoc.seed = 999;
      graphDoc.nodes = [{ id: 'hex', op: 'polygonRing', params: { sides: 6, radius: 120 }, inputs: [], outputs: [{ name: 'geometry', type: 'geometry' }] }];
      await fs.writeFile(path.join(tmpDir, 'demo.graph.json'), JSON.stringify(graphDoc, null, 2), 'utf8');

      const keyWithGraph = await computeSceneCacheKey(sceneDef, params, {}, { repoRoot: REPO_ROOT });
      assert.notEqual(keyWithGraph, keyBase, 'computeSceneCacheKey must change when demo.graph.json is added');

      graphDoc.seed = 1000;
      await fs.writeFile(path.join(tmpDir, 'demo.graph.json'), JSON.stringify(graphDoc, null, 2), 'utf8');
      const keyMutated = await computeSceneCacheKey(sceneDef, params, {}, { repoRoot: REPO_ROOT });
      assert.notEqual(keyMutated, keyWithGraph, 'computeSceneCacheKey must change when demo.graph.json is mutated');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('preserves architectural locks: visual-auditor 15 exports / 0 static studio|render imports, acyclic procedural-graph.js, MCP v1.13.0 10/46', async () => {
    const vaKeys = Object.keys(VisualAuditorMod);
    assert.equal(vaKeys.length, 15, `Expected 15 visual-auditor runtime exports, got ${vaKeys.length}: ${vaKeys.join(', ')}`);
    const vaSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js'), 'utf8');
    const vaStaticImports = [...vaSrc.matchAll(/^\s*import\s+[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const spec of vaStaticImports) {
      assert.equal(/(?:studio|render)/.test(spec), false, `visual-auditor.js must not statically import "${spec}"`);
    }

    const pgSrc = await fs.readFile(path.join(REPO_ROOT, 'src', 'core', 'procedural-graph.js'), 'utf8');
    const pgStaticImports = [...pgSrc.matchAll(/^\s*import\s+[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.deepEqual(pgStaticImports, ['./prng.js'], 'src/core/procedural-graph.js must stay strictly acyclic (./prng.js only)');

    assert.equal(MCP_SERVER_INFO.version, '1.13.0');
    assert.equal(MCP_RESOURCES.length, 10);
    assert.equal(MCP_TOOLS.length, 46);
  });
});

describe('W13-M8 QA Remediation Regressions (HIGH/MEDIUM/LOW)', () => {
  it('HIGH-1: enforces full canonical agent 403 guards on compositor & graph while allowing non-destructive additions', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-qa-h1-'));
    const scenePath = path.join(tmpDir, 'scene.js');
    await fs.writeFile(scenePath, makeTempSceneSource(), 'utf8');
    try {
      const compStore = new CompositorSidecarStore({ workspaceRoot: tmpDir });
      const graphStore = new GraphSidecarStore({ workspaceRoot: tmpDir });

      // Seed rich human-authored compositor doc
      const baseComp = createDefaultCompositorSidecar(0);
      baseComp.enabled = true;
      baseComp.colorGrade = { enabled: true, lift: [0.02, 0, 0], gamma: [1.05, 1, 1], gain: [0.98, 1, 1], saturation: 1.1 };
      baseComp.halation = { enabled: true, threshold: 0.7, radius: 12, intensity: 0.4, passes: 2, tint: [1, 0.9, 0.8] };
      baseComp.grain = { enabled: true, opacity: 0.1, grainFps: 24, grainPhase: 0, grainSize: 128, seed: 7 };
      baseComp.layers = [
        { id: 'l1', name: 'Main', kind: 'stage', enabled: true, startFrame: 0, endFrame: 120, opacity: 0.9, blendMode: 'normal', matteMode: 'none' },
      ];
      baseComp.masks = [
        {
          id: 'm1',
          name: 'Hero',
          enabled: true,
          inverted: false,
          keyframes: [{ frame: 0, easing: 'linear', controlPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }] }],
        },
      ];
      baseComp.tracks = [
        {
          id: 't1',
          name: 'Plane',
          enabled: true,
          keyframes: [{ frame: 0, quad: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }], valid: true }],
        },
      ];
      await compStore.save(scenePath, baseComp, { expectedSeq: 0 });

      // Every destructive / field-mutating agent patch (including invalid types & duplicate trimmed IDs) must return 403
      const badCompPatches = [
        { colorGrade: { enabled: true, lift: [0.5, 0, 0] } },
        { colorGrade: null },
        { halation: { enabled: false } },
        { grain: { opacity: 0.9 } },
        { layers: [{ ...baseComp.layers[0], id: '  l1  ', opacity: 0.2 }] },
        { layers: [{ ...baseComp.layers[0], opacity: 5 }] },
        { layers: [{ ...baseComp.layers[0], startFrame: 10 }] },
        { layers: [{ ...baseComp.layers[0], id: '  l1  ', startFrame: -1 }] },
        { layers: [{ ...baseComp.layers[0], endFrame: 60 }] },
        { layers: [{ ...baseComp.layers[0], enabled: false }, { ...baseComp.layers[0], id: '  l1  ', enabled: true }] },
        { masks: [{ ...baseComp.masks[0], inverted: true }] },
        { masks: [{ ...baseComp.masks[0], inverted: 'yes' }] },
        { masks: [{ ...baseComp.masks[0], keyframes: [{ frame: 0, easing: 'linear', controlPoints: [{ x: 1, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }] }] }] },
        { masks: [{ ...baseComp.masks[0], keyframes: [{ frame: 0, easing: 'bogus', controlPoints: [] }] }] },
        { tracks: [{ ...baseComp.tracks[0], keyframes: [{ ...baseComp.tracks[0].keyframes[0], valid: false }] }] },
        { tracks: [{ ...baseComp.tracks[0], keyframes: [{ ...baseComp.tracks[0].keyframes[0], valid: 'nope' }] }] },
        { tracks: [{ ...baseComp.tracks[0], keyframes: [{ ...baseComp.tracks[0].keyframes[0], valid: false }, baseComp.tracks[0].keyframes[0]] }] },
        { layers: null },
      ];
      for (const patch of badCompPatches) {
        await assert.rejects(
          () => compStore.patch(scenePath, patch, { actorType: 'agent' }),
          (err) => err?.statusCode === 403,
          `Expected 403 for compositor agent patch ${JSON.stringify(patch)}`,
        );
      }

      // Non-destructive agent additions (new layer, new mask keyframe, new track keyframe) succeed
      const addedComp = await compStore.patch(scenePath, {
        layers: [
          baseComp.layers[0],
          { id: 'l2', name: 'Agent FX', kind: 'solid', color: '#14B8A6' },
        ],
        masks: [
          {
            ...baseComp.masks[0],
            keyframes: [
              baseComp.masks[0].keyframes[0],
              { frame: 30, easing: 'linear', controlPoints: [{ x: 5, y: 5 }, { x: 105, y: 5 }, { x: 55, y: 105 }] },
            ],
          },
        ],
        tracks: [
          {
            ...baseComp.tracks[0],
            keyframes: [
              baseComp.tracks[0].keyframes[0],
              { frame: 30, quad: [{ x: 10, y: 0 }, { x: 110, y: 0 }, { x: 110, y: 80 }, { x: 10, y: 80 }], valid: true },
            ],
          },
        ],
      }, { actorType: 'agent' });
      assert.equal(addedComp.compositor.layers.length, 2);
      assert.equal(addedComp.compositor.masks[0].keyframes.length, 2);
      assert.equal(addedComp.compositor.tracks[0].keyframes.length, 2);

      // Seed rich human-authored graph doc
      const baseGraph = createDefaultGraphSidecar(0);
      baseGraph.enabled = true;
      baseGraph.nodeId = 'human_pg_node';
      baseGraph.opacity = 0.85;
      baseGraph.seed = 2026;
      baseGraph.fps = 30;
      baseGraph.metadata = { author: { name: 'Minh' }, 'n\u00e1me': 'Minh' };
      baseGraph.nodes = [
        { id: 'n1', op: 'constNumber', params: { value: 90 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
        { id: 'p1', op: 'polygonRing', params: { sides: 6 }, inputs: [{ name: 'radius', type: 'number' }], outputs: [{ name: 'geometry', type: 'geometry' }] },
      ];
      baseGraph.edges = [
        { id: 'e1', fromNode: 'n1', fromPort: 'value', toNode: 'p1', toPort: 'radius', order: 0 },
      ];
      await graphStore.save(scenePath, baseGraph, { expectedSeq: 0 });

      const badGraphPatches = [
        { nodeId: 'hijacked_node' },
        { opacity: 0.1 },
        { seed: 999 },
        { fps: 60 },
        { mountToStage: false },
        { enabled: false },
        { metadata: { author: { name: 'Agent' } } },
        { metadata: { 'na\u0301me': 'Evil' } },
        { metadata: null },
        { nodes: [baseGraph.nodes[0], { ...baseGraph.nodes[1], id: '  p1  ', params: { sides: 12 } }] },
        { nodes: [baseGraph.nodes[0], { ...baseGraph.nodes[1], enabled: false }, { ...baseGraph.nodes[1], id: '  p1  ', enabled: true }] },
        { nodes: [baseGraph.nodes[0], { ...baseGraph.nodes[1], inputs: 'bad' }] },
        { nodes: [baseGraph.nodes[0], { ...baseGraph.nodes[1], label: 123 }] },
        { nodes: [baseGraph.nodes[0], { ...baseGraph.nodes[1], op: 'constNumber', params: {}, inputs: [], outputs: [{ name: 'value', type: 'number' }] }], edges: [] },
        { edges: [{ ...baseGraph.edges[0], order: 3 }] },
        { edges: [{ ...baseGraph.edges[0], toPort: 'cx' }] },
        { edges: [{ ...baseGraph.edges[0], label: 123 }] },
        { nodes: null },
      ];
      for (const patch of badGraphPatches) {
        await assert.rejects(
          () => graphStore.patch(scenePath, patch, { actorType: 'agent' }),
          (err) => err?.statusCode === 403,
          `Expected 403 for graph agent patch ${JSON.stringify(patch)}`,
        );
      }

      // Non-destructive agent additions (new node, edge, nested metadata key) succeed
      const addedGraph = await graphStore.patch(scenePath, {
        metadata: { author: { note: 'reviewed' }, agentTag: 'ok' },
        nodes: [
          ...baseGraph.nodes,
          { id: 'n2', op: 'constNumber', params: { value: 12 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
          { id: 'p2', op: 'polygonRing', params: { sides: 5 }, inputs: [{ name: 'cx', type: 'number' }], outputs: [{ name: 'geometry', type: 'geometry' }] },
        ],
        edges: [
          ...baseGraph.edges,
          { id: 'e2', fromNode: 'n2', fromPort: 'value', toNode: 'p2', toPort: 'cx', order: 0 },
        ],
      }, { actorType: 'agent' });
      assert.equal(addedGraph.graph.nodes.length, 4);
      assert.equal(addedGraph.graph.edges.length, 2);
      assert.deepEqual(addedGraph.graph.metadata, { agentTag: 'ok', author: { name: 'Minh', note: 'reviewed' }, 'n\u00e1me': 'Minh' });

      // Agent must also be blocked from flipping graph enabled: false -> true
      const inactiveScene = path.join(tmpDir, 'inactive.js');
      await fs.writeFile(inactiveScene, makeTempSceneSource(), 'utf8');
      const inactiveDoc = createDefaultGraphSidecar(0);
      inactiveDoc.enabled = false;
      await graphStore.save(inactiveScene, inactiveDoc, { expectedSeq: 0 });
      await assert.rejects(
        () => graphStore.patch(inactiveScene, { enabled: true }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
        'Expected 403 when agent attempts to flip graph enabled false -> true',
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('HIGH-2, HIGH-3 & LOW-1/3/4: transparentBg fluid alpha, sceneFps sync, strokeWidth=0 guard, color validation, missingOperators, PALETTE defaults', () => {
    // PALETTE defaults must be real hex tokens (not undefined)
    const defGraph = createDefaultGraphSidecar(0);
    assert.equal(defGraph.fill, '#101014');
    assert.equal(defGraph.accentColor, '#EAB308');
    const defNode = createProceduralGraphNode();
    assert.equal(defNode.fill, '#101014');
    assert.equal(defNode.accentColor, '#EAB308');

    // HIGH-2: FluidSim2D default remains opaque (alpha=255), transparentBg=true yields alpha=0 on empty pixels
    const emptyFluid = new FluidSim2D({ nx: 16, ny: 16, emitters: [] });
    const opaqueBuf = emptyFluid.renderToRgbaBuffer(0);
    const transBuf = emptyFluid.renderToRgbaBuffer(0, { transparentBg: true });
    assert.equal(opaqueBuf[3], 255);
    assert.equal(transBuf[3], 0);
    assert.throws(() => emptyFluid.renderToRgbaBuffer(0, { transparentBg: 'yes' }), TypeError);

    // ProceduralGraphNode fluidSim2D operator emits transparentBg pixels
    const fluidNode = createProceduralGraphNode({
      graph: {
        schemaVersion: GRAPH_SCHEMA,
        id: 'empty_fluid_node',
        nodes: [{ id: 'f', op: 'fluidSim2D', params: { nx: 16, ny: 16, emitters: [] }, inputs: [], outputs: [{ name: 'field', type: 'field' }] }],
        edges: [],
      },
    });
    const fOut = fluidNode.evaluateAtFrame(0).outputs.f.field;
    assert.equal(fOut.rgba[3], 0, 'fluidSim2D operator inside ProceduralGraphNode must keep empty pixels transparent');

    // Two-pass draw order: fluid draws before cloth/polygon
    const drawOrder = [];
    const noop = () => {};
    const mockCtx = {
      save: noop,
      restore: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      fill: noop,
      arc: noop,
      stroke: () => drawOrder.push('stroke'),
      drawImage: () => drawOrder.push('fluid'),
    };
    const multiNode = createProceduralGraphNode({
      graph: {
        schemaVersion: GRAPH_SCHEMA,
        id: 'two_pass_node',
        nodes: [
          { id: 'z_poly', op: 'polygonRing', params: { sides: 4, radius: 50 }, inputs: [], outputs: [{ name: 'geometry', type: 'geometry' }] },
          { id: 'a_fluid', op: 'fluidSim2D', params: { nx: 16, ny: 16, emitters: [] }, inputs: [], outputs: [{ name: 'field', type: 'field' }] },
        ],
        edges: [],
      },
    });
    multiNode._ensureFluidSurface = () => ({ canvas: {}, ctx: { putImageData: noop, createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) } });
    multiNode.draw(mockCtx, 0, null);
    assert.equal(drawOrder[0], 'fluid');
    assert.ok(drawOrder.includes('stroke'));

    // LOW-1: strokeWidth === 0 skips ctx.stroke()
    let strokeCalls = 0;
    const strokeSpyCtx = { ...mockCtx, stroke: () => { strokeCalls += 1; } };
    const noStrokeNode = createProceduralGraphNode({
      strokeWidth: 0,
      graph: {
        schemaVersion: GRAPH_SCHEMA,
        id: 'zero_stroke',
        nodes: [
          { id: 'p', op: 'polygonRing', params: { sides: 4, radius: 40 }, inputs: [], outputs: [{ name: 'geometry', type: 'geometry' }] },
          { id: 'c', op: 'clothMesh2D', params: { cols: 3, rows: 3, durationInFrames: 60 }, inputs: [], outputs: [{ name: 'mesh', type: 'mesh' }] },
          { id: 's', op: 'softBody2D', params: { vertexCount: 8, radius: 30, durationInFrames: 60 }, inputs: [], outputs: [{ name: 'mesh', type: 'mesh' }] },
          { id: 'v', op: 'voronoiFracture2D', params: { siteCount: 4, durationInFrames: 60 }, inputs: [], outputs: [{ name: 'geometry', type: 'geometry' }] },
        ],
        edges: [],
      },
    });
    noStrokeNode.draw(strokeSpyCtx, 0, null);
    assert.equal(strokeCalls, 0, 'strokeWidth=0 must never call ctx.stroke()');

    // HIGH-3: applyGraphSidecar converts sceneFps (60) -> doc.fps (30) matching draw(ctx, frame/sceneFps)
    const stage = new Stage();
    const doc30 = mergeGraphPatch(defGraph, {
      enabled: true,
      fps: 30,
      nodes: [{ id: 'w', op: 'waveSine', params: { amplitude: 10, frequency: 1, phase: 0, offset: 0 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
    });
    const state = applyGraphSidecar(stage, doc30, 15, { sceneFps: 60 });
    assert.equal(state.frame, 8, 'frame=15 at sceneFps=60 -> quantizeFrame(7.5, 30) = 8');
    const managed = stage.root.children.find((ch) => ch._fmManagedByGraphSidecar);
    managed.draw(mockCtx, 15 / 60, stage);
    assert.equal(managed._lastFrame, state.frame);
    assert.equal(managed._lastEval.outputs.w.value, state.outputs.w.value);

    // LOW-3: assertColor rejects invalid colors
    assert.throws(() => validateGraphSidecar({ schema: GRAPH_SCHEMA, stroke: 'not-a-color' }), RangeError);
    assert.throws(() => validateGraphSidecar({ schema: GRAPH_SCHEMA, accentColor: 'red' }), RangeError);

    // LOW-4: missingOperators recorded in both standalone evaluation AND applyGraphSidecar mounted path
    const customDoc = mergeGraphPatch(defGraph, {
      enabled: true,
      nodes: [{ id: 'custom1', op: 'unregisteredMagicOp', inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
    });
    const customState = evaluateGraphSidecarAtFrame(customDoc, 0);
    assert.deepEqual(customState.missingOperators, ['unregisteredMagicOp']);
    const mountStage = new Stage();
    const mountState = applyGraphSidecar(mountStage, customDoc, 0);
    assert.deepEqual(mountState.missingOperators, ['unregisteredMagicOp']);

    // Verify non-empty FluidSim2D with transparentBg yields partial alpha and zero RGB on empty pixels
    const activeFluid = new FluidSim2D({
      nx: 16,
      ny: 16,
      emitters: [{ x: 0.5, y: 0.5, radius: 0.2, vx: 0, vy: -20, density: 2.0, startFrame: 0, endFrame: 100 }],
    });
    const activeBuf = activeFluid.renderToRgbaBuffer(5, { transparentBg: true });
    let zeroA = 0;
    let partialA = 0;
    let leakyEmptyRgb = 0;
    for (let i = 0; i < activeBuf.length; i += 4) {
      if (activeBuf[i + 3] === 0) {
        zeroA += 1;
        if (activeBuf[i] || activeBuf[i + 1] || activeBuf[i + 2]) leakyEmptyRgb += 1;
      } else if (activeBuf[i + 3] < 255) {
        partialA += 1;
      }
    }
    assert.ok(zeroA > 0 && partialA > 0, `Expected both empty and partial-alpha fluid pixels, got zero=${zeroA}, partial=${partialA}`);
    assert.equal(leakyEmptyRgb, 0, 'Empty transparent fluid pixels must have RGBA=(0,0,0,0)');
  });

  it('MEDIUM-1..6 & LOW-5/6: engine isolation, custom op check, nested meta safety, cache key (frame,seed,fps), direct save validation, .tmp unlink, TypedArray guard, resolveHttpStatus', async () => {
    // MEDIUM-1: caller-owned ProceduralGraphEngine is NEVER mutated
    const customEngine = new ProceduralGraphEngine({
      schemaVersion: GRAPH_SCHEMA,
      id: 'eng_iso',
      seed: 10,
      fps: 60,
      nodes: [{ id: 'n', op: 'constNumber', params: { value: 5 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
      edges: [],
    }, { operators: { constNumber: DEFAULT_GRAPH_OPERATORS.constNumber } });
    const opsBefore = customEngine.listOperators().slice();
    const isoNode = createProceduralGraphNode({ graph: customEngine });
    assert.notEqual(isoNode._engine, customEngine);
    assert.deepEqual(customEngine.listOperators(), opsBefore);

    // MEDIUM-2: external engine with custom op missing from opts.operators throws loudly
    const engWithCustom = new ProceduralGraphEngine({
      schemaVersion: GRAPH_SCHEMA,
      id: 'eng_custom',
      nodes: [{ id: 'c', op: 'mySecretOp', inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
      edges: [],
    }, {
      operators: {
        mySecretOp: { inputs: [], outputs: [{ name: 'value', type: 'number' }], eval: () => ({ value: 42 }) },
      },
    });
    assert.throws(() => createProceduralGraphNode({ graph: engWithCustom }), /mySecretOp/);
    const okCustom = createProceduralGraphNode({
      graph: engWithCustom,
      operators: {
        mySecretOp: { inputs: [], outputs: [{ name: 'value', type: 'number' }], eval: () => ({ value: 42 }) },
      },
    });
    assert.equal(okCustom.copy().evaluateAtFrame(0).outputs.c.value, 42);

    // MEDIUM-3: nested meta __proto__, getter, circular ref, non-string id/idPrefix/name rejected
    const nestedPolluted = JSON.parse('{"sub":{"__proto__":{"polluted":true}}}');
    assert.throws(() => new ProceduralGraphNode({ meta: nestedPolluted }), /Forbidden prototype key/i);
    const metaGetter = { sub: {} };
    let getterCalled = false;
    Object.defineProperty(metaGetter.sub, 'x', { enumerable: true, get: () => { getterCalled = true; return 1; } });
    assert.throws(() => new ProceduralGraphNode({ meta: metaGetter }), /Accessor/i);
    assert.equal(getterCalled, false);
    const circular = {};
    circular.self = circular;
    assert.throws(() => new ProceduralGraphNode({ meta: circular }), /Circular/i);
    assert.throws(() => new ProceduralGraphNode({ id: 456 }), TypeError);
    assert.throws(() => new ProceduralGraphNode({ idPrefix: 789 }), TypeError);
    assert.throws(() => new ProceduralGraphNode({ name: 123 }), TypeError);

    // MEDIUM-4: setGraph() syncs seed/fps & evaluateAtFrame cache keys on (frame, seed, fps)
    const mNode = createProceduralGraphNode({
      seed: 1,
      fps: 60,
      graph: {
        schemaVersion: GRAPH_SCHEMA,
        id: 'sync_g',
        nodes: [{ id: 'w', op: 'waveSine', params: { amplitude: 1, frequency: 1, phase: 0, offset: 0 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
        edges: [],
      },
    });
    const v60 = mNode.evaluateAtFrame(15).outputs.w.value;
    mNode.fps = 30;
    const v30 = mNode.evaluateAtFrame(15).outputs.w.value;
    assert.notEqual(v30, v60, 'Mutating node.fps must invalidate evaluateAtFrame cache');
    mNode.setGraph({
      schemaVersion: GRAPH_SCHEMA,
      id: 'sync_g2',
      seed: 77,
      fps: 24,
      nodes: [{ id: 'w', op: 'waveSine', params: { amplitude: 1, frequency: 1, phase: 0, offset: 0 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
      edges: [],
    });
    assert.equal(mNode.seed, 77);
    assert.equal(mNode.fps, 24);
    assert.equal(mNode.getGraphSpec().seed, 77);
    assert.equal(mNode.getGraphSpec().fps, 24);

    // MEDIUM-5, MEDIUM-6, LOW-5: store save() direct getter/non-enum rejection, TypedArray rejection, .tmp cleanup on write error
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m8-qa-m56-'));
    const scenePath = path.join(tmpDir, 'scene.js');
    await fs.writeFile(scenePath, makeTempSceneSource(), 'utf8');
    try {
      const compStore = new CompositorSidecarStore({ workspaceRoot: tmpDir });
      const graphStore = new GraphSidecarStore({ workspaceRoot: tmpDir });

      await assert.rejects(() => compStore.save(scenePath, new Uint8Array(4)), /plain JSON object/i);
      await assert.rejects(() => graphStore.save(scenePath, new Uint8Array(4)), /plain JSON object/i);

      let compGetterHit = false;
      const compGetter = createDefaultCompositorSidecar(0);
      Object.defineProperty(compGetter, 'enabled', { enumerable: true, get: () => { compGetterHit = true; return true; } });
      await assert.rejects(() => compStore.save(scenePath, compGetter), /Accessor/i);
      assert.equal(compGetterHit, false);

      let graphGetterHit = false;
      const graphGetter = createDefaultGraphSidecar(0);
      Object.defineProperty(graphGetter, 'seed', { enumerable: true, get: () => { graphGetterHit = true; return 9; } });
      await assert.rejects(() => graphStore.save(scenePath, graphGetter), /Accessor/i);
      assert.equal(graphGetterHit, false);

      // Simulate write failure (monkey-patch fs.open on writeFile) and verify zero orphan .tmp files
      const origOpen = fs.open;
      fs.open = async (...args) => {
        const fh = await origOpen(...args);
        fh.writeFile = async () => { throw new Error('Simulated ENOSPC'); };
        return fh;
      };
      try {
        await assert.rejects(() => compStore.save(scenePath, createDefaultCompositorSidecar(0)), /ENOSPC/);
        await assert.rejects(() => graphStore.save(scenePath, createDefaultGraphSidecar(0)), /ENOSPC/);
      } finally {
        fs.open = origOpen;
      }
      const leftover = (await fs.readdir(tmpDir)).filter((f) => f.endsWith('.tmp'));
      assert.deepEqual(leftover, [], `Expected zero orphan .tmp files, found: ${leftover.join(', ')}`);

      // LOW-6: validate-asset uses resolveHttpStatus (TypeError -> 400, unexpected Error -> 500)
      let capturedStatus = null;
      const handler = createGraphRoutes({
        graphStore,
        sendJson: (_res, status) => { capturedStatus = status; },
        readRequestBody: async () => '{',
        verifyCollabRead: () => ({ ok: true }),
        verifyCreatorMutation: () => ({ ok: true, actorType: 'human' }),
        verifyHumanMutation: () => ({ ok: true, actorType: 'human' }),
        getActiveScenePath: () => scenePath,
      });
      await handler({ method: 'POST', headers: {} }, {}, '/api/graph/validate-asset');
      assert.equal(capturedStatus, 400);
      const handler500 = createGraphRoutes({
        graphStore,
        sendJson: (_res, status) => { capturedStatus = status; },
        readRequestBody: async () => { throw new Error('Unexpected IO boom'); },
        verifyCollabRead: () => ({ ok: true }),
        verifyCreatorMutation: () => ({ ok: true, actorType: 'human' }),
        verifyHumanMutation: () => ({ ok: true, actorType: 'human' }),
        getActiveScenePath: () => scenePath,
      });
      await handler500({ method: 'POST', headers: {} }, {}, '/api/graph/validate-asset');
      assert.equal(capturedStatus, 500);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

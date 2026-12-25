/**
 * W12-M4 (ADR-058): Pure-Node unit test suite for System 1 & System 8 backend
 * (`workspace-sidecar-store.js`, `workspace-routes.js`, and browser-safe `layout-guides-eval.js`).
 * Runs in CI `unit-matrix` (zero Chrome, zero FFmpeg, zero `startStudioServer`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import {
  WORKSPACE_SCHEMA,
  createDefaultWorkspaceSidecar,
  hasGroupCycle,
  validateWorkspaceSidecar,
  mergeWorkspacePatch,
  applyWorkspaceSidecar,
  computeAlignDeltas,
  computeDistributeDeltas,
  computeGridArrangeDeltas,
  computeGroupTransform,
  computeSmartGuides,
  computeSafeZoneRects,
  computeLayoutGridLines,
} from '../src/studio/w12/sidecars/layout-guides-eval.js';
import {
  resolveSceneSidecars,
  applySidecarsToScene,
} from '../src/render/headless-renderer.js';
import {
  WorkspaceSidecarStore,
  resolveWorkspaceSidecarPath,
} from '../src/studio/w12/workspace-sidecar-store.js';
import { createWorkspaceRoutes } from '../src/studio/w12/workspace-routes.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function mockReq(method, urlPath, headers = {}, bodyStr = '') {
  const req = Readable.from(bodyStr ? [Buffer.from(bodyStr, 'utf8')] : []);
  req.method = method;
  req.url = urlPath;
  req.headers = { ...headers };
  return req;
}

function mockRes() {
  const out = { statusCode: 200, headers: {}, body: '' };
  return {
    out,
    writeHead(code, hdrs = {}) {
      out.statusCode = code;
      out.headers = hdrs;
    },
    end(chunk = '') {
      out.body = String(chunk || '');
    },
    get json() {
      return out.body ? JSON.parse(out.body) : null;
    },
  };
}

describe('W12-M4: Browser-Safe layout-guides-eval.js', () => {
  it('stays 100% browser-safe with zero node:* imports, zero unseeded RNG, zero Georgia', async () => {
    const file = path.join(REPO_ROOT, 'src', 'studio', 'w12', 'sidecars', 'layout-guides-eval.js');
    const src = await fs.readFile(file, 'utf8');
    assert.equal(/from\s+['"]node:/.test(src), false);
    assert.equal(/\bMath\.random\s*\(/.test(src), false);
    assert.equal(/\bDate\.now\s*\(/.test(src), false);
    assert.equal(/\bGeorgia\b/i.test(src), false);
    assert.equal(/https?:\/\//i.test(src), false);
  });

  it('validates schema, nested groups, cycle detection, and prototype safety', () => {
    const def = createDefaultWorkspaceSidecar();
    assert.equal(def.schema, WORKSPACE_SCHEMA);
    assert.equal(def.seq, 0);

    const valid = validateWorkspaceSidecar({
      schema: WORKSPACE_SCHEMA,
      seq: 3,
      groups: [
        { id: 'g-root', name: 'Gốc'.normalize('NFD'), parentGroupId: null, memberNodeIds: ['a'] },
        { id: 'g-child', name: 'Con', parentGroupId: 'g-root', memberNodeIds: ['b'] },
      ],
      nodeStates: {
        a: { locked: true, hidden: false, zOrder: 10, label: 'Tiêu đề'.normalize('NFD'), pivot: { x: 0.5, y: 0.5, preset: 'MC' } },
      },
      selectionSets: [{ id: 's1', name: 'Tập 1', nodeIds: ['a', 'b'] }],
      guides: { unit: '%', locked: true, items: [{ id: 'gu1', axis: 'x', pos: 50 }] },
      layoutGrid: { preset: 'thirds', visible: true, snapToGrid: true, snapToGuides: true, snapToObjects: true, gridStep: 24 },
      safeZones: { editorial: true, titleSafe: true, actionSafe: false, rulerReserve: true, aspectCrop: '9:16' },
    });
    assert.equal(valid.groups[0].name, 'Gốc'.normalize('NFC'));
    assert.equal(valid.nodeStates.a.label, 'Tiêu đề'.normalize('NFC'));
    assert.equal(hasGroupCycle(valid.groups), false);

    // Self-cycle & 2-node cycle
    assert.equal(hasGroupCycle([{ id: 'g1', parentGroupId: 'g1' }]), true);
    assert.equal(hasGroupCycle([{ id: 'g1', parentGroupId: 'g2' }, { id: 'g2', parentGroupId: 'g1' }]), true);
    assert.throws(() => validateWorkspaceSidecar({
      groups: [
        { id: 'g1', name: 'A', parentGroupId: 'g2', memberNodeIds: [] },
        { id: 'g2', name: 'B', parentGroupId: 'g1', memberNodeIds: [] },
      ],
    }), /cyclic/i);

    // Dangling parent
    assert.throws(() => validateWorkspaceSidecar({
      groups: [{ id: 'g1', name: 'A', parentGroupId: 'missing', memberNodeIds: [] }],
    }), /missing parentGroupId/i);

    // Prototype pollution
    const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
    assert.throws(() => validateWorkspaceSidecar(polluted), /prototype|Forbidden/i);
    const pollutedStates = JSON.parse('{"nodeStates":{"__proto__":{"locked":true}}}');
    assert.throws(() => validateWorkspaceSidecar(pollutedStates), /prototype|Forbidden/i);

    // Unknown top-level key & bad schema
    assert.throws(() => validateWorkspaceSidecar({ unknownKey: 1 }), /Unknown key/i);
    assert.throws(() => validateWorkspaceSidecar({ schema: 'bad/v99' }), /Unsupported/i);
    assert.throws(() => validateWorkspaceSidecar({ guides: { unit: 'rem', items: [] } }), /guides\.unit/i);

    // Merge patch increments seq monotonically
    const merged = mergeWorkspacePatch(valid, { guides: { locked: false }, nodeStates: { a: { locked: false } } });
    assert.equal(merged.seq, 4);
    assert.equal(merged.guides.locked, false);
    assert.equal(merged.guides.unit, '%');
    assert.equal(merged.nodeStates.a.locked, false);
    assert.equal(merged.nodeStates.a.zOrder, 10);
  });

  it('solves all 6 align ops × 3 target modes accurately', () => {
    const nodes = [
      { id: 'a', bounds: { x: 100, y: 200, width: 100, height: 60 } },
      { id: 'b', bounds: { x: 400, y: 300, width: 200, height: 100 } },
    ];
    const dims = { width: 1920, height: 1080 };

    // selection mode (union: x=100..600 cx=350, y=200..400 cy=300)
    const selLeft = computeAlignDeltas(nodes, 'left', 'selection', null, dims);
    assert.deepEqual(selLeft, [{ id: 'a', dx: 0, dy: 0 }, { id: 'b', dx: -300, dy: 0 }]);
    const selCenterH = computeAlignDeltas(nodes, 'centerH', 'selection', null, dims);
    assert.equal(selCenterH[0].dx, 200);
    assert.equal(selCenterH[1].dx, -150);
    const selRight = computeAlignDeltas(nodes, 'right', 'selection', null, dims);
    assert.equal(selRight[0].dx, 400);
    assert.equal(selRight[1].dx, 0);
    const selTop = computeAlignDeltas(nodes, 'top', 'selection', null, dims);
    assert.equal(selTop[0].dy, 0);
    assert.equal(selTop[1].dy, -100);
    const selMiddle = computeAlignDeltas(nodes, 'middleV', 'selection', null, dims);
    assert.equal(selMiddle[0].dy, 70);
    assert.equal(selMiddle[1].dy, -50);
    const selBottom = computeAlignDeltas(nodes, 'bottom', 'selection', null, dims);
    assert.equal(selBottom[0].dy, 140);
    assert.equal(selBottom[1].dy, 0);

    // canvas mode
    const cLeft = computeAlignDeltas(nodes, 'left', 'canvas', null, dims);
    assert.equal(cLeft[0].dx, -100);
    assert.equal(cLeft[1].dx, -400);
    const cCenterH = computeAlignDeltas(nodes, 'centerH', 'canvas', null, dims);
    assert.equal(cCenterH[0].dx, 810);
    const cRight = computeAlignDeltas(nodes, 'right', 'canvas', null, dims);
    assert.equal(cRight[1].dx, 1320);
    const cTop = computeAlignDeltas(nodes, 'top', 'canvas', null, dims);
    assert.equal(cTop[0].dy, -200);
    const cMiddle = computeAlignDeltas(nodes, 'middleV', 'canvas', null, dims);
    assert.equal(cMiddle[0].dy, 310);
    const cBottom = computeAlignDeltas(nodes, 'bottom', 'canvas', null, dims);
    assert.equal(cBottom[1].dy, 680);

    // keyObject mode ('b' is key: x=400..600 cx=500, y=300..400 cy=350)
    const kLeft = computeAlignDeltas(nodes, 'left', 'keyObject', 'b', dims);
    assert.equal(kLeft[0].dx, 300);
    assert.equal(kLeft[1].dx, 0);
    const kCenterH = computeAlignDeltas(nodes, 'centerH', 'keyObject', 'b', dims);
    assert.equal(kCenterH[0].dx, 350);
    const kRight = computeAlignDeltas(nodes, 'right', 'keyObject', 'b', dims);
    assert.equal(kRight[0].dx, 400);
    const kTop = computeAlignDeltas(nodes, 'top', 'keyObject', 'b', dims);
    assert.equal(kTop[0].dy, 100);
    const kMiddle = computeAlignDeltas(nodes, 'middleV', 'keyObject', 'b', dims);
    assert.equal(kMiddle[0].dy, 120);
    const kBottom = computeAlignDeltas(nodes, 'bottom', 'keyObject', 'b', dims);
    assert.equal(kBottom[0].dy, 140);

    assert.throws(() => computeAlignDeltas(nodes, 'diagonal'), RangeError);
  });

  it('solves H/V distribute, fixed-gap spacing, and row/column/grid arrange', () => {
    const nodes = [
      { id: 'n1', bounds: { x: 100, y: 100, width: 100, height: 40 } },
      { id: 'n2', bounds: { x: 240, y: 160, width: 100, height: 40 } },
      { id: 'n3', bounds: { x: 700, y: 500, width: 100, height: 40 } },
    ];
    // Equal distribute H: total span 100..800 = 700, total width = 300, gap = 200 -> n2 at x=400 (dx=+160)
    const distH = computeDistributeDeltas(nodes, 'h', null);
    assert.equal(distH[1].dx, 160);
    assert.equal(distH[0].dx, 0);
    assert.equal(distH[2].dx, 0);

    // Fixed gap V = 20: n1 y=100, n2 y=160 (dy=0), n3 y=220 (dy=-280)
    const gapV = computeDistributeDeltas(nodes, 'v', 20);
    assert.equal(gapV[0].dy, 0);
    assert.equal(gapV[1].dy, 0);
    assert.equal(gapV[2].dy, -280);

    // Arrange row / column / grid
    const row = computeGridArrangeDeltas(nodes, { mode: 'row', gapX: 20, originX: 0, originY: 0 });
    assert.equal(row[0].dx, -100);
    assert.equal(row[1].dx, -120);
    assert.equal(row[2].dx, -460);

    const col = computeGridArrangeDeltas(nodes, { mode: 'column', gapY: 10, originX: 0, originY: 0 });
    assert.equal(col[1].dy, -110);
    assert.equal(col[2].dy, -400);

    const four = [
      { id: 'a', bounds: { x: 0, y: 0, width: 100, height: 50 } },
      { id: 'b', bounds: { x: 0, y: 0, width: 100, height: 50 } },
      { id: 'c', bounds: { x: 0, y: 0, width: 100, height: 50 } },
      { id: 'd', bounds: { x: 0, y: 0, width: 100, height: 50 } },
    ];
    const grid = computeGridArrangeDeltas(four, { mode: 'grid', columns: 2, gapX: 10, gapY: 20, originX: 50, originY: 60 });
    assert.deepEqual(grid[0], { id: 'a', dx: 50, dy: 60 });
    assert.deepEqual(grid[1], { id: 'b', dx: 160, dy: 60 });
    assert.deepEqual(grid[2], { id: 'c', dx: 50, dy: 130 });
    assert.deepEqual(grid[3], { id: 'd', dx: 160, dy: 130 });
  });

  it('computes proportional group transform around pivot with aspect lock', () => {
    const nodes = [
      { id: 'a', x: 100, y: 100, scaleX: 1, scaleY: 1, rotation: 0, bounds: { x: 100, y: 100, width: 100, height: 100 } },
      { id: 'b', x: 300, y: 100, scaleX: 1, scaleY: 1, rotation: 0, bounds: { x: 300, y: 100, width: 100, height: 100 } },
    ];
    // Pivot TL (100,100), scale 2x preserving aspect -> 'a' center moves from 150 to 200 (+50), 'b' center from 350 to 600 (+250)
    const scaled = computeGroupTransform(nodes, { scaleX: 2, scaleY: 1.2, pivot: 'TL', preserveAspect: true });
    assert.equal(scaled[0].scaleX, 2);
    assert.equal(scaled[0].scaleY, 2);
    assert.equal(scaled[0].dx, 50);
    assert.equal(scaled[1].dx, 250);

    // Deterministic rotation 90deg around custom pivot
    const rot = computeGroupTransform(nodes, { rotationDeg: 90, pivot: { x: 150, y: 150 } });
    assert.equal(rot[0].dx, 0);
    assert.equal(rot[0].dy, 0);
    assert.equal(rot[0].rotation, 90);
    assert.equal(rot[1].dx, -200);
    assert.equal(rot[1].dy, 200);
  });

  it('detects smart guide snaps, equal spacing, safe zones, crop masks, and grid presets', () => {
    const moving = { x: 907, y: 400, width: 100, height: 100 }; // cx=957 -> snaps +3 to 960 center!
    const snap = computeSmartGuides(moving, [], { unit: 'px', items: [{ id: 'g1', axis: 'y', pos: 402 }] }, { width: 1920, height: 1080 }, 6);
    assert.equal(snap.dx, 3);
    assert.equal(snap.dy, 2);
    assert.ok(snap.lines.some((l) => l.kind === 'center' && l.axis === 'x'));
    assert.ok(snap.lines.some((l) => l.kind === 'guide' && l.axis === 'y'));

    // Equal spacing pill detection
    const sibs = [
      { id: 'left', bounds: { x: 100, y: 200, width: 100, height: 100 } }, // right=200
      { id: 'right', bounds: { x: 500, y: 200, width: 100, height: 100 } }, // left=500
    ];
    const mid = { x: 300, y: 200, width: 100, height: 100 }; // left gap=100, right gap=100
    const sp = computeSmartGuides(mid, sibs, null, { width: 1920, height: 1080 }, 6);
    assert.ok(sp.lines.some((l) => l.kind === 'spacing' && l.label === '100px'));

    const zones = computeSafeZoneRects({ width: 1920, height: 1080 }, {
      editorial: true, titleSafe: true, actionSafe: true, rulerReserve: true, aspectCrop: '9:16',
    });
    assert.equal(zones.rects.length, 4);
    assert.equal(zones.rects.find((r) => r.id === 'rulerReserve').y, 948);
    assert.equal(zones.cropMask.aspect, '9:16');
    assert.equal(zones.cropMask.width, 607.5);

    assert.equal(computeLayoutGridLines({ width: 1920, height: 1080 }, 'thirds').length, 4);
    assert.equal(computeLayoutGridLines({ width: 1920, height: 1080 }, 'golden').length, 4);
    assert.equal(computeLayoutGridLines({ width: 1920, height: 1080 }, 'columns12').length, 13);
    assert.equal(computeLayoutGridLines({ width: 1920, height: 1080 }, 'split50').length, 2);
    assert.equal(computeLayoutGridLines({ width: 1920, height: 1080 }, 'split6040').length, 2);
    assert.equal(computeLayoutGridLines({ width: 1920, height: 1080 }, 'mathStage').length, 5);
  });
});

describe('W12-M4: WorkspaceSidecarStore Security, Concurrency & Route Auth Matrix', () => {
  it('supports CRUD, optimistic locking (409), containment, symlink/hardlink rejection, and case-insensitive .fremion/ checks', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w12m4-store-'));
    try {
      const sceneDir = path.join(tmp, 'scene-a');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

      const store = new WorkspaceSidecarStore({ workspaceRoot: tmp });
      const loaded0 = await store.load(scenePath);
      assert.equal(loaded0.workspace.seq, 0);

      const saved1 = await store.save(scenePath, {
        groups: [{ id: 'g1', name: 'Nhóm chính', parentGroupId: null, memberNodeIds: ['n1', 'n2'] }],
        guides: { unit: 'px', locked: false, items: [{ id: 'gu1', axis: 'x', pos: 960 }] },
      }, { expectedSeq: 0 });
      assert.equal(saved1.workspace.seq, 1);

      // Optimistic conflict 409
      await assert.rejects(
        () => store.patch(scenePath, { guides: { locked: true } }, { expectedSeq: 0 }),
        (err) => err.statusCode === 409 && err.currentSeq === 1,
      );

      const patched2 = await store.patch(scenePath, { guides: { locked: true } }, { expectedSeq: 1 });
      assert.equal(patched2.workspace.seq, 2);
      assert.equal(patched2.workspace.guides.locked, true);
      assert.equal(patched2.workspace.guides.items.length, 1);

      const reset3 = await store.reset(scenePath, { expectedSeq: 2 });
      assert.equal(reset3.workspace.seq, 3);
      assert.equal(reset3.workspace.groups.length, 0);

      // Containment / traversal / case-insensitive .fremion/ & manifest rejection
      assert.throws(() => resolveWorkspaceSidecarPath(path.join(tmp, '..', 'escape.js'), tmp), (err) => err.statusCode === 403);
      assert.throws(() => resolveWorkspaceSidecarPath(path.join(tmp, '.FREMION', 'scene.js'), tmp), (err) => err.statusCode === 403);
      assert.throws(() => resolveWorkspaceSidecarPath(path.join(tmp, 'fremion.project.json'), tmp), (err) => err.statusCode === 403);
      assert.throws(() => resolveWorkspaceSidecarPath(path.join(tmp, 'CON.js'), tmp), (err) => err.statusCode === 403);

      // Hardlink rejection
      const wsFile = path.join(sceneDir, 'scene.workspace.json');
      const hardlinkPath = path.join(sceneDir, 'scene.hardlink.json');
      await fs.link(wsFile, hardlinkPath);
      await assert.rejects(() => store.load(scenePath), (err) => err.statusCode === 403);
      await fs.unlink(hardlinkPath);

      // Symlink rejection (skip gracefully if host disallows file symlinks)
      const outside = path.join(tmp, 'outside.json');
      await fs.writeFile(outside, '{}', 'utf8');
      const symSceneDir = path.join(tmp, 'scene-sym');
      await fs.mkdir(symSceneDir, { recursive: true });
      const symScene = path.join(symSceneDir, 'scene.js');
      await fs.writeFile(symScene, 'export default {};\n', 'utf8');
      let symlinkCreated = false;
      try {
        await fs.symlink(outside, path.join(symSceneDir, 'scene.workspace.json'));
        symlinkCreated = true;
      } catch {
        symlinkCreated = false;
      }
      if (symlinkCreated) {
        await assert.rejects(() => store.load(symScene), (err) => err.statusCode === 403);
      }

      // Route auth matrix + If-Match 409 + SSE broadcast
      const events = [];
      const handleRoute = createWorkspaceRoutes({
        workspaceStore: store,
        sendJson(res, status, payload) {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        },
        async readRequestBody(req) {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          return Buffer.concat(chunks).toString('utf8');
        },
        verifyCollabRead(req) {
          return req.headers['x-role'] ? { ok: true } : { ok: false, status: 403, error: 'read denied' };
        },
        verifyCreatorMutation(req) {
          return ['human', 'agent'].includes(req.headers['x-role'])
            ? { ok: true, actorType: req.headers['x-role'] }
            : { ok: false, status: 403, error: 'creator denied' };
        },
        verifyHumanMutation(req) {
          return req.headers['x-role'] === 'human'
            ? { ok: true }
            : { ok: false, status: 403, error: 'human only' };
        },
        getActiveScenePath: () => scenePath,
        broadcastSse: (evt, data) => events.push({ evt, data }),
      });

      // Unauth GET denied
      const rUnauth = mockRes();
      await handleRoute(mockReq('GET', '/api/workspace'), rUnauth, '/api/workspace');
      assert.equal(rUnauth.out.statusCode, 403);

      // Agent PATCH allowed + SSE emitted
      const rPatch = mockRes();
      await handleRoute(
        mockReq('PATCH', '/api/workspace', { 'x-role': 'agent', 'if-match': '"3"' }, JSON.stringify({ safeZones: { editorial: true } })),
        rPatch,
        '/api/workspace',
      );
      assert.equal(rPatch.out.statusCode, 200);
      assert.equal(rPatch.json.workspace.seq, 4);
      assert.equal(events.at(-1).evt, 'workspace-updated');
      assert.equal(events.at(-1).data.lastAuthor, 'agent');

      // Stale If-Match returns 409
      const rConflict = mockRes();
      await handleRoute(
        mockReq('PATCH', '/api/workspace', { 'x-role': 'human', 'if-match': '"2"' }, JSON.stringify({ safeZones: { titleSafe: true } })),
        rConflict,
        '/api/workspace',
      );
      assert.equal(rConflict.out.statusCode, 409);

      // Agent DELETE rejected (human-only destructive reset)
      const rDelAgent = mockRes();
      await handleRoute(mockReq('DELETE', '/api/workspace', { 'x-role': 'agent' }), rDelAgent, '/api/workspace');
      assert.equal(rDelAgent.out.statusCode, 403);

      // Human DELETE succeeds
      const rDelHuman = mockRes();
      await handleRoute(mockReq('DELETE', '/api/workspace', { 'x-role': 'human', 'if-match': '"4"' }), rDelHuman, '/api/workspace');
      assert.equal(rDelHuman.out.statusCode, 200);
      assert.equal(rDelHuman.json.workspace.seq, 5);

      // Strict If-Match rejects empty, hex, float, scientific, and signed strings with 400
      for (const badHeader of ['', '   ', '"0x1"', '0x1', '"1.0"', '"1e2"', '"+1"', '"abc"', 'W/""']) {
        const rBad = mockRes();
        await handleRoute(
          mockReq('PATCH', '/api/workspace', { 'x-role': 'human', 'if-match': badHeader }, JSON.stringify({ safeZones: { editorial: true } })),
          rBad,
          '/api/workspace',
        );
        assert.equal(rBad.out.statusCode, 400, `Expected 400 for If-Match: ${JSON.stringify(badHeader)}, got ${rBad.out.statusCode}`);
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('rejects raw ../.fremion traversal, symlink-inside-root, reserved stage ids, and control chars', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m4-sec-'));
    try {
      const rootDir = path.join(tmp, 'root');
      const realSub = path.join(rootDir, 'scenes', 'real');
      const linkParent = path.join(rootDir, 'scenes', 'link');
      await fs.mkdir(realSub, { recursive: true });
      const sceneFile = path.join(realSub, 'scene.js');
      await fs.writeFile(sceneFile, 'export default {};\n', 'utf8');

      // Raw .. traversal and .fremion/../ MUST be rejected BEFORE path.resolve
      // (Use string concat instead of path.join because path.join collapses '..' itself!)
      assert.throws(() => resolveWorkspaceSidecarPath(`${rootDir}${path.sep}scenes${path.sep}real${path.sep}..${path.sep}real${path.sep}scene.js`, rootDir), /traversal/i);
      assert.throws(() => resolveWorkspaceSidecarPath(`${rootDir}${path.sep}.fremion${path.sep}..${path.sep}scenes${path.sep}real${path.sep}scene.js`, rootDir), /protected/i);
      assert.throws(() => resolveWorkspaceSidecarPath(`${rootDir}${path.sep}.FREMION${path.sep}scene.js`, rootDir), /protected/i);

      // Symlinked directory pointing INSIDE realRoot MUST be rejected BEFORE canonicalizePath
      await fs.symlink(realSub, linkParent, process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(() => resolveWorkspaceSidecarPath(path.join(linkParent, 'scene.js'), rootDir), /symlink|symbolic link/i);

      // nodeStates rejects stage_root, stage_hud, and ASCII control chars
      assert.throws(() => validateWorkspaceSidecar({ nodeStates: { stage_root: { locked: true } } }), /Reserved stage id/i);
      assert.throws(() => validateWorkspaceSidecar({ nodeStates: { stage_hud: { hidden: true } } }), /Reserved stage id/i);
      assert.throws(() => validateWorkspaceSidecar({ nodeStates: { 'bad\x07id': { hidden: true } } }), /control characters/i);
      assert.throws(() => validateWorkspaceSidecar({ nodeStates: { 'bad\nid': { hidden: true } } }), /control characters/i);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('scales non-1080p smart guides/safe zones, honors null/0 coercion, gridStep>=8, and headless parity', async () => {
    // Proportional non-1080p (1280x720) safe targets
    const sg720 = computeSmartGuides(
      { id: 'n', x: 78, y: 100, width: 100, height: 60 },
      [],
      null,
      { width: 1280, height: 720 },
      6,
    );
    // 120/1920 * 1280 = 80
    assert.equal(sg720.dx, 2);
    assert.ok(sg720.lines.some((l) => l.axis === 'x' && l.pos === 80 && l.kind === 'safe'));

    const sz720 = computeSafeZoneRects({ width: 1280, height: 720 }, { editorial: true, rulerReserve: true });
    assert.equal(sz720.rects.find((r) => r.id === 'editorial').label, 'Editorial 80×53');
    assert.equal(sz720.rects.find((r) => r.id === 'rulerReserve').label, 'Timeline Ruler y≤632');

    // scaleY: null must be treated as omitted (inherits scaleX=2, NOT 0!)
    const grp = computeGroupTransform(
      [{ id: 'a', x: 100, y: 100, scaleX: 1, scaleY: 1, rotation: 0, width: 40, height: 40 }],
      { scaleX: 2, scaleY: null, rotationDeg: null },
    );
    assert.equal(grp[0].scaleX, 2);
    assert.equal(grp[0].scaleY, 2);
    assert.equal(grp[0].rotation, 0);

    // gapX: 0 must be honored (not defaulted to 32), gapY: null defaults to 32
    const arr = computeGridArrangeDeltas(
      [
        { id: 'a', x: 0, y: 0, width: 50, height: 40 },
        { id: 'b', x: 200, y: 0, width: 50, height: 40 },
      ],
      { mode: 'row', gapX: 0, gapY: null },
    );
    assert.equal(arr[0].dx, 0);
    assert.equal(arr[1].dx, -150);

    // gridStep min = 8 works even with preset: 'none'
    assert.throws(() => validateWorkspaceSidecar({ layoutGrid: { gridStep: 4 } }), /gridStep/i);
    const validGrid = validateWorkspaceSidecar({ layoutGrid: { preset: 'none', visible: true, gridStep: 12 } });
    assert.equal(validGrid.layoutGrid.gridStep, 12);
    const lines12 = computeLayoutGridLines({ width: 120, height: 60 }, 'none', 12);
    assert.ok(lines12.some((l) => l.axis === 'x' && l.pos === 12 && l.kind === 'grid'));
    assert.ok(lines12.some((l) => l.axis === 'y' && l.pos === 24 && l.kind === 'grid'));

    // applyWorkspaceSidecar + headless resolveSceneSidecars / applySidecarsToScene parity
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m4-parity-'));
    try {
      const scenePath = path.join(tmp, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');
      const wsDoc = validateWorkspaceSidecar({
        schema: WORKSPACE_SCHEMA,
        seq: 2,
        groups: [
          { id: 'g1', name: 'Parent', parentGroupId: null, memberNodeIds: ['child_by_group'], hidden: true },
        ],
        nodeStates: {
          direct_hidden: { hidden: true },
          raised_node: { zOrder: 42 },
        },
      });
      await fs.writeFile(path.join(tmp, 'scene.workspace.json'), JSON.stringify(wsDoc, null, 2), 'utf8');

      const resolved = await resolveSceneSidecars(scenePath);
      assert.equal(resolved.workspaceSource, 'auto');
      assert.ok(resolved.workspaceSha256 && resolved.workspaceSha256.length === 64);

      const nDirect = { id: 'direct_hidden', visible: true, zIndex: 1 };
      const nGroup = { id: 'child_by_group', visible: true, zIndex: 2 };
      const nRaised = { id: 'raised_node', visible: true, zIndex: 3 };
      const fakeStage = { root: { id: 'stage_root', children: [nDirect, nGroup, nRaised] }, hud: { id: 'stage_hud', children: [] } };

      applySidecarsToScene(fakeStage, null, { workspace: resolved.workspace });
      assert.equal(nDirect.visible, false);
      assert.equal(nGroup.visible, false);
      assert.equal(nRaised.visible, true);
      assert.equal(nRaised.zIndex, 42);

      // Idempotent unhide restores original baseline visibility
      applyWorkspaceSidecar(fakeStage, createDefaultWorkspaceSidecar(3));
      assert.equal(nDirect.visible, true);
      assert.equal(nGroup.visible, true);

      // Content-deleted node (__fm_content_deleted) MUST NOT be resurrected by workspace unhide
      const nDeleted = {
        id: 'deleted_by_content',
        visible: false,
        _initialState: { visible: false },
        _updaters: [{ id: '__fm_content_deleted', priority: 1e9, fn: (n) => { n.visible = false; } }],
        _domElement: { style: { display: 'none' } },
      };
      const fakeStage2 = { root: { id: 'stage_root', children: [nDeleted] }, hud: { id: 'stage_hud', children: [] } };
      nDeleted._fmWorkspaceBaseVisible = true; // even if base visibility was originally true
      applyWorkspaceSidecar(fakeStage2, validateWorkspaceSidecar({ nodeStates: { deleted_by_content: { hidden: false } } }));
      assert.equal(nDeleted.visible, false);
      assert.equal(nDeleted._initialState.visible, false);
      assert.equal(nDeleted._domElement.style.display, 'none');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

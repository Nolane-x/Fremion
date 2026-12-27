/**
 * W10-M1 / ADR-043 Verification Suite (Pure-Node, Zero Chrome/FFmpeg):
 * 1. CollabStore (atomic <scene>.collab.json, max-100 undo/redo + rollback, annotations/replies,
 *    proposals state machine, 500-msg thread, TTL presence, corrupt JSON, prototype pollution).
 * 2. Session Auto-Discovery (isolated temp registry, dead-PID pruning, 0o600 POSIX perms, teardown).
 * 3. Studio HTTP Server Collab/Assets/Templates/Auto-Repair/Security/SSE E2E.
 * 4. Real `bin/fremion-mcp.js` spawned over stdio JSON-RPC 2.0 against a live Studio server.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CollabStore, COLLAB_CATEGORIES } from '../src/studio/collab-store.js';
import {
  discoverStudioSession,
  isPidAlive,
  listStudioSessions,
  registerStudioSession,
  unregisterStudioSession,
} from '../src/studio/session-discovery.js';
import { PROJECT_TEMPLATES } from '../src/studio/collab-helpers.js';
import * as studioServerMod from '../src/studio/server.js';
import { auditSceneGeometry } from '../src/qa/visual-auditor.js';
import { Composition, resolveSceneMetadata } from '../src/core/composition.js';
import { Timeline } from '../src/core/timeline.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
const launchStudioHttp = studioServerMod.startStudioServer;

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeTestSceneSource({ id = 'w10m1-test-scene', overlap = false } = {}) {
  const secondY = overlap ? -120 : 80;
  return `import { PALETTE, TextNode, MathExpr, TimelineRuler } from ${JSON.stringify(INDEX_URL)};

export const id = ${JSON.stringify(id)};
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 120;

export async function setup(ctx) {
  const { stage, timeline } = ctx;
  const heading = new TextNode({
    id: 'heading',
    text: 'Tiêu đề thử nghiệm'.normalize('NFC'),
    x: 0,
    y: -140,
    fontSize: 44,
    color: PALETTE.inkPure,
    opacity: 1,
  });
  const equation = new MathExpr({
    id: 'equation',
    latex: 'f(x) = x^2',
    x: 0,
    y: ${secondY},
    fontSize: 40,
    color: PALETTE.ink,
    opacity: 1,
  });
  const ruler = new TimelineRuler({
    id: 'test_ruler',
    timeline,
    durationSec: 2.0,
    chapters: [{ title: 'CHƯƠNG 1'.normalize('NFC'), time: 0 }],
  });
  stage.add(heading, equation);
  stage.addHud(ruler);
  timeline.sfx('chime', { at: 0.1, gain: 0.3, seed: 101 });
}

export function evaluate() {}

export default { id, width, height, fps, durationInFrames, setup, evaluate };
`;
}

function findUnreachablePid() {
  for (const candidate of [999_999, 888_888, 777_777, 654_321]) {
    if (!isPidAlive(candidate)) return candidate;
  }
  return 999_999;
}

describe('W10-M1: CollabStore unit & persistence', () => {
  it('supports annotations, replies, proposals state machine, messages cap, presence TTL, and atomic reload', async () => {
    await withTempDir('fremion-collab-store-', async (dir) => {
      const scenePath = path.join(dir, 'demo.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');

      let fakeNow = 100_000;
      const store = new CollabStore(scenePath, { now: () => fakeNow, maxMessages: 5, maxHistory: 100 });
      await store.load();

      assert.equal(COLLAB_CATEGORIES.length, 6);

      // NFC normalization + annotation + reply
      const nfdText = 'Đạo hàm tiếng Việt'.normalize('NFD');
      const ann = store.addAnnotation({
        author: { role: 'human', name: 'Creator' },
        frame: 42,
        timeSec: 0.7,
        worldX: 120,
        worldY: -40,
        nodeId: 'heading',
        text: nfdText,
        category: 'layout',
      });
      assert.equal(ann.text, nfdText.normalize('NFC'));
      assert.equal(ann.status, 'open');

      const reply = store.replyAnnotation(ann.id, {
        author: { role: 'agent', name: 'Claude' },
        text: 'Đã ghi nhận điều chỉnh bố cục'.normalize('NFD'),
      });
      assert.equal(reply.annotationId, ann.id);
      assert.equal(store.getAnnotation(ann.id).replies.length, 1);

      store.updateAnnotation(ann.id, { status: 'in_progress' });
      assert.equal(store.listAnnotations({ status: 'in_progress', category: 'layout' }).length, 1);

      // Proposal state machine & strict invalid transition rejection
      const prop = store.createProposal({
        author: { role: 'agent', name: 'Claude' },
        title: 'Shift heading up',
        rationale: 'Avoid overlap',
        target: 'layout',
        patch: { version: 1, nodes: { heading: { x: 0, y: -220 } } },
        previewSummary: 'Move heading -> (0, -220)',
        annotationId: ann.id,
      });
      assert.equal(prop.status, 'pending');

      const approved = store.markProposalStatus(prop.id, 'approved', {
        decidedBy: { role: 'human', name: 'Creator' },
        note: 'LGTM',
      });
      assert.equal(approved.status, 'approved');
      assert.throws(
        () => store.markProposalStatus(prop.id, 'rejected', { decidedBy: { role: 'human', name: 'Creator' } }),
        /Invalid proposal state transition/,
      );

      // Messages capped at maxMessages (5)
      for (let i = 1; i <= 7; i++) {
        store.postMessage({ author: { role: 'human', name: 'Creator' }, text: `msg ${i}`, kind: 'chat' });
      }
      const msgs = store.listMessages({ limit: 5 });
      assert.equal(msgs.length, 5);
      assert.equal(msgs[0].text, 'msg 3');
      assert.equal(msgs[4].text, 'msg 7');

      // Presence TTL expiry
      store.updatePresence({ id: 'agent_1', role: 'agent', name: 'Claude', activeFrame: 12, status: 'inspecting' });
      assert.equal(store.getActivePresence(fakeNow, 30_000).length, 1);
      fakeNow += 31_000;
      assert.equal(store.getActivePresence(fakeNow, 30_000).length, 0);

      // Atomic persist & reload
      await store.save();
      const reloaded = new CollabStore(scenePath, { now: () => fakeNow });
      await reloaded.load();
      assert.equal(reloaded.listAnnotations().length, 1);
      assert.equal(reloaded.listProposals().length, 1);
      assert.equal(reloaded.listProposals()[0].status, 'approved');
      assert.equal(reloaded.listMessages().length, 5);

      // Delete annotation
      reloaded.deleteAnnotation(ann.id);
      assert.equal(reloaded.listAnnotations().length, 0);
    });
  });

  it('enforces max-100 undo/redo cap, clears redo on branch, and rolls back cursor on callback error', async () => {
    const store = new CollabStore(null, { maxHistory: 100 });
    for (let i = 1; i <= 105; i++) {
      store.recordHistory({
        actor: { role: 'human', name: 'Creator' },
        summary: `Edit ${i}`,
        target: 'layout',
        before: { layout: { version: 1, nodes: { a: { x: i - 1 } }, waypoints: {} } },
        after: { layout: { version: 1, nodes: { a: { x: i } }, waypoints: {} } },
      });
    }
    const hist = store.getHistory();
    assert.equal(hist.total, 100);
    assert.equal(hist.cursor, 100);
    assert.equal(hist.entries[0].summary, 'Edit 6');

    const u1 = store.undo();
    assert.equal(u1.restorePayload.layout.nodes.a.x, 104);
    assert.equal(store.getHistory().canRedo, true);

    // Branching clears redo stack
    store.recordHistory({
      actor: { role: 'agent', name: 'Claude' },
      summary: 'Branch edit',
      target: 'layout',
      before: { layout: { version: 1, nodes: { a: { x: 104 } }, waypoints: {} } },
      after: { layout: { version: 1, nodes: { a: { x: 999 } }, waypoints: {} } },
    });
    assert.equal(store.getHistory().canRedo, false);

    // Async callback failure rolls back cursor
    await assert.rejects(
      () => store.undo(async () => {
        throw new Error('Disk write failed');
      }),
      /Disk write failed/,
    );
    assert.equal(store.getHistory().cursor, 100);
    assert.equal(store.getHistory().canRedo, false);
  });

  it('rejects corrupted JSON, invalid inputs, and prototype pollution keys loudly', async () => {
    await withTempDir('fremion-collab-corrupt-', async (dir) => {
      const scenePath = path.join(dir, 'corrupt.js');
      await fs.writeFile(scenePath, makeTestSceneSource(), 'utf8');
      await fs.writeFile(path.join(dir, 'corrupt.collab.json'), '{not-valid-json', 'utf8');

      const store = new CollabStore(scenePath);
      await assert.rejects(() => store.load(), /Corrupted collab sidecar/);

      const mem = new CollabStore(null);
      assert.throws(
        () => mem.addAnnotation({ author: { role: 'human', name: 'U' }, frame: -1, text: 'hi' }),
        /integer >= 0/,
      );
      assert.throws(
        () => mem.addAnnotation({ author: { role: 'human', name: 'U' }, frame: 0, text: '   ' }),
        /must not be empty/,
      );
      assert.throws(
        () => mem.addAnnotation({ author: { role: 'human', name: 'U' }, frame: 0, text: 'ok', category: 'invalid' }),
        /Invalid annotation category/,
      );

      const pollutedPatch = JSON.parse('{"version":1,"nodes":{"__proto__":{"x":1}}}');
      assert.throws(
        () => mem.createProposal({
          author: { role: 'agent', name: 'AI' },
          title: 'Bad',
          target: 'layout',
          patch: pollutedPatch,
        }),
        /Forbidden/,
      );

      // Whitespace frame filter must throw 400 (never silently coerce to frame=0)
      assert.throws(() => mem.listAnnotations({ frame: '   ' }), /Invalid annotation frame filter/);
      assert.throws(() => mem.listAnnotations({ frame: -1 }), /Invalid annotation frame filter/);

      // Empty or invalid annotation patch must throw 400
      assert.throws(
        () => mem.createProposal({ author: { role: 'agent', name: 'AI' }, title: 'Empty ann', target: 'annotation', patch: {} }),
        /must not be empty/,
      );
      assert.throws(
        () => mem.createProposal({ author: { role: 'agent', name: 'AI' }, title: 'Bad act', target: 'annotation', patch: { action: 'nuke' } }),
        /Invalid annotation patch action/,
      );

      // Truncated history on load preserves relative historyCursor (canRedo)
      const bigScene = path.join(dir, 'big-hist.js');
      await fs.writeFile(bigScene, makeTestSceneSource(), 'utf8');
      const writer = new CollabStore(bigScene, { maxHistory: 10 });
      for (let i = 1; i <= 5; i++) {
        writer.recordHistory({ actor: { role: 'human', name: 'H' }, summary: `E${i}`, target: 'layout', before: { x: i - 1 }, after: { x: i } });
      }
      writer.undo(); // cursor=4 (before E5)
      await writer.save();
      const truncLoader = new CollabStore(bigScene, { maxHistory: 3 });
      await truncLoader.load();
      assert.equal(truncLoader.getHistory().total, 3);
      assert.equal(truncLoader.getHistory().cursor, 2);
      assert.equal(truncLoader.getHistory().canRedo, true);
    });
  });
});

describe('W10-M1: Session Auto-Discovery Registry', () => {
  it('registers, prunes dead PIDs, discovers best match, checks POSIX 0o600, and unregisters cleanly', async () => {
    await withTempDir('fremion-session-reg-', async (dir) => {
      const registryPath = path.join(dir, 'studio-sessions.json');
      const deadPid = findUnreachablePid();

      await fs.writeFile(
        registryPath,
        JSON.stringify({
          version: 1,
          sessions: [{ pid: deadPid, url: 'http://127.0.0.1:49999', startedAt: 1 }],
        }),
        'utf8',
      );

      const s1 = await registerStudioSession(
        {
          pid: process.pid,
          url: 'http://127.0.0.1:4173',
          workspaceRoot: path.join(dir, 'ws1'),
          scenePath: path.join(dir, 'ws1', 'scenes', 'a.js'),
          agentToken: 'tok_a_12345678',
          startedAt: 1000,
        },
        { registryPath },
      );
      assert.equal(s1.url, 'http://127.0.0.1:4173');

      if (process.platform !== 'win32') {
        const st = await fs.stat(registryPath);
        assert.equal(st.mode & 0o777, 0o600);
      }

      const s2 = await registerStudioSession(
        {
          pid: process.pid,
          url: 'http://127.0.0.1:4174',
          workspaceRoot: path.join(dir, 'ws2'),
          scenePath: path.join(dir, 'ws2', 'scenes', 'b.js'),
          agentToken: 'tok_b_12345678',
          startedAt: 2000,
        },
        { registryPath },
      );
      assert.equal(s2.port, 4174);

      const alive = await listStudioSessions({ registryPath });
      assert.equal(alive.length, 2);
      assert.equal(alive.some((s) => s.pid === deadPid), false);

      const foundByScene = await discoverStudioSession(
        { scenePath: path.join(dir, 'ws1', 'scenes', 'a.js') },
        { registryPath },
      );
      assert.equal(foundByScene?.url, 'http://127.0.0.1:4173');

      const foundByWorkspace = await discoverStudioSession(
        { workspaceRoot: path.join(dir, 'ws2') },
        { registryPath },
      );
      assert.equal(foundByWorkspace?.url, 'http://127.0.0.1:4174');

      await unregisterStudioSession('http://127.0.0.1:4173', { registryPath });
      assert.equal((await listStudioSessions({ registryPath })).length, 1);

      await unregisterStudioSession('http://127.0.0.1:4174', { registryPath });
      assert.equal((await listStudioSessions({ registryPath })).length, 0);
      await assert.rejects(() => fs.stat(registryPath), /ENOENT/);
    });
  });
});

describe('W10-M1: Studio HTTP Collab, Auto-Repair, Assets, Templates & Security', () => {
  it('enforces CSRF, Origin, desktopToken/agentToken, size limits, prototype pollution, and full Undo/Redo + SSE round-trip', async () => {
    await withTempDir('fremion-studio-collab-', async (dir) => {
      const scenePath = path.join(dir, 'collab-scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource({ overlap: true }), 'utf8');
      const registryPath = path.join(dir, 'sessions.json');

      const srv = await launchStudioHttp(scenePath, {
        port: 0,
        host: '127.0.0.1',
        watch: false,
        desktopMode: true,
        desktopToken: 'desktop_tok_123456',
        sessionRegistryPath: registryPath,
      });

      try {
        // 1. Secrets never leak on health, platform, scene, or collab/state
        const healthRes = await fetch(`${srv.url}/api/health`);
        assert.equal(healthRes.status, 200);
        const healthText = await healthRes.text();
        assert.equal(healthText.includes(srv.agentToken), false);
        assert.equal(healthText.includes(srv.desktopToken), false);

        const platRes = await fetch(`${srv.url}/api/desktop/platform`);
        assert.equal(platRes.status, 200);
        const platJson = await platRes.json();
        assert.equal(platJson.ok, true);
        assert.equal(platJson.desktopMode, true);
        assert.equal(platJson.sessionRegistered, true);
        assert.equal(JSON.stringify(platJson).includes(srv.agentToken), false);

        // 2. Host header check
        await new Promise((resolve, reject) => {
          const req = http.request(
            {
              host: '127.0.0.1',
              port: srv.port,
              path: '/api/collab/state',
              method: 'GET',
              headers: { Host: `evil.example.com:${srv.port}` },
            },
            (res) => {
              assert.equal(res.statusCode, 403);
              res.resume();
              res.on('end', resolve);
            },
          );
          req.on('error', reject);
          req.end();
        });

        // 3. Auth enforcement: missing token -> 403, CSRF without desktopToken in desktopMode -> 403, bad agentToken -> 403
        const noAuth = await fetch(`${srv.url}/api/collab/annotations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ author: { role: 'human', name: 'H' }, frame: 0, text: 'Test' }),
        });
        assert.equal(noAuth.status, 403);

        const csrfOnlyInDesktop = await fetch(`${srv.url}/api/collab/annotations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': srv.csrfToken,
          },
          body: JSON.stringify({ author: { role: 'human', name: 'H' }, frame: 0, text: 'Test' }),
        });
        assert.equal(csrfOnlyInDesktop.status, 403);

        const badAgent = await fetch(`${srv.url}/api/collab/annotations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': 'wrong-token-1234',
          },
          body: JSON.stringify({ author: { role: 'agent', name: 'AI' }, frame: 0, text: 'Test' }),
        });
        assert.equal(badAgent.status, 403);

        // 4. Oversized > 1 MB payload rejected (413)
        const hugeRes = await fetch(`${srv.url}/api/collab/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({ author: { role: 'agent', name: 'AI' }, text: 'a'.repeat(1024 * 1024 + 32) }),
        });
        assert.equal(hugeRes.status, 413);

        // 5. Prototype pollution key rejected (400)
        const protoRes = await fetch(`${srv.url}/api/collab/proposals`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: '{"author":{"role":"agent","name":"AI"},"title":"Bad","target":"layout","patch":{"version":1,"nodes":{"__proto__":{"x":1}}}}',
        });
        assert.equal(protoRes.status, 400);

        // 6. Connect SSE stream & listen for collab-* events
        const sseEvents = [];
        const sseAbort = new AbortController();
        const ssePromise = (async () => {
          const res = await fetch(`${srv.url}/api/events`, { signal: sseAbort.signal });
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const blocks = buf.split('\n\n');
            buf = blocks.pop() || '';
            for (const block of blocks) {
              const evMatch = /^event:\s*(.+)$/m.exec(block);
              const dataMatch = /^data:\s*(.+)$/m.exec(block);
              if (evMatch && dataMatch) {
                sseEvents.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
              }
            }
          }
        })().catch(() => {});

        // Wait for connected event
        await new Promise((r) => setTimeout(r, 80));

        // 7. Full annotation -> reply -> proposal -> approve -> undo -> redo
        const createAnnRes = await fetch(`${srv.url}/api/collab/annotations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': srv.csrfToken,
            'X-Fremion-Desktop-Token': srv.desktopToken,
          },
          body: JSON.stringify({
            author: { role: 'human', name: 'Creator' },
            frame: 10,
            nodeId: 'equation',
            text: 'Chồng chéo với tiêu đề',
            category: 'layout',
          }),
        });
        assert.equal(createAnnRes.status, 201);
        const { annotation } = await createAnnRes.json();

        const replyRes = await fetch(`${srv.url}/api/collab/annotations/${annotation.id}/reply`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({ author: { role: 'agent', name: 'Claude' }, text: 'Đề xuất dời xuống y=120' }),
        });
        assert.equal(replyRes.status, 201);

        const propRes = await fetch(`${srv.url}/api/collab/proposals`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({
            author: { role: 'agent', name: 'Claude' },
            title: 'Move equation down',
            rationale: 'Clear overlap with heading',
            target: 'layout',
            patch: { version: 1, nodes: { equation: { x: 0, y: 120 } } },
            previewSummary: 'equation -> (0, 120)',
            annotationId: annotation.id,
          }),
        });
        assert.equal(propRes.status, 201);
        const { proposal } = await propRes.json();

        const approveRes = await fetch(`${srv.url}/api/collab/proposals/${proposal.id}/approve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': srv.csrfToken,
            'X-Fremion-Desktop-Token': srv.desktopToken,
          },
          body: JSON.stringify({ note: 'Approved' }),
        });
        assert.equal(approveRes.status, 200);
        const approveJson = await approveRes.json();
        assert.equal(approveJson.proposal.status, 'approved');
        assert.equal(approveJson.resolvedAnnotation?.status, 'resolved');

        const layoutSidecarPath = path.join(dir, 'collab-scene.layout.json');
        const writtenLayout = JSON.parse(await fs.readFile(layoutSidecarPath, 'utf8'));
        assert.equal(writtenLayout.nodes.equation.y, 120);

        // Undo reverts sidecar on disk
        const undoRes = await fetch(`${srv.url}/api/collab/undo`, {
          method: 'POST',
          headers: { 'X-Fremion-Agent-Token': srv.agentToken },
        });
        assert.equal(undoRes.status, 200);
        const revertedLayout = JSON.parse(await fs.readFile(layoutSidecarPath, 'utf8'));
        assert.deepEqual(revertedLayout.nodes, {});

        // Redo re-applies sidecar on disk
        const redoRes = await fetch(`${srv.url}/api/collab/redo`, {
          method: 'POST',
          headers: { 'X-Fremion-Agent-Token': srv.agentToken },
        });
        assert.equal(redoRes.status, 200);
        const reappliedLayout = JSON.parse(await fs.readFile(layoutSidecarPath, 'utf8'));
        assert.equal(reappliedLayout.nodes.equation.y, 120);

        // 8. Reset layout back to overlapping state, then test /api/collab/auto-repair
        await fetch(`${srv.url}/api/layout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({ version: 1, nodes: {}, waypoints: {} }),
        });

        const repairRes = await fetch(`${srv.url}/api/collab/auto-repair`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({ autoApply: true }),
        });
        assert.equal(repairRes.status, 200);
        const repairJson = await repairRes.json();
        assert.equal(repairJson.ok, true);
        assert.ok(repairJson.proposals.length >= 1, 'Expected auto-repair to generate >= 1 layout proposal');
        assert.equal(repairJson.appliedCount, repairJson.proposals.length);

        const postAuditRes = await fetch(`${srv.url}/api/audit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({ mode: 'geometry' }),
        });
        assert.equal(postAuditRes.status, 200);
        const postAudit = await postAuditRes.json();
        assert.equal(postAudit.auditors.visual.errors.length, 0);

        // 9. Frame PNG bounds validation (without invoking Chrome)
        const badFrameRes = await fetch(`${srv.url}/api/collab/frame.png?frame=99999`);
        assert.equal(badFrameRes.status, 400);

        // 9b. Annotation create proposal -> approve -> undo -> redo round-trip
        const createAnnPropRes = await fetch(`${srv.url}/api/collab/proposals`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({
            author: { role: 'agent', name: 'AI' },
            title: 'Create review pin',
            target: 'annotation',
            patch: { action: 'create', frame: 20, text: 'Pin via proposal', category: 'timing' },
          }),
        });
        assert.equal(createAnnPropRes.status, 201);
        const { proposal: createAnnProp } = await createAnnPropRes.json();
        const approveAnnRes = await fetch(`${srv.url}/api/collab/proposals/${createAnnProp.id}/approve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': srv.csrfToken,
            'X-Fremion-Desktop-Token': srv.desktopToken,
          },
          body: '{}',
        });
        assert.equal(approveAnnRes.status, 200);
        const { resolvedAnnotation: createdByProp } = await approveAnnRes.json();
        assert.ok(createdByProp?.id);

        const undoAnnRes = await fetch(`${srv.url}/api/collab/undo`, {
          method: 'POST',
          headers: { 'X-Fremion-Agent-Token': srv.agentToken },
        });
        assert.equal(undoAnnRes.status, 200);
        const listAfterUndo = await (await fetch(`${srv.url}/api/collab/annotations`)).json();
        assert.equal(listAfterUndo.annotations.some((a) => a.id === createdByProp.id), false);

        const redoAnnRes = await fetch(`${srv.url}/api/collab/redo`, {
          method: 'POST',
          headers: { 'X-Fremion-Agent-Token': srv.agentToken },
        });
        assert.equal(redoAnnRes.status, 200);
        const listAfterRedo = await (await fetch(`${srv.url}/api/collab/annotations`)).json();
        assert.equal(listAfterRedo.annotations.some((a) => a.id === createdByProp.id), true);

        // 9c. Strict input validation on /api/project/create, /api/collab/seek, /api/collab/auto-repair, /api/collab/messages
        const badCreateUnknown = await fetch(`${srv.url}/api/project/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ template: 'blank', name: 'valid_name', unknownField: 1 }),
        });
        assert.equal(badCreateUnknown.status, 400);

        const badCreateBool = await fetch(`${srv.url}/api/project/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ template: 'blank', name: 'valid_name', overwrite: 'yes' }),
        });
        assert.equal(badCreateBool.status, 400);

        const badSeekUnknown = await fetch(`${srv.url}/api/collab/seek`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ frame: 5, extra: true }),
        });
        assert.equal(badSeekUnknown.status, 400);

        const badMsgQuery = await fetch(`${srv.url}/api/collab/messages?limit=%20`);
        assert.equal(badMsgQuery.status, 400);

        const badAnnQuery = await fetch(`${srv.url}/api/collab/annotations?frame=%20`);
        assert.equal(badAnnQuery.status, 400);

        // 9d. Auto-repair (autoApply: false) must restore stage to frame 0 for subsequent GET /api/scene
        const sceneBeforeAutoRepair = await (await fetch(`${srv.url}/api/scene`)).json();
        const repairNoApply = await fetch(`${srv.url}/api/collab/auto-repair`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': srv.agentToken },
          body: JSON.stringify({ autoApply: false }),
        });
        assert.equal(repairNoApply.status, 200);
        const sceneAfterAutoRepair = await (await fetch(`${srv.url}/api/scene`)).json();
        assert.deepEqual(
          sceneAfterAutoRepair.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, opacity: n.opacity })),
          sceneBeforeAutoRepair.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, opacity: n.opacity })),
        );

        // 10. Seek broadcast
        const seekRes = await fetch(`${srv.url}/api/collab/seek`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({ frame: 30, note: 'Check transition' }),
        });
        assert.equal(seekRes.status, 200);

        await new Promise((r) => setTimeout(r, 80));
        sseAbort.abort();
        await ssePromise;

        const eventNames = new Set(sseEvents.map((e) => e.event));
        for (const expectedEv of ['collab-annotation', 'collab-proposal', 'collab-history', 'collab-seek', 'sidecar-updated']) {
          assert.ok(eventNames.has(expectedEv), `Expected SSE event "${expectedEv}", got ${[...eventNames].join(', ')}`);
        }
      } finally {
        await srv.close();
      }
      assert.equal((await listStudioSessions({ registryPath })).length, 0);
    });
  });

  it('GET /api/assets & POST /api/project/create scaffold all 5 audit-clean templates with containment guards', async () => {
    const tempSubdir = `_w10m1_tmp_${process.pid}`;
    const createdRoot = path.join(REPO_ROOT, 'scenes', tempSubdir);
    const baseScene = path.join(REPO_ROOT, 'scenes', 'wave1-physics-math', 'scene.js');

    const srv = await launchStudioHttp(baseScene, {
      port: 0,
      host: '127.0.0.1',
      watch: false,
      disableSessionRegistry: true,
    });

    try {
      const assetsRes = await fetch(`${srv.url}/api/assets`);
      assert.equal(assetsRes.status, 200);
      const assets = await assetsRes.json();
      assert.equal(assets.ok, true);
      assert.ok(assets.fonts.families.includes('Be Vietnam Pro'));
      assert.ok(assets.foleyPresets.presets.length >= 28);
      assert.ok(assets.characterAssets.poses.length >= 32);
      assert.ok(assets.characterAssets.actions.length >= 18);
      assert.equal(assets.templates.projectTemplates.length, 5);
      assert.ok(assets.templates.manimTutorials.length >= 6);

      // Reject path traversal
      const travRes = await fetch(`${srv.url}/api/project/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Fremion-Agent-Token': srv.agentToken,
        },
        body: JSON.stringify({ template: 'blank', name: '../escape' }),
      });
      assert.equal(travRes.status, 403);

      // Create & validate all 5 templates
      for (const tpl of PROJECT_TEMPLATES) {
        const createRes = await fetch(`${srv.url}/api/project/create`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({
            template: tpl,
            name: `tpl_${tpl}`,
            subdir: tempSubdir,
            title: `Mẫu ${tpl}`.normalize('NFC'),
          }),
        });
        assert.equal(createRes.status, 201, `Template ${tpl} failed create`);
        const created = await createRes.json();
        assert.equal(created.template, tpl);
        assert.equal(created.relPath, `scenes/${tempSubdir}/tpl_${tpl}/scene.js`);

        // Duplicate create without overwrite -> 409
        const dupRes = await fetch(`${srv.url}/api/project/create`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Agent-Token': srv.agentToken,
          },
          body: JSON.stringify({ template: tpl, name: `tpl_${tpl}`, subdir: tempSubdir }),
        });
        assert.equal(dupRes.status, 409);

        // Verify created ESM compiles & passes auditSceneGeometry (0 errors)
        const mod = await import(`${pathToFileURL(created.scenePath).href}?v=${Date.now()}`);
        const rawDef = mod.default;
        const meta = await resolveSceneMetadata(rawDef, { scenePath: created.scenePath });
        const def = { ...rawDef, ...meta };
        const comp = new Composition(def);
        const tl = new Timeline({ fps: def.fps, seed: 1337, duration: def.durationInFrames / def.fps });
        const compCtx = await comp.setup({}, { timeline: tl, readyOptions: { checkFonts: false, checkMedia: false } });
        const geo = auditSceneGeometry(compCtx.stage, tl, [0, Math.floor(def.durationInFrames / 2)], {
          evaluateFrame: (f) => comp.evaluate(f, compCtx),
        });
        const errs = geo.violations.filter((v) => v.severity === 'error');
        assert.equal(errs.length, 0, `Template "${tpl}" geometry errors: ${JSON.stringify(errs)}`);
      }
    } finally {
      await srv.close();
      await fs.rm(createdRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

describe('W10-M1: Pure-Node stdio MCP Server (`bin/fremion-mcp.js`) E2E', () => {
  it('auto-discovers live Studio and executes initialize, ping, tools/list, resources/list+read, and tools/call over stdio JSON-RPC 2.0', async () => {
    await withTempDir('fremion-mcp-e2e-', async (dir) => {
      const scenePath = path.join(dir, 'mcp-scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource({ overlap: true }), 'utf8');
      const registryPath = path.join(dir, 'studio-sessions.json');

      const srv = await launchStudioHttp(scenePath, {
        port: 0,
        host: '127.0.0.1',
        watch: false,
        sessionRegistryPath: registryPath,
      });

      const mcpBin = path.join(REPO_ROOT, 'bin', 'fremion-mcp.js');
      const child = spawn(process.execPath, [mcpBin], {
        cwd: REPO_ROOT,
        env: { ...process.env, FREMION_SESSION_REGISTRY: registryPath },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const pending = new Map();
      let stdoutBuf = '';
      let stderrBuf = '';

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.id !== undefined && pending.has(msg.id)) {
            const { resolve } = pending.get(msg.id);
            pending.delete(msg.id);
            resolve(msg);
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
      });

      let reqSeq = 0;
      const rpc = (method, params = undefined) => new Promise((resolve, reject) => {
        const id = ++reqSeq;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP RPC "${method}" timed out; stderr=${stderrBuf}`));
        }, 10_000);
        pending.set(id, {
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
        const payload = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      });

      try {
        const init = await rpc('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'w10m1-test-client', version: '1.0.0' },
        });
        assert.equal(init.result.protocolVersion, '2024-11-05');
        assert.equal(init.result.serverInfo.name, 'fremion-studio-mcp');
        assert.ok(init.result.capabilities.tools);
        assert.ok(init.result.capabilities.resources);

        // Notification must not elicit a response
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

        const pingRes = await rpc('ping');
        assert.deepEqual(pingRes.result, {});

        const toolsList = await rpc('tools/list');
        assert.equal(toolsList.result.tools.length, 46);
        const toolNames = new Set(toolsList.result.tools.map((t) => t.name));
        for (const reqTool of [
          'studio_status', 'studio_get_scene', 'studio_seek_frame', 'studio_capture_frame',
          'studio_get_collab_state', 'studio_list_annotations', 'studio_add_annotation',
          'studio_update_annotation', 'studio_reply_annotation', 'studio_list_proposals',
          'studio_propose_patch', 'studio_post_message', 'studio_set_presence',
          'studio_run_audit', 'studio_auto_repair_propose', 'studio_list_assets',
          'studio_create_scene', 'studio_export_mp4',
          'studio_board_get', 'studio_board_draw', 'studio_board_capture_png', 'studio_board_compile',
          'studio_project_list', 'studio_project_create', 'studio_project_open',
          'studio_project_checkpoint', 'studio_project_integrity', 'studio_project_package',
          'studio_character_get_rig', 'studio_character_set_pose', 'studio_character_add_keyframe',
          'studio_character_apply_action', 'studio_character_save_pose', 'studio_character_capture_preview',
        ]) {
          assert.ok(toolNames.has(reqTool), `Missing MCP tool ${reqTool}`);
        }

        const resList = await rpc('resources/list');
        assert.equal(resList.result.resources.length, 10);

        const readScene = await rpc('resources/read', { uri: 'fremion://scene' });
        const sceneJson = JSON.parse(readScene.result.contents[0].text);
        assert.equal(sceneJson.id, 'w10m1-test-scene');

        const statusCall = await rpc('tools/call', { name: 'studio_status', arguments: {} });
        assert.equal(statusCall.result.isError, undefined);
        const statusData = JSON.parse(statusCall.result.content[0].text);
        assert.equal(statusData.health.ok, true);

        const getSceneCall = await rpc('tools/call', { name: 'studio_get_scene', arguments: {} });
        assert.equal(JSON.parse(getSceneCall.result.content[0].text).id, 'w10m1-test-scene');

        const presCall = await rpc('tools/call', {
          name: 'studio_set_presence',
          arguments: { id: 'mcp-agent-1', name: 'Claude Director', activeFrame: 15, status: 'inspecting' },
        });
        assert.equal(JSON.parse(presCall.result.content[0].text).presence.id, 'mcp-agent-1');

        const annCall = await rpc('tools/call', {
          name: 'studio_add_annotation',
          arguments: { frame: 15, text: 'Kiểm tra công thức toán học', category: 'math', nodeId: 'equation' },
        });
        const createdAnn = JSON.parse(annCall.result.content[0].text).annotation;
        assert.equal(createdAnn.category, 'math');

        const replyAnnCall = await rpc('tools/call', {
          name: 'studio_reply_annotation',
          arguments: { id: createdAnn.id, text: 'Đã kiểm tra xong' },
        });
        assert.equal(JSON.parse(replyAnnCall.result.content[0].text).reply.annotationId, createdAnn.id);

        const updateAnnCall = await rpc('tools/call', {
          name: 'studio_update_annotation',
          arguments: { id: createdAnn.id, status: 'in_progress' },
        });
        assert.equal(JSON.parse(updateAnnCall.result.content[0].text).annotation.status, 'in_progress');

        const listAnnCall = await rpc('tools/call', {
          name: 'studio_list_annotations',
          arguments: { status: 'in_progress', category: 'math' },
        });
        assert.equal(JSON.parse(listAnnCall.result.content[0].text).annotations.length, 1);

        const propCall = await rpc('tools/call', {
          name: 'studio_propose_patch',
          arguments: {
            title: 'Offset equation',
            target: 'layout',
            patch: { version: 1, nodes: { equation: { x: 0, y: 140 } } },
          },
        });
        assert.equal(JSON.parse(propCall.result.content[0].text).proposal.status, 'pending');

        const listPropCall = await rpc('tools/call', {
          name: 'studio_list_proposals',
          arguments: { status: 'pending', target: 'layout' },
        });
        assert.equal(JSON.parse(listPropCall.result.content[0].text).proposals.length, 1);

        const msgCall = await rpc('tools/call', {
          name: 'studio_post_message',
          arguments: { text: 'Đã tạo đề xuất sửa chồng chéo', kind: 'chat' },
        });
        assert.equal(JSON.parse(msgCall.result.content[0].text).message.kind, 'chat');

        const collabStateCall = await rpc('tools/call', { name: 'studio_get_collab_state', arguments: {} });
        const collabState = JSON.parse(collabStateCall.result.content[0].text);
        assert.equal(collabState.annotations.length, 1);
        assert.equal(collabState.proposals.length, 1);

        const auditCall = await rpc('tools/call', { name: 'studio_run_audit', arguments: { mode: 'geometry' } });
        assert.equal(JSON.parse(auditCall.result.content[0].text).ok, true);

        const assetsCall = await rpc('tools/call', { name: 'studio_list_assets', arguments: {} });
        assert.ok(JSON.parse(assetsCall.result.content[0].text).foleyPresets.presets.length >= 28);

        const seekCall = await rpc('tools/call', {
          name: 'studio_seek_frame',
          arguments: { frame: 24, note: 'Inspect frame 24' },
        });
        assert.equal(JSON.parse(seekCall.result.content[0].text).frame, 24);

        const repairCall = await rpc('tools/call', {
          name: 'studio_auto_repair_propose',
          arguments: { autoApply: false },
        });
        assert.ok(JSON.parse(repairCall.result.content[0].text).proposals.length >= 1);

        // Verify remaining MCP resources/read URIs
        for (const uri of [
          'fremion://collab/state',
          'fremion://collab/annotations',
          'fremion://collab/proposals',
          'fremion://assets',
        ]) {
          const rRead = await rpc('resources/read', { uri });
          assert.equal(rRead.result.contents[0].uri, uri);
          assert.doesNotThrow(() => JSON.parse(rRead.result.contents[0].text));
        }

        // Verify Content-Length framed input via `fremion mcp` CLI subcommand
        const fremionBin = path.join(REPO_ROOT, 'bin', 'fremion.js');
        const cliMcp = spawn(process.execPath, [fremionBin, 'mcp', '--url', srv.url, '--agent-token', srv.agentToken], {
          cwd: REPO_ROOT,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        let cliOut = '';
        cliMcp.stdout.on('data', (d) => { cliOut += d.toString('utf8'); });
        const framedPayload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' }), 'utf8');
        cliMcp.stdin.write(`Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${framedPayload.byteLength}\r\n\r\n`);
        cliMcp.stdin.write(framedPayload);
        cliMcp.stdin.end();
        const cliCode = await new Promise((resolve) => cliMcp.once('close', resolve));
        assert.equal(cliCode, 0);
        assert.deepEqual(JSON.parse(cliOut.trim()), { jsonrpc: '2.0', id: 99, result: {} });

        child.stdin.end();
        const exitCode = await new Promise((resolve) => child.once('close', resolve));
        assert.equal(exitCode, 0, `MCP exited with ${exitCode}; stderr=${stderrBuf}`);
      } finally {
        if (!child.killed && child.exitCode === null) {
          child.kill();
        }
        await srv.close();
      }
      assert.equal((await listStudioSessions({ registryPath })).length, 0);
    });
  });
});

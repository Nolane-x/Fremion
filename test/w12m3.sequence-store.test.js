/**
 * W12-M3 (ADR-057): Pure-Node unit & route tests for System 7 Sequence & Shot Manager.
 * Runs in CI `unit-matrix` — zero Chrome, zero FFmpeg, zero `startStudioServer`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import { ProjectStore } from '../src/studio/w12/project-store.js';
import { createSequenceRoutes } from '../src/studio/w12/sequence-routes.js';
import {
  CHAPTER_COLORS,
  SEQUENCE_FILE,
  SEQUENCE_SCHEMA,
  SequenceStore,
  computeSequenceRenderPlan,
  validateSequence,
} from '../src/studio/w12/sequence-store.js';

async function withTempWorkspace(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m3-'));
  try {
    await fs.mkdir(path.join(root, 'projects'), { recursive: true });
    await fs.mkdir(path.join(root, 'scenes'), { recursive: true });
    await fs.mkdir(path.join(root, 'assets'), { recursive: true });
    const projectStore = new ProjectStore({
      workspaceRoot: root,
      projectsRoot: path.join(root, 'projects'),
      scenesRoot: path.join(root, 'scenes'),
      packagesRoot: path.join(root, 'dist', 'packages'),
      assetsRoot: path.join(root, 'assets'),
    });
    const sequenceStore = new SequenceStore({
      workspaceRoot: root,
      projectsRoot: path.join(root, 'projects'),
      assetsRoot: path.join(root, 'assets'),
    });
    await fn({ root, projectStore, sequenceStore });
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeMockReq(method, bodyObj = null, headers = {}) {
  const payload = bodyObj === null ? '' : JSON.stringify(bodyObj);
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
  req.method = method;
  req.headers = headers;
  return req;
}

function makeMockRes() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(code, h = {}) { this.statusCode = code; Object.assign(this.headers, h); },
    end(chunk) {
      if (chunk) this.body = typeof chunk === 'string' ? JSON.parse(chunk) : JSON.parse(chunk.toString('utf8'));
    },
  };
}

describe('W12-M3: SequenceStore CRUD, Chapters, Scaffolding & Render Plan', () => {
  it('initializes default sequence, manages chapter CRUD, and unassigns shots on chapter delete', async () => {
    await withTempWorkspace(async ({ projectStore, sequenceStore }) => {
      await projectStore.createProject({
        slug: 'vietnam-calc',
        title: 'Giải tích Việt Nam',
        template: 'blank',
      });

      const initial = await sequenceStore.getSequence('vietnam-calc');
      assert.equal(initial.schema, SEQUENCE_SCHEMA);
      assert.equal(initial.shots.length, 1);
      assert.equal(initial.readOnly, false);

      // Reject disallowed color outside Obsidian allowlist
      await assert.rejects(
        () => sequenceStore.addChapter('vietnam-calc', { title: 'Hồi 1', color: '#FF00FF' }),
        /Invalid chapter color/,
      );

      const { chapter: ch1 } = await sequenceStore.addChapter('vietnam-calc', {
        title: 'Mở đầu',
        color: CHAPTER_COLORS[0],
        notes: 'Thiết lập câu hỏi',
      });
      assert.equal(ch1.color, '#EAB308');

      const { chapter: ch1Updated } = await sequenceStore.updateChapter('vietnam-calc', ch1.id, {
        title: 'Hồi 1 — Mở đầu',
        collapsed: true,
      });
      assert.equal(ch1Updated.title, 'Hồi 1 — Mở đầu');
      assert.equal(ch1Updated.collapsed, true);

      // Assign default shot to ch1
      const shotId = initial.shots[0].id;
      await sequenceStore.updateShot('vietnam-calc', shotId, { chapterId: ch1.id });

      // Delete chapter cleanly unassigns shot to null
      const delRes = await sequenceStore.deleteChapter('vietnam-calc', ch1.id);
      assert.equal(delRes.deletedChapterId, ch1.id);
      assert.equal(delRes.unassignedCount, 1);
      const afterShot = delRes.sequence.shots.find((s) => s.id === shotId);
      assert.equal(afterShot.chapterId, null);
    });
  });

  it('scaffolds runnable template scene for addShot and rolls back cleanly on error', async () => {
    await withTempWorkspace(async ({ root, projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'scaffold-demo', title: 'Scaffold Demo', template: 'blank' });

      const { shot, sequence } = await sequenceStore.addShot('scaffold-demo', {
        title: 'Chứng minh tích phân',
        shotSlug: 'proof-shot',
        scaffoldTemplate: 'calculus_riemann',
        durationFrames: 240,
        fps: 60,
        transitionIn: { type: 'fade', durationFrames: 30 },
        status: 'animating',
        tags: ['tích phân', 'manim'],
        goal: 'Minh họa tổng Riemann hội tụ',
      });

      assert.equal(shot.sceneRelPath, 'scenes/proof-shot.js');
      assert.equal(shot.templateUsed, 'calculus_riemann');
      assert.equal(sequence.shots.length, 2);

      const scaffoldAbs = path.join(root, 'projects', 'scaffold-demo', 'scenes', 'proof-shot.js');
      const src = await fs.readFile(scaffoldAbs, 'utf8');
      assert.ok(src.includes('defineScene'), 'Scaffolded scene must export defineScene');
      assert.ok(src.includes('../../../src/index.js'), 'Scaffolded scene must use portable relative ../../../src/index.js import');
      assert.equal(/\.\/[A-Za-z]:\//.test(src), false, 'Scaffolded scene must never embed Windows drive path import');

      // Rollback test: invalid frame range (outFrame <= inFrame) MUST unlink scaffolded file
      await assert.rejects(
        () => sequenceStore.addShot('scaffold-demo', {
          title: 'Rollback Shot',
          shotSlug: 'rollback-shot',
          scaffoldTemplate: 'blank',
          durationFrames: 120,
          inFrame: 100,
          outFrame: 50,
        }),
        /outFrame/,
      );
      const rollbackAbs = path.join(root, 'projects', 'scaffold-demo', 'scenes', 'rollback-shot.js');
      const existsAfterRollback = await fs.lstat(rollbackAbs).then(() => true).catch(() => false);
      assert.equal(existsAfterRollback, false, 'Rollback must remove scaffolded scene file on validation failure');
    });
  });

  it('supports duplicate, reorder, batch update, delete, and monotonic render-plan frame math', async () => {
    await withTempWorkspace(async ({ projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'batch-demo', title: 'Batch Demo', template: 'blank' });
      const init = await sequenceStore.getSequence('batch-demo');
      const s1 = init.shots[0].id;

      const { shot: s2Obj } = await sequenceStore.addShot('batch-demo', {
        title: 'Shot 2',
        sceneRelPath: 'scene.js',
        durationFrames: 180,
        inFrame: 0,
        outFrame: 180,
        transitionIn: { type: 'fade', durationFrames: 30 },
      });
      const { shot: s3Obj } = await sequenceStore.duplicateShot('batch-demo', s2Obj.id, { title: 'Shot 3 Copy' });
      assert.notEqual(s3Obj.id, s2Obj.id);

      // Reorder: [s3, s1, s2]
      const reordered = await sequenceStore.reorderShots('batch-demo', [s3Obj.id, s1, s2Obj.id]);
      assert.deepEqual(reordered.shots.map((s) => s.id), [s3Obj.id, s1, s2Obj.id]);

      // Batch update status, transition, tags, template
      const { chapter } = await sequenceStore.addChapter('batch-demo', { title: 'Act A', color: '#60A5FA' });
      const batchRes = await sequenceStore.applyBatchToShots('batch-demo', {
        shotIds: [s1, s2Obj.id],
        status: 'approved',
        transitionIn: { type: 'dipToBlack', durationFrames: 20 },
        chapterId: chapter.id,
        tagsAdd: ['core', 'vi'],
        applyTemplate: 'manim_proof',
      });
      assert.equal(batchRes.updatedCount, 2);
      const updatedS1 = batchRes.sequence.shots.find((s) => s.id === s1);
      assert.equal(updatedS1.status, 'approved');
      assert.equal(updatedS1.transitionIn.type, 'dipToBlack');
      assert.equal(updatedS1.chapterId, chapter.id);
      assert.equal(updatedS1.templateUsed, 'manim_proof');
      assert.ok(updatedS1.tags.includes('core'));

      // Remove tag
      const rmRes = await sequenceStore.applyBatchToShots('batch-demo', {
        shotIds: [s1],
        tagsRemove: ['core'],
      });
      assert.equal(rmRes.sequence.shots.find((s) => s.id === s1).tags.includes('core'), false);

      // Render plan frame math (monotonic offsets with transition overlap)
      const plan = await sequenceStore.buildSequenceRenderPlan('batch-demo');
      assert.equal(plan.shots.length, 3);
      assert.equal(plan.shots[0].startFrame, 0);
      assert.equal(plan.shots[0].overlapFrames, 0);
      assert.equal(plan.shots[0].endFrame, 180); // s3 (180f)
      assert.equal(plan.shots[1].overlapFrames, 20); // s1 dipToBlack 20f
      assert.equal(plan.shots[1].startFrame, 160);
      assert.equal(plan.shots[1].endFrame, 460); // 160 + 300
      assert.equal(plan.shots[2].overlapFrames, 20); // s2 dipToBlack 20f
      assert.equal(plan.shots[2].startFrame, 440);
      assert.equal(plan.shots[2].endFrame, 620); // 440 + 180
      assert.equal(plan.totalFrames, 620);
      assert.equal(plan.chapters[0].startFrame, 160);
      assert.equal(plan.chapters[0].endFrame, 620);

      // Delete shot
      const del = await sequenceStore.deleteShot('batch-demo', s3Obj.id);
      assert.equal(del.deletedShotId, s3Obj.id);
      assert.equal(del.sequence.shots.length, 2);
    });
  });

  it('handles concurrent mutations safely via per-project _enqueue lock', async () => {
    await withTempWorkspace(async ({ projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'race-demo', title: 'Race Demo', template: 'blank' });
      const results = await Promise.all([
        sequenceStore.addShot('race-demo', { title: 'A', sceneRelPath: 'scene.js', durationFrames: 60 }),
        sequenceStore.addShot('race-demo', { title: 'B', sceneRelPath: 'scene.js', durationFrames: 60 }),
        sequenceStore.addShot('race-demo', { title: 'C', sceneRelPath: 'scene.js', durationFrames: 60 }),
        sequenceStore.addChapter('race-demo', { title: 'Ch1', color: '#14B8A6' }),
      ]);
      assert.equal(results.length, 4);
      const finalSeq = await sequenceStore.getSequence('race-demo');
      assert.equal(finalSeq.shots.length, 4); // 1 default + 3 added
      assert.equal(finalSeq.chapters.length, 1);
      assert.equal(finalSeq.seq, 4);
    });
  });
});

describe('W12-M3: Continuity Auditor (all 9 issue types) & Standalone Fallback', () => {
  it('detects empty-sequence cleanly', async () => {
    await withTempWorkspace(async ({ projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'empty-seq', title: 'Empty', template: 'blank' });
      await sequenceStore.saveSequence('empty-seq', {
        schema: SEQUENCE_SCHEMA,
        seq: 0,
        projectId: 'empty-seq',
        title: 'Empty',
        fps: 60,
        nextIdNum: 1,
        chapters: [],
        shots: [],
      });
      const audit = await sequenceStore.auditSequenceContinuity('empty-seq');
      assert.equal(audit.ok, false);
      assert.ok(audit.issues.some((i) => i.type === 'empty-sequence'));
      assert.ok(audit.issues.some((i) => i.type === 'orphan-scene'));
    });
  });

  it('detects missing-scene, invalid-frame-range, transition-exceeds-shot, transition-overlap-exceeds-prev, fps-mismatch, uncompiled-board-draft, orphan-scene, broken-asset-ref', async () => {
    await withTempWorkspace(async ({ root, projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'audit-all', title: 'Audit All', template: 'blank' });
      const projDir = path.join(root, 'projects', 'audit-all');

      // Scene with a broken relative asset ref
      await fs.writeFile(
        path.join(projDir, 'scene.js'),
        "const img = './missing-diagram.png'; export default {};\n",
        'utf8',
      );
      // Orphan unassigned scene
      await fs.mkdir(path.join(projDir, 'scenes'), { recursive: true });
      await fs.writeFile(
        path.join(projDir, 'scenes', 'orphan.js'),
        'export default {};\n',
        'utf8',
      );
      // Sibling board.excalidraw with real BoardStore AI draft metadata
      await fs.writeFile(
        path.join(projDir, 'board.excalidraw'),
        JSON.stringify({
          type: 'excalidraw',
          version: 2,
          elements: [
            { id: 'd0', type: 'rectangle', isDeleted: true, customData: { fremionBoard: { author: 'agent', draft: true } } },
            { id: 'd1', type: 'rectangle', isDeleted: false, customData: { fremionBoard: { author: 'agent', draft: true } } },
          ],
        }),
        'utf8',
      );

      // Write sequence.json directly to exercise invalid-frame-range detection
      const seqPayload = {
        schema: SEQUENCE_SCHEMA,
        seq: 1,
        projectId: 'audit-all',
        title: 'Audit All',
        fps: 60,
        nextIdNum: 5,
        chapters: [],
        shots: [
          {
            id: 's-short',
            title: 'Short',
            sceneRelPath: 'scene.js',
            chapterId: null,
            order: 0,
            durationFrames: 20,
            inFrame: 0,
            outFrame: 20,
            fps: 60,
            transitionIn: { type: 'cut', durationFrames: 0 },
            status: 'draft',
            tags: [],
            notes: '',
            goal: '',
            thumbnailHint: '',
            templateUsed: null,
          },
          {
            id: 's-trans',
            title: 'Long Transition',
            sceneRelPath: 'scene.js',
            chapterId: null,
            order: 1,
            durationFrames: 30,
            inFrame: 0,
            outFrame: 30,
            fps: 30, // fps-mismatch
            transitionIn: { type: 'fade', durationFrames: 50 }, // exceeds shot (30) AND prev (20)
            status: 'draft',
            tags: [],
            notes: '',
            goal: '',
            thumbnailHint: '',
            templateUsed: null,
          },
          {
            id: 's-missing',
            title: 'Missing',
            sceneRelPath: 'scenes/does-not-exist.js',
            chapterId: null,
            order: 2,
            durationFrames: 60,
            inFrame: 50,
            outFrame: 20, // invalid-frame-range
            fps: 60,
            transitionIn: { type: 'cut', durationFrames: 0 },
            status: 'idea',
            tags: [],
            notes: '',
            goal: '',
            thumbnailHint: '',
            templateUsed: null,
          },
        ],
      };
      await fs.writeFile(path.join(projDir, SEQUENCE_FILE), JSON.stringify(seqPayload, null, 2), 'utf8');

      const audit = await sequenceStore.auditSequenceContinuity('audit-all');
      const types = new Set(audit.issues.map((i) => i.type));
      assert.equal(audit.ok, false);
      assert.ok(audit.score < 100 && audit.score >= 0);
      for (const expected of [
        'missing-scene',
        'invalid-frame-range',
        'transition-exceeds-shot',
        'transition-overlap-exceeds-prev',
        'fps-mismatch',
        'uncompiled-board-draft',
        'orphan-scene',
        'broken-asset-ref',
      ]) {
        assert.ok(types.has(expected), `Expected continuity issue "${expected}", got: ${[...types].join(', ')}`);
      }
    });
  });

  it('synthesizes read-only standalone sequence for legacy and missing scene paths outside projects/', async () => {
    await withTempWorkspace(async ({ root, sequenceStore }) => {
      const legacy = path.join(root, 'scenes', 'standalone', 'scene.js');
      const seq = await sequenceStore.getActiveSequence({
        activeScenePath: legacy,
        activeSceneMeta: { id: 'legacy-scene', relPath: 'scenes/standalone/scene.js', fps: 60, durationInFrames: 420 },
      });
      assert.equal(seq.readOnly, true);
      assert.equal(seq.projectId, null);
      assert.equal(seq.shots.length, 1);
      assert.equal(seq.renderPlan.totalFrames, 420);

      // Non-existent path must also synthesize cleanly without throwing
      const missingSeq = await sequenceStore.getActiveSequence({
        activeScenePath: path.join(root, 'does-not-exist', 'scene.js'),
        activeSceneMeta: { id: 'missing-scene', relPath: 'scene.js', fps: 30, durationInFrames: 150 },
      });
      assert.equal(missingSeq.readOnly, true);
      assert.equal(missingSeq.renderPlan.totalFrames, 150);
    });
  });

  it('does not falsely flag uncompiled-board-draft when fremionBoard.draft is false or deleted', async () => {
    await withTempWorkspace(async ({ root, projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'clean-board', title: 'Clean Board', template: 'blank' });
      const projDir = path.join(root, 'projects', 'clean-board');
      await fs.writeFile(
        path.join(projDir, 'board.excalidraw'),
        JSON.stringify({
          type: 'excalidraw',
          version: 2,
          elements: [
            { id: 'c1', type: 'rectangle', isDeleted: false, customData: { fremionBoard: { author: 'human', draft: false } } },
            { id: 'c2', type: 'rectangle', isDeleted: true, customData: { fremionBoard: { author: 'agent', draft: true } } },
            { id: 'c3', type: 'rectangle', isDeleted: false, customData: { fremionDraft: true } },
          ],
        }),
        'utf8',
      );
      const audit = await sequenceStore.auditSequenceContinuity('clean-board');
      assert.equal(audit.issues.some((i) => i.type === 'uncompiled-board-draft'), false);
    });
  });
});

describe('W12-M3: Security Guards & Route Authorization Matrix', () => {
  it('rejects traversal, drive prefixes, NUL bytes, prototype keys, unknown keys, and symlinks', async () => {
    await withTempWorkspace(async ({ root, projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'sec-demo', title: 'Sec', template: 'blank' });

      await assert.rejects(
        () => sequenceStore.addShot('sec-demo', { title: 'Bad1', sceneRelPath: '../escape.js' }),
        /traversal|Forbidden/i,
      );
      await assert.rejects(
        () => sequenceStore.addShot('sec-demo', { title: 'Bad2', sceneRelPath: 'C:/windows/evil.js' }),
        /drive|Forbidden/i,
      );
      await assert.rejects(
        () => sequenceStore.addShot('sec-demo', { title: 'Bad3', sceneRelPath: 'a\0b.js' }),
        /NUL/i,
      );
      assert.throws(() => validateSequence({
        schema: SEQUENCE_SCHEMA,
        seq: 0,
        projectId: 'sec-demo',
        title: 'Bad',
        fps: 60,
        nextIdNum: 1,
        chapters: [],
        shots: [],
        extraEvil: true,
      }), /Unknown key/);

      const protoObj = JSON.parse('{"schema":"fremion.sequence/v1","seq":0,"projectId":"sec-demo","title":"X","fps":60,"nextIdNum":1,"chapters":[],"shots":[],"__proto__":{"polluted":true}}');
      assert.throws(() => validateSequence(protoObj), /Forbidden prototype key/);

      // saveSequence must reject invalid schema, mismatched projectId, null, and __proto__
      await assert.rejects(
        () => sequenceStore.saveSequence('sec-demo', null),
        /plain JSON object/i,
      );
      await assert.rejects(
        () => sequenceStore.saveSequence('sec-demo', protoObj),
        /Forbidden prototype key/i,
      );
      await assert.rejects(
        () => sequenceStore.saveSequence('sec-demo', {
          schema: 'fremion.sequence/v99',
          seq: 0,
          projectId: 'sec-demo',
          title: 'Bad Schema',
          fps: 60,
          nextIdNum: 1,
          chapters: [],
          shots: [],
        }),
        /Invalid sequence schema/i,
      );
      await assert.rejects(
        () => sequenceStore.saveSequence('sec-demo', {
          schema: SEQUENCE_SCHEMA,
          seq: 0,
          projectId: 'other-project',
          title: 'Wrong Project',
          fps: 60,
          nextIdNum: 1,
          chapters: [],
          shots: [],
        }),
        /does not match/i,
      );

      // Symlink rejection (skip gracefully if Windows lacks symlink privilege)
      const outside = path.join(root, 'outside.js');
      await fs.writeFile(outside, 'export default {};\n', 'utf8');
      const linkPath = path.join(root, 'projects', 'sec-demo', 'sym.js');
      let linked = false;
      try {
        await fs.symlink(outside, linkPath, 'file');
        linked = true;
      } catch {
        linked = false;
      }
      if (linked) {
        await assert.rejects(
          () => sequenceStore.addShot('sec-demo', { title: 'Sym', sceneRelPath: 'sym.js' }),
          /Symbolic link rejected/i,
        );
      }

      // Hardlink rejection
      const origScene = path.join(root, 'projects', 'sec-demo', 'scene.js');
      const hardPath = path.join(root, 'projects', 'sec-demo', 'hard.js');
      await fs.link(origScene, hardPath);
      await assert.rejects(
        () => sequenceStore.addShot('sec-demo', { title: 'Hard', sceneRelPath: 'hard.js' }),
        /Hardlink rejected/i,
      );
    });
  });

  it('enforces route auth matrix and broadcasts SSE sequence-updated on mutations', async () => {
    await withTempWorkspace(async ({ projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'auth-demo', title: 'Auth', template: 'blank' });
      const events = [];
      const handler = createSequenceRoutes({
        sequenceStore,
        sendJson(res, status, data) { res.writeHead(status); res.end(JSON.stringify(data)); },
        async readRequestBody(req) {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          return Buffer.concat(chunks).toString('utf8');
        },
        verifyCollabRead: () => ({ ok: true }),
        verifyCreatorMutation: (req) => ({
          ok: true,
          actorType: req.headers['x-agent'] ? 'agent' : 'human',
        }),
        verifyHumanMutation: (req) => (
          req.headers['x-agent']
            ? { ok: false, status: 403, error: 'Human authorization required' }
            : { ok: true, actorType: 'human' }
        ),
        getActiveSceneInfo: () => ({ scenePath: null, meta: { id: 'legacy', relPath: 'scenes/x/scene.js', fps: 60, durationInFrames: 120 } }),
        broadcastSse: (name, data) => events.push({ name, data }),
      });

      // Agent can read active sequence
      const rActive = makeMockRes();
      assert.equal(await handler(makeMockReq('GET', null, { 'x-agent': '1' }), rActive, '/api/sequence/active'), true);
      assert.equal(rActive.statusCode, 200);
      assert.equal(rActive.body.sequence.readOnly, true);

      // Agent can add shot (emits sequence-updated)
      const rAdd = makeMockRes();
      assert.equal(await handler(
        makeMockReq('POST', { title: 'AI Shot', sceneRelPath: 'scene.js', durationFrames: 90 }, { 'x-agent': '1' }),
        rAdd,
        '/api/projects/auth-demo/sequence/shots',
      ), true);
      assert.equal(rAdd.statusCode, 201);
      const addedId = rAdd.body.shot.id;
      assert.ok(events.some((e) => e.name === 'sequence-updated' && e.data.action === 'shot-added'));

      // Agent MUST get 403 on destructive shot delete
      const rDelAgent = makeMockRes();
      assert.equal(await handler(
        makeMockReq('POST', {}, { 'x-agent': '1' }),
        rDelAgent,
        `/api/projects/auth-demo/sequence/shots/${addedId}/delete`,
      ), true);
      assert.equal(rDelAgent.statusCode, 403);

      // Human succeeds on shot delete
      const rDelHuman = makeMockRes();
      assert.equal(await handler(
        makeMockReq('POST', {}),
        rDelHuman,
        `/api/projects/auth-demo/sequence/shots/${addedId}/delete`,
      ), true);
      assert.equal(rDelHuman.statusCode, 200);
      assert.ok(events.some((e) => e.name === 'sequence-updated' && e.data.action === 'shot-deleted'));

      // Render plan route
      const rPlan = makeMockRes();
      await handler(makeMockReq('GET'), rPlan, '/api/projects/auth-demo/sequence/render-plan');
      assert.equal(rPlan.statusCode, 200);
      assert.ok(rPlan.body.renderPlan.totalFrames >= 1);
    });
  });

  it('computes pure render plan clamping safely on short shots', () => {
    const plan = computeSequenceRenderPlan({
      projectId: 'clamp',
      title: 'Clamp',
      fps: 60,
      chapters: [],
      shots: [
        { id: 'a', title: 'A', sceneRelPath: 'scene.js', chapterId: null, order: 0, inFrame: 0, outFrame: 10, fps: 60, transitionIn: { type: 'fade', durationFrames: 50 }, status: 'draft' },
        { id: 'b', title: 'B', sceneRelPath: 'scene.js', chapterId: null, order: 1, inFrame: 0, outFrame: 12, fps: 60, transitionIn: { type: 'fade', durationFrames: 50 }, status: 'draft' },
      ],
    });
    assert.equal(plan.shots[0].overlapFrames, 0);
    assert.equal(plan.shots[1].overlapFrames, 10); // clamped to min(50, prev=10, cur=12)
    assert.equal(plan.shots[1].startFrame, 0);
    assert.equal(plan.shots[1].endFrame, 12);
    assert.equal(plan.totalFrames, 12);
  });

  it('handles 3-way large overlaps monotonically, mixed-FPS totalDurationSec, and rejects non-positive shot fps', () => {
    const plan3 = computeSequenceRenderPlan({
      projectId: 'three-way',
      title: 'Three Way',
      fps: 60,
      chapters: [],
      shots: [
        { id: 's1', title: 'S1', sceneRelPath: 'scene.js', chapterId: null, order: 0, inFrame: 0, outFrame: 100, fps: 60, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft' },
        { id: 's2', title: 'S2', sceneRelPath: 'scene.js', chapterId: null, order: 1, inFrame: 0, outFrame: 50, fps: 60, transitionIn: { type: 'fade', durationFrames: 50 }, status: 'draft' },
        { id: 's3', title: 'S3', sceneRelPath: 'scene.js', chapterId: null, order: 2, inFrame: 0, outFrame: 50, fps: 60, transitionIn: { type: 'fade', durationFrames: 50 }, status: 'draft' },
      ],
    });
    assert.ok(plan3.shots[1].startFrame >= plan3.shots[0].startFrame);
    assert.ok(plan3.shots[2].startFrame >= plan3.shots[1].startFrame);

    const mixed = computeSequenceRenderPlan({
      projectId: 'mixed-fps',
      title: 'Mixed FPS',
      fps: 60,
      chapters: [],
      shots: [
        { id: 'm1', title: 'M1', sceneRelPath: 'scene.js', chapterId: null, order: 0, inFrame: 0, outFrame: 60, fps: 60, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft' },
        { id: 'm2', title: 'M2', sceneRelPath: 'scene.js', chapterId: null, order: 1, inFrame: 0, outFrame: 60, fps: 30, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft' },
      ],
    });
    assert.equal(mixed.totalFrames, 120);
    assert.equal(mixed.totalDurationSec, 3); // 1s at 60fps + 2s at 30fps

    assert.throws(() => computeSequenceRenderPlan({
      projectId: 'bad-fps',
      title: 'Bad FPS',
      fps: 60,
      chapters: [],
      shots: [
        { id: 'b1', title: 'B1', sceneRelPath: 'scene.js', chapterId: null, order: 0, inFrame: 0, outFrame: 60, fps: 0, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft' },
      ],
    }), /Invalid fps/);
  });
});

describe('W12-M3 Remediation: Clone/Rename, Shared Lock, Validation, Continuity Hardening', () => {
  it('updates sequence.json projectId on cloneProject and renameProject (with rollback safety)', async () => {
    await withTempWorkspace(async ({ root, projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'src-proj', title: 'Source', template: 'blank' });
      await sequenceStore.addShot('src-proj', { title: 'Extra', sceneRelPath: 'scene.js', durationFrames: 120 });
      const before = await sequenceStore.getSequence('src-proj');
      assert.equal(before.shots.length, 2);
      assert.ok(before.seq >= 1);

      await projectStore.cloneProject('src-proj', { slug: 'dst-clone', title: 'Cloned' });
      const clonedSeq = await sequenceStore.getSequence('dst-clone');
      assert.equal(clonedSeq.projectId, 'dst-clone');
      assert.equal(clonedSeq.seq, 1);
      assert.equal(clonedSeq.shots.length, 2);

      await projectStore.renameProject('src-proj', { slug: 'renamed-proj', title: 'Renamed' });
      const renamedSeq = await sequenceStore.getSequence('renamed-proj');
      assert.equal(renamedSeq.projectId, 'renamed-proj');
      assert.equal(renamedSeq.shots.length, 2);

      // Verify raw JSON on disk matches
      const rawRenamed = JSON.parse(await fs.readFile(path.join(root, 'projects', 'renamed-proj', SEQUENCE_FILE), 'utf8'));
      assert.equal(rawRenamed.projectId, 'renamed-proj');
    });
  });

  it('shares _queues lock map between ProjectStore and SequenceStore', async () => {
    const shared = new Map();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m3-lock-'));
    try {
      const ps = new ProjectStore({ workspaceRoot: root, queues: shared });
      const ss = new SequenceStore({ workspaceRoot: root, queues: shared });
      assert.equal(ps._queues, shared);
      assert.equal(ss._queues, shared);
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('enforces case-insensitive protected segments, strict saveSequence + expectedSeq, outFrame <= durationFrames, deleteShot Catch-22, and LOW guards', async () => {
    await withTempWorkspace(async ({ root, projectStore, sequenceStore }) => {
      await projectStore.createProject({ slug: 'strict-demo', title: 'Strict', template: 'blank' });
      const projDir = path.join(root, 'projects', 'strict-demo');

      // Case-insensitive protected segments
      await assert.rejects(
        () => sequenceStore.addShot('strict-demo', { title: 'Prot1', sceneRelPath: '.FREMION/evil.js' }),
        /protected path segment/i,
      );
      await assert.rejects(
        () => sequenceStore.addShot('strict-demo', { title: 'Prot2', sceneRelPath: 'FREMION.PROJECT.JSON.js'.replace(/\.js$/, '') }),
        /protected path segment/i,
      );

      // outFrame > durationFrames rejected
      await assert.rejects(
        () => sequenceStore.addShot('strict-demo', { title: 'Over', sceneRelPath: 'scene.js', durationFrames: 100, inFrame: 0, outFrame: 150 }),
        /durationFrames/i,
      );

      // Strict saveSequence requires explicit schema, projectId, seq, nextIdNum & honors expectedSeq
      await assert.rejects(
        () => sequenceStore.saveSequence('strict-demo', { projectId: 'strict-demo', seq: 0, nextIdNum: 1, title: 'No Schema', fps: 60, chapters: [], shots: [] }),
        /Invalid sequence schema/i,
      );
      await assert.rejects(
        () => sequenceStore.saveSequence('strict-demo', { schema: SEQUENCE_SCHEMA, seq: 0, nextIdNum: 1, title: 'No Proj', fps: 60, chapters: [], shots: [] }),
        /does not match/i,
      );
      await assert.rejects(
        () => sequenceStore.saveSequence('strict-demo', { schema: SEQUENCE_SCHEMA, projectId: 'strict-demo', nextIdNum: 1, title: 'No Seq', fps: 60, chapters: [], shots: [] }),
        /sequence\.seq/i,
      );
      await assert.rejects(
        () => sequenceStore.saveSequence('strict-demo', { schema: SEQUENCE_SCHEMA, projectId: 'strict-demo', seq: 0, title: 'No Next', fps: 60, chapters: [], shots: [] }),
        /sequence\.nextIdNum/i,
      );
      await assert.rejects(
        () => sequenceStore.saveSequence('strict-demo', { schema: SEQUENCE_SCHEMA, projectId: 'strict-demo', seq: 0, nextIdNum: 2, title: 'Stale', fps: 60, chapters: [], shots: [] }, { expectedSeq: 99 }),
        /conflict/i,
      );

      // Explicit id collision between shot & chapter
      await sequenceStore.addChapter('strict-demo', { id: 'shared-id', title: 'Ch' });
      await assert.rejects(
        () => sequenceStore.addShot('strict-demo', { id: 'shared-id', title: 'Sh', sceneRelPath: 'scene.js' }),
        /already exists/i,
      );

      // duplicateShot(null) returns 400 (not TypeError) or works safely with null options
      const cur = await sequenceStore.getSequence('strict-demo');
      const dupNull = await sequenceStore.duplicateShot('strict-demo', cur.shots[0].id, null);
      assert.ok(dupNull.shot.id);
      await assert.rejects(
        () => sequenceStore.duplicateShot('strict-demo', cur.shots[0].id, 'bad-opts'),
        /plain JSON object/i,
      );

      // reorderShots([]) rejected without bumping seq
      const seqBeforeReorder = (await sequenceStore.getSequence('strict-demo')).seq;
      await assert.rejects(
        () => sequenceStore.reorderShots('strict-demo', []),
        /non-empty array/i,
      );
      assert.equal((await sequenceStore.getSequence('strict-demo')).seq, seqBeforeReorder);

      // applyBatchToShots rejects unknown keys & nonexistent shotIds
      await assert.rejects(
        () => sequenceStore.applyBatchToShots('strict-demo', { shotIds: [cur.shots[0].id], evilKey: true }),
        /Unknown key/i,
      );
      await assert.rejects(
        () => sequenceStore.applyBatchToShots('strict-demo', { shotIds: ['shot-does-not-exist'], status: 'approved' }),
        /not found/i,
      );

      // deleteShot Catch-22: can delete a shot even when another shot has invalid frame range
      const corruptSeq = {
        schema: SEQUENCE_SCHEMA,
        seq: 10,
        projectId: 'strict-demo',
        title: 'Strict',
        fps: 60,
        nextIdNum: 10,
        chapters: [{ id: 'ch-del', title: 'Del Ch', color: '#EAB308', order: 0, collapsed: false, notes: '' }],
        shots: [
          { id: 's-bad', title: 'Bad', sceneRelPath: 'scene.js', chapterId: 'ch-del', order: 0, durationFrames: 100, inFrame: 0, outFrame: 250, fps: 60, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft', tags: [], notes: '', goal: '', thumbnailHint: '', templateUsed: null },
          { id: 's-ok', title: 'Ok', sceneRelPath: 'scene.js', chapterId: 'ch-del', order: 1, durationFrames: 100, inFrame: 0, outFrame: 100, fps: 60, transitionIn: { type: 'cut', durationFrames: 0 }, status: 'draft', tags: [], notes: '', goal: '', thumbnailHint: '', templateUsed: null },
        ],
      };
      await fs.writeFile(path.join(projDir, SEQUENCE_FILE), JSON.stringify(corruptSeq, null, 2), 'utf8');
      const auditOut = await sequenceStore.auditSequenceContinuity('strict-demo');
      assert.ok(auditOut.issues.some((i) => i.type === 'invalid-frame-range' && i.shotId === 's-bad'));

      const delChRes = await sequenceStore.deleteChapter('strict-demo', 'ch-del');
      assert.equal(delChRes.deletedChapterId, 'ch-del');
      const delOkRes = await sequenceStore.deleteShot('strict-demo', 's-ok');
      assert.equal(delOkRes.deletedShotId, 's-ok');
      const delBadRes = await sequenceStore.deleteShot('strict-demo', 's-bad');
      assert.equal(delBadRes.deletedShotId, 's-bad');
    });
  });

  it('ignores commented asset refs, resolves assets/ against custom assetsRoot, and rejects hardlinked assets & board.excalidraw', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m3-assets-'));
    const customAssets = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m3-custom-assets-'));
    try {
      await fs.mkdir(path.join(root, 'projects'), { recursive: true });
      await fs.mkdir(path.join(root, 'scenes'), { recursive: true });
      const ps = new ProjectStore({ workspaceRoot: root, projectsRoot: path.join(root, 'projects'), scenesRoot: path.join(root, 'scenes'), assetsRoot: customAssets });
      const ss = new SequenceStore({ workspaceRoot: root, projectsRoot: path.join(root, 'projects'), assetsRoot: customAssets });

      await ps.createProject({ slug: 'asset-demo', title: 'Asset Demo', template: 'blank' });
      const projDir = path.join(root, 'projects', 'asset-demo');
      await fs.writeFile(path.join(customAssets, 'ok.png'), 'pngdata', 'utf8');
      await fs.writeFile(
        path.join(projDir, 'scene.js'),
        [
          "// const ignored = './commented-out.png';",
          "/* const alsoIgnored = './block-commented.png'; */",
          "const realOk = 'assets/ok.png';",
          'export default {};',
        ].join('\n'),
        'utf8',
      );

      const cleanAudit = await ss.auditSequenceContinuity('asset-demo');
      assert.equal(cleanAudit.issues.some((i) => i.type === 'broken-asset-ref'), false, `Unexpected broken-asset-ref: ${JSON.stringify(cleanAudit.issues)}`);

      // Hardlinked asset must trigger broken-asset-ref
      await fs.writeFile(path.join(projDir, 'orig.png'), 'x', 'utf8');
      await fs.link(path.join(projDir, 'orig.png'), path.join(projDir, 'hard.png'));
      await fs.writeFile(path.join(projDir, 'scene.js'), "const h = './hard.png'; export default {};\n", 'utf8');
      const hlAudit = await ss.auditSequenceContinuity('asset-demo');
      assert.ok(hlAudit.issues.some((i) => i.type === 'broken-asset-ref' && /Hardlink/i.test(i.message)));

      // Hardlinked board.excalidraw must be ignored safely (never falsely treated as valid uncompiled draft)
      const boardSrc = path.join(root, 'shared-board.excalidraw');
      await fs.writeFile(boardSrc, JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'd1', isDeleted: false, customData: { fremionBoard: { draft: true } } }] }), 'utf8');
      await fs.link(boardSrc, path.join(projDir, 'board.excalidraw'));
      const bAudit = await ss.auditSequenceContinuity('asset-demo');
      assert.equal(bAudit.issues.some((i) => i.type === 'uncompiled-board-draft'), false);

      // getSequence on missing projectsRoot must NOT create projectsRoot directory
      const emptyTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m3-nomkdir-'));
      try {
        const noProjDir = path.join(emptyTmp, 'projects-missing');
        const ssNo = new SequenceStore({ workspaceRoot: emptyTmp, projectsRoot: noProjDir });
        await assert.rejects(() => ssNo.getSequence('nope'), /not found/i);
        const created = await fs.lstat(noProjDir).then(() => true).catch(() => false);
        assert.equal(created, false, 'Read-only getSequence must not mkdir projectsRoot');
      } finally {
        await fs.rm(emptyTmp, { recursive: true, force: true });
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      await fs.rm(customAssets, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('canonicalizes workspaceRoot, projectsRoot, assetsRoot and importTarget across OS symlink aliases', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w12m3-alias-'));
    try {
      const realRoot = path.join(tmpBase, 'real-ws');
      const aliasRoot = path.join(tmpBase, 'alias-ws');
      await fs.mkdir(path.join(realRoot, 'src'), { recursive: true });
      await fs.mkdir(path.join(realRoot, 'projects'), { recursive: true });
      await fs.mkdir(path.join(realRoot, 'assets'), { recursive: true });
      await fs.writeFile(path.join(realRoot, 'src', 'index.js'), 'export {};\n', 'utf8');
      await fs.symlink(realRoot, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');

      const realCanon = await fs.realpath(realRoot);
      const ps = new ProjectStore({
        workspaceRoot: aliasRoot,
        projectsRoot: path.join(aliasRoot, 'projects'),
        scenesRoot: path.join(aliasRoot, 'scenes'),
        packagesRoot: path.join(aliasRoot, 'dist', 'packages'),
        assetsRoot: path.join(aliasRoot, 'assets'),
      });
      const ss = new SequenceStore({
        workspaceRoot: aliasRoot,
        projectsRoot: path.join(aliasRoot, 'projects'),
        assetsRoot: path.join(aliasRoot, 'assets'),
      });

      assert.equal(ss.workspaceRoot, realCanon);
      assert.equal(ss.projectsRoot, path.join(realCanon, 'projects'));
      assert.equal(ss.assetsRoot, path.join(realCanon, 'assets'));

      await ps.createProject({ slug: 'alias-demo', title: 'Alias Demo', template: 'blank' });
      const { shot } = await ss.addShot('alias-demo', {
        title: 'Alias Shot',
        shotSlug: 'alias-shot',
        scaffoldTemplate: 'blank',
        durationFrames: 120,
      });
      assert.equal(shot.sceneRelPath, 'scenes/alias-shot.js');
      const src = await fs.readFile(path.join(realCanon, 'projects', 'alias-demo', 'scenes', 'alias-shot.js'), 'utf8');
      assert.ok(src.includes('../../../src/index.js'), `Expected portable relative import, got:\n${src}`);
      assert.equal(/\.\/[A-Za-z]:\//.test(src), false);
    } finally {
      await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

/**
 * W12-M8 (ADR-062): Pure-Node unit, security, concurrency, route & static hygiene tests
 * for System 5 — Render Manager (`fremion.render-queue/v1`) and
 * System 6 — Workspace Customization (`fremion.workspace-layouts/v1`).
 *
 * CI job: `unit-matrix` (ZERO Chrome, ZERO FFmpeg, ZERO startStudioServer).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  RENDER_QUEUE_SCHEMA,
  BUILTIN_RENDER_PRESETS,
  MAX_RENDER_HISTORY,
  validateNamingTemplate,
  validateOutputSubdir,
  formatOutputBaseName,
  RenderQueueStore,
} from '../src/studio/w12/render-queue-store.js';
import { createRenderQueueRoutes } from '../src/studio/w12/render-routes.js';
import {
  WORKSPACE_LAYOUT_SCHEMA,
  BUILTIN_LAYOUT_PRESETS,
  validateLayoutPatch,
  WorkspaceLayoutStore,
} from '../src/studio/w12/workspace-layout-store.js';
import { createWorkspaceLayoutRoutes } from '../src/studio/w12/workspace-layout-routes.js';
import { ProjectStore } from '../src/studio/w12/project-store.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
}

async function listFilesRecursive(dir) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFilesRecursive(full)));
    else out.push(full);
  }
  return out;
}

function makeMockIo() {
  const sendJson = (res, status, payload) => {
    res.statusCode = status;
    res.body = payload;
  };
  const readRequestBody = async (req) => req.rawBody || '';
  return { sendJson, readRequestBody };
}

function makeHttpTestServer(handler) {
  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = await handler(req, res, parsedUrl.pathname, parsedUrl);
    if (!handled) {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

describe('W12-M8 System 5: RenderQueueStore & Security', () => {
  it('exposes 8 immutable built-in presets, validates naming templates and outputSubdir strictly', async () => {
    assert.equal(RENDER_QUEUE_SCHEMA, 'fremion.render-queue/v1');
    assert.equal(BUILTIN_RENDER_PRESETS.length, 8);
    const ids = BUILTIN_RENDER_PRESETS.map((p) => p.id);
    for (const id of [
      'mp4-1080p60', 'mp4-4k60', 'mp4-shorts-9x16', 'mp4-square-1x1',
      'png-sequence', 'png-thumbnail', 'wav-audio', 'project-bundle',
    ]) {
      assert.ok(ids.includes(id), `Missing built-in preset ${id}`);
    }

    assert.equal(
      formatOutputBaseName('{project}_{scene}_{preset}_{format}_{seq}_{width}x{height}_{fps}', {
        projectId: 'my-proj', sceneId: 'intro', presetId: 'mp4-1080p60', format: 'mp4', seq: 7, width: 1920, height: 1080, fps: 60,
      }),
      'my-proj_intro_mp4-1080p60_mp4_0007_1920x1080_60',
    );
    assert.throws(() => validateNamingTemplate('{scene}_{timestamp}'), (e) => e.statusCode === 400);
    assert.throws(() => validateNamingTemplate('{scene}_{date}'), (e) => e.statusCode === 400);
    assert.throws(() => validateNamingTemplate('../escape'), (e) => e.statusCode === 400);
    assert.throws(() => validateNamingTemplate('a/b'), (e) => e.statusCode === 400);
    assert.throws(() => validateNamingTemplate('{unclosed'), (e) => e.statusCode === 400);

    assert.equal(validateOutputSubdir('renders/exports'), 'renders/exports');
    assert.throws(() => validateOutputSubdir('../outside'), (e) => e.statusCode === 403);
    assert.throws(() => validateOutputSubdir('/abs/path'), (e) => e.statusCode === 400);
    assert.throws(() => validateOutputSubdir('.fremion/out'), (e) => e.statusCode === 403);
    assert.throws(() => validateOutputSubdir('CON'), (e) => e.statusCode === 403);
  });

  it('persists custom presets CRUD, blocks built-in overwrite/delete (403), and enforces managed-project requirement for bundle/sequence', async () => {
    await withTempDir('fm-w12m8-rq-presets-', async (tmp) => {
      const sceneDir = path.join(tmp, 'standalone');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, '// scene\n', 'utf8');

      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        renderExecutor: async ({ outputAbsPath }) => {
          await fs.writeFile(outputAbsPath, Buffer.from('ok'));
          return { byteSize: 2, sha256: crypto.createHash('sha256').update('ok').digest('hex') };
        },
      });

      const created = await store.createPreset(scenePath, {
        id: 'draft-720p',
        label: 'Bản nháp 720p',
        format: 'mp4',
        width: 1280,
        height: 720,
        fps: 30,
        crf: 24,
        includeAudio: false,
        mastering: false,
        scope: 'scene',
      });
      assert.equal(created.preset.builtIn, false);
      assert.equal(created.queue.presets.length, 9);

      // Built-in protection
      await assert.rejects(() => store.createPreset(scenePath, { id: 'mp4-1080p60', label: 'Hijack', format: 'mp4' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.deletePreset(scenePath, 'mp4-4k60'), (e) => e.statusCode === 403);

      // Prototype pollution & unknown key rejection
      const evil = JSON.parse('{"namingTemplate":"{scene}","__proto__":{"polluted":true}}');
      await assert.rejects(() => store.updateSettings(scenePath, evil), (e) => e.statusCode === 400);
      await assert.rejects(() => store.updateSettings(scenePath, { badField: 1 }), (e) => e.statusCode === 400);

      // Standalone rejects bundle & sequence + unsupported format+scope combos + dual jobs/presetIds
      await assert.rejects(() => store.enqueue(scenePath, { presetId: 'project-bundle' }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.enqueue(scenePath, { presetId: 'mp4-1080p60', scope: 'sequence' }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.enqueue(scenePath, { presetId: 'mp4-1080p60', scope: 'frame', frame: 0 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.enqueue(scenePath, { presetId: 'wav-audio', scope: 'frame', frame: 0 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.enqueue(scenePath, { presetId: 'png-thumbnail', scope: 'range', startFrame: 0, endFrame: 1 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.enqueue(scenePath, { presetIds: ['png-thumbnail'], jobs: [{ presetId: 'wav-audio' }] }), (e) => e.statusCode === 400);

      // Delete custom preset works
      const afterDel = await store.deletePreset(scenePath, 'draft-720p');
      assert.equal(afterDel.presets.length, 8);
      await store.dispose();
    });
  });

  it('drains queued jobs across multiple distinct scene/project queues without starving the second queue and exposes nextJobSeq', async () => {
    await withTempDir('fm-w12m8-rq-multi-', async (tmp) => {
      const sceneDirA = path.join(tmp, 'sceneA');
      const sceneDirB = path.join(tmp, 'sceneB');
      await fs.mkdir(sceneDirA, { recursive: true });
      await fs.mkdir(sceneDirB, { recursive: true });
      const sceneA = path.join(sceneDirA, 'scene.js');
      const sceneB = path.join(sceneDirB, 'scene.js');
      await fs.writeFile(sceneA, '// A\n', 'utf8');
      await fs.writeFile(sceneB, '// B\n', 'utf8');

      let startedAResolve;
      const startedA = new Promise((r) => { startedAResolve = r; });
      let releaseA;
      const executed = [];

      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        renderExecutor: async ({ job, scenePath, outputAbsPath }) => {
          executed.push(`${path.basename(path.dirname(scenePath))}:${job.id}`);
          if (scenePath === sceneA) {
            startedAResolve();
            await new Promise((r) => { releaseA = r; });
          }
          const buf = Buffer.from(`ok:${job.id}`);
          await fs.writeFile(outputAbsPath, buf);
          return { byteSize: buf.byteLength, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
        },
      });

      const enqA = await store.enqueue(sceneA, { presetId: 'png-thumbnail', scope: 'frame', frame: 0 });
      await startedA;
      assert.equal(store.isBusy(), true);
      const enqB = await store.enqueue(sceneB, { presetId: 'png-thumbnail', scope: 'frame', frame: 0 });
      assert.equal(enqA.queue.nextJobSeq, 2);
      assert.equal(enqB.queue.nextJobSeq, 2);
      releaseA();
      await store.waitForIdle();
      assert.equal(store.isBusy(), false);
      assert.deepEqual(executed, ['sceneA:job_0001', 'sceneB:job_0001']);
      const loadedB = await store.load(sceneB);
      assert.equal(loadedB.history[0]?.status, 'completed');
      assert.equal(loadedB.nextJobSeq, 2);
      await store.dispose();
    });
  });

  it('runs multi-job FIFO sequentially, supports pause/resume, cancel mid-flight, reorder, retry, diagnostics, compare & crash recovery', async () => {
    await withTempDir('fm-w12m8-rq-fifo-', async (tmp) => {
      const projectsRoot = path.join(tmp, 'projects');
      const projDir = path.join(projectsRoot, 'demo-proj');
      const scenesDir = path.join(projDir, 'scenes');
      await fs.mkdir(scenesDir, { recursive: true });
      await fs.writeFile(path.join(projDir, 'fremion.project.json'), JSON.stringify({ id: 'demo-proj' }), 'utf8');
      const scenePath = path.join(scenesDir, 'scene.js');
      await fs.writeFile(scenePath, '// scene\n', 'utf8');

      const log = [];
      let concurrent = 0;
      let maxConcurrent = 0;
      let releaseFirst = null;
      let firstStartedResolve = null;
      const firstStarted = new Promise((r) => { firstStartedResolve = r; });

      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        projectsRoot,
        renderExecutor: async ({ job, outputAbsPath, signal, onProgress }) => {
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          log.push(`start:${job.id}`);
          try {
            if (job.config.section === 'hold-cancel') {
              firstStartedResolve();
              await new Promise((resolve, reject) => {
                releaseFirst = resolve;
                signal.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled by user'), { name: 'AbortError' })), { once: true });
              });
            }
            if (job.config.section === 'fail-ffmpeg') {
              throw new Error('FFmpeg binary not found on PATH');
            }
            await onProgress({ progress: 0.5, stage: 'rendering' });
            const payload = Buffer.from(`artifact:${job.id}:${job.presetId}:${job.config.frame ?? 'all'}`);
            await fs.writeFile(outputAbsPath, payload);
            return {
              byteSize: payload.byteLength,
              sha256: crypto.createHash('sha256').update(payload).digest('hex'),
              durationFrames: job.config.scope === 'frame' ? 1 : 60,
            };
          } finally {
            concurrent -= 1;
            log.push(`end:${job.id}`);
          }
        },
      });

      // Verify project-level storage path (<projectDir>/render-queue.json)
      await store.pause(scenePath);
      const batch = await store.enqueue(scenePath, {
        presetIds: ['png-thumbnail', 'mp4-1080p60'],
        width: 1280,
        height: 720,
      }, { sceneMeta: { id: 'intro', durationInFrames: 120 } });
      assert.equal(batch.createdJobs.length, 2);
      const [j1, j2] = batch.createdJobs;
      assert.equal(batch.queue.paused, true);
      assert.equal(batch.queue.jobs.length, 2);
      assert.equal(batch.queue.projectId, 'demo-proj');
      const queueDiskPath = path.join(projDir, 'render-queue.json');
      await fs.access(queueDiskPath);

      // Reorder while paused: j2 up before j1
      const reordered = await store.reorderJob(scenePath, j2.id, { direction: 'up' });
      assert.equal(reordered.jobs[0].id, j2.id);

      // ExpectedSeq conflict guard (409)
      await assert.rejects(() => store.pause(scenePath, { expectedSeq: 0 }), (e) => e.statusCode === 409);

      // Resume runs FIFO sequentially (j2 then j1)
      await store.resume(scenePath);
      await store.waitForIdle();
      assert.equal(maxConcurrent, 1, 'Worker must never execute >1 job concurrently');
      assert.deepEqual(log, [`start:${j2.id}`, `end:${j2.id}`, `start:${j1.id}`, `end:${j1.id}`]);

      // Compare A vs B
      const cmp = await store.compareJobs(scenePath, j1.id, j2.id);
      assert.equal(cmp.artifactDiffs.sha256Match, false);
      assert.ok(cmp.configDiffs.some((d) => d.key === 'format' && d.changed === true));
      assert.equal(cmp.jobA.previewUrl, `/api/render-queue/output?jobId=${j1.id}&variant=preview`);

      // Failure diagnostics + retry
      const failJob = await store.enqueue(scenePath, { presetId: 'mp4-1080p60', scope: 'section', section: 'fail-ffmpeg' });
      await store.waitForIdle();
      const afterFail = await store.load(scenePath);
      const failedEntry = afterFail.history.find((h) => h.id === failJob.createdJobs[0].id);
      assert.equal(failedEntry.status, 'failed');
      assert.equal(failedEntry.diagnosticHint, 'hint.ffmpegMissing');

      const retried = await store.retryJob(scenePath, failedEntry.id);
      await store.waitForIdle();
      assert.equal(retried.createdJob.retryOf, failedEntry.id);

      // Cancel mid-flight
      const cancelJobEnq = await store.enqueue(scenePath, { presetId: 'mp4-1080p60', scope: 'section', section: 'hold-cancel' });
      await firstStarted;
      const afterCancel = await store.cancelJob(scenePath, cancelJobEnq.createdJobs[0].id);
      const cancelledEntry = afterCancel.history.find((h) => h.id === cancelJobEnq.createdJobs[0].id);
      assert.equal(cancelledEntry.status, 'cancelled');
      if (releaseFirst) releaseFirst();

      // Crash recovery: inject stale 'running' job directly on disk
      const diskDoc = JSON.parse(await fs.readFile(queueDiskPath, 'utf8'));
      diskDoc.jobs.push({
        id: 'job_stale_99', status: 'running', stage: 'rendering', format: 'mp4', scope: 'scene', config: {}, outputRelPath: 'renders/stale.mp4',
      });
      await fs.writeFile(queueDiskPath, JSON.stringify(diskDoc, null, 2), 'utf8');
      const recovered = await store.load(scenePath);
      assert.equal(recovered.jobs.some((j) => j.id === 'job_stale_99'), false);
      assert.equal(recovered.history.find((h) => h.id === 'job_stale_99')?.diagnosticHint, 'hint.interrupted');

      // History cap check
      assert.ok(recovered.history.length <= MAX_RENDER_HISTORY);

      // Clear finished & delete checks
      const cleared = await store.clearFinished(scenePath);
      assert.equal(cleared.history.length, 0);
      await store.dispose();
    });
  });

  it('enforces auth, 405, prototype pollution, If-Match 409, CSP sandbox, Range 206/416, and symlink block in render-routes.js', async () => {
    await withTempDir('fm-w12m8-rq-routes-', async (tmp) => {
      const sceneDir = path.join(tmp, 's');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, '// s\n', 'utf8');
      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        renderExecutor: async ({ outputAbsPath }) => {
          const buf = Buffer.from('0123456789ABCDEF');
          await fs.writeFile(outputAbsPath, buf);
          return { byteSize: buf.byteLength, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
        },
      });
      const enq = await store.enqueue(scenePath, { presetId: 'mp4-1080p60' });
      await store.waitForIdle();
      const jobId = enq.createdJobs[0].id;

      // Also write a JSON artifact to confirm CSP sandbox header on non-media
      const jsonEnq = await store.enqueue(scenePath, { presetId: 'png-sequence', scope: 'range', startFrame: 0, endFrame: 0 });
      await store.waitForIdle();
      const jsonJobId = jsonEnq.createdJobs[0].id;

      const handler = createRenderQueueRoutes({
        renderQueueStore: store,
        sendJson: (res, status, payload) => {
          const body = Buffer.from(JSON.stringify(payload));
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(body);
        },
        readRequestBody: async (req) => {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          return Buffer.concat(chunks).toString('utf8');
        },
        verifyCollabRead: (req) => (req.headers['x-auth'] === 'no' ? { ok: false, status: 401, error: 'Unauthorized' } : { ok: true }),
        verifyHumanMutation: (req) => (req.headers['x-human'] === 'no' ? { ok: false, status: 403, error: 'Human only' } : { ok: true }),
        getActiveScenePath: () => scenePath,
        getActiveSceneMeta: () => ({ id: 's', width: 1920, height: 1080, fps: 60, durationInFrames: 60 }),
      });

      const srv = await makeHttpTestServer(handler);
      try {
        // 401 / 403 auth checks
        assert.equal((await fetch(`${srv.url}/api/render-queue`, { headers: { 'x-auth': 'no' } })).status, 401);
        assert.equal((await fetch(`${srv.url}/api/render-queue/pause`, { method: 'POST', headers: { 'x-human': 'no' } })).status, 403);

        // 405 Method Not Allowed matrix
        for (const [m, p] of [
          ['POST', '/api/render-queue'],
          ['GET', '/api/render-queue/settings'],
          ['GET', '/api/render-queue/pause'],
          ['GET', '/api/render-queue/resume'],
          ['GET', '/api/render-queue/clear-finished'],
          ['GET', '/api/render-queue/presets'],
          ['POST', '/api/render-queue/presets/foo'],
          ['GET', '/api/render-queue/jobs'],
          ['POST', `/api/render-queue/jobs/${jobId}`],
          ['GET', `/api/render-queue/jobs/${jobId}/cancel`],
          ['GET', `/api/render-queue/jobs/${jobId}/retry`],
          ['POST', '/api/render-queue/output'],
          ['GET', '/api/render-queue/compare'],
        ]) {
          const r = await fetch(`${srv.url}${p}`, { method: m });
          assert.equal(r.status, 405, `Expected 405 for ${m} ${p}, got ${r.status}`);
        }

        // If-Match 409 & prototype pollution 400
        assert.equal((await fetch(`${srv.url}/api/render-queue/pause`, {
          method: 'POST',
          headers: { 'If-Match': '"0"' },
          body: '{}',
        })).status, 409);
        assert.equal((await fetch(`${srv.url}/api/render-queue/settings`, {
          method: 'PATCH',
          body: '{"__proto__":{"x":1}}',
        })).status, 400);

        // Range 206 + nosniff + no-store
        const r206 = await fetch(`${srv.url}/api/render-queue/output?jobId=${jobId}`, {
          headers: { Range: 'bytes=0-3' },
        });
        assert.equal(r206.status, 206);
        assert.equal(r206.headers.get('cache-control'), 'no-store');
        assert.equal(r206.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(r206.headers.get('content-range'), 'bytes 0-3/16');
        assert.equal(await r206.text(), '0123');

        // Range 416
        const r416 = await fetch(`${srv.url}/api/render-queue/output?jobId=${jobId}`, {
          headers: { Range: 'bytes=99-120' },
        });
        assert.equal(r416.status, 416);

        // Non-media CSP sandbox header
        const rJson = await fetch(`${srv.url}/api/render-queue/output?jobId=${jsonJobId}`);
        assert.equal(rJson.status, 200);
        assert.equal(rJson.headers.get('content-security-policy'), "sandbox; default-src 'none'");

        // Symlink output file rejected 403
        const secretFile = path.join(tmp, 'secret.txt');
        await fs.writeFile(secretFile, 'TOPSECRET', 'utf8');
        const linkEnq = await store.enqueue(scenePath, { presetId: 'png-thumbnail' });
        await store.waitForIdle();
        const linkJobId = linkEnq.createdJobs[0].id;
        const loaded = await store.load(scenePath);
        const targetAbs = path.join(sceneDir, loaded.history.find((h) => h.id === linkJobId).outputRelPath);
        await fs.unlink(targetAbs);
        await fs.symlink(secretFile, targetAbs);
        const rSym = await fetch(`${srv.url}/api/render-queue/output?jobId=${linkJobId}`);
        assert.equal(rSym.status, 403);
      } finally {
        await srv.close();
        await store.dispose();
      }
    });
  });
});

describe('W12-M8 System 6: WorkspaceLayoutStore & Routes', () => {
  it('provides 6 immutable built-in presets, user+project persistence, CRUD, active-delete fallback, and validation', async () => {
    await withTempDir('fm-w12m8-ws-', async (tmp) => {
      const projectsRoot = path.join(tmp, 'projects');
      const projDir = path.join(projectsRoot, 'proj-a');
      await fs.mkdir(projDir, { recursive: true });
      await fs.writeFile(path.join(projDir, 'fremion.project.json'), JSON.stringify({ id: 'proj-a' }), 'utf8');

      assert.equal(WORKSPACE_LAYOUT_SCHEMA, 'fremion.workspace-layouts/v1');
      assert.equal(BUILTIN_LAYOUT_PRESETS.length, 6);
      assert.deepEqual(
        BUILTIN_LAYOUT_PRESETS.map((p) => p.id),
        ['default', 'storyboard', 'character-animation', 'camera-layout', 'preview-review', 'production'],
      );

      // Invalid permutation & bounds
      assert.throws(() => validateLayoutPatch({ rightTabOrder: ['inspector', 'inspector', 'qa'] }), (e) => e.statusCode === 400);
      assert.throws(() => validateLayoutPatch({ panes: { leftWidth: 100 } }), (e) => e.statusCode === 400);
      assert.throws(() => validateLayoutPatch({ workspaceMode: 'invalid' }), (e) => e.statusCode === 400);

      const store = new WorkspaceLayoutStore({ workspaceRoot: tmp, projectsRoot });
      const initial = await store.load();
      assert.equal(initial.activeLayoutId, 'default');
      assert.equal(initial.presets.length, 6);

      // Built-in immutable (403)
      await assert.rejects(() => store.updatePreset('default', { name: 'Bad' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.deletePreset('production'), (e) => e.statusCode === 403);

      // User custom CRUD + liveOverrides
      const created = await store.savePreset({
        name: 'Tùy chỉnh Người dùng',
        scope: 'user',
        layout: { panes: { leftWidth: 310, rightWidth: 360, timelineHeight: 240 }, rightTabOrder: ['qa', 'inspector', 'collab'] },
      });
      assert.equal(created.workspaceLayouts.activeLayoutId, created.preset.id);
      await fs.access(path.join(tmp, '.fremion-library', 'workspace-layouts.json'));

      const renamed = await store.updatePreset(created.preset.id, { name: 'Bố cục Biên tập', scope: 'user' });
      assert.equal(renamed.preset.name, 'Bố cục Biên tập');

      const dup = await store.duplicatePreset('camera-layout', { scope: 'project', projectId: 'proj-a' });
      assert.equal(dup.preset.scope, 'project');
      await fs.access(path.join(projDir, 'workspace-layouts.json'));

      const projLoaded = await store.load({ projectId: 'proj-a' });
      assert.equal(projLoaded.hasProjectOverride, true);
      assert.equal(projLoaded.activeLayoutId, dup.preset.id);

      // Deleting active custom preset falls back to 'default'
      const afterDelProj = await store.deletePreset(dup.preset.id, { scope: 'project', projectId: 'proj-a' });
      assert.equal(afterDelProj.activeLayoutId, 'default');

      // Reset clears project override AND resets user layout to 'default' (#8)
      const afterReset = await store.resetToDefault({ clearProjectOverride: true, projectId: 'proj-a' });
      assert.equal(afterReset.hasProjectOverride, false);
      assert.equal(afterReset.activeLayoutId, 'default');

      // Routes auth / 405 / expectedSeq / prototype pollution
      const { sendJson, readRequestBody } = makeMockIo();
      const handler = createWorkspaceLayoutRoutes({
        workspaceLayoutStore: store,
        sendJson,
        readRequestBody,
        verifyCollabRead: (req) => (req.headers.fail ? { ok: false, status: 401, error: 'no' } : { ok: true }),
        verifyHumanMutation: (req) => (req.headers.agent ? { ok: false, status: 403, error: 'human only' } : { ok: true }),
        getActiveScenePath: () => path.join(projDir, 'scene.js'),
        getActiveProjectId: () => 'proj-a',
      });
      const call = async (method, pathname, { headers = {}, body = null } = {}) => {
        const res = { statusCode: 200, body: null };
        await handler({ method, url: pathname, headers, rawBody: body ? JSON.stringify(body) : '' }, res, pathname);
        return res;
      };
      assert.equal((await call('GET', '/api/workspace-layouts', { headers: { fail: '1' } })).statusCode, 401);
      assert.equal((await call('POST', '/api/workspace-layouts/apply', { headers: { agent: '1' }, body: { presetId: 'production' } })).statusCode, 403);
      assert.equal((await call('POST', '/api/workspace-layouts')).statusCode, 405);
      assert.equal((await call('GET', '/api/workspace-layouts/apply')).statusCode, 405);
      assert.equal((await call('GET', '/api/workspace-layouts/live')).statusCode, 405);
      assert.equal((await call('PATCH', '/api/workspace-layouts/presets')).statusCode, 405);
      assert.equal((await call('GET', '/api/workspace-layouts/presets/default/duplicate')).statusCode, 405);
      assert.equal((await call('GET', '/api/workspace-layouts/reset')).statusCode, 405);
      assert.equal((await call('POST', '/api/workspace-layouts/apply', { body: { presetId: 'default', expectedSeq: 999 } })).statusCode, 409);
      assert.equal((await call('PATCH', '/api/workspace-layouts/live', { body: '{"patch":{"__proto__":{"a":1}}}' })).statusCode, 400);
    });
  });
});

describe('W12-M8: Recursive UI Hygiene, Zero performance.now() & 1:1 VI/EN NFC Parity', () => {
  it('scans src/studio/ui/w12/**, src/studio/w12/sidecars/**, w12.css and i18n keys', async () => {
    const targets = [
      ...(await listFilesRecursive(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'w12'))),
      ...(await listFilesRecursive(path.join(REPO_ROOT, 'src', 'studio', 'w12', 'sidecars'))),
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'render-queue-store.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'render-routes.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'workspace-layout-store.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'workspace-layout-routes.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'ui', 'w12.css'),
    ];
    const m8Files = new Set([
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'render-queue-store.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'render-routes.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'workspace-layout-store.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'w12', 'workspace-layout-routes.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'ui', 'w12', 'render-queue-panel.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'ui', 'w12', 'dock-layout-manager.js'),
    ]);
    const unsafeRe = /\.(?:innerHTML|outerHTML|insertAdjacentHTML|cssText)\b|\beval\s*\(|\bnew\s+Function\b|\bdocument\.write\b|window\.(?:confirm|alert|prompt)\s*\(/i;
    for (const file of targets) {
      const text = await fs.readFile(file, 'utf8');
      const rel = path.relative(REPO_ROOT, file);
      assert.equal(/\bMath\.random\s*\(/.test(text), false, `${rel} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(text), false, `${rel} must not use Date.now()`);
      if (m8Files.has(file)) {
        assert.equal(/\bperformance\.now\s*\(/.test(text), false, `${rel} must not use performance.now()`);
      }
      assert.equal(/\bGeorgia\b/i.test(text), false, `${rel} must not reference Georgia`);
      assert.equal(/https?:\/\//i.test(text), false, `${rel} must not contain external URLs`);
      assert.equal(unsafeRe.test(text), false, `${rel} must not contain unsafe DOM sinks or alert/confirm/prompt`);
    }

    const i18nText = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'i18n.js'), 'utf8');
    const viStart = i18nText.indexOf('  vi: {');
    const enStart = i18nText.indexOf('  en: {');
    const dictEnd = i18nText.indexOf('\n};', enStart);
    const keyRe = /^\s*'([^']+)':/gm;
    const viKeys = new Set([...i18nText.slice(viStart, enStart).matchAll(keyRe)].map((m) => m[1]));
    const enKeys = new Set([...i18nText.slice(enStart, dictEnd).matchAll(keyRe)].map((m) => m[1]));
    assert.deepEqual([...viKeys].filter((k) => !enKeys.has(k)), [], 'Missing keys in EN');
    assert.deepEqual([...enKeys].filter((k) => !viKeys.has(k)), [], 'Missing keys in VI');
    for (const prefix of ['w12.render.', 'w12.ws.']) {
      assert.ok([...viKeys].filter((k) => k.startsWith(prefix)).length >= 30, `Expected >=30 ${prefix} keys`);
    }
    assert.equal(i18nText, i18nText.normalize('NFC'), 'i18n.js must be strictly NFC normalized');
  });
});

describe('W12-M8 Hostile QA Remediation Regression Tests (#1–#16)', () => {
  it('#1 defaults to 248px left drawer and 304px right dock across store and CSS', async () => {
    const defPreset = BUILTIN_LAYOUT_PRESETS.find((p) => p.id === 'default');
    assert.equal(defPreset.panes.leftWidth, 248);
    assert.equal(defPreset.panes.rightWidth, 304);
    const css = await fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'ui', 'w12.css'), 'utf8');
    assert.match(css, /--fm-w12-left-w,\s*248px/);
    assert.match(css, /--fm-w12-right-w,\s*304px/);
  });

  it('#2 & #20 serves Vietnamese NFC filenames with RFC 5987 Content-Disposition and supports HEAD', async () => {
    await withTempDir('fm-w12m8-vi-hdr-', async (tmp) => {
      const sceneDir = path.join(tmp, 's');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, '// s\n', 'utf8');
      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        renderExecutor: async ({ outputAbsPath }) => {
          const buf = Buffer.from('VIETNAMESE_DATA');
          await fs.writeFile(outputAbsPath, buf);
          return { byteSize: buf.byteLength, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
        },
      });
      const viSceneId = 'Cảnh_mở_đầu'.normalize('NFC');
      const enq = await store.enqueue(scenePath, { presetId: 'mp4-1080p60' }, { sceneMeta: { id: viSceneId, durationInFrames: 60 } });
      await store.waitForIdle();
      const jobId = enq.createdJobs[0].id;

      const handler = createRenderQueueRoutes({
        renderQueueStore: store,
        sendJson: (res, status, payload) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        },
        readRequestBody: async (req) => {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          return Buffer.concat(chunks).toString('utf8');
        },
        verifyCollabRead: () => ({ ok: true }),
        verifyHumanMutation: () => ({ ok: true }),
        getActiveScenePath: () => scenePath,
      });
      const srv = await makeHttpTestServer(handler);
      try {
        const resGet = await fetch(`${srv.url}/api/render-queue/output?jobId=${jobId}`);
        assert.equal(resGet.status, 200);
        const cd = resGet.headers.get('content-disposition') || '';
        assert.match(cd, /filename="Canh_mo_dau_mp4-1080p60_0001\.mp4"/);
        assert.ok(cd.includes(`filename*=UTF-8''${encodeURIComponent(`${viSceneId}_mp4-1080p60_0001.mp4`)}`));
        assert.equal(await resGet.text(), 'VIETNAMESE_DATA');

        const resHead = await fetch(`${srv.url}/api/render-queue/output?jobId=${jobId}`, { method: 'HEAD' });
        assert.equal(resHead.status, 200);
        assert.equal(resHead.headers.get('content-length'), '15');
        assert.equal(await resHead.text(), '');
      } finally {
        await srv.close();
        await store.dispose();
      }
    });
  });

  it('#3 excludes renders, active outputSubdir, render-queue.json and workspace-layouts.json from packageProject and auditIntegrity', async () => {
    await withTempDir('fm-w12m8-pkg-excl-', async (tmp) => {
      const projectsRoot = path.join(tmp, 'projects');
      const packagesRoot = path.join(tmp, 'packages');
      const scenesRoot = path.join(tmp, 'scenes');
      const assetsRoot = path.join(tmp, 'assets');
      await fs.mkdir(scenesRoot, { recursive: true });
      await fs.mkdir(assetsRoot, { recursive: true });
      const ps = new ProjectStore({ workspaceRoot: tmp, projectsRoot, scenesRoot, packagesRoot, assetsRoot });
      const created = await ps.createProject({ title: 'Clean Bundle', projectId: 'clean-proj' });
      const projDir = path.join(projectsRoot, created.projectId);
      await fs.mkdir(path.join(projDir, 'renders'), { recursive: true });
      await fs.writeFile(path.join(projDir, 'renders', 'out.mp4'), 'FAKE_MP4', 'utf8');
      await fs.mkdir(path.join(projDir, 'exports', 'final'), { recursive: true });
      await fs.writeFile(path.join(projDir, 'exports', 'final', 'clip.mp4'), 'FAKE_CUSTOM', 'utf8');
      await fs.writeFile(path.join(projDir, 'render-queue.json'), JSON.stringify({
        schema: RENDER_QUEUE_SCHEMA,
        outputSubdir: 'exports/final',
        jobs: [],
        history: [],
      }), 'utf8');
      await fs.writeFile(path.join(projDir, 'workspace-layouts.json'), '{not-valid-json', 'utf8');

      const audit = await ps.auditIntegrity('clean-proj');
      assert.deepEqual(audit.unusedFiles, []);
      assert.deepEqual(audit.invalidJson, []);
      assert.equal(audit.score, 100);

      const dry = await ps.packageProject('clean-proj', { dryRun: true });
      const paths = dry.files.map((f) => f.path);
      assert.equal(paths.some((p) => p.startsWith('renders/') || p.startsWith('exports/') || p === 'render-queue.json' || p === 'workspace-layouts.json'), false);

      // Verify protected root directories (scenes, assets) are never excluded even if referenced in render-queue.json
      await fs.mkdir(path.join(projDir, 'scenes'), { recursive: true });
      await fs.writeFile(path.join(projDir, 'scenes', 'keep.js'), '// keep\n', 'utf8');
      await fs.mkdir(path.join(projDir, 'assets'), { recursive: true });
      await fs.writeFile(path.join(projDir, 'assets', 'keep.png'), 'PNG', 'utf8');
      await fs.writeFile(path.join(projDir, 'render-queue.json'), JSON.stringify({
        schema: RENDER_QUEUE_SCHEMA,
        outputSubdir: 'scenes',
        jobs: [{ config: { outputSubdir: 'assets' } }],
        history: [],
      }), 'utf8');
      const dryProtected = await ps.packageProject('clean-proj', { dryRun: true });
      const protectedPaths = dryProtected.files.map((f) => f.path);
      assert.ok(protectedPaths.includes('scenes/keep.js'), 'scenes/ must never be excluded from project bundle');
      assert.ok(protectedPaths.includes('assets/keep.png'), 'assets/ must never be excluded from project bundle');
    });
  });

  it('#4 returns 409 Conflict for enqueue and retry when active scene mode is memory', async () => {
    await withTempDir('fm-w12m8-mem-409-', async (tmp) => {
      const sceneDir = path.join(tmp, 's');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, '// s\n', 'utf8');
      const store = new RenderQueueStore({ workspaceRoot: tmp });
      const { sendJson, readRequestBody } = makeMockIo();
      const handler = createRenderQueueRoutes({
        renderQueueStore: store,
        sendJson,
        readRequestBody,
        verifyCollabRead: () => ({ ok: true }),
        verifyHumanMutation: () => ({ ok: true }),
        getActiveScenePath: () => scenePath,
        getActiveSceneMode: () => 'memory',
      });
      const r1 = { statusCode: 200, body: null };
      await handler({ method: 'POST', url: '/api/render-queue/jobs', headers: {}, rawBody: '{"presetId":"mp4-1080p60"}' }, r1, '/api/render-queue/jobs');
      assert.equal(r1.statusCode, 409);
      const r2 = { statusCode: 200, body: null };
      await handler({ method: 'POST', url: '/api/render-queue/jobs/job_0001/retry', headers: {}, rawBody: '{}' }, r2, '/api/render-queue/jobs/job_0001/retry');
      assert.equal(r2.statusCode, 409);
      await store.dispose();
    });
  });

  it('#5 cleans up partial png-sequence directory and single-file output on cancel/abort', async () => {
    await withTempDir('fm-w12m8-cleanup-', async (tmp) => {
      const sceneDir = path.join(tmp, 's');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, '// s\n', 'utf8');
      let startedResolve;
      const started = new Promise((r) => { startedResolve = r; });
      let createdSeqDir = null;
      let createdFile = null;

      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        renderExecutor: async ({ job, outputAbsPath, sequenceDirAbsPath, signal }) => {
          if (job.format === 'png-sequence') {
            createdSeqDir = sequenceDirAbsPath;
            await fs.mkdir(sequenceDirAbsPath, { recursive: true });
            await fs.writeFile(path.join(sequenceDirAbsPath, 'frame_000000.png'), 'PARTIAL');
            startedResolve();
            await new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })), { once: true });
            });
          }
          createdFile = outputAbsPath;
          await fs.writeFile(outputAbsPath, 'PARTIAL_MP4');
          throw new Error('simulated failure');
        },
      });

      const seqEnq = await store.enqueue(scenePath, { presetId: 'png-sequence', scope: 'range', startFrame: 0, endFrame: 2 });
      await started;
      await store.cancelJob(scenePath, seqEnq.createdJobs[0].id);
      assert.ok(createdSeqDir);
      await assert.rejects(() => fs.access(createdSeqDir));

      await store.enqueue(scenePath, { presetId: 'mp4-1080p60' });
      await store.waitForIdle();
      assert.ok(createdFile);
      await assert.rejects(() => fs.access(createdFile));
      await store.dispose();
    });
  });

  it('#6 defers queued jobs cleanly while legacy render is busy instead of permanently failing them', async () => {
    await withTempDir('fm-w12m8-defer-', async (tmp) => {
      const sceneDir = path.join(tmp, 's');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, '// s\n', 'utf8');
      let legacyBusy = true;
      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        canStartJob: () => !legacyBusy,
        renderExecutor: async ({ outputAbsPath }) => {
          const buf = Buffer.from('DEFERRED_OK');
          await fs.writeFile(outputAbsPath, buf);
          return { byteSize: buf.byteLength, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
        },
      });
      const enq = await store.enqueue(scenePath, { presetId: 'png-thumbnail' });
      await store.waitForIdle();
      const mid = await store.load(scenePath);
      assert.equal(mid.jobs.length, 1);
      assert.equal(mid.jobs[0].status, 'queued');
      assert.equal(mid.history.length, 0);

      legacyBusy = false;
      store.kickPending();
      await store.waitForIdle();
      const done = await store.load(scenePath);
      assert.equal(done.jobs.length, 0);
      assert.equal(done.history.find((h) => h.id === enq.createdJobs[0].id)?.status, 'completed');
      await store.dispose();
    });
  });

  it('#8 applies preset to project scope when omitted, activates user savePreset while project override active, and resets to default', async () => {
    await withTempDir('fm-w12m8-ws-scope-', async (tmp) => {
      const projectsRoot = path.join(tmp, 'projects');
      const projDir = path.join(projectsRoot, 'proj-b');
      await fs.mkdir(projDir, { recursive: true });
      await fs.writeFile(path.join(projDir, 'fremion.project.json'), JSON.stringify({ id: 'proj-b' }), 'utf8');
      const store = new WorkspaceLayoutStore({ workspaceRoot: tmp, projectsRoot });

      await store.applyPreset({ presetId: 'storyboard', scope: 'project', projectId: 'proj-b' });
      const appliedOmitted = await store.applyPreset({ presetId: 'camera-layout', projectId: 'proj-b' });
      assert.equal(appliedOmitted.activeScope, 'project');
      assert.equal(appliedOmitted.activeLayoutId, 'camera-layout');

      const saved = await store.savePreset({
        name: 'User Override Preset',
        scope: 'user',
        projectId: 'proj-b',
        layout: { panes: { leftWidth: 280, rightWidth: 340, timelineHeight: 200 } },
      });
      assert.equal(saved.workspaceLayouts.activeLayoutId, saved.preset.id);

      // Deleting that active user preset also clears the dangling activeLayoutId in proj-b/workspace-layouts.json
      const afterDel = await store.deletePreset(saved.preset.id, { scope: 'user', projectId: 'proj-b' });
      assert.equal(afterDel.activeLayoutId, 'default');
      const rawProj = JSON.parse(await fs.readFile(path.join(projDir, 'workspace-layouts.json'), 'utf8'));
      assert.equal(rawProj.activeLayoutId, 'default');

      const reset = await store.resetToDefault({ clearProjectOverride: true, projectId: 'proj-b' });
      assert.equal(reset.hasProjectOverride, false);
      assert.equal(reset.activeLayoutId, 'default');
    });
  });

  it('#9, #10, #11, #13, #14 & #15 enforce forbidden segments, {seq} suffix, %2e%2e 400, nested projects, corrupt 500, outputExists & stripped scenePath', async () => {
    await withTempDir('fm-w12m8-hardening-', async (tmp) => {
      // #9 extra forbidden segments
      for (const bad of ['.fremion-library', 'render-queue.json', 'workspace-layouts.json', 'sequence.json']) {
        assert.throws(() => validateOutputSubdir(bad), (e) => e.statusCode === 403);
      }

      // #10 deterministic {seq} suffix when omitted & %2e%2e/CON rejected with 400
      assert.equal(
        formatOutputBaseName('{scene}_{preset}', { sceneId: 'intro', presetId: 'mp4-1080p60', seq: 3 }),
        'intro_mp4-1080p60_0003',
      );
      assert.throws(() => validateNamingTemplate('{scene}%2e%2e'), (e) => e.statusCode === 400);
      assert.throws(() => validateNamingTemplate('CON'), (e) => e.statusCode === 400);

      // #11 nested project scene resolution
      const projectsRoot = path.join(tmp, 'projects');
      const projDir = path.join(projectsRoot, 'nested-proj');
      const nestedDir = path.join(projDir, 'scenes', 'act1');
      await fs.mkdir(nestedDir, { recursive: true });
      await fs.writeFile(path.join(projDir, 'fremion.project.json'), JSON.stringify({ id: 'nested-proj' }), 'utf8');
      const scenePath = path.join(nestedDir, 'scene.js');
      await fs.writeFile(scenePath, '// nested\n', 'utf8');

      let execCount = 0;
      const store = new RenderQueueStore({
        workspaceRoot: tmp,
        projectsRoot,
        renderExecutor: async ({ outputAbsPath }) => {
          execCount += 1;
          const buf = Buffer.from('NESTED_OUT');
          await fs.writeFile(outputAbsPath, buf);
          return { byteSize: buf.byteLength, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
        },
      });

      await assert.rejects(() => store.updateSettings(scenePath, { namingTemplate: '{scene}%2e%2e' }), (e) => e.statusCode === 400);

      const enq = await store.enqueue(scenePath, { presetId: 'png-thumbnail' });
      assert.equal(enq.queue.projectId, 'nested-proj');
      assert.equal(Object.hasOwn(enq.createdJobs[0], 'scenePath'), false, 'Absolute scenePath must be stripped');
      assert.ok(enq.createdJobs[0].sceneRelPath.endsWith('scene.js'));
      await store.waitForIdle();
      await fs.access(path.join(projDir, 'render-queue.json'));

      const loaded = await store.load(scenePath);
      assert.equal(Object.hasOwn(loaded.history[0], 'scenePath'), false);

      // #14 compareJobs outputExists before & after deletion
      const jobId = enq.createdJobs[0].id;
      const cmpBefore = await store.compareJobs(scenePath, jobId, jobId);
      assert.equal(cmpBefore.jobA.outputExists, true);
      assert.equal(cmpBefore.jobA.previewExists, true);
      await fs.unlink(path.join(projDir, loaded.history[0].outputRelPath));
      const cmpAfter = await store.compareJobs(scenePath, jobId, jobId);
      assert.equal(cmpAfter.jobA.outputExists, false);
      assert.equal(cmpAfter.jobA.previewUrl, null);

      // #9 re-authorize tampered scenePath on retryJob
      const rqPath = path.join(projDir, 'render-queue.json');
      const rqDoc = JSON.parse(await fs.readFile(rqPath, 'utf8'));
      rqDoc.history[0].scenePath = path.resolve(os.tmpdir(), 'evil-outside-scene.js');
      await fs.writeFile(rqPath, JSON.stringify(rqDoc, null, 2), 'utf8');
      await assert.rejects(() => store.retryJob(scenePath, jobId), (e) => e.statusCode === 403);
      assert.equal(execCount, 1);

      // #13 corrupted schema returns 500 for both render-queue.json and workspace-layouts.json
      await fs.writeFile(rqPath, JSON.stringify({ schema: 'bad.schema/v9' }), 'utf8');
      await assert.rejects(() => store.load(scenePath), (e) => e.statusCode === 500);

      const wsStore = new WorkspaceLayoutStore({ workspaceRoot: tmp, projectsRoot });
      await fs.writeFile(path.join(projDir, 'workspace-layouts.json'), JSON.stringify({ schema: 'bad.ws/v9' }), 'utf8');
      await assert.rejects(() => wsStore.load({ projectId: 'nested-proj' }), (e) => e.statusCode === 500);

      await store.dispose();
    });
  });
});

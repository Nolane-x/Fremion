/**
 * Fremion Studio — Wave 12 Project Management HTTP Routes (`W12-M2`, `ADR-056`)
 *
 * Thin route dispatcher mounted cleanly inside `src/studio/server.js`.
 * Deterministic monotonic mutations, strict auth & containment, zero legacy serif fonts.
 */

import { parseSafeJson } from './project-store.js';

const MAX_PROJECT_BODY_BYTES = 4_000_000;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function decodeRouteSegment(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  if (/%2f|%5c|%00/i.test(raw)) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('/') || decoded.includes('\\') || decoded === '.' || decoded === '..') {
    return null;
  }
  return nfc(decoded).trim();
}

async function readJsonBody(req, readRequestBody, maxBytes = MAX_PROJECT_BODY_BYTES) {
  const raw = await readRequestBody(req, maxBytes);
  if (!raw || !raw.trim()) return {};
  const parsed = parseSafeJson(raw, 'request body');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('Request body must be a JSON object');
    err.statusCode = 400;
    throw err;
  }
  return parsed;
}

export function createProjectRoutes({
  projectStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  openSceneFile,
  broadcastSse,
} = {}) {
  if (!projectStore) throw new TypeError('createProjectRoutes requires projectStore');
  if (typeof sendJson !== 'function') throw new TypeError('createProjectRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createProjectRoutes requires readRequestBody');

  function emit(action, projectId, extra = {}) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('project-updated', {
        action,
        projectId: projectId ? nfc(projectId) : null,
        ...extra,
      });
    }
  }

  return async function handleProjectRoute(req, res, pathname, urlObj) {
    if (pathname !== '/api/projects' && !pathname.startsWith('/api/projects/')) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();

    try {
      // GET /api/projects
      if (method === 'GET' && pathname === '/api/projects') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const includeArchived = urlObj.searchParams.get('archived') !== '0';
        const includeLegacy = urlObj.searchParams.get('legacy') !== '0';
        const listing = await projectStore.listProjects({
          includeArchived,
          includeLegacyScenes: includeLegacy,
        });
        sendJson(res, 200, { ok: true, ...listing });
        return true;
      }

      // POST /api/projects (create — supports agentToken for live AI Co-Op)
      if (method === 'POST' && pathname === '/api/projects') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const project = await projectStore.createProject({
          ...body,
          author: actor,
        });
        emit('created', project.projectId, {
          lastAuthor: actor,
          seq: project.seq,
          project,
        });
        sendJson(res, 201, { ok: true, project });
        return true;
      }

      // Match /api/projects/:id[/...]
      const rest = pathname.slice('/api/projects/'.length);
      const segments = rest.split('/');
      const rawId = segments[0];
      const projectId = decodeRouteSegment(rawId);
      if (!projectId) {
        sendJson(res, 400, { ok: false, error: 'Invalid project identifier' });
        return true;
      }
      const subPath = segments.slice(1).join('/');

      // GET /api/projects/:id
      if (method === 'GET' && subPath === '') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const project = await projectStore.getProject(projectId);
        sendJson(res, 200, { ok: true, project });
        return true;
      }

      // PATCH /api/projects/:id (archived modification is strictly human-only)
      if (method === 'PATCH' && subPath === '') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        if (Object.hasOwn(body, 'archived') && body.archived !== undefined) {
          const humanAuth = verifyHumanMutation(req);
          if (!humanAuth.ok) {
            sendJson(res, humanAuth.status, { ok: false, error: humanAuth.error });
            return true;
          }
        }
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const project = await projectStore.updateProject(projectId, { ...body, author: actor });
        emit('updated', project.projectId, { lastAuthor: actor, seq: project.seq, project });
        sendJson(res, 200, { ok: true, project });
        return true;
      }

      // POST /api/projects/:id/open
      if (method === 'POST' && subPath === 'open') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const resolved = await projectStore.resolveProjectScenePath(projectId, body.scenePath ?? null);
        if (typeof openSceneFile !== 'function') {
          sendJson(res, 501, { ok: false, error: 'Scene switching is unavailable in this server instance' });
          return true;
        }
        const switched = await openSceneFile(resolved.absPath, {
          projectId,
          actorType: auth.actorType,
        });
        emit('opened', projectId, {
          lastAuthor: auth.actorType === 'agent' ? 'agent' : 'human',
          scenePath: switched.scenePath,
          sceneId: switched.id,
        });
        sendJson(res, 200, { ok: true, projectId, ...switched });
        return true;
      }

      // POST /api/projects/:id/clone
      if (method === 'POST' && subPath === 'clone') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const project = await projectStore.cloneProject(projectId, { ...body, author: actor });
        emit('cloned', project.projectId, { sourceProjectId: projectId, lastAuthor: actor, project });
        sendJson(res, 201, { ok: true, project });
        return true;
      }

      // POST /api/projects/:id/rename (strictly human authorization)
      if (method === 'POST' && subPath === 'rename') {
        const auth = verifyHumanMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const project = await projectStore.renameProject(projectId, {
          ...body,
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.tags !== undefined ? { tags: body.tags } : {}),
          author: 'human',
        });
        emit('renamed', project.projectId, { previousProjectId: projectId, lastAuthor: 'human', project });
        sendJson(res, 200, { ok: true, project });
        return true;
      }

      // POST /api/projects/:id/archive (strictly human authorization)
      if (method === 'POST' && subPath === 'archive') {
        const auth = verifyHumanMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const archived = body.archived !== undefined ? Boolean(body.archived) : true;
        const project = await projectStore.archiveProject(projectId, { archived, author: 'human' });
        emit(archived ? 'archived' : 'unarchived', project.projectId, { lastAuthor: 'human', project });
        sendJson(res, 200, { ok: true, project });
        return true;
      }

      // POST /api/projects/:id/delete (strictly human authorization)
      if (method === 'POST' && subPath === 'delete') {
        const auth = verifyHumanMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const result = await projectStore.deleteProject(projectId, {
          confirm: body.confirm === true,
          confirmSlug: body.confirmSlug,
        });
        emit('deleted', projectId, { lastAuthor: 'human' });
        sendJson(res, 200, result);
        return true;
      }

      // POST /api/projects/:id/import-scene
      if (method === 'POST' && subPath === 'import-scene') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const targetSlug = projectId === 'new' ? body.slug : (body.slug || projectId);
        const project = await projectStore.importSceneToProject({
          scenePath: body.scenePath,
          slug: targetSlug,
          title: body.title,
          description: body.description,
          tags: body.tags,
          author: actor,
        });
        emit('imported', project.projectId, { lastAuthor: actor, project });
        sendJson(res, 201, { ok: true, project });
        return true;
      }

      // Recovery & Autosave Journal
      if (method === 'GET' && subPath === 'recovery') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const recovery = await projectStore.getRecoveryState(projectId);
        sendJson(res, 200, recovery);
        return true;
      }

      if (method === 'POST' && subPath === 'recovery/restore') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await projectStore.recoverFromJournal(projectId, { author: actor });
        emit('recovery-restored', projectId, { lastAuthor: actor, dirty: false });
        sendJson(res, 200, result);
        return true;
      }

      // POST /api/projects/:id/recovery/dismiss (strictly human authorization)
      if (method === 'POST' && subPath === 'recovery/dismiss') {
        const auth = verifyHumanMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const result = await projectStore.dismissRecovery(projectId, { author: 'human' });
        emit('recovery-dismissed', projectId, { lastAuthor: 'human', dirty: false });
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && subPath === 'autosave') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const journal = body.dirty === true
          ? await projectStore.markDirty(projectId, {
              target: body.target,
              summary: body.summary,
              snapshot: body.snapshot,
              author: actor,
            })
          : await projectStore.commitAutosave(projectId, {
              summary: body.summary,
              patch: body.patch,
              author: actor,
            });
        emit('autosave', projectId, { lastAuthor: actor, dirty: journal.dirty, journalSeq: journal.seq });
        sendJson(res, 200, { ok: true, projectId, journal });
        return true;
      }

      // Checkpoints & Structured Diff & Safe Restore
      if (method === 'GET' && subPath === 'checkpoints') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const result = await projectStore.listCheckpoints(projectId);
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && subPath === 'checkpoints') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const checkpoint = await projectStore.createCheckpoint(projectId, {
          name: body.name,
          note: body.note,
          author: actor,
        });
        emit('checkpoint-created', projectId, { lastAuthor: actor, checkpoint });
        sendJson(res, 201, { ok: true, projectId, checkpoint });
        return true;
      }

      if (method === 'GET' && subPath === 'checkpoints/diff') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const fromId = urlObj.searchParams.get('from');
        const toId = urlObj.searchParams.get('to') || 'working';
        if (!fromId) {
          sendJson(res, 400, { ok: false, error: 'Missing required query param "from"' });
          return true;
        }
        const diff = await projectStore.diffCheckpoints(projectId, { fromId, toId });
        sendJson(res, 200, diff);
        return true;
      }

      if (method === 'POST' && subPath === 'checkpoints/restore') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        if (!body.checkpointId) {
          sendJson(res, 400, { ok: false, error: 'Missing required field "checkpointId"' });
          return true;
        }
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await projectStore.restoreCheckpoint(projectId, {
          checkpointId: body.checkpointId,
          author: actor,
        });
        emit('checkpoint-restored', projectId, {
          lastAuthor: actor,
          restoredFrom: result.restoredFrom,
          safetyCheckpoint: result.safetyCheckpoint,
        });
        sendJson(res, 200, result);
        return true;
      }

      // Integrity & Relink
      if (method === 'GET' && subPath === 'integrity') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const report = await projectStore.auditIntegrity(projectId);
        sendJson(res, 200, report);
        return true;
      }

      // POST /api/projects/:id/relink (strictly human authorization)
      if (method === 'POST' && subPath === 'relink') {
        const auth = verifyHumanMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const result = await projectStore.relinkAsset(projectId, {
          brokenRef: body.brokenRef,
          newTarget: body.newTarget,
          sourceFile: body.sourceFile ?? null,
          author: 'human',
        });
        emit('asset-relinked', projectId, { lastAuthor: 'human', brokenRef: result.brokenRef, newTarget: result.newTarget });
        sendJson(res, 200, result);
        return true;
      }

      // Package (.tar.gz)
      if (method === 'POST' && subPath === 'package') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await projectStore.packageProject(projectId, {
          dryRun: body.dryRun === true,
          outPath: body.outPath ?? null,
        });
        if (!result.dryRun) {
          emit('packaged', projectId, { lastAuthor: actor, sha256: result.sha256, outRelPath: result.outRelPath });
        }
        sendJson(res, 200, result);
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Unknown project endpoint: ${method} ${pathname}` });
      return true;
    } catch (err) {
      const code = Number.isInteger(err?.statusCode)
        ? err.statusCode
        : (err?.code === 'ENOENT' ? 404 : (err?.code === 'EEXIST' ? 409 : 500));
      sendJson(res, code, { ok: false, error: nfc(err?.message || 'Project operation failed') });
      return true;
    }
  };
}

export default {
  createProjectRoutes,
};

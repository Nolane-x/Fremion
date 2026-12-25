/**
 * Fremion Studio — Wave 12 Sequence & Shot Manager HTTP Routes (`W12-M3`, `ADR-057`)
 *
 * Thin route dispatcher mounted cleanly inside `src/studio/server.js`.
 * Deterministic monotonic mutations, strict auth & containment, live SSE `sequence-updated`.
 */

import { parseSafeJson } from './project-store.js';

const MAX_SEQUENCE_BODY_BYTES = 4_000_000;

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

async function readJsonBody(req, readRequestBody, maxBytes = MAX_SEQUENCE_BODY_BYTES) {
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

export function createSequenceRoutes({
  sequenceStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  getActiveSceneInfo,
  broadcastSse,
} = {}) {
  if (!sequenceStore) throw new TypeError('createSequenceRoutes requires sequenceStore');
  if (typeof sendJson !== 'function') throw new TypeError('createSequenceRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createSequenceRoutes requires readRequestBody');

  function emit(action, projectId, extra = {}) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('sequence-updated', {
        action,
        projectId: projectId ? nfc(projectId) : null,
        ...extra,
      });
    }
  }

  return async function handleSequenceRoute(req, res, pathname) {
    const isActiveRoute = pathname === '/api/sequence/active';
    const isProjectSeqRoute = pathname.startsWith('/api/projects/') && /\/sequence(?:\/|$)/.test(pathname);
    if (!isActiveRoute && !isProjectSeqRoute) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();

    try {
      // GET /api/sequence/active
      if (method === 'GET' && isActiveRoute) {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const activeInfo = typeof getActiveSceneInfo === 'function' ? getActiveSceneInfo() : {};
        const sequence = await sequenceStore.getActiveSequence({
          activeScenePath: activeInfo?.scenePath ?? null,
          activeSceneMeta: activeInfo?.meta ?? null,
        });
        sendJson(res, 200, { ok: true, sequence });
        return true;
      }

      // Parse /api/projects/:id/sequence[/...]
      const rest = pathname.slice('/api/projects/'.length);
      const segments = rest.split('/');
      const projectId = decodeRouteSegment(segments[0]);
      if (!projectId) {
        sendJson(res, 400, { ok: false, error: 'Invalid project identifier' });
        return true;
      }
      if (segments[1] !== 'sequence') {
        return false;
      }
      const subParts = segments.slice(2);
      const subPath = subParts.join('/');

      // GET /api/projects/:id/sequence
      if (method === 'GET' && subPath === '') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const sequence = await sequenceStore.getSequence(projectId);
        sendJson(res, 200, { ok: true, sequence });
        return true;
      }

      // PUT /api/projects/:id/sequence
      if (method === 'PUT' && subPath === '') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const ifMatch = req.headers?.['if-match'];
        let expectedSeq = undefined;
        if (typeof ifMatch === 'string' && ifMatch.trim()) {
          const parsedIfMatch = Number(ifMatch.replace(/^W\//i, '').replace(/["'\s]/g, ''));
          if (!Number.isInteger(parsedIfMatch) || parsedIfMatch < 0) {
            sendJson(res, 400, { ok: false, error: 'Invalid If-Match sequence header' });
            return true;
          }
          expectedSeq = parsedIfMatch;
        }
        const sequence = await sequenceStore.saveSequence(projectId, body, { expectedSeq });
        emit('saved', projectId, { lastAuthor: actor, seq: sequence.seq });
        sendJson(res, 200, { ok: true, sequence });
        return true;
      }

      // GET /api/projects/:id/sequence/continuity
      if (method === 'GET' && subPath === 'continuity') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const audit = await sequenceStore.auditSequenceContinuity(projectId);
        sendJson(res, 200, audit);
        return true;
      }

      // GET /api/projects/:id/sequence/render-plan
      if (method === 'GET' && subPath === 'render-plan') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const renderPlan = await sequenceStore.buildSequenceRenderPlan(projectId);
        sendJson(res, 200, { ok: true, renderPlan });
        return true;
      }

      // POST /api/projects/:id/sequence/batch
      if (method === 'POST' && subPath === 'batch') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await sequenceStore.applyBatchToShots(projectId, body);
        emit('batch-updated', projectId, { lastAuthor: actor, seq: result.sequence.seq, updatedCount: result.updatedCount });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // POST /api/projects/:id/sequence/shots
      if (method === 'POST' && subPath === 'shots') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await sequenceStore.addShot(projectId, body);
        emit('shot-added', projectId, { lastAuthor: actor, seq: result.sequence.seq, shotId: result.shot.id });
        sendJson(res, 201, { ok: true, ...result });
        return true;
      }

      // POST /api/projects/:id/sequence/shots/reorder
      if (method === 'POST' && subPath === 'shots/reorder') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const sequence = await sequenceStore.reorderShots(projectId, body.shotIds);
        emit('shots-reordered', projectId, { lastAuthor: actor, seq: sequence.seq });
        sendJson(res, 200, { ok: true, sequence });
        return true;
      }

      // /api/projects/:id/sequence/shots/:shotId[/action]
      if (subParts[0] === 'shots' && subParts.length >= 2) {
        const shotId = decodeRouteSegment(subParts[1]);
        if (!shotId) {
          sendJson(res, 400, { ok: false, error: 'Invalid shot identifier' });
          return true;
        }
        const action = subParts.slice(2).join('/');

        // PATCH /api/projects/:id/sequence/shots/:shotId
        if (method === 'PATCH' && action === '') {
          const auth = verifyCreatorMutation(req);
          if (!auth.ok) {
            sendJson(res, auth.status, { ok: false, error: auth.error });
            return true;
          }
          const body = await readJsonBody(req, readRequestBody);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const result = await sequenceStore.updateShot(projectId, shotId, body);
          emit('shot-updated', projectId, { lastAuthor: actor, seq: result.sequence.seq, shotId: result.shot.id });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        // POST /api/projects/:id/sequence/shots/:shotId/duplicate
        if (method === 'POST' && action === 'duplicate') {
          const auth = verifyCreatorMutation(req);
          if (!auth.ok) {
            sendJson(res, auth.status, { ok: false, error: auth.error });
            return true;
          }
          const body = await readJsonBody(req, readRequestBody);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const result = await sequenceStore.duplicateShot(projectId, shotId, body);
          emit('shot-duplicated', projectId, { lastAuthor: actor, seq: result.sequence.seq, shotId: result.shot.id });
          sendJson(res, 201, { ok: true, ...result });
          return true;
        }

        // POST /api/projects/:id/sequence/shots/:shotId/delete (strictly human authorization)
        if (method === 'POST' && action === 'delete') {
          const auth = verifyHumanMutation(req);
          if (!auth.ok) {
            sendJson(res, auth.status, { ok: false, error: auth.error });
            return true;
          }
          const result = await sequenceStore.deleteShot(projectId, shotId);
          emit('shot-deleted', projectId, { lastAuthor: 'human', seq: result.sequence.seq, shotId: result.deletedShotId });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
      }

      // POST /api/projects/:id/sequence/chapters
      if (method === 'POST' && subPath === 'chapters') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await sequenceStore.addChapter(projectId, body);
        emit('chapter-added', projectId, { lastAuthor: actor, seq: result.sequence.seq, chapterId: result.chapter.id });
        sendJson(res, 201, { ok: true, ...result });
        return true;
      }

      // /api/projects/:id/sequence/chapters/:chapterId[/action]
      if (subParts[0] === 'chapters' && subParts.length >= 2) {
        const chapterId = decodeRouteSegment(subParts[1]);
        if (!chapterId) {
          sendJson(res, 400, { ok: false, error: 'Invalid chapter identifier' });
          return true;
        }
        const action = subParts.slice(2).join('/');

        // PATCH /api/projects/:id/sequence/chapters/:chapterId
        if (method === 'PATCH' && action === '') {
          const auth = verifyCreatorMutation(req);
          if (!auth.ok) {
            sendJson(res, auth.status, { ok: false, error: auth.error });
            return true;
          }
          const body = await readJsonBody(req, readRequestBody);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const result = await sequenceStore.updateChapter(projectId, chapterId, body);
          emit('chapter-updated', projectId, { lastAuthor: actor, seq: result.sequence.seq, chapterId: result.chapter.id });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        // POST /api/projects/:id/sequence/chapters/:chapterId/delete (strictly human authorization)
        if (method === 'POST' && action === 'delete') {
          const auth = verifyHumanMutation(req);
          if (!auth.ok) {
            sendJson(res, auth.status, { ok: false, error: auth.error });
            return true;
          }
          const result = await sequenceStore.deleteChapter(projectId, chapterId);
          emit('chapter-deleted', projectId, { lastAuthor: 'human', seq: result.sequence.seq, chapterId: result.deletedChapterId });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
      }

      sendJson(res, 404, { ok: false, error: `Unknown sequence endpoint: ${method} ${pathname}` });
      return true;
    } catch (err) {
      const code = Number.isInteger(err?.statusCode)
        ? err.statusCode
        : (err?.code === 'ENOENT' ? 404 : (err?.code === 'EEXIST' ? 409 : 500));
      sendJson(res, code, { ok: false, error: nfc(err?.message || 'Sequence operation failed') });
      return true;
    }
  };
}

export default {
  createSequenceRoutes,
};

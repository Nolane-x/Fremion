/**
 * Fremion Studio — Wave 13 Compositor Sidecar HTTP Routes (`W13-M8` / `ADR-074`)
 *
 * Endpoints:
 * - `GET /api/compositor` (`verifyCollabRead`)
 * - `PATCH /api/compositor` (`verifyCreatorMutation`)
 * - `PUT /api/compositor` (`verifyHumanMutation`)
 * - `DELETE /api/compositor` (`verifyHumanMutation`)
 */

import { parseSafeJson } from './project-store.js';

const MAX_BODY_BYTES = 4_000_000;

function parseExpectedSeqWithSource(req, body) {
  const ifMatch = req.headers?.['if-match'];
  if (ifMatch !== undefined) {
    if (typeof ifMatch !== 'string') {
      const err = new Error('Invalid If-Match sequence header');
      err.statusCode = 400;
      throw err;
    }
    let cleaned = ifMatch.trim();
    if (/^W\//i.test(cleaned)) cleaned = cleaned.slice(2).trim();
    if (cleaned.length >= 2 && cleaned.startsWith('"') && cleaned.endsWith('"')) {
      cleaned = cleaned.slice(1, -1);
    }
    if (!/^\d+$/.test(cleaned)) {
      const err = new Error('Invalid If-Match sequence header');
      err.statusCode = 400;
      throw err;
    }
    const parsed = Number(cleaned);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      const err = new Error('Invalid If-Match sequence header');
      err.statusCode = 400;
      throw err;
    }
    return { expectedSeq: parsed, mismatchStatus: 412 };
  }
  if (body && Object.hasOwn(body, 'expectedSeq') && body.expectedSeq !== undefined && body.expectedSeq !== null) {
    if (!Number.isInteger(body.expectedSeq) || body.expectedSeq < 0) {
      const err = new Error('expectedSeq must be a non-negative integer');
      err.statusCode = 400;
      throw err;
    }
    return { expectedSeq: body.expectedSeq, mismatchStatus: 409 };
  }
  return { expectedSeq: undefined, mismatchStatus: 409 };
}

function stripExpectedSeq(body) {
  if (!body || typeof body !== 'object') return body;
  const { expectedSeq: _ignored, ...rest } = body;
  return rest;
}

async function readJsonBody(req, readRequestBody) {
  const raw = await readRequestBody(req, MAX_BODY_BYTES);
  if (!raw || !raw.trim()) return {};
  const parsed = parseSafeJson(raw, 'request body');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('Request body must be a JSON object');
    err.statusCode = 400;
    throw err;
  }
  return parsed;
}

function resolveHttpStatus(err) {
  if (Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode <= 599) {
    return err.statusCode;
  }
  if (err instanceof TypeError || err instanceof RangeError || err instanceof SyntaxError) {
    return 400;
  }
  return 500;
}

export function createCompositorRoutes({
  compositorStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  getActiveScenePath,
  broadcastSse,
} = {}) {
  if (!compositorStore) throw new TypeError('createCompositorRoutes requires compositorStore');
  if (typeof sendJson !== 'function') throw new TypeError('createCompositorRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createCompositorRoutes requires readRequestBody');

  function emit(action, actor, seq) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('compositor-updated', { action, lastAuthor: actor, seq });
    }
  }

  function checkAuth(verifier, req, res) {
    const auth = verifier(req);
    if (!auth.ok) {
      sendJson(res, auth.status, { ok: false, error: auth.error });
      return null;
    }
    return auth;
  }

  return async function handleCompositorRoute(req, res, pathname) {
    if (pathname !== '/api/compositor') return false;
    const method = (req.method || 'GET').toUpperCase();
    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    if (!scenePath) {
      sendJson(res, 404, { ok: false, error: 'No active scene loaded' });
      return true;
    }
    try {
      if (method === 'GET') {
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        const { compositor } = await compositorStore.load(scenePath);
        sendJson(res, 200, { ok: true, compositor });
        return true;
      }
      if (method === 'PATCH') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const { expectedSeq, mismatchStatus } = parseExpectedSeqWithSource(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const { compositor } = await compositorStore.patch(scenePath, payload, {
          expectedSeq,
          mismatchStatus,
          actorType: actor,
        });
        emit('patched', actor, compositor.seq);
        sendJson(res, 200, { ok: true, compositor });
        return true;
      }
      if (method === 'PUT') {
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const { expectedSeq, mismatchStatus } = parseExpectedSeqWithSource(req, body);
        const payload = stripExpectedSeq(body);
        const wrapped = payload.compositor && typeof payload.compositor === 'object' && !Array.isArray(payload.compositor) && Object.keys(payload).length === 1;
        const target = wrapped ? payload.compositor : payload;
        const { compositor } = await compositorStore.save(scenePath, target, { expectedSeq, mismatchStatus });
        emit('saved', 'human', compositor.seq);
        sendJson(res, 200, { ok: true, compositor });
        return true;
      }
      if (method === 'DELETE') {
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const { expectedSeq, mismatchStatus } = parseExpectedSeqWithSource(req, body);
        const { compositor } = await compositorStore.reset(scenePath, { expectedSeq, mismatchStatus });
        emit('reset', 'human', compositor.seq);
        sendJson(res, 200, { ok: true, compositor });
        return true;
      }
      sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/compositor` });
      return true;
    } catch (err) {
      sendJson(res, resolveHttpStatus(err), {
        ok: false,
        error: String(err?.message || 'Compositor route error').normalize('NFC'),
        ...(Number.isInteger(err?.currentSeq) ? { currentSeq: err.currentSeq } : {}),
      });
      return true;
    }
  };
}

export default { createCompositorRoutes };

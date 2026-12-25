/**
 * Fremion Studio — Wave 12 Workspace Sidecar HTTP Routes (`W12-M4`, `ADR-058`)
 *
 * Thin route dispatcher mounted cleanly inside `src/studio/server.js`.
 * Auth matrix:
 * - `GET /api/workspace`: `verifyCollabRead` (human/desktop or agent read token)
 * - `PUT /api/workspace`: `verifyCreatorMutation` (human CSRF/Origin/Host/desktop OR agentToken)
 * - `PATCH /api/workspace`: `verifyCreatorMutation` (partial validated merge + optional If-Match / expectedSeq 409)
 * - `DELETE /api/workspace`: `verifyHumanMutation` (destructive reset — human-only CSRF/Origin/Host/desktop)
 * Broadcasts live SSE `workspace-updated` on every committed mutation.
 */

import { parseSafeJson } from './project-store.js';

const MAX_WORKSPACE_BODY_BYTES = 4_000_000;

function parseExpectedSeq(req, body) {
  const ifMatch = req.headers?.['if-match'];
  if (ifMatch !== undefined) {
    if (typeof ifMatch !== 'string') {
      const err = new Error('Invalid If-Match sequence header');
      err.statusCode = 400;
      throw err;
    }
    let cleaned = ifMatch.trim();
    if (/^W\//i.test(cleaned)) {
      cleaned = cleaned.slice(2).trim();
    }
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
    return parsed;
  }
  if (body && Object.hasOwn(body, 'expectedSeq') && body.expectedSeq !== undefined && body.expectedSeq !== null) {
    if (!Number.isInteger(body.expectedSeq) || body.expectedSeq < 0) {
      const err = new Error('expectedSeq must be a non-negative integer');
      err.statusCode = 400;
      throw err;
    }
    return body.expectedSeq;
  }
  return undefined;
}

function stripExpectedSeq(body) {
  if (!body || typeof body !== 'object') return body;
  const { expectedSeq: _ignored, ...rest } = body;
  return rest;
}

async function readJsonBody(req, readRequestBody, maxBytes = MAX_WORKSPACE_BODY_BYTES) {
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

export function createWorkspaceRoutes({
  workspaceStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  getActiveScenePath,
  broadcastSse,
} = {}) {
  if (!workspaceStore) throw new TypeError('createWorkspaceRoutes requires workspaceStore');
  if (typeof sendJson !== 'function') throw new TypeError('createWorkspaceRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createWorkspaceRoutes requires readRequestBody');

  function emit(action, actor, seq) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('workspace-updated', {
        action,
        lastAuthor: actor,
        seq,
      });
    }
  }

  return async function handleWorkspaceRoute(req, res, pathname) {
    if (pathname !== '/api/workspace') {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();
    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    if (!scenePath) {
      sendJson(res, 404, { ok: false, error: 'No active scene loaded' });
      return true;
    }

    try {
      if (method === 'GET') {
        const auth = verifyCollabRead(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const { workspace } = await workspaceStore.load(scenePath);
        sendJson(res, 200, { ok: true, workspace });
        return true;
      }

      if (method === 'PUT') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const target = payload.workspace && typeof payload.workspace === 'object' && Object.keys(payload).length === 1
          ? payload.workspace
          : payload;
        const { workspace } = await workspaceStore.save(scenePath, target, { expectedSeq });
        emit('saved', auth.actorType === 'agent' ? 'agent' : 'human', workspace.seq);
        sendJson(res, 200, { ok: true, workspace });
        return true;
      }

      if (method === 'PATCH') {
        const auth = verifyCreatorMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const { workspace } = await workspaceStore.patch(scenePath, payload, { expectedSeq });
        emit('patched', auth.actorType === 'agent' ? 'agent' : 'human', workspace.seq);
        sendJson(res, 200, { ok: true, workspace });
        return true;
      }

      if (method === 'DELETE') {
        const auth = verifyHumanMutation(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return true;
        }
        const expectedSeq = parseExpectedSeq(req, null);
        const { workspace } = await workspaceStore.reset(scenePath, { expectedSeq });
        emit('reset', 'human', workspace.seq);
        sendJson(res, 200, { ok: true, workspace });
        return true;
      }

      sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace` });
      return true;
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const resp = { ok: false, error: String(err?.message || 'Workspace error').normalize('NFC') };
      if (Number.isInteger(err?.currentSeq)) {
        resp.currentSeq = err.currentSeq;
      }
      sendJson(res, status, resp);
      return true;
    }
  };
}

export default createWorkspaceRoutes;

/**
 * Fremion Studio — Wave 13 Procedural Graph Sidecar HTTP Routes (`W13-M8` / `ADR-074`)
 *
 * Endpoints:
 * - `GET /api/graph` (`verifyCollabRead`)
 * - `PATCH /api/graph` (`verifyCreatorMutation`)
 * - `PUT /api/graph` (`verifyHumanMutation`)
 * - `DELETE /api/graph` (`verifyHumanMutation`)
 * - `POST /api/graph/validate-asset` (`verifyCreatorMutation`, zero disk write)
 */

import { parseSafeJson } from './project-store.js';
import { MAX_GRAPH_BYTES, validateFremionGraphAsset } from './sidecars/graph-sidecar.js';
import { createDefaultProceduralGraphOperators } from '../../primitives/procedural-graph-node.js';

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
  const raw = await readRequestBody(req, MAX_GRAPH_BYTES);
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

export function createGraphRoutes({
  graphStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  getActiveScenePath,
  broadcastSse,
} = {}) {
  if (!graphStore) throw new TypeError('createGraphRoutes requires graphStore');
  if (typeof sendJson !== 'function') throw new TypeError('createGraphRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createGraphRoutes requires readRequestBody');

  function emit(action, actor, seq) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('graph-updated', { action, lastAuthor: actor, seq });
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

  return async function handleGraphRoute(req, res, pathname) {
    if (pathname !== '/api/graph' && pathname !== '/api/graph/validate-asset') return false;
    const method = (req.method || 'GET').toUpperCase();

    // Pure stateless asset validator (zero disk write)
    if (pathname === '/api/graph/validate-asset') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/graph/validate-asset` });
        return true;
      }
      if (!checkAuth(verifyCreatorMutation, req, res)) return true;
      try {
        const body = await readJsonBody(req, readRequestBody);
        const candidate = (body.asset && typeof body.asset === 'object' && !Array.isArray(body.asset) && Object.keys(body).length === 1)
          ? body.asset
          : body;
        const validated = validateFremionGraphAsset(candidate, {
          operators: createDefaultProceduralGraphOperators({ enableCache: false }),
          strictOperators: false,
        });
        sendJson(res, 200, {
          ok: true,
          valid: true,
          asset: {
            schemaVersion: validated.schemaVersion,
            id: validated.id,
            name: validated.name,
            nodeCount: validated.graph.nodes.length,
            edgeCount: validated.graph.edges.length,
            evalOrder: Array.from(validated.graph.evalOrder),
            inputs: validated.inputs.map((p) => ({ name: p.name, type: p.type })),
            outputs: validated.outputs.map((p) => ({ name: p.name, type: p.type })),
          },
        });
        return true;
      } catch (err) {
        const status = resolveHttpStatus(err);
        sendJson(res, status, {
          ok: false,
          valid: false,
          error: String(err?.message || 'Invalid .fremion-graph.json asset').normalize('NFC'),
        });
        return true;
      }
    }

    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    if (!scenePath) {
      sendJson(res, 404, { ok: false, error: 'No active scene loaded' });
      return true;
    }

    try {
      if (method === 'GET') {
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        const { graph } = await graphStore.load(scenePath);
        sendJson(res, 200, { ok: true, graph });
        return true;
      }
      if (method === 'PATCH') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const { expectedSeq, mismatchStatus } = parseExpectedSeqWithSource(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const { graph } = await graphStore.patch(scenePath, payload, {
          expectedSeq,
          mismatchStatus,
          actorType: actor,
        });
        emit('patched', actor, graph.seq);
        sendJson(res, 200, { ok: true, graph });
        return true;
      }
      if (method === 'PUT') {
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const { expectedSeq, mismatchStatus } = parseExpectedSeqWithSource(req, body);
        const payload = stripExpectedSeq(body);
        const wrapped = payload.graph && typeof payload.graph === 'object' && !Array.isArray(payload.graph) && Object.keys(payload).length === 1;
        const target = wrapped ? payload.graph : payload;
        const { graph } = await graphStore.save(scenePath, target, { expectedSeq, mismatchStatus });
        emit('saved', 'human', graph.seq);
        sendJson(res, 200, { ok: true, graph });
        return true;
      }
      if (method === 'DELETE') {
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const { expectedSeq, mismatchStatus } = parseExpectedSeqWithSource(req, body);
        const { graph } = await graphStore.reset(scenePath, { expectedSeq, mismatchStatus });
        emit('reset', 'human', graph.seq);
        sendJson(res, 200, { ok: true, graph });
        return true;
      }
      sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/graph` });
      return true;
    } catch (err) {
      sendJson(res, resolveHttpStatus(err), {
        ok: false,
        error: String(err?.message || 'Graph route error').normalize('NFC'),
        ...(Number.isInteger(err?.currentSeq) ? { currentSeq: err.currentSeq } : {}),
      });
      return true;
    }
  };
}

export default { createGraphRoutes };

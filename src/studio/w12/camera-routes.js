/**
 * Fremion Studio — Wave 12 System 3: Camera Director HTTP Routes (`W12-M6`, `ADR-060`)
 *
 * Thin route dispatcher mounted cleanly inside `src/studio/server.js`.
 * Auth matrix:
 * - `GET /api/camera`: `verifyCollabRead`
 * - Non-destructive `POST` / `PATCH`: `verifyCreatorMutation`
 * - Destructive `PUT` full-replace / `DELETE` reset / delete camera / delete keyframe / delete shot: `verifyHumanMutation`
 * Enforces `If-Match` / `expectedSeq` (`409` on mismatch, `400` on invalid header).
 * Broadcasts live SSE `camera-updated` on every committed mutation.
 */

import { parseSafeJson } from './project-store.js';
import { CAMERA_PRESETS } from './sidecars/camera-sidecar.js';

const MAX_CAMERA_BODY_BYTES = 4_000_000;

function parseExpectedSeq(req, body) {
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

function validateDecodedId(decoded) {
  if (typeof decoded !== 'string' || !decoded || decoded.includes('\0') || decoded.includes('/') || decoded.includes('\\') || decoded === '.' || decoded === '..') {
    const err = new Error('Invalid route identifier');
    err.statusCode = 400;
    throw err;
  }
  const trimmed = decoded.normalize('NFC').trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    const err = new Error('Invalid route identifier');
    err.statusCode = 400;
    throw err;
  }
  return trimmed;
}

function safeDecode(raw) {
  if (typeof raw !== 'string' || !raw || /%2f|%5c|%00/i.test(raw)) {
    const err = new Error('Invalid route identifier');
    err.statusCode = 400;
    throw err;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    const err = new Error('Malformed URI encoding');
    err.statusCode = 400;
    throw err;
  }
  return validateDecodedId(decoded);
}

async function readJsonBody(req, readRequestBody, maxBytes = MAX_CAMERA_BODY_BYTES) {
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

export function createCameraRoutes({
  cameraStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  getActiveScenePath,
  broadcastSse,
} = {}) {
  if (!cameraStore) throw new TypeError('createCameraRoutes requires cameraStore');
  if (typeof sendJson !== 'function') throw new TypeError('createCameraRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createCameraRoutes requires readRequestBody');

  function emit(action, actor, seq, extra = {}) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('camera-updated', {
        action,
        lastAuthor: actor,
        seq,
        ...extra,
      });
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

  return async function handleCameraRoute(req, res, pathname) {
    if (pathname !== '/api/camera' && !pathname.startsWith('/api/camera/')) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();
    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    if (!scenePath) {
      sendJson(res, 404, { ok: false, error: 'No active scene loaded' });
      return true;
    }

    try {
      // /api/camera
      if (pathname === '/api/camera') {
        if (method === 'GET') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const { camera } = await cameraStore.load(scenePath);
          sendJson(res, 200, { ok: true, camera, presets: CAMERA_PRESETS });
          return true;
        }
        if (method === 'PATCH') {
          const auth = checkAuth(verifyCreatorMutation, req, res);
          if (!auth) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const { camera } = await cameraStore.patch(scenePath, payload, { expectedSeq, actorType: actor });
          emit('patched', actor, camera.seq);
          sendJson(res, 200, { ok: true, camera });
          return true;
        }
        if (method === 'PUT') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const hasWrappedCamera = payload.camera && typeof payload.camera === 'object' && !Array.isArray(payload.camera) && Object.keys(payload).length === 1;
          const target = hasWrappedCamera ? payload.camera : payload;
          const { camera } = await cameraStore.save(scenePath, target, { expectedSeq });
          emit('saved', 'human', camera.seq);
          sendJson(res, 200, { ok: true, camera });
          return true;
        }
        if (method === 'DELETE') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const { camera } = await cameraStore.reset(scenePath, { expectedSeq });
          emit('reset', 'human', camera.seq);
          sendJson(res, 200, { ok: true, camera });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/camera` });
        return true;
      }

      const rest = pathname.slice('/api/camera/'.length);
      const parts = rest.split('/').filter(Boolean);

      // POST /api/camera/cameras
      if (parts.length === 1 && parts[0] === 'cameras' && method === 'POST') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const result = await cameraStore.createCamera(scenePath, payload, { expectedSeq });
        emit('camera-created', auth.actorType === 'agent' ? 'agent' : 'human', result.camera.seq, { cameraId: result.extra?.createdCamera?.id });
        sendJson(res, 201, { ok: true, camera: result.camera, createdCamera: result.extra?.createdCamera });
        return true;
      }

      // DELETE /api/camera/cameras/:id
      if (parts.length === 2 && parts[0] === 'cameras' && method === 'DELETE') {
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const cameraId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const result = await cameraStore.deleteCamera(scenePath, cameraId, { expectedSeq });
        emit('camera-deleted', 'human', result.camera.seq, { cameraId });
        sendJson(res, 200, { ok: true, camera: result.camera, deletedCameraId: cameraId });
        return true;
      }

      // POST /api/camera/keyframes
      if (parts.length === 1 && parts[0] === 'keyframes' && method === 'POST') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const result = await cameraStore.addKeyframe(scenePath, payload, { expectedSeq });
        emit('keyframe-added', auth.actorType === 'agent' ? 'agent' : 'human', result.camera.seq, { keyframeId: result.extra?.keyframe?.id });
        sendJson(res, 201, { ok: true, camera: result.camera, keyframe: result.extra?.keyframe });
        return true;
      }

      // PATCH /api/camera/keyframes/:id
      if (parts.length === 2 && parts[0] === 'keyframes' && method === 'PATCH') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const kfId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const result = await cameraStore.updateKeyframe(scenePath, kfId, payload, { expectedSeq });
        emit('keyframe-updated', auth.actorType === 'agent' ? 'agent' : 'human', result.camera.seq, { keyframeId: kfId });
        sendJson(res, 200, { ok: true, camera: result.camera, keyframe: result.extra?.keyframe });
        return true;
      }

      // DELETE /api/camera/keyframes/:id
      if (parts.length === 2 && parts[0] === 'keyframes' && method === 'DELETE') {
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const kfId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        let cameraId;
        if (typeof req.url === 'string' && req.url.includes('?')) {
          const rawQuery = req.url.slice(req.url.indexOf('?') + 1);
          const qs = new URLSearchParams(rawQuery);
          const rawCamId = qs.get('cameraId');
          if (rawCamId !== null && rawCamId !== '') {
            // URLSearchParams already percent-decodes once; validate directly without double-decoding
            cameraId = validateDecodedId(rawCamId);
          }
        }
        const result = await cameraStore.deleteKeyframe(scenePath, kfId, { cameraId, expectedSeq });
        emit('keyframe-deleted', 'human', result.camera.seq, { keyframeId: kfId, cameraId: result.extra?.cameraId });
        sendJson(res, 200, { ok: true, camera: result.camera, deletedKeyframeId: kfId, cameraId: result.extra?.cameraId });
        return true;
      }

      // POST /api/camera/shots
      if (parts.length === 1 && parts[0] === 'shots' && method === 'POST') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const result = await cameraStore.addShot(scenePath, payload, { expectedSeq });
        emit('shot-added', auth.actorType === 'agent' ? 'agent' : 'human', result.camera.seq, { shotId: result.extra?.shot?.id });
        sendJson(res, 201, { ok: true, camera: result.camera, shot: result.extra?.shot });
        return true;
      }

      // PATCH /api/camera/shots/:id
      if (parts.length === 2 && parts[0] === 'shots' && method === 'PATCH') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const shotId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const result = await cameraStore.updateShot(scenePath, shotId, payload, { expectedSeq });
        emit('shot-updated', auth.actorType === 'agent' ? 'agent' : 'human', result.camera.seq, { shotId });
        sendJson(res, 200, { ok: true, camera: result.camera, shot: result.extra?.shot });
        return true;
      }

      // DELETE /api/camera/shots/:id
      if (parts.length === 2 && parts[0] === 'shots' && method === 'DELETE') {
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const shotId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const result = await cameraStore.deleteShot(scenePath, shotId, { expectedSeq });
        emit('shot-deleted', 'human', result.camera.seq, { shotId });
        sendJson(res, 200, { ok: true, camera: result.camera, deletedShotId: shotId });
        return true;
      }

      // POST /api/camera/presets/apply
      if (parts.length === 2 && parts[0] === 'presets' && parts[1] === 'apply' && method === 'POST') {
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await cameraStore.applyPreset(scenePath, payload, { expectedSeq, actorType: actor });
        emit('preset-applied', actor, result.camera.seq, { presetId: payload.presetId });
        sendJson(res, 200, { ok: true, camera: result.camera, presetId: payload.presetId });
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Unknown camera route: ${pathname}` });
      return true;
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const resp = { ok: false, error: String(err?.message || 'Camera director error').normalize('NFC') };
      if (Number.isInteger(err?.currentSeq)) {
        resp.currentSeq = err.currentSeq;
      }
      sendJson(res, status, resp);
      return true;
    }
  };
}

export default createCameraRoutes;

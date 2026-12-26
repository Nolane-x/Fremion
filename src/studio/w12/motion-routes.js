/**
 * Fremion Studio — Wave 12 System 4: Character Motion Designer HTTP Routes (`W12-M7`, `ADR-061`)
 *
 * Auth matrix:
 * - `GET /api/motion`, `/api/motion/rigs`, `/api/motion/poses`, `GET|POST /api/motion/preview.png`: `verifyCollabRead`
 * - Non-destructive `PATCH` / `POST`: `verifyCreatorMutation` (blocks agent disabling/dropping/replacing)
 * - Destructive `PUT` full-replace / `DELETE` reset / delete layer, keyframe, clip, pose: `verifyHumanMutation`
 * Enforces `If-Match` / `expectedSeq` (`409` on conflict, `400` on invalid header).
 * Broadcasts live SSE `motion-updated` on every committed mutation.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseSafeJson } from './project-store.js';
import {
  BUILTIN_MOTION_ACTIONS,
  CHARACTER_EXPRESSIONS,
  DEFAULT_JOINT_CONSTRAINTS,
  STICK_POSE_BONE_KEYS,
  STICK_PROP_SOCKETS,
  VALID_CHARACTER_FPS,
  buildBuiltinPoses,
  discoverStageCharacterRigs,
} from './sidecars/motion-sidecar.js';

const MAX_MOTION_BODY_BYTES = 8_000_000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

async function readJsonBody(req, readRequestBody, maxBytes = MAX_MOTION_BODY_BYTES) {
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

export function createMotionRoutes({
  motionStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  getActiveScenePath,
  getActiveSceneState,
  broadcastSse,
} = {}) {
  if (!motionStore) throw new TypeError('createMotionRoutes requires motionStore');
  if (typeof sendJson !== 'function') throw new TypeError('createMotionRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createMotionRoutes requires readRequestBody');

  function emit(action, actor, seq, extra = {}) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('motion-updated', {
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

  function getLiveRigs() {
    const activeState = typeof getActiveSceneState === 'function' ? getActiveSceneState() : null;
    const stage = activeState?.compCtx?.stage ?? activeState?.stage ?? null;
    if (!stage) return [];
    try {
      return discoverStageCharacterRigs(stage);
    } catch {
      return [];
    }
  }

  function getQueryParam(req, key) {
    if (typeof req.url !== 'string' || !req.url.includes('?')) return undefined;
    const qs = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
    const val = qs.get(key);
    return val === null || val === '' ? undefined : val;
  }

  let previewInFlight = false;

  async function handlePreviewPng(req, res, scenePath, frameArg) {
    const activeState = typeof getActiveSceneState === 'function' ? getActiveSceneState() : null;
    const maxFrame = Math.max(0, (activeState?.sceneDef?.durationInFrames ?? 1) - 1);
    const frame = frameArg === undefined || frameArg === null ? 0 : frameArg;
    if (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 0 || frame > maxFrame) {
      sendJson(res, 400, { ok: false, error: `Frame ${String(frameArg)} out of range [0, ${maxFrame}]` });
      return;
    }
    if (previewInFlight) {
      sendJson(res, 503, { ok: false, error: 'Motion preview capture already in progress; retry shortly' });
      return;
    }
    previewInFlight = true;
    let tmpDir = null;
    try {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-motion-preview-'));
      const tmpPng = path.join(tmpDir, `motion-${frame}.png`);
      const { motion } = await motionStore.load(scenePath);
      const { renderSceneThumbnail } = await import('../../render/headless-renderer.js');
      await renderSceneThumbnail(scenePath, {
        frame,
        outPath: tmpPng,
        layoutSidecar: activeState?.layoutSidecar ?? null,
        timingsSidecar: activeState?.timingsSidecar ?? null,
        motionSidecar: motion,
      });
      const pngBytes = await fs.readFile(tmpPng);
      if (pngBytes.byteLength < PNG_MAGIC.byteLength || !pngBytes.subarray(0, PNG_MAGIC.byteLength).equals(PNG_MAGIC)) {
        sendJson(res, 500, { ok: false, error: 'Captured preview is not a valid PNG' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': pngBytes.byteLength,
        'Cache-Control': 'no-store',
      });
      res.end(pngBytes);
    } finally {
      previewInFlight = false;
      if (tmpDir) {
        await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
      }
    }
  }

  return async function handleMotionRoute(req, res, pathname) {
    if (pathname !== '/api/motion' && !pathname.startsWith('/api/motion/')) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();
    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    if (!scenePath) {
      sendJson(res, 404, { ok: false, error: 'No active scene loaded' });
      return true;
    }

    try {
      // /api/motion
      if (pathname === '/api/motion') {
        if (method === 'GET') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const { motion } = await motionStore.load(scenePath);
          const poses = await motionStore.listPoses(scenePath);
          sendJson(res, 200, {
            ok: true,
            motion,
            rigs: getLiveRigs(),
            poses,
            builtinActions: BUILTIN_MOTION_ACTIONS,
            jointConstraintsDefaults: DEFAULT_JOINT_CONSTRAINTS,
            boneKeys: STICK_POSE_BONE_KEYS,
            propSockets: STICK_PROP_SOCKETS,
            expressions: CHARACTER_EXPRESSIONS,
            validFps: VALID_CHARACTER_FPS,
          });
          return true;
        }
        if (method === 'PATCH') {
          const auth = checkAuth(verifyCreatorMutation, req, res);
          if (!auth) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const { motion } = await motionStore.patch(scenePath, payload, { expectedSeq, actorType: actor });
          emit('patched', actor, motion.seq);
          sendJson(res, 200, { ok: true, motion });
          return true;
        }
        if (method === 'PUT') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const wrapped = payload.motion && typeof payload.motion === 'object' && !Array.isArray(payload.motion) && Object.keys(payload).length === 1;
          const target = wrapped ? payload.motion : payload;
          const { motion } = await motionStore.save(scenePath, target, { expectedSeq });
          emit('saved', 'human', motion.seq);
          sendJson(res, 200, { ok: true, motion });
          return true;
        }
        if (method === 'DELETE') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const { motion } = await motionStore.reset(scenePath, { expectedSeq });
          emit('reset', 'human', motion.seq);
          sendJson(res, 200, { ok: true, motion });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/motion` });
        return true;
      }

      const rest = pathname.slice('/api/motion/'.length);
      const parts = rest.split('/').filter(Boolean);

      // GET /api/motion/rigs
      if (parts.length === 1 && parts[0] === 'rigs') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/motion/rigs` });
          return true;
        }
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        const { motion } = await motionStore.load(scenePath);
        sendJson(res, 200, {
          ok: true,
          rigs: getLiveRigs(),
          characters: motion.characters,
          boneKeys: STICK_POSE_BONE_KEYS,
          propSockets: STICK_PROP_SOCKETS,
          expressions: CHARACTER_EXPRESSIONS,
          validFps: VALID_CHARACTER_FPS,
          jointConstraintsDefaults: DEFAULT_JOINT_CONSTRAINTS,
          seq: motion.seq,
        });
        return true;
      }

      // POST|GET /api/motion/preview.png
      if (parts.length === 1 && parts[0] === 'preview.png') {
        if (method !== 'POST' && method !== 'GET') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/motion/preview.png` });
          return true;
        }
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        let frameArg = 0;
        if (method === 'POST') {
          const body = await readJsonBody(req, readRequestBody);
          frameArg = body.frame ?? 0;
        } else if (typeof req.url === 'string' && req.url.includes('?')) {
          const qs = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
          const rawF = qs.get('frame');
          if (rawF !== null && rawF !== '') frameArg = /^\d+$/.test(rawF) ? Number(rawF) : rawF;
        }
        await handlePreviewPng(req, res, scenePath, frameArg);
        return true;
      }

      // POST /api/motion/characters/:rigId/pose
      if (parts.length === 3 && parts[0] === 'characters' && parts[2] === 'pose') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
          return true;
        }
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const rigId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await motionStore.setCharacterPose(scenePath, rigId, payload, { expectedSeq, actorType: actor });
        emit('pose-updated', actor, result.motion.seq, { rigId });
        sendJson(res, 200, { ok: true, motion: result.motion, character: result.extra?.character });
        return true;
      }

      // POST /api/motion/characters/:rigId/constraints
      if (parts.length === 3 && parts[0] === 'characters' && parts[2] === 'constraints') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
          return true;
        }
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const rigId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await motionStore.setCharacterConstraints(scenePath, rigId, payload, { expectedSeq, actorType: actor });
        emit('constraints-updated', actor, result.motion.seq, { rigId });
        sendJson(res, 200, { ok: true, motion: result.motion, character: result.extra?.character });
        return true;
      }

      // POST /api/motion/layers
      if (parts.length === 1 && parts[0] === 'layers') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/motion/layers` });
          return true;
        }
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await motionStore.addLayer(scenePath, payload, { expectedSeq, actorType: actor });
        emit('layer-added', actor, result.motion.seq, { layerId: result.extra?.layer?.id });
        sendJson(res, 201, { ok: true, motion: result.motion, layer: result.extra?.layer });
        return true;
      }

      // PATCH|DELETE /api/motion/layers/:id
      if (parts.length === 2 && parts[0] === 'layers') {
        if (method === 'PATCH') {
          const auth = checkAuth(verifyCreatorMutation, req, res);
          if (!auth) return true;
          const layerId = safeDecode(parts[1]);
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const result = await motionStore.updateLayer(scenePath, layerId, payload, { expectedSeq, actorType: actor });
          emit('layer-updated', actor, result.motion.seq, { layerId });
          sendJson(res, 200, { ok: true, motion: result.motion, layer: result.extra?.layer });
          return true;
        }
        if (method === 'DELETE') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const layerId = safeDecode(parts[1]);
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const rawRigId = body.rigId ?? getQueryParam(req, 'rigId');
          const rigId = rawRigId !== undefined ? validateDecodedId(rawRigId) : null;
          const result = await motionStore.deleteLayer(scenePath, layerId, { rigId, expectedSeq });
          emit('layer-deleted', 'human', result.motion.seq, { layerId, rigId: result.extra?.rigId });
          sendJson(res, 200, { ok: true, motion: result.motion, deletedLayerId: layerId, rigId: result.extra?.rigId });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
        return true;
      }

      // POST /api/motion/keyframes
      if (parts.length === 1 && parts[0] === 'keyframes') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/motion/keyframes` });
          return true;
        }
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await motionStore.addKeyframe(scenePath, payload, { expectedSeq, actorType: actor });
        emit('keyframe-added', actor, result.motion.seq, { keyframeId: result.extra?.keyframe?.id });
        sendJson(res, 201, { ok: true, motion: result.motion, keyframe: result.extra?.keyframe, layerId: result.extra?.layerId });
        return true;
      }

      // PATCH|DELETE /api/motion/keyframes/:id
      if (parts.length === 2 && parts[0] === 'keyframes') {
        if (method === 'PATCH') {
          const auth = checkAuth(verifyCreatorMutation, req, res);
          if (!auth) return true;
          const kfId = safeDecode(parts[1]);
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const result = await motionStore.updateKeyframe(scenePath, kfId, payload, { expectedSeq, actorType: actor });
          emit('keyframe-updated', actor, result.motion.seq, { keyframeId: kfId });
          sendJson(res, 200, { ok: true, motion: result.motion, keyframe: result.extra?.keyframe });
          return true;
        }
        if (method === 'DELETE') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const kfId = safeDecode(parts[1]);
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const rawRigId = body.rigId ?? getQueryParam(req, 'rigId');
          const rawLayerId = body.layerId ?? getQueryParam(req, 'layerId');
          const rigId = rawRigId !== undefined ? validateDecodedId(rawRigId) : null;
          const layerId = rawLayerId !== undefined ? validateDecodedId(rawLayerId) : null;
          const result = await motionStore.deleteKeyframe(scenePath, kfId, { rigId, layerId, expectedSeq });
          emit('keyframe-deleted', 'human', result.motion.seq, { keyframeId: kfId, rigId: result.extra?.rigId, layerId: result.extra?.layerId });
          sendJson(res, 200, { ok: true, motion: result.motion, deletedKeyframeId: kfId, rigId: result.extra?.rigId, layerId: result.extra?.layerId });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
        return true;
      }

      // POST /api/motion/clips
      if (parts.length === 1 && parts[0] === 'clips') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/motion/clips` });
          return true;
        }
        const auth = checkAuth(verifyCreatorMutation, req, res);
        if (!auth) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const payload = stripExpectedSeq(body);
        const actor = auth.actorType === 'agent' ? 'agent' : 'human';
        const result = await motionStore.addClip(scenePath, payload, { expectedSeq, actorType: actor });
        emit('clip-added', actor, result.motion.seq, { clipId: result.extra?.clip?.id });
        sendJson(res, 201, { ok: true, motion: result.motion, clip: result.extra?.clip });
        return true;
      }

      // PATCH|DELETE /api/motion/clips/:id
      if (parts.length === 2 && parts[0] === 'clips') {
        if (method === 'PATCH') {
          const auth = checkAuth(verifyCreatorMutation, req, res);
          if (!auth) return true;
          const clipId = safeDecode(parts[1]);
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const result = await motionStore.updateClip(scenePath, clipId, payload, { expectedSeq, actorType: actor });
          emit('clip-updated', actor, result.motion.seq, { clipId });
          sendJson(res, 200, { ok: true, motion: result.motion, clip: result.extra?.clip });
          return true;
        }
        if (method === 'DELETE') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const clipId = safeDecode(parts[1]);
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const rawRigId = body.rigId ?? getQueryParam(req, 'rigId');
          const rigId = rawRigId !== undefined ? validateDecodedId(rawRigId) : null;
          const result = await motionStore.deleteClip(scenePath, clipId, { rigId, expectedSeq });
          emit('clip-deleted', 'human', result.motion.seq, { clipId, rigId: result.extra?.rigId });
          sendJson(res, 200, { ok: true, motion: result.motion, deletedClipId: clipId, rigId: result.extra?.rigId });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
        return true;
      }

      // GET|POST /api/motion/poses
      if (parts.length === 1 && parts[0] === 'poses') {
        if (method === 'GET') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const poses = await motionStore.listPoses(scenePath);
          sendJson(res, 200, { ok: true, poses, builtinPoses: buildBuiltinPoses() });
          return true;
        }
        if (method === 'POST') {
          const auth = checkAuth(verifyCreatorMutation, req, res);
          if (!auth) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const payload = stripExpectedSeq(body);
          const actor = auth.actorType === 'agent' ? 'agent' : 'human';
          const result = await motionStore.savePose(scenePath, payload, { expectedSeq, actorType: actor });
          emit('pose-saved', actor, result.motion.seq, { poseId: result.extra?.pose?.id, scope: result.extra?.scope });
          sendJson(res, 201, { ok: true, motion: result.motion, pose: result.extra?.pose, scope: result.extra?.scope });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/motion/poses` });
        return true;
      }

      // DELETE /api/motion/poses/:id
      if (parts.length === 2 && parts[0] === 'poses') {
        if (method !== 'DELETE') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const poseId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const rawQueryScope = getQueryParam(req, 'scope');
        const scope = rawQueryScope !== undefined ? rawQueryScope : (body.scope ?? 'project');
        if (scope !== 'personal' && scope !== 'project') {
          sendJson(res, 400, { ok: false, error: `Invalid pose scope "${String(scope)}"; expected "project" or "personal"` });
          return true;
        }
        const result = await motionStore.deletePose(scenePath, poseId, { scope, expectedSeq });
        emit('pose-deleted', 'human', result.motion.seq, { poseId, scope });
        sendJson(res, 200, { ok: true, motion: result.motion, deletedPoseId: poseId, scope });
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Unknown motion route: ${pathname}` });
      return true;
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const resp = { ok: false, error: String(err?.message || 'Motion designer error').normalize('NFC') };
      if (Number.isInteger(err?.currentSeq)) {
        resp.currentSeq = err.currentSeq;
      }
      sendJson(res, status, resp);
      return true;
    }
  };
}

export default createMotionRoutes;

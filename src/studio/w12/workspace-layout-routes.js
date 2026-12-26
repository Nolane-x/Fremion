/**
 * Fremion Studio — Wave 12 System 6: Workspace Layout HTTP Routes (`W12-M8`, `ADR-062`)
 *
 * Mounts `/api/workspace-layouts*`.
 * Auth matrix:
 * - `GET /api/workspace-layouts`: `verifyCollabRead`
 * - Mutations (`apply`, `live`, `presets`, `duplicate`, `delete`, `reset`): `verifyHumanMutation`
 * Broadcasts live SSE `workspace-layout-updated` on committed changes.
 */

import { parseSafeJson } from './project-store.js';

const MAX_LAYOUT_BODY_BYTES = 512_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function nfc(v) {
  return String(v ?? '').normalize('NFC');
}

function makeError(statusCode, message) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  return err;
}

function parseExpectedSeq(req, body) {
  const ifMatch = req.headers?.['if-match'];
  if (ifMatch !== undefined) {
    if (typeof ifMatch !== 'string') throw makeError(400, 'Invalid If-Match header');
    let cleaned = ifMatch.trim();
    if (/^W\//i.test(cleaned)) cleaned = cleaned.slice(2).trim();
    if (cleaned.length >= 2 && cleaned.startsWith('"') && cleaned.endsWith('"')) {
      cleaned = cleaned.slice(1, -1);
    }
    if (!/^\d+$/.test(cleaned)) throw makeError(400, 'Invalid If-Match sequence header');
    const parsed = Number(cleaned);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw makeError(400, 'Invalid If-Match sequence header');
    return parsed;
  }
  if (body && Object.hasOwn(body, 'expectedSeq') && body.expectedSeq !== undefined && body.expectedSeq !== null) {
    if (!Number.isInteger(body.expectedSeq) || body.expectedSeq < 0) {
      throw makeError(400, 'expectedSeq must be a non-negative integer');
    }
    return body.expectedSeq;
  }
  return undefined;
}

function assertNoForbiddenDeep(obj, depth = 0) {
  if (depth > 16 || obj === null || obj === undefined || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) assertNoForbiddenDeep(item, depth + 1);
    return;
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}"`);
    }
    assertNoForbiddenDeep(obj[key], depth + 1);
  }
}

function assertAllowedKeys(obj, allowed, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw makeError(400, `${label} must be a JSON object`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    if (!allowed.has(key)) {
      throw makeError(400, `Unknown field "${key}" in ${label}`);
    }
  }
}

function safeDecode(raw) {
  if (typeof raw !== 'string' || !raw || /%2f|%5c|%00/i.test(raw)) {
    throw makeError(400, 'Invalid route identifier');
  }
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw makeError(400, 'Malformed URI encoding');
  }
  const trimmed = nfc(decoded).trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('/') || trimmed.includes('\\') || trimmed === '.' || trimmed === '..') {
    throw makeError(400, 'Invalid route identifier');
  }
  return trimmed;
}

async function readJsonBody(req, readRequestBody) {
  const raw = await readRequestBody(req, MAX_LAYOUT_BODY_BYTES);
  if (!raw || !raw.trim()) return {};
  const parsed = parseSafeJson(raw, 'request body');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeError(400, 'Request body must be a JSON object');
  }
  assertNoForbiddenDeep(parsed);
  return parsed;
}

export function createWorkspaceLayoutRoutes({
  workspaceLayoutStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyHumanMutation,
  getActiveScenePath,
  getActiveProjectId = null,
  broadcastSse = null,
} = {}) {
  if (!workspaceLayoutStore) throw new TypeError('createWorkspaceLayoutRoutes requires workspaceLayoutStore');
  if (typeof sendJson !== 'function') throw new TypeError('createWorkspaceLayoutRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createWorkspaceLayoutRoutes requires readRequestBody');

  function emit(action, workspaceLayouts) {
    if (typeof broadcastSse === 'function') {
      broadcastSse('workspace-layout-updated', {
        action,
        seq: workspaceLayouts.seq,
        activeLayoutId: workspaceLayouts.activeLayoutId,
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

  return async function handleWorkspaceLayoutRoute(req, res, pathname, parsedUrl = null) {
    if (pathname !== '/api/workspace-layouts' && !pathname.startsWith('/api/workspace-layouts/')) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();
    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    const projectId = typeof getActiveProjectId === 'function' && scenePath
      ? getActiveProjectId(scenePath)
      : null;
    const urlParams = parsedUrl?.searchParams
      || new URLSearchParams(String(req.url || '').includes('?') ? String(req.url).slice(String(req.url).indexOf('?') + 1) : '');

    try {
      // GET /api/workspace-layouts
      if (pathname === '/api/workspace-layouts') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace-layouts` });
          return true;
        }
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        const workspaceLayouts = await workspaceLayoutStore.load({ projectId });
        sendJson(res, 200, { ok: true, workspaceLayouts });
        return true;
      }

      const rest = pathname.slice('/api/workspace-layouts/'.length);
      const parts = rest.split('/').filter(Boolean);

      // POST /api/workspace-layouts/apply
      if (parts.length === 1 && parts[0] === 'apply') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace-layouts/apply` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        assertAllowedKeys(body, new Set(['presetId', 'scope', 'expectedSeq']), 'apply layout');
        const expectedSeq = parseExpectedSeq(req, body);
        const workspaceLayouts = await workspaceLayoutStore.applyPreset({
          presetId: body.presetId,
          scope: body.scope || null,
          projectId,
          expectedSeq,
        });
        emit('applied', workspaceLayouts);
        sendJson(res, 200, { ok: true, workspaceLayouts });
        return true;
      }

      // PATCH /api/workspace-layouts/live
      if (parts.length === 1 && parts[0] === 'live') {
        if (method !== 'PATCH') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace-layouts/live` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        assertAllowedKeys(body, new Set(['patch', 'scope', 'expectedSeq']), 'live layout patch');
        const expectedSeq = parseExpectedSeq(req, body);
        const workspaceLayouts = await workspaceLayoutStore.saveLiveOverrides({
          patch: body.patch || {},
          scope: body.scope || null,
          projectId,
          expectedSeq,
        });
        emit('live-updated', workspaceLayouts);
        sendJson(res, 200, { ok: true, workspaceLayouts });
        return true;
      }

      // POST /api/workspace-layouts/presets
      if (parts.length === 1 && parts[0] === 'presets') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace-layouts/presets` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        assertAllowedKeys(body, new Set(['name', 'layout', 'scope', 'expectedSeq']), 'create layout preset');
        const expectedSeq = parseExpectedSeq(req, body);
        const result = await workspaceLayoutStore.savePreset({
          name: body.name,
          layout: body.layout || {},
          scope: body.scope || 'user',
          projectId,
          expectedSeq,
        });
        emit('preset-created', result.workspaceLayouts);
        sendJson(res, 201, { ok: true, preset: result.preset, workspaceLayouts: result.workspaceLayouts });
        return true;
      }

      // PATCH | DELETE /api/workspace-layouts/presets/:id
      if (parts.length === 2 && parts[0] === 'presets') {
        const presetId = safeDecode(parts[1]);
        if (method === 'PATCH') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          assertAllowedKeys(body, new Set(['name', 'layout', 'scope', 'expectedSeq']), 'update layout preset');
          const expectedSeq = parseExpectedSeq(req, body);
          const result = await workspaceLayoutStore.updatePreset(presetId, {
            name: body.name,
            layout: body.layout,
            scope: body.scope || 'user',
            projectId,
            expectedSeq,
          });
          emit('preset-updated', result.workspaceLayouts);
          sendJson(res, 200, { ok: true, preset: result.preset, workspaceLayouts: result.workspaceLayouts });
          return true;
        }
        if (method === 'DELETE') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const expectedSeq = parseExpectedSeq(req, null);
          const scope = urlParams.get('scope') || 'user';
          const workspaceLayouts = await workspaceLayoutStore.deletePreset(presetId, {
            scope,
            projectId,
            expectedSeq,
          });
          emit('preset-deleted', workspaceLayouts);
          sendJson(res, 200, { ok: true, workspaceLayouts, deletedPresetId: presetId });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace-layouts/presets/:id` });
        return true;
      }

      // POST /api/workspace-layouts/presets/:id/duplicate
      if (parts.length === 3 && parts[0] === 'presets' && parts[2] === 'duplicate') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace-layouts/presets/:id/duplicate` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const presetId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        assertAllowedKeys(body, new Set(['name', 'scope', 'expectedSeq']), 'duplicate layout preset');
        const expectedSeq = parseExpectedSeq(req, body);
        const result = await workspaceLayoutStore.duplicatePreset(presetId, {
          name: body.name || null,
          scope: body.scope || 'user',
          projectId,
          expectedSeq,
        });
        emit('preset-duplicated', result.workspaceLayouts);
        sendJson(res, 201, { ok: true, preset: result.preset, workspaceLayouts: result.workspaceLayouts });
        return true;
      }

      // POST /api/workspace-layouts/reset
      if (parts.length === 1 && parts[0] === 'reset') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/workspace-layouts/reset` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        assertAllowedKeys(body, new Set(['scope', 'clearProjectOverride', 'expectedSeq']), 'reset layout');
        const expectedSeq = parseExpectedSeq(req, body);
        const workspaceLayouts = await workspaceLayoutStore.resetToDefault({
          scope: body.scope || 'user',
          clearProjectOverride: Boolean(body.clearProjectOverride),
          projectId,
          expectedSeq,
        });
        emit('reset', workspaceLayouts);
        sendJson(res, 200, { ok: true, workspaceLayouts });
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
      return true;
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const resp = { ok: false, error: nfc(err?.message || 'Workspace layout error') };
      if (Number.isInteger(err?.currentSeq)) resp.currentSeq = err.currentSeq;
      sendJson(res, status, resp);
      return true;
    }
  };
}

export default createWorkspaceLayoutRoutes;

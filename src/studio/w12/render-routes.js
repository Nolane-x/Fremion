/**
 * Fremion Studio — Wave 12 System 5: Render Manager HTTP Routes (`W12-M8`, `ADR-062`)
 *
 * Mounts `/api/render-queue*` strictly preserving legacy `/api/render*` contracts.
 * Auth matrix:
 * - `GET /api/render-queue`, `GET /api/render-queue/output`, `POST /api/render-queue/compare`: `verifyCollabRead`
 * - Queue/preset/settings/job mutations: `verifyHumanMutation`
 * Enforces `If-Match` / `expectedSeq` (`409` on mismatch), `405` on unsupported verbs,
 * prototype-pollution rejection (`400`), and safe HTTP `Range` streaming on output files.
 */

import fsSync from 'node:fs';

import { parseSafeJson } from './project-store.js';

const MAX_RENDER_QUEUE_BODY_BYTES = 2_000_000;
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
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw makeError(400, 'Invalid If-Match sequence header');
    }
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

function stripExpectedSeq(body) {
  if (!body || typeof body !== 'object') return body;
  const { expectedSeq: _ignored, ...rest } = body;
  return rest;
}

function assertNoForbiddenKeys(obj, depth = 0) {
  if (depth > 20 || obj === null || obj === undefined || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) assertNoForbiddenKeys(item, depth + 1);
    return;
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}"`);
    }
    assertNoForbiddenKeys(obj[key], depth + 1);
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
  const raw = await readRequestBody(req, MAX_RENDER_QUEUE_BODY_BYTES);
  if (!raw || !raw.trim()) return {};
  const parsed = parseSafeJson(raw, 'request body');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeError(400, 'Request body must be a JSON object');
  }
  assertNoForbiddenKeys(parsed);
  return parsed;
}

function parseSingleRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.trim()) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { invalid: true };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { invalid: true };
  if (totalSize === 0) return { invalid: true };

  let start;
  let end;
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= totalSize || end < start) {
      return { invalid: true };
    }
    end = Math.min(end, totalSize - 1);
  }
  return { start, end };
}

function buildContentDisposition(filename) {
  const nfcName = nfc(filename || 'output');
  const asciiFallback = nfcName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\\r\n;]/g, '_')
    .trim() || 'output';
  const encodedUtf8 = encodeURIComponent(nfcName)
    .replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function streamOutputFile(req, res, fileInfo, { headOnly = false } = {}) {
  const { absPath, contentType, byteSize, filename } = fileInfo;
  const isMedia = contentType.startsWith('image/') || contentType.startsWith('video/') || contentType.startsWith('audio/');
  const baseHeaders = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Content-Disposition': buildContentDisposition(filename),
  };
  if (!isMedia) {
    baseHeaders['Content-Security-Policy'] = "sandbox; default-src 'none'";
  }

  const parsedRange = parseSingleRange(req.headers?.range, byteSize);
  if (parsedRange?.invalid) {
    res.writeHead(416, {
      ...baseHeaders,
      'Content-Range': `bytes */${byteSize}`,
    });
    res.end();
    return;
  }

  if (parsedRange) {
    const chunkLen = parsedRange.end - parsedRange.start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${byteSize}`,
      'Content-Length': chunkLen,
    });
    if (headOnly) {
      res.end();
      return;
    }
    const stream = fsSync.createReadStream(absPath, { start: parsedRange.start, end: parsedRange.end });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': byteSize,
  });
  if (headOnly) {
    res.end();
    return;
  }
  const stream = fsSync.createReadStream(absPath);
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

export function createRenderQueueRoutes({
  renderQueueStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyHumanMutation,
  getActiveScenePath,
  getActiveSceneMode = null,
  getActiveSceneMeta = null,
  getActiveProjectId = null,
} = {}) {
  if (!renderQueueStore) throw new TypeError('createRenderQueueRoutes requires renderQueueStore');
  if (typeof sendJson !== 'function') throw new TypeError('createRenderQueueRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createRenderQueueRoutes requires readRequestBody');

  function checkAuth(verifier, req, res) {
    const auth = verifier(req);
    if (!auth.ok) {
      sendJson(res, auth.status, { ok: false, error: auth.error });
      return null;
    }
    return auth;
  }

  return async function handleRenderQueueRoute(req, res, pathname, parsedUrl = null) {
    if (pathname !== '/api/render-queue' && !pathname.startsWith('/api/render-queue/')) {
      return false;
    }

    const method = (req.method || 'GET').toUpperCase();
    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    if (!scenePath) {
      sendJson(res, 404, { ok: false, error: 'No active scene loaded' });
      return true;
    }
    const projectId = typeof getActiveProjectId === 'function' ? getActiveProjectId(scenePath) : null;
    const sceneMeta = typeof getActiveSceneMeta === 'function' ? (getActiveSceneMeta() || {}) : {};
    const urlParams = parsedUrl?.searchParams
      || new URLSearchParams(String(req.url || '').includes('?') ? String(req.url).slice(String(req.url).indexOf('?') + 1) : '');

    try {
      // GET /api/render-queue
      if (pathname === '/api/render-queue') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue` });
          return true;
        }
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        const queue = await renderQueueStore.load(scenePath, { projectId });
        sendJson(res, 200, { ok: true, queue, sceneMeta });
        return true;
      }

      const rest = pathname.slice('/api/render-queue/'.length);
      const parts = rest.split('/').filter(Boolean);

      // PATCH /api/render-queue/settings
      if (parts.length === 1 && parts[0] === 'settings') {
        if (method !== 'PATCH') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/settings` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const queue = await renderQueueStore.updateSettings(scenePath, stripExpectedSeq(body), { expectedSeq, projectId });
        sendJson(res, 200, { ok: true, queue });
        return true;
      }

      // POST /api/render-queue/pause
      if (parts.length === 1 && parts[0] === 'pause') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/pause` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const queue = await renderQueueStore.pause(scenePath, { expectedSeq, projectId });
        sendJson(res, 200, { ok: true, queue });
        return true;
      }

      // POST /api/render-queue/resume
      if (parts.length === 1 && parts[0] === 'resume') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/resume` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const queue = await renderQueueStore.resume(scenePath, { expectedSeq, projectId });
        sendJson(res, 200, { ok: true, queue });
        return true;
      }

      // POST /api/render-queue/clear-finished
      if (parts.length === 1 && parts[0] === 'clear-finished') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/clear-finished` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const queue = await renderQueueStore.clearFinished(scenePath, { expectedSeq, projectId });
        sendJson(res, 200, { ok: true, queue });
        return true;
      }

      // POST /api/render-queue/presets
      if (parts.length === 1 && parts[0] === 'presets') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/presets` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const result = await renderQueueStore.createPreset(scenePath, stripExpectedSeq(body), { expectedSeq, projectId });
        sendJson(res, 201, { ok: true, preset: result.preset, queue: result.queue });
        return true;
      }

      // DELETE /api/render-queue/presets/:id
      if (parts.length === 2 && parts[0] === 'presets') {
        if (method !== 'DELETE') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/presets/:id` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const presetId = safeDecode(parts[1]);
        const expectedSeq = parseExpectedSeq(req, null);
        const queue = await renderQueueStore.deletePreset(scenePath, presetId, { expectedSeq, projectId });
        sendJson(res, 200, { ok: true, queue, deletedPresetId: presetId });
        return true;
      }

      // POST /api/render-queue/jobs
      if (parts.length === 1 && parts[0] === 'jobs') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/jobs` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        if (typeof getActiveSceneMode === 'function' && getActiveSceneMode() === 'memory') {
          sendJson(res, 409, { ok: false, error: 'Cannot render an unsaved in-memory scene; save or select a file-backed scene first' });
          return true;
        }
        const body = await readJsonBody(req, readRequestBody);
        if (typeof getActiveSceneMode === 'function' && getActiveSceneMode() === 'memory') {
          sendJson(res, 409, { ok: false, error: 'Cannot render an unsaved in-memory scene; save or select a file-backed scene first' });
          return true;
        }
        const expectedSeq = parseExpectedSeq(req, body);
        const result = await renderQueueStore.enqueue(scenePath, stripExpectedSeq(body), {
          expectedSeq,
          projectId,
          sceneMeta,
        });
        sendJson(res, 201, { ok: true, createdJobs: result.createdJobs, queue: result.queue });
        return true;
      }

      // PATCH | DELETE /api/render-queue/jobs/:id
      if (parts.length === 2 && parts[0] === 'jobs') {
        const jobId = safeDecode(parts[1]);
        if (method === 'PATCH') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const queue = await renderQueueStore.reorderJob(scenePath, jobId, stripExpectedSeq(body), { expectedSeq, projectId });
          sendJson(res, 200, { ok: true, queue });
          return true;
        }
        if (method === 'DELETE') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const expectedSeq = parseExpectedSeq(req, null);
          const queue = await renderQueueStore.deleteJob(scenePath, jobId, { expectedSeq, projectId });
          sendJson(res, 200, { ok: true, queue, deletedJobId: jobId });
          return true;
        }
        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/jobs/:id` });
        return true;
      }

      // POST /api/render-queue/jobs/:id/cancel
      if (parts.length === 3 && parts[0] === 'jobs' && parts[2] === 'cancel') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/jobs/:id/cancel` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        const jobId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        const expectedSeq = parseExpectedSeq(req, body);
        const queue = await renderQueueStore.cancelJob(scenePath, jobId, { expectedSeq, projectId });
        sendJson(res, 200, { ok: true, queue });
        return true;
      }

      // POST /api/render-queue/jobs/:id/retry
      if (parts.length === 3 && parts[0] === 'jobs' && parts[2] === 'retry') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/jobs/:id/retry` });
          return true;
        }
        if (!checkAuth(verifyHumanMutation, req, res)) return true;
        if (typeof getActiveSceneMode === 'function' && getActiveSceneMode() === 'memory') {
          sendJson(res, 409, { ok: false, error: 'Cannot render an unsaved in-memory scene; save or select a file-backed scene first' });
          return true;
        }
        const jobId = safeDecode(parts[1]);
        const body = await readJsonBody(req, readRequestBody);
        if (typeof getActiveSceneMode === 'function' && getActiveSceneMode() === 'memory') {
          sendJson(res, 409, { ok: false, error: 'Cannot render an unsaved in-memory scene; save or select a file-backed scene first' });
          return true;
        }
        const expectedSeq = parseExpectedSeq(req, body);
        const result = await renderQueueStore.retryJob(scenePath, jobId, { expectedSeq, projectId });
        sendJson(res, 201, { ok: true, createdJob: result.createdJob, queue: result.queue });
        return true;
      }

      // GET | HEAD /api/render-queue/output?jobId=<id>[&variant=output|preview]
      if (parts.length === 1 && parts[0] === 'output') {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/output` });
          return true;
        }
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        const jobId = urlParams.get('jobId') || '';
        const variant = urlParams.get('variant') === 'preview' ? 'preview' : 'output';
        if (!jobId) {
          sendJson(res, 400, { ok: false, error: 'Missing required jobId query parameter' });
          return true;
        }
        const fileInfo = await renderQueueStore.resolveOutputFile(scenePath, jobId, { variant, projectId });
        streamOutputFile(req, res, fileInfo, { headOnly: method === 'HEAD' });
        return true;
      }

      // POST /api/render-queue/compare
      if (parts.length === 1 && parts[0] === 'compare') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on /api/render-queue/compare` });
          return true;
        }
        if (!checkAuth(verifyCollabRead, req, res)) return true;
        const body = await readJsonBody(req, readRequestBody);
        const allowed = new Set(['jobIdA', 'jobIdB']);
        for (const k of Object.getOwnPropertyNames(body)) {
          if (!allowed.has(k)) throw makeError(400, `Unknown field "${k}" in compare request`);
        }
        if (typeof body.jobIdA !== 'string' || typeof body.jobIdB !== 'string') {
          throw makeError(400, 'compare requires string jobIdA and jobIdB');
        }
        const comparison = await renderQueueStore.compareJobs(scenePath, body.jobIdA, body.jobIdB, { projectId });
        sendJson(res, 200, { ok: true, comparison });
        return true;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
      return true;
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const resp = { ok: false, error: nfc(err?.message || 'Render queue error') };
      if (Number.isInteger(err?.currentSeq)) resp.currentSeq = err.currentSeq;
      sendJson(res, status, resp);
      return true;
    }
  };
}

export default createRenderQueueRoutes;

/**
 * Fremion Studio — Wave 12 Library & Design System HTTP Routes (`W12-M5`, `ADR-059`)
 *
 * Unified thin route dispatcher mounted inside `src/studio/server.js`:
 * - `/api/assets/v2*`      (System 2: Asset & Media Manager)
 * - `/api/components*`     (System 9: Reusable Components & Templates)
 * - `/api/design-system*`  (System 10: Design System & Style Manager)
 *
 * Auth matrix:
 * - Reads (`GET`): `verifyCollabRead`
 * - Non-destructive mutations (`POST`/`PATCH`/`PUT`): `verifyCreatorMutation`
 * - Destructive deletes/relinks/resets: `verifyHumanMutation`
 *   - `POST|DELETE /api/assets/v2/delete`
 *   - `POST /api/assets/v2/relink`
 *   - `DELETE /api/components/:id`
 *   - `DELETE /api/design-system`
 *   - `DELETE /api/design-system/themes/:id`
 *
 * Broadcasts live SSE events: `assets-updated`, `components-updated`, `design-system-updated`.
 */

import { parseSafeJson } from './project-store.js';

const MAX_LIBRARY_BODY_BYTES = 16 * 1024 * 1024; // accommodates 10 MB binary import in base64 (~13.4 MB)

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

async function readJsonBody(req, readRequestBody, maxBytes = MAX_LIBRARY_BODY_BYTES) {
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

function safeDecode(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    const err = new Error('Malformed URI encoding');
    err.statusCode = 400;
    throw err;
  }
}

export function createLibraryRoutes({
  assetIndexStore,
  componentStore,
  designSystemStore,
  sendJson,
  readRequestBody,
  verifyCollabRead,
  verifyCreatorMutation,
  verifyHumanMutation,
  getActiveScenePath,
  mutateActiveContentSidecar,
  readActiveContentSidecar,
  writeActiveContentSidecar,
  broadcastSse,
} = {}) {
  if (!assetIndexStore) throw new TypeError('createLibraryRoutes requires assetIndexStore');
  if (!componentStore) throw new TypeError('createLibraryRoutes requires componentStore');
  if (!designSystemStore) throw new TypeError('createLibraryRoutes requires designSystemStore');
  if (typeof sendJson !== 'function') throw new TypeError('createLibraryRoutes requires sendJson');
  if (typeof readRequestBody !== 'function') throw new TypeError('createLibraryRoutes requires readRequestBody');

  function getScope(parsedUrl, body = null) {
    const projectId = (parsedUrl?.searchParams?.get('projectId') || body?.projectId || '').trim() || null;
    const scenePath = typeof getActiveScenePath === 'function' ? getActiveScenePath() : null;
    return { projectId, scenePath };
  }

  function emit(eventName, payload = {}) {
    if (typeof broadcastSse === 'function') {
      broadcastSse(eventName, payload);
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

  return async function handleLibraryRoute(req, res, pathname, parsedUrl) {
    const isAssets = pathname === '/api/assets/v2' || pathname.startsWith('/api/assets/v2/');
    const isComponents = pathname === '/api/components' || pathname.startsWith('/api/components/');
    const isDesign = pathname === '/api/design-system' || pathname.startsWith('/api/design-system/');
    if (!isAssets && !isComponents && !isDesign) return false;

    const method = (req.method || 'GET').toUpperCase();

    try {
      // ======================================================================
      // System 2: Asset & Media Manager (`/api/assets/v2*`)
      // ======================================================================
      if (isAssets) {
        if (method === 'GET' && pathname === '/api/assets/v2') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const sp = parsedUrl?.searchParams;
          const filter = {
            scope: sp?.get('scope') || undefined,
            kind: sp?.get('kind') || undefined,
            folder: sp?.get('folder') || undefined,
            collection: sp?.get('collection') || undefined,
            tag: sp?.get('tag') || undefined,
            query: sp?.get('q') || undefined,
            sort: sp?.get('sort') || 'name',
            favoritesOnly: sp?.get('favorites') === '1' || sp?.get('favorites') === 'true',
            recentOnly: sp?.get('recent') === '1' || sp?.get('recent') === 'true',
          };
          const result = await assetIndexStore.listAssets(getScope(parsedUrl), filter);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'GET' && pathname === '/api/assets/v2/usage') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const result = await assetIndexStore.trackUsage(getScope(parsedUrl));
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'GET' && pathname === '/api/assets/v2/audit') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const result = await assetIndexStore.auditHealth(getScope(parsedUrl));
          sendJson(res, 200, { ok: true, audit: result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/assets/v2/import') {
          const auth = checkAuth(verifyCreatorMutation, req, res);
          if (!auth) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.importAsset(getScope(parsedUrl, body), body);
          emit('assets-updated', { action: 'imported', id: result.asset.id, seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/assets/v2/folders') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.addFolder(getScope(parsedUrl, body), body.folder || body.name || '');
          emit('assets-updated', { action: 'folder-added', seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/assets/v2/collections') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.addCollection(getScope(parsedUrl, body), body.collection || body.name || '');
          emit('assets-updated', { action: 'collection-added', seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/assets/v2/replace') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.replaceAsset(getScope(parsedUrl, body), body);
          emit('assets-updated', { action: 'replaced', relPath: result.relPath, seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/assets/v2/relink') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.relinkAsset(getScope(parsedUrl, body), body);
          emit('assets-updated', { action: 'relinked', oldRef: result.oldRef, newRef: result.newRef, seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/assets/v2/rename') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.renameAsset(getScope(parsedUrl, body), body);
          emit('assets-updated', { action: 'renamed', oldRelPath: result.oldRelPath, newRelPath: result.newRelPath, seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/assets/v2/move') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.moveAsset(getScope(parsedUrl, body), body);
          emit('assets-updated', { action: 'moved', oldRelPath: result.oldRelPath, newRelPath: result.newRelPath, seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if ((method === 'POST' || method === 'DELETE') && pathname === '/api/assets/v2/delete') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await assetIndexStore.deleteAsset(getScope(parsedUrl, body), body);
          emit('assets-updated', { action: 'deleted', relPath: result.relPath, seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (pathname.startsWith('/api/assets/v2/')) {
          const assetId = safeDecode(pathname.slice('/api/assets/v2/'.length));
          if (method === 'GET') {
            if (!checkAuth(verifyCollabRead, req, res)) return true;
            const result = await assetIndexStore.getAsset(getScope(parsedUrl), assetId);
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }
          if (method === 'PATCH') {
            if (!checkAuth(verifyCreatorMutation, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const expectedSeq = parseExpectedSeq(req, body);
            const result = await assetIndexStore.updateAsset(getScope(parsedUrl, body), assetId, body, { expectedSeq });
            emit('assets-updated', { action: 'updated', id: assetId, seq: result.seq });
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }
        }

        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
        return true;
      }

      // ======================================================================
      // System 9: Reusable Components & Templates (`/api/components*`)
      // ======================================================================
      if (isComponents) {
        if (method === 'GET' && pathname === '/api/components') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const sp = parsedUrl?.searchParams;
          const filter = {
            scope: sp?.get('scope') || undefined,
            category: sp?.get('category') || undefined,
            tag: sp?.get('tag') || undefined,
            query: sp?.get('q') || undefined,
          };
          const result = await componentStore.listComponents(getScope(parsedUrl), filter);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/components') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await componentStore.saveComponent(getScope(parsedUrl, body), body);
          emit('components-updated', { action: 'created', id: result.component.id, seq: result.seq });
          sendJson(res, 201, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/components/detach') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          if (body.node && typeof body.node === 'object') {
            const result = componentStore.detachNode(body.node);
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }
          if (body.nodeId && (typeof mutateActiveContentSidecar === 'function' || (typeof readActiveContentSidecar === 'function' && typeof writeActiveContentSidecar === 'function'))) {
            const runDetach = async (content) => {
              const list = Array.isArray(content?.addedNodes) ? [...content.addedNodes] : [];
              const idx = list.findIndex((n) => n.id === body.nodeId);
              if (idx === -1) return { notFound: true };
              const resDetach = componentStore.detachNode(list[idx]);
              list[idx] = resDetach.node;
              return { content: { ...content, addedNodes: list }, resDetach };
            };
            const out = typeof mutateActiveContentSidecar === 'function'
              ? await mutateActiveContentSidecar(runDetach)
              : await (async () => {
                const res = await runDetach(await readActiveContentSidecar());
                if (res.content) await writeActiveContentSidecar(res.content);
                return res;
              })();
            if (out.notFound) {
              sendJson(res, 404, { ok: false, error: `Instance node "${body.nodeId}" not found in active content sidecar` });
              return true;
            }
            emit('components-updated', { action: 'detached', nodeId: body.nodeId });
            sendJson(res, 200, { ok: true, ...out.resDetach });
            return true;
          }
          sendJson(res, 400, { ok: false, error: 'detach requires node or nodeId' });
          return true;
        }

        if (pathname.startsWith('/api/components/')) {
          const rest = pathname.slice('/api/components/'.length);
          const parts = rest.split('/').filter(Boolean);
          const compId = safeDecode(parts[0] || '');
          const sub = parts[1] || '';

          if (parts.length === 1 && method === 'GET') {
            if (!checkAuth(verifyCollabRead, req, res)) return true;
            const preferredScope = parsedUrl?.searchParams?.get('scope') || null;
            const result = await componentStore.getComponent(getScope(parsedUrl), compId, preferredScope);
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }

          if (parts.length === 1 && method === 'PATCH') {
            if (!checkAuth(verifyCreatorMutation, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const expectedSeq = parseExpectedSeq(req, body);
            const result = await componentStore.updateComponent(getScope(parsedUrl, body), compId, body, {
              expectedSeq,
              scope: body.scope || parsedUrl?.searchParams?.get('scope') || undefined,
            });
            emit('components-updated', { action: 'updated', id: compId, version: result.component.version, seq: result.seq });
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }

          if (parts.length === 1 && method === 'DELETE') {
            if (!checkAuth(verifyHumanMutation, req, res)) return true;
            const targetScope = parsedUrl?.searchParams?.get('scope') || 'project';
            const result = await componentStore.deleteComponent(getScope(parsedUrl), compId, targetScope);
            emit('components-updated', { action: 'deleted', id: compId, seq: result.seq });
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }

          if (sub === 'variants' && method === 'POST') {
            if (!checkAuth(verifyCreatorMutation, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const result = await componentStore.createVariant(getScope(parsedUrl, body), compId, body);
            emit('components-updated', { action: 'variant-created', id: compId, variantId: result.variant.id, seq: result.seq });
            sendJson(res, 201, { ok: true, ...result });
            return true;
          }

          if (sub === 'dependencies' && method === 'POST') {
            if (!checkAuth(verifyCollabRead, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const ds = await designSystemStore.load(getScope(parsedUrl, body)).catch(() => null);
            const styleIds = ds
              ? [...Object.keys(ds.designSystem.textStyles || {}), ...Object.keys(ds.designSystem.shapeStyles || {})]
              : [];
            const result = await componentStore.checkComponentDependencies(getScope(parsedUrl, body), compId, { styleIds });
            sendJson(res, 200, { ok: true, dependencies: result, ...result });
            return true;
          }

          if (sub === 'insert' && method === 'POST') {
            if (!checkAuth(verifyCreatorMutation, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const scope = getScope(parsedUrl, body);
            const built = await componentStore.buildInstanceNodeSpec(scope, compId, {
              scope: body.scope || null,
              variantId: body.variantId || null,
              nodeId: body.nodeId || null,
              overrides: body.overrides || {},
            });
            let committed = false;
            if (body.commit !== false && (typeof mutateActiveContentSidecar === 'function' || (typeof readActiveContentSidecar === 'function' && typeof writeActiveContentSidecar === 'function'))) {
              const runInsert = async (content) => {
                const nextNodes = Array.isArray(content?.addedNodes) ? [...content.addedNodes] : [];
                const existingIds = new Set(nextNodes.map((n) => n.id));
                let finalId = built.nodeSpec.id;
                let idx = 1;
                while (existingIds.has(finalId)) {
                  idx += 1;
                  finalId = `${built.nodeSpec.id}_${idx}`;
                }
                const committedNode = { ...built.nodeSpec, id: finalId };
                nextNodes.push(committedNode);
                return { content: { ...content, addedNodes: nextNodes }, nodeSpec: committedNode };
              };
              const out = typeof mutateActiveContentSidecar === 'function'
                ? await mutateActiveContentSidecar(runInsert)
                : await (async () => {
                  const res = await runInsert(await readActiveContentSidecar());
                  if (res.content) await writeActiveContentSidecar(res.content);
                  return res;
                })();
              built.nodeSpec = out.nodeSpec;
              committed = true;
            }
            emit('components-updated', { action: 'inserted', id: compId, nodeId: built.nodeSpec.id, committed });
            sendJson(res, 200, { ok: true, committed, nodeSpec: built.nodeSpec, component: built.component, variant: built.variant });
            return true;
          }

          if (sub === 'propagate' && method === 'POST') {
            if (!checkAuth(verifyCreatorMutation, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const scope = getScope(parsedUrl, body);
            const { component } = await componentStore.getComponent(scope, compId, body.scope || null);
            if (Array.isArray(body.nodes)) {
              const propRes = componentStore.propagateToNodes(component, body.nodes);
              sendJson(res, 200, { ok: true, componentId: component.id, version: component.version, ...propRes });
              return true;
            }
            if (typeof mutateActiveContentSidecar === 'function' || (typeof readActiveContentSidecar === 'function' && typeof writeActiveContentSidecar === 'function')) {
              const runPropagate = async (content) => {
                const propRes = componentStore.propagateToNodes(component, content?.addedNodes || []);
                if (propRes.updatedCount > 0) {
                  return { content: { ...content, addedNodes: propRes.nodes }, propRes };
                }
                return { content: null, propRes };
              };
              const out = typeof mutateActiveContentSidecar === 'function'
                ? await mutateActiveContentSidecar(runPropagate)
                : await (async () => {
                  const res = await runPropagate(await readActiveContentSidecar());
                  if (res.content) await writeActiveContentSidecar(res.content);
                  return res;
                })();
              const propRes = out.propRes;
              emit('components-updated', { action: 'propagated', id: component.id, updatedCount: propRes.updatedCount, version: component.version });
              sendJson(res, 200, { ok: true, componentId: component.id, version: component.version, updatedCount: propRes.updatedCount, preservedOverrides: propRes.preservedOverrides });
              return true;
            }
            sendJson(res, 400, { ok: false, error: 'No nodes array or active content sidecar available' });
            return true;
          }
        }

        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
        return true;
      }

      // ======================================================================
      // System 10: Design System & Style Manager (`/api/design-system*`)
      // ======================================================================
      if (isDesign) {
        if (method === 'GET' && pathname === '/api/design-system') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const result = await designSystemStore.load(getScope(parsedUrl));
          sendJson(res, 200, { ok: true, designSystem: result.designSystem, audit: result.audit });
          return true;
        }

        if (method === 'PUT' && pathname === '/api/design-system') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const target = body.designSystem && typeof body.designSystem === 'object' ? body.designSystem : (() => {
            const { expectedSeq: _e, projectId: _p, ...rest } = body;
            return rest;
          })();
          const result = await designSystemStore.save(getScope(parsedUrl, body), target, { expectedSeq });
          emit('design-system-updated', { action: 'saved', seq: result.designSystem.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'PATCH' && pathname === '/api/design-system') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const expectedSeq = parseExpectedSeq(req, body);
          const { expectedSeq: _e, projectId: _p, ...patch } = body;
          const result = await designSystemStore.patch(getScope(parsedUrl, body), patch, { expectedSeq });
          emit('design-system-updated', { action: 'patched', seq: result.designSystem.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'DELETE' && pathname === '/api/design-system') {
          if (!checkAuth(verifyHumanMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody).catch((err) => {
            if (err?.statusCode === 400) throw err;
            return {};
          });
          const expectedSeq = parseExpectedSeq(req, body);
          const result = await designSystemStore.reset(getScope(parsedUrl, body), { expectedSeq });
          emit('design-system-updated', { action: 'reset', seq: result.designSystem.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/design-system/themes') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await designSystemStore.createTheme(getScope(parsedUrl, body), body);
          emit('design-system-updated', { action: 'theme-created', themeId: result.theme.id, seq: result.designSystem.seq });
          sendJson(res, 201, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/design-system/themes/export') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await designSystemStore.exportThemeToProject(getScope(parsedUrl, body), body.targetProjectId, body.themeId);
          emit('design-system-updated', { action: 'theme-exported', targetProjectId: result.targetProjectId, themeId: result.theme.id, seq: result.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (pathname.startsWith('/api/design-system/themes/')) {
          const rest = pathname.slice('/api/design-system/themes/'.length);
          const parts = rest.split('/').filter(Boolean);
          const themeId = safeDecode(parts[0] || '');
          const action = parts[1] || '';

          if (parts.length === 1 && method === 'DELETE') {
            if (!checkAuth(verifyHumanMutation, req, res)) return true;
            const result = await designSystemStore.deleteTheme(getScope(parsedUrl), themeId);
            emit('design-system-updated', { action: 'theme-deleted', themeId, seq: result.designSystem.seq });
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }
          if (action === 'activate' && method === 'POST') {
            if (!checkAuth(verifyCreatorMutation, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const result = await designSystemStore.activateTheme(getScope(parsedUrl, body), themeId);
            emit('design-system-updated', { action: 'theme-activated', themeId, seq: result.designSystem.seq });
            sendJson(res, 200, { ok: true, ...result });
            return true;
          }
          if (action === 'duplicate' && method === 'POST') {
            if (!checkAuth(verifyCreatorMutation, req, res)) return true;
            const body = await readJsonBody(req, readRequestBody);
            const result = await designSystemStore.duplicateTheme(getScope(parsedUrl, body), themeId, body);
            emit('design-system-updated', { action: 'theme-duplicated', themeId: result.theme.id, seq: result.designSystem.seq });
            sendJson(res, 201, { ok: true, ...result });
            return true;
          }
        }

        if (method === 'POST' && pathname === '/api/design-system/bind') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await designSystemStore.bindNodes(getScope(parsedUrl, body), body);
          emit('design-system-updated', { action: 'bound', boundCount: result.boundCount, seq: result.designSystem.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST' && pathname === '/api/design-system/unbind') {
          if (!checkAuth(verifyCreatorMutation, req, res)) return true;
          const body = await readJsonBody(req, readRequestBody);
          const result = await designSystemStore.unbindNode(getScope(parsedUrl, body), body.nodeId);
          emit('design-system-updated', { action: 'unbound', nodeId: body.nodeId, seq: result.designSystem.seq });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'GET' && pathname === '/api/design-system/audit') {
          if (!checkAuth(verifyCollabRead, req, res)) return true;
          const result = await designSystemStore.load(getScope(parsedUrl));
          sendJson(res, 200, { ok: true, audit: result.audit });
          return true;
        }

        sendJson(res, 405, { ok: false, error: `Method ${method} not allowed on ${pathname}` });
        return true;
      }

      return false;
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const resp = { ok: false, error: String(err?.message || 'Library route error').normalize('NFC') };
      if (Number.isInteger(err?.currentSeq)) resp.currentSeq = err.currentSeq;
      if (Array.isArray(err?.refs)) resp.refs = err.refs;
      sendJson(res, status, resp);
      return true;
    }
  };
}

export default createLibraryRoutes;

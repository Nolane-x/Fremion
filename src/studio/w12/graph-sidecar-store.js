/**
 * Fremion Studio — Wave 13 Procedural Graph Sidecar Store (`W13-M8` / `ADR-074`)
 *
 * Persists `<stem>.graph.json` (`schema: 'fremion.graph/v1'`) strictly beside
 * the active scene file using atomic temp+rename writes, `withSuppressedSidecarWrite`,
 * symlink/hardlink rejection, and optimistic concurrency (`seq`).
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { parseSafeJson } from './project-store.js';
import {
  ILLEGAL_SEGMENT_CHARS_RE,
  WINDOWS_RESERVED_BASENAME_RE,
  normalizePathKey as normalizeKey,
  isUnderDir,
  assertNoSymlinkOrHardlink as _assertNoSymlinkOrHardlink,
  resolveAuthorizedSceneDir,
} from './path-guard.js';
import {
  GRAPH_SCHEMA,
  MAX_GRAPH_BYTES,
  createDefaultGraphSidecar,
  cloneGraphSidecar,
  validateGraphSidecar,
  mergeGraphPatch,
} from './sidecars/graph-sidecar.js';

export { GRAPH_SCHEMA };

const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json', 'sequence.json']);
const EXTRA_FORBIDDEN_SEGMENTS = Object.freeze(['sequence.json']);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function makeError(statusCode, message) {
  const err = new Error(String(message ?? 'Graph store error').normalize('NFC'));
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function canonicalEqual(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return normZero(a) === normZero(b);
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!canonicalEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i];
    if (!Object.hasOwn(b, k) || !canonicalEqual(a[k], b[k])) return false;
  }
  return true;
}

function assertNoAccessorsOrNonEnumDeep(val, label, seen = new WeakSet(), depth = 0) {
  if (depth > 64) {
    throw makeError(400, `${label} exceeds maximum nesting depth (64)`);
  }
  if (!val || typeof val !== 'object') return;
  if (seen.has(val)) {
    throw makeError(400, `Circular reference detected in ${label}`);
  }
  seen.add(val);
  try {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      throw makeError(400, `${label} must not contain Symbol keys`);
    }
    if (Array.isArray(val)) {
      for (const key of Object.getOwnPropertyNames(val)) {
        if (key === 'length') continue;
        const desc = Object.getOwnPropertyDescriptor(val, key);
        if (desc.get !== undefined || desc.set !== undefined) {
          throw makeError(400, `Accessor property "${key}" is not allowed in ${label}`);
        }
        if (!desc.enumerable) {
          throw makeError(400, `Non-enumerable key "${key}" is not allowed in ${label}`);
        }
        if (FORBIDDEN_KEYS.has(key)) {
          throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
        }
        assertNoAccessorsOrNonEnumDeep(val[key], `${label}[${key}]`, seen, depth + 1);
      }
      return;
    }
    if (!isPlainObject(val)) {
      throw makeError(400, `${label} must contain plain JSON objects only`);
    }
    for (const key of Object.getOwnPropertyNames(val)) {
      const desc = Object.getOwnPropertyDescriptor(val, key);
      if (desc.get !== undefined || desc.set !== undefined) {
        throw makeError(400, `Accessor property "${key}" is not allowed in ${label}`);
      }
      if (!desc.enumerable) {
        throw makeError(400, `Non-enumerable key "${key}" is not allowed in ${label}`);
      }
      const normKey = key.normalize('NFC');
      if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
        throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
      }
      assertNoAccessorsOrNonEnumDeep(val[key], `${label}.${key}`, seen, depth + 1);
    }
  } finally {
    seen.delete(val);
  }
}

function normId(v) {
  return typeof v === 'string' ? v.normalize('NFC').trim() : null;
}

function normStrOrRaw(v) {
  return typeof v === 'string' ? v.normalize('NFC').trim() : v;
}

function assertAgentMetadataPartialNonDestructive(oldMeta, patchMeta, label = 'metadata') {
  if (!isPlainObject(oldMeta) || !isPlainObject(patchMeta)) return;
  const oldByNfc = new Map();
  for (const k of Object.keys(oldMeta)) {
    oldByNfc.set(k.normalize('NFC'), oldMeta[k]);
  }
  const seenPatchNfc = new Set();
  for (const key of Object.keys(patchMeta)) {
    const val = patchMeta[key];
    const nk = key.normalize('NFC');
    if (seenPatchNfc.has(nk) && oldByNfc.has(nk)) {
      throw makeError(403, `Modifying "${label}.${nk}" requires human Studio authorization`);
    }
    seenPatchNfc.add(nk);
    if (val === undefined || !oldByNfc.has(nk)) continue;
    const oldVal = oldByNfc.get(nk);
    if (isPlainObject(oldVal) && isPlainObject(val)) {
      assertAgentMetadataPartialNonDestructive(oldVal, val, `${label}.${nk}`);
    } else if (!canonicalEqual(oldVal, val)) {
      throw makeError(403, `Modifying "${label}.${nk}" requires human Studio authorization`);
    }
  }
}

function assertAgentGraphPreMerge(current, patchPayload) {
  if (Object.hasOwn(patchPayload, 'enabled') && patchPayload.enabled !== undefined && patchPayload.enabled !== current.enabled) {
    throw makeError(403, 'Modifying graph "enabled" requires human Studio authorization');
  }
  if (Object.hasOwn(patchPayload, 'mountToStage') && patchPayload.mountToStage !== undefined && patchPayload.mountToStage !== current.mountToStage) {
    throw makeError(403, 'Changing graph mountToStage requires human Studio authorization');
  }
  if (Object.hasOwn(patchPayload, 'nodeId') && patchPayload.nodeId !== undefined && normId(patchPayload.nodeId) !== current.nodeId) {
    throw makeError(403, 'Modifying graph "nodeId" requires human Studio authorization');
  }
  for (const field of ['opacity', 'seed', 'fps']) {
    if (Object.hasOwn(patchPayload, field) && patchPayload[field] !== undefined && !canonicalEqual(current[field], patchPayload[field])) {
      throw makeError(403, `Modifying graph "${field}" requires human Studio authorization`);
    }
  }
  if (Object.hasOwn(patchPayload, 'metadata') && patchPayload.metadata !== undefined) {
    if (Object.keys(current.metadata || {}).length > 0 && !isPlainObject(patchPayload.metadata)) {
      throw makeError(403, 'Clearing or replacing "metadata" requires human Studio authorization');
    }
    if (isPlainObject(patchPayload.metadata)) {
      assertAgentMetadataPartialNonDestructive(current.metadata, patchPayload.metadata, 'metadata');
    }
  }
  if (Object.hasOwn(patchPayload, 'nodes') && patchPayload.nodes !== undefined) {
    if (current.nodes.length > 0 && !Array.isArray(patchPayload.nodes)) {
      throw makeError(403, 'Dropping "nodes" requires human Studio authorization');
    }
    if (Array.isArray(patchPayload.nodes)) {
      const nextById = new Map();
      const dupIds = new Set();
      for (const n of patchPayload.nodes) {
        if (isPlainObject(n)) {
          const nid = normId(n.id);
          if (nid) {
            if (nextById.has(nid)) dupIds.add(nid);
            nextById.set(nid, n);
          }
        }
      }
      for (const oldNode of current.nodes) {
        if (dupIds.has(oldNode.id)) {
          throw makeError(403, `Modifying authored graph node "${oldNode.id}" (duplicate id) requires human Studio authorization`);
        }
        const nextNode = nextById.get(oldNode.id);
        if (!nextNode) {
          throw makeError(403, `Removing graph node "${oldNode.id}" requires human Studio authorization`);
        }
        if (oldNode.enabled && nextNode.enabled === false) {
          throw makeError(403, `Disabling authored graph node "${oldNode.id}" requires human Studio authorization`);
        }
        for (const k of Object.keys(nextNode)) {
          if (k === 'id' || nextNode[k] === undefined) continue;
          const rawVal = nextNode[k];
          if (k === 'op') {
            if (normId(rawVal) !== oldNode.op) {
              throw makeError(403, `Modifying authored graph node "${oldNode.id}" requires human Studio authorization`);
            }
          } else if (k === 'label') {
            if (normStrOrRaw(rawVal) !== (oldNode.label ?? '')) {
              throw makeError(403, `Modifying authored graph node "${oldNode.id}" (label) requires human Studio authorization`);
            }
          } else if (k === 'metadata') {
            if (!isPlainObject(rawVal) || (oldNode.metadata && !canonicalEqual(oldNode.metadata, rawVal))) {
              throw makeError(403, `Modifying authored graph node "${oldNode.id}" (metadata) requires human Studio authorization`);
            }
            if (!oldNode.metadata && Object.keys(rawVal).length > 0) {
              throw makeError(403, `Modifying authored graph node "${oldNode.id}" (metadata) requires human Studio authorization`);
            }
          } else if (k === 'inputs' || k === 'outputs') {
            if (!Array.isArray(rawVal) && !isPlainObject(rawVal)) {
              throw makeError(403, `Modifying authored graph node "${oldNode.id}" (${k}) requires human Studio authorization`);
            }
            if (Array.isArray(rawVal) && rawVal.length !== oldNode[k].length) {
              throw makeError(403, `Modifying authored graph node "${oldNode.id}" (${k}) requires human Studio authorization`);
            }
          } else if (!Object.hasOwn(oldNode, k) || !canonicalEqual(oldNode[k], rawVal)) {
            throw makeError(403, `Modifying authored graph node "${oldNode.id}" (${k}) requires human Studio authorization`);
          }
        }
      }
    }
  }
  if (Object.hasOwn(patchPayload, 'edges') && patchPayload.edges !== undefined) {
    if (current.edges.length > 0 && !Array.isArray(patchPayload.edges)) {
      throw makeError(403, 'Dropping "edges" requires human Studio authorization');
    }
    if (Array.isArray(patchPayload.edges)) {
      const nextById = new Map();
      const dupIds = new Set();
      for (const e of patchPayload.edges) {
        if (isPlainObject(e)) {
          const eid = normId(e.id);
          if (eid) {
            if (nextById.has(eid)) dupIds.add(eid);
            nextById.set(eid, e);
          }
        }
      }
      for (const oldEdge of current.edges) {
        if (dupIds.has(oldEdge.id)) {
          throw makeError(403, `Modifying authored graph edge "${oldEdge.id}" (duplicate id) requires human Studio authorization`);
        }
        const nextEdge = nextById.get(oldEdge.id);
        if (!nextEdge) {
          throw makeError(403, `Removing graph edge "${oldEdge.id}" requires human Studio authorization`);
        }
        for (const k of Object.keys(nextEdge)) {
          if (k === 'id' || nextEdge[k] === undefined) continue;
          const rawVal = nextEdge[k];
          if (k === 'fromNode' || k === 'fromPort' || k === 'toNode' || k === 'toPort') {
            if (normId(rawVal) !== oldEdge[k]) {
              throw makeError(403, `Modifying authored graph edge "${oldEdge.id}" (${k}) requires human Studio authorization`);
            }
          } else if (k === 'label') {
            if (normStrOrRaw(rawVal) !== (oldEdge.label ?? '')) {
              throw makeError(403, `Modifying authored graph edge "${oldEdge.id}" (label) requires human Studio authorization`);
            }
          } else if (!Object.hasOwn(oldEdge, k) || !canonicalEqual(oldEdge[k], rawVal)) {
            throw makeError(403, `Modifying authored graph edge "${oldEdge.id}" (${k}) requires human Studio authorization`);
          }
        }
      }
    }
  }
}

function assertAgentMetadataNonDestructive(oldMeta, nextMeta, label = 'metadata') {
  if (!isPlainObject(oldMeta)) return;
  for (const key of Object.keys(oldMeta)) {
    if (!Object.hasOwn(nextMeta, key)) {
      throw makeError(403, `Removing "${label}.${key}" requires human Studio authorization`);
    }
    if (isPlainObject(oldMeta[key]) && isPlainObject(nextMeta[key])) {
      assertAgentMetadataNonDestructive(oldMeta[key], nextMeta[key], `${label}.${key}`);
    } else if (!canonicalEqual(oldMeta[key], nextMeta[key])) {
      throw makeError(403, `Modifying "${label}.${key}" requires human Studio authorization`);
    }
  }
}

function assertAgentGraphNonDestructive(current, merged) {
  if (current.enabled !== merged.enabled) {
    throw makeError(403, 'Modifying graph "enabled" requires human Studio authorization');
  }
  if (current.mountToStage !== merged.mountToStage) {
    throw makeError(403, 'Changing graph mountToStage requires human Studio authorization');
  }
  for (const field of ['nodeId', 'opacity', 'seed', 'fps']) {
    if (!canonicalEqual(current[field], merged[field])) {
      throw makeError(403, `Modifying graph "${field}" requires human Studio authorization`);
    }
  }
  assertAgentMetadataNonDestructive(current.metadata, merged.metadata, 'metadata');

  const nextNodesById = new Map(merged.nodes.map((n) => [n.id, n]));
  for (const oldNode of current.nodes) {
    const nextNode = nextNodesById.get(oldNode.id);
    if (!nextNode) {
      throw makeError(403, `Removing graph node "${oldNode.id}" requires human Studio authorization`);
    }
    if (oldNode.enabled && nextNode.enabled === false) {
      throw makeError(403, `Disabling authored graph node "${oldNode.id}" requires human Studio authorization`);
    }
    if (!canonicalEqual(oldNode, nextNode)) {
      throw makeError(403, `Modifying authored graph node "${oldNode.id}" requires human Studio authorization`);
    }
  }

  const nextEdgesById = new Map(merged.edges.map((e) => [e.id, e]));
  for (const oldEdge of current.edges) {
    const nextEdge = nextEdgesById.get(oldEdge.id);
    if (!nextEdge) {
      throw makeError(403, `Removing graph edge "${oldEdge.id}" requires human Studio authorization`);
    }
    if (!canonicalEqual(oldEdge, nextEdge)) {
      throw makeError(403, `Modifying authored graph edge "${oldEdge.id}" requires human Studio authorization`);
    }
  }
}

function assertNoSymlinkOrHardlink(absPath, stopDir = null) {
  return _assertNoSymlinkOrHardlink(absPath, stopDir, 'graph sidecar path');
}

export function resolveGraphSidecarPath(scenePath, customRootOrRoots = null) {
  const { absScenePath, realSceneDir } = resolveAuthorizedSceneDir(scenePath, customRootOrRoots, {
    label: 'scenePath',
    extraForbiddenSegments: EXTRA_FORBIDDEN_SEGMENTS,
    requireDirExists: true,
  });
  const ext = path.extname(absScenePath);
  const stem = path.basename(absScenePath, ext);
  if (
    !stem
    || stem === '.'
    || stem === '..'
    || ILLEGAL_SEGMENT_CHARS_RE.test(stem)
    || WINDOWS_RESERVED_BASENAME_RE.test(stem)
    || FORBIDDEN_CASE_SEGMENTS.has(stem.toLowerCase())
    || stem.endsWith('.')
    || stem.endsWith(' ')
  ) {
    throw makeError(400, `Invalid scene stem "${stem}" for graph sidecar`);
  }
  const sidecarPath = path.join(realSceneDir, `${stem}.graph.json`);
  if (!isUnderDir(sidecarPath, realSceneDir)) {
    throw makeError(403, 'Resolved graph sidecar escapes scene directory');
  }
  assertNoSymlinkOrHardlink(sidecarPath, realSceneDir);
  return sidecarPath;
}

export class GraphSidecarStore {
  constructor(opts = {}) {
    this.workspaceRoot = opts.workspaceRoot ? path.resolve(opts.workspaceRoot) : null;
    this.allowedRoots = Array.isArray(opts.allowedRoots) ? opts.allowedRoots.map((r) => path.resolve(r)) : null;
    this.getAllowedRoots = typeof opts.getAllowedRoots === 'function' ? opts.getAllowedRoots : null;
    this.withSuppressedSidecarWrite = typeof opts.withSuppressedSidecarWrite === 'function' ? opts.withSuppressedSidecarWrite : null;
    this.queues = opts.queues instanceof Map ? opts.queues : new Map();
    this._tempCounter = 0;
  }

  _enqueue(key, task) {
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.queues.set(key, next);
    return next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
  }

  _resolve(scenePath) {
    if (this.getAllowedRoots) {
      const roots = this.getAllowedRoots();
      if (Array.isArray(roots) && roots.length > 0) {
        return resolveGraphSidecarPath(scenePath, roots);
      }
    }
    if (this.allowedRoots && this.allowedRoots.length > 0) {
      return resolveGraphSidecarPath(scenePath, this.allowedRoots);
    }
    return resolveGraphSidecarPath(scenePath, this.workspaceRoot);
  }

  async _readUnlocked(sidecarPath) {
    assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
    let raw;
    try {
      const stat = await fs.lstat(sidecarPath);
      if (stat.isSymbolicLink()) throw makeError(403, 'Graph sidecar must not be a symlink');
      if (!stat.isFile()) throw makeError(400, 'Graph sidecar must be a regular file');
      if (stat.nlink > 1) throw makeError(403, 'Graph sidecar must not be a hardlink');
      if (stat.size > MAX_GRAPH_BYTES) throw makeError(413, 'Graph sidecar exceeds maximum size');
      raw = await fs.readFile(sidecarPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return createDefaultGraphSidecar(0);
      throw err;
    }
    const parsed = parseSafeJson(raw, 'graph sidecar');
    return validateGraphSidecar(parsed);
  }

  async _writeAtomic(sidecarPath, data) {
    const runWrite = async () => {
      assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
      const dir = path.dirname(sidecarPath);
      const base = path.basename(sidecarPath);
      this._tempCounter += 1;
      const tmpPath = path.join(dir, `.${base}.${process.pid}.${this._tempCounter}.tmp`);
      const json = `${JSON.stringify(data, null, 2)}\n`;
      if (Buffer.byteLength(json, 'utf8') > MAX_GRAPH_BYTES) {
        throw makeError(413, 'Serialized graph sidecar exceeds maximum size');
      }
      let fh = null;
      let created = false;
      try {
        fh = await fs.open(tmpPath, 'wx', 0o600);
        created = true;
        await fh.writeFile(json, 'utf8');
        await fh.sync();
        await fh.close();
        fh = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          assertNoSymlinkOrHardlink(sidecarPath, dir);
          try {
            await fs.rename(tmpPath, sidecarPath);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && attempt < 5) {
              await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
              continue;
            }
            throw err;
          }
        }
        if (lastErr) throw lastErr;
      } catch (err) {
        if (fh) {
          await fh.close().catch(() => {});
          fh = null;
        }
        if (created) {
          await fs.unlink(tmpPath).catch(() => {});
        }
        throw err;
      }
    };
    if (this.withSuppressedSidecarWrite) {
      await this.withSuppressedSidecarWrite(sidecarPath, runWrite);
    } else {
      await runWrite();
    }
  }

  _checkSeq(current, expectedSeq, mismatchStatus = 409) {
    if (expectedSeq !== undefined && expectedSeq !== null && current.seq !== expectedSeq) {
      const err = makeError(
        mismatchStatus,
        `Graph conflict: expected seq ${expectedSeq}, current seq is ${current.seq}`,
      );
      err.currentSeq = current.seq;
      throw err;
    }
  }

  async _mutate(scenePath, expectedSeq, mismatchStatus, mutator) {
    const sidecarPath = this._resolve(scenePath);
    const key = `graph:${normalizeKey(sidecarPath)}`;
    return this._enqueue(key, async () => {
      const current = await this._readUnlocked(sidecarPath);
      this._checkSeq(current, expectedSeq, mismatchStatus);
      const outcome = await mutator(current);
      const next = cloneGraphSidecar(outcome.doc);
      next.seq = current.seq + 1;
      await this._writeAtomic(sidecarPath, next);
      return { sidecarPath, graph: next };
    });
  }

  async load(scenePath) {
    const sidecarPath = this._resolve(scenePath);
    const data = await this._readUnlocked(sidecarPath);
    return { sidecarPath, graph: cloneGraphSidecar(data) };
  }

  async save(scenePath, payload, { expectedSeq, mismatchStatus = 409 } = {}) {
    if (!isPlainObject(payload)) {
      throw makeError(400, 'Graph save payload must be a plain JSON object');
    }
    assertNoAccessorsOrNonEnumDeep(payload, 'graph save payload');
    if (payload.schema !== GRAPH_SCHEMA) {
      throw makeError(400, `Graph save payload must explicitly specify schema "${GRAPH_SCHEMA}"`);
    }
    const validated = validateGraphSidecar(payload);
    return this._mutate(scenePath, expectedSeq, mismatchStatus, (current) => ({
      doc: { ...validated, seq: current.seq },
    }));
  }

  async patch(scenePath, patchPayload, { expectedSeq, mismatchStatus = 409, actorType = 'human' } = {}) {
    if (!isPlainObject(patchPayload)) {
      throw makeError(400, 'Graph patch payload must be a plain JSON object');
    }
    assertNoAccessorsOrNonEnumDeep(patchPayload, 'graph patch');
    return this._mutate(scenePath, expectedSeq, mismatchStatus, (current) => {
      if (actorType === 'agent') {
        assertAgentGraphPreMerge(current, patchPayload);
      }
      const merged = mergeGraphPatch(current, patchPayload);
      if (actorType === 'agent') {
        assertAgentGraphNonDestructive(current, merged);
      }
      return { doc: merged };
    });
  }

  async reset(scenePath, { expectedSeq, mismatchStatus = 409 } = {}) {
    return this._mutate(scenePath, expectedSeq, mismatchStatus, (current) => ({
      doc: createDefaultGraphSidecar(current.seq),
    }));
  }
}

export default {
  GRAPH_SCHEMA,
  resolveGraphSidecarPath,
  GraphSidecarStore,
};

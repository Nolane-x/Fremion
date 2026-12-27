/**
 * Fremion Studio — Wave 13 Procedural Graph Sidecar (`W13-M8` / `ADR-074`, Pillar 6B)
 *
 * Schema: `'fremion.graph/v1'` (`<stem>.graph.json`)
 * Also exports `validateFremionGraphAsset()` for `.fremion-graph.json` reusable sub-graph assets.
 *
 * 100% browser-safe pure JS ESM:
 * - ZERO `node:*` imports.
 * - ZERO `.localeCompare()`.
 * - Strict NFC normalization, plain-object validation, prototype-pollution guards.
 * - NOT re-exported from `src/index.js` (lives under `src/studio/w12/sidecars/`).
 */

import { quantizeFrame } from '../../../core/node.js';
import { PALETTE } from '../../../core/palette.js';
import {
  GRAPH_SCHEMA_VERSION,
  ProceduralGraphEngine,
  validateProceduralGraphSpec,
  validateSubGraphAsset,
} from '../../../core/procedural-graph.js';
import {
  ProceduralGraphNode,
  PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX,
  createDefaultProceduralGraphOperators,
} from '../../../primitives/procedural-graph-node.js';

export const GRAPH_SCHEMA = GRAPH_SCHEMA_VERSION;
export const MANAGED_GRAPH_NODE_ID = `${PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX}node`;
export const MAX_GRAPH_BYTES = 4_000_000;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,79}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

const TOP_KEYS = new Set([
  'schema',
  'seq',
  'enabled',
  'mountToStage',
  'nodeId',
  'id',
  'name',
  'seed',
  'fps',
  'width',
  'height',
  'x',
  'y',
  'opacity',
  'stroke',
  'fill',
  'accentColor',
  'nodes',
  'edges',
  'metadata',
]);

const EVAL_OPTS_KEYS = new Set(['validate', 'operators', 'strictOperators', 'evaluateOutputs']);
const APPLY_OPTS_KEYS = new Set(['validate', 'sceneFps', 'timeline', 'comp', 'compCtx', 'operators']);

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function compareCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function makeError(statusCode, message) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  return err;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain JSON object`);
  }
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    throw new RangeError(`${label} must not contain Symbol keys`);
  }
  const seenNfc = new Set();
  for (const key of Object.getOwnPropertyNames(raw)) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (desc.get !== undefined || desc.set !== undefined) {
      throw new TypeError(`Accessor property "${key}" is not allowed in ${label}`);
    }
    if (!desc.enumerable) {
      throw new RangeError(`Non-enumerable key "${key}" is not allowed in ${label}`);
    }
    const normKey = nfc(key);
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
      throw new RangeError(`Forbidden prototype key "${key}" in ${label}`);
    }
    if (seenNfc.has(normKey)) {
      throw new RangeError(`Duplicate NFC-normalized key "${normKey}" in ${label}`);
    }
    seenNfc.add(normKey);
    if (allowedSet && !allowedSet.has(normKey)) {
      throw new RangeError(`Unknown key "${key}" in ${label}`);
    }
  }
}

function assertSafeId(raw, label) {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string identifier`);
  }
  const id = nfc(raw).trim();
  if (!SAFE_ID_RE.test(id) || FORBIDDEN_KEYS.has(id)) {
    throw new RangeError(`Invalid identifier "${id}" in ${label}`);
  }
  return id;
}

function assertBoolean(raw, label) {
  if (typeof raw !== 'boolean') {
    throw new TypeError(`${label} must be a boolean`);
  }
  return raw;
}

function assertFiniteRange(raw, min, max, label) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new RangeError(`${label} must be a finite number, got ${raw}`);
  }
  if (raw < min || raw > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${raw}`);
  }
  return normZero(raw);
}

function assertIntRange(raw, min, max, label) {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${raw}`);
  }
  if (raw < min || raw > max) {
    throw new RangeError(`${label} must be in [${min}, ${max}], got ${raw}`);
  }
  return normZero(raw);
}

function assertColor(raw, label) {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string color`);
  }
  const s = nfc(raw).trim();
  if (!HEX_COLOR_RE.test(s)) {
    throw new RangeError(`${label} must be #RRGGBB or #RRGGBBAA`);
  }
  return s;
}

function cloneJsonDeterministic(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((item) => cloneJsonDeterministic(item));
  const out = {};
  for (const key of Object.keys(val).sort(compareCodeUnit)) {
    out[key] = cloneJsonDeterministic(val[key]);
  }
  return out;
}

function copyDefinedKeys(src) {
  const out = {};
  for (const key of Object.keys(src)) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  return out;
}

function deepMergeMetadata(base, patch, label = 'graph patch.metadata') {
  assertSafeObject(patch, null, label);
  const out = cloneJsonDeterministic(base);
  for (const key of Object.keys(patch)) {
    const val = patch[key];
    if (val === undefined) continue;
    const nk = nfc(key);
    if (isPlainObject(out[nk]) && isPlainObject(val)) {
      out[nk] = deepMergeMetadata(out[nk], val, `${label}.${nk}`);
    } else {
      out[nk] = val;
    }
  }
  return out;
}

export function createDefaultGraphSidecar(seq = 0) {
  const safeSeq = assertIntRange(seq, 0, Number.MAX_SAFE_INTEGER, 'createDefaultGraphSidecar.seq');
  return {
    schema: GRAPH_SCHEMA,
    seq: safeSeq,
    enabled: false,
    mountToStage: true,
    nodeId: MANAGED_GRAPH_NODE_ID,
    id: 'scene_graph',
    name: 'Scene Procedural Graph',
    seed: 1337,
    fps: 60,
    width: 640,
    height: 360,
    x: 0,
    y: 0,
    opacity: 1,
    stroke: PALETTE.ink,
    fill: PALETTE.bgElevated,
    accentColor: PALETTE.accentAmber,
    nodes: [],
    edges: [],
    metadata: {},
  };
}

/**
 * Validate a reusable `.fremion-graph.json` sub-graph asset strictly.
 * Delegates to `validateSubGraphAsset` in `src/core/procedural-graph.js`.
 */
export function validateFremionGraphAsset(raw, opts = {}) {
  try {
    return validateSubGraphAsset(raw, opts);
  } catch (err) {
    if (err && typeof err === 'object' && !Number.isInteger(err.statusCode)) {
      err.statusCode = 400;
    }
    throw err;
  }
}

/**
 * Strict validator for `<stem>.graph.json` (`fremion.graph/v1`).
 */
export function validateGraphSidecar(raw, opts = {}) {
  assertSafeObject(raw, TOP_KEYS, 'graph sidecar');
  if (raw.schema !== GRAPH_SCHEMA) {
    throw makeError(400, `Unsupported graph sidecar schema "${raw.schema}"; expected "${GRAPH_SCHEMA}"`);
  }
  const seq = raw.seq !== undefined ? assertIntRange(raw.seq, 0, Number.MAX_SAFE_INTEGER, 'graph.seq') : 0;
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, 'graph.enabled') : false;
  const mountToStage = raw.mountToStage !== undefined ? assertBoolean(raw.mountToStage, 'graph.mountToStage') : true;
  const nodeId = raw.nodeId !== undefined ? assertSafeId(raw.nodeId, 'graph.nodeId') : MANAGED_GRAPH_NODE_ID;
  const id = raw.id !== undefined ? assertSafeId(raw.id, 'graph.id') : 'scene_graph';
  if (raw.name !== undefined && typeof raw.name !== 'string') {
    throw new TypeError('graph.name must be a string');
  }
  const name = raw.name !== undefined ? nfc(raw.name).trim() : 'Scene Procedural Graph';
  if (!name || name.length > 120) {
    throw new RangeError('graph.name must be 1..120 characters');
  }
  const seed = raw.seed !== undefined ? assertIntRange(raw.seed, 0, 0xffffffff, 'graph.seed') : 1337;
  const fps = raw.fps !== undefined ? assertFiniteRange(raw.fps, 1, 240, 'graph.fps') : 60;
  const width = raw.width !== undefined ? assertFiniteRange(raw.width, 1, 4096, 'graph.width') : 640;
  const height = raw.height !== undefined ? assertFiniteRange(raw.height, 1, 4096, 'graph.height') : 360;
  const x = raw.x !== undefined ? assertFiniteRange(raw.x, -1e6, 1e6, 'graph.x') : 0;
  const y = raw.y !== undefined ? assertFiniteRange(raw.y, -1e6, 1e6, 'graph.y') : 0;
  const opacity = raw.opacity !== undefined ? assertFiniteRange(raw.opacity, 0, 1, 'graph.opacity') : 1;
  const stroke = raw.stroke !== undefined ? assertColor(raw.stroke, 'graph.stroke') : PALETTE.ink;
  const fill = raw.fill !== undefined ? assertColor(raw.fill, 'graph.fill') : PALETTE.bgElevated;
  const accentColor = raw.accentColor !== undefined ? assertColor(raw.accentColor, 'graph.accentColor') : PALETTE.accentAmber;

  const nodesInput = raw.nodes === undefined ? [] : raw.nodes;
  const edgesInput = raw.edges === undefined ? [] : raw.edges;
  const metadataInput = raw.metadata === undefined ? {} : raw.metadata;

  const defaultOps = opts?.operators ?? createDefaultProceduralGraphOperators({ enableCache: false });
  let validatedSpec;
  try {
    validatedSpec = validateProceduralGraphSpec(
      {
        schemaVersion: GRAPH_SCHEMA,
        id,
        name,
        seed,
        fps,
        nodes: nodesInput,
        edges: edgesInput,
        metadata: metadataInput,
      },
      {
        operators: defaultOps,
        strictOperators: opts?.strictOperators === true,
      },
    );
  } catch (err) {
    if (err && typeof err === 'object' && !Number.isInteger(err.statusCode)) {
      err.statusCode = 400;
    }
    throw err;
  }

  const cleanPort = (p, isInput) => ({
    name: p.name,
    type: p.type,
    ...(isInput && p.multiple ? { multiple: true } : (isInput && p.type === 'array' && !p.acceptsMultiple ? { multiple: false } : {})),
    ...(p.optional ? { optional: true } : {}),
    ...(isInput && Object.hasOwn(p, 'default') ? { default: p.default } : {}),
  });

  // Preserve deterministic code-unit sorted node & edge lists
  const nodes = validatedSpec.nodes
    .map((n) => cloneJsonDeterministic({
      id: n.id,
      op: n.op,
      ...(n.label ? { label: n.label } : {}),
      params: n.params,
      inputs: n.inputs.map((p) => cleanPort(p, true)),
      outputs: n.outputs.map((p) => cleanPort(p, false)),
      enabled: n.enabled,
      ...(n.metadata ? { metadata: n.metadata } : {}),
    }))
    .sort((a, b) => compareCodeUnit(a.id, b.id));

  const edges = validatedSpec.edges
    .map((e) => cloneJsonDeterministic({
      id: e.id,
      fromNode: e.fromNode,
      fromPort: e.fromPort,
      toNode: e.toNode,
      toPort: e.toPort,
      order: e.order,
      ...(e.label ? { label: e.label } : {}),
    }))
    .sort((a, b) => compareCodeUnit(a.id, b.id));

  return {
    schema: GRAPH_SCHEMA,
    seq,
    enabled,
    mountToStage,
    nodeId,
    id,
    name,
    seed,
    fps,
    width,
    height,
    x,
    y,
    opacity,
    stroke,
    fill,
    accentColor,
    nodes,
    edges,
    metadata: validatedSpec.metadata ? cloneJsonDeterministic(validatedSpec.metadata) : {},
  };
}

export function cloneGraphSidecar(doc) {
  const safe = validateGraphSidecar(doc);
  return cloneJsonDeterministic(safe);
}

/**
 * Deterministic evaluation of a `fremion.graph/v1` sidecar document at integer `frame`.
 */
export function evaluateGraphSidecarAtFrame(doc, frame = 0, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, EVAL_OPTS_KEYS, 'evaluateGraphSidecarAtFrame.opts');
  }
  const safe = opts?.validate === false ? doc : validateGraphSidecar(doc, {
    operators: opts?.operators,
    strictOperators: opts?.strictOperators,
  });
  const f = assertIntRange(frame, 0, 10_000_000, 'evaluateGraphSidecarAtFrame.frame');
  const ops = opts?.operators ?? createDefaultProceduralGraphOperators({ enableCache: false });
  const spec = {
    schemaVersion: GRAPH_SCHEMA,
    id: safe.id,
    name: safe.name,
    seed: safe.seed,
    fps: safe.fps,
    nodes: safe.nodes,
    edges: safe.edges,
    metadata: safe.metadata,
  };
  const engine = new ProceduralGraphEngine(spec, {
    operators: ops,
    seed: safe.seed,
    fps: safe.fps,
    strictOperators: opts?.strictOperators === true,
  });
  const evalOrder = Array.from(engine.getEvalOrder());
  const graphHash = engine.getGraphHash();

  let outputs = {};
  let digests = {};
  const missingOperators = [];
  if (safe.enabled && safe.nodes.length > 0) {
    for (const n of safe.nodes) {
      if (n.enabled && !engine.hasOperator(n.op) && !missingOperators.includes(n.op)) {
        missingOperators.push(n.op);
      }
    }
    missingOperators.sort(compareCodeUnit);
    if (opts?.evaluateOutputs !== false && missingOperators.length === 0) {
      const res = engine.evaluate(f, { seed: safe.seed, fps: safe.fps });
      outputs = res.outputs;
      digests = res.digests;
    }
  }

  return {
    schema: GRAPH_SCHEMA,
    enabled: safe.enabled,
    mountToStage: safe.mountToStage,
    nodeId: safe.nodeId,
    id: safe.id,
    name: safe.name,
    seed: safe.seed,
    fps: safe.fps,
    width: safe.width,
    height: safe.height,
    x: safe.x,
    y: safe.y,
    opacity: safe.opacity,
    stroke: safe.stroke,
    fill: safe.fill,
    accentColor: safe.accentColor,
    frame: f,
    graphHash,
    evalOrder,
    missingOperators,
    nodeCount: safe.nodes.length,
    edgeCount: safe.edges.length,
    outputs,
    digests,
  };
}

function removeManagedGraphNodes(stage) {
  if (!stage?.root || !Array.isArray(stage.root.children)) return;
  const toRemove = stage.root.children.filter((ch) => ch && ch._fmManagedByGraphSidecar === true);
  for (const node of toRemove) {
    if (typeof stage.root.remove === 'function') {
      stage.root.remove(node);
    } else {
      const idx = stage.root.children.indexOf(node);
      if (idx !== -1) stage.root.children.splice(idx, 1);
      if (node.parent === stage.root) node.parent = null;
    }
  }
}

/**
 * Safely apply a validated `fremion.graph/v1` sidecar descriptor onto `stage._graphState`.
 * When `enabled && mountToStage !== false && nodes.length > 0`, mounts/updates a managed
 * `ProceduralGraphNode` tagged `_fmManagedByGraphSidecar = true` without ever mutating
 * or removing scene-authored nodes.
 */
export function applyGraphSidecar(stage, doc, frame = 0, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, APPLY_OPTS_KEYS, 'applyGraphSidecar.opts');
    if (opts.validate !== undefined && typeof opts.validate !== 'boolean') {
      throw new TypeError('applyGraphSidecar.opts.validate must be a boolean');
    }
  }
  const safe = opts?.validate === false ? doc : validateGraphSidecar(doc, { operators: opts?.operators });
  const graphFrame = Number.isFinite(opts?.sceneFps) && opts.sceneFps > 0 && opts.sceneFps !== safe.fps
    ? Math.max(0, quantizeFrame((frame / opts.sceneFps) * safe.fps, safe.fps))
    : frame;
  const canMountStage = Boolean(stage && typeof stage === 'object' && stage.root && Array.isArray(stage.root.children));
  const shouldMount = safe.enabled && safe.mountToStage !== false && safe.nodes.length > 0;
  const shouldEvalStandalone = safe.enabled && safe.nodes.length > 0 && !(canMountStage && shouldMount);
  const state = evaluateGraphSidecarAtFrame(safe, graphFrame, {
    validate: false,
    operators: opts?.operators,
    evaluateOutputs: shouldEvalStandalone,
  });

  if (stage && typeof stage === 'object') {
    stage._graphState = state;
    if (stage.root && Array.isArray(stage.root.children)) {
      const existingManaged = stage.root.children.find(
        (ch) => ch && ch._fmManagedByGraphSidecar === true && ch.id === safe.nodeId,
      );
      if (!shouldMount) {
        removeManagedGraphNodes(stage);
      } else {
        // Remove stale managed nodes with different ids
        for (const ch of stage.root.children.slice()) {
          if (ch && ch._fmManagedByGraphSidecar === true && ch !== existingManaged) {
            if (typeof stage.root.remove === 'function') stage.root.remove(ch);
            else {
              const idx = stage.root.children.indexOf(ch);
              if (idx !== -1) stage.root.children.splice(idx, 1);
            }
          }
        }
        const graphSpec = {
          schemaVersion: GRAPH_SCHEMA,
          id: safe.id,
          name: safe.name,
          seed: safe.seed,
          fps: safe.fps,
          nodes: safe.nodes,
          edges: safe.edges,
          metadata: safe.metadata,
        };
        let node = existingManaged;
        if (!node) {
          node = new ProceduralGraphNode({
            id: safe.nodeId,
            name: safe.name,
            graph: graphSpec,
            ...(opts?.operators ? { operators: opts.operators } : {}),
            width: safe.width,
            height: safe.height,
            seed: safe.seed,
            fps: safe.fps,
            x: safe.x,
            y: safe.y,
            opacity: safe.opacity,
            stroke: safe.stroke,
            fill: safe.fill,
            accentColor: safe.accentColor,
          });
          node._fmManagedByGraphSidecar = true;
          if (typeof stage.root.add === 'function') {
            stage.root.add(node);
          } else {
            stage.root.children.push(node);
            node.parent = stage.root;
          }
        } else {
          node.name = safe.name;
          node.width = safe.width;
          node.height = safe.height;
          node.seed = safe.seed;
          node.fps = safe.fps;
          node.x = safe.x;
          node.y = safe.y;
          node.opacity = safe.opacity;
          node.stroke = safe.stroke;
          node.fill = safe.fill;
          node.accentColor = safe.accentColor;
          if (node.getGraphHash() !== state.graphHash) {
            node.setGraph(graphSpec);
          } else {
            node.invalidateBounds?.();
          }
        }
        const opsReady = safe.nodes.every((n) => !n.enabled || node._engine.hasOperator(n.op));
        if (opsReady) {
          const ev = node.evaluateAtFrame(state.frame);
          state.outputs = ev.outputs;
          state.digests = ev.digests;
        }
      }
    }
  }
  return state;
}

/**
 * Deep-merge a partial patch onto a `fremion.graph/v1` sidecar document.
 * `undefined` properties preserve existing values cleanly; result is strictly re-validated.
 */
export function mergeGraphPatch(currentDoc, patch) {
  const base = currentDoc ? cloneGraphSidecar(currentDoc) : createDefaultGraphSidecar(0);
  assertSafeObject(patch, TOP_KEYS, 'graph patch');
  if (patch.schema !== undefined && patch.schema !== GRAPH_SCHEMA) {
    throw makeError(400, `Unsupported graph sidecar schema "${patch.schema}"`);
  }
  const definedPatch = copyDefinedKeys(patch);
  const merged = {
    ...base,
    ...definedPatch,
    schema: GRAPH_SCHEMA,
    seq: patch.seq !== undefined ? patch.seq : base.seq + 1,
    metadata: patch.metadata !== undefined
      ? deepMergeMetadata(base.metadata, patch.metadata)
      : base.metadata,
  };
  return validateGraphSidecar(merged);
}

export default {
  GRAPH_SCHEMA,
  MANAGED_GRAPH_NODE_ID,
  MAX_GRAPH_BYTES,
  createDefaultGraphSidecar,
  validateFremionGraphAsset,
  validateGraphSidecar,
  cloneGraphSidecar,
  evaluateGraphSidecarAtFrame,
  applyGraphSidecar,
  mergeGraphPatch,
};

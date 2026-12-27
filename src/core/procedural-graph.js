/**
 * Fremion — Strictly Acyclic Procedural DAG Engine (`W13-M7` / `ADR-073`, Pillar 6A)
 *
 * Constitutional invariants:
 * - 100% browser-safe pure JS ESM (`Node >= 22`), zero `node:*` imports.
 * - STRICTLY ACYCLIC core module (Risk R3 / ADR-067 §2.4): ZERO static imports
 *   from `src/primitives/*`, `src/sim/*`, `src/render/*`, or `src/studio/*`.
 *   All higher-layer operators are supplied via injected operator registries.
 * - Deterministic integer-frame evaluation, code-unit tie-breaking (zero `localeCompare`),
 *   64-bit FNV-1a content-addressed memoization, strict plain-object / prototype-pollution
 *   validation, and `.normalize('NFC')` on all user-facing strings.
 */

import { deriveSeed } from './prng.js';

export const GRAPH_PORT_TYPES = Object.freeze([
  'number',
  'boolean',
  'string',
  'vec2',
  'vec3',
  'color',
  'array',
  'geometry',
  'field',
  'particles',
  'mesh',
  'any',
]);

export const GRAPH_SCHEMA_VERSION = 'fremion.graph/v1';

export const GRAPH_LIMITS = Object.freeze({
  maxNodes: 256,
  maxEdges: 1024,
  maxPortsPerNode: 32,
  maxMemoEntries: 2048,
  maxDepth: 128,
});

const PORT_TYPE_SET = new Set(GRAPH_PORT_TYPES);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const GRAPH_SPEC_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'label',
  'seed',
  'fps',
  'nodes',
  'edges',
  'metadata',
]);
const NODE_SPEC_KEYS = new Set([
  'id',
  'op',
  'label',
  'params',
  'inputs',
  'outputs',
  'enabled',
  'metadata',
]);
const EDGE_SPEC_KEYS = new Set([
  'id',
  'fromNode',
  'fromPort',
  'toNode',
  'toPort',
  'order',
  'label',
]);
const PORT_DESC_KEYS = new Set(['name', 'type', 'multiple', 'optional', 'required', 'default']);
const OP_DEF_KEYS = new Set(['inputs', 'outputs', 'eval', 'cacheKey', 'stateful', 'frameDependent', 'label']);
const SUBGRAPH_ASSET_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'label',
  'seed',
  'fps',
  'inputs',
  'outputs',
  'nodes',
  'edges',
  'metadata',
]);
const SUBGRAPH_INPUT_KEYS = new Set([
  'name',
  'type',
  'targetNode',
  'targetPort',
  'multiple',
  'optional',
  'default',
]);
const SUBGRAPH_OUTPUT_KEYS = new Set(['name', 'type', 'sourceNode', 'sourcePort']);
const EVAL_OPTS_KEYS = new Set(['seed', 'fps', 'context', 'bypassCache']);
const VALIDATE_OPTS_KEYS = new Set(['operators', 'strictOperators']);
const SUBGRAPH_VALIDATE_OPTS_KEYS = new Set(['operators', 'strictOperators', 'depth', 'activeAssetIds']);
const SUBGRAPH_INSTANTIATE_OPTS_KEYS = new Set([
  'instanceId',
  'depth',
  'activeAssetIds',
  'paramOverrides',
  'operators',
  'strictOperators',
]);

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const VALIDATED_GRAPH_SYM = Symbol('fremion.proceduralGraph.validated');
const VALIDATED_OP_SYM = Symbol('fremion.proceduralGraph.validatedOp');

function compareCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function nfc(val) {
  return val.normalize('NFC');
}

function assertNfcString(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  return val.normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeObject(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain object`);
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

function assertSeedUint32(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || !Number.isInteger(val) || val < 0 || val > 0xffffffff) {
    throw new RangeError(`${label} must be an integer in [0, 4294967295], got ${val}`);
  }
  return normZero(val);
}

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype);
const TA_BUFFER_GET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer').get;
const TA_BYTE_OFFSET_GET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset').get;
const TA_BYTE_LENGTH_GET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength').get;
const TA_TO_STRING_TAG_GET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get;
const DV_BUFFER_GET = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer').get;
const DV_BYTE_OFFSET_GET = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset').get;
const DV_BYTE_LENGTH_GET = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength').get;
const AB_SLICE = ArrayBuffer.prototype.slice;
const MAP_ENTRIES = Map.prototype.entries;
const SET_VALUES = Set.prototype.values;
const DATE_GET_TIME = Date.prototype.getTime;
const REGEXP_SOURCE_GET = Object.getOwnPropertyDescriptor(RegExp.prototype, 'source').get;
const REGEXP_FLAGS_GET = Object.getOwnPropertyDescriptor(RegExp.prototype, 'flags').get;
const TYPED_ARRAY_CTORS = Object.freeze({
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
  ...(typeof Float16Array === 'function' ? { Float16Array } : {}),
});

function getIntrinsicTypedArrayInfo(val) {
  const proto = Object.getPrototypeOf(val);
  if (proto === DataView.prototype) {
    return {
      isDataView: true,
      tag: 'DataView',
      ctor: DataView,
      buffer: DV_BUFFER_GET.call(val),
      byteOffset: DV_BYTE_OFFSET_GET.call(val),
      byteLength: DV_BYTE_LENGTH_GET.call(val),
    };
  }
  const tag = TA_TO_STRING_TAG_GET.call(val);
  const ctor = tag && Object.hasOwn(TYPED_ARRAY_CTORS, tag) ? TYPED_ARRAY_CTORS[tag] : null;
  if (!ctor || proto !== ctor.prototype) {
    throw new TypeError(`Unsupported TypedArray or view subclass "${String(tag)}" in procedural graph value`);
  }
  return {
    isDataView: false,
    tag,
    ctor,
    buffer: TA_BUFFER_GET.call(val),
    byteOffset: TA_BYTE_OFFSET_GET.call(val),
    byteLength: TA_BYTE_LENGTH_GET.call(val),
  };
}

function assertNonEmptyId(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  const normalized = nfc(val).trim();
  if (!normalized) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  if (val.includes('\u0000') || normalized.includes('\u0000')) {
    throw new RangeError(`${label} must not contain NUL (\\u0000) characters`);
  }
  if (FORBIDDEN_KEYS.has(val) || FORBIDDEN_KEYS.has(normalized)) {
    throw new RangeError(`Forbidden prototype key "${val}" in ${label}`);
  }
  return normalized;
}

function assertPortType(type, label) {
  if (typeof type !== 'string') {
    throw new TypeError(`${label} must be a string port type`);
  }
  const norm = nfc(type).trim();
  if (!PORT_TYPE_SET.has(norm)) {
    throw new RangeError(
      `Unknown port type "${type}" in ${label}; expected one of: ${GRAPH_PORT_TYPES.join(', ')}`,
    );
  }
  return norm;
}

function assertFiniteNumber(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertValueMatchesPortType(val, portType, label) {
  if (portType === 'any') return;
  switch (portType) {
    case 'number':
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new TypeError(`${label} expected finite number for port type "number"`);
      }
      return;
    case 'boolean':
      if (typeof val !== 'boolean') {
        throw new TypeError(`${label} expected boolean for port type "boolean"`);
      }
      return;
    case 'string':
      if (typeof val !== 'string') {
        throw new TypeError(`${label} expected string for port type "string"`);
      }
      return;
    case 'color':
      if (typeof val !== 'string' || !val.trim()) {
        throw new TypeError(`${label} expected non-empty string for port type "color"`);
      }
      return;
    case 'vec2': {
      const okObj = isPlainObject(val) && Number.isFinite(val.x) && Number.isFinite(val.y);
      const okArr = (Array.isArray(val) || ArrayBuffer.isView(val))
        && val.length === 2
        && Number.isFinite(val[0])
        && Number.isFinite(val[1]);
      if (!okObj && !okArr) {
        throw new TypeError(`${label} expected { x, y } or length-2 numeric array for port type "vec2"`);
      }
      return;
    }
    case 'vec3': {
      const okObj = isPlainObject(val) && Number.isFinite(val.x) && Number.isFinite(val.y) && Number.isFinite(val.z);
      const okArr = (Array.isArray(val) || ArrayBuffer.isView(val))
        && val.length === 3
        && Number.isFinite(val[0])
        && Number.isFinite(val[1])
        && Number.isFinite(val[2]);
      if (!okObj && !okArr) {
        throw new TypeError(`${label} expected { x, y, z } or length-3 numeric array for port type "vec3"`);
      }
      return;
    }
    case 'array':
      if (!Array.isArray(val) && !ArrayBuffer.isView(val)) {
        throw new TypeError(`${label} expected Array or TypedArray for port type "array"`);
      }
      return;
    case 'geometry':
    case 'field':
    case 'particles':
    case 'mesh':
      if (val === null || typeof val !== 'object') {
        throw new TypeError(`${label} expected object value for port type "${portType}"`);
      }
      return;
    default:
      throw new RangeError(`Unknown port type "${portType}" in ${label}`);
  }
}

function deepMergeJson(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return patch;
  }
  const out = {};
  for (const k of Object.keys(base)) {
    Object.defineProperty(out, k, {
      value: base[k],
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  for (const k of Object.keys(patch)) {
    const pv = patch[k];
    const nextVal = (Object.hasOwn(out, k) && isPlainObject(out[k]) && isPlainObject(pv))
      ? deepMergeJson(out[k], pv)
      : pv;
    Object.defineProperty(out, k, {
      value: nextVal,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return out;
}

function sanitizeJsonDataValue(val, label, depth = 0, seen = new Set()) {
  if (depth > GRAPH_LIMITS.maxDepth) {
    throw new RangeError(`${label} exceeds max depth (${GRAPH_LIMITS.maxDepth})`);
  }
  if (val === null) {
    return null;
  }
  if (val === undefined) {
    throw new TypeError(`${label} must not contain undefined values (not JSON-safe)`);
  }
  const t = typeof val;
  if (t === 'boolean') return val;
  if (t === 'number') {
    return assertFiniteNumber(val, label);
  }
  if (t === 'string') return nfc(val);
  if (t === 'function' || t === 'symbol' || t === 'bigint') {
    throw new TypeError(`${label} must not contain ${t} values`);
  }
  if (Array.isArray(val)) {
    if (Object.getPrototypeOf(val) !== Array.prototype) {
      throw new TypeError(`${label} must use plain Array instances`);
    }
    if (seen.has(val)) {
      throw new RangeError(`${label} contains a circular array reference`);
    }
    seen.add(val);
    const out = new Array(val.length);
    for (let i = 0; i < val.length; i++) {
      if (!Object.hasOwn(val, i)) {
        throw new RangeError(`${label} must not contain sparse array holes (index ${i})`);
      }
      out[i] = sanitizeJsonDataValue(val[i], `${label}[${i}]`, depth + 1, seen);
    }
    seen.delete(val);
    return out;
  }
  if (!isPlainObject(val)) {
    throw new TypeError(`${label} must contain only plain JSON-safe objects and primitives`);
  }
  if (seen.has(val)) {
    throw new RangeError(`${label} contains a circular object reference`);
  }
  assertSafeObject(val, null, label);
  seen.add(val);
  const out = {};
  const entries = Object.keys(val)
    .map((rawKey) => ({ rawKey, normKey: nfc(rawKey) }))
    .sort((a, b) => compareCodeUnit(a.normKey, b.normKey));
  for (let i = 0; i < entries.length; i++) {
    const { rawKey, normKey } = entries[i];
    const desc = Object.getOwnPropertyDescriptor(val, rawKey);
    Object.defineProperty(out, normKey, {
      value: sanitizeJsonDataValue(desc.value, `${label}.${normKey}`, depth + 1, seen),
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  seen.delete(val);
  return out;
}

function freezeDeepJson(val) {
  if (val === null || typeof val !== 'object') return val;
  if (Object.isFrozen(val)) return val;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      freezeDeepJson(val[i]);
    }
    return Object.freeze(val);
  }
  for (const k of Object.keys(val)) {
    freezeDeepJson(val[k]);
  }
  return Object.freeze(val);
}

// ============================================================================
// 64-bit Browser-Safe FNV-1a Deterministic Content Hashing
// ============================================================================

function fnv1aByte(hash, byte) {
  return ((hash ^ BigInt(byte & 0xff)) * FNV1A_64_PRIME) & MASK_64;
}

function fnv1aUint32(hash, val) {
  const u = val >>> 0;
  let h = fnv1aByte(hash, u & 0xff);
  h = fnv1aByte(h, (u >>> 8) & 0xff);
  h = fnv1aByte(h, (u >>> 16) & 0xff);
  h = fnv1aByte(h, (u >>> 24) & 0xff);
  return h;
}

function fnv1aFloat64(hash, val, scratch) {
  const num = val === 0 ? 0 : val;
  scratch.setFloat64(0, num, true);
  let h = fnv1aUint32(hash, scratch.getUint32(0, true));
  h = fnv1aUint32(h, scratch.getUint32(4, true));
  return h;
}

function fnv1aString(hash, str) {
  const s = nfc(str);
  let h = fnv1aUint32(hash, s.length);
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    h = fnv1aByte(h, code & 0xff);
    h = fnv1aByte(h, (code >>> 8) & 0xff);
  }
  return h;
}

function cloneEvalValue(val, seen = new WeakMap(), depth = 0) {
  if (depth > GRAPH_LIMITS.maxDepth) {
    throw new RangeError(`Evaluated value exceeds max depth (${GRAPH_LIMITS.maxDepth})`);
  }
  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t === 'function' || t === 'symbol') {
    throw new TypeError(`Unsupported ${t} value in procedural graph`);
  }
  if (t !== 'object') return val;
  if (seen.has(val)) return seen.get(val);

  const proto = Object.getPrototypeOf(val);
  if (proto === Date.prototype) return new Date(DATE_GET_TIME.call(val));
  if (proto === RegExp.prototype) return new RegExp(REGEXP_SOURCE_GET.call(val), REGEXP_FLAGS_GET.call(val));
  if (proto === ArrayBuffer.prototype) return AB_SLICE.call(val, 0);
  if (ArrayBuffer.isView(val)) {
    const info = getIntrinsicTypedArrayInfo(val);
    if (Object.getPrototypeOf(info.buffer) !== ArrayBuffer.prototype) {
      throw new TypeError(`Unsupported backing buffer for ${info.tag} in procedural graph value`);
    }
    const copyBuf = AB_SLICE.call(info.buffer, info.byteOffset, info.byteOffset + info.byteLength);
    if (info.isDataView) {
      return new DataView(copyBuf);
    }
    return new info.ctor(copyBuf);
  }
  if (Array.isArray(val)) {
    if (proto !== Array.prototype) {
      throw new TypeError('Unsupported Array subclass in procedural graph value');
    }
    const out = new Array(val.length);
    seen.set(val, out);
    for (let i = 0; i < val.length; i++) {
      if (Object.hasOwn(val, i)) {
        const desc = Object.getOwnPropertyDescriptor(val, i);
        if (desc.get !== undefined || desc.set !== undefined) {
          throw new TypeError(`Accessor property at index ${i} is not allowed in procedural graph array`);
        }
        out[i] = cloneEvalValue(desc.value, seen, depth + 1);
      }
    }
    return out;
  }
  if (proto === Map.prototype) {
    const out = new Map();
    seen.set(val, out);
    for (const [k, v] of MAP_ENTRIES.call(val)) {
      out.set(cloneEvalValue(k, seen, depth + 1), cloneEvalValue(v, seen, depth + 1));
    }
    return out;
  }
  if (proto === Set.prototype) {
    const out = new Set();
    seen.set(val, out);
    for (const item of SET_VALUES.call(val)) {
      out.add(cloneEvalValue(item, seen, depth + 1));
    }
    return out;
  }
  if (isPlainObject(val)) {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      throw new RangeError('Evaluated plain object must not contain Symbol keys');
    }
    const out = proto === null ? Object.create(null) : {};
    seen.set(val, out);
    const seenNfc = new Set();
    for (const key of Object.getOwnPropertyNames(val)) {
      const desc = Object.getOwnPropertyDescriptor(val, key);
      if (desc.get !== undefined || desc.set !== undefined) {
        throw new TypeError(`Accessor property "${key}" is not allowed in procedural graph object`);
      }
      if (!desc.enumerable) {
        throw new RangeError(`Non-enumerable key "${key}" is not allowed in procedural graph object`);
      }
      const normKey = nfc(key);
      if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(normKey)) {
        throw new RangeError(`Forbidden prototype key "${key}" in procedural graph object`);
      }
      if (seenNfc.has(normKey)) {
        throw new RangeError(`Duplicate NFC-normalized key "${normKey}" in procedural graph object`);
      }
      seenNfc.add(normKey);
      Object.defineProperty(out, normKey, {
        value: cloneEvalValue(desc.value, seen, depth + 1),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return out;
  }
  throw new TypeError('Unsupported non-plain object instance in procedural graph value');
}

function freezeDeepEvalValue(val, seen = new WeakSet()) {
  if (val === null || typeof val !== 'object') return val;
  if (ArrayBuffer.isView(val) || Object.getPrototypeOf(val) === ArrayBuffer.prototype) return val;
  if (seen.has(val)) return val;
  seen.add(val);
  const proto = Object.getPrototypeOf(val);
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      if (Object.hasOwn(val, i)) freezeDeepEvalValue(val[i], seen);
    }
    return Object.freeze(val);
  }
  if (proto === Map.prototype) {
    for (const [k, v] of MAP_ENTRIES.call(val)) {
      freezeDeepEvalValue(k, seen);
      freezeDeepEvalValue(v, seen);
    }
    return Object.freeze(val);
  }
  if (proto === Set.prototype) {
    for (const item of SET_VALUES.call(val)) {
      freezeDeepEvalValue(item, seen);
    }
    return Object.freeze(val);
  }
  if (isPlainObject(val)) {
    for (const key of Object.keys(val)) {
      freezeDeepEvalValue(val[key], seen);
    }
    return Object.freeze(val);
  }
  return Object.freeze(val);
}

function hashSubValueHex(val, scratch, activeRefs, depth) {
  return hashValueInto(FNV1A_64_OFFSET, val, scratch, activeRefs, depth)
    .toString(16)
    .padStart(16, '0');
}

function hashValueInto(hash, val, scratch, activeRefs = new Map(), depth = 0) {
  if (depth > GRAPH_LIMITS.maxDepth) {
    throw new RangeError(`Value exceeds max hashing depth (${GRAPH_LIMITS.maxDepth})`);
  }
  if (val === undefined) return fnv1aByte(hash, 0x01);
  if (val === null) return fnv1aByte(hash, 0x02);
  const t = typeof val;
  if (t === 'boolean') return fnv1aByte(hash, val ? 0x04 : 0x03);
  if (t === 'number') {
    let h = fnv1aByte(hash, 0x05);
    if (Number.isNaN(val)) return fnv1aByte(h, 0xfd);
    if (!Number.isFinite(val)) return fnv1aByte(h, val > 0 ? 0xfe : 0xff);
    return fnv1aFloat64(h, val, scratch);
  }
  if (t === 'string') {
    return fnv1aString(fnv1aByte(hash, 0x06), val);
  }
  if (t === 'bigint') {
    return fnv1aString(fnv1aByte(hash, 0x07), val.toString(10));
  }
  if (t === 'symbol' || t === 'function') {
    throw new TypeError(`Cannot deterministically hash ${t} value in procedural graph`);
  }
  if (activeRefs.has(val)) {
    return fnv1aUint32(fnv1aByte(hash, 0x0a), activeRefs.get(val));
  }
  const refId = activeRefs.size;
  activeRefs.set(val, refId);
  try {
    const proto = Object.getPrototypeOf(val);
    if (ArrayBuffer.isView(val)) {
      const info = getIntrinsicTypedArrayInfo(val);
      if (Object.getPrototypeOf(info.buffer) !== ArrayBuffer.prototype) {
        throw new TypeError(`Unsupported backing buffer for ${info.tag} in procedural graph hash`);
      }
      let h = fnv1aString(fnv1aByte(hash, 0x0b), info.tag);
      h = fnv1aUint32(h, info.byteLength);
      const bytes = new Uint8Array(info.buffer, info.byteOffset, info.byteLength);
      for (let i = 0; i < bytes.length; i++) {
        h = fnv1aByte(h, bytes[i]);
      }
      return h;
    }
    if (proto === ArrayBuffer.prototype) {
      const bytes = new Uint8Array(val);
      let h = fnv1aUint32(fnv1aByte(hash, 0x0c), bytes.byteLength);
      for (let i = 0; i < bytes.length; i++) {
        h = fnv1aByte(h, bytes[i]);
      }
      return h;
    }
    if (Array.isArray(val)) {
      if (proto !== Array.prototype) {
        throw new TypeError('Unsupported Array subclass in procedural graph hash');
      }
      let h = fnv1aUint32(fnv1aByte(hash, 0x0d), val.length);
      for (let i = 0; i < val.length; i++) {
        if (Object.hasOwn(val, i)) {
          const desc = Object.getOwnPropertyDescriptor(val, i);
          if (desc.get !== undefined || desc.set !== undefined) {
            throw new TypeError(`Accessor property at index ${i} is not allowed in procedural graph array hash`);
          }
          h = hashValueInto(fnv1aByte(h, 0x01), desc.value, scratch, activeRefs, depth + 1);
        } else {
          h = fnv1aByte(h, 0x00); // Preserve sparse hole bit
        }
      }
      return h;
    }
    if (proto === Date.prototype) {
      const h = fnv1aByte(hash, 0x11);
      const ms = DATE_GET_TIME.call(val);
      if (Number.isNaN(ms)) return fnv1aByte(h, 0xfd);
      return fnv1aFloat64(h, ms, scratch);
    }
    if (proto === RegExp.prototype) {
      let h = fnv1aByte(hash, 0x12);
      h = fnv1aString(h, REGEXP_SOURCE_GET.call(val));
      return fnv1aString(h, REGEXP_FLAGS_GET.call(val));
    }
    if (proto === Map.prototype) {
      let h = fnv1aUint32(fnv1aByte(hash, 0x0e), val.size);
      const entries = [];
      for (const [k, v] of MAP_ENTRIES.call(val)) {
        const kh = hashSubValueHex(k, scratch, activeRefs, depth + 1);
        const vh = hashSubValueHex(v, scratch, activeRefs, depth + 1);
        entries.push({ kh, vh });
      }
      entries.sort((a, b) => compareCodeUnit(a.kh, b.kh) || compareCodeUnit(a.vh, b.vh));
      for (const entry of entries) {
        h = fnv1aString(h, entry.kh);
        h = fnv1aString(h, entry.vh);
      }
      return h;
    }
    if (proto === Set.prototype) {
      let h = fnv1aUint32(fnv1aByte(hash, 0x0f), val.size);
      const items = [];
      for (const item of SET_VALUES.call(val)) {
        items.push(hashSubValueHex(item, scratch, activeRefs, depth + 1));
      }
      items.sort(compareCodeUnit);
      for (const ih of items) {
        h = fnv1aString(h, ih);
      }
      return h;
    }
    if (!isPlainObject(val)) {
      throw new TypeError('Unsupported non-plain object instance in procedural graph hash');
    }
    if (Object.getOwnPropertySymbols(val).length > 0) {
      throw new RangeError('Hashed plain object must not contain Symbol keys');
    }
    const entries = [];
    const seenNfc = new Set();
    for (const rawKey of Object.getOwnPropertyNames(val)) {
      const desc = Object.getOwnPropertyDescriptor(val, rawKey);
      if (desc.get !== undefined || desc.set !== undefined) {
        throw new TypeError(`Accessor property "${rawKey}" is not allowed in procedural graph hash`);
      }
      if (!desc.enumerable) {
        throw new RangeError(`Non-enumerable key "${rawKey}" is not allowed in procedural graph hash`);
      }
      const normKey = nfc(rawKey);
      if (FORBIDDEN_KEYS.has(rawKey) || FORBIDDEN_KEYS.has(normKey)) {
        throw new RangeError(`Forbidden prototype key "${rawKey}" in procedural graph hash`);
      }
      if (seenNfc.has(normKey)) {
        throw new RangeError(`Duplicate NFC-normalized key "${normKey}" in procedural graph hash`);
      }
      seenNfc.add(normKey);
      entries.push({ normKey, value: desc.value });
    }
    entries.sort((a, b) => compareCodeUnit(a.normKey, b.normKey));
    let h = fnv1aUint32(fnv1aByte(hash, 0x10), entries.length);
    for (let i = 0; i < entries.length; i++) {
      h = fnv1aString(h, entries[i].normKey);
      h = hashValueInto(h, entries[i].value, scratch, activeRefs, depth + 1);
    }
    return h;
  } finally {
    activeRefs.delete(val);
  }
}

function hashValueHex(val) {
  const scratch = new DataView(new ArrayBuffer(8));
  const h = hashValueInto(FNV1A_64_OFFSET, val, scratch);
  return h.toString(16).padStart(16, '0');
}

// ============================================================================
// Port Compatibility & Normalization
// ============================================================================

export function isGraphTypeCompatible(fromType, toType) {
  const src = assertPortType(fromType, 'isGraphTypeCompatible.fromType');
  const dst = assertPortType(toType, 'isGraphTypeCompatible.toType');
  return src === 'any' || dst === 'any' || src === dst;
}

function normalizePortList(rawPorts, direction, label) {
  if (rawPorts === undefined || rawPorts === null) {
    return Object.freeze([]);
  }
  const ports = [];
  const seenNames = new Set();

  const pushPort = (rawName, desc, itemLabel) => {
    const name = assertNonEmptyId(rawName, `${itemLabel}.name`);
    if (seenNames.has(name)) {
      throw new RangeError(`Duplicate ${direction} port "${name}" in ${label}`);
    }
    seenNames.add(name);

    let type;
    let multiple = false;
    let optional = false;
    let hasDefault = false;
    let defaultVal;

    if (typeof desc === 'string') {
      type = assertPortType(desc, `${itemLabel}.type`);
    } else if (isPlainObject(desc)) {
      assertSafeObject(desc, PORT_DESC_KEYS, itemLabel);
      if (Object.hasOwn(desc, 'name') && assertNonEmptyId(desc.name, `${itemLabel}.name`) !== name) {
        throw new RangeError(`${itemLabel}.name ("${desc.name}") does not match port key "${name}"`);
      }
      if (!Object.hasOwn(desc, 'type')) {
        throw new RangeError(`${itemLabel} requires "type"`);
      }
      type = assertPortType(desc.type, `${itemLabel}.type`);
      if (desc.multiple !== undefined) {
        if (typeof desc.multiple !== 'boolean') {
          throw new TypeError(`${itemLabel}.multiple must be a boolean`);
        }
        if (direction === 'output' && desc.multiple === true) {
          throw new RangeError(`Output port "${name}" in ${label} cannot set multiple: true`);
        }
        multiple = desc.multiple;
      }
      if (desc.optional !== undefined && desc.required !== undefined && desc.optional === desc.required) {
        throw new RangeError(`${itemLabel} has contradictory optional (${desc.optional}) and required (${desc.required})`);
      }
      if (desc.optional !== undefined) {
        if (typeof desc.optional !== 'boolean') {
          throw new TypeError(`${itemLabel}.optional must be a boolean`);
        }
        optional = desc.optional;
      } else if (desc.required !== undefined) {
        if (typeof desc.required !== 'boolean') {
          throw new TypeError(`${itemLabel}.required must be a boolean`);
        }
        optional = !desc.required;
      }
      if (Object.hasOwn(desc, 'default') && desc.default !== undefined) {
        if (direction === 'output') {
          throw new RangeError(`Output port "${name}" in ${label} cannot specify a default value`);
        }
        hasDefault = true;
        defaultVal = freezeDeepJson(sanitizeJsonDataValue(desc.default, `${itemLabel}.default`));
        assertValueMatchesPortType(defaultVal, type, `${itemLabel}.default`);
      }
    } else {
      throw new TypeError(`${itemLabel} must be a port type string or descriptor object`);
    }

    // By contract, input ports with type "array" default to acceptsMultiple: true
    // unless the descriptor explicitly specifies multiple: false.
    const explicitlySingleArray = isPlainObject(desc) && desc.multiple === false;
    const acceptsMultiple = direction === 'input' && (multiple || (type === 'array' && !explicitlySingleArray));

    const entry = { name, type, multiple, optional, acceptsMultiple };
    if (hasDefault) {
      entry.default = defaultVal;
    }
    ports.push(Object.freeze(entry));
  };

  if (Array.isArray(rawPorts)) {
    if (rawPorts.length > GRAPH_LIMITS.maxPortsPerNode) {
      throw new RangeError(
        `${label} ${direction} port count (${rawPorts.length}) exceeds maxPortsPerNode (${GRAPH_LIMITS.maxPortsPerNode})`,
      );
    }
    for (let i = 0; i < rawPorts.length; i++) {
      const item = rawPorts[i];
      const itemLabel = `${label}.${direction}s[${i}]`;
      assertSafeObject(item, PORT_DESC_KEYS, itemLabel);
      if (!Object.hasOwn(item, 'name')) {
        throw new RangeError(`${itemLabel} requires "name"`);
      }
      if (!Object.hasOwn(item, 'type')) {
        throw new RangeError(`${itemLabel} requires "type"`);
      }
      pushPort(item.name, item, itemLabel);
    }
  } else if (isPlainObject(rawPorts)) {
    assertSafeObject(rawPorts, null, `${label}.${direction}s`);
    const keys = Object.keys(rawPorts).sort(compareCodeUnit);
    if (keys.length > GRAPH_LIMITS.maxPortsPerNode) {
      throw new RangeError(
        `${label} ${direction} port count (${keys.length}) exceeds maxPortsPerNode (${GRAPH_LIMITS.maxPortsPerNode})`,
      );
    }
    for (const k of keys) {
      pushPort(k, rawPorts[k], `${label}.${direction}s["${nfc(k)}"]`);
    }
  } else {
    throw new TypeError(`${label}.${direction}s must be an array or plain object map`);
  }

  return Object.freeze(ports);
}

function getOperatorFromRegistry(registry, opName) {
  if (!registry) return null;
  if (registry instanceof Map) {
    return registry.get(opName) ?? null;
  }
  return Object.hasOwn(registry, opName) ? registry[opName] : null;
}

function normalizeOperatorRegistry(rawOps) {
  if (rawOps === undefined || rawOps === null) return null;
  const map = new Map();
  if (rawOps instanceof Map) {
    for (const [rawName, def] of rawOps.entries()) {
      const name = assertNonEmptyId(rawName, `operators["${String(rawName)}"]`);
      if (map.has(name)) {
        throw new RangeError(`Duplicate normalized operator name "${name}" in operators registry`);
      }
      map.set(name, validateOperatorDef(name, def));
    }
    return map;
  }
  assertSafeObject(rawOps, null, 'operators');
  const keys = Object.keys(rawOps).sort(compareCodeUnit);
  for (const k of keys) {
    const name = assertNonEmptyId(k, `operators["${k}"]`);
    if (map.has(name)) {
      throw new RangeError(`Duplicate normalized operator name "${name}" in operators registry`);
    }
    map.set(name, validateOperatorDef(name, rawOps[k]));
  }
  return map;
}

function validateNodeAgainstOperator(nodeId, op, opDef, inputs, outputs, inputMap, outputMap) {
  for (let p = 0; p < inputs.length; p++) {
    const decl = inputs[p];
    const expected = opDef.inputMap.get(decl.name);
    if (!expected) {
      throw new RangeError(`Node "${nodeId}" declares unknown input port "${decl.name}" for operator "${op}"`);
    }
    if (expected.type !== 'any' && decl.type !== expected.type) {
      throw new TypeError(
        `Node "${nodeId}" input port "${decl.name}" type "${decl.type}" is incompatible with operator "${op}" type "${expected.type}"`,
      );
    }
    if (decl.multiple !== expected.multiple || decl.acceptsMultiple !== expected.acceptsMultiple) {
      throw new RangeError(
        `Node "${nodeId}" input port "${decl.name}" multiple (${decl.multiple}/${decl.acceptsMultiple}) does not match operator "${op}" (${expected.multiple}/${expected.acceptsMultiple})`,
      );
    }
    if (!expected.optional && decl.optional && !Object.hasOwn(decl, 'default')) {
      throw new RangeError(
        `Node "${nodeId}" input port "${decl.name}" cannot be optional when operator "${op}" requires it without a default`,
      );
    }
  }
  for (let p = 0; p < opDef.inputs.length; p++) {
    const expected = opDef.inputs[p];
    if (!expected.optional && !inputMap.has(expected.name)) {
      throw new RangeError(
        `Node "${nodeId}" is missing required input port "${expected.name}" for operator "${op}"`,
      );
    }
  }
  for (let p = 0; p < outputs.length; p++) {
    const decl = outputs[p];
    const expected = opDef.outputMap.get(decl.name);
    if (!expected) {
      throw new RangeError(`Node "${nodeId}" declares unknown output port "${decl.name}" for operator "${op}"`);
    }
    if (decl.type !== 'any' && expected.type !== decl.type) {
      throw new TypeError(
        `Node "${nodeId}" output port "${decl.name}" type "${decl.type}" is incompatible with operator "${op}" type "${expected.type}"`,
      );
    }
  }
  for (let p = 0; p < opDef.outputs.length; p++) {
    const expected = opDef.outputs[p];
    if (!expected.optional && !outputMap.has(expected.name)) {
      throw new RangeError(
        `Node "${nodeId}" is missing required output port "${expected.name}" for operator "${op}"`,
      );
    }
  }
}

function validateOperatorDef(name, def) {
  if (def && typeof def === 'object' && def[VALIDATED_OP_SYM] === true) {
    return def;
  }
  assertSafeObject(def, OP_DEF_KEYS, `operator "${name}"`);
  if (typeof def.eval !== 'function') {
    throw new TypeError(`Operator "${name}" requires an eval(inputs, params, ctx) function`);
  }
  if (def.cacheKey !== undefined && typeof def.cacheKey !== 'function') {
    throw new TypeError(`Operator "${name}" cacheKey must be a function`);
  }
  if (def.stateful !== undefined && typeof def.stateful !== 'boolean') {
    throw new TypeError(`Operator "${name}" stateful must be a boolean`);
  }
  if (def.frameDependent !== undefined && typeof def.frameDependent !== 'boolean') {
    throw new TypeError(`Operator "${name}" frameDependent must be a boolean`);
  }
  const inputs = normalizePortList(def.inputs, 'input', `operator "${name}"`);
  const outputs = normalizePortList(def.outputs, 'output', `operator "${name}"`);
  const inputMap = new Map(inputs.map((p) => [p.name, p]));
  const outputMap = new Map(outputs.map((p) => [p.name, p]));
  return Object.freeze({
    [VALIDATED_OP_SYM]: true,
    name,
    label: def.label !== undefined ? assertNfcString(def.label, `operator "${name}".label`) : name,
    inputs,
    outputs,
    inputMap,
    outputMap,
    eval: def.eval,
    cacheKey: def.cacheKey ?? null,
    stateful: def.stateful === true,
    frameDependent: def.frameDependent === true,
  });
}

// ============================================================================
// Graph Spec Validation & Deterministic Kahn Topological Sort
// ============================================================================

function findDeterministicCycle(blockedIds, adj) {
  const blockedSet = new Set(blockedIds);
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];
  const stackPos = new Map();

  const sortedBlocked = blockedIds.slice().sort(compareCodeUnit);
  for (const startId of sortedBlocked) {
    if ((state.get(startId) ?? 0) !== 0) continue;
    const frames = [{ id: startId, nextIdx: 0 }];
    state.set(startId, 1);
    stackPos.set(startId, stack.length);
    stack.push(startId);

    while (frames.length > 0) {
      const top = frames[frames.length - 1];
      const neighbors = (adj.get(top.id) ?? []).filter((n) => blockedSet.has(n));
      if (top.nextIdx < neighbors.length) {
        const nxt = neighbors[top.nextIdx++];
        const st = state.get(nxt) ?? 0;
        if (st === 1) {
          const cycleStart = stackPos.get(nxt);
          return stack.slice(cycleStart).concat([nxt]);
        }
        if (st === 0) {
          state.set(nxt, 1);
          stackPos.set(nxt, stack.length);
          stack.push(nxt);
          frames.push({ id: nxt, nextIdx: 0 });
        }
      } else {
        frames.pop();
        stack.pop();
        stackPos.delete(top.id);
        state.set(top.id, 2);
      }
    }
  }
  return sortedBlocked;
}

function runKahnSort(nodeIds, edges) {
  const sortedIds = nodeIds.slice().sort(compareCodeUnit);
  const inDegree = new Map();
  const adj = new Map();
  for (const id of sortedIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    inDegree.set(e.toNode, inDegree.get(e.toNode) + 1);
    adj.get(e.fromNode).push(e.toNode);
  }
  for (const list of adj.values()) {
    list.sort(compareCodeUnit);
  }

  const ready = [];
  for (const id of sortedIds) {
    if (inDegree.get(id) === 0) {
      ready.push(id);
    }
  }

  const order = [];
  while (ready.length > 0) {
    // Ready list stays sorted by code-unit order; pop smallest deterministically.
    const current = ready.shift();
    order.push(current);
    const outs = adj.get(current);
    for (let i = 0; i < outs.length; i++) {
      const target = outs[i];
      const nextDeg = inDegree.get(target) - 1;
      inDegree.set(target, nextDeg);
      if (nextDeg === 0) {
        let insertAt = ready.length;
        for (let k = 0; k < ready.length; k++) {
          if (compareCodeUnit(target, ready[k]) < 0) {
            insertAt = k;
            break;
          }
        }
        ready.splice(insertAt, 0, target);
      }
    }
  }

  if (order.length !== sortedIds.length) {
    const blocked = sortedIds.filter((id) => inDegree.get(id) > 0);
    const cyclePath = findDeterministicCycle(blocked, adj);
    const cycleOnly = Array.from(new Set(cyclePath)).sort(compareCodeUnit);
    const err = new Error(
      `Cycle detected in procedural graph: ${cyclePath.join(' -> ')} (blocked nodes: ${blocked.join(', ')})`,
    );
    err.cycleNodes = Object.freeze(cycleOnly);
    err.cyclePath = Object.freeze(cyclePath);
    throw err;
  }

  return Object.freeze(order);
}

export function validateProceduralGraphSpec(spec, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, VALIDATE_OPTS_KEYS, 'validateProceduralGraphSpec.opts');
  }
  const o = opts ?? {};
  assertSafeObject(spec, GRAPH_SPEC_KEYS, 'graphSpec');

  if (spec.schemaVersion !== undefined && spec.schemaVersion !== GRAPH_SCHEMA_VERSION) {
    throw new RangeError(
      `Unsupported graph schemaVersion "${spec.schemaVersion}"; expected "${GRAPH_SCHEMA_VERSION}"`,
    );
  }
  const id = spec.id !== undefined ? assertNonEmptyId(spec.id, 'graphSpec.id') : 'procedural-graph';
  const name = spec.name !== undefined ? assertNfcString(spec.name, 'graphSpec.name') : id;
  const label = spec.label !== undefined ? assertNfcString(spec.label, 'graphSpec.label') : name;

  const seed = spec.seed !== undefined
    ? assertSeedUint32(spec.seed, 'graphSpec.seed')
    : 1337;
  const fps = spec.fps !== undefined ? assertFiniteNumber(spec.fps, 'graphSpec.fps') : 60;
  if (fps <= 0) {
    throw new RangeError(`graphSpec.fps must be > 0, got ${fps}`);
  }

  if (!Array.isArray(spec.nodes)) {
    throw new TypeError('graphSpec.nodes must be an array');
  }
  if (spec.nodes.length > GRAPH_LIMITS.maxNodes) {
    throw new RangeError(
      `graphSpec.nodes length (${spec.nodes.length}) exceeds maxNodes (${GRAPH_LIMITS.maxNodes})`,
    );
  }

  const rawEdges = spec.edges === undefined ? [] : spec.edges;
  if (!Array.isArray(rawEdges)) {
    throw new TypeError('graphSpec.edges must be an array');
  }
  if (rawEdges.length > GRAPH_LIMITS.maxEdges) {
    throw new RangeError(
      `graphSpec.edges length (${rawEdges.length}) exceeds maxEdges (${GRAPH_LIMITS.maxEdges})`,
    );
  }

  const operators = normalizeOperatorRegistry(o.operators);
  const strictOperators = o.strictOperators === true;

  const nodeMap = new Map();
  const nodes = [];
  for (let i = 0; i < spec.nodes.length; i++) {
    const rawNode = spec.nodes[i];
    const nLabel = `graphSpec.nodes[${i}]`;
    assertSafeObject(rawNode, NODE_SPEC_KEYS, nLabel);
    if (!Object.hasOwn(rawNode, 'id')) {
      throw new RangeError(`${nLabel} requires "id"`);
    }
    if (!Object.hasOwn(rawNode, 'op')) {
      throw new RangeError(`${nLabel} requires "op"`);
    }
    const nodeId = assertNonEmptyId(rawNode.id, `${nLabel}.id`);
    if (nodeMap.has(nodeId)) {
      throw new RangeError(`Duplicate node id "${nodeId}" in graph "${id}"`);
    }
    const op = assertNonEmptyId(rawNode.op, `${nLabel}.op`);
    const opDef = getOperatorFromRegistry(operators, op);
    if (strictOperators && !opDef) {
      throw new RangeError(`Unknown operator "${op}" on node "${nodeId}"`);
    }
    const enabled = rawNode.enabled === undefined ? true : rawNode.enabled;
    if (typeof enabled !== 'boolean') {
      throw new TypeError(`${nLabel}.enabled must be a boolean`);
    }
    const params = rawNode.params === undefined
      ? Object.freeze({})
      : freezeDeepJson(sanitizeJsonDataValue(rawNode.params, `${nLabel}.params`));
    const metadata = rawNode.metadata === undefined
      ? Object.freeze({})
      : freezeDeepJson(sanitizeJsonDataValue(rawNode.metadata, `${nLabel}.metadata`));

    const inputs = rawNode.inputs !== undefined
      ? normalizePortList(rawNode.inputs, 'input', `node "${nodeId}"`)
      : (opDef ? opDef.inputs : Object.freeze([]));
    const outputs = rawNode.outputs !== undefined
      ? normalizePortList(rawNode.outputs, 'output', `node "${nodeId}"`)
      : (opDef ? opDef.outputs : Object.freeze([]));

    const inputMap = new Map(inputs.map((p) => [p.name, p]));
    const outputMap = new Map(outputs.map((p) => [p.name, p]));

    if (strictOperators && opDef) {
      validateNodeAgainstOperator(nodeId, op, opDef, inputs, outputs, inputMap, outputMap);
    }

    const node = Object.freeze({
      id: nodeId,
      op,
      label: rawNode.label !== undefined ? assertNfcString(rawNode.label, `${nLabel}.label`) : nodeId,
      enabled,
      params,
      inputs,
      outputs,
      inputMap,
      outputMap,
      metadata,
    });
    nodeMap.set(nodeId, node);
    nodes.push(node);
  }

  const edgeIds = new Set();
  const edgesByTargetPort = new Map();
  const edges = [];

  for (let i = 0; i < rawEdges.length; i++) {
    const rawEdge = rawEdges[i];
    const eLabel = `graphSpec.edges[${i}]`;
    assertSafeObject(rawEdge, EDGE_SPEC_KEYS, eLabel);
    for (const req of ['id', 'fromNode', 'fromPort', 'toNode', 'toPort']) {
      if (!Object.hasOwn(rawEdge, req)) {
        throw new RangeError(`${eLabel} requires "${req}"`);
      }
    }
    const edgeId = assertNonEmptyId(rawEdge.id, `${eLabel}.id`);
    if (edgeIds.has(edgeId)) {
      throw new RangeError(`Duplicate edge id "${edgeId}" in graph "${id}"`);
    }
    edgeIds.add(edgeId);

    const fromNodeId = assertNonEmptyId(rawEdge.fromNode, `${eLabel}.fromNode`);
    const fromPortName = assertNonEmptyId(rawEdge.fromPort, `${eLabel}.fromPort`);
    const toNodeId = assertNonEmptyId(rawEdge.toNode, `${eLabel}.toNode`);
    const toPortName = assertNonEmptyId(rawEdge.toPort, `${eLabel}.toPort`);

    if (fromNodeId === toNodeId) {
      throw new Error(`Self-loop edge "${edgeId}" is not allowed on node "${fromNodeId}"`);
    }
    const fromNode = nodeMap.get(fromNodeId);
    if (!fromNode) {
      throw new RangeError(`Edge "${edgeId}" references missing fromNode "${fromNodeId}"`);
    }
    const toNode = nodeMap.get(toNodeId);
    if (!toNode) {
      throw new RangeError(`Edge "${edgeId}" references missing toNode "${toNodeId}"`);
    }

    const srcPort = fromNode.outputMap.get(fromPortName);
    if (!srcPort) {
      throw new RangeError(
        `Edge "${edgeId}" references missing output port "${fromPortName}" on node "${fromNodeId}"`,
      );
    }
    const dstPort = toNode.inputMap.get(toPortName);
    if (!dstPort) {
      throw new RangeError(
        `Edge "${edgeId}" references missing input port "${toPortName}" on node "${toNodeId}"`,
      );
    }
    if (!isGraphTypeCompatible(srcPort.type, dstPort.type)) {
      throw new TypeError(
        `Incompatible edge "${edgeId}": ${fromNodeId}.${fromPortName} (${srcPort.type}) -> ${toNodeId}.${toPortName} (${dstPort.type})`,
      );
    }

    const order = rawEdge.order !== undefined
      ? assertFiniteNumber(rawEdge.order, `${eLabel}.order`)
      : 0;
    if (!Number.isInteger(order)) {
      throw new RangeError(`${eLabel}.order must be an integer, got ${order}`);
    }

    let nodeTargets = edgesByTargetPort.get(toNodeId);
    if (!nodeTargets) {
      nodeTargets = new Map();
      edgesByTargetPort.set(toNodeId, nodeTargets);
    }
    const existing = nodeTargets.get(toPortName) ?? [];
    if (existing.length >= 1 && !dstPort.acceptsMultiple) {
      throw new Error(
        `Multiple edges into non-array input port "${toNodeId}.${toPortName}" (${existing[0].id}, ${edgeId})`,
      );
    }
    const edge = Object.freeze({
      id: edgeId,
      fromNode: fromNodeId,
      fromPort: fromPortName,
      toNode: toNodeId,
      toPort: toPortName,
      order,
      label: rawEdge.label !== undefined ? assertNfcString(rawEdge.label, `${eLabel}.label`) : '',
    });
    existing.push(edge);
    nodeTargets.set(toPortName, existing);
    edges.push(edge);
  }

  for (const nodeTargets of edgesByTargetPort.values()) {
    for (const list of nodeTargets.values()) {
      list.sort((a, b) => (a.order - b.order) || compareCodeUnit(a.id, b.id));
    }
  }

  const evalOrder = runKahnSort(
    nodes.map((n) => n.id),
    edges,
  );

  const metadata = spec.metadata === undefined
    ? Object.freeze({})
    : freezeDeepJson(sanitizeJsonDataValue(spec.metadata, 'graphSpec.metadata'));

  const validated = {
    [VALIDATED_GRAPH_SYM]: true,
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id,
    name,
    label,
    seed,
    fps,
    nodes: Object.freeze(nodes),
    edges: Object.freeze(edges),
    nodeMap,
    edgesByTargetPort,
    evalOrder,
    metadata,
  };
  return Object.freeze(validated);
}

export function topologicalSortGraph(spec) {
  if (spec && spec[VALIDATED_GRAPH_SYM] === true) {
    return spec.evalOrder;
  }
  const validated = validateProceduralGraphSpec(spec);
  return validated.evalOrder;
}

// ============================================================================
// Reusable Sub-Graph Asset Validation & Expansion (`.fremion-graph.json`)
// ============================================================================

export function validateSubGraphAsset(asset, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, SUBGRAPH_VALIDATE_OPTS_KEYS, 'validateSubGraphAsset.opts');
  }
  const o = opts ?? {};
  const depth = o.depth === undefined ? 0 : o.depth;
  if (!Number.isInteger(depth) || depth < 0) {
    throw new RangeError(`Sub-graph depth must be a non-negative integer, got ${depth}`);
  }
  if (depth >= GRAPH_LIMITS.maxDepth) {
    throw new RangeError(`Sub-graph nesting depth (${depth}) exceeds maxDepth (${GRAPH_LIMITS.maxDepth})`);
  }

  assertSafeObject(asset, SUBGRAPH_ASSET_KEYS, 'subGraphAsset');
  if (asset.schemaVersion !== GRAPH_SCHEMA_VERSION) {
    throw new RangeError(
      `Sub-graph asset schemaVersion must be "${GRAPH_SCHEMA_VERSION}", got "${asset.schemaVersion}"`,
    );
  }
  const assetId = assertNonEmptyId(asset.id, 'subGraphAsset.id');

  if (o.activeAssetIds !== undefined && !(o.activeAssetIds instanceof Set)) {
    throw new TypeError('validateSubGraphAsset.opts.activeAssetIds must be a Set');
  }
  const activeAssetIds = o.activeAssetIds !== undefined
    ? new Set(o.activeAssetIds)
    : new Set();
  if (activeAssetIds.has(assetId)) {
    throw new Error(`Recursive sub-graph cycle detected involving asset "${assetId}"`);
  }
  activeAssetIds.add(assetId);

  const innerSpec = {
    schemaVersion: asset.schemaVersion,
    id: assetId,
    name: asset.name,
    label: asset.label,
    seed: asset.seed,
    fps: asset.fps,
    nodes: asset.nodes,
    edges: asset.edges,
    metadata: asset.metadata,
  };
  const validatedInner = validateProceduralGraphSpec(innerSpec, {
    operators: o.operators,
    strictOperators: o.strictOperators,
  });

  const rawInputs = asset.inputs === undefined ? [] : asset.inputs;
  const rawOutputs = asset.outputs === undefined ? [] : asset.outputs;
  if (!Array.isArray(rawInputs)) {
    throw new TypeError('subGraphAsset.inputs must be an array');
  }
  if (!Array.isArray(rawOutputs)) {
    throw new TypeError('subGraphAsset.outputs must be an array');
  }
  if (rawInputs.length > GRAPH_LIMITS.maxPortsPerNode) {
    throw new RangeError(`subGraphAsset.inputs exceeds maxPortsPerNode (${GRAPH_LIMITS.maxPortsPerNode})`);
  }
  if (rawOutputs.length > GRAPH_LIMITS.maxPortsPerNode) {
    throw new RangeError(`subGraphAsset.outputs exceeds maxPortsPerNode (${GRAPH_LIMITS.maxPortsPerNode})`);
  }

  const exposedInputs = [];
  const seenInputNames = new Set();
  const seenTargetPorts = new Map();
  for (let i = 0; i < rawInputs.length; i++) {
    const raw = rawInputs[i];
    const lbl = `subGraphAsset.inputs[${i}]`;
    assertSafeObject(raw, SUBGRAPH_INPUT_KEYS, lbl);
    const name = assertNonEmptyId(raw.name, `${lbl}.name`);
    if (seenInputNames.has(name)) {
      throw new RangeError(`Duplicate exposed input "${name}" in sub-graph "${assetId}"`);
    }
    seenInputNames.add(name);
    const type = assertPortType(raw.type, `${lbl}.type`);
    const targetNodeId = assertNonEmptyId(raw.targetNode, `${lbl}.targetNode`);
    const targetPortName = assertNonEmptyId(raw.targetPort, `${lbl}.targetPort`);
    const targetNode = validatedInner.nodeMap.get(targetNodeId);
    if (!targetNode) {
      throw new RangeError(`Exposed input "${name}" references missing targetNode "${targetNodeId}"`);
    }
    const targetPort = targetNode.inputMap.get(targetPortName);
    if (!targetPort) {
      throw new RangeError(
        `Exposed input "${name}" references missing input port "${targetPortName}" on node "${targetNodeId}"`,
      );
    }
    if (!isGraphTypeCompatible(type, targetPort.type)) {
      throw new TypeError(
        `Exposed input "${name}" (${type}) is incompatible with ${targetNodeId}.${targetPortName} (${targetPort.type})`,
      );
    }
    const innerNodeTargets = validatedInner.edgesByTargetPort.get(targetNodeId);
    if (!targetPort.acceptsMultiple && innerNodeTargets && innerNodeTargets.has(targetPortName)) {
      throw new Error(
        `Exposed input "${name}" targets non-array port "${targetNodeId}.${targetPortName}" which already has an internal edge`,
      );
    }
    let seenPortsForNode = seenTargetPorts.get(targetNodeId);
    if (!seenPortsForNode) {
      seenPortsForNode = new Set();
      seenTargetPorts.set(targetNodeId, seenPortsForNode);
    }
    if (seenPortsForNode.has(targetPortName) && !targetPort.acceptsMultiple) {
      throw new Error(
        `Multiple exposed inputs target non-array port "${targetNodeId}.${targetPortName}"`,
      );
    }
    if (raw.multiple !== undefined && typeof raw.multiple !== 'boolean') {
      throw new TypeError(`${lbl}.multiple must be a boolean`);
    }
    if (raw.multiple === true && !targetPort.acceptsMultiple) {
      throw new RangeError(
        `Exposed input "${name}" sets multiple: true but target port "${targetNodeId}.${targetPortName}" does not accept multiple edges`,
      );
    }
    if (raw.optional !== undefined && typeof raw.optional !== 'boolean') {
      throw new TypeError(`${lbl}.optional must be a boolean`);
    }
    seenPortsForNode.add(targetPortName);
    const entry = {
      name,
      type,
      targetNode: targetNodeId,
      targetPort: targetPortName,
      multiple: raw.multiple === true,
      optional: raw.optional === true,
    };
    if (Object.hasOwn(raw, 'default') && raw.default !== undefined) {
      const defVal = freezeDeepJson(sanitizeJsonDataValue(raw.default, `${lbl}.default`));
      assertValueMatchesPortType(defVal, type, `${lbl}.default`);
      assertValueMatchesPortType(defVal, targetPort.type, `${lbl}.default`);
      entry.default = defVal;
    }
    exposedInputs.push(Object.freeze(entry));
  }

  const exposedOutputs = [];
  const seenOutputNames = new Set();
  for (let i = 0; i < rawOutputs.length; i++) {
    const raw = rawOutputs[i];
    const lbl = `subGraphAsset.outputs[${i}]`;
    assertSafeObject(raw, SUBGRAPH_OUTPUT_KEYS, lbl);
    const name = assertNonEmptyId(raw.name, `${lbl}.name`);
    if (seenOutputNames.has(name)) {
      throw new RangeError(`Duplicate exposed output "${name}" in sub-graph "${assetId}"`);
    }
    seenOutputNames.add(name);
    const type = assertPortType(raw.type, `${lbl}.type`);
    const sourceNodeId = assertNonEmptyId(raw.sourceNode, `${lbl}.sourceNode`);
    const sourcePortName = assertNonEmptyId(raw.sourcePort, `${lbl}.sourcePort`);
    const sourceNode = validatedInner.nodeMap.get(sourceNodeId);
    if (!sourceNode) {
      throw new RangeError(`Exposed output "${name}" references missing sourceNode "${sourceNodeId}"`);
    }
    const sourcePort = sourceNode.outputMap.get(sourcePortName);
    if (!sourcePort) {
      throw new RangeError(
        `Exposed output "${name}" references missing output port "${sourcePortName}" on node "${sourceNodeId}"`,
      );
    }
    if (!isGraphTypeCompatible(sourcePort.type, type)) {
      throw new TypeError(
        `Exposed output "${name}" (${type}) is incompatible with ${sourceNodeId}.${sourcePortName} (${sourcePort.type})`,
      );
    }
    exposedOutputs.push(
      Object.freeze({
        name,
        type,
        sourceNode: sourceNodeId,
        sourcePort: sourcePortName,
      }),
    );
  }

  return Object.freeze({
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: assetId,
    name: validatedInner.name,
    label: validatedInner.label,
    seed: validatedInner.seed,
    fps: validatedInner.fps,
    inputs: Object.freeze(exposedInputs),
    outputs: Object.freeze(exposedOutputs),
    graph: validatedInner,
    depth,
    activeAssetIds: Object.freeze(Array.from(activeAssetIds).sort(compareCodeUnit)),
  });
}

export function instantiateSubGraph(asset, opts = {}) {
  if (opts !== undefined && opts !== null) {
    assertSafeObject(opts, SUBGRAPH_INSTANTIATE_OPTS_KEYS, 'instantiateSubGraph.opts');
  }
  const o = opts ?? {};
  const instanceId = assertNonEmptyId(o.instanceId, 'instantiateSubGraph.instanceId');
  if (instanceId.includes('::') || instanceId.endsWith(':')) {
    throw new RangeError(`instantiateSubGraph.instanceId must not contain "::" or end with ":", got "${instanceId}"`);
  }
  const validated = validateSubGraphAsset(asset, {
    operators: o.operators,
    strictOperators: o.strictOperators,
    depth: o.depth === undefined ? 0 : o.depth,
    activeAssetIds: o.activeAssetIds,
  });

  for (let i = 0; i < validated.graph.nodes.length; i++) {
    const innerId = validated.graph.nodes[i].id;
    if (innerId.includes('::') || innerId.startsWith(':')) {
      throw new RangeError(
        `Sub-graph inner node id must not contain "::" or start with ":" during instantiation, got "${innerId}"`,
      );
    }
  }
  for (let i = 0; i < validated.graph.edges.length; i++) {
    const innerEdgeId = validated.graph.edges[i].id;
    if (innerEdgeId.includes('::') || innerEdgeId.startsWith(':')) {
      throw new RangeError(
        `Sub-graph inner edge id must not contain "::" or start with ":" during instantiation, got "${innerEdgeId}"`,
      );
    }
  }

  const rawOverrides = o.paramOverrides === undefined ? {} : o.paramOverrides;
  assertSafeObject(rawOverrides, null, 'instantiateSubGraph.paramOverrides');
  const overrides = new Map();
  for (const rawNodeKey of Object.keys(rawOverrides)) {
    const nodeKey = assertNonEmptyId(rawNodeKey, `paramOverrides["${rawNodeKey}"]`);
    if (overrides.has(nodeKey)) {
      throw new RangeError(`Duplicate normalized paramOverrides node key "${nodeKey}"`);
    }
    if (!validated.graph.nodeMap.has(nodeKey)) {
      throw new RangeError(
        `paramOverrides references missing inner node "${nodeKey}" in sub-graph "${validated.id}"`,
      );
    }
    const patch = sanitizeJsonDataValue(rawOverrides[rawNodeKey], `paramOverrides["${nodeKey}"]`);
    if (!isPlainObject(patch)) {
      throw new TypeError(`paramOverrides["${nodeKey}"] must be a plain object`);
    }
    overrides.set(nodeKey, patch);
  }

  const prefix = `${instanceId}::`;
  const nodes = validated.graph.nodes.map((n) => {
    const patch = overrides.get(n.id);
    const mergedParams = patch
      ? freezeDeepJson(deepMergeJson(n.params, patch))
      : n.params;
    return Object.freeze({
      id: `${prefix}${n.id}`,
      op: n.op,
      label: n.label,
      enabled: n.enabled,
      params: mergedParams,
      inputs: n.inputs.map((p) => Object.freeze({
        name: p.name,
        type: p.type,
        multiple: p.multiple,
        optional: p.optional,
        ...(Object.hasOwn(p, 'default') ? { default: p.default } : {}),
      })),
      outputs: n.outputs.map((p) => Object.freeze({
        name: p.name,
        type: p.type,
        multiple: p.multiple,
        optional: p.optional,
      })),
      metadata: freezeDeepJson({ ...n.metadata, subGraphAssetId: validated.id, subGraphInstanceId: instanceId }),
    });
  });

  const edges = validated.graph.edges.map((e) =>
    Object.freeze({
      id: `${prefix}${e.id}`,
      fromNode: `${prefix}${e.fromNode}`,
      fromPort: e.fromPort,
      toNode: `${prefix}${e.toNode}`,
      toPort: e.toPort,
      order: e.order,
      label: e.label,
    }),
  );

  const inputBindings = validated.inputs.map((inp) =>
    Object.freeze({
      name: inp.name,
      type: inp.type,
      targetNode: `${prefix}${inp.targetNode}`,
      targetPort: inp.targetPort,
      multiple: inp.multiple,
      optional: inp.optional,
      ...(Object.hasOwn(inp, 'default') ? { default: inp.default } : {}),
    }),
  );

  const outputBindings = validated.outputs.map((out) =>
    Object.freeze({
      name: out.name,
      type: out.type,
      sourceNode: `${prefix}${out.sourceNode}`,
      sourcePort: out.sourcePort,
    }),
  );

  return Object.freeze({
    id: instanceId,
    assetId: validated.id,
    depth: validated.depth + 1,
    activeAssetIds: validated.activeAssetIds,
    nodes: Object.freeze(nodes),
    edges: Object.freeze(edges),
    inputBindings: Object.freeze(inputBindings),
    outputBindings: Object.freeze(outputBindings),
  });
}

// ============================================================================
// Pure Procedural Graph Engine with Content-Addressed Bounded LRU Memo Cache
// ============================================================================

export class ProceduralGraphEngine {
  constructor(spec = null, opts = {}) {
    if (opts !== undefined && opts !== null) {
      assertSafeObject(
        opts,
        new Set(['operators', 'seed', 'fps', 'maxMemoEntries', 'strictOperators']),
        'ProceduralGraphEngine.opts',
      );
    }
    const o = opts ?? {};
    const maxMemoEntries = o.maxMemoEntries === undefined ? GRAPH_LIMITS.maxMemoEntries : o.maxMemoEntries;
    if (!Number.isInteger(maxMemoEntries) || maxMemoEntries < 1 || maxMemoEntries > 65536) {
      throw new RangeError(`maxMemoEntries must be an integer in [1, 65536], got ${maxMemoEntries}`);
    }

    this._operators = new Map();
    this._maxMemoEntries = maxMemoEntries;
    this._strictOperators = o.strictOperators === true;
    this._seedOverride = o.seed !== undefined ? assertSeedUint32(o.seed, 'opts.seed') : null;
    this._fpsOverride = o.fps !== undefined ? assertFiniteNumber(o.fps, 'opts.fps') : null;
    if (this._fpsOverride !== null && this._fpsOverride <= 0) {
      throw new RangeError(`opts.fps must be > 0, got ${this._fpsOverride}`);
    }

    this._memo = new Map();
    this._keysByNode = new Map();
    this._stats = { hits: 0, misses: 0, evictions: 0 };
    this._graph = null;
    this._downstreamMap = new Map();
    this._incomingByNode = new Map();

    if (o.operators !== undefined && o.operators !== null) {
      const reg = normalizeOperatorRegistry(o.operators);
      for (const [name, def] of reg.entries()) {
        this._operators.set(name, def);
      }
    }

    if (spec !== null && spec !== undefined) {
      this.loadGraph(spec);
    }
  }

  registerOperator(name, def) {
    const cleanName = assertNonEmptyId(name, 'registerOperator.name');
    const validated = validateOperatorDef(cleanName, def);
    if (this._strictOperators && this._graph) {
      for (const node of this._graph.nodes) {
        if (node.op === cleanName) {
          validateNodeAgainstOperator(node.id, cleanName, validated, node.inputs, node.outputs, node.inputMap, node.outputMap);
        }
      }
    }
    this._operators.set(cleanName, validated);
    if (this._graph) {
      for (const node of this._graph.nodes) {
        if (node.op === cleanName) {
          this.invalidateNode(node.id);
        }
      }
    }
    return this;
  }

  hasOperator(name) {
    return typeof name === 'string' && this._operators.has(nfc(name).trim());
  }

  listOperators() {
    return Array.from(this._operators.keys()).sort(compareCodeUnit);
  }

  loadGraph(spec) {
    const validated = validateProceduralGraphSpec(spec, {
      operators: this._operators,
      strictOperators: this._strictOperators,
    });
    this._graph = validated;
    this._rebuildAdjacency();
    this.clearCache();
    return this;
  }

  _rebuildAdjacency() {
    const downstream = new Map();
    const incoming = new Map();
    for (const node of this._graph.nodes) {
      downstream.set(node.id, []);
      incoming.set(node.id, new Map());
    }
    for (const edge of this._graph.edges) {
      downstream.get(edge.fromNode).push(edge.toNode);
      const portMap = incoming.get(edge.toNode);
      const list = portMap.get(edge.toPort) ?? [];
      list.push(edge);
      portMap.set(edge.toPort, list);
    }
    for (const list of downstream.values()) {
      list.sort(compareCodeUnit);
    }
    for (const portMap of incoming.values()) {
      for (const list of portMap.values()) {
        list.sort((a, b) => (a.order - b.order) || compareCodeUnit(a.id, b.id));
      }
    }
    this._downstreamMap = downstream;
    this._incomingByNode = incoming;
  }

  getEvalOrder() {
    if (!this._graph) return Object.freeze([]);
    return this._graph.evalOrder;
  }

  clearCache() {
    this._memo.clear();
    this._keysByNode.clear();
    this._stats.hits = 0;
    this._stats.misses = 0;
    this._stats.evictions = 0;
    return this;
  }

  invalidateNode(nodeId) {
    if (!this._graph) return 0;
    const cleanId = assertNonEmptyId(nodeId, 'invalidateNode.nodeId');
    if (!this._graph.nodeMap.has(cleanId)) {
      throw new RangeError(`Cannot invalidate unknown node "${cleanId}"`);
    }
    const visited = new Set();
    const queue = [cleanId];
    let removed = 0;
    while (queue.length > 0) {
      const id = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      const keys = this._keysByNode.get(id);
      if (keys) {
        for (const k of keys) {
          if (this._memo.delete(k)) removed += 1;
        }
        this._keysByNode.delete(id);
      }
      const deps = this._downstreamMap.get(id);
      if (deps) {
        for (let i = 0; i < deps.length; i++) {
          queue.push(deps[i]);
        }
      }
    }
    return removed;
  }

  getCacheStats() {
    return Object.freeze({
      hits: this._stats.hits,
      misses: this._stats.misses,
      evictions: this._stats.evictions,
      size: this._memo.size,
      maxEntries: this._maxMemoEntries,
    });
  }

  _memoGet(key) {
    if (!this._memo.has(key)) return null;
    const entry = this._memo.get(key);
    this._memo.delete(key);
    this._memo.set(key, entry);
    this._stats.hits += 1;
    return entry;
  }

  _memoSet(nodeId, key, value) {
    if (this._memo.has(key)) {
      this._memo.delete(key);
    }
    this._memo.set(key, value);
    let nodeKeys = this._keysByNode.get(nodeId);
    if (!nodeKeys) {
      nodeKeys = new Set();
      this._keysByNode.set(nodeId, nodeKeys);
    }
    nodeKeys.add(key);

    while (this._memo.size > this._maxMemoEntries) {
      const oldestKey = this._memo.keys().next().value;
      const oldestEntry = this._memo.get(oldestKey);
      this._memo.delete(oldestKey);
      if (oldestEntry) {
        const ownerKeys = this._keysByNode.get(oldestEntry.nodeId);
        if (ownerKeys) {
          ownerKeys.delete(oldestKey);
          if (ownerKeys.size === 0) this._keysByNode.delete(oldestEntry.nodeId);
        }
      }
      this._stats.evictions += 1;
    }
  }

  evaluate(frame = 0, opts = {}) {
    if (!this._graph) {
      throw new Error('ProceduralGraphEngine has no loaded graph spec');
    }
    if (!Number.isInteger(frame) || frame < 0) {
      throw new RangeError(`ProceduralGraphEngine.evaluate frame must be a non-negative integer, got ${frame}`);
    }
    const cleanFrame = normZero(frame);
    if (opts !== undefined && opts !== null) {
      assertSafeObject(opts, EVAL_OPTS_KEYS, 'ProceduralGraphEngine.evaluate.opts');
    }
    const o = opts ?? {};
    const graph = this._graph;
    const seed = o.seed !== undefined
      ? assertSeedUint32(o.seed, 'evaluate.seed')
      : (this._seedOverride ?? graph.seed);
    const fps = o.fps !== undefined
      ? assertFiniteNumber(o.fps, 'evaluate.fps')
      : (this._fpsOverride ?? graph.fps);
    if (fps <= 0) {
      throw new RangeError(`evaluate.fps must be > 0, got ${fps}`);
    }
    const bypassCache = o.bypassCache === true;
    const hasContext = o.context !== undefined;
    const clonedContext = hasContext ? cloneEvalValue(o.context) : undefined;
    const contextDigest = hasContext ? hashValueHex(clonedContext) : undefined;
    const time = normZero(cleanFrame / fps);

    const outputsByNode = {};
    const digestsByNode = {};

    for (let idx = 0; idx < graph.evalOrder.length; idx++) {
      const nodeId = graph.evalOrder[idx];
      const node = graph.nodeMap.get(nodeId);
      const nodeSeed = deriveSeed(seed, `node:${node.id}`);
      const portIncoming = this._incomingByNode.get(node.id);

      const resolvedInputs = {};
      const upstreamDigestEntries = [];
      for (let p = 0; p < node.inputs.length; p++) {
        const port = node.inputs[p];
        const portEdges = portIncoming.get(port.name) ?? [];
        if (portEdges.length === 0) {
          if (Object.hasOwn(port, 'default')) {
            resolvedInputs[port.name] = cloneEvalValue(port.default);
            upstreamDigestEntries.push([port.name, `default:${hashValueHex(port.default)}`]);
          } else {
            if (node.enabled && !port.optional) {
              throw new Error(
                `Required input port "${node.id}.${port.name}" is unbound and has no default value`,
              );
            }
            resolvedInputs[port.name] = port.multiple ? [] : undefined;
            upstreamDigestEntries.push([port.name, 'unbound']);
          }
        } else if (port.multiple || portEdges.length > 1) {
          const vals = new Array(portEdges.length);
          const hashes = new Array(portEdges.length);
          for (let k = 0; k < portEdges.length; k++) {
            const e = portEdges[k];
            vals[k] = cloneEvalValue(outputsByNode[e.fromNode][e.fromPort]);
            hashes[k] = `${e.fromNode}.${e.fromPort}:${digestsByNode[e.fromNode][e.fromPort]}`;
          }
          resolvedInputs[port.name] = vals;
          upstreamDigestEntries.push([port.name, hashes]);
        } else {
          const e = portEdges[0];
          resolvedInputs[port.name] = cloneEvalValue(outputsByNode[e.fromNode][e.fromPort]);
          upstreamDigestEntries.push([
            port.name,
            `${e.fromNode}.${e.fromPort}:${digestsByNode[e.fromNode][e.fromPort]}`,
          ]);
        }
      }

      // Disabled-node pass-through contract: `eval()` is skipped; any output port with a
      // same-named type-compatible input port forwards that input value verbatim, otherwise emits `null`.
      if (!node.enabled) {
        const passOut = {};
        const passDigests = {};
        for (let p = 0; p < node.outputs.length; p++) {
          const outPort = node.outputs[p];
          const matchIn = node.inputMap.get(outPort.name);
          const multiplicityOk = matchIn
            && (!matchIn.multiple || outPort.type === 'array' || outPort.type === 'any');
          const val = (multiplicityOk && isGraphTypeCompatible(matchIn.type, outPort.type))
            ? resolvedInputs[matchIn.name]
            : null;
          passOut[outPort.name] = val;
          passDigests[outPort.name] = hashValueHex(val);
        }
        outputsByNode[node.id] = Object.freeze(passOut);
        digestsByNode[node.id] = Object.freeze(passDigests);
        continue;
      }

      const opDef = this._operators.get(node.op);
      if (!opDef) {
        throw new Error(`No registered operator "${node.op}" for node "${node.id}"`);
      }

      const ctx = Object.freeze({
        frame: cleanFrame,
        time,
        fps,
        seed: nodeSeed,
        graphSeed: seed,
        nodeId: node.id,
        op: node.op,
        label: node.label,
        ...(hasContext ? { context: freezeDeepEvalValue(cloneEvalValue(clonedContext)) } : {}),
      });

      const keyParts = {
        nodeId: node.id,
        op: node.op,
        params: node.params,
        upstream: upstreamDigestEntries,
        seed: nodeSeed,
        fps,
      };
      if (hasContext) {
        keyParts.context = contextDigest;
      }
      if (opDef.cacheKey) {
        keyParts.custom = opDef.cacheKey(node.params, ctx);
      } else if (opDef.frameDependent || opDef.stateful) {
        keyParts.frame = cleanFrame;
      }
      const cacheKey = hashValueHex(keyParts);

      let cached = !bypassCache ? this._memoGet(cacheKey) : null;
      if (!cached) {
        this._stats.misses += 1;
        const rawOut = opDef.eval(Object.freeze(resolvedInputs), node.params, ctx);
        const normalizedOut = {};
        const portDigests = {};

        if (node.outputs.length === 0) {
          if (rawOut !== undefined && rawOut !== null) {
            assertSafeObject(rawOut, null, `Operator "${node.op}" output on node "${node.id}"`);
          }
        } else {
          assertSafeObject(rawOut, null, `Operator "${node.op}" output on node "${node.id}"`);
          for (let p = 0; p < node.outputs.length; p++) {
            const outPort = node.outputs[p];
            if (!Object.hasOwn(rawOut, outPort.name)) {
              if (outPort.optional) {
                portDigests[outPort.name] = hashValueHex(undefined);
                continue;
              }
              throw new Error(
                `Operator "${node.op}" on node "${node.id}" did not produce declared output port "${outPort.name}"`,
              );
            }
            const outDesc = Object.getOwnPropertyDescriptor(rawOut, outPort.name);
            const val = cloneEvalValue(outDesc.value);
            if (val === undefined && outPort.optional) {
              normalizedOut[outPort.name] = undefined;
              portDigests[outPort.name] = hashValueHex(undefined);
              continue;
            }
            assertValueMatchesPortType(val, outPort.type, `Operator "${node.op}" output "${node.id}.${outPort.name}"`);
            normalizedOut[outPort.name] = val;
            portDigests[outPort.name] = hashValueHex(val);
          }
        }

        cached = Object.freeze({
          nodeId: node.id,
          outputs: Object.freeze(normalizedOut),
          digests: Object.freeze(portDigests),
        });
        if (!bypassCache) {
          this._memoSet(node.id, cacheKey, cached);
        }
      }

      const publicOut = {};
      for (const key of Object.keys(cached.outputs)) {
        publicOut[key] = cloneEvalValue(cached.outputs[key]);
      }
      outputsByNode[node.id] = Object.freeze(publicOut);
      digestsByNode[node.id] = cached.digests;
    }

    return Object.freeze({
      frame: cleanFrame,
      time,
      fps,
      seed,
      evalOrder: graph.evalOrder,
      outputs: Object.freeze(outputsByNode),
      digests: Object.freeze(digestsByNode),
      cacheStats: this.getCacheStats(),
    });
  }

  getGraphHash() {
    return hashValueHex(this.toJSON());
  }

  toJSON() {
    if (!this._graph) {
      return {
        schemaVersion: GRAPH_SCHEMA_VERSION,
        id: 'empty',
        name: 'empty',
        label: 'empty',
        seed: this._seedOverride ?? 1337,
        fps: this._fpsOverride ?? 60,
        nodes: [],
        edges: [],
        metadata: {},
      };
    }
    const g = this._graph;
    const nodes = g.nodes
      .slice()
      .sort((a, b) => compareCodeUnit(a.id, b.id))
      .map((n) => ({
        id: n.id,
        op: n.op,
        label: n.label,
        enabled: n.enabled,
        params: n.params,
        inputs: n.inputs.map((p) => ({
          name: p.name,
          type: p.type,
          ...(p.multiple ? { multiple: true } : (p.type === 'array' && !p.acceptsMultiple ? { multiple: false } : {})),
          ...(p.optional ? { optional: true } : {}),
          ...(Object.hasOwn(p, 'default') ? { default: p.default } : {}),
        })),
        outputs: n.outputs.map((p) => ({
          name: p.name,
          type: p.type,
          ...(p.optional ? { optional: true } : {}),
        })),
        metadata: n.metadata,
      }));
    const edges = g.edges
      .slice()
      .sort((a, b) => compareCodeUnit(a.id, b.id))
      .map((e) => ({
        id: e.id,
        fromNode: e.fromNode,
        fromPort: e.fromPort,
        toNode: e.toNode,
        toPort: e.toPort,
        order: e.order,
        label: e.label,
      }));
    return {
      schemaVersion: g.schemaVersion,
      id: g.id,
      name: g.name,
      label: g.label,
      seed: this._seedOverride ?? g.seed,
      fps: this._fpsOverride ?? g.fps,
      nodes,
      edges,
      metadata: g.metadata,
    };
  }
}

export function createProceduralGraph(spec = null, opts = {}) {
  return new ProceduralGraphEngine(spec, opts);
}

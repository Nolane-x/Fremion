/**
 * Rive-Inspired Deterministic MotionStateMachine — Wave 13 Milestone 3 (`W13-M3` / `ADR-069`)
 *
 * - 100% browser-safe pure JS ESM (zero platform built-ins, zero dynamic code execution,
 *   zero unseeded randomness, zero wall-clock timers, strictly NFC Unicode).
 * - Recursive-descent guard AST parser & evaluator with prototype-safe `Object.hasOwn`.
 * - 1D linear & 2D exact triangle barycentric (smooth IDW fallback) deterministic blend trees.
 * - Layered bone blending over all 11 shipped `STICK_BONE_GROUPS` (`override` & `additive`).
 * - Seek-safe pre-baked integer-frame transition tape evaluated via O(log K) binary search.
 * - Edge-triggered Foley audio cues validated via `resolveFoleyPreset` and deduped on bind.
 * - Supports both 2D `StickCharacterRig` and 3D `CharacterRig3D`.
 */

import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { deriveSeed } from '../core/prng.js';
import {
  STICK_POSE_BONE_KEYS,
  STICK_BONE_GROUPS,
  STICK_POSES,
  CHARACTER_EXPRESSIONS,
} from './stick-character-rig.js';
import { clampPose3D } from './character-rig-3d.js';
import { resolveFoleyPreset } from '../audio/foley.js';

// ============================================================================
// Frozen Constants
// ============================================================================

export const FORBIDDEN_GUARD_IDENTIFIERS = Object.freeze([
  '__proto__',
  'constructor',
  'prototype',
  'globalThis',
  'window',
  'document',
  'process',
  'Function',
  'eval',
  'this',
]);

export const BLEND_TREE_TYPES = Object.freeze(['1d', '2d']);

export const STATE_MACHINE_DEFAULTS = Object.freeze({
  fps: 60,
  durationFrames: 600,
  maxTransitionsPerFrame: 4,
  seed: 1337,
});

const MAX_GUARD_LENGTH = 256;
const MAX_GUARD_AST_DEPTH = 32;
const MAX_STATES = 64;
const MAX_TRANSITIONS = 128;

const FORBIDDEN_ID_SET = new Set(FORBIDDEN_GUARD_IDENTIFIERS);
const BONE_KEY_SET = new Set(STICK_POSE_BONE_KEYS);
const EXPRESSION_SET = new Set(CHARACTER_EXPRESSIONS);
const LAYER_MODE_SET = new Set(['override', 'additive']);
const EVENT_TYPE_SET = new Set(['setParam', 'trigger']);
const BOUND_CUE_KEYS = new WeakMap();
const RIG_SHOW_EXPR_SNAPSHOTS = new WeakMap();
const EXPLICIT_PAN_SPECS = new WeakSet();
const EXPLICIT_PAN_CUES = new WeakSet();

// ============================================================================
// Shared Validation & Normalization Helpers
// ============================================================================

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || Math.abs(n) < 1e-12 ? 0 : n;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function isGuardEnv(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  if (proto === null || proto === Object.prototype) return true;
  // Reject built-in exotic objects (Date, Map, Set, RegExp, Error, ...) and class instances,
  // while permitting plain prototype-chain dictionaries (`Object.create({ ... })`) guarded by Object.hasOwn.
  return (
    Object.prototype.toString.call(val) === '[object Object]'
    && isPlainObject(proto)
    && proto.constructor === Object
  );
}

function assertFiniteGuardResult(val, op) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`Non-finite result from "${op}" in guard expression`);
  }
  return normZero(val);
}

function createZeroPose3D() {
  const out = {};
  for (const k of STICK_POSE_BONE_KEYS) out[k] = { abduction: 0, twist: 0 };
  return out;
}

function cloneAndValidateJointConstraints(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a plain object or null`);
  }
  const cloned = {};
  for (const bone of Object.getOwnPropertyNames(raw)) {
    if (FORBIDDEN_ID_SET.has(bone)) {
      throw new SyntaxError(`Forbidden key "${bone}" in ${label}`);
    }
    if (!BONE_KEY_SET.has(bone)) {
      throw new RangeError(`Unknown bone key "${bone}" in ${label}`);
    }
    const c = raw[bone];
    if (c === undefined || c === null) continue;
    if (!isPlainObject(c)) {
      throw new TypeError(`${label}.${bone} must be a plain object`);
    }
    const entry = {};
    for (const field of Object.getOwnPropertyNames(c)) {
      if (FORBIDDEN_ID_SET.has(field)) {
        throw new SyntaxError(`Forbidden key "${field}" in ${label}.${bone}`);
      }
      entry[field] = c[field];
    }
    cloned[bone] = entry;
  }
  // Validate rules, min/max bounds, abduction, twist, and cone limits against CharacterRig3D rules.
  clampPose3D(STICK_POSES.idle, null, cloned);
  return deepFreeze(cloned);
}

function assertFinite(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a number, got ${val === null ? 'null' : typeof val}`);
  }
  if (!Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPosFinite(val, label) {
  const n = assertFinite(val, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return n;
}

function assertNonNegInt(val, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
    throw new RangeError(`${label} must be a non-negative integer, got ${val}`);
  }
  return val;
}

function assertPosInt(val, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 1) {
    throw new RangeError(`${label} must be an integer >= 1, got ${val}`);
  }
  return val;
}

function assertUnitInterval(val, label) {
  const n = assertFinite(val, label);
  if (n < 0 || n > 1) {
    throw new RangeError(`${label} must be in [0, 1], got ${val}`);
  }
  return n;
}

function assertNonEmptyId(raw, label, { allowWildcard = false } = {}) {
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  const clean = nfc(raw).trim();
  if (!clean) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  if (allowWildcard && clean === '*') return '*';
  if (FORBIDDEN_ID_SET.has(clean)) {
    throw new SyntaxError(`Forbidden identifier "${clean}" in ${label}`);
  }
  return clean;
}

function assertParamValue(raw, label) {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new RangeError(`${label} must be a finite number, got ${raw}`);
    }
    return normZero(raw);
  }
  if (typeof raw === 'string') return nfc(raw);
  throw new TypeError(`${label} must be a boolean, finite number, or string`);
}

function assertValidExpression(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  const clean = nfc(raw).trim();
  if (!EXPRESSION_SET.has(clean)) {
    throw new RangeError(
      `Unknown character expression "${clean}" in ${label}; expected one of: ${CHARACTER_EXPRESSIONS.join(', ')}`,
    );
  }
  return clean;
}

function deepFreeze(val) {
  if (!val || typeof val !== 'object' || Object.isFrozen(val)) return val;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) deepFreeze(val[i]);
  } else {
    for (const key of Object.keys(val)) deepFreeze(val[key]);
  }
  return Object.freeze(val);
}

function normalizePoseMap(rawPose, label, { fillDefaults = true, fallback = STICK_POSES.idle } = {}) {
  if (rawPose === undefined || rawPose === null) {
    return fillDefaults ? { ...fallback } : {};
  }
  if (typeof rawPose === 'string') {
    const key = nfc(rawPose).trim();
    if (!Object.hasOwn(STICK_POSES, key)) {
      throw new RangeError(`Unknown pose preset "${key}" in ${label}`);
    }
    return { ...STICK_POSES[key] };
  }
  if (!isPlainObject(rawPose)) {
    throw new TypeError(`${label} must be a preset name or plain object`);
  }
  const out = fillDefaults ? { ...fallback } : {};
  for (const key of Object.getOwnPropertyNames(rawPose)) {
    if (FORBIDDEN_ID_SET.has(key)) {
      throw new SyntaxError(`Forbidden key "${key}" in ${label}`);
    }
    if (!BONE_KEY_SET.has(key)) {
      throw new RangeError(`Unknown bone key "${key}" in ${label}`);
    }
    if (rawPose[key] !== undefined) {
      out[key] = assertFinite(rawPose[key], `${label}.${key}`);
    }
  }
  return out;
}

function normalizePose3DMap(rawPose3d, label, { fillDefaults = true } = {}) {
  if (rawPose3d === undefined || rawPose3d === null) {
    if (!fillDefaults) return null;
    const empty = {};
    for (const k of STICK_POSE_BONE_KEYS) empty[k] = { abduction: 0, twist: 0 };
    return empty;
  }
  if (!isPlainObject(rawPose3d)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const out = {};
  if (fillDefaults) {
    for (const k of STICK_POSE_BONE_KEYS) out[k] = { abduction: 0, twist: 0 };
  }
  for (const key of Object.getOwnPropertyNames(rawPose3d)) {
    if (FORBIDDEN_ID_SET.has(key)) {
      throw new SyntaxError(`Forbidden key "${key}" in ${label}`);
    }
    if (!BONE_KEY_SET.has(key)) {
      throw new RangeError(`Unknown bone key "${key}" in ${label}`);
    }
    const ch = rawPose3d[key];
    if (ch === undefined || ch === null) continue;
    if (!isPlainObject(ch)) {
      throw new TypeError(`${label}.${key} must be a plain { abduction?, twist? } object`);
    }
    const abduction = ch.abduction !== undefined ? assertFinite(ch.abduction, `${label}.${key}.abduction`) : 0;
    const twist = ch.twist !== undefined ? assertFinite(ch.twist, `${label}.${key}.twist`) : 0;
    out[key] = { abduction, twist };
  }
  return out;
}

function clonePose(pose) {
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    out[bone] = normZero(pose && Number.isFinite(pose[bone]) ? pose[bone] : STICK_POSES.idle[bone]);
  }
  return out;
}

function clonePose3D(pose3d) {
  if (!pose3d) return null;
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    const ch = pose3d[bone];
    out[bone] = {
      abduction: normZero(ch && Number.isFinite(ch.abduction) ? ch.abduction : 0),
      twist: normZero(ch && Number.isFinite(ch.twist) ? ch.twist : 0),
    };
  }
  return out;
}

function lerpPoses(a, b, t) {
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    const va = a && Number.isFinite(a[bone]) ? a[bone] : STICK_POSES.idle[bone];
    const vb = b && Number.isFinite(b[bone]) ? b[bone] : STICK_POSES.idle[bone];
    out[bone] = normZero(lerp(va, vb, t));
  }
  return out;
}

function lerpPoses3D(a, b, t) {
  if (!a && !b) return null;
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    const ca = a?.[bone];
    const cb = b?.[bone];
    out[bone] = {
      abduction: normZero(lerp(ca?.abduction ?? 0, cb?.abduction ?? 0, t)),
      twist: normZero(lerp(ca?.twist ?? 0, cb?.twist ?? 0, t)),
    };
  }
  return out;
}

function normalizeSfxSpec(raw, label, { allowSchedule = false } = {}) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    const clean = nfc(raw).trim();
    const preset = resolveFoleyPreset(clean);
    if (!preset) {
      throw new RangeError(`Unknown foley preset "${clean}" in ${label}`);
    }
    return Object.freeze({ preset, gain: 0.75, pitch: 1, pan: 0 });
  }
  if (!isPlainObject(raw)) {
    throw new TypeError(`${label} must be a foley preset string, plain object, or null`);
  }
  const presetName = nfc(raw.preset ?? raw.id).trim();
  const preset = resolveFoleyPreset(presetName);
  if (!preset) {
    throw new RangeError(`Unknown foley preset "${presetName}" in ${label}`);
  }
  const gain = raw.gain !== undefined
    ? assertFinite(raw.gain, `${label}.gain`)
    : (raw.volume !== undefined ? assertFinite(raw.volume, `${label}.volume`) : 0.75);
  if (gain < 0 || gain > 2) {
    throw new RangeError(`${label}.gain must be in [0, 2], got ${gain}`);
  }
  const pitch = raw.pitch !== undefined ? assertPosFinite(raw.pitch, `${label}.pitch`) : 1;
  const hasExplicitPan = raw.pan !== undefined;
  const pan = hasExplicitPan ? clamp(assertFinite(raw.pan, `${label}.pan`), -1, 1) : 0;
  const out = { preset, gain, pitch, pan };
  if (allowSchedule) {
    if (raw.frames !== undefined) {
      if (!Array.isArray(raw.frames)) {
        throw new TypeError(`${label}.frames must be an array of non-negative integers`);
      }
      out.frames = Object.freeze(raw.frames.map((f, i) => assertNonNegInt(f, `${label}.frames[${i}]`)));
    }
    if (raw.u !== undefined) {
      if (!Array.isArray(raw.u)) {
        throw new TypeError(`${label}.u must be an array of numbers in [0, 1]`);
      }
      out.u = Object.freeze(raw.u.map((v, i) => assertUnitInterval(v, `${label}.u[${i}]`)));
    }
    if (raw.intervalFrames !== undefined) {
      out.intervalFrames = assertPosInt(raw.intervalFrames, `${label}.intervalFrames`);
    }
    if (raw.offsetFrames !== undefined) {
      out.offsetFrames = assertNonNegInt(raw.offsetFrames, `${label}.offsetFrames`);
    }
  }
  const frozen = Object.freeze(out);
  if (hasExplicitPan) EXPLICIT_PAN_SPECS.add(frozen);
  return frozen;
}

// ============================================================================
// 1. Zero-eval Recursive-Descent Guard AST Parser & Evaluator
// ============================================================================

const THREE_CHAR_OPS = new Set(['===', '!==']);
const TWO_CHAR_OPS = new Set(['==', '!=', '<=', '>=', '&&', '||']);
const ONE_CHAR_OPS = new Set(['<', '>', '+', '-', '*', '/', '%', '!']);

function tokenizeGuardExpression(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;

  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch, pos: i });
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let str = '';
      let closed = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\') {
          if (i + 1 >= n) {
            throw new SyntaxError(`Unterminated escape sequence in guard expression at index ${i}`);
          }
          const esc = src[i + 1];
          if (esc === "'" || esc === '"' || esc === '\\') {
            str += esc;
            i += 2;
            continue;
          }
          throw new SyntaxError(`Unsupported escape sequence "\\${esc}" in guard expression at index ${i}`);
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        if (c === '\n' || c === '\r') {
          throw new SyntaxError(`Unterminated string literal in guard expression at index ${start}`);
        }
        str += c;
        i += 1;
      }
      if (!closed) {
        throw new SyntaxError(`Unterminated string literal in guard expression at index ${start}`);
      }
      tokens.push({ type: 'string', value: nfc(str), pos: start });
      continue;
    }

    const tri = src.slice(i, i + 3);
    if (THREE_CHAR_OPS.has(tri)) {
      tokens.push({ type: 'op', value: tri, pos: i });
      i += 3;
      continue;
    }

    const duo = src.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(duo)) {
      tokens.push({ type: 'op', value: duo, pos: i });
      i += 2;
      continue;
    }

    if (ONE_CHAR_OPS.has(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }

    if (ch === '.' || ch === '[' || ch === ']') {
      throw new SyntaxError(`Property/index access "${ch}" is forbidden in guard expression at index ${i}`);
    }
    if (ch === '=') {
      throw new SyntaxError(`Assignment "=" is forbidden in guard expression at index ${i}`);
    }
    if (ch === '&' || ch === '|' || ch === '^' || ch === '~') {
      throw new SyntaxError(`Bitwise operator "${ch}" is forbidden in guard expression at index ${i}`);
    }

    // Numeric literal (wait: reject trailing '.' like `1.` or `.` checked above)
    if (ch >= '0' && ch <= '9') {
      const start = i;
      while (i < n && src[i] >= '0' && src[i] <= '9') i += 1;
      if (i < n && src[i] === '.') {
        i += 1;
        if (i >= n || src[i] < '0' || src[i] > '9') {
          throw new SyntaxError(`Malformed numeric literal in guard expression at index ${start}`);
        }
        while (i < n && src[i] >= '0' && src[i] <= '9') i += 1;
      }
      if (i < n && src[i] === '.') {
        throw new SyntaxError(`Malformed numeric literal in guard expression at index ${start}`);
      }
      if (i < n && /[A-Za-z_]/.test(src[i])) {
        throw new SyntaxError(`Unexpected identifier suffix after number in guard expression at index ${i}`);
      }
      const numVal = Number(src.slice(start, i));
      if (!Number.isFinite(numVal)) {
        throw new RangeError(`Non-finite numeric literal in guard expression at index ${start}`);
      }
      tokens.push({ type: 'number', value: normZero(numVal), pos: start });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i += 1;
      const ident = src.slice(start, i);
      if (ident === 'true' || ident === 'false') {
        tokens.push({ type: 'boolean', value: ident === 'true', pos: start });
      } else {
        if (FORBIDDEN_ID_SET.has(ident)) {
          throw new SyntaxError(`Forbidden identifier "${ident}" in guard expression at index ${start}`);
        }
        tokens.push({ type: 'identifier', value: ident, pos: start });
      }
      continue;
    }

    throw new SyntaxError(`Unexpected token "${ch}" in guard expression at index ${i}`);
  }

  return tokens;
}

/**
 * Parse a transition guard expression into a deeply frozen AST without dynamic code execution.
 */
export function parseGuardExpression(source) {
  if (source === undefined || source === null) {
    return Object.freeze({ type: 'Literal', value: true });
  }
  if (typeof source !== 'string') {
    throw new TypeError(`Guard expression must be a string, got ${typeof source}`);
  }
  const normalized = nfc(source);
  if (normalized.length > MAX_GUARD_LENGTH) {
    throw new RangeError(`Guard expression exceeds max length ${MAX_GUARD_LENGTH} (got ${normalized.length})`);
  }
  const trimmed = normalized.trim();
  if (!trimmed) {
    return Object.freeze({ type: 'Literal', value: true });
  }

  const tokens = tokenizeGuardExpression(trimmed);
  let pos = 0;

  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++] || null;
  const checkDepth = (depth) => {
    if (depth > MAX_GUARD_AST_DEPTH) {
      throw new RangeError(`Guard expression exceeds max AST depth ${MAX_GUARD_AST_DEPTH}`);
    }
  };

  function parseOr(depth) {
    checkDepth(depth);
    let left = parseAnd(depth);
    while (peek()?.type === 'op' && peek().value === '||') {
      const op = consume().value;
      const right = parseAnd(depth);
      left = { type: 'LogicalExpression', operator: op, left, right };
    }
    return left;
  }

  function parseAnd(depth) {
    checkDepth(depth);
    let left = parseEquality(depth);
    while (peek()?.type === 'op' && peek().value === '&&') {
      const op = consume().value;
      const right = parseEquality(depth);
      left = { type: 'LogicalExpression', operator: op, left, right };
    }
    return left;
  }

  function parseEquality(depth) {
    checkDepth(depth);
    let left = parseComparison(depth);
    while (
      peek()?.type === 'op'
      && (peek().value === '==' || peek().value === '!=' || peek().value === '===' || peek().value === '!==')
    ) {
      const op = consume().value;
      const right = parseComparison(depth);
      left = { type: 'BinaryExpression', operator: op, left, right };
    }
    return left;
  }

  function parseComparison(depth) {
    checkDepth(depth);
    let left = parseAdditive(depth);
    while (
      peek()?.type === 'op'
      && (peek().value === '<' || peek().value === '<=' || peek().value === '>' || peek().value === '>=')
    ) {
      const op = consume().value;
      const right = parseAdditive(depth);
      left = { type: 'BinaryExpression', operator: op, left, right };
    }
    return left;
  }

  function parseAdditive(depth) {
    checkDepth(depth);
    let left = parseMultiplicative(depth);
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMultiplicative(depth);
      left = { type: 'BinaryExpression', operator: op, left, right };
    }
    return left;
  }

  function parseMultiplicative(depth) {
    checkDepth(depth);
    let left = parseUnary(depth);
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parseUnary(depth);
      left = { type: 'BinaryExpression', operator: op, left, right };
    }
    return left;
  }

  function parseUnary(depth) {
    checkDepth(depth);
    if (peek()?.type === 'op' && (peek().value === '!' || peek().value === '-' || peek().value === '+')) {
      const op = consume().value;
      const argument = parseUnary(depth + 1);
      return { type: 'UnaryExpression', operator: op, argument };
    }
    return parsePrimary(depth);
  }

  function parsePrimary(depth) {
    checkDepth(depth);
    const tok = peek();
    if (!tok) {
      throw new SyntaxError('Unexpected end of guard expression');
    }
    if (tok.type === 'boolean' || tok.type === 'number' || tok.type === 'string') {
      consume();
      return { type: 'Literal', value: tok.value };
    }
    if (tok.type === 'identifier') {
      consume();
      if (peek()?.type === 'paren' && peek().value === '(') {
        throw new SyntaxError(`Function call "${tok.value}(...)" is forbidden in guard expression`);
      }
      return { type: 'Identifier', name: tok.value };
    }
    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      const expr = parseOr(depth + 1);
      const closing = peek();
      if (!closing || closing.type !== 'paren' || closing.value !== ')') {
        throw new SyntaxError(`Missing closing ")" in guard expression at index ${tok.pos}`);
      }
      consume();
      return expr;
    }
    throw new SyntaxError(`Unexpected token "${tok.value}" in guard expression at index ${tok.pos}`);
  }

  function assertAstDepth(node, depth = 0) {
    if (depth > MAX_GUARD_AST_DEPTH) {
      throw new RangeError(`Guard expression exceeds max AST depth ${MAX_GUARD_AST_DEPTH}`);
    }
    if (!node || typeof node !== 'object') return;
    if (node.type === 'UnaryExpression') {
      assertAstDepth(node.argument, depth + 1);
    } else if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
      assertAstDepth(node.left, depth + 1);
      assertAstDepth(node.right, depth + 1);
    }
  }

  const ast = parseOr(1);
  if (pos < tokens.length) {
    const extra = tokens[pos];
    throw new SyntaxError(`Unexpected trailing token "${extra.value}" in guard expression at index ${extra.pos}`);
  }
  assertAstDepth(ast, 0);
  return deepFreeze(ast);
}

/**
 * Evaluate a parsed guard AST against a plain parameter dictionary (prototype-safe `Object.hasOwn`).
 */
export function evaluateGuardAst(ast, env = {}, _depth = 0) {
  if (_depth > MAX_GUARD_AST_DEPTH) {
    throw new RangeError(`Guard AST evaluation exceeded max depth ${MAX_GUARD_AST_DEPTH}`);
  }
  if (!ast || typeof ast !== 'object' || typeof ast.type !== 'string') {
    throw new TypeError('evaluateGuardAst requires a valid AST node object');
  }
  if (env !== undefined && !isGuardEnv(env)) {
    throw new TypeError('evaluateGuardAst env must be a plain object');
  }
  const scope = env ?? {};

  switch (ast.type) {
    case 'Literal':
      return ast.value;
    case 'Identifier':
      if (typeof ast.name !== 'string' || FORBIDDEN_ID_SET.has(ast.name)) {
        throw new SyntaxError(`Forbidden identifier "${String(ast.name)}" in guard AST`);
      }
      return Object.hasOwn(scope, ast.name) ? scope[ast.name] : undefined;
    case 'UnaryExpression': {
      const arg = evaluateGuardAst(ast.argument, scope, _depth + 1);
      if (ast.operator === '!') return !arg;
      if (ast.operator === '-') {
        if (arg === undefined || arg === null || typeof arg === 'symbol') {
          throw new TypeError('Unary "-" operand in guard expression must be numeric');
        }
        return assertFiniteGuardResult(-Number(arg), '-');
      }
      if (ast.operator === '+') {
        if (arg === undefined || arg === null || typeof arg === 'symbol') {
          throw new TypeError('Unary "+" operand in guard expression must be numeric');
        }
        return assertFiniteGuardResult(+Number(arg), '+');
      }
      throw new SyntaxError(`Unknown unary operator "${String(ast.operator)}" in guard AST`);
    }
    case 'LogicalExpression': {
      const left = evaluateGuardAst(ast.left, scope, _depth + 1);
      if (ast.operator === '&&') return left ? evaluateGuardAst(ast.right, scope, _depth + 1) : left;
      if (ast.operator === '||') return left ? left : evaluateGuardAst(ast.right, scope, _depth + 1);
      throw new SyntaxError(`Unknown logical operator "${String(ast.operator)}" in guard AST`);
    }
    case 'BinaryExpression': {
      const left = evaluateGuardAst(ast.left, scope, _depth + 1);
      const right = evaluateGuardAst(ast.right, scope, _depth + 1);
      switch (ast.operator) {
        case '===': return left === right;
        case '!==': return left !== right;
        // eslint-disable-next-line eqeqeq
        case '==': return left == right;
        // eslint-disable-next-line eqeqeq
        case '!=': return left != right;
        case '<': return left < right;
        case '<=': return left <= right;
        case '>': return left > right;
        case '>=': return left >= right;
        case '+': {
          const res = left + right;
          if (typeof res === 'string') return nfc(res);
          return assertFiniteGuardResult(res, '+');
        }
        case '-': return assertFiniteGuardResult(left - right, '-');
        case '*': return assertFiniteGuardResult(left * right, '*');
        case '/': {
          const rNum = Number(right);
          if (Number.isNaN(rNum) || rNum === 0) {
            throw new RangeError(Number.isNaN(rNum) ? 'Division by NaN in guard expression' : 'Division by zero in guard expression');
          }
          return assertFiniteGuardResult(left / right, '/');
        }
        case '%': {
          const rNum = Number(right);
          if (Number.isNaN(rNum) || rNum === 0) {
            throw new RangeError(Number.isNaN(rNum) ? 'Modulo by NaN in guard expression' : 'Modulo by zero in guard expression');
          }
          return assertFiniteGuardResult(left % right, '%');
        }
        default:
          throw new SyntaxError(`Unknown binary operator "${String(ast.operator)}" in guard AST`);
      }
    }
    default:
      throw new SyntaxError(`Unknown guard AST node type "${ast.type}"`);
  }
}

function collectGuardIdentifiers(ast, seen, out) {
  if (!ast || typeof ast !== 'object') return;
  if (ast.type === 'Identifier') {
    if (!seen.has(ast.name)) {
      seen.add(ast.name);
      out.push(ast.name);
    }
    return;
  }
  if (ast.type === 'UnaryExpression') {
    collectGuardIdentifiers(ast.argument, seen, out);
    return;
  }
  if (ast.type === 'BinaryExpression' || ast.type === 'LogicalExpression') {
    collectGuardIdentifiers(ast.left, seen, out);
    collectGuardIdentifiers(ast.right, seen, out);
  }
}

/**
 * Compile a guard expression string into a frozen reusable evaluator descriptor.
 */
export function compileGuardExpression(source) {
  const cleanSource = source === undefined || source === null ? '' : nfc(source).trim();
  const ast = parseGuardExpression(source);
  const identifiers = [];
  collectGuardIdentifiers(ast, new Set(), identifiers);
  return Object.freeze({
    source: cleanSource,
    ast,
    identifiers: Object.freeze(identifiers),
    evaluate(env = {}) {
      return evaluateGuardAst(ast, env);
    },
  });
}

// ============================================================================
// 2. Deterministic 1D & 2D Blend Trees
// ============================================================================

function resolveTreeStopPose(stop, poseResolver, label) {
  let pose = stop.pose !== undefined ? normalizePoseMap(stop.pose, `${label}.pose`, { fillDefaults: true }) : null;
  let pose3d = stop.pose3d !== undefined ? normalizePose3DMap(stop.pose3d, `${label}.pose3d`, { fillDefaults: true }) : null;
  let expression = stop.expression !== undefined ? assertValidExpression(stop.expression, `${label}.expression`) : null;
  let hasExplicitPose = pose !== null;
  let hasExplicitExpression = expression !== null;
  let skipped = false;

  if (typeof poseResolver === 'function') {
    const resolved = poseResolver(stop);
    if (resolved && typeof resolved === 'object') {
      if (resolved.skipped === true) {
        if (!hasExplicitPose && !hasExplicitExpression && !pose3d) skipped = true;
      } else {
        if (!pose && resolved.pose && typeof resolved.pose === 'object') {
          pose = normalizePoseMap(resolved.pose, `${label}.resolved.pose`, { fillDefaults: true });
          hasExplicitPose = true;
        }
        if (!pose3d && resolved.pose3d && typeof resolved.pose3d === 'object') {
          pose3d = normalizePose3DMap(resolved.pose3d, `${label}.resolved.pose3d`, { fillDefaults: true });
        }
        if (!expression && resolved.expression !== undefined && resolved.expression !== null) {
          expression = assertValidExpression(resolved.expression, `${label}.resolved.expression`);
          hasExplicitExpression = true;
        }
      }
    }
  }

  return {
    pose: pose ?? { ...STICK_POSES.idle },
    pose3d: pose3d ?? null,
    expression: expression ?? 'neutral',
    hasExplicitPose,
    hasExplicitExpression,
    skipped,
  };
}

function accumulateWeightedSamples(weightedEntries, poseResolver, label) {
  const outPose = {};
  for (const bone of STICK_POSE_BONE_KEYS) outPose[bone] = 0;
  let hasPose3d = false;
  let hasExplicitPose = false;
  let hasExplicitExpression = false;
  let activeWeightSum = 0;
  const resolvedList = new Array(weightedEntries.length);

  for (let i = 0; i < weightedEntries.length; i += 1) {
    const entry = weightedEntries[i];
    if (entry.weight <= 0) {
      resolvedList[i] = null;
      continue;
    }
    const sample = resolveTreeStopPose(entry.stop, poseResolver, `${label}[${entry.index}]`);
    resolvedList[i] = sample;
    if (sample.skipped) continue;
    activeWeightSum += entry.weight;
    if (sample.hasExplicitPose) hasExplicitPose = true;
    if (sample.hasExplicitExpression) hasExplicitExpression = true;
    if (sample.pose3d) hasPose3d = true;
    for (const bone of STICK_POSE_BONE_KEYS) {
      outPose[bone] += sample.pose[bone] * entry.weight;
    }
  }

  if (activeWeightSum <= 0) {
    return {
      pose: { ...STICK_POSES.idle },
      pose3d: null,
      expression: 'neutral',
      hasExplicitPose: false,
      hasExplicitExpression: false,
    };
  }

  const invSum = 1 / activeWeightSum;
  for (const bone of STICK_POSE_BONE_KEYS) {
    outPose[bone] = normZero(outPose[bone] * invSum);
  }

  let outPose3d = null;
  if (hasPose3d) {
    outPose3d = createZeroPose3D();
    for (let i = 0; i < weightedEntries.length; i += 1) {
      const entry = weightedEntries[i];
      const sample = resolvedList[i];
      if (!sample || sample.skipped || entry.weight <= 0) continue;
      for (const bone of STICK_POSE_BONE_KEYS) {
        outPose3d[bone].abduction += (sample.pose3d?.[bone]?.abduction ?? 0) * entry.weight;
        outPose3d[bone].twist += (sample.pose3d?.[bone]?.twist ?? 0) * entry.weight;
      }
    }
    for (const bone of STICK_POSE_BONE_KEYS) {
      outPose3d[bone].abduction = normZero(outPose3d[bone].abduction * invSum);
      outPose3d[bone].twist = normZero(outPose3d[bone].twist * invSum);
    }
  }

  let bestWeight = -1;
  let bestExpr = 'neutral';
  for (let i = 0; i < weightedEntries.length; i += 1) {
    const entry = weightedEntries[i];
    const sample = resolvedList[i];
    if (!sample || sample.skipped || entry.weight <= 0) continue;
    if (hasExplicitExpression && !sample.hasExplicitExpression) continue;
    if (entry.weight > bestWeight) {
      bestWeight = entry.weight;
      bestExpr = sample.expression || 'neutral';
    }
  }

  return { pose: outPose, pose3d: outPose3d, expression: bestExpr, hasExplicitPose, hasExplicitExpression };
}

function getTreeItems(tree, label) {
  if (!isPlainObject(tree)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const raw = Array.isArray(tree.stops) ? tree.stops : tree.nodes;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new RangeError(`${label} requires a non-empty stops/nodes array`);
  }
  return raw;
}

function makeWeightMeta(stop, index, weight, extra) {
  const id = stop.id !== undefined && stop.id !== null
    ? nfc(stop.id)
    : (stop.clipId ?? stop.actionId ?? String(index));
  return {
    id,
    index,
    clipId: stop.clipId ?? null,
    actionId: stop.actionId ?? null,
    weight: normZero(weight),
    ...extra,
  };
}

/**
 * Evaluate a 1D blend tree with sorted threshold stops, boundary clamping, and linear interpolation.
 */
export function evaluateBlendTree1D(tree, paramValue, poseResolver = null) {
  const rawStops = getTreeItems(tree, 'blendTree1D');
  const v = assertFinite(paramValue, 'blendTree1D paramValue');

  const stops = rawStops.map((stop, index) => {
    if (!isPlainObject(stop)) {
      throw new TypeError(`blendTree1D.stops[${index}] must be a plain object`);
    }
    const threshold = assertFinite(stop.threshold, `blendTree1D.stops[${index}].threshold`);
    return { stop, index, threshold };
  });
  stops.sort((a, b) => (a.threshold - b.threshold) || (a.index - b.index));

  const rawWeights = new Array(stops.length).fill(0);
  if (stops.length === 1 || v <= stops[0].threshold) {
    rawWeights[0] = 1;
  } else if (v >= stops[stops.length - 1].threshold) {
    rawWeights[stops.length - 1] = 1;
  } else {
    for (let i = 0; i < stops.length - 1; i += 1) {
      const a = stops[i];
      const b = stops[i + 1];
      if (v >= a.threshold && v <= b.threshold) {
        const span = b.threshold - a.threshold;
        if (span <= 1e-12) {
          rawWeights[i] = 1;
        } else {
          const t = clamp((v - a.threshold) / span, 0, 1);
          rawWeights[i] = 1 - t;
          rawWeights[i + 1] = t;
        }
        break;
      }
    }
  }

  const weightedEntries = stops.map((s, idx) => ({
    stop: s.stop,
    index: s.index,
    threshold: s.threshold,
    weight: rawWeights[idx],
  }));

  const blended = accumulateWeightedSamples(weightedEntries, poseResolver, 'blendTree1D.stops');
  return {
    pose: blended.pose,
    pose3d: blended.pose3d,
    expression: blended.expression,
    hasExplicitPose: blended.hasExplicitPose,
    hasExplicitExpression: blended.hasExplicitExpression,
    weights: weightedEntries.map((e) => makeWeightMeta(e.stop, e.index, e.weight, { threshold: e.threshold })),
  };
}

function finalizeUnitWeights(rawWeights) {
  let sum = 0;
  let maxIdx = 0;
  for (let i = 0; i < rawWeights.length; i += 1) {
    const w = rawWeights[i] > 0 ? rawWeights[i] : 0;
    rawWeights[i] = w;
    sum += w;
    if (w > rawWeights[maxIdx]) maxIdx = i;
  }
  if (sum <= 0) {
    rawWeights[0] = 1;
    return rawWeights;
  }
  let normalizedSum = 0;
  for (let i = 0; i < rawWeights.length; i += 1) {
    rawWeights[i] = rawWeights[i] / sum;
    normalizedSum += rawWeights[i];
  }
  const residual = 1 - normalizedSum;
  if (residual !== 0) rawWeights[maxIdx] += residual;
  return rawWeights;
}

/**
 * Evaluate a 2D blend tree using exact triangle barycentric coordinates when 3 nodes form a
 * non-degenerate containing triangle, or deterministic smooth IDW fallback (`sum(weights) === 1`).
 */
export function evaluateBlendTree2D(tree, xVal, yVal, poseResolver = null) {
  const rawNodes = getTreeItems(tree, 'blendTree2D');
  const x = assertFinite(xVal, 'blendTree2D xVal');
  const y = assertFinite(yVal, 'blendTree2D yVal');

  const nodes = rawNodes.map((stop, index) => {
    if (!isPlainObject(stop)) {
      throw new TypeError(`blendTree2D.nodes[${index}] must be a plain object`);
    }
    const nx = assertFinite(stop.x, `blendTree2D.nodes[${index}].x`);
    const ny = assertFinite(stop.y, `blendTree2D.nodes[${index}].y`);
    return { stop, index, x: nx, y: ny };
  });

  const rawWeights = new Array(nodes.length).fill(0);
  if (nodes.length === 1) {
    rawWeights[0] = 1;
  } else {
    let coincidentIdx = -1;
    for (let i = 0; i < nodes.length; i += 1) {
      if (Math.hypot(x - nodes[i].x, y - nodes[i].y) < 1e-9) {
        coincidentIdx = i;
        break;
      }
    }

    if (coincidentIdx >= 0) {
      rawWeights[coincidentIdx] = 1;
    } else {
      let usedBarycentric = false;
      if (nodes.length === 3) {
        const [a, b, c] = nodes;
        let e1x = b.x - c.x;
        let e1y = b.y - c.y;
        let e2x = a.x - c.x;
        let e2y = a.y - c.y;
        let px = x - c.x;
        let py = y - c.y;
        if (
          !Number.isFinite(e1x) || !Number.isFinite(e1y)
          || !Number.isFinite(e2x) || !Number.isFinite(e2y)
          || !Number.isFinite(px) || !Number.isFinite(py)
        ) {
          const maxCoord = Math.max(
            Math.abs(a.x), Math.abs(a.y),
            Math.abs(b.x), Math.abs(b.y),
            Math.abs(c.x), Math.abs(c.y),
            Math.abs(x), Math.abs(y),
          );
          if (maxCoord > 0 && Number.isFinite(maxCoord)) {
            const sax = a.x / maxCoord;
            const say = a.y / maxCoord;
            const sbx = b.x / maxCoord;
            const sby = b.y / maxCoord;
            const scx = c.x / maxCoord;
            const scy = c.y / maxCoord;
            e1x = sbx - scx;
            e1y = sby - scy;
            e2x = sax - scx;
            e2y = say - scy;
            px = x / maxCoord - scx;
            py = y / maxCoord - scy;
          }
        }
        const maxEdge = Math.max(Math.abs(e1x), Math.abs(e1y), Math.abs(e2x), Math.abs(e2y));
        if (maxEdge > 0 && Number.isFinite(maxEdge)) {
          const se1x = e1x / maxEdge;
          const se1y = e1y / maxEdge;
          const se2x = e2x / maxEdge;
          const se2y = e2y / maxEdge;
          const spx = px / maxEdge;
          const spy = py / maxEdge;
          const detScaled = se1y * se2x - se1x * se2y;
          if (Math.abs(detScaled) > 1e-12) {
            const l0 = (se1y * spx - se1x * spy) / detScaled;
            const l1 = (-se2y * spx + se2x * spy) / detScaled;
            const l2 = 1 - l0 - l1;
            if (l0 >= -1e-9 && l1 >= -1e-9 && l2 >= -1e-9) {
              rawWeights[0] = Math.max(0, l0);
              rawWeights[1] = Math.max(0, l1);
              rawWeights[2] = Math.max(0, l2);
              finalizeUnitWeights(rawWeights);
              usedBarycentric = true;
            }
          }
        }
      }

      if (!usedBarycentric) {
        const rawDxs = nodes.map((node) => x - node.x);
        const rawDys = nodes.map((node) => y - node.y);
        let needsRescale = false;
        for (let i = 0; i < nodes.length; i += 1) {
          if (!Number.isFinite(rawDxs[i]) || !Number.isFinite(rawDys[i])) {
            needsRescale = true;
            break;
          }
        }
        let dists;
        if (needsRescale) {
          let maxAbs = Math.max(Math.abs(x), Math.abs(y));
          for (let i = 0; i < nodes.length; i += 1) {
            maxAbs = Math.max(maxAbs, Math.abs(nodes[i].x), Math.abs(nodes[i].y));
          }
          const scale = maxAbs > 0 ? maxAbs : 1;
          const sx = x / scale;
          const sy = y / scale;
          dists = nodes.map((node) => Math.hypot(sx - node.x / scale, sy - node.y / scale));
        } else {
          dists = nodes.map((_, i) => Math.hypot(rawDxs[i], rawDys[i]));
          let hasInf = false;
          for (let i = 0; i < dists.length; i += 1) {
            if (!Number.isFinite(dists[i])) {
              hasInf = true;
              break;
            }
          }
          if (hasInf) {
            let maxAbs = 0;
            for (let i = 0; i < nodes.length; i += 1) {
              maxAbs = Math.max(maxAbs, Math.abs(rawDxs[i]), Math.abs(rawDys[i]));
            }
            const scale = maxAbs > 0 ? maxAbs : 1;
            dists = nodes.map((_, i) => Math.hypot(rawDxs[i] / scale, rawDys[i] / scale));
          }
        }
        let minDist = Infinity;
        for (let i = 0; i < dists.length; i += 1) {
          if (dists[i] < minDist) minDist = dists[i];
        }
        if (minDist === 0) {
          const hit = dists.findIndex((d) => d === 0);
          rawWeights[hit >= 0 ? hit : 0] = 1;
        } else {
          for (let i = 0; i < nodes.length; i += 1) {
            const ratio = dists[i] / minDist;
            rawWeights[i] = Number.isFinite(ratio) && ratio > 0 ? 1 / (ratio * ratio) : 0;
          }
          finalizeUnitWeights(rawWeights);
        }
      }
    }
  }

  const weightedEntries = nodes.map((n, idx) => ({
    stop: n.stop,
    index: n.index,
    x: n.x,
    y: n.y,
    weight: rawWeights[idx],
  }));

  const blended = accumulateWeightedSamples(weightedEntries, poseResolver, 'blendTree2D.nodes');
  return {
    pose: blended.pose,
    pose3d: blended.pose3d,
    expression: blended.expression,
    hasExplicitPose: blended.hasExplicitPose,
    hasExplicitExpression: blended.hasExplicitExpression,
    weights: weightedEntries.map((e) => makeWeightMeta(e.stop, e.index, e.weight, { x: e.x, y: e.y })),
  };
}

/**
 * Dispatch a `'1d'` or `'2d'` blend tree against a parameter dictionary.
 */
export function evaluateBlendTree(tree, params = {}, poseResolver = null) {
  if (!isPlainObject(tree)) {
    throw new TypeError('evaluateBlendTree requires a plain tree object');
  }
  if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
    throw new TypeError('evaluateBlendTree params must be a plain object');
  }
  const type = typeof tree.type === 'string' ? nfc(tree.type).trim() : '';
  if (type === '1d') {
    const paramName = typeof tree.param === 'string' ? nfc(tree.param).trim() : 'value';
    const rawVal = Object.hasOwn(params, paramName) ? params[paramName] : (tree.defaultValue ?? 0);
    return evaluateBlendTree1D(tree, rawVal, poseResolver);
  }
  if (type === '2d') {
    const paramX = typeof tree.paramX === 'string' ? nfc(tree.paramX).trim() : 'x';
    const paramY = typeof tree.paramY === 'string' ? nfc(tree.paramY).trim() : 'y';
    const rawX = Object.hasOwn(params, paramX) ? params[paramX] : (tree.defaultX ?? 0);
    const rawY = Object.hasOwn(params, paramY) ? params[paramY] : (tree.defaultY ?? 0);
    return evaluateBlendTree2D(tree, rawX, rawY, poseResolver);
  }
  throw new RangeError(`Unknown blend tree type "${type}"; expected one of: ${BLEND_TREE_TYPES.join(', ')}`);
}

// ============================================================================
// 3. Layered Bone Blending over Shipped STICK_BONE_GROUPS
// ============================================================================

/**
 * Blend override and additive bone-group layers across all 11 shipped `STICK_BONE_GROUPS`.
 */
export function blendMotionLayers(basePose, layers = [], opts = {}) {
  if (!Array.isArray(layers)) {
    throw new TypeError('blendMotionLayers layers must be an array');
  }
  if (opts !== undefined && !isPlainObject(opts)) {
    throw new TypeError('blendMotionLayers opts must be a plain object');
  }
  const o = opts ?? {};
  const isWrappedBase = isPlainObject(basePose) && isPlainObject(basePose.pose);
  let pose = normalizePoseMap(isWrappedBase ? basePose.pose : basePose, 'blendMotionLayers.basePose', { fillDefaults: true });
  let pose3d = isWrappedBase && basePose.pose3d
    ? normalizePose3DMap(basePose.pose3d, 'blendMotionLayers.basePose.pose3d', { fillDefaults: true })
    : (o.pose3d ? normalizePose3DMap(o.pose3d, 'blendMotionLayers.opts.pose3d', { fillDefaults: true }) : null);
  let expression = isWrappedBase && basePose.expression !== undefined && basePose.expression !== null
    ? assertValidExpression(basePose.expression, 'blendMotionLayers.basePose.expression')
    : (o.expression !== undefined && o.expression !== null
      ? assertValidExpression(o.expression, 'blendMotionLayers.opts.expression')
      : 'neutral');
  const refPose = o.refPose
    ? normalizePoseMap(o.refPose, 'blendMotionLayers.opts.refPose', { fillDefaults: true })
    : STICK_POSES.idle;
  const layerResolver = typeof o.layerResolver === 'function' ? o.layerResolver : null;

  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i];
    if (!isPlainObject(layer)) {
      throw new TypeError(`blendMotionLayers.layers[${i}] must be a plain object`);
    }
    if (layer.enabled === false) continue;

    const boneGroup = layer.boneGroup !== undefined ? nfc(layer.boneGroup).trim() : 'all';
    if (!Object.hasOwn(STICK_BONE_GROUPS, boneGroup)) {
      throw new RangeError(
        `Unknown boneGroup "${boneGroup}" in layers[${i}]; expected one of: ${Object.keys(STICK_BONE_GROUPS).join(', ')}`,
      );
    }

    const mode = layer.mode !== undefined ? nfc(layer.mode).trim() : 'override';
    if (!LAYER_MODE_SET.has(mode)) {
      throw new RangeError(`Invalid layer mode "${mode}" in layers[${i}]; expected 'override' or 'additive'`);
    }

    const weight = layer.weight !== undefined ? assertUnitInterval(layer.weight, `layers[${i}].weight`) : 1;
    const explicitExpr = layer.expression !== undefined && layer.expression !== null
      ? assertValidExpression(layer.expression, `layers[${i}].expression`)
      : null;

    let targetPose = layer.pose !== undefined
      ? normalizePoseMap(layer.pose, `layers[${i}].pose`, { fillDefaults: false })
      : null;
    let targetPose3d = layer.pose3d !== undefined
      ? normalizePose3DMap(layer.pose3d, `layers[${i}].pose3d`, { fillDefaults: false })
      : null;
    let resolvedExpr = explicitExpr;

    if (layerResolver && !targetPose && !targetPose3d) {
      const resolved = layerResolver(layer);
      if (resolved && typeof resolved === 'object') {
        if (resolved.pose) {
          targetPose = normalizePoseMap(resolved.pose, `layers[${i}].resolved.pose`, { fillDefaults: false });
        }
        if (resolved.pose3d) {
          targetPose3d = normalizePose3DMap(resolved.pose3d, `layers[${i}].resolved.pose3d`, { fillDefaults: false });
        }
        if (!resolvedExpr && resolved.expression !== undefined && resolved.expression !== null) {
          resolvedExpr = assertValidExpression(resolved.expression, `layers[${i}].resolved.expression`);
        }
      }
    }

    if (weight <= 0) continue;

    const groupBones = STICK_BONE_GROUPS[boneGroup];
    if (targetPose) {
      for (const bone of groupBones) {
        if (!Object.hasOwn(targetPose, bone)) continue;
        const targetVal = targetPose[bone];
        if (mode === 'additive') {
          const refVal = Object.hasOwn(refPose, bone) ? refPose[bone] : 0;
          pose[bone] = normZero(pose[bone] + (targetVal - refVal) * weight);
        } else {
          pose[bone] = normZero(lerp(pose[bone], targetVal, weight));
        }
      }
    }

    if (targetPose3d) {
      if (!pose3d) {
        pose3d = {};
        for (const k of STICK_POSE_BONE_KEYS) pose3d[k] = { abduction: 0, twist: 0 };
      }
      for (const bone of groupBones) {
        if (!Object.hasOwn(targetPose3d, bone)) continue;
        const tCh = targetPose3d[bone];
        if (mode === 'additive') {
          pose3d[bone].abduction = normZero(pose3d[bone].abduction + tCh.abduction * weight);
          pose3d[bone].twist = normZero(pose3d[bone].twist + tCh.twist * weight);
        } else {
          pose3d[bone].abduction = normZero(lerp(pose3d[bone].abduction, tCh.abduction, weight));
          pose3d[bone].twist = normZero(lerp(pose3d[bone].twist, tCh.twist, weight));
        }
      }
    }

    if (resolvedExpr && mode === 'override' && weight >= 0.5) {
      expression = resolvedExpr;
    }
  }

  if (o.jointConstraints) {
    const clamped = clampPose3D(pose, pose3d, o.jointConstraints);
    pose = clamped.pose;
    if (pose3d !== null || o.includePose3d === true) {
      pose3d = clamped.pose3d;
    }
  }

  return { pose, pose3d, expression };
}

// ============================================================================
// 4. Seek-Safe Pre-Baked Integer-Frame MotionStateMachine
// ============================================================================

function sampleKeyframeClipAtU(clipDef, u) {
  const kfs = clipDef.keyframes;
  const clipHasExpr = clipDef.expression !== undefined && clipDef.expression !== null;
  if (!Array.isArray(kfs) || kfs.length === 0) {
    return {
      pose: clipDef.pose ? normalizePoseMap(clipDef.pose, 'clip.pose', { fillDefaults: true }) : { ...STICK_POSES.idle },
      pose3d: clipDef.pose3d ? normalizePose3DMap(clipDef.pose3d, 'clip.pose3d', { fillDefaults: true }) : null,
      expression: clipHasExpr ? clipDef.expression : 'neutral',
      hasExplicitPose: Boolean(clipDef.pose),
      hasExplicitExpression: clipHasExpr,
    };
  }
  const cu = clamp(u, 0, 1);
  if (kfs.length === 1 || cu <= kfs[0].u) {
    const hasExpr = Boolean((kfs[0].expression !== undefined && kfs[0].expression !== null) || clipHasExpr);
    return {
      pose: clonePose(kfs[0].pose),
      pose3d: kfs[0].pose3d ? clonePose3D(kfs[0].pose3d) : null,
      expression: kfs[0].expression || clipDef.expression || 'neutral',
      hasExplicitPose: Boolean(kfs[0].pose),
      hasExplicitExpression: hasExpr,
    };
  }
  const last = kfs[kfs.length - 1];
  if (cu >= last.u) {
    const hasExpr = Boolean((last.expression !== undefined && last.expression !== null) || clipHasExpr);
    return {
      pose: clonePose(last.pose),
      pose3d: last.pose3d ? clonePose3D(last.pose3d) : null,
      expression: last.expression || clipDef.expression || 'neutral',
      hasExplicitPose: Boolean(last.pose),
      hasExplicitExpression: hasExpr,
    };
  }
  let a = kfs[0];
  let b = kfs[1];
  for (let i = 0; i < kfs.length - 1; i += 1) {
    if (cu >= kfs[i].u && cu <= kfs[i + 1].u) {
      a = kfs[i];
      b = kfs[i + 1];
      break;
    }
  }
  const span = b.u - a.u;
  const localT = span > 1e-9 ? clamp((cu - a.u) / span, 0, 1) : 0;
  const s = localT * localT * (3 - 2 * localT);
  const discrete = localT >= 1 ? b : a;
  const hasExpr = Boolean((discrete.expression !== undefined && discrete.expression !== null) || clipHasExpr);
  return {
    pose: lerpPoses(a.pose, b.pose, s),
    pose3d: lerpPoses3D(a.pose3d ?? null, b.pose3d ?? null, s),
    expression: discrete.expression || clipDef.expression || 'neutral',
    hasExplicitPose: Boolean(a.pose || b.pose),
    hasExplicitExpression: hasExpr,
  };
}

function normalizeBlendTreeConfig(rawTree, idHint, label) {
  if (!isPlainObject(rawTree)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const id = assertNonEmptyId(rawTree.id ?? idHint, `${label}.id`);
  const type = typeof rawTree.type === 'string' ? nfc(rawTree.type).trim() : '';
  if (type !== '1d' && type !== '2d') {
    throw new RangeError(`${label}.type must be '1d' or '2d', got "${type}"`);
  }
  const rawItems = getTreeItems(rawTree, label);
  const normalizedItems = rawItems.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new TypeError(`${label}[${idx}] must be a plain object`);
    }
    const base = {
      ...(item.id !== undefined ? { id: assertNonEmptyId(item.id, `${label}[${idx}].id`) } : {}),
      ...(item.clipId !== undefined && item.clipId !== null ? { clipId: assertNonEmptyId(item.clipId, `${label}[${idx}].clipId`) } : {}),
      ...(item.actionId !== undefined && item.actionId !== null ? { actionId: assertNonEmptyId(item.actionId, `${label}[${idx}].actionId`) } : {}),
      ...(item.pose !== undefined ? { pose: normalizePoseMap(item.pose, `${label}[${idx}].pose`, { fillDefaults: true }) } : {}),
      ...(item.pose3d !== undefined ? { pose3d: normalizePose3DMap(item.pose3d, `${label}[${idx}].pose3d`, { fillDefaults: true }) } : {}),
      ...(item.expression !== undefined && item.expression !== null ? { expression: assertValidExpression(item.expression, `${label}[${idx}].expression`) } : {}),
      ...(item.speed !== undefined ? { speed: assertPosFinite(item.speed, `${label}[${idx}].speed`) } : {}),
    };
    if (type === '1d') {
      base.threshold = assertFinite(item.threshold, `${label}[${idx}].threshold`);
    } else {
      base.x = assertFinite(item.x, `${label}[${idx}].x`);
      base.y = assertFinite(item.y, `${label}[${idx}].y`);
    }
    return deepFreeze(base);
  });

  if (type === '1d') {
    return Object.freeze({
      id,
      type,
      param: rawTree.param !== undefined ? assertNonEmptyId(rawTree.param, `${label}.param`) : 'value',
      defaultValue: rawTree.defaultValue !== undefined ? assertFinite(rawTree.defaultValue, `${label}.defaultValue`) : 0,
      stops: Object.freeze(normalizedItems),
    });
  }
  return Object.freeze({
    id,
    type,
    paramX: rawTree.paramX !== undefined ? assertNonEmptyId(rawTree.paramX, `${label}.paramX`) : 'x',
    paramY: rawTree.paramY !== undefined ? assertNonEmptyId(rawTree.paramY, `${label}.paramY`) : 'y',
    defaultX: rawTree.defaultX !== undefined ? assertFinite(rawTree.defaultX, `${label}.defaultX`) : 0,
    defaultY: rawTree.defaultY !== undefined ? assertFinite(rawTree.defaultY, `${label}.defaultY`) : 0,
    nodes: Object.freeze(normalizedItems),
  });
}

function normalizeRegistryOrFn(raw, label) {
  if (raw === undefined || raw === null) return { fn: null, map: new Map() };
  if (typeof raw === 'function') return { fn: raw, map: new Map() };
  if (raw instanceof Map) {
    const map = new Map();
    for (const [k, v] of raw.entries()) {
      const clean = assertNonEmptyId(k, label);
      if (map.has(clean)) {
        throw new RangeError(`Duplicate trimmed key "${clean}" in ${label}`);
      }
      map.set(clean, v);
    }
    return { fn: null, map };
  }
  if (isPlainObject(raw)) {
    const map = new Map();
    for (const k of Object.getOwnPropertyNames(raw)) {
      const clean = assertNonEmptyId(k, label);
      if (map.has(clean)) {
        throw new RangeError(`Duplicate trimmed key "${clean}" in ${label}`);
      }
      map.set(clean, raw[k]);
    }
    return { fn: null, map };
  }
  throw new TypeError(`${label} must be a function, Map, or plain object`);
}

function footPlantMatches(spec, rawLocal, cycleDur, speed = 1, loop = true) {
  if (!spec || rawLocal < 0) return false;
  const effDur = Math.max(1, cycleDur);
  const effSpeed = speed > 0 && Number.isFinite(speed) ? speed : 1;
  const prevScaled = rawLocal === 0 ? null : (rawLocal - 1) * effSpeed;
  const currScaled = rawLocal * effSpeed;
  const eps = 1e-12;

  if (!loop && prevScaled !== null && prevScaled >= effDur - eps) {
    return false;
  }

  if (spec.frames) {
    for (let i = 0; i < spec.frames.length; i += 1) {
      const fTarget = spec.frames[i];
      if (loop && fTarget >= effDur) continue;
      if (!loop && fTarget >= effDur) continue;
      const u = fTarget / effDur;
      if (prevScaled === null) {
        if (u <= eps) return true;
      } else {
        const prevPos = prevScaled / effDur;
        const currPos = currScaled / effDur;
        if (loop) {
          const kMin = Math.floor(prevPos - u + eps) + 1;
          const kMax = Math.floor(currPos - u + eps);
          if (kMax >= kMin) return true;
        } else if (prevPos < u - eps && currPos >= u - eps) {
          return true;
        }
      }
    }
    return false;
  }

  if (spec.intervalFrames) {
    const interval = spec.intervalFrames;
    const offset = spec.offsetFrames ?? 0;
    if (prevScaled === null) {
      return offset === 0;
    }
    if (currScaled < offset - 1e-9) return false;
    if (!loop && offset >= effDur) return false;
    const kMin = prevScaled < offset - 1e-9
      ? 0
      : Math.floor((prevScaled - offset) / interval + 1e-9) + 1;
    const effCurr = loop ? currScaled : Math.min(currScaled, effDur - 1e-9);
    if (effCurr < offset - 1e-9) return false;
    const kMax = Math.floor((effCurr - offset) / interval + 1e-9);
    return kMax >= kMin;
  }

  const uList = spec.u ?? [0.25, 0.75];
  for (let i = 0; i < uList.length; i += 1) {
    const u = uList[i];
    if (prevScaled === null) {
      if (u <= eps) return true;
      continue;
    }
    const prevPos = prevScaled / effDur;
    const currPos = currScaled / effDur;
    if (loop) {
      const kMin = Math.floor(prevPos - u + eps) + 1;
      const kMax = Math.floor(currPos - u + eps);
      if (kMax >= kMin) return true;
    } else if (u > eps && prevPos < u - eps && currPos >= u - eps) {
      return true;
    }
  }
  return false;
}

export class MotionStateMachine {
  constructor(config = {}) {
    if (!isPlainObject(config)) {
      throw new TypeError('MotionStateMachine config must be a plain object');
    }

    this.id = config.id !== undefined
      ? assertNonEmptyId(config.id, 'MotionStateMachine.id')
      : 'sm_main';
    this.fps = config.fps !== undefined
      ? assertPosFinite(config.fps, 'MotionStateMachine.fps')
      : STATE_MACHINE_DEFAULTS.fps;
    this.durationFrames = config.durationFrames !== undefined
      ? assertPosInt(config.durationFrames, 'MotionStateMachine.durationFrames')
      : STATE_MACHINE_DEFAULTS.durationFrames;
    this.maxTransitionsPerFrame = config.maxTransitionsPerFrame !== undefined
      ? assertPosInt(config.maxTransitionsPerFrame, 'MotionStateMachine.maxTransitionsPerFrame')
      : STATE_MACHINE_DEFAULTS.maxTransitionsPerFrame;
    this.seed = config.seed !== undefined
      ? (assertFinite(config.seed, 'MotionStateMachine.seed') >>> 0)
      : STATE_MACHINE_DEFAULTS.seed;
    this.jointConstraints = cloneAndValidateJointConstraints(config.jointConstraints, 'MotionStateMachine.jointConstraints');

    // 1. Clips & Actions resolvers (browser-safe, decoupled from src/studio/*)
    this._clips = normalizeRegistryOrFn(config.clips, 'MotionStateMachine.clips');
    this._actions = normalizeRegistryOrFn(config.actions, 'MotionStateMachine.actions');

    // 2. Blend trees
    this._blendTrees = new Map();
    if (config.blendTrees !== undefined && config.blendTrees !== null) {
      if (Array.isArray(config.blendTrees)) {
        config.blendTrees.forEach((t, idx) => {
          const norm = normalizeBlendTreeConfig(t, `bt_${idx}`, `blendTrees[${idx}]`);
          if (this._blendTrees.has(norm.id)) {
            throw new RangeError(`Duplicate blendTree id "${norm.id}" in MotionStateMachine "${this.id}"`);
          }
          this._blendTrees.set(norm.id, norm);
        });
      } else if (isPlainObject(config.blendTrees)) {
        for (const key of Object.getOwnPropertyNames(config.blendTrees)) {
          const cleanKey = assertNonEmptyId(key, 'MotionStateMachine.blendTrees');
          const norm = normalizeBlendTreeConfig(config.blendTrees[key], cleanKey, `blendTrees.${cleanKey}`);
          if (this._blendTrees.has(norm.id)) {
            throw new RangeError(`Duplicate blendTree id "${norm.id}" in MotionStateMachine "${this.id}"`);
          }
          this._blendTrees.set(norm.id, norm);
        }
      } else {
        throw new TypeError('MotionStateMachine.blendTrees must be an array or plain object');
      }
    }

    // 3. Params
    this._initialParams = {};
    if (config.params !== undefined && config.params !== null) {
      if (!isPlainObject(config.params)) {
        throw new TypeError('MotionStateMachine.params must be a plain object');
      }
      for (const key of Object.getOwnPropertyNames(config.params)) {
        const cleanKey = assertNonEmptyId(key, 'MotionStateMachine.params');
        if (Object.hasOwn(this._initialParams, cleanKey)) {
          throw new RangeError(`Duplicate trimmed param key "${cleanKey}" in MotionStateMachine.params`);
        }
        this._initialParams[cleanKey] = assertParamValue(config.params[key], `params.${cleanKey}`);
      }
    }

    // 4. Optional declared triggers list
    this._declaredTriggers = null;
    if (config.triggers !== undefined && config.triggers !== null) {
      if (!Array.isArray(config.triggers)) {
        throw new TypeError('MotionStateMachine.triggers must be an array of strings');
      }
      const set = new Set();
      for (let i = 0; i < config.triggers.length; i += 1) {
        const name = assertNonEmptyId(config.triggers[i], `triggers[${i}]`);
        if (set.has(name)) {
          throw new RangeError(`Duplicate trigger "${name}" in MotionStateMachine "${this.id}"`);
        }
        set.add(name);
      }
      this._declaredTriggers = Object.freeze([...set]);
    }

    // 5. States (1..64 unique IDs)
    if (!Array.isArray(config.states) || config.states.length < 1 || config.states.length > MAX_STATES) {
      throw new RangeError(`MotionStateMachine.states must be an array with 1..${MAX_STATES} entries`);
    }
    this._states = [];
    this._stateMap = new Map();
    let initialState = null;

    for (let i = 0; i < config.states.length; i += 1) {
      const rawSt = config.states[i];
      if (!isPlainObject(rawSt)) {
        throw new TypeError(`states[${i}] must be a plain object`);
      }
      const sid = assertNonEmptyId(rawSt.id, `states[${i}].id`);
      if (this._stateMap.has(sid)) {
        throw new RangeError(`Duplicate state id "${sid}" in MotionStateMachine "${this.id}"`);
      }
      const blendTreeId = rawSt.blendTreeId !== undefined && rawSt.blendTreeId !== null
        ? assertNonEmptyId(rawSt.blendTreeId, `states[${i}].blendTreeId`)
        : null;
      if (blendTreeId && !this._blendTrees.has(blendTreeId)) {
        throw new RangeError(`states[${i}].blendTreeId "${blendTreeId}" does not exist in blendTrees`);
      }
      const st = Object.freeze({
        id: sid,
        label: rawSt.label !== undefined ? nfc(rawSt.label) : sid,
        isInitial: rawSt.isInitial === true,
        pose: rawSt.pose !== undefined
          ? Object.freeze(normalizePoseMap(rawSt.pose, `states[${i}].pose`, { fillDefaults: true }))
          : null,
        pose3d: rawSt.pose3d !== undefined
          ? deepFreeze(normalizePose3DMap(rawSt.pose3d, `states[${i}].pose3d`, { fillDefaults: true }))
          : null,
        clipId: rawSt.clipId !== undefined && rawSt.clipId !== null
          ? assertNonEmptyId(rawSt.clipId, `states[${i}].clipId`)
          : null,
        actionId: rawSt.actionId !== undefined && rawSt.actionId !== null
          ? assertNonEmptyId(rawSt.actionId, `states[${i}].actionId`)
          : null,
        blendTreeId,
        expression: rawSt.expression !== undefined && rawSt.expression !== null
          ? assertValidExpression(rawSt.expression, `states[${i}].expression`)
          : null,
        loop: rawSt.loop !== undefined ? Boolean(rawSt.loop) : true,
        speed: rawSt.speed !== undefined ? assertPosFinite(rawSt.speed, `states[${i}].speed`) : 1,
        durationFrames: rawSt.durationFrames !== undefined && rawSt.durationFrames !== null
          ? assertPosInt(rawSt.durationFrames, `states[${i}].durationFrames`)
          : null,
        onEnterSfx: normalizeSfxSpec(rawSt.onEnterSfx, `states[${i}].onEnterSfx`),
        onExitSfx: normalizeSfxSpec(rawSt.onExitSfx, `states[${i}].onExitSfx`),
        footPlantSfx: normalizeSfxSpec(rawSt.footPlantSfx, `states[${i}].footPlantSfx`, { allowSchedule: true }),
      });
      this._states.push(st);
      this._stateMap.set(sid, st);
      if (!initialState && st.isInitial) initialState = st;
    }
    this._initialState = initialState || this._states[0];

    // 6. Transitions (0..128 unique IDs)
    const declaredTriggerSet = this._declaredTriggers ? new Set(this._declaredTriggers) : null;
    const rawTransitions = config.transitions === undefined ? [] : config.transitions;
    if (!Array.isArray(rawTransitions) || rawTransitions.length > MAX_TRANSITIONS) {
      throw new RangeError(`MotionStateMachine.transitions must be an array with 0..${MAX_TRANSITIONS} entries`);
    }
    this._transitions = [];
    const transIds = new Set();
    for (let i = 0; i < rawTransitions.length; i += 1) {
      const rawTr = rawTransitions[i];
      if (!isPlainObject(rawTr)) {
        throw new TypeError(`transitions[${i}] must be a plain object`);
      }
      const tid = assertNonEmptyId(rawTr.id, `transitions[${i}].id`);
      if (transIds.has(tid)) {
        throw new RangeError(`Duplicate transition id "${tid}" in MotionStateMachine "${this.id}"`);
      }
      transIds.add(tid);
      const from = assertNonEmptyId(rawTr.from, `transitions[${i}].from`, { allowWildcard: true });
      const to = assertNonEmptyId(rawTr.to, `transitions[${i}].to`);
      if (from !== '*' && !this._stateMap.has(from)) {
        throw new RangeError(`transitions[${i}].from references unknown state "${from}"`);
      }
      if (!this._stateMap.has(to)) {
        throw new RangeError(`transitions[${i}].to references unknown state "${to}"`);
      }
      const conditionStr = rawTr.condition !== undefined && rawTr.condition !== null ? nfc(rawTr.condition).trim() : '';
      const compiledGuard = compileGuardExpression(conditionStr);
      const trigger = rawTr.trigger !== undefined && rawTr.trigger !== null && String(rawTr.trigger).trim() !== ''
        ? assertNonEmptyId(rawTr.trigger, `transitions[${i}].trigger`)
        : null;
      if (trigger && declaredTriggerSet && !declaredTriggerSet.has(trigger)) {
        throw new RangeError(`transitions[${i}].trigger "${trigger}" is not declared in triggers`);
      }
      const durationFrames = rawTr.durationFrames !== undefined
        ? assertNonNegInt(rawTr.durationFrames, `transitions[${i}].durationFrames`)
        : 12;
      const easing = rawTr.easing !== undefined ? nfc(rawTr.easing).trim() : 'power3.inOut';
      resolveEasing(easing);
      const priority = rawTr.priority !== undefined ? assertFinite(rawTr.priority, `transitions[${i}].priority`) : 0;
      const hasExitTime = rawTr.hasExitTime === true;
      const exitTime = rawTr.exitTime !== undefined ? assertUnitInterval(rawTr.exitTime, `transitions[${i}].exitTime`) : 1;
      const interruptible = rawTr.interruptible !== undefined ? Boolean(rawTr.interruptible) : true;
      const onTransitionSfx = normalizeSfxSpec(rawTr.onTransitionSfx, `transitions[${i}].onTransitionSfx`);

      this._transitions.push(Object.freeze({
        id: tid,
        index: i,
        from,
        to,
        condition: conditionStr.trim(),
        trigger,
        durationFrames,
        easing,
        priority,
        hasExitTime,
        exitTime,
        interruptible,
        onTransitionSfx,
        _guard: compiledGuard,
      }));
    }
    this._sortedTransitions = Object.freeze(
      this._transitions.slice().sort((a, b) => (b.priority - a.priority) || (a.index - b.index)),
    );

    // 7. Bone-group layers
    this._layers = [];
    if (config.layers !== undefined && config.layers !== null) {
      if (!Array.isArray(config.layers)) {
        throw new TypeError('MotionStateMachine.layers must be an array');
      }
      for (let i = 0; i < config.layers.length; i += 1) {
        const l = config.layers[i];
        if (!isPlainObject(l)) {
          throw new TypeError(`layers[${i}] must be a plain object`);
        }
        const boneGroup = l.boneGroup !== undefined ? nfc(l.boneGroup).trim() : 'all';
        if (!Object.hasOwn(STICK_BONE_GROUPS, boneGroup)) {
          throw new RangeError(
            `Unknown boneGroup "${boneGroup}" in layers[${i}]; expected one of: ${Object.keys(STICK_BONE_GROUPS).join(', ')}`,
          );
        }
        const mode = l.mode !== undefined ? nfc(l.mode).trim() : 'override';
        if (!LAYER_MODE_SET.has(mode)) {
          throw new RangeError(`Invalid layer mode "${mode}" in layers[${i}]; expected 'override' or 'additive'`);
        }
        const weight = l.weight !== undefined ? assertUnitInterval(l.weight, `layers[${i}].weight`) : 1;
        const blendTreeId = l.blendTreeId !== undefined && l.blendTreeId !== null
          ? assertNonEmptyId(l.blendTreeId, `layers[${i}].blendTreeId`)
          : null;
        if (blendTreeId && !this._blendTrees.has(blendTreeId)) {
          throw new RangeError(`layers[${i}].blendTreeId "${blendTreeId}" does not exist in blendTrees`);
        }
        this._layers.push(Object.freeze({
          id: l.id !== undefined ? assertNonEmptyId(l.id, `layers[${i}].id`) : `layer_${i}`,
          enabled: l.enabled !== false,
          boneGroup,
          mode,
          weight,
          pose: l.pose !== undefined
            ? Object.freeze(normalizePoseMap(l.pose, `layers[${i}].pose`, { fillDefaults: false }))
            : undefined,
          pose3d: l.pose3d !== undefined
            ? deepFreeze(normalizePose3DMap(l.pose3d, `layers[${i}].pose3d`, { fillDefaults: false }))
            : undefined,
          blendTreeId,
          clipId: l.clipId !== undefined && l.clipId !== null ? assertNonEmptyId(l.clipId, `layers[${i}].clipId`) : null,
          actionId: l.actionId !== undefined && l.actionId !== null ? assertNonEmptyId(l.actionId, `layers[${i}].actionId`) : null,
          expression: l.expression !== undefined && l.expression !== null
            ? assertValidExpression(l.expression, `layers[${i}].expression`)
            : null,
        }));
      }
    }

    // 8. Timeline parameter/trigger events
    this._events = [];
    if (config.events !== undefined && config.events !== null) {
      if (!Array.isArray(config.events)) {
        throw new TypeError('MotionStateMachine.events must be an array');
      }
      for (let i = 0; i < config.events.length; i += 1) {
        const ev = config.events[i];
        if (!isPlainObject(ev)) {
          throw new TypeError(`events[${i}] must be a plain object`);
        }
        const frame = assertNonNegInt(ev.frame, `events[${i}].frame`);
        const type = typeof ev.type === 'string' ? nfc(ev.type).trim() : '';
        if (!EVENT_TYPE_SET.has(type)) {
          throw new RangeError(`events[${i}].type must be 'setParam' or 'trigger', got "${type}"`);
        }
        const name = assertNonEmptyId(ev.name, `events[${i}].name`);
        if (type === 'trigger' && declaredTriggerSet && !declaredTriggerSet.has(name)) {
          throw new RangeError(`events[${i}].name "${name}" is not declared in triggers`);
        }
        const normalizedEv = { frame, type, name };
        if (type === 'setParam') {
          normalizedEv.value = assertParamValue(ev.value, `events[${i}].value`);
        }
        this._events.push(Object.freeze(normalizedEv));
      }
    }

    this._baked = false;
    this._tape = Object.freeze([]);
    this._audioCues = Object.freeze([]);
  }

  _getStateDurationFrames(state) {
    if (state.durationFrames !== null) return state.durationFrames;
    if (state.clipId && this._clips.map.has(state.clipId)) {
      const def = this._clips.map.get(state.clipId);
      const d = def?.durationFrames ?? def?.defaultDurationFrames;
      if (Number.isInteger(d) && d >= 1) return d;
    }
    if (state.actionId && this._actions.map.has(state.actionId)) {
      const def = this._actions.map.get(state.actionId);
      const d = def?.defaultDurationFrames ?? def?.durationFrames;
      if (Number.isInteger(d) && d >= 1) return d;
    }
    return 60;
  }

  _sampleClipOrAction(clipId, actionId, localFrame, loop, speed, durationOverride = null) {
    if (clipId) {
      let resolved = false;
      if (this._clips.fn) {
        const res = this._clips.fn(clipId, localFrame, { loop, speed, fps: this.fps });
        if (res && typeof res === 'object') {
          if (res.skipped === true) return null;
          resolved = true;
          const hasExpr = res.expression !== undefined && res.expression !== null;
          return {
            pose: res.pose ? normalizePoseMap(res.pose, `clips.${clipId}.pose`, { fillDefaults: true }) : { ...STICK_POSES.idle },
            pose3d: res.pose3d ? normalizePose3DMap(res.pose3d, `clips.${clipId}.pose3d`, { fillDefaults: true }) : null,
            expression: hasExpr ? res.expression : 'neutral',
            hasExplicitPose: Boolean(res.pose),
            hasExplicitExpression: hasExpr,
          };
        }
      }
      if (!resolved && this._clips.map.has(clipId)) {
        const def = this._clips.map.get(clipId);
        const dur = Math.max(1, durationOverride ?? def?.durationFrames ?? def?.defaultDurationFrames ?? 60);
        let u = (localFrame * speed) / dur;
        u = loop ? u - Math.floor(u) : clamp(u, 0, 1);
        return sampleKeyframeClipAtU(def, u);
      }
      if (!resolved) {
        throw new RangeError(`Unresolved clipId "${clipId}" in MotionStateMachine "${this.id}"`);
      }
    }
    if (actionId) {
      let resolved = false;
      if (this._actions.fn) {
        const res = this._actions.fn(actionId, localFrame, { loop, speed, fps: this.fps });
        if (res && typeof res === 'object') {
          if (res.skipped === true) return null;
          resolved = true;
          const hasExpr = res.expression !== undefined && res.expression !== null;
          return {
            pose: res.pose ? normalizePoseMap(res.pose, `actions.${actionId}.pose`, { fillDefaults: true }) : { ...STICK_POSES.idle },
            pose3d: res.pose3d ? normalizePose3DMap(res.pose3d, `actions.${actionId}.pose3d`, { fillDefaults: true }) : null,
            expression: hasExpr ? res.expression : 'neutral',
            hasExplicitPose: Boolean(res.pose),
            hasExplicitExpression: hasExpr,
          };
        }
      }
      if (!resolved && this._actions.map.has(actionId)) {
        const def = this._actions.map.get(actionId);
        const dur = Math.max(1, durationOverride ?? def?.defaultDurationFrames ?? def?.durationFrames ?? 60);
        let u = (localFrame * speed) / dur;
        u = loop ? u - Math.floor(u) : clamp(u, 0, 1);
        return sampleKeyframeClipAtU(def, u);
      }
      if (!resolved) {
        throw new RangeError(`Unresolved actionId "${actionId}" in MotionStateMachine "${this.id}"`);
      }
    }
    return null;
  }

  _evalSingleStatePose(state, frame, stateStartFrame, params) {
    const localFrame = Math.max(0, frame - stateStartFrame);
    const speed = state.speed ?? 1;
    const loop = state.loop !== false;
    let sampled = null;
    let hasExplicitPose = false;
    let hasExplicitExpression = false;

    if (state.blendTreeId) {
      const tree = this._blendTrees.get(state.blendTreeId);
      sampled = evaluateBlendTree(tree, params, (stop) => {
        const stopSpeed = stop.speed !== undefined ? speed * stop.speed : speed;
        const res = this._sampleClipOrAction(stop.clipId, stop.actionId, localFrame, loop, stopSpeed, state.durationFrames);
        return res === null && (stop.clipId || stop.actionId) ? { skipped: true } : res;
      });
      hasExplicitPose = Boolean(sampled.hasExplicitPose || state.pose);
      hasExplicitExpression = Boolean(state.expression !== null || sampled.hasExplicitExpression);
    } else if (state.clipId || state.actionId) {
      sampled = this._sampleClipOrAction(state.clipId, state.actionId, localFrame, loop, speed, state.durationFrames);
      hasExplicitPose = Boolean((sampled && sampled.hasExplicitPose !== false) || state.pose);
      hasExplicitExpression = Boolean(state.expression !== null || (sampled && sampled.hasExplicitExpression !== false));
    } else {
      hasExplicitPose = state.pose !== null;
      hasExplicitExpression = state.expression !== null;
    }

    const pose = state.pose && !state.blendTreeId && (!sampled || sampled.hasExplicitPose === false)
      ? clonePose(state.pose)
      : (sampled && sampled.hasExplicitPose !== false
        ? clonePose(sampled.pose)
        : (state.pose ? clonePose(state.pose) : clonePose(STICK_POSES.idle)));
    const pose3d = sampled?.pose3d
      ? clonePose3D(sampled.pose3d)
      : (state.pose3d ? clonePose3D(state.pose3d) : null);
    const expression = state.expression ?? (sampled && sampled.hasExplicitExpression !== false ? sampled.expression : null) ?? 'neutral';

    return { pose, pose3d, expression, hasExplicitPose, hasExplicitExpression };
  }

  _evalBlendedFrame(state, stateStartFrame, activeBlend, params, frame) {
    const toEval = this._evalSingleStatePose(state, frame, stateStartFrame, params);
    if (!activeBlend) return { ...toEval, rawU: null };

    const rawU = activeBlend.durationFrames > 0
      ? clamp((frame - activeBlend.startFrame) / activeBlend.durationFrames, 0, 1)
      : 1;
    if (rawU >= 1) return { ...toEval, rawU: 1 };

    let fromEval;
    if (activeBlend.fromSnapshot) {
      fromEval = activeBlend.fromSnapshot;
    } else {
      const fromState = this._stateMap.get(activeBlend.fromStateId);
      const fromParams = activeBlend.fromParams || params;
      fromEval = this._evalSingleStatePose(fromState, activeBlend.fromExitFrame, activeBlend.fromStartFrame, fromParams);
    }

    const easeFn = resolveEasing(activeBlend.easing);
    const w = rawU <= 0 ? 0 : easeFn(rawU);
    const pickTo = rawU >= 0.5;

    return {
      pose: lerpPoses(fromEval.pose, toEval.pose, w),
      pose3d: lerpPoses3D(fromEval.pose3d, toEval.pose3d, w),
      expression: pickTo ? toEval.expression : fromEval.expression,
      hasExplicitPose: Boolean(fromEval.hasExplicitPose || toEval.hasExplicitPose),
      hasExplicitExpression: Boolean(pickTo ? toEval.hasExplicitExpression : fromEval.hasExplicitExpression),
      rawU,
    };
  }

  _applyLayers(baseEval, frame, stateStartFrame, params) {
    if (this._layers.length === 0 && !this.jointConstraints) {
      return baseEval;
    }
    const localFrame = Math.max(0, frame - stateStartFrame);
    let layerHasPose = false;
    let layerHasExpr = false;
    for (let i = 0; i < this._layers.length; i += 1) {
      const l = this._layers[i];
      if (!l.enabled || l.weight <= 0) continue;
      if (l.pose !== undefined) layerHasPose = true;
      if (l.expression !== null && l.mode === 'override' && l.weight >= 0.5) layerHasExpr = true;
    }
    const blended = blendMotionLayers(baseEval, this._layers, {
      jointConstraints: this.jointConstraints,
      layerResolver: (layer) => {
        if (layer.blendTreeId) {
          const tree = this._blendTrees.get(layer.blendTreeId);
          const btRes = evaluateBlendTree(tree, params, (stop) => {
            const res = this._sampleClipOrAction(stop.clipId, stop.actionId, localFrame, true, stop.speed ?? 1, null);
            return res === null && (stop.clipId || stop.actionId) ? { skipped: true } : res;
          });
          if (btRes.hasExplicitPose) layerHasPose = true;
          if (btRes.hasExplicitExpression && layer.mode === 'override' && layer.weight >= 0.5) layerHasExpr = true;
          return btRes;
        }
        if (layer.clipId || layer.actionId) {
          const res = this._sampleClipOrAction(layer.clipId, layer.actionId, localFrame, true, 1, null);
          if (res?.hasExplicitPose) layerHasPose = true;
          if (res?.hasExplicitExpression && layer.mode === 'override' && layer.weight >= 0.5) layerHasExpr = true;
          return res;
        }
        return null;
      },
    });
    return {
      ...blended,
      hasExplicitPose: Boolean(baseEval.hasExplicitPose || layerHasPose),
      hasExplicitExpression: Boolean(baseEval.hasExplicitExpression || layerHasExpr),
    };
  }

  /**
   * Simulate integer frames `0 .. durationFrames - 1` once into an immutable,
   * seek-safe transition tape and edge-triggered Foley audio cue list.
   */
  bake() {
    const eventsByFrame = new Map();
    for (let i = 0; i < this._events.length; i += 1) {
      const ev = this._events[i];
      if (ev.frame >= this.durationFrames) continue;
      let list = eventsByFrame.get(ev.frame);
      if (!list) {
        list = [];
        eventsByFrame.set(ev.frame, list);
      }
      list.push(ev);
    }

    const params = { ...this._initialParams };
    let currentState = this._initialState;
    let stateStartFrame = 0;
    let activeBlend = null;

    const segments = [];
    const audioCues = [];
    let cueSeq = 0;

    const emitCue = (frame, spec, reason, stateId, transitionId = null) => {
      if (!spec) return;
      const preset = resolveFoleyPreset(spec.preset);
      if (!preset) {
        throw new RangeError(`Unknown foley preset "${spec.preset}" during state machine bake`);
      }
      const key = `${this.id}:${this.seed}:${frame}:${reason}:${stateId}:${transitionId ?? ''}:${preset}:${cueSeq}`;
      cueSeq += 1;
      const cue = {
        key,
        frame,
        timeSec: normZero(frame / this.fps),
        preset,
        gain: spec.gain,
        pitch: spec.pitch,
        pan: spec.pan,
        seed: deriveSeed(this.seed, key),
        reason,
        stateId,
      };
      if (transitionId) cue.transitionId = transitionId;
      const frozenCue = Object.freeze(cue);
      if (EXPLICIT_PAN_SPECS.has(spec)) EXPLICIT_PAN_CUES.add(frozenCue);
      audioCues.push(frozenCue);
    };

    emitCue(0, currentState.onEnterSfx, 'enter', currentState.id);

    const freezeActiveBlend = (b) => {
      if (!b) return null;
      return Object.freeze({
        fromStateId: b.fromStateId,
        fromStartFrame: b.fromStartFrame,
        fromExitFrame: b.fromExitFrame,
        fromParams: b.fromParams ? Object.freeze({ ...b.fromParams }) : null,
        fromSnapshot: b.fromSnapshot
          ? Object.freeze({
              pose: Object.freeze(clonePose(b.fromSnapshot.pose)),
              pose3d: b.fromSnapshot.pose3d ? deepFreeze(clonePose3D(b.fromSnapshot.pose3d)) : null,
              expression: b.fromSnapshot.expression,
              hasExplicitPose: Boolean(b.fromSnapshot.hasExplicitPose),
              hasExplicitExpression: Boolean(b.fromSnapshot.hasExplicitExpression),
            })
          : null,
        toStateId: b.toStateId,
        transitionId: b.transitionId,
        startFrame: b.startFrame,
        durationFrames: b.durationFrames,
        easing: b.easing,
        interruptible: b.interruptible,
      });
    };

    let openSeg = null;
    let prevSig = null;

    for (let f = 0; f < this.durationFrames; f += 1) {
      const prevParams = { ...params };
      let changed = false;
      const activeTriggers = new Set();

      const frameEvents = eventsByFrame.get(f);
      if (frameEvents) {
        for (let i = 0; i < frameEvents.length; i += 1) {
          const ev = frameEvents[i];
          if (ev.type === 'setParam') {
            if (!Object.hasOwn(params, ev.name) || !Object.is(params[ev.name], ev.value)) {
              params[ev.name] = ev.value;
              changed = true;
            }
          } else if (ev.type === 'trigger') {
            activeTriggers.add(ev.name);
          }
        }
      }

      if (activeBlend && f - activeBlend.startFrame >= activeBlend.durationFrames) {
        activeBlend = null;
        changed = true;
      }

      let chainCount = 0;
      while (chainCount < this.maxTransitionsPerFrame) {
        const canInterrupt = !activeBlend || activeBlend.interruptible === true;
        if (!canInterrupt) break;

        let matched = null;
        for (let i = 0; i < this._sortedTransitions.length; i += 1) {
          const tr = this._sortedTransitions[i];
          if (tr.from !== '*' && tr.from !== currentState.id) continue;
          if (tr.from === '*' && tr.to === currentState.id) continue;
          if (tr.from === currentState.id && tr.to === currentState.id && !tr.trigger && tr.durationFrames === 0) continue;

          if (tr.hasExitTime) {
            const stDur = this._getStateDurationFrames(currentState);
            const progress = ((f - stateStartFrame) * (currentState.speed ?? 1)) / Math.max(1, stDur);
            if (progress < tr.exitTime - 1e-9) continue;
          }

          if (tr.trigger !== null && !activeTriggers.has(tr.trigger)) continue;

          let guardPass;
          try {
            guardPass = tr._guard.evaluate(params);
          } catch (err) {
            const ErrorCtor = err instanceof RangeError
              ? RangeError
              : (err instanceof SyntaxError
                ? SyntaxError
                : (err instanceof TypeError ? TypeError : Error));
            throw new ErrorCtor(
              `Guard evaluation failed at frame ${f} in transition "${tr.id}": ${err?.message ?? String(err)}`,
              { cause: err },
            );
          }
          if (!guardPass) continue;
          matched = tr;
          break;
        }

        if (!matched) break;

        if (matched.trigger !== null) {
          activeTriggers.delete(matched.trigger);
        }

        const prevState = currentState;
        const prevStartFrame = stateStartFrame;
        const targetState = this._stateMap.get(matched.to);

        emitCue(f, prevState.onExitSfx, 'exit', prevState.id, matched.id);
        emitCue(f, matched.onTransitionSfx, 'transition', targetState.id, matched.id);
        emitCue(f, targetState.onEnterSfx, 'enter', targetState.id, matched.id);

        if (matched.durationFrames > 0) {
          const exitParams = chainCount > 0 ? params : prevParams;
          const fromSnapshot = activeBlend
            ? this._evalBlendedFrame(prevState, prevStartFrame, activeBlend, exitParams, f)
            : null;
          activeBlend = {
            fromStateId: prevState.id,
            fromStartFrame: prevStartFrame,
            fromExitFrame: f,
            fromParams: Object.freeze({ ...exitParams }),
            fromSnapshot: fromSnapshot
              ? {
                  pose: fromSnapshot.pose,
                  pose3d: fromSnapshot.pose3d,
                  expression: fromSnapshot.expression,
                  hasExplicitPose: fromSnapshot.hasExplicitPose,
                  hasExplicitExpression: fromSnapshot.hasExplicitExpression,
                }
              : null,
            toStateId: targetState.id,
            transitionId: matched.id,
            startFrame: f,
            durationFrames: matched.durationFrames,
            easing: matched.easing,
            interruptible: matched.interruptible,
          };
          currentState = targetState;
          stateStartFrame = f;
          changed = true;
          break;
        }

        activeBlend = null;
        currentState = targetState;
        stateStartFrame = f;
        changed = true;
        chainCount += 1;
      }

      if (currentState.footPlantSfx) {
        const cycleDur = this._getStateDurationFrames(currentState);
        const rawLocal = f - stateStartFrame;
        if (footPlantMatches(currentState.footPlantSfx, rawLocal, cycleDur, currentState.speed ?? 1, currentState.loop !== false)) {
          emitCue(f, currentState.footPlantSfx, 'footPlant', currentState.id);
        }
      }

      const segSig = changed || !openSeg
        ? `${currentState.id}|${stateStartFrame}|${activeBlend ? `${activeBlend.transitionId}@${activeBlend.startFrame}` : 'none'}`
        : prevSig;

      if (!openSeg || changed || segSig !== prevSig) {
        if (openSeg) {
          segments.push(Object.freeze(openSeg));
        }
        openSeg = {
          startFrame: f,
          endFrame: f,
          stateId: currentState.id,
          stateStartFrame,
          activeBlend: freezeActiveBlend(activeBlend),
          params: Object.freeze({ ...params }),
        };
        prevSig = segSig;
      } else {
        openSeg.endFrame = f;
      }
    }

    if (openSeg) {
      segments.push(Object.freeze(openSeg));
    }

    this._tape = Object.freeze(segments);
    this._audioCues = Object.freeze(audioCues);
    this._baked = true;
    return this;
  }

  _findSegmentBinary(frame) {
    const segs = this._tape;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const seg = segs[mid];
      if (frame < seg.startFrame) {
        hi = mid - 1;
      } else if (frame > seg.endFrame) {
        lo = mid + 1;
      } else {
        return seg;
      }
    }
    return segs[segs.length - 1];
  }

  /**
   * Pure O(log K) seek-safe evaluation at integer `frame`.
   */
  evaluateAtFrame(frame, opts = {}) {
    if (typeof frame !== 'number' || !Number.isFinite(frame)) {
      throw new TypeError(`MotionStateMachine.evaluateAtFrame frame must be a finite number, got ${frame}`);
    }
    if (!this._baked) this.bake();
    if (opts.strict === true && (frame < 0 || frame > this.durationFrames - 1)) {
      throw new RangeError(
        `MotionStateMachine.evaluateAtFrame frame ${frame} out of bounds [0, ${this.durationFrames - 1}]`,
      );
    }
    const f = normZero(clamp(Math.round(frame), 0, this.durationFrames - 1));
    const seg = this._findSegmentBinary(f);
    const state = this._stateMap.get(seg.stateId);
    const blended = this._evalBlendedFrame(state, seg.stateStartFrame, seg.activeBlend, seg.params, f);
    const layered = this._applyLayers(
      {
        pose: blended.pose,
        pose3d: blended.pose3d,
        expression: blended.expression,
        hasExplicitPose: blended.hasExplicitPose,
        hasExplicitExpression: blended.hasExplicitExpression,
      },
      f,
      seg.stateStartFrame,
      seg.params,
    );

    return {
      frame: f,
      timeSec: normZero(f / this.fps),
      stateId: seg.stateId,
      previousStateId: seg.activeBlend?.fromStateId ?? null,
      transitionId: seg.activeBlend?.transitionId ?? null,
      transitionProgress: blended.rawU,
      pose: layered.pose,
      pose3d: layered.pose3d,
      expression: layered.expression,
      hasExplicitPose: layered.hasExplicitPose,
      hasExplicitExpression: layered.hasExplicitExpression,
      params: { ...seg.params },
    };
  }

  /**
   * Register each pre-baked edge-triggered Foley cue once onto a Timeline or AudioEventGraph bridge.
   */
  bindAudioCues(timelineOrAudio, opts = {}) {
    const hasSfx = typeof timelineOrAudio?.sfx === 'function';
    const hasAddSfx = typeof timelineOrAudio?.addSfx === 'function';
    if (!timelineOrAudio || (!hasSfx && !hasAddSfx)) {
      throw new TypeError('bindAudioCues requires a Timeline or audio bridge with sfx()/addSfx()');
    }
    if (!this._baked) this.bake();

    let seen = BOUND_CUE_KEYS.get(timelineOrAudio);
    if (!seen) {
      seen = new Set();
      BOUND_CUE_KEYS.set(timelineOrAudio, seen);
    }

    const startTime = opts.startTime !== undefined ? assertFinite(opts.startTime, 'bindAudioCues.startTime') : 0;
    if (startTime < 0) {
      throw new RangeError(`bindAudioCues.startTime must be >= 0, got ${startTime}`);
    }
    const volumeScale = opts.volumeScale !== undefined ? assertFinite(opts.volumeScale, 'bindAudioCues.volumeScale') : 1;
    if (volumeScale < 0 || volumeScale > 2) {
      throw new RangeError(`bindAudioCues.volumeScale must be in [0, 2], got ${volumeScale}`);
    }
    const panOverride = opts.pan !== undefined ? clamp(assertFinite(opts.pan, 'bindAudioCues.pan'), -1, 1) : null;
    const target = opts.target ?? undefined;
    let added = 0;
    let skipped = 0;

    for (let i = 0; i < this._audioCues.length; i += 1) {
      const cue = this._audioCues[i];
      const dedupeKey = `${cue.key}@${startTime}`;
      if (seen.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      seen.add(dedupeKey);
      const gain = clamp(cue.gain * volumeScale, 0, 2);
      const scheduledTime = normZero(startTime + cue.timeSec);
      const payload = {
        id: startTime === 0 ? cue.key : dedupeKey,
        preset: cue.preset,
        volume: gain,
        gain,
        pitch: cue.pitch,
        seed: cue.seed,
        label: `${this.id}:${cue.reason}:${cue.stateId}`,
      };
      if (panOverride !== null) {
        payload.pan = panOverride;
      } else if (EXPLICIT_PAN_CUES.has(cue)) {
        payload.pan = cue.pan;
      }
      if (hasSfx) {
        timelineOrAudio.sfx(payload, scheduledTime, target ? { target } : undefined);
      } else {
        if (target !== undefined) payload.target = target;
        timelineOrAudio.addSfx(payload, scheduledTime);
      }
      added += 1;
    }

    return { added, skipped, total: this._audioCues.length };
  }

  /**
   * Apply evaluated state-machine pose and expression cleanly onto either a 2D `StickCharacterRig`
   * or a 3D `CharacterRig3D`.
   */
  applyToRig(rig, frame, opts = {}) {
    if (!rig || typeof rig !== 'object' || typeof rig.setPose !== 'function') {
      throw new TypeError('applyToRig requires a StickCharacterRig or CharacterRig3D instance');
    }
    if (!RIG_SHOW_EXPR_SNAPSHOTS.has(rig)) {
      const initShow = rig._initialState && rig._initialState.showExpression !== undefined
        ? Boolean(rig._initialState.showExpression)
        : Boolean(rig.showExpression);
      RIG_SHOW_EXPR_SNAPSHOTS.set(rig, initShow);
    }
    const baseShowExpression = RIG_SHOW_EXPR_SNAPSHOTS.get(rig);
    const evaluated = this.evaluateAtFrame(frame, opts);
    const is3D = Boolean(rig.pose3d && typeof rig.pose3d === 'object');

    if (is3D) {
      rig.setPose(evaluated.pose, evaluated.pose3d || createZeroPose3D());
      if (evaluated.expression) {
        rig.expression = evaluated.expression;
        rig.showExpression = opts.showExpression !== undefined
          ? Boolean(opts.showExpression)
          : Boolean(baseShowExpression || evaluated.expression !== 'neutral');
      } else {
        rig.showExpression = opts.showExpression !== undefined ? Boolean(opts.showExpression) : baseShowExpression;
      }
    } else {
      rig.setPose(evaluated.pose, { preserveIk: opts.preserveIk !== false });
      if (evaluated.expression) {
        const shouldShow = opts.showExpression !== undefined
          ? Boolean(opts.showExpression)
          : Boolean(baseShowExpression || evaluated.expression !== 'neutral');
        if (typeof rig.setExpression === 'function') {
          rig.setExpression(evaluated.expression, { showExpression: shouldShow });
        } else {
          rig.expression = evaluated.expression;
          rig.showExpression = shouldShow;
        }
      } else {
        rig.showExpression = opts.showExpression !== undefined ? Boolean(opts.showExpression) : baseShowExpression;
      }
    }

    return evaluated;
  }

  /**
   * Bind deterministic frame evaluation and edge-triggered audio cues onto a Timeline.
   */
  bindToRig(rig, timeline, opts = {}) {
    if (!rig || typeof rig !== 'object' || typeof rig.setPose !== 'function') {
      throw new TypeError('bindToRig requires a StickCharacterRig or CharacterRig3D instance');
    }
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('bindToRig requires a Timeline instance');
    }
    if (!this._baked) this.bake();

    const startTime = opts.startTime !== undefined ? assertFinite(opts.startTime, 'bindToRig.startTime') : 0;
    if (startTime < 0) {
      throw new RangeError(`bindToRig.startTime must be >= 0, got ${startTime}`);
    }
    const durationSec = Math.max(1 / this.fps, this.durationFrames / this.fps);
    timeline.action(
      startTime,
      durationSec,
      (localP, t) => {
        const effT = Number.isFinite(t) ? t : startTime + localP * durationSec;
        const f = clamp(Math.round((effT - startTime) * this.fps), 0, this.durationFrames - 1);
        this.applyToRig(rig, f, opts);
      },
      { target: rig, label: `state_machine:${this.id}` },
    );

    if (opts.bindAudio !== false) {
      this.bindAudioCues(timeline, { ...opts, startTime, target: opts.target ?? rig });
    }
    return this;
  }

  getTape() {
    if (!this._baked) this.bake();
    return this._tape;
  }

  getAudioCues() {
    if (!this._baked) this.bake();
    return this._audioCues;
  }

  toJSON() {
    const serializeSfx = (spec) => {
      const out = { ...spec };
      if (!EXPLICIT_PAN_SPECS.has(spec)) delete out.pan;
      return out;
    };
    return {
      id: this.id,
      fps: this.fps,
      durationFrames: this.durationFrames,
      maxTransitionsPerFrame: this.maxTransitionsPerFrame,
      seed: this.seed,
      params: { ...this._initialParams },
      ...(this.jointConstraints ? { jointConstraints: JSON.parse(JSON.stringify(this.jointConstraints)) } : {}),
      ...(this._declaredTriggers ? { triggers: [...this._declaredTriggers] } : {}),
      states: this._states.map((st) => ({
        id: st.id,
        label: st.label,
        isInitial: st.isInitial,
        ...(st.pose ? { pose: clonePose(st.pose) } : {}),
        ...(st.pose3d ? { pose3d: clonePose3D(st.pose3d) } : {}),
        ...(st.clipId ? { clipId: st.clipId } : {}),
        ...(st.actionId ? { actionId: st.actionId } : {}),
        ...(st.blendTreeId ? { blendTreeId: st.blendTreeId } : {}),
        ...(st.expression ? { expression: st.expression } : {}),
        loop: st.loop,
        speed: st.speed,
        ...(st.durationFrames !== null ? { durationFrames: st.durationFrames } : {}),
        ...(st.onEnterSfx ? { onEnterSfx: serializeSfx(st.onEnterSfx) } : {}),
        ...(st.onExitSfx ? { onExitSfx: serializeSfx(st.onExitSfx) } : {}),
        ...(st.footPlantSfx ? { footPlantSfx: serializeSfx(st.footPlantSfx) } : {}),
      })),
      transitions: this._transitions.map((tr) => ({
        id: tr.id,
        from: tr.from,
        to: tr.to,
        condition: tr.condition,
        ...(tr.trigger ? { trigger: tr.trigger } : {}),
        durationFrames: tr.durationFrames,
        easing: tr.easing,
        priority: tr.priority,
        hasExitTime: tr.hasExitTime,
        exitTime: tr.exitTime,
        interruptible: tr.interruptible,
        ...(tr.onTransitionSfx ? { onTransitionSfx: serializeSfx(tr.onTransitionSfx) } : {}),
      })),
      ...(this._blendTrees.size > 0
        ? { blendTrees: [...this._blendTrees.values()].map((bt) => JSON.parse(JSON.stringify(bt))) }
        : {}),
      ...(this._layers.length > 0
        ? { layers: this._layers.map((l) => JSON.parse(JSON.stringify(l))) }
        : {}),
      ...(this._events.length > 0
        ? { events: this._events.map((e) => ({ ...e })) }
        : {}),
    };
  }
}

export function createMotionStateMachine(config) {
  return new MotionStateMachine(config);
}

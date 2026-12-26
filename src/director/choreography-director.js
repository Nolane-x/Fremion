/**
 * Multi-Actor Choreography & Blocking Director (`ChoreographyDirector`) — Wave 13 Milestone 5 (`W13-M5` / `ADR-071`)
 *
 * - 100% browser-safe pure JS ESM (zero platform built-ins, studio, render, or external deps).
 * - Strictly integer-frame deterministic and seek-invariant (`0 -> 600 -> 120 -> 600` bit-identical).
 * - Orchestrates `>= 1` actors (`StickCharacterRig` 2D and/or `CharacterRig3D` 3D) across `beat` / `chapter` timelines.
 * - Collision-free iterative personal-space repulsion solver guaranteeing `>= minSeparation` (seeded tie-break for coincident anchors).
 * - Sightline framing, natural facing, call-and-response weight transfers, and lagged reaction delay.
 * - Spatialized stereo Foley via `computeSpatialPan()` seamlessly projecting both 2D and 3D actors
 *   with WeakMap-deduped cue binding (zero double triggers on repeated seeks).
 */

import { clamp, lerp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { LAYOUT } from '../core/palette.js';
import { resolveFoleyPreset } from '../audio/foley.js';
import { computeSpatialPan } from '../audio/spatial.js';
import { world3DToRig2D } from '../primitives/character-rig-3d.js';
import {
  normalizeBehaviorIntent,
  evaluateBehaviorAtFrame,
  applyBehaviorToRig,
} from '../primitives/character-behavior.js';

export const DEFAULT_CHOREOGRAPHY_CONFIG = Object.freeze({
  fps: 60,
  durationFrames: 600,
  minSeparation: 110,
  maxIterations: 32,
  convergenceTol: 0.25,
  reactionDelayFrames: 8,
  width: LAYOUT.width,
  height: LAYOUT.height,
  maxPan: 0.85,
  worldToPxScale: 180,
  seed: 1337,
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DIRECTOR_OPT_KEYS = new Set([
  'actors',
  'beats',
  'chapters',
  'fps',
  'durationFrames',
  'minSeparation',
  'maxIterations',
  'convergenceTol',
  'reactionDelayFrames',
  'width',
  'height',
  'maxPan',
  'camera',
  'camera3d',
  'viewport',
  'worldToPxScale',
  'seed',
  'propTimeline',
  'propsById',
]);
const ACTOR_SPEC_KEYS = new Set([
  'id',
  'rig',
  'anchor',
  'locomotion',
  'behavior',
  'radius',
  'pinned',
  'weight',
  'space',
  'worldToPxScale',
  'initialFacing',
]);
const BEAT_KEYS = new Set([
  'id',
  'label',
  'startFrame',
  'endFrame',
  'speakerId',
  'focusTarget',
  'minSeparation',
  'actorAnchors',
  'actorMoods',
  'reactionDelayFrames',
  'weightTransfer',
  'cues',
]);
const CHAPTER_KEYS = new Set(['id', 'label', 'startFrame', 'endFrame']);
const CUE_KEYS = new Set(['id', 'actorId', 'frame', 'preset', 'volume', 'pitch', 'label']);
const SEPARATION_OPT_KEYS = new Set(['minSeparation', 'maxIterations', 'convergenceTol', 'seed', 'anchorPull', 'worldToPxScale']);
const SIGHTLINE_OPT_KEYS = new Set(['speakerId', 'focusTarget', 'reactionDelayFrames', 'defaultFacing']);
const AUDIO_TARGET_OPT_KEYS = new Set(['viewport', 'camera3d', 'width', 'height', 't', 'worldToPxScale']);
const BIND_AUDIO_OPT_KEYS = new Set(['volumeScale', 'includeFootsteps', 'includePropCues', 'includeBeatCues']);

const FOCUS_TARGET_INTERNAL_ID = '__beat_focus_target';
const BOUND_CHOREO_CUES = new WeakMap();

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function normZero(v) {
  return Object.is(v, -0) || Math.abs(v) < 1e-12 ? 0 : v;
}

function assertSafeId(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  const id = nfc(val).trim();
  if (!id) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  if (FORBIDDEN_KEYS.has(id)) {
    throw new TypeError(`Forbidden key "${id}" in ${label}`);
  }
  return id;
}

function assertPlainObject(val, label, allowedKeys = null) {
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(val).length > 0) {
    throw new TypeError(`Symbol keys are not allowed in ${label}`);
  }
  const names = Object.getOwnPropertyNames(val);
  for (let i = 0; i < names.length; i++) {
    const key = names[i];
    if (FORBIDDEN_KEYS.has(key)) {
      throw new TypeError(`Forbidden key "${key}" in ${label}`);
    }
    const desc = Object.getOwnPropertyDescriptor(val, key);
    if (!desc || !desc.enumerable) {
      throw new TypeError(`Non-enumerable own key "${key}" is not allowed in ${label}`);
    }
    if (allowedKeys && !allowedKeys.has(key)) {
      throw new RangeError(`Unknown key "${key}" in ${label}`);
    }
  }
  return val;
}

function assertFinite(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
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

function assertNonNegFinite(val, label) {
  const n = assertFinite(val, label);
  if (n < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return n;
}

function assertIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new RangeError(`${label} must be an integer in [${min}, ${max}], got ${val}`);
  }
  return val;
}

function isRig3D(obj) {
  return Boolean(obj && typeof obj === 'object' && (obj.type === 'CharacterRig3D' || typeof obj.getSocketWorld3D === 'function' || (Array.isArray(obj.position) && obj.position.length >= 3)));
}

function assertNoForbiddenOwnKeys(obj, label) {
  const proto = Object.getPrototypeOf(obj);
  if (proto === Object.prototype || proto === null) {
    if (Object.getOwnPropertySymbols(obj).length > 0) {
      throw new TypeError(`Symbol keys are not allowed in ${label}`);
    }
    const names = Object.getOwnPropertyNames(obj);
    for (let i = 0; i < names.length; i++) {
      const key = names[i];
      if (FORBIDDEN_KEYS.has(key)) {
        throw new TypeError(`Forbidden key "${key}" in ${label}`);
      }
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (!desc || !desc.enumerable) {
        throw new TypeError(`Non-enumerable own key "${key}" is not allowed in ${label}`);
      }
    }
  }
}

function assertActorObject(raw, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || ArrayBuffer.isView(raw)) {
    throw new TypeError(`${label} must be a plain object or actor rig`);
  }
  const proto = Object.getPrototypeOf(raw);
  const isPlain = proto === Object.prototype || proto === null;
  if (!isPlain) {
    const isBuiltIn = raw instanceof Date
      || raw instanceof RegExp
      || raw instanceof Map
      || raw instanceof Set
      || raw instanceof WeakMap
      || raw instanceof WeakSet
      || raw instanceof Error
      || raw instanceof ArrayBuffer
      || (typeof Promise !== 'undefined' && raw instanceof Promise);
    const isRigLike = raw.type === 'CharacterRig3D'
      || typeof raw.getSocketWorld3D === 'function'
      || typeof raw.getSocketWorldTransform === 'function'
      || typeof raw.getWorldPosition === 'function';
    if (isBuiltIn || !isRigLike) {
      throw new TypeError(`${label} must be a plain object or actor rig`);
    }
  } else {
    assertNoForbiddenOwnKeys(raw, label);
  }
}

function normalizePropsMap(raw, label) {
  if (raw === undefined || raw === null) return null;
  const out = new Map();
  if (raw instanceof Map) {
    for (const [k, v] of raw.entries()) {
      const pid = assertSafeId(k, label);
      if (out.has(pid)) throw new RangeError(`Duplicate NFC-normalized key "${pid}" in ${label}`);
      out.set(pid, v);
    }
    return out;
  }
  assertPlainObject(raw, label);
  for (const key of Object.getOwnPropertyNames(raw)) {
    const pid = assertSafeId(key, label);
    if (out.has(pid)) throw new RangeError(`Duplicate NFC-normalized key "${pid}" in ${label}`);
    out.set(pid, raw[key]);
  }
  return out;
}

function extractActorPoint(actor, worldToPxScale = 1, label = 'actor') {
  if (!actor || typeof actor !== 'object') {
    throw new TypeError(`${label} must be an object or coordinate array`);
  }
  if (Array.isArray(actor)) {
    if (actor.length < 2 || actor.length > 3) {
      throw new RangeError(`${label} array must have length 2 or 3, got ${actor.length}`);
    }
    const x = assertFinite(actor[0], `${label}[0]`);
    const y = assertFinite(actor[1], `${label}[1]`);
    const is3D = actor.length >= 3;
    const z = is3D ? assertFinite(actor[2], `${label}[2]`) : 0;
    return is3D
      ? { x: normZero(x * worldToPxScale), y: normZero(y * worldToPxScale), z: normZero(z * worldToPxScale), is3D: true }
      : { x, y, z: 0, is3D: false };
  }
  assertNoForbiddenOwnKeys(actor, label);
  if (Array.isArray(actor.position) && actor.position.length >= 3) {
    const x3 = assertFinite(actor.position[0], `${label}.position[0]`);
    const y3 = assertFinite(actor.position[1], `${label}.position[1]`);
    const z3 = assertFinite(actor.position[2], `${label}.position[2]`);
    return {
      x: normZero(x3 * worldToPxScale),
      y: normZero(y3 * worldToPxScale),
      z: normZero(z3 * worldToPxScale),
      is3D: true,
    };
  }
  if (typeof actor.getWorldPosition === 'function') {
    const wp = actor.getWorldPosition();
    return { x: assertFinite(wp.x, `${label}.x`), y: assertFinite(wp.y, `${label}.y`), z: 0, is3D: false };
  }
  const hasZ = actor.z !== undefined && actor.z !== null;
  const zVal = hasZ ? assertFinite(actor.z, `${label}.z`) : 0;
  return {
    x: assertFinite(actor.x ?? 0, `${label}.x`),
    y: assertFinite(actor.y ?? 0, `${label}.y`),
    z: zVal,
    is3D: Boolean(actor.is3D || actor.space === '3d'),
  };
}

function normalizeAnchor(raw, label, space) {
  if (Array.isArray(raw)) {
    if (raw.length < 2 || raw.length > 3) {
      throw new RangeError(`${label} array must have length 2 or 3`);
    }
    return {
      x: assertFinite(raw[0], `${label}[0]`),
      y: assertFinite(raw[1], `${label}[1]`),
      z: raw.length >= 3 ? assertFinite(raw[2], `${label}[2]`) : 0,
      is3D: raw.length >= 3 || space === '3d',
    };
  }
  assertPlainObject(raw, label, new Set(['x', 'y', 'z']));
  const x = assertFinite(raw.x, `${label}.x`);
  const y = assertFinite(raw.y, `${label}.y`);
  const z = raw.z !== undefined ? assertFinite(raw.z, `${label}.z`) : 0;
  return { x, y, z, is3D: space === '3d' };
}

/**
 * Resolve a `StickCharacterRig`, `CharacterRig3D`, `Node`, or `{ x, y }` actor into a
 * spatial audio target that `computeSpatialPan()` pans accurately (including off-center 3D actors).
 */
export function resolveActorAudioTarget(actor, opts = {}) {
  assertPlainObject(opts, 'resolveActorAudioTarget opts', AUDIO_TARGET_OPT_KEYS);
  if (!actor || typeof actor !== 'object') {
    return null;
  }
  const width = opts.width !== undefined ? assertPosFinite(opts.width, 'width') : LAYOUT.width;
  const height = opts.height !== undefined ? assertPosFinite(opts.height, 'height') : LAYOUT.height;
  const t = opts.t !== undefined ? assertFinite(opts.t, 't') : 0;
  const worldToPxScale = opts.worldToPxScale !== undefined
    ? assertPosFinite(opts.worldToPxScale, 'worldToPxScale')
    : DEFAULT_CHOREOGRAPHY_CONFIG.worldToPxScale;

  if (isRig3D(actor)) {
    const pos3 = Array.isArray(actor.position)
      ? [assertFinite(actor.position[0], 'actor.position[0]'), assertFinite(actor.position[1], 'actor.position[1]'), assertFinite(actor.position[2], 'actor.position[2]')]
      : [0, 0, 0];
    const vp = opts.viewport ?? null;
    const cam3d = opts.camera3d ?? null;
    if (vp && typeof vp.projectToWorld === 'function') {
      const p = vp.projectToWorld(pos3, t);
      return { x: normZero(p.x), y: normZero(p.y) };
    }
    if (vp && typeof vp.project === 'function') {
      const p = vp.project(pos3, t);
      return { x: normZero(p.x), y: normZero(p.y) };
    }
    if (cam3d && typeof cam3d.project === 'function') {
      const p = cam3d.project(pos3, t);
      return { x: normZero(p.x), y: normZero(p.y) };
    }
    const p2 = world3DToRig2D(pos3);
    return { x: normZero(p2.x * worldToPxScale), y: normZero(p2.y * worldToPxScale) };
  }

  return actor;
}

/**
 * Deterministic iterative personal-space repulsion solver guaranteeing `>= minSeparation`
 * across all actor pairs (2D `(x, y)` plane for 2D casts; horizontal ground plane `(x3, y3)`
 * preserving `z3` height for 3D actors).
 */
export function resolvePersonalSpaceSeparation(actors, opts = {}) {
  if (!Array.isArray(actors)) {
    throw new TypeError('resolvePersonalSpaceSeparation requires an actors array');
  }
  assertPlainObject(opts, 'resolvePersonalSpaceSeparation opts', SEPARATION_OPT_KEYS);

  const minSeparation = opts.minSeparation !== undefined
    ? assertNonNegFinite(opts.minSeparation, 'minSeparation')
    : DEFAULT_CHOREOGRAPHY_CONFIG.minSeparation;
  const maxIterations = opts.maxIterations !== undefined
    ? assertIntRange(opts.maxIterations, 1, 256, 'maxIterations')
    : DEFAULT_CHOREOGRAPHY_CONFIG.maxIterations;
  const convergenceTol = opts.convergenceTol !== undefined
    ? assertNonNegFinite(opts.convergenceTol, 'convergenceTol')
    : DEFAULT_CHOREOGRAPHY_CONFIG.convergenceTol;
  const seed = opts.seed !== undefined
    ? assertIntRange(opts.seed, 0, 0xffffffff, 'seed')
    : DEFAULT_CHOREOGRAPHY_CONFIG.seed;
  const anchorPull = opts.anchorPull !== undefined ? assertFinite(opts.anchorPull, 'anchorPull') : 0;
  if (anchorPull < 0 || anchorPull > 1) {
    throw new RangeError(`anchorPull must be in [0, 1], got ${anchorPull}`);
  }
  const worldToPxScale = opts.worldToPxScale !== undefined
    ? assertPosFinite(opts.worldToPxScale, 'worldToPxScale')
    : 1;

  const n = actors.length;
  const items = new Array(n);
  const seenIds = new Set();

  for (let i = 0; i < n; i++) {
    const raw = actors[i];
    assertActorObject(raw, `actors[${i}]`);
    const id = raw.id !== undefined ? assertSafeId(raw.id, `actors[${i}].id`) : `actor_${i}`;
    if (seenIds.has(id)) throw new RangeError(`Duplicate actor id "${id}" in resolvePersonalSpaceSeparation`);
    seenIds.add(id);

    const pos = extractActorPoint(raw, worldToPxScale, `actors[${i}]`);
    const radius = raw.radius !== undefined ? assertNonNegFinite(raw.radius, `actors[${i}].radius`) : 0;
    const weight = raw.weight !== undefined ? assertPosFinite(raw.weight, `actors[${i}].weight`) : 1;
    items[i] = {
      id,
      ax: pos.x,
      ay: pos.y,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      is3D: pos.is3D,
      radius,
      pinned: Boolean(raw.pinned),
      invWeight: raw.pinned ? 0 : 1 / weight,
    };
  }

  const pairDist = (a, b) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = (a.is3D && b.is3D) ? (b.z - a.z) : 0;
    return { dx, dy, dz, horizDist: Math.hypot(dx, dy), dist: Math.hypot(dx, dy, dz) };
  };

  // Reject impossible pinned-vs-pinned conflicts loudly.
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (items[i].pinned && items[j].pinned) {
        const req = Math.max(minSeparation, items[i].radius + items[j].radius);
        const { dist } = pairDist(items[i], items[j]);
        if (dist + convergenceTol < req) {
          throw new RangeError(
            `Pinned actors "${items[i].id}" and "${items[j].id}" violate minSeparation (${dist.toFixed(2)} < ${req})`,
          );
        }
      }
    }
  }

  let iterations = 0;
  let converged = true;

  if (n >= 2) {
    for (let iter = 0; iter < maxIterations; iter++) {
      iterations = iter + 1;
      let maxPen = 0;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = items[i];
          const b = items[j];
          const req = Math.max(minSeparation, a.radius + b.radius);
          const { dx, dy, horizDist, dist } = pairDist(a, b);
          if (dist < req) {
            const pen = req - dist;
            if (pen > maxPen) maxPen = pen;
            let nx;
            let ny;
            if (horizDist > 1e-9) {
              nx = dx / horizDist;
              ny = dy / horizDist;
            } else {
              // Deterministic seeded horizontal direction for coincident actors.
              const pairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
              const prng = createPrng(deriveSeed(seed, pairKey));
              const sign = a.id < b.id ? 1 : -1;
              const angle = (prng.next() * 0.2 - 0.1);
              nx = Math.cos(angle) * sign;
              ny = Math.sin(angle) * sign;
            }
            const invSum = a.invWeight + b.invWeight;
            if (invSum > 0) {
              // Push strictly in the horizontal plane so 3D vertical height `z` is never corrupted.
              const horizReq = (a.is3D && b.is3D && Math.abs(b.z - a.z) < req)
                ? Math.sqrt(Math.max(0, req * req - (b.z - a.z) * (b.z - a.z)))
                : req;
              const push = Math.max(0, horizReq - horizDist) + 1e-4;
              const wa = a.invWeight / invSum;
              const wb = b.invWeight / invSum;
              a.x -= nx * push * wa;
              a.y -= ny * push * wa;
              b.x += nx * push * wb;
              b.y += ny * push * wb;
            }
          }
        }
      }
      if (anchorPull > 0) {
        for (let i = 0; i < n; i++) {
          const it = items[i];
          if (it.pinned) continue;
          it.x = lerp(it.x, it.ax, anchorPull * 0.1);
          it.y = lerp(it.y, it.ay, anchorPull * 0.1);
        }
      }
      if (maxPen <= convergenceTol) {
        converged = true;
        break;
      }
      converged = false;
    }
  }

  let minObservedDistance = Infinity;
  let pairViolations = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = items[i];
      const b = items[j];
      const req = Math.max(minSeparation, a.radius + b.radius);
      const { dist } = pairDist(a, b);
      if (dist < minObservedDistance) minObservedDistance = dist;
      if (dist + convergenceTol < req) pairViolations++;
    }
  }

  const positions = Object.create(null);
  const displacements = Object.create(null);
  for (let i = 0; i < n; i++) {
    const it = items[i];
    positions[it.id] = it.is3D
      ? Object.freeze({ x: normZero(it.x), y: normZero(it.y), z: normZero(it.z) })
      : Object.freeze({ x: normZero(it.x), y: normZero(it.y) });
    displacements[it.id] = Object.freeze({
      dx: normZero(it.x - it.ax),
      dy: normZero(it.y - it.ay),
      magnitude: normZero(Math.hypot(it.x - it.ax, it.y - it.ay)),
    });
  }

  return Object.freeze({
    positions: Object.freeze(positions),
    displacements: Object.freeze(displacements),
    iterations,
    converged: converged && pairViolations === 0,
    minObservedDistance: n >= 2 ? normZero(minObservedDistance) : Infinity,
    pairViolations,
  });
}

/**
 * Compute natural sightline facing (`1 | -1`) and gaze target assignment per actor.
 */
export function computeActorSightlines(actors, opts = {}) {
  if (!Array.isArray(actors)) {
    throw new TypeError('computeActorSightlines requires an actors array');
  }
  assertPlainObject(opts, 'computeActorSightlines opts', SIGHTLINE_OPT_KEYS);

  const speakerId = opts.speakerId !== undefined && opts.speakerId !== null
    ? assertSafeId(opts.speakerId, 'computeActorSightlines opts.speakerId')
    : null;
  const focusTarget = opts.focusTarget ?? null;
  const reactionDelayFrames = opts.reactionDelayFrames !== undefined
    ? assertIntRange(opts.reactionDelayFrames, 0, 600, 'reactionDelayFrames')
    : DEFAULT_CHOREOGRAPHY_CONFIG.reactionDelayFrames;
  const defaultFacing = opts.defaultFacing === -1 ? -1 : 1;

  const byId = new Map();
  const parsed = actors.map((raw, i) => {
    assertActorObject(raw, `computeActorSightlines actors[${i}]`);
    const id = raw.id !== undefined ? assertSafeId(raw.id, `computeActorSightlines actors[${i}].id`) : `actor_${i}`;
    if (byId.has(id)) throw new RangeError(`Duplicate actor id "${id}" in computeActorSightlines`);
    const pos = extractActorPoint(raw, 1, `actors[${i}]`);
    const entry = { id, x: pos.x, y: pos.y };
    byId.set(id, entry);
    return entry;
  });

  const speaker = speakerId ? byId.get(speakerId) ?? null : null;
  if (focusTarget !== null && !Array.isArray(focusTarget)) {
    assertActorObject(focusTarget, 'focusTarget');
  }
  const focusPt = focusTarget ? extractActorPoint(focusTarget, 1, 'focusTarget') : null;
  const focusId = focusTarget && !Array.isArray(focusTarget) && focusTarget.id !== undefined && focusTarget.id !== null
    ? assertSafeId(focusTarget.id, 'focusTarget.id')
    : null;

  const out = Object.create(null);
  for (let i = 0; i < parsed.length; i++) {
    const me = parsed[i];
    let targetId = null;
    let targetPoint = null;
    let lookWeight = 0.7;
    let delay = reactionDelayFrames;

    if (speaker && me.id !== speaker.id) {
      targetId = speaker.id;
      targetPoint = { x: speaker.x, y: speaker.y };
      lookWeight = 1;
    } else if (speaker && me.id === speaker.id) {
      delay = 0;
      if (focusPt) {
        targetId = focusId;
        targetPoint = { x: focusPt.x, y: focusPt.y };
        lookWeight = 1;
      } else {
        // Speaker looks toward nearest listener.
        let best = null;
        let bestDist = Infinity;
        for (let j = 0; j < parsed.length; j++) {
          if (i === j) continue;
          const d = Math.hypot(parsed[j].x - me.x, parsed[j].y - me.y);
          if (d < bestDist) {
            bestDist = d;
            best = parsed[j];
          }
        }
        if (best) {
          targetId = best.id;
          targetPoint = { x: best.x, y: best.y };
          lookWeight = 0.9;
        }
      }
    } else if (focusPt) {
      targetId = focusId;
      targetPoint = { x: focusPt.x, y: focusPt.y };
      lookWeight = 1;
    } else if (parsed.length >= 2) {
      const other = parsed[(i + 1) % parsed.length];
      targetId = other.id;
      targetPoint = { x: other.x, y: other.y };
      lookWeight = 0.65;
    }

    let facing = defaultFacing;
    let distanceToTarget = 0;
    if (targetPoint) {
      const dx = targetPoint.x - me.x;
      const dy = targetPoint.y - me.y;
      distanceToTarget = normZero(Math.hypot(dx, dy));
      if (Math.abs(dx) > 1e-6) {
        facing = dx > 0 ? 1 : -1;
      }
    }

    out[me.id] = Object.freeze({
      id: me.id,
      facing,
      targetId,
      targetPoint: targetPoint ? Object.freeze(targetPoint) : null,
      lookWeight,
      reactionDelayFrames: delay,
      distanceToTarget,
    });
  }

  return Object.freeze(out);
}

/**
 * Multi-actor blocking & staging director pre-baking collision-free positions,
 * sightlines, call-and-response weights, behavior overlays, and stereo spatial Foley.
 */
export class ChoreographyDirector {
  constructor(opts = {}) {
    assertPlainObject(opts, 'ChoreographyDirector opts', DIRECTOR_OPT_KEYS);

    const rawActors = opts.actors;
    if (!Array.isArray(rawActors) || rawActors.length === 0) {
      throw new RangeError('ChoreographyDirector requires a non-empty actors array');
    }

    this.fps = opts.fps !== undefined ? assertPosFinite(opts.fps, 'fps') : DEFAULT_CHOREOGRAPHY_CONFIG.fps;
    this.durationFrames = opts.durationFrames !== undefined
      ? assertIntRange(opts.durationFrames, 1, 360000, 'durationFrames')
      : DEFAULT_CHOREOGRAPHY_CONFIG.durationFrames;
    this.minSeparation = opts.minSeparation !== undefined
      ? assertNonNegFinite(opts.minSeparation, 'minSeparation')
      : DEFAULT_CHOREOGRAPHY_CONFIG.minSeparation;
    this.maxIterations = opts.maxIterations !== undefined
      ? assertIntRange(opts.maxIterations, 1, 256, 'maxIterations')
      : DEFAULT_CHOREOGRAPHY_CONFIG.maxIterations;
    this.convergenceTol = opts.convergenceTol !== undefined
      ? assertNonNegFinite(opts.convergenceTol, 'convergenceTol')
      : DEFAULT_CHOREOGRAPHY_CONFIG.convergenceTol;
    this.reactionDelayFrames = opts.reactionDelayFrames !== undefined
      ? assertIntRange(opts.reactionDelayFrames, 0, 600, 'reactionDelayFrames')
      : DEFAULT_CHOREOGRAPHY_CONFIG.reactionDelayFrames;
    this.width = opts.width !== undefined ? assertPosFinite(opts.width, 'width') : DEFAULT_CHOREOGRAPHY_CONFIG.width;
    this.height = opts.height !== undefined ? assertPosFinite(opts.height, 'height') : DEFAULT_CHOREOGRAPHY_CONFIG.height;
    this.maxPan = opts.maxPan !== undefined ? assertFinite(opts.maxPan, 'maxPan') : DEFAULT_CHOREOGRAPHY_CONFIG.maxPan;
    if (this.maxPan <= 0 || this.maxPan > 1) {
      throw new RangeError(`maxPan must be in (0, 1], got ${this.maxPan}`);
    }
    this.worldToPxScale = opts.worldToPxScale !== undefined
      ? assertPosFinite(opts.worldToPxScale, 'worldToPxScale')
      : DEFAULT_CHOREOGRAPHY_CONFIG.worldToPxScale;
    this.seed = opts.seed !== undefined
      ? assertIntRange(opts.seed, 0, 0xffffffff, 'seed')
      : DEFAULT_CHOREOGRAPHY_CONFIG.seed;
    this._camera = opts.camera ?? null;
    this._camera3d = opts.camera3d ?? null;
    this._viewport = opts.viewport ?? null;
    if (opts.propTimeline !== undefined && opts.propTimeline !== null && typeof opts.propTimeline.applyToProps !== 'function') {
      throw new TypeError('ChoreographyDirector.propTimeline must expose applyToProps()');
    }
    this._propTimeline = opts.propTimeline ?? null;
    this._propsById = normalizePropsMap(opts.propsById, 'ChoreographyDirector.propsById');

    // Validate actors.
    this._actors = [];
    this._actorMap = new Map();
    for (let i = 0; i < rawActors.length; i++) {
      const a = rawActors[i];
      assertPlainObject(a, `actors[${i}]`, ACTOR_SPEC_KEYS);
      const id = assertSafeId(a.id, `actors[${i}].id`);
      if (this._actorMap.has(id)) throw new RangeError(`Duplicate actor id "${id}"`);

      const rig = a.rig ?? null;
      const detectedSpace = rig && isRig3D(rig) ? '3d' : '2d';
      const space = a.space !== undefined ? nfc(a.space).trim() : detectedSpace;
      if (space !== '2d' && space !== '3d') {
        throw new RangeError(`actors[${i}].space must be '2d' or '3d', got "${a.space}"`);
      }

      let anchor;
      if (a.anchor !== undefined && a.anchor !== null) {
        anchor = normalizeAnchor(a.anchor, `actors[${i}].anchor`, space);
      } else if (rig) {
        if (isRig3D(rig)) {
          anchor = { x: rig.position[0], y: rig.position[1], z: rig.position[2], is3D: true };
        } else {
          const wp = typeof rig.getWorldPosition === 'function' ? rig.getWorldPosition() : { x: rig.x ?? 0, y: rig.y ?? 0 };
          anchor = { x: wp.x, y: wp.y, z: 0, is3D: false };
        }
      } else {
        anchor = { x: 0, y: 0, z: 0, is3D: space === '3d' };
      }

      const radius = a.radius !== undefined ? assertNonNegFinite(a.radius, `actors[${i}].radius`) : 0;
      const weight = a.weight !== undefined ? assertPosFinite(a.weight, `actors[${i}].weight`) : 1;
      const actorScale = a.worldToPxScale !== undefined
        ? assertPosFinite(a.worldToPxScale, `actors[${i}].worldToPxScale`)
        : this.worldToPxScale;
      const initialFacing = a.initialFacing !== undefined ? a.initialFacing : (rig?.facing === -1 ? -1 : 1);
      if (initialFacing !== 1 && initialFacing !== -1) {
        throw new RangeError(`actors[${i}].initialFacing must be 1 or -1`);
      }

      let behavior = null;
      if (a.behavior !== undefined && a.behavior !== null) {
        behavior = normalizeBehaviorIntent(a.behavior, `actors[${i}].behavior`);
      }

      let locomotion = null;
      if (a.locomotion !== undefined && a.locomotion !== null) {
        if (typeof a.locomotion !== 'object' || typeof a.locomotion.evaluateAtFrame !== 'function') {
          throw new TypeError(`actors[${i}].locomotion must expose evaluateAtFrame()`);
        }
        if (a.locomotion.fps !== undefined && a.locomotion.fps !== this.fps) {
          throw new RangeError(`actors[${i}].locomotion.fps (${a.locomotion.fps}) must match director fps (${this.fps})`);
        }
        if (a.locomotion.space !== undefined && a.locomotion.space !== space) {
          throw new RangeError(`actors[${i}].locomotion.space ("${a.locomotion.space}") must match actor space ("${space}")`);
        }
        locomotion = a.locomotion;
      }

      const entry = Object.freeze({
        id,
        rig,
        space,
        anchor: Object.freeze(anchor),
        locomotion,
        behavior,
        radius,
        pinned: Boolean(a.pinned),
        weight,
        worldToPxScale: actorScale,
        initialFacing,
      });
      this._actors.push(entry);
      this._actorMap.set(id, entry);
    }

    const all3D = this._actors.every((a) => a.space === '3d');
    const all2D = this._actors.every((a) => a.space === '2d');
    const mixedSpace = !all3D && !all2D;
    if (opts.minSeparation === undefined && all3D) {
      this.minSeparation = DEFAULT_CHOREOGRAPHY_CONFIG.minSeparation / this.worldToPxScale;
    }

    // Validate beats & chapters.
    const seenExplicitCueIds = new Set();
    const seenAllCueIds = new Set();
    const validateIntervals = (rawList, kind, allowed) => {
      if (rawList === undefined || rawList === null) return [];
      if (!Array.isArray(rawList)) throw new TypeError(`${kind} must be an array`);
      const out = [];
      const ids = new Set();
      for (let i = 0; i < rawList.length; i++) {
        const it = rawList[i];
        assertPlainObject(it, `${kind}[${i}]`, allowed);
        const id = assertSafeId(it.id, `${kind}[${i}].id`);
        if (ids.has(id)) throw new RangeError(`Duplicate ${kind} id "${id}"`);
        ids.add(id);
        const startFrame = assertIntRange(it.startFrame, 0, this.durationFrames - 1, `${kind}[${i}].startFrame`);
        const endFrame = assertIntRange(it.endFrame, startFrame + 1, this.durationFrames, `${kind}[${i}].endFrame`);
        const label = it.label !== undefined ? nfc(it.label).trim() : id;

        if (kind === 'chapters') {
          out.push(Object.freeze({ id, label, startFrame, endFrame }));
          continue;
        }

        const speakerId = it.speakerId !== undefined && it.speakerId !== null
          ? assertSafeId(it.speakerId, `beats[${i}].speakerId`)
          : null;
        if (speakerId && !this._actorMap.has(speakerId)) {
          throw new RangeError(`beats[${i}].speakerId "${speakerId}" does not match any actor`);
        }

        const actorAnchors = Object.create(null);
        if (it.actorAnchors !== undefined && it.actorAnchors !== null) {
          assertPlainObject(it.actorAnchors, `beats[${i}].actorAnchors`);
          for (const aid of Object.getOwnPropertyNames(it.actorAnchors)) {
            const cleanAid = assertSafeId(aid, `beats[${i}].actorAnchors`);
            if (Object.hasOwn(actorAnchors, cleanAid)) {
              throw new RangeError(`Duplicate NFC-normalized actorAnchors key "${cleanAid}" in beats[${i}]`);
            }
            if (!this._actorMap.has(cleanAid)) {
              throw new RangeError(`beats[${i}].actorAnchors references unknown actor "${aid}"`);
            }
            const actorSpace = this._actorMap.get(cleanAid).space;
            actorAnchors[cleanAid] = Object.freeze(normalizeAnchor(it.actorAnchors[aid], `beats[${i}].actorAnchors.${aid}`, actorSpace));
          }
        }

        const actorMoods = Object.create(null);
        if (it.actorMoods !== undefined && it.actorMoods !== null) {
          assertPlainObject(it.actorMoods, `beats[${i}].actorMoods`);
          for (const aid of Object.getOwnPropertyNames(it.actorMoods)) {
            const cleanAid = assertSafeId(aid, `beats[${i}].actorMoods`);
            if (Object.hasOwn(actorMoods, cleanAid)) {
              throw new RangeError(`Duplicate NFC-normalized actorMoods key "${cleanAid}" in beats[${i}]`);
            }
            if (!this._actorMap.has(cleanAid)) {
              throw new RangeError(`beats[${i}].actorMoods references unknown actor "${aid}"`);
            }
            const rawMood = it.actorMoods[aid];
            const intent = typeof rawMood === 'string'
              ? normalizeBehaviorIntent({ mood: rawMood })
              : normalizeBehaviorIntent(rawMood, `beats[${i}].actorMoods.${aid}`);
            actorMoods[cleanAid] = intent;
          }
        }

        const cues = [];
        if (it.cues !== undefined && it.cues !== null) {
          if (!Array.isArray(it.cues)) throw new TypeError(`beats[${i}].cues must be an array`);
          for (let ci = 0; ci < it.cues.length; ci++) {
            const c = it.cues[ci];
            assertPlainObject(c, `beats[${i}].cues[${ci}]`, CUE_KEYS);
            const cActor = c.actorId !== undefined && c.actorId !== null
              ? assertSafeId(c.actorId, `beats[${i}].cues[${ci}].actorId`)
              : speakerId;
            if (cActor && !this._actorMap.has(cActor)) {
              throw new RangeError(`beats[${i}].cues[${ci}].actorId "${cActor}" is unknown`);
            }
            const cFrame = c.frame !== undefined
              ? assertIntRange(c.frame, startFrame, endFrame - 1, `beats[${i}].cues[${ci}].frame`)
              : startFrame;
            const preset = resolveFoleyPreset(nfc(c.preset));
            if (!preset) {
              throw new RangeError(`Unknown foley preset "${c.preset}" in beats[${i}].cues[${ci}]`);
            }
            const volume = c.volume !== undefined ? assertFinite(c.volume, 'cue.volume') : 0.72;
            if (volume < 0 || volume > 1) throw new RangeError(`cue.volume must be in [0, 1], got ${volume}`);
            const pitch = c.pitch !== undefined ? assertPosFinite(c.pitch, 'cue.pitch') : 1;
            const hasExplicitCueId = c.id !== undefined;
            const cueId = hasExplicitCueId
              ? assertSafeId(c.id, `beats[${i}].cues[${ci}].id`)
              : `${id}_cue_${ci}`;
            if (hasExplicitCueId && seenExplicitCueIds.has(cueId)) {
              throw new RangeError(`Duplicate cue id "${cueId}" in ChoreographyDirector`);
            }
            if (seenAllCueIds.has(cueId)) {
              throw new RangeError(`Conflicting cue id "${cueId}" in ChoreographyDirector`);
            }
            if (hasExplicitCueId) seenExplicitCueIds.add(cueId);
            seenAllCueIds.add(cueId);
            cues.push(Object.freeze({
              id: cueId,
              actorId: cActor,
              frame: cFrame,
              preset,
              volume,
              pitch,
              label: c.label !== undefined ? nfc(c.label).trim() : `${id}:${preset}`,
            }));
          }
        }

        const minSep = it.minSeparation !== undefined
          ? assertNonNegFinite(it.minSeparation, `beats[${i}].minSeparation`)
          : this.minSeparation;
        const rDelay = it.reactionDelayFrames !== undefined
          ? assertIntRange(it.reactionDelayFrames, 0, 600, `beats[${i}].reactionDelayFrames`)
          : this.reactionDelayFrames;
        const weightTransfer = it.weightTransfer !== undefined
          ? assertFinite(it.weightTransfer, `beats[${i}].weightTransfer`)
          : 0.7;
        if (weightTransfer < 0 || weightTransfer > 1) {
          throw new RangeError(`beats[${i}].weightTransfer must be in [0, 1], got ${weightTransfer}`);
        }

        let normFocusTarget = null;
        if (it.focusTarget !== undefined && it.focusTarget !== null) {
          if (!Array.isArray(it.focusTarget)) {
            assertActorObject(it.focusTarget, `beats[${i}].focusTarget`);
            if (it.focusTarget.id !== undefined && it.focusTarget.id !== null) {
              assertSafeId(it.focusTarget.id, `beats[${i}].focusTarget.id`);
            }
          }
          extractActorPoint(it.focusTarget, 1, `beats[${i}].focusTarget`);
          normFocusTarget = Array.isArray(it.focusTarget)
            ? Object.freeze([...it.focusTarget])
            : it.focusTarget;
        }

        out.push(Object.freeze({
          id,
          label,
          startFrame,
          endFrame,
          speakerId,
          focusTarget: normFocusTarget,
          minSeparation: minSep,
          actorAnchors: Object.freeze(actorAnchors),
          actorMoods: Object.freeze(actorMoods),
          reactionDelayFrames: rDelay,
          weightTransfer,
          cues: Object.freeze(cues),
        }));
      }
      out.sort((a, b) => (a.startFrame - b.startFrame) || (a.endFrame - b.endFrame));
      for (let i = 1; i < out.length; i++) {
        if (out[i].startFrame < out[i - 1].endFrame) {
          throw new RangeError(
            `Overlapping ${kind}: "${out[i - 1].id}" [${out[i - 1].startFrame}, ${out[i - 1].endFrame}) overlaps "${out[i].id}" [${out[i].startFrame}, ${out[i].endFrame})`,
          );
        }
      }
      return out;
    };

    this._beats = Object.freeze(validateIntervals(opts.beats, 'beats', BEAT_KEYS));
    this._chapters = Object.freeze(validateIntervals(opts.chapters, 'chapters', CHAPTER_KEYS));

    // Pre-bake immutable frame schedule for O(1) seek-invariant evaluation.
    const F = this.durationFrames;
    const beatByFrame = new Array(F).fill(null);
    const chapterByFrame = new Array(F).fill(null);
    for (const b of this._beats) {
      for (let f = b.startFrame; f < b.endFrame; f++) {
        beatByFrame[f] = b;
      }
    }
    for (const ch of this._chapters) {
      for (let f = ch.startFrame; f < ch.endFrame; f++) {
        chapterByFrame[f] = ch;
      }
    }

    const frames = new Array(F);
    const audioCueList = [];

    for (let f = 0; f < F; f++) {
      const beat = beatByFrame[f];
      const chapter = chapterByFrame[f];
      const t = normZero(f / this.fps);
      const activeMinSep = beat ? beat.minSeparation : this.minSeparation;
      const activeDelay = beat ? beat.reactionDelayFrames : this.reactionDelayFrames;

      // 1. Sample raw anchors (locomotion > beat anchor > actor base anchor).
      const rawActorsAtF = [];
      const sepInputs = [];
      const locoStates = Object.create(null);
      for (const a of this._actors) {
        let posX;
        let posY;
        let posZ;
        let is3D = a.space === '3d';
        let locoSt = null;
        if (a.locomotion) {
          const lf = Math.min(f, (a.locomotion.durationFrames ?? F) - 1);
          locoSt = a.locomotion.evaluateAtFrame(lf);
          locoStates[a.id] = locoSt;
          if (Array.isArray(locoSt.position)) {
            posX = locoSt.position[0];
            posY = locoSt.position[1];
            posZ = locoSt.position[2];
            is3D = true;
          } else {
            posX = locoSt.position.x;
            posY = locoSt.position.y;
            posZ = 0;
            is3D = false;
          }
        } else if (beat && Object.hasOwn(beat.actorAnchors, a.id)) {
          const ba = beat.actorAnchors[a.id];
          posX = ba.x;
          posY = ba.y;
          posZ = ba.z;
          is3D = a.space === '3d' || ba.is3D;
        } else {
          posX = a.anchor.x;
          posY = a.anchor.y;
          posZ = a.anchor.z;
          is3D = a.space === '3d' || a.anchor.is3D;
        }

        const scaleFactor = mixedSpace && is3D ? a.worldToPxScale : 1;
        rawActorsAtF.push({
          id: a.id,
          x: posX,
          y: posY,
          z: posZ,
          is3D,
          scaleFactor,
          radius: a.radius,
          pinned: a.pinned,
          weight: a.weight,
        });

        if (is3D) {
          sepInputs.push({
            id: a.id,
            position: [posX * scaleFactor, posY * scaleFactor, posZ * scaleFactor],
            radius: a.radius * scaleFactor,
            pinned: a.pinned,
            weight: a.weight,
          });
        } else if (mixedSpace) {
          sepInputs.push({
            id: a.id,
            position: [posX, 0, -posY],
            radius: a.radius,
            pinned: a.pinned,
            weight: a.weight,
          });
        } else {
          sepInputs.push({
            id: a.id,
            x: posX,
            y: posY,
            radius: a.radius,
            pinned: a.pinned,
            weight: a.weight,
          });
        }
      }

      // 2. Collision-free personal-space separation (true 3D horizontal plane (x3, y3) for 3D; (x, y) for 2D).
      const sepRes = resolvePersonalSpaceSeparation(sepInputs, {
        minSeparation: activeMinSep,
        maxIterations: this.maxIterations,
        convergenceTol: this.convergenceTol,
        seed: deriveSeed(this.seed, `sep_f${f}`),
      });

      // 3. Sightlines using lagged speaker focus for natural reaction delay.
      const delayedFrame = Math.max(0, f - activeDelay);
      const delayedBeat = beatByFrame[delayedFrame];
      const speakerNow = beat?.speakerId ?? null;
      const sightlineSpeaker = delayedBeat?.speakerId ?? speakerNow;
      const sightInput = rawActorsAtF.map((r) => {
        const sp = sepRes.positions[r.id];
        if (mixedSpace) {
          // Keep unified pixel-space screen coordinates (x, -z) for both 2D and 3D actors.
          return { id: r.id, x: sp.x, y: -(sp.z ?? 0) };
        }
        return r.is3D
          ? { id: r.id, x: sp.x / r.scaleFactor, y: sp.y / r.scaleFactor }
          : { id: r.id, x: sp.x, y: sp.y };
      });
      let sightFocusTarget = beat?.focusTarget ?? null;
      if (sightFocusTarget && !Array.isArray(sightFocusTarget)) {
        const ftIs3D = isRig3D(sightFocusTarget);
        const ftId = typeof sightFocusTarget.id === 'string' ? sightFocusTarget.id : undefined;
        if (all3D && !ftIs3D) {
          const fp = extractActorPoint(sightFocusTarget, 1, 'focusTarget');
          sightFocusTarget = {
            ...(ftId ? { id: ftId } : {}),
            x: fp.x / this.worldToPxScale,
            y: fp.z / this.worldToPxScale,
          };
        } else if (!all3D && ftIs3D) {
          const p3 = Array.isArray(sightFocusTarget.position)
            ? sightFocusTarget.position
            : [sightFocusTarget.x ?? 0, sightFocusTarget.y ?? 0, sightFocusTarget.z ?? 0];
          sightFocusTarget = {
            ...(ftId ? { id: ftId } : {}),
            x: normZero(p3[0] * this.worldToPxScale),
            y: normZero(-(p3[2] ?? 0) * this.worldToPxScale),
          };
        }
      }
      const sightlines = computeActorSightlines(sightInput, {
        speakerId: sightlineSpeaker,
        focusTarget: sightFocusTarget,
        reactionDelayFrames: activeDelay,
      });

      // 4. Spatialized stereo pan & behavior intents per actor.
      const actorsOut = Object.create(null);
      const listenerCount = Math.max(1, this._actors.length - (speakerNow ? 1 : 0));
      const speakerWeight = speakerNow ? (beat?.weightTransfer ?? 0.7) : (1 / this._actors.length);
      const listenerWeight = speakerNow ? (1 - speakerWeight) / listenerCount : speakerWeight;

      for (let i = 0; i < this._actors.length; i++) {
        const a = this._actors[i];
        const sepPos = sepRes.positions[a.id];
        const rawEntry = rawActorsAtF[i];
        const sl = sightlines[a.id];
        const locoSt = locoStates[a.id] ?? null;

        const outPos = a.space === '3d'
          ? Object.freeze([
              normZero(sepPos.x / rawEntry.scaleFactor),
              normZero(sepPos.y / rawEntry.scaleFactor),
              normZero((sepPos.z ?? rawEntry.z * rawEntry.scaleFactor) / rawEntry.scaleFactor),
            ])
          : (mixedSpace
              ? Object.freeze({ x: normZero(sepPos.x), y: normZero(-(sepPos.z ?? -rawEntry.y)) })
              : Object.freeze({ x: sepPos.x, y: sepPos.y }));

        const audioProxy = a.space === '3d'
          ? resolveActorAudioTarget({ type: 'CharacterRig3D', position: outPos }, {
              viewport: this._viewport,
              camera3d: this._camera3d,
              width: this.width,
              height: this.height,
              t,
              worldToPxScale: a.worldToPxScale,
            })
          : { x: outPos.x, y: outPos.y };

        const pan = normZero(computeSpatialPan(audioProxy, this._camera, {
          width: this.width,
          height: this.height,
          t,
          maxPan: this.maxPan,
        }));

        const intent = (beat && Object.hasOwn(beat.actorMoods, a.id))
          ? beat.actorMoods[a.id]
          : (a.behavior ?? null);

        const facing = locoSt && locoSt.speed > 1e-2 ? locoSt.facing : sl.facing;
        actorsOut[a.id] = Object.freeze({
          id: a.id,
          position: outPos,
          displacement: sepRes.displacements[a.id],
          facing,
          lookAt: sl.targetPoint,
          lookTargetId: sl.targetId,
          lookWeight: sl.lookWeight,
          weight: normZero(a.id === speakerNow ? speakerWeight : listenerWeight),
          isSpeaker: a.id === speakerNow,
          reactionDelayFrames: sl.reactionDelayFrames,
          pan,
          behaviorIntent: intent,
          locomotion: locoSt,
        });
      }

      frames[f] = Object.freeze({
        frame: f,
        time: t,
        beatId: beat ? beat.id : null,
        beatLabel: beat ? beat.label : null,
        chapterId: chapter ? chapter.id : null,
        chapterLabel: chapter ? chapter.label : null,
        speakerId: speakerNow,
        focusTarget: beat ? beat.focusTarget : null,
        minSeparation: activeMinSep,
        minObservedDistance: sepRes.minObservedDistance,
        converged: sepRes.converged,
        pairViolations: sepRes.pairViolations,
        actors: Object.freeze(actorsOut),
      });
    }

    this._frames = Object.freeze(frames);

    // Pre-bake spatialized audio cue list across beats + actor locomotion.
    for (const beat of this._beats) {
      for (const cue of beat.cues) {
        const st = this._frames[cue.frame];
        const actorSt = cue.actorId ? st.actors[cue.actorId] : null;
        audioCueList.push(Object.freeze({
          id: cue.id,
          source: 'beat',
          beatId: beat.id,
          actorId: cue.actorId,
          frame: cue.frame,
          time: normZero(cue.frame / this.fps),
          preset: cue.preset,
          volume: cue.volume,
          pitch: cue.pitch,
          pan: actorSt ? actorSt.pan : 0,
          label: cue.label,
        }));
      }
    }
    for (const a of this._actors) {
      if (a.locomotion && typeof a.locomotion.getFootstepEvents === 'function') {
        const steps = a.locomotion.getFootstepEvents();
        for (const s of steps) {
          if (s.frame < 0 || s.frame >= F) continue;
          const actorSt = this._frames[s.frame].actors[a.id];
          audioCueList.push(Object.freeze({
            id: `${a.id}_${s.id}`,
            source: 'footstep',
            actorId: a.id,
            frame: s.frame,
            time: s.time,
            preset: s.preset,
            volume: s.volume,
            pitch: s.pitch,
            pan: actorSt ? actorSt.pan : 0,
            label: `${a.id}:${s.foot}`,
          }));
        }
      }
    }
    audioCueList.sort((a, b) => (a.frame - b.frame) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this._audioCues = Object.freeze(audioCueList);
  }

  getActorIds() {
    return Object.freeze(this._actors.map((a) => a.id));
  }

  getAudioCues() {
    return this._audioCues;
  }

  evaluateAtFrame(frame) {
    const idx = assertIntRange(frame, 0, this.durationFrames - 1, 'ChoreographyDirector.evaluateAtFrame frame');
    return this._frames[idx];
  }

  _sampleFrameActorForPropSpace(actorId, frame, targetSpace) {
    if (frame < 0 || frame >= this.durationFrames) return null;
    const actor = this._actorMap.get(actorId);
    const ast = this._frames[frame].actors[actorId];
    if (!actor || !ast) return null;
    const scale = actor.worldToPxScale ?? this.worldToPxScale;
    if (Array.isArray(ast.position)) {
      if (targetSpace === '2d') {
        const p2 = world3DToRig2D(ast.position, { scale: 1 / scale });
        return { x: p2.x, y: p2.y, z: p2.depthY };
      }
      return [ast.position[0], ast.position[1], ast.position[2]];
    }
    if (targetSpace === '3d') {
      return [normZero(ast.position.x / scale), 0, normZero(-ast.position.y / scale)];
    }
    return { x: ast.position.x, y: ast.position.y, z: 0 };
  }

  applyAtFrame(frame, opts = {}) {
    assertPlainObject(opts, 'ChoreographyDirector.applyAtFrame opts', new Set());
    const st = this.evaluateAtFrame(frame);
    const targetsById = Object.create(null);
    if (this._propsById) {
      for (const [pid, pObj] of this._propsById.entries()) {
        if (pObj && typeof pObj === 'object') targetsById[pid] = pObj;
      }
    }
    let injectedFocusId = null;
    if (st.focusTarget) {
      injectedFocusId = (!Array.isArray(st.focusTarget) && typeof st.focusTarget.id === 'string')
        ? assertSafeId(st.focusTarget.id, 'beat.focusTarget.id')
        : FOCUS_TARGET_INTERNAL_ID;
      const all3D = this._actors.every((a) => a.space === '3d');
      if (Array.isArray(st.focusTarget)) {
        const zVal = st.focusTarget.length >= 3 ? st.focusTarget[2] : 0;
        targetsById[injectedFocusId] = all3D
          ? { type: 'CharacterRig3D', position: [st.focusTarget[0], st.focusTarget[1], zVal] }
          : { x: st.focusTarget[0], y: -zVal };
      } else {
        targetsById[injectedFocusId] = st.focusTarget;
      }
    }
    for (const a of this._actors) {
      const ast = st.actors[a.id];
      targetsById[a.id] = a.space === '3d'
        ? { type: 'CharacterRig3D', position: ast.position }
        : { x: ast.position.x, y: ast.position.y };
    }

    for (const a of this._actors) {
      const rig = a.rig;
      if (!rig) continue;
      const ast = st.actors[a.id];

      if (isRig3D(rig)) {
        rig.position = [ast.position[0], ast.position[1], ast.position[2]];
        rig.facing = ast.facing;
      } else {
        rig.x = ast.position.x;
        rig.y = ast.position.y;
        rig.facing = ast.facing;
      }

      if (a.locomotion && typeof a.locomotion.applyToRig === 'function' && ast.locomotion) {
        const rawPos = ast.locomotion.position;
        const ikOffset = Array.isArray(ast.position) && Array.isArray(rawPos)
          ? [ast.position[0] - rawPos[0], ast.position[1] - rawPos[1], ast.position[2] - rawPos[2]]
          : (!Array.isArray(ast.position) && !Array.isArray(rawPos)
              ? { x: ast.position.x - rawPos.x, y: ast.position.y - rawPos.y }
              : null);
        a.locomotion.applyToRig(rig, ast.locomotion.frame, {
          applyPosition: false,
          applyFacing: false,
          ...(ikOffset ? { ikOffset } : {}),
        });
      }
    }

    if (this._propTimeline && this._propsById) {
      const actorsById = Object.create(null);
      for (const a of this._actors) {
        if (a.rig) actorsById[a.id] = a.rig;
      }
      const propSpace = this._propTimeline.space === '3d' ? '3d' : '2d';
      const fallbackSampler = (actorId, _socket, f) => {
        const actor = this._actorMap.get(actorId);
        if (!actor || actor.rig) return null;
        return this._sampleFrameActorForPropSpace(actorId, f, propSpace);
      };
      this._propTimeline.applyToProps(actorsById, this._propsById, st.frame, { actorSampler: fallbackSampler });
    }

    for (const a of this._actors) {
      const rig = a.rig;
      if (!rig) continue;
      const ast = st.actors[a.id];
      if (ast.behaviorIntent) {
        const fallbackFocusId = ast.lookTargetId || injectedFocusId;
        const effectiveIntent = fallbackFocusId && !ast.behaviorIntent.focusTargetId
          ? { ...ast.behaviorIntent, focusTargetId: fallbackFocusId }
          : ast.behaviorIntent;
        const bRes = evaluateBehaviorAtFrame(rig, effectiveIntent, st.frame, {
          fps: this.fps,
          seed: this.seed,
          actorId: a.id,
          targetsById,
          gazeWeight: ast.lookWeight,
          worldToPxScale: a.worldToPxScale,
        });
        applyBehaviorToRig(rig, bRes);
      }
    }

    return st;
  }

  bindAudioCues(timelineOrGraph, opts = {}) {
    assertPlainObject(opts, 'ChoreographyDirector.bindAudioCues opts', BIND_AUDIO_OPT_KEYS);
    const isTimeline = timelineOrGraph && typeof timelineOrGraph.sfx === 'function';
    const isArray = Array.isArray(timelineOrGraph);
    const isEventsObj = timelineOrGraph && !isTimeline && !isArray && Array.isArray(timelineOrGraph.events);
    if (!isTimeline && !isArray && !isEventsObj) {
      throw new TypeError('bindAudioCues target must be a Timeline, AudioEventGraph, or Array');
    }

    const volumeScale = opts.volumeScale !== undefined ? assertNonNegFinite(opts.volumeScale, 'volumeScale') : 1;
    const includeFootsteps = opts.includeFootsteps !== false;
    const includeBeatCues = opts.includeBeatCues !== false;
    const includePropCues = opts.includePropCues !== false;

    const candidates = [];
    for (const cue of this._audioCues) {
      if (cue.source === 'footstep' && !includeFootsteps) continue;
      if (cue.source === 'beat' && !includeBeatCues) continue;
      candidates.push(cue);
    }

    if (includePropCues && this._propTimeline && typeof this._propTimeline.buildInteractionAudioCues === 'function') {
      // Pure frame-table sampler: never reads mutable live rig state so cue pan/velocity is call-order invariant.
      const propSpace = this._propTimeline.space === '3d' ? '3d' : '2d';
      const actorSampler = (actorId, _socket, frame) => this._sampleFrameActorForPropSpace(actorId, frame, propSpace);
      const pCues = this._propTimeline.buildInteractionAudioCues({
        actorSampler,
        camera: this._camera,
        camera3d: this._camera3d,
        viewport: this._viewport,
        width: this.width,
        height: this.height,
        maxPan: this.maxPan,
        worldToPxScale: this.worldToPxScale,
        volumeScale: 1,
      });
      for (const c of pCues) {
        candidates.push(Object.freeze({
          id: c.id,
          source: 'prop',
          actorId: c.actorId,
          frame: c.frame,
          time: c.time,
          preset: c.preset,
          volume: c.volume,
          pitch: c.pitch,
          pan: c.pan,
          label: c.label,
        }));
      }
    }

    let byDir = BOUND_CHOREO_CUES.get(timelineOrGraph);
    if (!byDir) {
      byDir = new WeakMap();
      BOUND_CHOREO_CUES.set(timelineOrGraph, byDir);
    }
    let seen = byDir.get(this._frames);
    if (!seen) {
      seen = new Set();
      byDir.set(this._frames, seen);
    }

    const bound = [];
    for (const cue of candidates) {
      const key = `${cue.id}|${cue.preset}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const vol = normZero(clamp(cue.volume * volumeScale, 0, 1));
      const finalCue = Object.freeze({ ...cue, volume: vol });
      bound.push(finalCue);
      if (isTimeline) {
        timelineOrGraph.sfx({
          id: finalCue.id,
          preset: finalCue.preset,
          volume: finalCue.volume,
          pitch: finalCue.pitch,
          pan: finalCue.pan,
          label: finalCue.label,
        }, finalCue.time);
      } else if (isArray) {
        timelineOrGraph.push(finalCue);
      } else {
        timelineOrGraph.events.push(finalCue);
      }
    }

    return Object.freeze(bound);
  }
}

export function createChoreographyDirector(opts = {}) {
  return new ChoreographyDirector(opts);
}

/**
 * Physical Interaction, Prop Grip Timelines & Live `physicsBindings` Solver — Wave 13 Milestone 5 (`W13-M5` / `ADR-071`)
 *
 * - 100% browser-safe pure JS ESM (zero platform built-ins, studio, render, or external deps).
 * - Strictly integer-frame deterministic and seek-invariant (`0 -> 600 -> 120 -> 600` bit-identical).
 * - `PropGripTimeline`: O(log K) binary-search interval evaluator supporting `'grab'`, `'release'`,
 *   `'throw'` (exact analytic ballistic arc with gravity & optional analytic ground bounces),
 *   `'push'`, and `'pull'` handoffs across all 16 `STICK_PROP_SOCKETS`, seamlessly supporting both
 *   2D `StickCharacterRig` and 3D `CharacterRig3D`.
 * - `PhysicsBindingSolver`: executes `fremion.motion/v2` `physicsBindings` (`<= 32` bindings):
 *   - `'follow'` rigid socket tracking
 *   - `'spring'` exact analytic closed-form damped harmonic oscillator (underdamped / critically-damped / overdamped)
 *   - `'cloth'` coupled to pre-baked Verlet `SpringRibbon`
 *   - `'rigid'` coupled to pre-baked `PhysicsWorld2D` / `SimTrace`
 *   - `'contact'` exact floor/surface contact clamp with volume-preserving squash/stretch feedback
 */

import { clamp } from '../core/easing.js';
import { LAYOUT } from '../core/palette.js';
import { resolveFoleyPreset } from '../audio/foley.js';
import { computeSpatialPan } from '../audio/spatial.js';
import { STICK_PROP_SOCKETS } from './stick-character-rig.js';
import { rig2DToWorld3D, world3DToRig2D } from './character-rig-3d.js';
import { SpringRibbon } from './spring-ribbon.js';
import { PhysicsWorld2D } from '../sim/physics-world-2d.js';

export const GRIP_MODES = Object.freeze(['grab', 'release', 'throw', 'push', 'pull']);
export const PHYSICS_BINDING_MODES = Object.freeze(['follow', 'cloth', 'rigid', 'spring', 'contact']);
export const MAX_PHYSICS_BINDINGS_LIMIT = 32;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SOCKET_SET = new Set(STICK_PROP_SOCKETS);
const GRIP_MODE_SET = new Set(GRIP_MODES);
const PHYSICS_MODE_SET = new Set(PHYSICS_BINDING_MODES);
const ACTIVE_GRIP_MODES = new Set(['grab', 'push', 'pull']);
const VALID_SPACES = new Set(['2d', '3d']);

const PHYSICS_BINDING_KEYS = new Set(['socket', 'targetId', 'mode', 'stiffness', 'damping', 'seed']);
const PROP_TIMELINE_OPT_KEYS = new Set([
  'fps',
  'durationFrames',
  'space',
  'gravity',
  'groundY',
  'groundZ',
  'events',
  'initialStates',
  'actorSampler',
  'actorsById',
  'worldToPxScale',
]);
const GRIP_EVENT_KEYS = new Set([
  'id',
  'propId',
  'actorId',
  'socket',
  'frame',
  'endFrame',
  'mode',
  'position',
  'velocity',
  'rotation',
  'offset',
  'handoffTo',
  'gravity',
  'groundY',
  'groundZ',
  'restitution',
  'friction',
  'foleyPreset',
  'volume',
]);
const HANDOFF_KEYS = new Set(['actorId', 'socket', 'frame']);
const INITIAL_PROP_STATE_KEYS = new Set(['position', 'velocity', 'rotation']);
const INTERACTION_AUDIO_OPT_KEYS = new Set([
  'timeline',
  'target',
  'actorsById',
  'actorSampler',
  'camera',
  'viewport',
  'width',
  'height',
  'worldToPxScale',
  'camera3d',
  'maxPan',
  'volumeScale',
  'presets',
]);
const SOLVER_OPT_KEYS = new Set([
  'fps',
  'durationFrames',
  'space',
  'groundY',
  'groundZ',
  'gravity',
  'actorsById',
  'actorById',
  'actorSampler',
  'anchorTrajectories',
  'offsets',
  'ribbonOpts',
  'physicsWorld',
  'simTrace',
  'bodyIds',
  'worldBounds',
  'bodySpecs',
  'restitution',
  'contactSquashGain',
]);

const LOCKED_SUB_OPT_KEYS = new Set([
  'id',
  'anchor',
  'fps',
  'durationInFrames',
  'seed',
  'stiffness',
  'damping',
]);

const DEFAULT_INTERACTION_PRESETS = Object.freeze({
  grab: 'latch',
  release: 'click',
  throw: 'whoosh',
  push: 'tick',
  pull: 'relay',
  impact: 'impact',
});

const MAX_BOUNCE_AUDIO_CUES = 32;
const BOUND_INTERACTION_CUES = new WeakMap();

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

function assertRawFinite(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return Object.is(val, -0) ? 0 : val;
}

function assertRawNonNegFinite(val, label) {
  const n = assertRawFinite(val, label);
  if (n < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return n;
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

function normalizeMapOrObject(raw, label) {
  if (raw === undefined || raw === null) return new Map();
  if (raw instanceof Map) {
    const out = new Map();
    for (const [k, v] of raw.entries()) {
      const id = assertSafeId(k, label);
      if (out.has(id)) throw new RangeError(`Duplicate NFC-normalized key "${id}" in ${label}`);
      out.set(id, v);
    }
    return out;
  }
  assertPlainObject(raw, label);
  const out = new Map();
  for (const key of Object.getOwnPropertyNames(raw)) {
    const id = assertSafeId(key, label);
    if (out.has(id)) throw new RangeError(`Duplicate NFC-normalized key "${id}" in ${label}`);
    out.set(id, raw[key]);
  }
  return out;
}

function normalizeVec(raw, space, label, fallback = null) {
  if (raw === undefined || raw === null) {
    if (fallback !== null) return { ...fallback };
    return { x: 0, y: 0, z: 0 };
  }
  if (Array.isArray(raw)) {
    if (raw.length < 2 || raw.length > 3) {
      throw new RangeError(`${label} array must have length 2 or 3, got ${raw.length}`);
    }
    return {
      x: assertFinite(raw[0], `${label}[0]`),
      y: assertFinite(raw[1], `${label}[1]`),
      z: raw.length >= 3 ? assertFinite(raw[2], `${label}[2]`) : 0,
    };
  }
  assertPlainObject(raw, label, new Set(['x', 'y', 'z']));
  const x = assertFinite(raw.x, `${label}.x`);
  const y = assertFinite(raw.y, `${label}.y`);
  const z = raw.z !== undefined ? assertFinite(raw.z, `${label}.z`) : 0;
  return { x, y, z };
}

function formatVec(v, space) {
  if (space === '3d') {
    return Object.freeze([normZero(v.x), normZero(v.y), normZero(v.z)]);
  }
  return Object.freeze({ x: normZero(v.x), y: normZero(v.y) });
}

function normalizeGravity(raw, space, label = 'gravity') {
  if (raw === undefined || raw === null) {
    return space === '3d' ? { x: 0, y: 0, z: -9.81 } : { x: 0, y: 980, z: 0 };
  }
  if (typeof raw === 'number') {
    const g = assertFinite(raw, label);
    return space === '3d' ? { x: 0, y: 0, z: -Math.abs(g) } : { x: 0, y: g, z: 0 };
  }
  return normalizeVec(raw, space, label);
}

function resolveActorSocketWorld(actor, socket, frame, fps, targetSpace, worldToPxScale = 180) {
  if (!actor || typeof actor !== 'object') {
    throw new TypeError(`Invalid actor while resolving socket "${socket}"`);
  }
  if (actor.type === 'CharacterRig3D' || typeof actor.getSocketWorld3D === 'function') {
    const pt3 = actor.getSocketWorld3D(socket, frame / fps, fps);
    if (targetSpace === '3d') {
      return { x: normZero(pt3[0]), y: normZero(pt3[1]), z: normZero(pt3[2]), rotation: 0 };
    }
    const pt2 = world3DToRig2D(pt3, { scale: 1 / worldToPxScale });
    return { x: normZero(pt2.x), y: normZero(pt2.y), z: normZero(pt2.depthY), rotation: 0 };
  }
  if (typeof actor.getSocketWorldTransform === 'function') {
    const tf = actor.getSocketWorldTransform(socket, frame);
    if (targetSpace === '3d') {
      const pt3 = rig2DToWorld3D({ x: tf.x, y: tf.y }, { scale: 1 / worldToPxScale });
      return { x: normZero(pt3[0]), y: normZero(pt3[1]), z: normZero(pt3[2]), rotation: normZero(tf.angle ?? 0) };
    }
    return { x: normZero(tf.x), y: normZero(tf.y), z: 0, rotation: normZero(tf.angle ?? 0) };
  }
  throw new TypeError(`Actor for socket "${socket}" must expose getSocketWorldTransform() or getSocketWorld3D()`);
}

function solveAnalyticBallisticAxis(p0, v0, g, dt, ground, restitution, gDownSign) {
  // gDownSign: +1 when gravity pulls toward increasing coord (2D +y down), -1 toward decreasing coord (3D -z down)
  if (ground === null) {
    return {
      pos: normZero(p0 + v0 * dt + 0.5 * g * dt * dt),
      vel: normZero(v0 + g * dt),
      inContact: false,
      impactTime: null,
      settleTime: null,
    };
  }
  const r = clamp(restitution, 0, 1);
  let h = gDownSign === 1 ? ground - p0 : p0 - ground;
  let vh = gDownSign === 1 ? -v0 : v0;

  // Zero-gravity linear motion with clean floor hit/bounce/stop handling.
  if (Math.abs(g) < 1e-12) {
    if (h <= 1e-9 && vh <= 0) {
      return {
        pos: normZero(ground),
        vel: 0,
        inContact: true,
        impactTime: 0,
        settleTime: 0,
      };
    }
    if (vh < 0 && h > 1e-9) {
      const tHit = h / (-vh);
      if (dt < tHit) {
        const nextH = Math.max(0, h + vh * dt);
        return {
          pos: normZero(gDownSign === 1 ? ground - nextH : ground + nextH),
          vel: normZero(v0),
          inContact: nextH <= 1e-9,
          impactTime: null,
          settleTime: null,
        };
      }
      const vBounce = (-vh) * r;
      if (vBounce <= 1e-3 || r <= 1e-6) {
        return {
          pos: normZero(ground),
          vel: 0,
          inContact: true,
          impactTime: tHit,
          settleTime: tHit,
        };
      }
      const rem = dt - tHit;
      const bounceH = vBounce * rem;
      return {
        pos: normZero(gDownSign === 1 ? ground - bounceH : ground + bounceH),
        vel: normZero(gDownSign === 1 ? -vBounce : vBounce),
        inContact: bounceH <= 1e-9,
        impactTime: tHit,
        settleTime: null,
      };
    }
    return {
      pos: normZero(p0 + v0 * dt),
      vel: normZero(v0),
      inContact: false,
      impactTime: null,
      settleTime: null,
    };
  }

  // Upward gravity pulling away from the floor.
  if (g * gDownSign < 0) {
    return {
      pos: normZero(p0 + v0 * dt + 0.5 * g * dt * dt),
      vel: normZero(v0 + g * dt),
      inContact: false,
      impactTime: null,
      settleTime: null,
    };
  }

  // Transform into height-above-ground coordinate h >= 0 where gravity pulls down (-|g|).
  const gAbs = Math.abs(g);

  if (h <= 1e-9 && vh <= 0) {
    return {
      pos: normZero(ground),
      vel: 0,
      inContact: true,
      impactTime: 0,
      settleTime: 0,
    };
  }

  // Underground upward throw: let projectile follow exact ballistic arc without teleporting to ground.
  const disc = vh * vh + 2 * gAbs * h;
  if (h < -1e-9 && vh > 0) {
    if (disc < 0) {
      return {
        pos: normZero(p0 + v0 * dt + 0.5 * g * dt * dt),
        vel: normZero(v0 + g * dt),
        inContact: false,
        impactTime: null,
        settleTime: null,
      };
    }
    const tLand = (vh + Math.sqrt(disc)) / gAbs;
    if (dt < tLand) {
      return {
        pos: normZero(p0 + v0 * dt + 0.5 * g * dt * dt),
        vel: normZero(v0 + g * dt),
        inContact: false,
        impactTime: null,
        settleTime: null,
      };
    }
  }

  // First landing impact time solving h + vh * t - 0.5 * gAbs * t^2 = 0 (descending root).
  const tHit0 = (vh + Math.sqrt(Math.max(0, disc))) / gAbs;
  if (dt < tHit0) {
    h = Math.max(0, h + vh * dt - 0.5 * gAbs * dt * dt);
    vh -= gAbs * dt;
    return {
      pos: normZero(gDownSign === 1 ? ground - h : ground + h),
      vel: normZero(gDownSign === 1 ? -vh : vh),
      inContact: h <= 1e-9,
      impactTime: null,
      settleTime: null,
    };
  }

  const rem = dt - tHit0;
  const vImp0 = Math.abs(vh - gAbs * tHit0); // > 0
  const vBounce = vImp0 * r;
  if (vBounce <= 1e-3 || r <= 1e-6) {
    return {
      pos: normZero(ground),
      vel: 0,
      inContact: true,
      impactTime: tHit0,
      settleTime: tHit0,
    };
  }

  // Exact closed-form handling for infinite elastic bounce (r === 1) or converging geometric series (0 < r < 1).
  if (r >= 1 - 1e-12) {
    const period = (2 * vBounce) / gAbs;
    const phase = rem % period;
    h = Math.max(0, vBounce * phase - 0.5 * gAbs * phase * phase);
    vh = vBounce - gAbs * phase;
    return {
      pos: normZero(gDownSign === 1 ? ground - h : ground + h),
      vel: normZero(gDownSign === 1 ? -vh : vh),
      inContact: h <= 1e-9 && phase <= 1e-12,
      impactTime: tHit0,
      settleTime: null,
    };
  }

  // Converging bounce durations: T_k = (2 * vImp0 / gAbs) * r^(k+1), total = T_0 / (1 - r).
  const firstPeriod = (2 * vBounce) / gAbs;
  const totalBounceTime = firstPeriod / (1 - r);
  const kStop = Math.max(0, Math.ceil(Math.log(1e-3 / vBounce) / Math.log(r)));
  const elapsedStop = Math.min(totalBounceTime, firstPeriod * (1 - Math.pow(r, kStop)) / (1 - r));
  const settleTime = tHit0 + elapsedStop;
  if (rem >= elapsedStop - 1e-12 || rem >= totalBounceTime - 1e-12) {
    return {
      pos: normZero(ground),
      vel: 0,
      inContact: true,
      impactTime: tHit0,
      settleTime,
    };
  }

  // Exact bounce index k from geometric sum S_k = firstPeriod * (1 - r^k) / (1 - r) <= rem.
  const ratio = clamp((rem * (1 - r)) / firstPeriod, 0, 1 - 1e-15);
  const k = Math.max(0, Math.floor(Math.log(1 - ratio) / Math.log(r)));
  const elapsedBeforeK = firstPeriod * (1 - Math.pow(r, k)) / (1 - r);
  const vk = vBounce * Math.pow(r, k);
  const localT = Math.max(0, rem - elapsedBeforeK);
  if (vk <= 1e-3) {
    return {
      pos: normZero(ground),
      vel: 0,
      inContact: true,
      impactTime: tHit0,
      settleTime,
    };
  }
  const periodK = (2 * vk) / gAbs;
  const clampedT = Math.min(localT, periodK);
  h = Math.max(0, vk * clampedT - 0.5 * gAbs * clampedT * clampedT);
  vh = vk - gAbs * clampedT;
  return {
    pos: normZero(gDownSign === 1 ? ground - h : ground + h),
    vel: normZero(gDownSign === 1 ? -vh : vh),
    inContact: h <= 1e-9 && Math.abs(vh) <= 1e-3,
    impactTime: tHit0,
    settleTime,
  };
}

function solveCoulombAxis1D(xS, vxS, gA, dtSlide, maxFric) {
  if (Math.abs(vxS) > 1e-12) {
    const dir = vxS > 0 ? 1 : -1;
    const aNet = gA - dir * maxFric;
    if (dir * aNet < 0) {
      const tStop = Math.abs(vxS) / Math.abs(aNet);
      if (dtSlide < tStop) {
        return {
          x: xS + vxS * dtSlide + 0.5 * aNet * dtSlide * dtSlide,
          vx: vxS + aNet * dtSlide,
        };
      }
      const xStop = xS + vxS * tStop + 0.5 * aNet * tStop * tStop;
      if (Math.abs(gA) <= maxFric) {
        return { x: xStop, vx: 0 };
      }
      const rem = dtSlide - tStop;
      const dir2 = gA > 0 ? 1 : -1;
      const a2 = gA - dir2 * maxFric;
      return {
        x: xStop + 0.5 * a2 * rem * rem,
        vx: a2 * rem,
      };
    }
    return {
      x: xS + vxS * dtSlide + 0.5 * aNet * dtSlide * dtSlide,
      vx: vxS + aNet * dtSlide,
    };
  }
  if (Math.abs(gA) <= maxFric) {
    return { x: xS, vx: 0 };
  }
  const dir2 = gA > 0 ? 1 : -1;
  const a2 = gA - dir2 * maxFric;
  return {
    x: xS + 0.5 * a2 * dtSlide * dtSlide,
    vx: a2 * dtSlide,
  };
}

function solveCoulombSlide2D(x0, vx0, gx, dt, settleTime, gDownAbs, friction) {
  if (friction <= 0 || settleTime === null || dt <= settleTime || gDownAbs <= 1e-9) {
    return {
      x: normZero(x0 + vx0 * dt + 0.5 * gx * dt * dt),
      vx: normZero(vx0 + gx * dt),
    };
  }
  const xS = x0 + vx0 * settleTime + 0.5 * gx * settleTime * settleTime;
  const vxS = vx0 + gx * settleTime;
  const dtSlide = dt - settleTime;
  const maxFric = friction * gDownAbs;
  const res = solveCoulombAxis1D(xS, vxS, gx, dtSlide, maxFric);
  return { x: normZero(res.x), vx: normZero(res.vx) };
}

function solveCoulombSlide3D(x0, y0, vx0, vy0, gx, gy, dt, settleTime, gDownAbs, friction) {
  if (friction <= 0 || settleTime === null || dt <= settleTime || gDownAbs <= 1e-9) {
    return {
      x: normZero(x0 + vx0 * dt + 0.5 * gx * dt * dt),
      y: normZero(y0 + vy0 * dt + 0.5 * gy * dt * dt),
      vx: normZero(vx0 + gx * dt),
      vy: normZero(vy0 + gy * dt),
    };
  }
  const xS = x0 + vx0 * settleTime + 0.5 * gx * settleTime * settleTime;
  const yS = y0 + vy0 * settleTime + 0.5 * gy * settleTime * settleTime;
  const vxS = vx0 + gx * settleTime;
  const vyS = vy0 + gy * settleTime;
  const dtSlide = dt - settleTime;
  const maxFric = friction * gDownAbs;
  const gMag = Math.hypot(gx, gy);
  const speed0 = Math.hypot(vxS, vyS);

  if (gMag <= 1e-9) {
    if (speed0 <= 1e-12 || maxFric <= 1e-12) {
      return { x: normZero(xS + vxS * dtSlide), y: normZero(yS + vyS * dtSlide), vx: normZero(vxS), vy: normZero(vyS) };
    }
    const ux = vxS / speed0;
    const uy = vyS / speed0;
    const tStop = speed0 / maxFric;
    const tAct = Math.min(dtSlide, tStop);
    const dist = speed0 * tAct - 0.5 * maxFric * tAct * tAct;
    const vRem = dtSlide >= tStop ? 0 : speed0 - maxFric * tAct;
    return {
      x: normZero(xS + ux * dist),
      y: normZero(yS + uy * dist),
      vx: normZero(ux * vRem),
      vy: normZero(uy * vRem),
    };
  }
  if (speed0 <= 1e-12) {
    if (gMag <= maxFric) {
      return { x: normZero(xS), y: normZero(yS), vx: 0, vy: 0 };
    }
    const ux = gx / gMag;
    const uy = gy / gMag;
    const a2 = gMag - maxFric;
    const dist = 0.5 * a2 * dtSlide * dtSlide;
    return {
      x: normZero(xS + ux * dist),
      y: normZero(yS + uy * dist),
      vx: normZero(ux * a2 * dtSlide),
      vy: normZero(uy * a2 * dtSlide),
    };
  }
  // Collinear horizontal drive + velocity reduces cleanly to exact 1D Coulomb closed form.
  const cross = Math.abs(gx * vyS - gy * vxS);
  if (cross <= 1e-9 * gMag * speed0) {
    const ux = gx / gMag;
    const uy = gy / gMag;
    const vAlong = vxS * ux + vyS * uy;
    const res = solveCoulombAxis1D(0, vAlong, gMag, dtSlide, maxFric);
    return {
      x: normZero(xS + ux * res.x),
      y: normZero(yS + uy * res.x),
      vx: normZero(ux * res.vx),
      vy: normZero(uy * res.vx),
    };
  }
  // Oblique horizontal drive + friction: deterministic 4th-order RK4 strictly from dtSlide.
  const accel = (vxCur, vyCur) => {
    const spd = Math.hypot(vxCur, vyCur);
    if (spd <= 1e-12) {
      if (gMag <= maxFric) return [0, 0];
      const scale = 1 - maxFric / gMag;
      return [gx * scale, gy * scale];
    }
    const inv = maxFric / spd;
    return [gx - vxCur * inv, gy - vyCur * inv];
  };
  const steps = Math.min(4800, Math.max(16, Math.ceil(dtSlide * 60)));
  const h = dtSlide / steps;
  let x = xS;
  let y = yS;
  let vx = vxS;
  let vy = vyS;
  for (let s = 0; s < steps; s++) {
    const spd = Math.hypot(vx, vy);
    if (gMag <= maxFric && spd <= Math.max(1e-12, h * (maxFric - gMag))) {
      vx = 0;
      vy = 0;
      break;
    }
    const [a1x, a1y] = accel(vx, vy);
    const v2x = vx + 0.5 * h * a1x;
    const v2y = vy + 0.5 * h * a1y;
    const [a2x, a2y] = accel(v2x, v2y);
    const v3x = vx + 0.5 * h * a2x;
    const v3y = vy + 0.5 * h * a2y;
    const [a3x, a3y] = accel(v3x, v3y);
    const v4x = vx + h * a3x;
    const v4y = vy + h * a3y;
    const [a4x, a4y] = accel(v4x, v4y);

    const nvx = vx + (h / 6) * (a1x + 2 * a2x + 2 * a3x + a4x);
    const nvy = vy + (h / 6) * (a1y + 2 * a2y + 2 * a3y + a4y);
    if (gMag <= maxFric && nvx * vx + nvy * vy <= 0) {
      x += vx * (0.5 * h);
      y += vy * (0.5 * h);
      vx = 0;
      vy = 0;
      break;
    }
    x += (h / 6) * (vx + 2 * v2x + 2 * v3x + v4x);
    y += (h / 6) * (vy + 2 * v2y + 2 * v3y + v4y);
    vx = nvx;
    vy = nvy;
  }
  return { x: normZero(x), y: normZero(y), vx: normZero(vx), vy: normZero(vy) };
}

function readOptionalChannel(trace, sample, entityIdx, channelName, fallback = 0) {
  if (trace && Array.isArray(trace.channels) && trace.channels.includes(channelName)) {
    const val = sample.get(entityIdx, channelName);
    return Number.isFinite(val) ? val : fallback;
  }
  return fallback;
}

/**
 * Validate a single `fremion.motion/v2` physics binding strictly.
 */
export function validatePhysicsBinding(raw, label = 'physicsBinding') {
  assertPlainObject(raw, label, PHYSICS_BINDING_KEYS);
  if (typeof raw.socket !== 'string') {
    throw new TypeError(`${label}.socket must be a string`);
  }
  const socket = nfc(raw.socket).trim();
  if (!SOCKET_SET.has(socket)) {
    throw new RangeError(`${label}.socket "${socket}" must be one of ${STICK_PROP_SOCKETS.join(', ')}`);
  }
  const targetId = assertSafeId(raw.targetId, `${label}.targetId`);
  if (raw.mode !== undefined && typeof raw.mode !== 'string') {
    throw new TypeError(`${label}.mode must be a string`);
  }
  const mode = raw.mode !== undefined ? nfc(raw.mode).trim() : 'spring';
  if (!PHYSICS_MODE_SET.has(mode)) {
    throw new RangeError(`${label}.mode "${mode}" must be one of ${PHYSICS_BINDING_MODES.join(', ')}`);
  }
  const stiffness = raw.stiffness !== undefined
    ? assertFinite(raw.stiffness, `${label}.stiffness`)
    : 120;
  if (stiffness < 0 || stiffness > 10000) {
    throw new RangeError(`${label}.stiffness must be in [0, 10000], got ${stiffness}`);
  }
  const damping = raw.damping !== undefined
    ? assertFinite(raw.damping, `${label}.damping`)
    : 12;
  if (damping < 0 || damping > 100) {
    throw new RangeError(`${label}.damping must be in [0, 100], got ${damping}`);
  }
  const seed = raw.seed !== undefined
    ? assertIntRange(raw.seed, 0, 2_147_483_647, `${label}.seed`)
    : 42;
  return Object.freeze({ socket, targetId, mode, stiffness, damping, seed });
}

/**
 * Exact analytic closed-form damped harmonic oscillator step for a constant target.
 * ODE: `x'' + 2 * zeta * omega * x' + omega^2 * (x - target) = 0`.
 */
export function evaluateAnalyticSpringStep(x0, v0, target, omega, zeta, dt) {
  const sx0 = assertRawFinite(x0, 'x0');
  const sv0 = assertRawFinite(v0, 'v0');
  const stgt = assertRawFinite(target, 'target');
  const w = assertRawNonNegFinite(omega, 'omega');
  const z = assertRawNonNegFinite(zeta, 'zeta');
  const h = assertRawNonNegFinite(dt, 'dt');

  if (h === 0) {
    return { x: normZero(sx0), v: normZero(sv0) };
  }
  if (w === 0) {
    return { x: normZero(sx0 + sv0 * h), v: normZero(sv0) };
  }
  const e0 = sx0 - stgt;
  if (z < 1 - 1e-7) {
    const wd = w * Math.sqrt(1 - z * z);
    const expArg = -z * w * h;
    const decay = Math.exp(expArg);
    const cos = Math.cos(wd * h);
    const sin = Math.sin(wd * h);
    const halfSin = Math.sin(0.5 * wd * h);
    const oneMinusDecayCos = -Math.expm1(expArg) + decay * 2 * halfSin * halfSin;
    const B = (sv0 + z * w * e0) / wd;
    const x = sx0 + (stgt - sx0) * oneMinusDecayCos + decay * B * sin;
    const v = decay * (
      (-z * w * e0 + B * wd) * cos
      + (-z * w * B - e0 * wd) * sin
    );
    return { x: normZero(x), v: normZero(v) };
  }
  if (z <= 1 + 1e-7) {
    const decay = Math.exp(-w * h);
    const B = sv0 + w * e0;
    const x = stgt + decay * (e0 + B * h);
    const v = decay * (B - w * (e0 + B * h));
    return { x: normZero(x), v: normZero(v) };
  }
  const s = z + Math.sqrt(z * z - 1);
  const r1 = -w / s; // cancellation-free slow decay root (< 0)
  const r2 = -w * s; // fast decay root (< 0)
  const c1 = (sv0 - r2 * e0) / (r1 - r2);
  const c2 = e0 - c1;
  const er1 = Math.exp(r1 * h);
  const er2 = Math.exp(r2 * h);
  return {
    x: normZero(stgt + c1 * er1 + c2 * er2),
    v: normZero(c1 * r1 * er1 + c2 * r2 * er2),
  };
}

function phi1(u) {
  if (Math.abs(u) < 1e-4) {
    return 1 + u * (0.5 + u * (1 / 6 + u * (1 / 24 + u / 120)));
  }
  return Math.expm1(u) / u;
}

function phi2(u) {
  if (Math.abs(u) < 1e-4) {
    return 0.5 + u * (1 / 6 + u * (1 / 24 + u * (1 / 120 + u / 720)));
  }
  return (Math.expm1(u) - u) / (u * u);
}

/**
 * Exact analytic closed-form damped harmonic oscillator step for a linearly moving target
 * `target(t) = targetStart + (targetEnd - targetStart) * (t / dt)`.
 * ODE: `x'' + damping * x' + stiffness * x = stiffness * target(t)`.
 */
export function evaluateAnalyticSpringSegment(x0, v0, targetStart, targetEnd, stiffness, damping, dt) {
  const sx0 = assertRawFinite(x0, 'x0');
  const sv0 = assertRawFinite(v0, 'v0');
  const p0 = assertRawFinite(targetStart, 'targetStart');
  const p1 = assertRawFinite(targetEnd, 'targetEnd');
  const k = assertRawNonNegFinite(stiffness, 'stiffness');
  const d = assertRawNonNegFinite(damping, 'damping');
  const h = assertRawNonNegFinite(dt, 'dt');

  if (h === 0) {
    return { x: normZero(sx0), v: normZero(sv0) };
  }
  if (k === 0) {
    if (d === 0) {
      return { x: normZero(sx0 + sv0 * h), v: normZero(sv0) };
    }
    const e = Math.exp(-d * h);
    return {
      x: normZero(sx0 + sv0 * h * phi1(-d * h)),
      v: normZero(sv0 * e),
    };
  }
  const dp = p1 - p0;
  const omega = Math.sqrt(k);
  const zeta = d / (2 * omega);
  if (dp === 0) {
    return evaluateAnalyticSpringStep(sx0, sv0, p0, omega, zeta, h);
  }
  const velTarget = dp / h;
  if (!Number.isFinite(velTarget) || (omega * h < 1e-3 && d * h < 1e-3)) {
    const free = evaluateAnalyticSpringStep(sx0, sv0, p0, omega, zeta, h);
    const dh = d * h;
    const kdh2 = k * h * h;
    const y = kdh2 * dp * ((1 / 6) - dh / 24 + (dh * dh - kdh2) / 120);
    const vy = k * h * dp * (0.5 - dh / 6 + (dh * dh - kdh2) / 24);
    return {
      x: normZero(free.x + y),
      v: normZero(free.v + vy),
    };
  }
  if (Math.abs(velTarget) < 1e-12) {
    return evaluateAnalyticSpringStep(sx0, sv0, p0, omega, zeta, h);
  }
  const scale = Math.max(1, Math.abs(sx0), Math.abs(p0), Math.abs(p1));
  if (d === 0 && omega * h < 1e-2) {
    const free = evaluateAnalyticSpringStep(sx0, sv0, p0, omega, zeta, h);
    const wt = omega * h;
    const wt2 = wt * wt;
    const y = k * dp * h * h * (1 / 6 - wt2 / 120 + (wt2 * wt2) / 5040 - (wt2 * wt2 * wt2) / 362880);
    const vy = k * dp * h * (0.5 - wt2 / 24 + (wt2 * wt2) / 720 - (wt2 * wt2 * wt2) / 40320);
    return { x: normZero(free.x + y), v: normZero(free.v + vy) };
  }
  if (d * d > 4 * k && Math.abs(d * velTarget) > 1e3 * k * scale) {
    // Cancellation-free overdamped Laplace convolution form (zero d/k division).
    const free = evaluateAnalyticSpringStep(sx0, sv0, p0, omega, zeta, h);
    const disc = Math.max(0, d * d - 4 * k);
    const r2 = -0.5 * (d + Math.sqrt(disc));
    const r1 = -k / (-r2);
    const denom = r1 - r2;
    const y = (k * dp * h) * (phi2(r1 * h) - phi2(r2 * h)) / denom;
    const vy = (k * dp) * (phi1(r1 * h) - phi1(r2 * h)) / denom;
    return {
      x: normZero(free.x + y),
      v: normZero(free.v + vy),
    };
  }
  // Particular solution: x_p(t) = p0 + velTarget * (t - d / k)
  const lagOffset = (d / k) * velTarget;
  const xp0 = p0 - lagOffset;
  const xp1 = p1 - lagOffset;
  const hom = evaluateAnalyticSpringStep(sx0 - xp0, sv0 - velTarget, 0, omega, zeta, h);
  return {
    x: normZero(xp1 + hom.x),
    v: normZero(velTarget + hom.v),
  };
}

function binarySearchLastEvent(events, frame) {
  let lo = 0;
  let hi = events.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].frame <= frame) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Deterministic O(log K) Prop Grip & Handoff Timeline supporting all 16 `STICK_PROP_SOCKETS`.
 */
export class PropGripTimeline {
  constructor(opts = {}) {
    assertPlainObject(opts, 'PropGripTimeline', PROP_TIMELINE_OPT_KEYS);
    this.fps = opts.fps !== undefined ? assertPosFinite(opts.fps, 'PropGripTimeline.fps') : LAYOUT.fps;
    this.durationFrames = opts.durationFrames !== undefined
      ? assertIntRange(opts.durationFrames, 1, 360000, 'PropGripTimeline.durationFrames')
      : 600;
    const space = opts.space !== undefined ? nfc(opts.space).trim() : '2d';
    if (!VALID_SPACES.has(space)) {
      throw new RangeError(`PropGripTimeline.space must be '2d' or '3d', got "${opts.space}"`);
    }
    this.space = space;
    this.gravity = Object.freeze(normalizeGravity(opts.gravity, space, 'PropGripTimeline.gravity'));
    this.groundY = opts.groundY !== undefined && opts.groundY !== null
      ? assertFinite(opts.groundY, 'PropGripTimeline.groundY')
      : null;
    this.groundZ = opts.groundZ !== undefined && opts.groundZ !== null
      ? assertFinite(opts.groundZ, 'PropGripTimeline.groundZ')
      : null;
    this.worldToPxScale = opts.worldToPxScale !== undefined
      ? assertPosFinite(opts.worldToPxScale, 'PropGripTimeline.worldToPxScale')
      : 180;

    if (opts.actorSampler !== undefined && opts.actorSampler !== null && typeof opts.actorSampler !== 'function') {
      throw new TypeError('PropGripTimeline.actorSampler must be a function or null');
    }
    this._actorSampler = opts.actorSampler ?? null;
    this._actorsById = normalizeMapOrObject(opts.actorsById, 'PropGripTimeline.actorsById');

    // Parse initial prop states.
    this._initialStates = new Map();
    const rawInit = normalizeMapOrObject(opts.initialStates, 'PropGripTimeline.initialStates');
    for (const [propId, st] of rawInit.entries()) {
      assertPlainObject(st, `initialStates.${propId}`, INITIAL_PROP_STATE_KEYS);
      this._initialStates.set(propId, Object.freeze({
        position: normalizeVec(st.position, space, `initialStates.${propId}.position`),
        velocity: normalizeVec(st.velocity, space, `initialStates.${propId}.velocity`),
        rotation: st.rotation !== undefined ? assertFinite(st.rotation, `initialStates.${propId}.rotation`) : 0,
      }));
    }

    // Parse, validate, sort, and verify non-overlapping intervals per prop.
    const rawEvents = opts.events ?? [];
    if (!Array.isArray(rawEvents)) {
      throw new TypeError('PropGripTimeline.events must be an array');
    }

    const byProp = new Map();
    const allNormalized = [];
    const seenExplicitIds = new Set();
    const seenAllIds = new Set();
    for (let i = 0; i < rawEvents.length; i++) {
      const ev = rawEvents[i];
      assertPlainObject(ev, `events[${i}]`, GRIP_EVENT_KEYS);
      const propId = assertSafeId(ev.propId, `events[${i}].propId`);
      if (typeof ev.mode !== 'string') {
        throw new TypeError(`events[${i}].mode must be a string`);
      }
      const mode = nfc(ev.mode).trim();
      if (!GRIP_MODE_SET.has(mode)) {
        throw new RangeError(`events[${i}].mode "${mode}" must be one of ${GRIP_MODES.join(', ')}`);
      }
      const frame = assertIntRange(ev.frame, 0, this.durationFrames - 1, `events[${i}].frame`);
      const endFrame = ev.endFrame !== undefined && ev.endFrame !== null
        ? assertIntRange(ev.endFrame, frame, this.durationFrames, `events[${i}].endFrame`)
        : null;
      if (endFrame !== null && endFrame === frame && ACTIVE_GRIP_MODES.has(mode)) {
        throw new RangeError(`events[${i}].endFrame (${endFrame}) must be > frame (${frame}) for mode "${mode}"`);
      }

      let actorId = null;
      if (ev.actorId !== undefined && ev.actorId !== null) {
        actorId = assertSafeId(ev.actorId, `events[${i}].actorId`);
      }
      if (ACTIVE_GRIP_MODES.has(mode) && !actorId) {
        throw new RangeError(`events[${i}].actorId is required for mode "${mode}"`);
      }

      let socket = null;
      if (ev.socket !== undefined && ev.socket !== null) {
        if (typeof ev.socket !== 'string') {
          throw new TypeError(`events[${i}].socket must be a string`);
        }
        socket = nfc(ev.socket).trim();
        if (!SOCKET_SET.has(socket)) {
          throw new RangeError(`events[${i}].socket "${socket}" must be one of ${STICK_PROP_SOCKETS.join(', ')}`);
        }
      }
      if (ACTIVE_GRIP_MODES.has(mode) && !socket) {
        throw new RangeError(`events[${i}].socket is required for mode "${mode}"`);
      }

      let handoffTo = null;
      if (ev.handoffTo !== undefined && ev.handoffTo !== null) {
        if (mode !== 'release' && mode !== 'grab') {
          throw new RangeError(`events[${i}].handoffTo is only supported on 'release' or 'grab' events, got mode "${mode}"`);
        }
        assertPlainObject(ev.handoffTo, `events[${i}].handoffTo`, HANDOFF_KEYS);
        const hActor = assertSafeId(ev.handoffTo.actorId, `events[${i}].handoffTo.actorId`);
        if (typeof ev.handoffTo.socket !== 'string') {
          throw new TypeError(`events[${i}].handoffTo.socket must be a string`);
        }
        const hSocket = nfc(ev.handoffTo.socket).trim();
        if (!SOCKET_SET.has(hSocket)) {
          throw new RangeError(
            `events[${i}].handoffTo.socket "${hSocket}" must be one of ${STICK_PROP_SOCKETS.join(', ')}`,
          );
        }
        const defaultHFrame = mode === 'grab' && endFrame !== null && endFrame < this.durationFrames
          ? endFrame
          : frame;
        const hFrame = ev.handoffTo.frame !== undefined
          ? assertIntRange(ev.handoffTo.frame, frame, this.durationFrames - 1, `events[${i}].handoffTo.frame`)
          : defaultHFrame;
        if (mode === 'grab' && hFrame === frame) {
          throw new RangeError(`events[${i}].handoffTo.frame (${hFrame}) must be > frame (${frame}) for mode "grab"`);
        }
        handoffTo = Object.freeze({ actorId: hActor, socket: hSocket, frame: hFrame });
      }

      let foleyPreset = DEFAULT_INTERACTION_PRESETS[mode];
      if (ev.foleyPreset !== undefined && ev.foleyPreset !== null) {
        const resolved = resolveFoleyPreset(nfc(ev.foleyPreset));
        if (!resolved) {
          throw new RangeError(`Unknown foleyPreset "${ev.foleyPreset}" in events[${i}]`);
        }
        foleyPreset = resolved;
      }

      const restitution = ev.restitution !== undefined
        ? assertFinite(ev.restitution, `events[${i}].restitution`)
        : 0;
      if (restitution < 0 || restitution > 1) {
        throw new RangeError(`events[${i}].restitution must be in [0, 1], got ${restitution}`);
      }
      const friction = ev.friction !== undefined
        ? assertFinite(ev.friction, `events[${i}].friction`)
        : 0;
      if (friction < 0 || friction > 1) {
        throw new RangeError(`events[${i}].friction must be in [0, 1], got ${friction}`);
      }
      const volume = ev.volume !== undefined
        ? assertFinite(ev.volume, `events[${i}].volume`)
        : 0.72;
      if (volume < 0 || volume > 1) {
        throw new RangeError(`events[${i}].volume must be in [0, 1], got ${volume}`);
      }

      const hasExplicitId = ev.id !== undefined;
      const evId = hasExplicitId
        ? assertSafeId(ev.id, `events[${i}].id`)
        : `${propId}_${mode}_f${frame}_${i}`;
      if (hasExplicitId && seenExplicitIds.has(evId)) {
        throw new RangeError(`Duplicate event id "${evId}" in PropGripTimeline`);
      }
      if (seenAllIds.has(evId)) {
        throw new RangeError(`Conflicting event id "${evId}" in PropGripTimeline`);
      }
      if (hasExplicitId) seenExplicitIds.add(evId);
      seenAllIds.add(evId);

      const normalized = Object.freeze({
        id: evId,
        propId,
        actorId,
        socket,
        frame,
        endFrame,
        mode,
        position: ev.position !== undefined && ev.position !== null ? Object.freeze(normalizeVec(ev.position, space, `events[${i}].position`)) : null,
        velocity: ev.velocity !== undefined && ev.velocity !== null ? Object.freeze(normalizeVec(ev.velocity, space, `events[${i}].velocity`)) : null,
        rotation: ev.rotation !== undefined && ev.rotation !== null ? assertFinite(ev.rotation, `events[${i}].rotation`) : null,
        offset: ev.offset !== undefined && ev.offset !== null ? Object.freeze(normalizeVec(ev.offset, space, `events[${i}].offset`)) : Object.freeze({ x: 0, y: 0, z: 0 }),
        handoffTo,
        gravity: ev.gravity !== undefined && ev.gravity !== null ? Object.freeze(normalizeGravity(ev.gravity, space, `events[${i}].gravity`)) : this.gravity,
        groundY: ev.groundY !== undefined && ev.groundY !== null
          ? assertFinite(ev.groundY, `events[${i}].groundY`)
          : this.groundY,
        groundZ: ev.groundZ !== undefined && ev.groundZ !== null
          ? assertFinite(ev.groundZ, `events[${i}].groundZ`)
          : this.groundZ,
        restitution,
        friction,
        foleyPreset,
        volume,
        _order: i,
      });

      if (!byProp.has(propId)) byProp.set(propId, []);
      if (handoffTo && mode === 'release' && handoffTo.frame === frame) {
        // Immediate same-frame handoff promotes the release slot directly into the receiving grab.
        const promotedId = `${normalized.id}_handoff`;
        if (seenAllIds.has(promotedId)) {
          throw new RangeError(`Conflicting generated handoff event id "${promotedId}" in PropGripTimeline`);
        }
        seenAllIds.add(promotedId);
        const promoted = Object.freeze({
          ...normalized,
          id: promotedId,
          actorId: handoffTo.actorId,
          socket: handoffTo.socket,
          endFrame: null,
          mode: 'grab',
          velocity: null,
          offset: Object.freeze({ x: 0, y: 0, z: 0 }),
          handoffTo: null,
          gravity: this.gravity,
          groundY: this.groundY,
          groundZ: this.groundZ,
          restitution: 0,
          friction: 0,
          foleyPreset: DEFAULT_INTERACTION_PRESETS.grab,
          _handoffFromRelease: true,
          _releaseFoleyPreset: normalized.foleyPreset,
          _releaseActorId: normalized.actorId,
          _releaseSocket: normalized.socket,
          _releasePosition: normalized.position
            ? Object.freeze({
                x: normZero(normalized.position.x + normalized.offset.x),
                y: normZero(normalized.position.y + normalized.offset.y),
                z: normZero(normalized.position.z + normalized.offset.z),
              })
            : null,
          _releaseOffset: normalized.offset,
        });
        byProp.get(propId).push(promoted);
        allNormalized.push(promoted);
      } else {
        byProp.get(propId).push(normalized);
        allNormalized.push(normalized);

        // Materialize explicit future handoff as a contiguous follow-up grab event on the same prop.
        if (handoffTo && (mode === 'release' || mode === 'grab')) {
          const handoffId = `${normalized.id}_handoff`;
          if (seenAllIds.has(handoffId)) {
            throw new RangeError(`Conflicting generated handoff event id "${handoffId}" in PropGripTimeline`);
          }
          seenAllIds.add(handoffId);
          const hEvent = Object.freeze({
            id: handoffId,
            propId,
            actorId: handoffTo.actorId,
            socket: handoffTo.socket,
            frame: handoffTo.frame,
            endFrame: null,
            mode: 'grab',
            position: null,
            velocity: null,
            rotation: normalized.rotation,
            offset: Object.freeze({ x: 0, y: 0, z: 0 }),
            handoffTo: null,
            gravity: this.gravity,
            groundY: this.groundY,
            groundZ: this.groundZ,
            restitution: 0,
            friction: 0,
            foleyPreset: DEFAULT_INTERACTION_PRESETS.grab,
            volume: normalized.volume,
            _order: i + 0.5,
          });
          allNormalized.push({ ...hEvent, _isImplicitHandoff: true });
        }
      }
    }

    // Integrate implicit handoffs; reject loudly if colliding with an explicit event at the same frame.
    const explicitFramesByProp = new Map();
    for (const [pid, list] of byProp.entries()) {
      explicitFramesByProp.set(pid, new Set(list.map((e) => e.frame)));
    }
    for (const e of allNormalized) {
      if (!e._isImplicitHandoff) continue;
      if (explicitFramesByProp.get(e.propId).has(e.frame)) {
        throw new RangeError(
          `Conflicting handoffTo for prop "${e.propId}" at frame ${e.frame}: collides with an explicit event`,
        );
      }
      const clean = { ...e };
      delete clean._isImplicitHandoff;
      byProp.get(e.propId).push(Object.freeze(clean));
    }

    // Sort and validate strict non-overlap for every prop's interval list.
    this._eventsByProp = new Map();
    for (const [propId, list] of byProp.entries()) {
      list.sort((a, b) => (a.frame - b.frame) || (a._order - b._order));
      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1];
        const curr = list[i];
        if (prev.frame === curr.frame) {
          throw new RangeError(
            `Conflicting simultaneous events for prop "${propId}" at frame ${curr.frame} (${prev.mode} vs ${curr.mode})`,
          );
        }
        if (ACTIVE_GRIP_MODES.has(prev.mode) && prev.endFrame !== null && curr.frame < prev.endFrame) {
          throw new RangeError(
            `Overlapping grip interval for prop "${propId}": [${prev.frame}, ${prev.endFrame}) overlaps ${curr.mode} at frame ${curr.frame}`,
          );
        }
      }
      this._eventsByProp.set(propId, Object.freeze(list));
    }
  }

  getPropIds() {
    return Object.freeze(Array.from(this._eventsByProp.keys()));
  }

  _sampleSocket(actorId, socket, frame, runtimeActors, runtimeSampler) {
    if (runtimeSampler) {
      const res = runtimeSampler(actorId, socket, frame);
      if (res && typeof res === 'object') {
        if (Array.isArray(res)) {
          return { x: assertFinite(res[0], 'sampler[0]'), y: assertFinite(res[1], 'sampler[1]'), z: assertFinite(res[2] ?? 0, 'sampler[2]'), rotation: 0 };
        }
        return {
          x: assertFinite(res.x, 'sampler.x'),
          y: assertFinite(res.y, 'sampler.y'),
          z: res.z !== undefined ? assertFinite(res.z, 'sampler.z') : 0,
          rotation: res.rotation !== undefined ? assertFinite(res.rotation, 'sampler.rotation') : (res.angle !== undefined ? assertFinite(res.angle, 'sampler.angle') : 0),
        };
      }
    }
    const actor = runtimeActors?.get(actorId) ?? this._actorsById.get(actorId) ?? null;
    if (actor) {
      return resolveActorSocketWorld(actor, socket, frame, this.fps, this.space, this.worldToPxScale);
    }
    if (this._actorSampler) {
      const res = this._actorSampler(actorId, socket, frame);
      if (res && typeof res === 'object') {
        if (Array.isArray(res)) {
          return { x: assertFinite(res[0], 'actorSampler[0]'), y: assertFinite(res[1], 'actorSampler[1]'), z: assertFinite(res[2] ?? 0, 'actorSampler[2]'), rotation: 0 };
        }
        return {
          x: assertFinite(res.x, 'actorSampler.x'),
          y: assertFinite(res.y, 'actorSampler.y'),
          z: res.z !== undefined ? assertFinite(res.z, 'actorSampler.z') : 0,
          rotation: res.rotation !== undefined ? assertFinite(res.rotation, 'actorSampler.rotation') : (res.angle !== undefined ? assertFinite(res.angle, 'actorSampler.angle') : 0),
        };
      }
    }
    return null;
  }

  _resolveReleaseOrigin(events, idx, runtimeActors, runtimeSampler) {
    const ev = events[idx];
    if (ev.position) {
      return {
        x: normZero(ev.position.x + ev.offset.x),
        y: normZero(ev.position.y + ev.offset.y),
        z: normZero(ev.position.z + ev.offset.z),
        rotation: ev.rotation ?? 0,
      };
    }
    if (ev.actorId && ev.socket) {
      const s = this._sampleSocket(ev.actorId, ev.socket, ev.frame, runtimeActors, runtimeSampler);
      if (s) {
        return {
          x: normZero(s.x + ev.offset.x),
          y: normZero(s.y + ev.offset.y),
          z: normZero(s.z + ev.offset.z),
          rotation: ev.rotation ?? s.rotation,
        };
      }
    }
    if (idx > 0) {
      const prev = events[idx - 1];
      if (ACTIVE_GRIP_MODES.has(prev.mode)) {
        const refFrame = prev.endFrame !== null ? Math.min(ev.frame, prev.endFrame) : ev.frame;
        const s = this._sampleSocket(prev.actorId, prev.socket, refFrame, runtimeActors, runtimeSampler);
        if (s) {
          return {
            x: normZero(s.x + prev.offset.x),
            y: normZero(s.y + prev.offset.y),
            z: normZero(s.z + prev.offset.z),
            rotation: ev.rotation ?? prev.rotation ?? s.rotation,
          };
        }
        if (prev.position) {
          return {
            x: normZero(prev.position.x + prev.offset.x),
            y: normZero(prev.position.y + prev.offset.y),
            z: normZero(prev.position.z + prev.offset.z),
            rotation: ev.rotation ?? prev.rotation ?? 0,
          };
        }
      } else if (prev.mode === 'throw') {
        const prevBall = this._evaluateBallisticEvent(events, idx - 1, ev.frame, runtimeActors, runtimeSampler);
        return {
          x: prevBall.x,
          y: prevBall.y,
          z: prevBall.z,
          rotation: ev.rotation ?? prevBall.rotation,
        };
      } else if (prev.mode === 'release') {
        const prevOrigin = this._resolveReleaseOrigin(events, idx - 1, runtimeActors, runtimeSampler);
        return {
          x: prevOrigin.x,
          y: prevOrigin.y,
          z: prevOrigin.z,
          rotation: ev.rotation ?? prevOrigin.rotation,
        };
      }
    }
    const init = this._initialStates.get(ev.propId);
    if (init) {
      return { x: init.position.x, y: init.position.y, z: init.position.z, rotation: ev.rotation ?? init.rotation };
    }
    return { x: 0, y: 0, z: 0, rotation: ev.rotation ?? 0 };
  }

  _resolveReleaseVelocity(events, idx, runtimeActors, runtimeSampler) {
    const ev = events[idx];
    if (ev.velocity) return ev.velocity;
    const prev = idx > 0 ? events[idx - 1] : null;
    if (prev && ACTIVE_GRIP_MODES.has(prev.mode) && ev.frame > prev.frame) {
      const sampleFrame = prev.endFrame !== null ? Math.min(ev.frame, prev.endFrame) : ev.frame;
      if (sampleFrame > prev.frame) {
        const sNow = this._sampleSocket(prev.actorId, prev.socket, sampleFrame, runtimeActors, runtimeSampler);
        const sPrev = this._sampleSocket(prev.actorId, prev.socket, Math.max(prev.frame, sampleFrame - 1), runtimeActors, runtimeSampler);
        if (sNow && sPrev) {
          return {
            x: normZero((sNow.x - sPrev.x) * this.fps),
            y: normZero((sNow.y - sPrev.y) * this.fps),
            z: normZero((sNow.z - sPrev.z) * this.fps),
          };
        }
      }
    }
    return { x: 0, y: 0, z: 0 };
  }

  _evaluateBallisticEvent(events, idx, frame, runtimeActors, runtimeSampler) {
    const ev = events[idx];
    const origin = this._resolveReleaseOrigin(events, idx, runtimeActors, runtimeSampler);
    const v0 = this._resolveReleaseVelocity(events, idx, runtimeActors, runtimeSampler);
    const dt = (frame - ev.frame) / this.fps;
    const g = ev.gravity;

    if (this.space === '3d') {
      const zRes = solveAnalyticBallisticAxis(origin.z, v0.z, g.z, dt, ev.groundZ, ev.restitution, -1);
      const slide = solveCoulombSlide3D(
        origin.x,
        origin.y,
        v0.x,
        v0.y,
        g.x,
        g.y,
        dt,
        zRes.settleTime,
        Math.abs(g.z),
        ev.friction,
      );
      return {
        x: slide.x,
        y: slide.y,
        z: zRes.pos,
        vx: slide.vx,
        vy: slide.vy,
        vz: zRes.vel,
        rotation: normZero(origin.rotation),
        inContact: zRes.inContact,
      };
    }

    const yRes = solveAnalyticBallisticAxis(origin.y, v0.y, g.y, dt, ev.groundY, ev.restitution, 1);
    const slide = solveCoulombSlide2D(
      origin.x,
      v0.x,
      g.x,
      dt,
      yRes.settleTime,
      Math.abs(g.y),
      ev.friction,
    );
    return {
      x: slide.x,
      y: yRes.pos,
      z: 0,
      vx: slide.vx,
      vy: yRes.vel,
      vz: 0,
      rotation: normZero(origin.rotation),
      inContact: yRes.inContact,
    };
  }

  evaluatePropState(propId, frame, opts = {}) {
    const cleanId = assertSafeId(propId, 'evaluatePropState propId');
    const f = assertIntRange(frame, 0, this.durationFrames - 1, 'evaluatePropState frame');
    assertPlainObject(opts, 'evaluatePropState opts', new Set(['actorsById', 'actorSampler']));
    const runtimeActors = opts.actorsById ? normalizeMapOrObject(opts.actorsById, 'actorsById') : null;
    const runtimeSampler = opts.actorSampler ?? null;
    if (runtimeSampler !== null && typeof runtimeSampler !== 'function') {
      throw new TypeError('evaluatePropState opts.actorSampler must be a function');
    }

    const events = this._eventsByProp.get(cleanId);
    const init = this._initialStates.get(cleanId) ?? {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      rotation: 0,
    };

    if (!events || events.length === 0) {
      return Object.freeze({
        propId: cleanId,
        frame: f,
        mode: 'rest',
        holderId: null,
        socket: null,
        position: formatVec(init.position, this.space),
        velocity: formatVec(init.velocity, this.space),
        rotation: normZero(init.rotation),
        active: false,
        contactAlpha: 0,
      });
    }

    const idx = binarySearchLastEvent(events, f);
    if (idx < 0) {
      return Object.freeze({
        propId: cleanId,
        frame: f,
        mode: 'rest',
        holderId: null,
        socket: null,
        position: formatVec(init.position, this.space),
        velocity: formatVec(init.velocity, this.space),
        rotation: normZero(init.rotation),
        active: false,
        contactAlpha: 0,
      });
    }

    const ev = events[idx];
    if (ACTIVE_GRIP_MODES.has(ev.mode)) {
      if (ev.endFrame !== null && f >= ev.endFrame) {
        const endOrigin = this._sampleSocket(ev.actorId, ev.socket, ev.endFrame, runtimeActors, runtimeSampler)
          ?? ev.position
          ?? init.position;
        return Object.freeze({
          propId: cleanId,
          frame: f,
          mode: 'release',
          holderId: null,
          socket: null,
          position: formatVec({
            x: endOrigin.x + ev.offset.x,
            y: endOrigin.y + ev.offset.y,
            z: endOrigin.z + ev.offset.z,
          }, this.space),
          velocity: formatVec({ x: 0, y: 0, z: 0 }, this.space),
          rotation: normZero(ev.rotation ?? endOrigin.rotation ?? init.rotation),
          active: false,
          contactAlpha: 0,
        });
      }
      const s = this._sampleSocket(ev.actorId, ev.socket, f, runtimeActors, runtimeSampler);
      const pos = s
        ? { x: s.x + ev.offset.x, y: s.y + ev.offset.y, z: s.z + ev.offset.z }
        : (ev.position ? { x: ev.position.x + ev.offset.x, y: ev.position.y + ev.offset.y, z: ev.position.z + ev.offset.z } : init.position);
      let vel = { x: 0, y: 0, z: 0 };
      if (f > ev.frame && s) {
        const sPrev = this._sampleSocket(ev.actorId, ev.socket, f - 1, runtimeActors, runtimeSampler);
        if (sPrev) {
          vel = {
            x: (s.x - sPrev.x) * this.fps,
            y: (s.y - sPrev.y) * this.fps,
            z: (s.z - sPrev.z) * this.fps,
          };
        }
      }
      return Object.freeze({
        propId: cleanId,
        frame: f,
        mode: ev.mode,
        holderId: ev.actorId,
        socket: ev.socket,
        position: formatVec(pos, this.space),
        velocity: formatVec(vel, this.space),
        rotation: normZero(ev.rotation ?? s?.rotation ?? init.rotation),
        active: true,
        contactAlpha: 1,
      });
    }

    if (ev.mode === 'release') {
      const origin = this._resolveReleaseOrigin(events, idx, runtimeActors, runtimeSampler);
      return Object.freeze({
        propId: cleanId,
        frame: f,
        mode: 'release',
        holderId: null,
        socket: null,
        position: formatVec(origin, this.space),
        velocity: formatVec({ x: 0, y: 0, z: 0 }, this.space),
        rotation: normZero(origin.rotation),
        active: false,
        contactAlpha: 0,
      });
    }

    // Exact analytic ballistic throw arc with optional ground collision, restitution bounce & C0 Coulomb slide.
    const ball = this._evaluateBallisticEvent(events, idx, f, runtimeActors, runtimeSampler);
    return Object.freeze({
      propId: cleanId,
      frame: f,
      mode: 'throw',
      holderId: null,
      socket: null,
      position: formatVec({ x: ball.x, y: ball.y, z: ball.z }, this.space),
      velocity: formatVec({ x: ball.vx, y: ball.vy, z: ball.vz }, this.space),
      rotation: ball.rotation,
      active: !ball.inContact,
      contactAlpha: ball.inContact ? 1 : 0,
    });
  }

  applyToProps(actorsById, propsById, frame, opts = {}) {
    const actors = normalizeMapOrObject(actorsById, 'applyToProps.actorsById');
    const props = normalizeMapOrObject(propsById, 'applyToProps.propsById');
    const f = assertIntRange(frame, 0, this.durationFrames - 1, 'applyToProps.frame');
    assertPlainObject(opts, 'applyToProps.opts', new Set(['actorSampler']));
    const states = Object.create(null);
    for (const propId of this._eventsByProp.keys()) {
      const st = this.evaluatePropState(propId, f, { actorsById: actors, actorSampler: opts.actorSampler ?? null });
      states[propId] = st;
      const prop = props.get(propId);
      if (!prop || typeof prop !== 'object') continue;
      if (this.space === '3d') {
        if (Array.isArray(prop.position)) {
          prop.position = [st.position[0], st.position[1], st.position[2]];
        } else {
          const p2 = world3DToRig2D(st.position, { scale: 1 / this.worldToPxScale });
          prop.x = p2.x;
          prop.y = p2.y;
          prop.rotation = st.rotation;
        }
      } else {
        if (Array.isArray(prop.position) && !('x' in prop)) {
          prop.position = rig2DToWorld3D(st.position, { scale: 1 / this.worldToPxScale });
        } else {
          prop.x = st.position.x;
          prop.y = st.position.y;
          if ('rotation' in prop) prop.rotation = st.rotation;
        }
      }
    }
    return Object.freeze(states);
  }

  buildInteractionAudioCues(arg1 = {}, arg2 = null) {
    let target = null;
    let opts = {};
    if (arg2 !== null || (arg1 && typeof arg1 === 'object' && (typeof arg1.sfx === 'function' || Array.isArray(arg1) || Array.isArray(arg1.events)))) {
      target = arg1;
      opts = arg2 ?? {};
    } else {
      opts = arg1 ?? {};
      target = opts.timeline ?? opts.target ?? null;
    }
    assertPlainObject(opts, 'buildInteractionAudioCues opts', INTERACTION_AUDIO_OPT_KEYS);

    const width = opts.width !== undefined ? assertPosFinite(opts.width, 'width') : LAYOUT.width;
    const height = opts.height !== undefined ? assertPosFinite(opts.height, 'height') : LAYOUT.height;
    const camera = opts.camera ?? null;
    const viewport = opts.viewport ?? null;
    const maxPan = opts.maxPan !== undefined ? assertFinite(opts.maxPan, 'maxPan') : 0.85;
    if (maxPan <= 0 || maxPan > 1) throw new RangeError(`maxPan must be in (0, 1], got ${maxPan}`);
    const volumeScale = opts.volumeScale !== undefined ? assertNonNegFinite(opts.volumeScale, 'volumeScale') : 1;
    const worldToPxScale = opts.worldToPxScale !== undefined ? assertPosFinite(opts.worldToPxScale, 'worldToPxScale') : this.worldToPxScale;
    const runtimeActors = opts.actorsById ? normalizeMapOrObject(opts.actorsById, 'actorsById') : null;
    const runtimeSampler = opts.actorSampler ?? null;
    if (runtimeSampler !== null && typeof runtimeSampler !== 'function') {
      throw new TypeError('buildInteractionAudioCues opts.actorSampler must be a function or null');
    }
    const camera3d = opts.camera3d ?? null;
    let customPresets = null;
    if (opts.presets !== undefined && opts.presets !== null) {
      customPresets = assertPlainObject(opts.presets, 'presets');
      const validPresetKeys = new Set([...GRIP_MODES, 'impact']);
      for (const pk of Object.getOwnPropertyNames(customPresets)) {
        if (!validPresetKeys.has(pk)) {
          throw new RangeError(`Unknown preset kind "${pk}" in buildInteractionAudioCues.presets`);
        }
        if (typeof customPresets[pk] !== 'string' || !resolveFoleyPreset(nfc(customPresets[pk]))) {
          throw new RangeError(`Unknown foley preset "${customPresets[pk]}" in presets.${pk}`);
        }
      }
    }

    const resolvePreset = (kind, fallback) => {
      if (customPresets && Object.hasOwn(customPresets, kind)) {
        return resolveFoleyPreset(nfc(customPresets[kind]));
      }
      return fallback;
    };

    const computePanForPos = (pos, t) => {
      let spatialTarget;
      if (Array.isArray(pos)) {
        if (viewport && typeof viewport.projectToWorld === 'function') {
          const p = viewport.projectToWorld(pos, t);
          spatialTarget = { x: p.x, y: p.y };
        } else if (viewport && typeof viewport.project === 'function') {
          const p = viewport.project(pos, t);
          spatialTarget = { x: p.x, y: p.y };
        } else if (camera3d && typeof camera3d.project === 'function') {
          const p = camera3d.project(pos, t);
          spatialTarget = { x: p.x, y: p.y };
        } else {
          const p2 = world3DToRig2D(pos);
          spatialTarget = { x: p2.x * worldToPxScale, y: p2.y * worldToPxScale };
        }
      } else {
        spatialTarget = pos;
      }
      return normZero(computeSpatialPan(spatialTarget, camera, { width, height, t, maxPan }));
    };

    const cues = [];
    for (const [propId, events] of this._eventsByProp.entries()) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        const st = this.evaluatePropState(propId, ev.frame, { actorsById: runtimeActors, actorSampler: runtimeSampler });
        const time = normZero(ev.frame / this.fps);
        const preset = resolvePreset(ev.mode, ev.foleyPreset);
        if (ev._handoffFromRelease) {
          let relActorId = ev._releaseActorId ?? null;
          let relSocket = ev._releaseSocket ?? null;
          let relPos = st.position;
          let resolvedFromPrev = false;
          if (relActorId && relSocket) {
            const relSample = this._sampleSocket(relActorId, relSocket, ev.frame, runtimeActors, runtimeSampler);
            if (relSample) {
              const rOff = ev._releaseOffset ?? { x: 0, y: 0, z: 0 };
              relPos = formatVec({
                x: relSample.x + rOff.x,
                y: relSample.y + rOff.y,
                z: relSample.z + rOff.z,
              }, this.space);
              resolvedFromPrev = true;
            } else if (ev._releasePosition) {
              relPos = formatVec(ev._releasePosition, this.space);
              resolvedFromPrev = true;
            }
          } else if (ev._releasePosition) {
            relPos = formatVec(ev._releasePosition, this.space);
            resolvedFromPrev = true;
          }
          if (!resolvedFromPrev && i > 0) {
            const prev = events[i - 1];
            if (ACTIVE_GRIP_MODES.has(prev.mode)) {
              relActorId = relActorId ?? prev.actorId;
              relSocket = relSocket ?? prev.socket;
              const refFrame = prev.endFrame !== null ? Math.min(ev.frame, prev.endFrame) : ev.frame;
              const pSample = this._sampleSocket(prev.actorId, prev.socket, refFrame, runtimeActors, runtimeSampler);
              if (pSample) {
                relPos = formatVec({
                  x: pSample.x + prev.offset.x,
                  y: pSample.y + prev.offset.y,
                  z: pSample.z + prev.offset.z,
                }, this.space);
              } else if (prev.position) {
                relPos = formatVec({
                  x: prev.position.x + prev.offset.x,
                  y: prev.position.y + prev.offset.y,
                  z: prev.position.z + prev.offset.z,
                }, this.space);
              }
            } else if (prev.mode === 'throw') {
              const pBall = this._evaluateBallisticEvent(events, i - 1, ev.frame, runtimeActors, runtimeSampler);
              relPos = formatVec({ x: pBall.x, y: pBall.y, z: pBall.z }, this.space);
            } else if (prev.mode === 'release') {
              const pOrig = this._resolveReleaseOrigin(events, i - 1, runtimeActors, runtimeSampler);
              relPos = formatVec(pOrig, this.space);
            }
          }
          cues.push(Object.freeze({
            id: `${ev.id}_release_cue`,
            propId,
            actorId: relActorId,
            frame: ev.frame,
            time,
            kind: 'release',
            preset: resolvePreset('release', ev._releaseFoleyPreset ?? DEFAULT_INTERACTION_PRESETS.release),
            volume: normZero(clamp(ev.volume * volumeScale, 0, 1)),
            pitch: 1,
            pan: computePanForPos(relPos, time),
            label: `${propId}:release`,
          }));
        }
        cues.push(Object.freeze({
          id: `${ev.id}_cue`,
          propId,
          actorId: ev.actorId,
          frame: ev.frame,
          time,
          kind: ev.mode,
          preset,
          volume: normZero(clamp(ev.volume * volumeScale, 0, 1)),
          pitch: 1,
          pan: computePanForPos(st.position, time),
          label: `${propId}:${ev.mode}`,
        }));

        // Emit exact analytic ground-impact cues (including attenuated bounces) using throw ballistic position.
        if (ev.mode === 'throw') {
          const origin = this._resolveReleaseOrigin(events, i, runtimeActors, runtimeSampler);
          const v0 = this._resolveReleaseVelocity(events, i, runtimeActors, runtimeSampler);
          const gAxis = this.space === '3d' ? ev.gravity.z : ev.gravity.y;
          const pAxis = this.space === '3d' ? origin.z : origin.y;
          const vAxis = this.space === '3d' ? v0.z : v0.y;
          const ground = this.space === '3d' ? ev.groundZ : ev.groundY;
          const gDown = this.space === '3d' ? -1 : 1;
          const nextFrame = events[i + 1]?.frame ?? this.durationFrames;
          const maxDt = (nextFrame - ev.frame) / this.fps;
          if (ground !== null && maxDt > 0) {
            const h0 = gDown === 1 ? ground - pAxis : pAxis - ground;
            const vh0 = gDown === 1 ? -vAxis : vAxis;
            const r = clamp(ev.restitution, 0, 1);
            const impacts = [];
            if (Math.abs(gAxis) < 1e-12) {
              if (vh0 < 0 && h0 > 1e-9) {
                const t0 = h0 / (-vh0);
                if (t0 > 1e-6 && t0 < maxDt) {
                  impacts.push({ t: t0, att: 1, k: 0 });
                }
              }
            } else if (gAxis * gDown > 0 && (h0 > 1e-9 || vh0 > 0)) {
              const gAbs = Math.abs(gAxis);
              const disc = vh0 * vh0 + 2 * gAbs * h0;
              if (disc >= 0) {
                const t0 = (vh0 + Math.sqrt(disc)) / gAbs;
                if (t0 > 1e-6 && t0 < maxDt) {
                  const vImp0 = Math.abs(vh0 - gAbs * t0);
                  const minVThreshold = Math.max(this.space === '3d' ? 0.1 : 10, vImp0 * 0.08);
                  let tAcc = t0;
                  let vCur = vImp0;
                  for (let k = 0; k < MAX_BOUNCE_AUDIO_CUES; k++) {
                    if (tAcc >= maxDt) break;
                    impacts.push({ t: tAcc, att: vImp0 > 1e-9 ? clamp(vCur / vImp0, 0.08, 1) : 1, k });
                    if (r <= 1e-6) break;
                    const vNext = vCur * r;
                    if (vNext <= minVThreshold) break;
                    const periodNext = (2 * vNext) / gAbs;
                    tAcc += periodNext;
                    vCur = vNext;
                  }
                }
              }
            }
            const emittedImpFrames = new Set();
            for (const imp of impacts) {
              const impFrame = Math.min(nextFrame - 1, this.durationFrames - 1, ev.frame + Math.round(imp.t * this.fps));
              if (impFrame <= ev.frame || emittedImpFrames.has(impFrame)) continue;
              emittedImpFrames.add(impFrame);
              const impTime = normZero(impFrame / this.fps);
              const tPos = imp.t;
              const impPos = this.space === '3d'
                ? [
                    normZero(origin.x + v0.x * tPos + 0.5 * ev.gravity.x * tPos * tPos),
                    normZero(origin.y + v0.y * tPos + 0.5 * ev.gravity.y * tPos * tPos),
                    normZero(ground),
                  ]
                : {
                    x: normZero(origin.x + v0.x * tPos + 0.5 * ev.gravity.x * tPos * tPos),
                    y: normZero(ground),
                  };
              cues.push(Object.freeze({
                id: `${ev.id}_impact_f${impFrame}`,
                propId,
                actorId: ev.actorId,
                frame: impFrame,
                time: impTime,
                kind: 'impact',
                preset: resolvePreset('impact', DEFAULT_INTERACTION_PRESETS.impact),
                volume: normZero(clamp(ev.volume * 1.05 * imp.att * volumeScale, 0, 1)),
                pitch: normZero(0.96 + Math.min(imp.k, 8) * 0.04),
                pan: computePanForPos(impPos, impTime),
                label: `${propId}:impact`,
              }));
            }
          }
        }
      }
    }

    cues.sort((a, b) => (a.frame - b.frame) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    if (target !== null && target !== undefined) {
      let byPlan = BOUND_INTERACTION_CUES.get(target);
      if (!byPlan) {
        byPlan = new WeakMap();
        BOUND_INTERACTION_CUES.set(target, byPlan);
      }
      let seen = byPlan.get(this._eventsByProp);
      if (!seen) {
        seen = new Map();
        byPlan.set(this._eventsByProp, seen);
      }
      const isTimeline = typeof target.sfx === 'function';
      const isArray = Array.isArray(target);
      const isEventsObj = !isTimeline && !isArray && Array.isArray(target.events);
      if (!isTimeline && !isArray && !isEventsObj) {
        throw new TypeError('buildInteractionAudioCues target must be a Timeline, AudioEventGraph, Array, or null');
      }
      const removeById = (arr, id) => {
        if (!Array.isArray(arr)) return;
        for (let j = arr.length - 1; j >= 0; j--) {
          if (arr[j] && arr[j].id === id) arr.splice(j, 1);
        }
      };
      for (const cue of cues) {
        const sig = `${cue.preset}|${cue.volume}|${cue.pan}|${cue.pitch}|${cue.label}`;
        if (seen.get(cue.id) === sig) continue;
        if (seen.has(cue.id)) {
          if (isTimeline) removeById(target.sfxEvents, cue.id);
          else if (isArray) removeById(target, cue.id);
          else removeById(target.events, cue.id);
        }
        seen.set(cue.id, sig);
        if (isTimeline) {
          target.sfx({
            id: cue.id,
            preset: cue.preset,
            volume: cue.volume,
            pitch: cue.pitch,
            pan: cue.pan,
            label: cue.label,
          }, cue.time);
        } else if (isArray) {
          target.push(cue);
        } else {
          target.events.push(cue);
        }
      }
    }

    return Object.freeze(cues);
  }
}

/**
 * Deterministic executor for `fremion.motion/v2` `physicsBindings` (`<= 32` bindings).
 */
export class PhysicsBindingSolver {
  constructor(bindings, opts = {}) {
    if (!Array.isArray(bindings) || bindings.length > MAX_PHYSICS_BINDINGS_LIMIT) {
      throw new RangeError(`PhysicsBindingSolver requires an array with <= ${MAX_PHYSICS_BINDINGS_LIMIT} bindings`);
    }
    assertPlainObject(opts, 'PhysicsBindingSolver opts', SOLVER_OPT_KEYS);

    this.fps = opts.fps !== undefined ? assertPosFinite(opts.fps, 'PhysicsBindingSolver.fps') : LAYOUT.fps;
    this.durationFrames = opts.durationFrames !== undefined
      ? assertIntRange(opts.durationFrames, 1, 360000, 'PhysicsBindingSolver.durationFrames')
      : 120;
    const space = opts.space !== undefined ? nfc(opts.space).trim() : '2d';
    if (!VALID_SPACES.has(space)) {
      throw new RangeError(`PhysicsBindingSolver.space must be '2d' or '3d', got "${opts.space}"`);
    }
    this.space = space;
    this.groundY = opts.groundY !== undefined && opts.groundY !== null
      ? assertFinite(opts.groundY, 'PhysicsBindingSolver.groundY')
      : (space === '2d' ? 500 : null);
    this.groundZ = opts.groundZ !== undefined && opts.groundZ !== null
      ? assertFinite(opts.groundZ, 'PhysicsBindingSolver.groundZ')
      : (space === '3d' ? 0 : null);
    this.gravity = normalizeGravity(opts.gravity, space, 'PhysicsBindingSolver.gravity');
    this.contactSquashGain = opts.contactSquashGain !== undefined
      ? assertNonNegFinite(opts.contactSquashGain, 'PhysicsBindingSolver.contactSquashGain')
      : 0.0012;

    const validated = bindings.map((b, i) => validatePhysicsBinding(b, `bindings[${i}]`));
    this.bindings = Object.freeze(validated);

    const anchorTrajs = normalizeMapOrObject(opts.anchorTrajectories, 'anchorTrajectories');
    const offsets = normalizeMapOrObject(opts.offsets, 'offsets');
    const actorMap = normalizeMapOrObject(opts.actorsById ?? opts.actorById, 'actorsById');
    const actorSampler = opts.actorSampler ?? null;
    if (actorSampler !== null && typeof actorSampler !== 'function') {
      throw new TypeError('PhysicsBindingSolver.actorSampler must be a function');
    }
    const ribbonOptsMap = normalizeMapOrObject(opts.ribbonOpts, 'ribbonOpts');
    const bodyIdsRaw = normalizeMapOrObject(opts.bodyIds, 'bodyIds');
    const bodyIds = new Map();
    for (const [tk, bv] of bodyIdsRaw.entries()) {
      if (typeof bv === 'number') {
        if (!Number.isInteger(bv) || bv < 0) {
          throw new RangeError(`bodyIds.${tk} integer index must be >= 0, got ${bv}`);
        }
        bodyIds.set(tk, bv);
      } else {
        bodyIds.set(tk, assertSafeId(bv, `bodyIds.${tk}`));
      }
    }
    const bodySpecs = normalizeMapOrObject(opts.bodySpecs, 'bodySpecs');
    const externalWorld = opts.physicsWorld ?? null;
    const externalTrace = opts.simTrace ?? null;
    if (externalWorld !== null && typeof externalWorld.getEntityWorldPosition !== 'function') {
      throw new TypeError('PhysicsBindingSolver.physicsWorld must be a PhysicsWorld2D instance');
    }
    if (externalTrace !== null && typeof externalTrace.sampleAtFrame !== 'function') {
      throw new TypeError('PhysicsBindingSolver.simTrace must be a SimTrace instance');
    }

    const F = this.durationFrames;
    const dt = 1 / this.fps;

    // Sample immutable anchor trajectory for each binding.
    this._bindingTables = [];
    this._byTargetId = new Map();

    for (let bi = 0; bi < validated.length; bi++) {
      const b = validated[bi];
      if (this._byTargetId.has(b.targetId)) {
        throw new RangeError(`Duplicate physicsBinding targetId "${b.targetId}"`);
      }
      const offRaw = offsets.get(b.targetId);
      const off = offRaw ? normalizeVec(offRaw, space, `offsets.${b.targetId}`) : { x: 0, y: 0, z: 0 };

      const anchors = new Array(F);
      const traj = anchorTrajs.get(b.targetId) ?? anchorTrajs.get(b.socket) ?? null;
      const actor = actorMap.get(b.targetId) ?? actorMap.get('default') ?? null;

      for (let f = 0; f < F; f++) {
        let basePt = null;
        if (typeof traj === 'function') {
          basePt = normalizeVec(traj(f, f / this.fps), space, `anchorTrajectories.${b.targetId}()`);
        } else if (Array.isArray(traj)) {
          if (traj.length === 0) throw new RangeError(`anchorTrajectories.${b.targetId} must be non-empty`);
          const samplePt = traj[Math.min(traj.length - 1, f)];
          basePt = normalizeVec(samplePt, space, `anchorTrajectories.${b.targetId}[${f}]`);
        } else if (actorSampler) {
          const res = actorSampler(b.socket, f, b.targetId);
          if (res !== undefined && res !== null) {
            basePt = normalizeVec(res, space, 'actorSampler()');
          }
        } else if (actor) {
          const s = resolveActorSocketWorld(actor, b.socket, f, this.fps, space);
          basePt = { x: s.x, y: s.y, z: s.z };
        }
        if (!basePt) {
          if (actorMap.size > 0) {
            throw new RangeError(`Missing actor for physicsBinding targetId "${b.targetId}"`);
          }
          basePt = { x: 0, y: 0, z: 0 };
        }
        anchors[f] = {
          x: normZero(basePt.x + off.x),
          y: normZero(basePt.y + off.y),
          z: normZero(basePt.z + off.z),
        };
      }

      const frames = new Array(F);
      let ribbon = null;
      let physicsWorld = null;

      if (b.mode === 'follow') {
        for (let f = 0; f < F; f++) {
          const a = anchors[f];
          const prev = anchors[Math.max(0, f - 1)];
          const vel = f === 0 ? { x: 0, y: 0, z: 0 } : { x: (a.x - prev.x) * this.fps, y: (a.y - prev.y) * this.fps, z: (a.z - prev.z) * this.fps };
          frames[f] = Object.freeze({
            bindingIndex: bi,
            targetId: b.targetId,
            socket: b.socket,
            mode: 'follow',
            frame: f,
            position: formatVec(a, space),
            velocity: formatVec(vel, space),
            rotation: 0,
            inContact: false,
            squashX: 1,
            squashY: 1,
          });
        }
      } else if (b.mode === 'spring') {
        let sx = anchors[0].x;
        let sy = anchors[0].y;
        let sz = anchors[0].z;
        let vx = 0;
        let vy = 0;
        let vz = 0;
        for (let f = 0; f < F; f++) {
          if (f > 0) {
            const p0 = anchors[f - 1];
            const p1 = anchors[f];
            const rx = evaluateAnalyticSpringSegment(sx, vx, p0.x, p1.x, b.stiffness, b.damping, dt);
            const ry = evaluateAnalyticSpringSegment(sy, vy, p0.y, p1.y, b.stiffness, b.damping, dt);
            const rz = evaluateAnalyticSpringSegment(sz, vz, p0.z, p1.z, b.stiffness, b.damping, dt);
            sx = rx.x; vx = rx.v;
            sy = ry.x; vy = ry.v;
            sz = rz.x; vz = rz.v;
          }
          frames[f] = Object.freeze({
            bindingIndex: bi,
            targetId: b.targetId,
            socket: b.socket,
            mode: 'spring',
            frame: f,
            position: formatVec({ x: sx, y: sy, z: sz }, space),
            velocity: formatVec({ x: vx, y: vy, z: vz }, space),
            rotation: 0,
            inContact: false,
            squashX: 1,
            squashY: 1,
          });
        }
      } else if (b.mode === 'cloth') {
        const extra = ribbonOptsMap.get(b.targetId) ?? {};
        assertPlainObject(extra, `ribbonOpts.${b.targetId}`);
        for (const lk of LOCKED_SUB_OPT_KEYS) {
          if (Object.hasOwn(extra, lk)) {
            throw new RangeError(`Locked option "${lk}" is not allowed in ribbonOpts.${b.targetId}`);
          }
        }
        ribbon = new SpringRibbon({
          segments: 8,
          segmentLength: space === '3d' ? 0.14 : 14,
          gravity: space === '3d' ? { x: this.gravity.x, y: -this.gravity.z } : { x: this.gravity.x, y: this.gravity.y },
          ...extra,
          anchor: (f) => {
            const clamped = clamp(Math.round(f), 0, F - 1);
            const a = anchors[clamped];
            return space === '3d' ? { x: a.x, y: -a.z } : { x: a.x, y: a.y };
          },
          stiffness: clamp(b.stiffness / 120, 0.05, 1),
          damping: clamp(1 - b.damping / 100, 0.05, 0.999),
          durationInFrames: F,
          fps: this.fps,
          seed: b.seed,
        });
        ribbon.bake(F);
        for (let f = 0; f < F; f++) {
          const pts = ribbon.getPointsAtFrame(f);
          const tip = pts[pts.length - 1];
          const pos = space === '3d'
            ? { x: tip.x, y: anchors[f].y, z: -tip.y }
            : { x: tip.x, y: tip.y, z: 0 };
          const vel = space === '3d'
            ? { x: tip.vx, y: 0, z: -tip.vy }
            : { x: tip.vx, y: tip.vy, z: 0 };
          frames[f] = Object.freeze({
            bindingIndex: bi,
            targetId: b.targetId,
            socket: b.socket,
            mode: 'cloth',
            frame: f,
            position: formatVec(pos, space),
            velocity: formatVec(vel, space),
            rotation: 0,
            inContact: false,
            squashX: 1,
            squashY: 1,
            points: Object.freeze(pts.map((p) => Object.freeze(
              space === '3d'
                ? { x: p.x, y: anchors[f].y, z: -p.y, vx: p.vx, vy: 0, vz: -p.vy }
                : { x: p.x, y: p.y, vx: p.vx, vy: p.vy },
            ))),
          });
        }
      } else if (b.mode === 'rigid') {
        const mappedBodyId = bodyIds.get(b.targetId) ?? b.targetId;
        if (externalTrace) {
          if (externalTrace.frameCount < F) {
            throw new RangeError(
              `PhysicsBindingSolver.simTrace.frameCount (${externalTrace.frameCount}) must be >= durationFrames (${F})`,
            );
          }
          let entityIdx;
          if (typeof externalTrace.getEntityIndex === 'function') {
            entityIdx = externalTrace.getEntityIndex(mappedBodyId);
          } else if (Number.isInteger(mappedBodyId)) {
            entityIdx = assertIntRange(mappedBodyId, 0, externalTrace.entityCount - 1, `bodyIds.${b.targetId}`);
          } else if (externalTrace.entityCount === 1) {
            entityIdx = 0;
          } else {
            throw new RangeError(
              `Cannot resolve bodyId "${mappedBodyId}" on SimTrace with entityCount=${externalTrace.entityCount}; pass an integer index in bodyIds`,
            );
          }
          for (let f = 0; f < F; f++) {
            const sample = externalTrace.sampleAtFrame(f);
            const lx = sample.get(entityIdx, 'x');
            const ly = sample.get(entityIdx, 'y');
            const angle = readOptionalChannel(externalTrace, sample, entityIdx, 'angle', 0);
            const vx = readOptionalChannel(externalTrace, sample, entityIdx, 'vx', 0);
            const vy = readOptionalChannel(externalTrace, sample, entityIdx, 'vy', 0);
            const pos = space === '3d' ? { x: lx, y: anchors[f].y, z: -ly } : { x: lx, y: ly, z: 0 };
            const vel = space === '3d' ? { x: vx, y: 0, z: -vy } : { x: vx, y: vy, z: 0 };
            frames[f] = Object.freeze({
              bindingIndex: bi,
              targetId: b.targetId,
              socket: b.socket,
              mode: 'rigid',
              frame: f,
              position: formatVec(pos, space),
              velocity: formatVec(vel, space),
              rotation: normZero(angle),
              inContact: false,
              squashX: 1,
              squashY: 1,
            });
          }
        } else if (externalWorld) {
          physicsWorld = externalWorld;
          const trace = physicsWorld.trace ?? physicsWorld.bake(F);
          if (trace.frameCount < F) {
            throw new RangeError(
              `PhysicsBindingSolver.physicsWorld trace.frameCount (${trace.frameCount}) must be >= durationFrames (${F})`,
            );
          }
          const idx = physicsWorld.getEntityIndex(mappedBodyId);
          for (let f = 0; f < F; f++) {
            const wp = physicsWorld.getEntityWorldPosition(idx, f);
            const sample = trace.sampleAtFrame(f);
            const angle = readOptionalChannel(trace, sample, idx, 'angle', 0);
            const vx = readOptionalChannel(trace, sample, idx, 'vx', 0);
            const vy = readOptionalChannel(trace, sample, idx, 'vy', 0);
            const pos = space === '3d' ? { x: wp.x, y: anchors[f].y, z: -wp.y } : { x: wp.x, y: wp.y, z: 0 };
            const vel = space === '3d' ? { x: vx, y: 0, z: -vy } : { x: vx, y: vy, z: 0 };
            frames[f] = Object.freeze({
              bindingIndex: bi,
              targetId: b.targetId,
              socket: b.socket,
              mode: 'rigid',
              frame: f,
              position: formatVec(pos, space),
              velocity: formatVec(vel, space),
              rotation: normZero(angle),
              inContact: false,
              squashX: 1,
              squashY: 1,
            });
          }
        } else {
          // Construct a local deterministic PhysicsWorld2D coupled at frame 0 anchor pose with solid floor bounds.
          const spec = bodySpecs.get(b.targetId) ?? {};
          assertPlainObject(spec, `bodySpecs.${b.targetId}`);
          for (const lk of LOCKED_SUB_OPT_KEYS) {
            if (Object.hasOwn(spec, lk)) {
              throw new RangeError(`Locked option "${lk}" is not allowed in bodySpecs.${b.targetId}`);
            }
          }
          const restVal = opts.restitution !== undefined
            ? assertFinite(opts.restitution, 'PhysicsBindingSolver.restitution')
            : 0.35;
          if (restVal < 0 || restVal > 1) {
            throw new RangeError(`PhysicsBindingSolver.restitution must be in [0, 1], got ${restVal}`);
          }
          const a0 = anchors[0];
          const bodyY0 = space === '3d' ? -a0.z : a0.y;
          const floorY = space === '3d' ? -(this.groundZ ?? 0) : (this.groundY ?? (bodyY0 + 200));
          const boundsY = Math.min(bodyY0 - 600, floorY - 800);
          const bounds = opts.worldBounds ?? {
            x: a0.x - 1000,
            y: boundsY,
            width: 2000,
            height: Math.max(800, floorY - boundsY),
          };
          physicsWorld = new PhysicsWorld2D({
            fps: this.fps,
            durationInFrames: F,
            gravity: space === '3d' ? { x: this.gravity.x, y: -this.gravity.z } : { x: this.gravity.x, y: this.gravity.y },
            damping: clamp(b.damping / 100, 0, 1),
            bounds,
            collideWithBounds: true,
            wallRestitution: restVal,
            seed: b.seed,
          });
          physicsWorld.addBody({
            id: mappedBodyId,
            shape: 'circle',
            radius: space === '3d' ? 0.2 : 18,
            x: a0.x,
            y: space === '3d' ? -a0.z : a0.y,
            restitution: restVal,
            ...spec,
          });
          physicsWorld.bake(F);
          const trace = physicsWorld.trace;
          const idx = physicsWorld.getEntityIndex(mappedBodyId);
          for (let f = 0; f < F; f++) {
            const sample = trace.sampleAtFrame(f);
            const lx = sample.get(idx, 'x');
            const ly = sample.get(idx, 'y');
            const angle = readOptionalChannel(trace, sample, idx, 'angle', 0);
            const vx = readOptionalChannel(trace, sample, idx, 'vx', 0);
            const vy = readOptionalChannel(trace, sample, idx, 'vy', 0);
            const pos = space === '3d' ? { x: lx, y: anchors[f].y, z: -ly } : { x: lx, y: ly, z: 0 };
            const vel = space === '3d' ? { x: vx, y: 0, z: -vy } : { x: vx, y: vy, z: 0 };
            frames[f] = Object.freeze({
              bindingIndex: bi,
              targetId: b.targetId,
              socket: b.socket,
              mode: 'rigid',
              frame: f,
              position: formatVec(pos, space),
              velocity: formatVec(vel, space),
              rotation: normZero(angle),
              inContact: false,
              squashX: 1,
              squashY: 1,
            });
          }
        }
      } else {
        // 'contact': exact floor/surface contact clamp with volume-preserving squash reaction.
        for (let f = 0; f < F; f++) {
          const a = anchors[f];
          const prev = anchors[Math.max(0, f - 1)];
          const vx = f === 0 ? 0 : (a.x - prev.x) * this.fps;
          const vy = f === 0 ? 0 : (a.y - prev.y) * this.fps;
          const vz = f === 0 ? 0 : (a.z - prev.z) * this.fps;
          let cx = a.x;
          let cy = a.y;
          let cz = a.z;
          let inContact = false;
          let impactSpeed = 0;
          if (space === '3d') {
            const gZ = this.groundZ ?? 0;
            if (cz <= gZ) {
              inContact = true;
              impactSpeed = Math.max(0, -vz);
              cz = gZ;
            }
          } else {
            const gY = this.groundY ?? 500;
            if (cy >= gY) {
              inContact = true;
              impactSpeed = Math.max(0, vy);
              cy = gY;
            }
          }
          const squashAmt = inContact ? clamp(impactSpeed * this.contactSquashGain, 0, 0.35) : 0;
          const squashY = normZero(1 - squashAmt);
          const squashX = normZero(1 / squashY);
          frames[f] = Object.freeze({
            bindingIndex: bi,
            targetId: b.targetId,
            socket: b.socket,
            mode: 'contact',
            frame: f,
            position: formatVec({ x: cx, y: cy, z: cz }, space),
            velocity: formatVec({ x: vx, y: vy, z: vz }, space),
            rotation: 0,
            inContact,
            normal: Object.freeze(space === '3d' ? [0, 0, 1] : { x: 0, y: -1 }),
            squashX,
            squashY,
          });
        }
      }

      const record = Object.freeze({
        binding: b,
        frames: Object.freeze(frames),
        ribbon,
        physicsWorld,
      });
      this._bindingTables.push(record);
      this._byTargetId.set(b.targetId, record);
    }
  }

  evaluateBindingAtFrame(targetIdOrIdx, frame) {
    const f = assertIntRange(frame, 0, this.durationFrames - 1, 'evaluateBindingAtFrame frame');
    let record;
    if (typeof targetIdOrIdx === 'number') {
      const idx = assertIntRange(targetIdOrIdx, 0, this._bindingTables.length - 1, 'evaluateBindingAtFrame index');
      record = this._bindingTables[idx];
    } else if (typeof targetIdOrIdx === 'string') {
      const key = nfc(targetIdOrIdx).trim();
      record = this._byTargetId.get(key);
      if (!record) throw new RangeError(`Unknown physicsBinding targetId "${targetIdOrIdx}"`);
    } else {
      throw new TypeError('evaluateBindingAtFrame requires targetId string or numeric index');
    }
    return record.frames[f];
  }

  evaluateAllAtFrame(frame) {
    const f = assertIntRange(frame, 0, this.durationFrames - 1, 'evaluateAllAtFrame frame');
    const out = Object.create(null);
    for (let i = 0; i < this._bindingTables.length; i++) {
      const rec = this._bindingTables[i];
      out[rec.binding.targetId] = rec.frames[f];
    }
    return Object.freeze(out);
  }

  getRibbon(targetId) {
    const rec = this._byTargetId.get(nfc(targetId).trim());
    return rec ? rec.ribbon : null;
  }

  getPhysicsWorld(targetId) {
    const rec = this._byTargetId.get(nfc(targetId).trim());
    return rec ? rec.physicsWorld : null;
  }

  applyToTargets(targetsById, frame) {
    const targets = normalizeMapOrObject(targetsById, 'applyToTargets.targetsById');
    const evaluated = this.evaluateAllAtFrame(frame);
    for (const [id, st] of Object.entries(evaluated)) {
      const node = targets.get(id);
      if (!node || typeof node !== 'object') continue;
      if (this.space === '3d') {
        if (Array.isArray(node.position)) {
          node.position = [st.position[0], st.position[1], st.position[2]];
        } else {
          const p2 = world3DToRig2D(st.position);
          node.x = p2.x;
          node.y = p2.y;
        }
        if ('rotation' in node) {
          if (Array.isArray(node.rotation)) {
            // Rigid 2D (x, -z) angle rotates around world +Y (index 2 'roll' in CharacterRig3D Rz*Ry*Rx).
            node.rotation = [node.rotation[0] ?? 0, node.rotation[1] ?? 0, st.rotation];
          } else {
            node.rotation = st.rotation;
          }
        }
        if (st.mode === 'contact' && 'scaleX' in node && 'scaleY' in node) {
          node.scaleX = st.squashX;
          node.scaleY = st.squashY;
        }
      } else if ('x' in node && 'y' in node) {
        node.x = st.position.x;
        node.y = st.position.y;
        if ('rotation' in node) node.rotation = st.rotation;
        if (st.mode === 'contact' && 'scaleX' in node && 'scaleY' in node) {
          node.scaleX = st.squashX;
          node.scaleY = st.squashY;
        }
      }
    }
    return evaluated;
  }
}

export function createPropGripTimeline(opts = {}) {
  return new PropGripTimeline(opts);
}

export function createPhysicsBindingSolver(bindings, opts = {}) {
  return new PhysicsBindingSolver(bindings, opts);
}

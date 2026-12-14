/**
 * StickCharacterRig — Minimal Alan Becker-Inspired 2D FK/IK Joint Rig
 * - Pure 2D hierarchical Node tree (15 joints: pelvis -> torso/hips -> head/arms/legs)
 * - Clamped analytical 2-bone law-of-cosines IK (zero NaNs at coincident or over-extended targets)
 * - Snapshot-safe state (this._joints + prototype getter `joints`) for deterministic Timeline seeking
 * - Motion-FX & AudioEventGraph integration: walkCycle, jumpTo, pushNode, climbAxes, attachSfxCues
 * - Zero 3D/mesh rigging, deterministic integer-frame evaluation, zero unseeded randomness or platform-only imports
 */

import { Node, invertMatrix, transformPoint, quantizeTime } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { resolveFoleyPreset } from '../audio/foley.js';
import { squashStretch, arcMove, followThrough, hitStop } from './motion-fx.js';
import {
  VALID_CHARACTER_FPS,
  CHARACTER_EXPRESSIONS,
  validateCharacterFps,
  validateCharacterExpression,
  quantizeCharacterFrame,
  quantizeCharacterTime,
  evaluatePoseTrack,
  computeVolumePreservingScale,
  clampGroundY,
  normalizeFootLockConfig,
  solveFootLockTargets,
} from './stick-kinematics.js';

export { VALID_CHARACTER_FPS, CHARACTER_EXPRESSIONS };

const JOINT_NAMES = Object.freeze([
  'pelvis',
  'torso',
  'head',
  'shoulderL',
  'elbowL',
  'handL',
  'shoulderR',
  'elbowR',
  'handR',
  'hipL',
  'kneeL',
  'footL',
  'hipR',
  'kneeR',
  'footR',
]);

const IK_LIMBS = new Set(['handL', 'handR', 'footL', 'footR']);

export const STICK_POSE_BONE_KEYS = Object.freeze([
  'torsoTilt', 'headTilt',
  'shoulderL', 'elbowL',
  'shoulderR', 'elbowR',
  'hipL', 'kneeL',
  'hipR', 'kneeR',
]);

const STICK_POSE_BONE_KEY_SET = new Set(STICK_POSE_BONE_KEYS);

export const STICK_BONE_GROUPS = Object.freeze({
  all: STICK_POSE_BONE_KEYS,
  spine: Object.freeze(['torsoTilt', 'headTilt']),
  head: Object.freeze(['headTilt']),
  upperBody: Object.freeze(['torsoTilt', 'headTilt', 'shoulderL', 'elbowL', 'shoulderR', 'elbowR']),
  lowerBody: Object.freeze(['hipL', 'kneeL', 'hipR', 'kneeR']),
  armL: Object.freeze(['shoulderL', 'elbowL']),
  armR: Object.freeze(['shoulderR', 'elbowR']),
  arms: Object.freeze(['shoulderL', 'elbowL', 'shoulderR', 'elbowR']),
  legL: Object.freeze(['hipL', 'kneeL']),
  legR: Object.freeze(['hipR', 'kneeR']),
  legs: Object.freeze(['hipL', 'kneeL', 'hipR', 'kneeR']),
});

export const STICK_PROP_SOCKETS = Object.freeze([
  'pelvis', 'torso', 'neck', 'head',
  'shoulderL', 'elbowL', 'handL',
  'shoulderR', 'elbowR', 'handR',
  'hipL', 'kneeL', 'footL',
  'hipR', 'kneeR', 'footR',
]);

const STICK_PROP_SOCKETS_SET = new Set(STICK_PROP_SOCKETS);
const POSE_LAYER_MODES = new Set(['override', 'additive']);
const SHOULDER_SIDES = new Set(['L', 'R', 'back', 'front']);
const SWING_LIMB_MAP = Object.freeze({
  handL: { pivot: 'shoulderL', mid: 'elbowL', tip: 'handL' },
  handR: { pivot: 'shoulderR', mid: 'elbowR', tip: 'handR' },
  footL: { pivot: 'hipL', mid: 'kneeL', tip: 'footL' },
  footR: { pivot: 'hipR', mid: 'kneeR', tip: 'footR' },
  head: { pivot: 'torso', mid: 'neck', tip: 'head' },
});

export const STICK_POSES = Object.freeze({
  idle: Object.freeze({
    torsoTilt: 0.04,
    headTilt: 0.0,
    shoulderL: -0.22,
    elbowL: 0.28,
    shoulderR: 0.25,
    elbowR: 0.35,
    hipL: -0.18,
    kneeL: 0.12,
    hipR: 0.20,
    kneeR: 0.15,
  }),
  push: Object.freeze({
    torsoTilt: 0.38,
    headTilt: -0.1,
    shoulderL: 1.15,
    elbowL: 0.25,
    shoulderR: 1.25,
    elbowR: 0.20,
    hipL: -0.55,
    kneeL: 0.15,
    hipR: 0.55,
    kneeR: 0.65,
  }),
  climb: Object.freeze({
    torsoTilt: 0.12,
    headTilt: -0.15,
    shoulderL: 2.20,
    elbowL: 0.85,
    shoulderR: 1.10,
    elbowR: 1.10,
    hipL: 0.75,
    kneeL: 1.05,
    hipR: 0.15,
    kneeR: 0.35,
  }),
  jump: Object.freeze({
    torsoTilt: 0.18,
    headTilt: -0.05,
    shoulderL: 1.80,
    elbowL: 0.50,
    shoulderR: 2.10,
    elbowR: 0.40,
    hipL: 0.70,
    kneeL: 1.10,
    hipR: -0.35,
    kneeR: 0.75,
  }),
  brace: Object.freeze({
    torsoTilt: 0.28,
    headTilt: 0.05,
    shoulderL: 0.90,
    elbowL: 1.10,
    shoulderR: 1.00,
    elbowR: 1.15,
    hipL: -0.55,
    kneeL: 0.85,
    hipR: 0.55,
    kneeR: 0.95,
  }),
  point: Object.freeze({
    torsoTilt: 0.05,
    headTilt: 0.0,
    shoulderL: -0.25,
    elbowL: 0.30,
    shoulderR: 1.55,
    elbowR: 0.05,
    hipL: -0.16,
    kneeL: 0.10,
    hipR: 0.18,
    kneeR: 0.12,
  }),
});

function normZero(v) {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function assertPositiveFinite(val, label) {
  if (!Number.isFinite(val) || val <= 0) {
    throw new RangeError(`${label} must be a positive finite number, got ${val}`);
  }
  return val;
}

function assertNonNegativeFinite(val, label) {
  if (!Number.isFinite(val) || val < 0) {
    throw new RangeError(`${label} must be a non-negative finite number, got ${val}`);
  }
  return val;
}

function clonePoint(pt) {
  if (pt == null) return null;
  if (typeof pt !== 'object' || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
    throw new RangeError('IK target point must have finite numeric { x, y }');
  }
  return { x: Number(pt.x), y: Number(pt.y) };
}

function normalizeIkTargets(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    handL: src.handL != null ? clonePoint(src.handL) : null,
    handR: src.handR != null ? clonePoint(src.handR) : null,
    footL: src.footL != null ? clonePoint(src.footL) : null,
    footR: src.footR != null ? clonePoint(src.footR) : null,
  };
}

function cloneJointPts(pts) {
  const copy = {};
  for (const name of JOINT_NAMES) {
    copy[name] = { x: pts[name].x, y: pts[name].y };
  }
  return copy;
}

function normalizePoseInput(poseInput, base = STICK_POSES.idle) {
  if (poseInput === undefined || poseInput === null) {
    return { ...base };
  }
  if (typeof poseInput === 'string') {
    const key = poseInput.trim();
    if (!Object.hasOwn(STICK_POSES, key)) {
      throw new RangeError(`Unknown StickCharacterRig pose: "${poseInput}"`);
    }
    return { ...STICK_POSES[key] };
  }
  if (typeof poseInput === 'object' && !Array.isArray(poseInput)) {
    const out = { ...base };
    for (const k of Object.keys(STICK_POSES.idle)) {
      if (Object.hasOwn(poseInput, k) && poseInput[k] !== undefined) {
        const raw = poseInput[k];
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          throw new RangeError(`Pose angle "${k}" must be a finite number, got ${raw}`);
        }
        out[k] = raw;
      }
    }
    return out;
  }
  throw new TypeError('StickCharacterRig pose must be a preset name or plain pose object');
}

export function normalizePartialPoseInput(poseInput) {
  if (poseInput === undefined || poseInput === null) {
    return {};
  }
  if (typeof poseInput === 'string') {
    const key = poseInput.trim();
    if (!Object.hasOwn(STICK_POSES, key)) {
      throw new RangeError(`Unknown StickCharacterRig pose: "${poseInput}"`);
    }
    return { ...STICK_POSES[key] };
  }
  if (typeof poseInput === 'object' && !Array.isArray(poseInput)) {
    const out = {};
    for (const k of STICK_POSE_BONE_KEYS) {
      if (Object.hasOwn(poseInput, k) && poseInput[k] !== undefined) {
        const raw = poseInput[k];
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          throw new RangeError(`Pose angle "${k}" must be a finite number, got ${raw}`);
        }
        out[k] = raw;
      }
    }
    return out;
  }
  throw new TypeError('StickCharacterRig partial pose must be a preset name or plain pose object');
}

export function normalizeBoneMask(mask) {
  const out = {};
  if (mask === undefined || mask === null || mask === 'all') {
    for (const k of STICK_POSE_BONE_KEYS) out[k] = 1;
    return out;
  }
  for (const k of STICK_POSE_BONE_KEYS) out[k] = 0;

  if (typeof mask === 'string') {
    const key = mask.normalize('NFC').trim();
    if (Object.hasOwn(STICK_BONE_GROUPS, key)) {
      for (const b of STICK_BONE_GROUPS[key]) out[b] = 1;
      return out;
    }
    if (STICK_POSE_BONE_KEY_SET.has(key)) {
      out[key] = 1;
      return out;
    }
    throw new RangeError(`Unknown StickCharacterRig bone or bone group "${mask}" in mask`);
  }

  if (Array.isArray(mask)) {
    for (let i = 0; i < mask.length; i++) {
      const item = mask[i];
      if (typeof item !== 'string') {
        throw new TypeError(`StickCharacterRig bone mask[${i}] must be a string`);
      }
      const key = item.normalize('NFC').trim();
      if (Object.hasOwn(STICK_BONE_GROUPS, key)) {
        for (const b of STICK_BONE_GROUPS[key]) out[b] = 1;
      } else if (STICK_POSE_BONE_KEY_SET.has(key)) {
        out[key] = 1;
      } else {
        throw new RangeError(`Unknown StickCharacterRig bone or bone group "${item}" in mask`);
      }
    }
    return out;
  }

  if (typeof mask === 'object') {
    const groupKeys = [];
    const boneKeys = [];
    for (const [rawKey, rawVal] of Object.entries(mask)) {
      const key = rawKey.normalize('NFC').trim();
      const w = Number(rawVal);
      if (typeof rawVal !== 'number' || !Number.isFinite(w) || w < 0 || w > 1) {
        throw new RangeError(`Bone mask weight for "${rawKey}" must be finite in [0, 1], got ${rawVal}`);
      }
      if (Object.hasOwn(STICK_BONE_GROUPS, key)) {
        groupKeys.push([key, w]);
      } else if (STICK_POSE_BONE_KEY_SET.has(key)) {
        boneKeys.push([key, w]);
      } else {
        throw new RangeError(`Unknown StickCharacterRig bone or bone group "${rawKey}" in mask`);
      }
    }
    for (const [gk, w] of groupKeys) {
      for (const b of STICK_BONE_GROUPS[gk]) out[b] = w;
    }
    for (const [bk, w] of boneKeys) {
      out[bk] = w;
    }
    return out;
  }

  throw new TypeError('StickCharacterRig bone mask must be a string, string[], or plain { bone: weight } object');
}

function normalizePoseLayer(layerSpec, fallbackOrder = 0) {
  if (!layerSpec || typeof layerSpec !== 'object' || Array.isArray(layerSpec)) {
    throw new TypeError('StickCharacterRig pose layer must be a plain object');
  }
  if (typeof layerSpec.id !== 'string') {
    throw new TypeError('StickCharacterRig pose layer requires a non-empty string "id"');
  }
  const id = layerSpec.id.normalize('NFC').trim();
  if (!id) {
    throw new RangeError('StickCharacterRig pose layer "id" must be non-empty');
  }

  const rawWeight = layerSpec.weight ?? 1;
  if (typeof rawWeight !== 'number' || !Number.isFinite(rawWeight) || rawWeight < 0 || rawWeight > 1) {
    throw new RangeError(`Pose layer "${id}" weight must be finite in [0, 1], got ${rawWeight}`);
  }

  const rawMode = layerSpec.mode ?? 'override';
  if (typeof rawMode !== 'string') {
    throw new TypeError(`Pose layer "${id}" mode must be a string`);
  }
  if (!POSE_LAYER_MODES.has(rawMode)) {
    throw new RangeError(`Pose layer "${id}" mode must be 'override' or 'additive', got "${rawMode}"`);
  }

  const rawOrder = layerSpec.order ?? fallbackOrder;
  if (typeof rawOrder !== 'number' || !Number.isFinite(rawOrder)) {
    throw new RangeError(`Pose layer "${id}" order must be finite, got ${rawOrder}`);
  }

  return {
    id,
    pose: normalizePartialPoseInput(layerSpec.pose),
    weight: normZero(rawWeight),
    mode: rawMode,
    mask: normalizeBoneMask(layerSpec.mask),
    order: normZero(rawOrder),
    enabled: layerSpec.enabled !== false,
  };
}

function normalizePoseLayers(rawLayers) {
  if (rawLayers === undefined || rawLayers === null) return [];
  if (!Array.isArray(rawLayers)) {
    throw new TypeError('StickCharacterRig poseLayers must be an Array');
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < rawLayers.length; i++) {
    const layer = normalizePoseLayer(rawLayers[i], i);
    if (seen.has(layer.id)) {
      throw new Error(`Duplicate StickCharacterRig pose layer id "${layer.id}"`);
    }
    seen.add(layer.id);
    out.push(layer);
  }
  return out;
}

function buildCurveSampler(pathOrPoints) {
  if (Array.isArray(pathOrPoints)) {
    if (pathOrPoints.length < 2) {
      throw new RangeError('walkAlongCurve point array requires at least 2 points');
    }
    const pts = pathOrPoints.map((p, idx) => {
      if (!p || typeof p !== 'object' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        throw new RangeError(`walkAlongCurve point[${idx}] must have finite numeric { x, y }`);
      }
      return { x: Number(p.x), y: Number(p.y) };
    });
    const cumS = new Array(pts.length);
    cumS[0] = 0;
    for (let i = 1; i < pts.length; i++) {
      cumS[i] = cumS[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    const totalLength = cumS[cumS.length - 1];
    return {
      totalLength,
      sampleAtLength(s) {
        if (totalLength < 1e-6) {
          return { x: pts[0].x, y: pts[0].y, tx: 1, ty: 0 };
        }
        const clampedS = clamp(s, 0, totalLength);
        let lo = 0;
        let hi = cumS.length - 1;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (cumS[mid] <= clampedS) lo = mid;
          else hi = mid;
        }
        const s0 = cumS[lo];
        const s1 = cumS[lo + 1];
        const segLen = s1 - s0;
        const u = segLen > 1e-9 ? (clampedS - s0) / segLen : 0;
        const p0 = pts[lo];
        const p1 = pts[lo + 1];
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy);
        let tx = 1;
        let ty = 0;
        if (len > 1e-9) {
          tx = dx / len;
          ty = dy / len;
        } else {
          // Search nearest non-zero segment for smooth tangent
          for (let k = lo + 1; k < pts.length; k++) {
            const d2 = Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
            if (d2 > 1e-9) {
              tx = (pts[k].x - pts[k - 1].x) / d2;
              ty = (pts[k].y - pts[k - 1].y) / d2;
              break;
            }
          }
        }
        return {
          x: lerp(p0.x, p1.x, u),
          y: lerp(p0.y, p1.y, u),
          tx,
          ty,
        };
      },
    };
  }

  if (pathOrPoints && typeof pathOrPoints === 'object') {
    if (typeof pathOrPoints.getLength === 'function' && typeof pathOrPoints.getPointAtLength === 'function') {
      const totalLength = Number(pathOrPoints.getLength());
      if (!Number.isFinite(totalLength) || totalLength < 0) {
        throw new RangeError(`walkAlongCurve curve.getLength() returned invalid length ${totalLength}`);
      }
      return {
        totalLength,
        sampleAtLength(s) {
          if (totalLength < 1e-6) {
            const p0 = pathOrPoints.getPointAtLength(0);
            return { x: num(p0?.x, 0), y: num(p0?.y, 0), tx: 1, ty: 0 };
          }
          const cs = clamp(s, 0, totalLength);
          const pt = pathOrPoints.getPointAtLength(cs);
          if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
            throw new RangeError('walkAlongCurve curve.getPointAtLength() returned non-finite coordinates');
          }
          let tx = 1;
          let ty = 0;
          if (Number.isFinite(pt.tangentAngle)) {
            tx = Math.cos(pt.tangentAngle);
            ty = Math.sin(pt.tangentAngle);
          } else {
            const eps = Math.min(1, totalLength * 1e-3);
            const sA = Math.max(0, cs - eps);
            const sB = Math.min(totalLength, cs + eps);
            const pA = pathOrPoints.getPointAtLength(sA);
            const pB = pathOrPoints.getPointAtLength(sB);
            const dx = num(pB?.x, pt.x) - num(pA?.x, pt.x);
            const dy = num(pB?.y, pt.y) - num(pA?.y, pt.y);
            const len = Math.hypot(dx, dy);
            if (len > 1e-9) {
              tx = dx / len;
              ty = dy / len;
            }
          }
          return { x: pt.x, y: pt.y, tx, ty };
        },
      };
    }

    if (Array.isArray(pathOrPoints.segments)) {
      if (pathOrPoints.segments.length === 0) {
        throw new RangeError('walkAlongCurve VectorPath has no segments');
      }
      const worldMat = typeof pathOrPoints.getWorldMatrix === 'function'
        ? pathOrPoints.getWorldMatrix()
        : null;
      const sampled = [];
      const stepsPerSeg = 24;
      for (let sIdx = 0; sIdx < pathOrPoints.segments.length; sIdx++) {
        const [p0, c1, c2, p1] = pathOrPoints.segments[sIdx];
        const startStep = sIdx === 0 ? 0 : 1;
        for (let i = startStep; i <= stepsPerSeg; i++) {
          const u = i / stepsPerSeg;
          const mt = 1 - u;
          const mt2 = mt * mt;
          const u2 = u * u;
          const a = mt2 * mt;
          const b = 3 * mt2 * u;
          const c = 3 * mt * u2;
          const d = u2 * u;
          const lx = a * p0.x + b * c1.x + c * c2.x + d * p1.x;
          const ly = a * p0.y + b * c1.y + c * c2.y + d * p1.y;
          sampled.push(worldMat ? transformPoint(worldMat, lx, ly) : { x: lx, y: ly });
        }
      }
      return buildCurveSampler(sampled);
    }
  }

  throw new TypeError(
    'walkAlongCurve requires a VectorPath, an array of >= 2 { x, y } points, or { getLength, getPointAtLength }',
  );
}

function worldToRigLocal(rig, worldPt) {
  const inv = invertMatrix(rig.getWorldMatrix());
  if (!inv) {
    return { x: worldPt.x - (rig.x ?? 0), y: worldPt.y - (rig.y ?? 0) };
  }
  return transformPoint(inv, worldPt.x, worldPt.y);
}

function drawCircleFallback(ctx, cx, cy, r) {
  if (typeof ctx.arc === 'function') {
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    return;
  }
  const k = (4 * (Math.SQRT2 - 1)) / 3;
  const kr = k * r;
  ctx.moveTo(cx + r, cy);
  ctx.bezierCurveTo(cx + r, cy + kr, cx + kr, cy + r, cx, cy + r);
  ctx.bezierCurveTo(cx - kr, cy + r, cx - r, cy + kr, cx - r, cy);
  ctx.bezierCurveTo(cx - r, cy - kr, cx - kr, cy - r, cx, cy - r);
  ctx.bezierCurveTo(cx + kr, cy - r, cx + r, cy - kr, cx + r, cy);
}

/**
 * Clamped analytical 2-bone law-of-cosines IK solver.
 * Guarantees exact bone lengths |mid - root| = l1, |end - mid| = l2,
 * and zero NaNs for coincident (dRaw === 0) or over-extended (dRaw >> l1 + l2) targets.
 * Supports numeric `bendDir` or options `{ bendDir, kneeBend, elbowBend, eps, groundY }`.
 */
export function solveTwoBoneIK(root, target, l1, l2, bendDirOrOpts = 1, eps = 1e-4) {
  if (!root || typeof root !== 'object' || !Number.isFinite(root.x) || !Number.isFinite(root.y)) {
    throw new RangeError('solveTwoBoneIK requires finite root { x, y }');
  }
  if (!target || typeof target !== 'object' || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    throw new RangeError('solveTwoBoneIK requires finite target { x, y }');
  }
  assertPositiveFinite(l1, 'solveTwoBoneIK l1');
  assertPositiveFinite(l2, 'solveTwoBoneIK l2');

  let bendDir = 1;
  let effEpsArg = eps;
  let groundY = null;
  if (bendDirOrOpts && typeof bendDirOrOpts === 'object' && !Array.isArray(bendDirOrOpts)) {
    bendDir = bendDirOrOpts.bendDir
      ?? bendDirOrOpts.kneeBend
      ?? bendDirOrOpts.elbowBend
      ?? bendDirOrOpts.bend
      ?? 1;
    if (bendDirOrOpts.eps !== undefined) {
      effEpsArg = bendDirOrOpts.eps;
    }
    if (bendDirOrOpts.groundY !== undefined && bendDirOrOpts.groundY !== null) {
      if (typeof bendDirOrOpts.groundY !== 'number' || !Number.isFinite(bendDirOrOpts.groundY)) {
        throw new RangeError(`solveTwoBoneIK groundY must be finite, got ${bendDirOrOpts.groundY}`);
      }
      groundY = bendDirOrOpts.groundY;
    }
  } else {
    bendDir = bendDirOrOpts;
  }

  assertNonNegativeFinite(effEpsArg, 'solveTwoBoneIK eps');
  if (typeof bendDir !== 'number' || !Number.isFinite(bendDir)) {
    throw new RangeError(`solveTwoBoneIK bendDir must be finite, got ${bendDir}`);
  }

  const effectiveTarget = groundY != null ? clampGroundY(target, groundY) : target;
  const s = bendDir >= 0 ? 1 : -1;
  const dx = effectiveTarget.x - root.x;
  const dy = effectiveTarget.y - root.y;
  const dRaw = Math.hypot(dx, dy);

  const effEps = Math.min(effEpsArg, Math.min(l1, l2) * 0.25);
  const dMin = Math.abs(l1 - l2) + effEps;
  const dMax = l1 + l2 - effEps;
  const d = dMin >= dMax ? 0.5 * (dMin + dMax) : clamp(dRaw, dMin, dMax);
  const phi = dRaw < 1e-9 ? Math.PI * 0.5 : Math.atan2(dy, dx);

  const cosAlphaDenom = 2 * l1 * d;
  let cosAlpha;
  if (cosAlphaDenom < 1e-12) {
    cosAlpha = Math.abs(l1 - l2) < 1e-12 ? 0 : (l1 > l2 ? 1 : -1);
  } else {
    cosAlpha = clamp((l1 * l1 + d * d - l2 * l2) / cosAlphaDenom, -1, 1);
  }
  const alpha = Math.acos(cosAlpha);
  const theta1 = phi + s * alpha;

  const mid = {
    x: root.x + l1 * Math.cos(theta1),
    y: root.y + l1 * Math.sin(theta1),
  };

  const cosGammaDenom = 2 * l1 * l2;
  const cosGamma = cosGammaDenom < 1e-24
    ? 1
    : clamp((l1 * l1 + l2 * l2 - d * d) / cosGammaDenom, -1, 1);
  const gamma = Math.acos(cosGamma);
  const theta2 = theta1 - s * (Math.PI - gamma);

  const end = {
    x: mid.x + l2 * Math.cos(theta2),
    y: mid.y + l2 * Math.sin(theta2),
  };

  return {
    root: { x: Number(root.x), y: Number(root.y) },
    mid,
    end,
    clampedDist: d,
    rawDist: dRaw,
    reached: dRaw >= dMin && dRaw <= dMax,
    theta1,
    theta2,
    angle1: theta1,
    angle2: theta2,
  };
}

export class StickCharacterRig extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'stick_rig', ...opts });

    const heightVal = opts.height ?? 180;
    assertPositiveFinite(heightVal, 'StickCharacterRig height');
    this.height = heightVal;
    const scaleRatio = this.height / 180;

    this.headRadius = assertPositiveFinite(opts.headRadius ?? 18 * scaleRatio, 'StickCharacterRig headRadius');
    this.neckLength = assertNonNegativeFinite(opts.neckLength ?? 8 * scaleRatio, 'StickCharacterRig neckLength');
    this.torsoLength = assertPositiveFinite(opts.torsoLength ?? 56 * scaleRatio, 'StickCharacterRig torsoLength');
    this.upperArmLength = assertPositiveFinite(opts.upperArmLength ?? 34 * scaleRatio, 'StickCharacterRig upperArmLength');
    this.forearmLength = assertPositiveFinite(opts.forearmLength ?? 32 * scaleRatio, 'StickCharacterRig forearmLength');
    this.thighLength = assertPositiveFinite(opts.thighLength ?? 42 * scaleRatio, 'StickCharacterRig thighLength');
    this.shinLength = assertPositiveFinite(opts.shinLength ?? 40 * scaleRatio, 'StickCharacterRig shinLength');

    this.stroke = opts.stroke ?? PALETTE.inkPure;
    this.strokeWidth = assertNonNegativeFinite(opts.strokeWidth ?? 3.5, 'StickCharacterRig strokeWidth');
    this.headFill = opts.headFill ?? PALETTE.bg;

    this.showAccentBand = Boolean(opts.showAccentBand ?? false);
    this._accentColor = opts.accentColor ?? PALETTE.accentAmber;
    this.accentColor = this.showAccentBand ? this._accentColor : null;
    this.jointRadius = assertNonNegativeFinite(opts.jointRadius ?? 0, 'StickCharacterRig jointRadius');

    this.facing = opts.facing === -1 ? -1 : 1;
    this.walkPhase = Number.isFinite(opts.walkPhase) ? Number(opts.walkPhase) : 0;

    this.bendDirs = {
      armL: 1,
      armR: 1,
      legL: -1,
      legR: -1,
      ...(opts.bendDirs && typeof opts.bendDirs === 'object' ? opts.bendDirs : {}),
    };
    if (opts.kneeBend !== undefined && opts.kneeBend !== null) {
      if (typeof opts.kneeBend === 'number') {
        if (!Number.isFinite(opts.kneeBend)) throw new RangeError(`StickCharacterRig kneeBend must be finite, got ${opts.kneeBend}`);
        const kb = opts.kneeBend >= 0 ? 1 : -1;
        this.bendDirs.legL = kb;
        this.bendDirs.legR = kb;
      } else if (typeof opts.kneeBend === 'object' && !Array.isArray(opts.kneeBend)) {
        if (opts.kneeBend.left !== undefined) {
          if (!Number.isFinite(opts.kneeBend.left)) throw new RangeError('kneeBend.left must be finite');
          this.bendDirs.legL = opts.kneeBend.left >= 0 ? 1 : -1;
        }
        if (opts.kneeBend.right !== undefined) {
          if (!Number.isFinite(opts.kneeBend.right)) throw new RangeError('kneeBend.right must be finite');
          this.bendDirs.legR = opts.kneeBend.right >= 0 ? 1 : -1;
        }
      } else {
        throw new TypeError('StickCharacterRig kneeBend must be a number or { left, right } object');
      }
    }
    if (opts.elbowBend !== undefined && opts.elbowBend !== null) {
      if (typeof opts.elbowBend === 'number') {
        if (!Number.isFinite(opts.elbowBend)) throw new RangeError(`StickCharacterRig elbowBend must be finite, got ${opts.elbowBend}`);
        const eb = opts.elbowBend >= 0 ? 1 : -1;
        this.bendDirs.armL = eb;
        this.bendDirs.armR = eb;
      } else if (typeof opts.elbowBend === 'object' && !Array.isArray(opts.elbowBend)) {
        if (opts.elbowBend.left !== undefined) {
          if (!Number.isFinite(opts.elbowBend.left)) throw new RangeError('elbowBend.left must be finite');
          this.bendDirs.armL = opts.elbowBend.left >= 0 ? 1 : -1;
        }
        if (opts.elbowBend.right !== undefined) {
          if (!Number.isFinite(opts.elbowBend.right)) throw new RangeError('elbowBend.right must be finite');
          this.bendDirs.armR = opts.elbowBend.right >= 0 ? 1 : -1;
        }
      } else {
        throw new TypeError('StickCharacterRig elbowBend must be a number or { left, right } object');
      }
    }

    if (opts.characterFps !== undefined && opts.characterFps !== null) {
      const cFps = validateCharacterFps(opts.characterFps);
      if (opts.fpsStep !== undefined && opts.fpsStep !== null && opts.fpsStep !== cFps) {
        throw new RangeError(
          `StickCharacterRig characterFps (${cFps}) and fpsStep (${opts.fpsStep}) conflict; omit one or pass equal values`,
        );
      }
      this.characterFps = cFps;
      this.fpsStep = cFps;
    } else if (this.fpsStep != null) {
      this.characterFps = VALID_CHARACTER_FPS.includes(this.fpsStep) ? this.fpsStep : 60;
    } else {
      this.characterFps = 60;
    }

    if (opts.groundY !== undefined && opts.groundY !== null) {
      if (typeof opts.groundY !== 'number' || !Number.isFinite(opts.groundY)) {
        throw new RangeError(`StickCharacterRig groundY must be null or finite number, got ${opts.groundY}`);
      }
      this.groundY = normZero(opts.groundY);
    } else {
      this.groundY = null;
    }
    const groundSpace = opts.groundSpace ?? 'world';
    if (groundSpace !== 'world' && groundSpace !== 'local') {
      throw new RangeError(`StickCharacterRig groundSpace must be 'world' or 'local', got "${groundSpace}"`);
    }
    this.groundSpace = groundSpace;

    this.footLock = normalizeFootLockConfig(opts.footLock ?? null);
    let footLockSampleAt = null;
    if (opts.footLockSampleAt !== undefined && opts.footLockSampleAt !== null) {
      if (typeof opts.footLockSampleAt !== 'function') {
        throw new TypeError('StickCharacterRig footLockSampleAt must be a function');
      }
      footLockSampleAt = opts.footLockSampleAt;
    } else if (opts.sampleAt !== undefined && opts.sampleAt !== null) {
      if (typeof opts.sampleAt !== 'function') {
        throw new TypeError('StickCharacterRig sampleAt must be a function');
      }
      footLockSampleAt = opts.sampleAt;
    } else if (this.footLock?.sampleAt) {
      footLockSampleAt = this.footLock.sampleAt;
    }
    this._footLockSampleAt = footLockSampleAt;

    if (opts.expression !== undefined && opts.expression !== null) {
      this.expression = validateCharacterExpression(opts.expression);
      this.showExpression = opts.showExpression !== false;
    } else {
      this.expression = 'neutral';
      this.showExpression = Boolean(opts.showExpression ?? false);
    }
    this.expressionColor = opts.expressionColor ?? null;

    if (opts.eyeLookOffset !== undefined && opts.eyeLookOffset !== null) {
      if (typeof opts.eyeLookOffset !== 'object' || Array.isArray(opts.eyeLookOffset)
        || typeof opts.eyeLookOffset.x !== 'number' || !Number.isFinite(opts.eyeLookOffset.x)
        || typeof opts.eyeLookOffset.y !== 'number' || !Number.isFinite(opts.eyeLookOffset.y)) {
        throw new RangeError('StickCharacterRig eyeLookOffset must have finite numeric { x, y }');
      }
      this.eyeLookOffset = {
        x: normZero(clamp(opts.eyeLookOffset.x, -1, 1)),
        y: normZero(clamp(opts.eyeLookOffset.y, -1, 1)),
      };
    } else {
      this.eyeLookOffset = { x: 0, y: 0 };
    }

    this.pose = normalizePoseInput(opts.pose, STICK_POSES.idle);
    this.poseLayers = normalizePoseLayers(opts.poseLayers ?? []);
    this.ikTargets = normalizeIkTargets(opts.ikTargets);
    this.ikBendOverrides = { handL: null, handR: null, footL: null, footR: null };
    this.headLookConfig = null;
    this.swingSmearConfig = null;
    this.smearColor = null;

    this._headLookNode = null;
    this._initialHeadLookNode = null;
    this._propAttachments = new Map();
    this._syncingProps = false;
    this._limbTrajectoryHistory = new Map();
    this._prevJointPts = null;
    this._lastJointPts = null;
    this._activeTimeline = opts.timeline ?? null;
    this._swingSmearTimeline = null;
    this._inSwingSmearSample = false;
    this._footLockPinCache = new Map();
    this._evalTime = 0;
    this._resolvingFootLockPin = false;

    // Build genuine 15-joint hierarchical Node tree inside _joints (underscore-prefixed
    // so Node.captureInitialState() / resetToInitialState() never wipes joints to {}).
    const j = {};
    for (const name of JOINT_NAMES) {
      j[name] = new Node({
        idPrefix: name,
        meta: { allowOverlap: true, jointName: name },
      });
    }

    this.add(j.pelvis);
    j.pelvis.add(j.torso, j.hipL, j.hipR);
    j.torso.add(j.head, j.shoulderL, j.shoulderR);
    j.shoulderL.add(j.elbowL);
    j.elbowL.add(j.handL);
    j.shoulderR.add(j.elbowR);
    j.elbowR.add(j.handR);
    j.hipL.add(j.kneeL);
    j.kneeL.add(j.footL);
    j.hipR.add(j.kneeR);
    j.kneeR.add(j.footR);

    this._joints = j;
    if (opts.headLookAt !== undefined && opts.headLookAt !== null && opts.headLookAt !== false) {
      this.headLookAt(opts.headLookAt, opts.headLookOpts);
    } else {
      this._syncJointNodes(this._solveJoints());
    }
  }

  /**
   * Non-enumerable prototype getter exposing the 15 joint Nodes while remaining
   * immune to Node.captureInitialState() / deepClone() stripping.
   */
  get joints() {
    return this._joints;
  }

  captureInitialState() {
    this._initialHeadLookNode = this._headLookNode;
    this._footLockPinCache?.clear();
    return super.captureInitialState();
  }

  resetToInitialState() {
    if (this._initialState) {
      this._headLookNode = this._initialHeadLookNode ?? null;
    }
    this._prevJointPts = null;
    this._lastJointPts = null;
    this._evalTime = 0;
    if (!this._activeTimeline) {
      this._footLockPinCache?.clear();
    }
    this._limbTrajectoryHistory?.clear();
    super.resetToInitialState();
    if (this._joints) {
      const prevResolving = this._resolvingFootLockPin;
      this._resolvingFootLockPin = true;
      try {
        this._syncJointNodes(this._solveJoints());
      } finally {
        this._resolvingFootLockPin = prevResolving;
      }
    }
  }

  setCharacterFps(fps, opts = {}) {
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.setCharacterFps opts must be a plain object');
    }
    const valid = validateCharacterFps(fps);
    if (opts?.fpsStep !== undefined && opts?.fpsStep !== null && opts.fpsStep !== valid) {
      throw new RangeError(
        `StickCharacterRig.setCharacterFps characterFps (${valid}) and fpsStep (${opts.fpsStep}) conflict`,
      );
    }
    this.characterFps = valid;
    this.fpsStep = valid;
    if (this._activeTimeline && !this._resolvingFootLockPin && typeof this._activeTimeline._lastEvaluatedTime !== 'number') {
      this._activeTimeline._baked = false;
    }
    return this;
  }

  quantizeFrame(frame, sceneFps = this._stage?.fps ?? LAYOUT.fps ?? 60) {
    return quantizeCharacterFrame(frame, sceneFps, this.characterFps);
  }

  quantizeTime(t, sceneFps = this._stage?.fps ?? LAYOUT.fps ?? 60) {
    return quantizeCharacterTime(t, this.characterFps, sceneFps);
  }

  setExpression(expression, opts = {}) {
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.setExpression opts must be a plain object');
    }
    const safeOpts = opts ?? {};
    this.expression = validateCharacterExpression(expression);
    this.showExpression = safeOpts.showExpression !== false;
    if (Object.hasOwn(safeOpts, 'expressionColor')) {
      this.expressionColor = safeOpts.expressionColor ?? null;
    }
    if (Object.hasOwn(safeOpts, 'eyeLookOffset')) {
      this.setEyeLookOffset(safeOpts.eyeLookOffset);
    }
    return this;
  }

  setEyeLookOffset(offset) {
    if (offset === null || offset === undefined) {
      this.eyeLookOffset = { x: 0, y: 0 };
      return this;
    }
    if (typeof offset !== 'object' || Array.isArray(offset)
      || typeof offset.x !== 'number' || !Number.isFinite(offset.x)
      || typeof offset.y !== 'number' || !Number.isFinite(offset.y)) {
      throw new RangeError('StickCharacterRig.setEyeLookOffset requires finite numeric { x, y } or null');
    }
    this.eyeLookOffset = {
      x: normZero(clamp(offset.x, -1, 1)),
      y: normZero(clamp(offset.y, -1, 1)),
    };
    return this;
  }

  setGroundY(groundY, groundSpace = this.groundSpace) {
    if (groundY !== null && groundY !== undefined) {
      if (typeof groundY !== 'number' || !Number.isFinite(groundY)) {
        throw new RangeError(`StickCharacterRig.setGroundY requires null or finite number, got ${groundY}`);
      }
      this.groundY = normZero(groundY);
    } else {
      this.groundY = null;
    }
    if (groundSpace !== 'world' && groundSpace !== 'local') {
      throw new RangeError(`StickCharacterRig.setGroundY groundSpace must be 'world' or 'local', got "${groundSpace}"`);
    }
    this.groundSpace = groundSpace;
    if (this._joints) {
      this._syncJointNodes(this._solveJoints());
    }
    return this;
  }

  setFootLock(footLock, opts = {}) {
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.setFootLock opts must be a plain object');
    }
    this.footLock = normalizeFootLockConfig(footLock);
    this._footLockPinCache?.clear();
    if (opts?.sampleAt !== undefined) {
      if (opts.sampleAt !== null && typeof opts.sampleAt !== 'function') {
        throw new TypeError('StickCharacterRig.setFootLock opts.sampleAt must be a function or null');
      }
      this._footLockSampleAt = opts.sampleAt;
    } else if (this.footLock?.sampleAt) {
      this._footLockSampleAt = this.footLock.sampleAt;
    }
    if (opts?.timeline) {
      this._activeTimeline = opts.timeline;
    }
    if (this._joints) {
      this._syncJointNodes(this._solveJoints());
    }
    return this;
  }

  clearFootLock() {
    this.footLock = null;
    this._footLockSampleAt = null;
    this._footLockPinCache?.clear();
    if (this._joints) {
      this._syncJointNodes(this._solveJoints());
    }
    return this;
  }

  setTime(t, opts = {}) {
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError(`StickCharacterRig.setTime requires finite t, got ${t}`);
    }
    const sceneFps = opts?.sceneFps ?? this._stage?.fps ?? this._activeTimeline?.fps ?? LAYOUT.fps ?? 60;
    const effFpsStep = typeof this.getEffectiveFpsStep === 'function'
      ? this.getEffectiveFpsStep()
      : (this.fpsStep ?? this.characterFps);
    const effFpsPhase = typeof this.getEffectiveFpsPhase === 'function'
      ? this.getEffectiveFpsPhase()
      : (this.fpsPhase ?? 0);
    const effT = quantizeTime(t, sceneFps, effFpsStep, effFpsPhase);
    this._evalTime = normZero(effT);
    if (this._joints) {
      this._syncJointNodes(this._solveJoints());
    }
    return this;
  }

  setSquash(squashRatio, opts = {}) {
    const bounds = this.getLocalBounds();
    const res = computeVolumePreservingScale(squashRatio, bounds, opts);
    const anchor = opts?.anchor ?? 'center';
    const prevSy = Number.isFinite(this.scaleY) ? this.scaleY : 1;
    const prevSx = Number.isFinite(this.scaleX) ? this.scaleX : 1;
    if (anchor === 'bottom') {
      this.y = normZero(num(this.y, 0) + (bounds.y + bounds.height) * (prevSy - res.scaleY));
    } else if (anchor === 'top') {
      this.y = normZero(num(this.y, 0) + bounds.y * (prevSy - res.scaleY));
    } else if (anchor === 'left') {
      this.x = normZero(num(this.x, 0) + bounds.x * (prevSx - res.scaleX));
    } else if (anchor === 'right') {
      this.x = normZero(num(this.x, 0) + (bounds.x + bounds.width) * (prevSx - res.scaleX));
    }
    this.scaleX = res.scaleX;
    this.scaleY = res.scaleY;
    return this;
  }

  _resolveFootLockPin(side, win, t = this._evalTime) {
    const key = `${side}:${win.t0}:${win.t1}`;
    const tl = this._activeTimeline ?? this._swingSmearTimeline ?? null;
    const cached = this._footLockPinCache.get(key);
    if (cached && (cached.fromTimeline || !tl)) {
      return cached.pin;
    }

    const jointName = side === 'left' ? 'footL' : 'footR';
    if (tl && typeof tl._evaluateOpsAt === 'function') {
      const prevResolving = this._resolvingFootLockPin;
      const prevEvalTime = this._evalTime;
      const hasTlEvalTime = typeof tl._evaluatingTime === 'number' && Number.isFinite(tl._evaluatingTime);
      const hasTlTime = typeof tl._lastEvaluatedTime === 'number' && Number.isFinite(tl._lastEvaluatedTime);
      const restoreT = hasTlEvalTime
        ? tl._evaluatingTime
        : (hasTlTime
          ? tl._lastEvaluatedTime
          : (typeof prevEvalTime === 'number' && Number.isFinite(prevEvalTime) ? prevEvalTime : null));
      this._resolvingFootLockPin = true;
      try {
        tl._evaluateOpsAt(win.t0);
        this._evalTime = win.t0;
        const ptsT0 = this._solveJoints();
        const m0 = this.getWorldMatrix();
        const worldPin = transformPoint(m0, ptsT0[jointName].x, ptsT0[jointName].y);
        const clampedPin = (this.groundY != null && this.groundSpace === 'world')
          ? clampGroundY(worldPin, this.groundY)
          : worldPin;
        const pinObj = { x: normZero(clampedPin.x), y: normZero(clampedPin.y) };
        this._footLockPinCache.set(key, { pin: pinObj, fromTimeline: true });
        if (restoreT !== null) {
          tl._evaluateOpsAt(restoreT);
        } else if (typeof tl._resetAllTargets === 'function') {
          tl._resetAllTargets();
        }
        this._evalTime = prevEvalTime;
        return pinObj;
      } finally {
        this._resolvingFootLockPin = prevResolving;
      }
    }

    // Imperative / non-Timeline touchdown resolution
    const sampleFn = win.sampleAt ?? this.footLock?.sampleAt ?? this._footLockSampleAt ?? null;
    const evalT = typeof t === 'number' && Number.isFinite(t)
      ? t
      : (Number.isFinite(this._evalTime) ? this._evalTime : 0);

    if (typeof sampleFn === 'function') {
      const prevResolving = this._resolvingFootLockPin;
      const prevEvalTime = this._evalTime;
      this._resolvingFootLockPin = true;
      try {
        const ret = sampleFn(win.t0, side, win);
        let worldPin;
        if (
          ret
          && typeof ret === 'object'
          && ret !== this
          && !ret._joints
          && typeof ret.getWorldMatrix !== 'function'
          && Number.isFinite(ret.x)
          && Number.isFinite(ret.y)
        ) {
          worldPin = { x: Number(ret.x), y: Number(ret.y) };
        } else {
          this._evalTime = win.t0;
          const ptsT0 = this._solveJoints();
          const m0 = this.getWorldMatrix();
          worldPin = transformPoint(m0, ptsT0[jointName].x, ptsT0[jointName].y);
          if (Math.abs(evalT - win.t0) > 1e-9) {
            sampleFn(evalT, side, win);
          }
        }
        const clampedPin = (this.groundY != null && this.groundSpace === 'world')
          ? clampGroundY(worldPin, this.groundY)
          : worldPin;
        const pinObj = { x: normZero(clampedPin.x), y: normZero(clampedPin.y) };
        this._footLockPinCache.set(key, { pin: pinObj, fromTimeline: false });
        this._evalTime = prevEvalTime;
        return pinObj;
      } finally {
        this._resolvingFootLockPin = prevResolving;
      }
    }

    if (Math.abs(evalT - win.t0) > 1e-6) {
      throw new Error(
        `StickCharacterRig imperative footLock (${side}: [${win.t0}, ${win.t1}]) without explicit { x, y } pin or sampleAt(t) callback cannot be first evaluated at t=${evalT} (must evaluate at t0=${win.t0} first, bind a Timeline, or provide an explicit pin)`,
      );
    }

    const prevResolving = this._resolvingFootLockPin;
    this._resolvingFootLockPin = true;
    try {
      const ptsNow = this._solveJoints();
      const mNow = this.getWorldMatrix();
      const worldPin = transformPoint(mNow, ptsNow[jointName].x, ptsNow[jointName].y);
      const clampedPin = (this.groundY != null && this.groundSpace === 'world')
        ? clampGroundY(worldPin, this.groundY)
        : worldPin;
      const pinObj = { x: normZero(clampedPin.x), y: normZero(clampedPin.y) };
      this._footLockPinCache.set(key, { pin: pinObj, fromTimeline: false });
      return pinObj;
    } finally {
      this._resolvingFootLockPin = prevResolving;
    }
  }

  evaluatePose(basePose = this.pose) {
    const out = normalizePoseInput(basePose, STICK_POSES.idle);
    if (!Array.isArray(this.poseLayers) || this.poseLayers.length === 0) {
      return out;
    }

    const active = [];
    for (let i = 0; i < this.poseLayers.length; i++) {
      const layer = this.poseLayers[i];
      if (!layer || layer.enabled === false) continue;
      const w = Number(layer.weight);
      if (!Number.isFinite(w) || w <= 0) continue;
      active.push({ layer, idx: i });
    }
    if (active.length === 0) {
      return out;
    }

    active.sort((a, b) => (num(a.layer.order, a.idx) - num(b.layer.order, b.idx)) || (a.idx - b.idx));

    for (const { layer } of active) {
      const poseObj = layer.pose || {};
      const mask = layer.mask || {};
      const layerW = clamp(num(layer.weight, 1), 0, 1);
      const isAdditive = layer.mode === 'additive';
      for (const bone of STICK_POSE_BONE_KEYS) {
        if (!Object.hasOwn(poseObj, bone)) continue;
        const val = poseObj[bone];
        if (!Number.isFinite(val)) continue;
        const maskW = Object.hasOwn(mask, bone) ? clamp(num(mask[bone], 0), 0, 1) : 1;
        const wb = clamp(layerW * maskW, 0, 1);
        if (wb <= 0) continue;
        if (isAdditive) {
          out[bone] = out[bone] + wb * val;
        } else {
          out[bone] = lerp(out[bone], val, wb);
        }
      }
    }
    return out;
  }

  addPoseLayer(layerSpec) {
    const layer = normalizePoseLayer(layerSpec, this.poseLayers.length);
    if (this.poseLayers.some((l) => l.id === layer.id)) {
      throw new Error(`Duplicate StickCharacterRig pose layer id "${layer.id}"`);
    }
    this.poseLayers.push(layer);
    this._syncJointNodes(this._solveJoints());
    return this;
  }

  setPoseLayer(id, patch = {}) {
    if (typeof id !== 'string') {
      throw new TypeError('setPoseLayer requires a string layer id');
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new TypeError('setPoseLayer patch must be a plain object');
    }
    const normId = id.normalize('NFC').trim();
    const layer = this.poseLayers.find((l) => l.id === normId);
    if (!layer) {
      throw new RangeError(`Unknown StickCharacterRig pose layer "${id}"`);
    }

    if (Object.hasOwn(patch, 'pose')) {
      layer.pose = normalizePartialPoseInput(patch.pose);
    }
    if (Object.hasOwn(patch, 'weight')) {
      const w = patch.weight;
      if (typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 1) {
        throw new RangeError(`Pose layer "${normId}" weight must be finite in [0, 1], got ${w}`);
      }
      layer.weight = normZero(w);
    }
    if (Object.hasOwn(patch, 'mode')) {
      if (typeof patch.mode !== 'string') {
        throw new TypeError(`Pose layer "${normId}" mode must be a string`);
      }
      if (!POSE_LAYER_MODES.has(patch.mode)) {
        throw new RangeError(`Pose layer "${normId}" mode must be 'override' or 'additive', got "${patch.mode}"`);
      }
      layer.mode = patch.mode;
    }
    if (Object.hasOwn(patch, 'mask')) {
      layer.mask = normalizeBoneMask(patch.mask);
    }
    if (Object.hasOwn(patch, 'order')) {
      if (typeof patch.order !== 'number' || !Number.isFinite(patch.order)) {
        throw new RangeError(`Pose layer "${normId}" order must be finite, got ${patch.order}`);
      }
      layer.order = normZero(patch.order);
    }
    if (Object.hasOwn(patch, 'enabled')) {
      layer.enabled = Boolean(patch.enabled);
    }

    this._syncJointNodes(this._solveJoints());
    return this;
  }

  removePoseLayer(id) {
    if (typeof id !== 'string') return false;
    const normId = id.normalize('NFC').trim();
    const idx = this.poseLayers.findIndex((l) => l.id === normId);
    if (idx === -1) return false;
    this.poseLayers.splice(idx, 1);
    this._syncJointNodes(this._solveJoints());
    return true;
  }

  clearPoseLayers() {
    this.poseLayers = [];
    this._syncJointNodes(this._solveJoints());
    return this;
  }

  headLookAt(targetOrPoint, opts = {}) {
    if (targetOrPoint === null || targetOrPoint === false) {
      this.headLookConfig = null;
      this._headLookNode = null;
      this._syncJointNodes(this._solveJoints());
      return this;
    }
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('headLookAt opts must be a plain object');
    }
    const safeOpts = opts ?? {};

    const weight = safeOpts.weight ?? 1;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1) {
      throw new RangeError(`headLookAt weight must be finite in [0, 1], got ${weight}`);
    }

    const maxTilt = safeOpts.maxTilt ?? 0.55;
    if (typeof maxTilt !== 'number' || !Number.isFinite(maxTilt) || maxTilt <= 0) {
      throw new RangeError(`headLookAt maxTilt must be a positive finite number, got ${maxTilt}`);
    }

    const minTilt = safeOpts.minTilt ?? -maxTilt;
    if (typeof minTilt !== 'number' || !Number.isFinite(minTilt) || minTilt > maxTilt) {
      throw new RangeError(`headLookAt minTilt (${minTilt}) must be finite and <= maxTilt (${maxTilt})`);
    }

    const space = safeOpts.space ?? 'world';
    if (space !== 'world' && space !== 'local') {
      throw new RangeError(`headLookAt space must be 'world' or 'local', got "${space}"`);
    }

    const offsetX = safeOpts.offsetX ?? 0;
    const offsetY = safeOpts.offsetY ?? 0;
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
      throw new RangeError('headLookAt offsetX/offsetY must be finite');
    }

    if (
      typeof targetOrPoint === 'object'
      && (typeof targetOrPoint.getWorldBounds === 'function' || typeof targetOrPoint.getWorldPosition === 'function')
    ) {
      const wp = typeof targetOrPoint.getWorldPosition === 'function'
        ? targetOrPoint.getWorldPosition()
        : { x: num(targetOrPoint.x, 0), y: num(targetOrPoint.y, 0) };
      this._headLookNode = targetOrPoint;
      this.headLookConfig = {
        hasNodeTarget: true,
        fallbackPoint: { x: num(wp?.x, 0), y: num(wp?.y, 0) },
        weight: normZero(weight),
        minTilt: normZero(minTilt),
        maxTilt: normZero(maxTilt),
        space,
        offsetX: normZero(offsetX),
        offsetY: normZero(offsetY),
      };
    } else if (targetOrPoint && typeof targetOrPoint === 'object' && !Array.isArray(targetOrPoint)) {
      if (typeof targetOrPoint.x !== 'number' || !Number.isFinite(targetOrPoint.x)
        || typeof targetOrPoint.y !== 'number' || !Number.isFinite(targetOrPoint.y)) {
        throw new RangeError('headLookAt target point must have finite numeric { x, y }');
      }
      this._headLookNode = null;
      this.headLookConfig = {
        hasNodeTarget: false,
        point: { x: normZero(targetOrPoint.x), y: normZero(targetOrPoint.y) },
        weight: normZero(weight),
        minTilt: normZero(minTilt),
        maxTilt: normZero(maxTilt),
        space,
        offsetX: normZero(offsetX),
        offsetY: normZero(offsetY),
      };
    } else {
      throw new TypeError('headLookAt requires a Node, { x, y } point, or null/false');
    }

    this._syncJointNodes(this._solveJoints());
    return this;
  }

  _solveJoints() {
    const effPose = this.evaluatePose(this.pose);
    const scaleRatio = this.height / 180;
    const f = this.facing >= 0 ? 1 : -1;
    const phase = Number.isFinite(this.walkPhase) ? this.walkPhase : 0;
    const pelvisBobY = phase !== 0
      ? -Math.abs(Math.sin(2 * Math.PI * phase)) * (6 * scaleRatio)
      : 0;

    const pelvis = { x: 0, y: pelvisBobY };
    const spineAngle = -Math.PI * 0.5 + f * num(effPose.torsoTilt, 0);
    const torso = {
      x: pelvis.x + this.torsoLength * Math.cos(spineAngle),
      y: pelvis.y + this.torsoLength * Math.sin(spineAngle),
    };

    let headAngle = spineAngle + f * num(effPose.headTilt, 0);
    if (this.headLookConfig) {
      const cfg = this.headLookConfig;
      let rawPt = null;
      if (cfg.hasNodeTarget) {
        const node = this._headLookNode;
        if (node) {
          const wb = typeof node.getWorldBounds === 'function' ? node.getWorldBounds() : null;
          if (wb && (wb.width > 0 || wb.height > 0)) {
            rawPt = {
              x: wb.x + wb.width * 0.5 + num(cfg.offsetX, 0),
              y: wb.y + wb.height * 0.5 + num(cfg.offsetY, 0),
            };
          } else {
            const wp = typeof node.getWorldPosition === 'function'
              ? node.getWorldPosition()
              : { x: num(node.x, 0), y: num(node.y, 0) };
            rawPt = {
              x: num(wp?.x, 0) + num(cfg.offsetX, 0),
              y: num(wp?.y, 0) + num(cfg.offsetY, 0),
            };
          }
        } else if (cfg.fallbackPoint) {
          rawPt = {
            x: num(cfg.fallbackPoint.x, 0) + num(cfg.offsetX, 0),
            y: num(cfg.fallbackPoint.y, 0) + num(cfg.offsetY, 0),
          };
        }
      } else if (cfg.point) {
        rawPt = {
          x: num(cfg.point.x, 0) + num(cfg.offsetX, 0),
          y: num(cfg.point.y, 0) + num(cfg.offsetY, 0),
        };
      }
      if (rawPt && Number.isFinite(rawPt.x) && Number.isFinite(rawPt.y)) {
        const localPt = cfg.space === 'local' ? rawPt : worldToRigLocal(this, rawPt);
        const dx = localPt.x - torso.x;
        const dy = localPt.y - torso.y;
        if (Math.hypot(dx, dy) > 1e-6) {
          const thetaAim = Math.atan2(dy, dx);
          const deltaRaw = Math.atan2(
            Math.sin(thetaAim - spineAngle),
            Math.cos(thetaAim - spineAngle),
          );
          const deltaClamped = clamp(deltaRaw, cfg.minTilt, cfg.maxTilt);
          headAngle = spineAngle + lerp(
            f * num(effPose.headTilt, 0),
            deltaClamped,
            clamp(num(cfg.weight, 1), 0, 1),
          );
        }
      }
    }

    const headDist = this.neckLength + this.headRadius;
    const head = {
      x: torso.x + headDist * Math.cos(headAngle),
      y: torso.y + headDist * Math.sin(headAngle),
    };

    const shoulderL = { x: torso.x, y: torso.y };
    const shoulderR = { x: torso.x, y: torso.y };
    const hipL = { x: pelvis.x, y: pelvis.y };
    const hipR = { x: pelvis.x, y: pelvis.y };

    // Left arm FK
    const upperArmLAngle = Math.PI * 0.5 - f * num(effPose.shoulderL, 0);
    const forearmLAngle = upperArmLAngle - f * num(effPose.elbowL, 0);
    let elbowL = {
      x: shoulderL.x + this.upperArmLength * Math.cos(upperArmLAngle),
      y: shoulderL.y + this.upperArmLength * Math.sin(upperArmLAngle),
    };
    let handL = {
      x: elbowL.x + this.forearmLength * Math.cos(forearmLAngle),
      y: elbowL.y + this.forearmLength * Math.sin(forearmLAngle),
    };

    // Right arm FK
    const upperArmRAngle = Math.PI * 0.5 - f * num(effPose.shoulderR, 0);
    const forearmRAngle = upperArmRAngle - f * num(effPose.elbowR, 0);
    let elbowR = {
      x: shoulderR.x + this.upperArmLength * Math.cos(upperArmRAngle),
      y: shoulderR.y + this.upperArmLength * Math.sin(upperArmRAngle),
    };
    let handR = {
      x: elbowR.x + this.forearmLength * Math.cos(forearmRAngle),
      y: elbowR.y + this.forearmLength * Math.sin(forearmRAngle),
    };

    // Left leg FK (anatomical backward knee bend)
    const thighLAngle = Math.PI * 0.5 - f * num(effPose.hipL, 0);
    const shinLAngle = thighLAngle + f * num(effPose.kneeL, 0);
    let kneeL = {
      x: hipL.x + this.thighLength * Math.cos(thighLAngle),
      y: hipL.y + this.thighLength * Math.sin(thighLAngle),
    };
    let footL = {
      x: kneeL.x + this.shinLength * Math.cos(shinLAngle),
      y: kneeL.y + this.shinLength * Math.sin(shinLAngle),
    };

    // Right leg FK
    const thighRAngle = Math.PI * 0.5 - f * num(effPose.hipR, 0);
    const shinRAngle = thighRAngle + f * num(effPose.kneeR, 0);
    let kneeR = {
      x: hipR.x + this.thighLength * Math.cos(thighRAngle),
      y: hipR.y + this.thighLength * Math.sin(thighRAngle),
    };
    let footR = {
      x: kneeR.x + this.shinLength * Math.cos(shinRAngle),
      y: kneeR.y + this.shinLength * Math.sin(shinRAngle),
    };

    // Analytical 2-bone IK overrides
    const ik = this.ikTargets || {};
    const bendOv = this.ikBendOverrides || {};
    const armLBend = (bendOv.handL ?? num(this.bendDirs?.armL, 1)) * f;
    const armRBend = (bendOv.handR ?? num(this.bendDirs?.armR, 1)) * f;
    const legLBend = (bendOv.footL ?? num(this.bendDirs?.legL, -1)) * f;
    const legRBend = (bendOv.footR ?? num(this.bendDirs?.legR, -1)) * f;

    if (ik.handL && Number.isFinite(ik.handL.x) && Number.isFinite(ik.handL.y)) {
      const res = solveTwoBoneIK(
        shoulderL,
        ik.handL,
        this.upperArmLength,
        this.forearmLength,
        armLBend,
      );
      elbowL = res.mid;
      handL = res.end;
    }
    if (ik.handR && Number.isFinite(ik.handR.x) && Number.isFinite(ik.handR.y)) {
      const res = solveTwoBoneIK(
        shoulderR,
        ik.handR,
        this.upperArmLength,
        this.forearmLength,
        armRBend,
      );
      elbowR = res.mid;
      handR = res.end;
    }
    if (ik.footL && Number.isFinite(ik.footL.x) && Number.isFinite(ik.footL.y)) {
      const res = solveTwoBoneIK(
        hipL,
        ik.footL,
        this.thighLength,
        this.shinLength,
        legLBend,
      );
      kneeL = res.mid;
      footL = res.end;
    }
    if (ik.footR && Number.isFinite(ik.footR.x) && Number.isFinite(ik.footR.y)) {
      const res = solveTwoBoneIK(
        hipR,
        ik.footR,
        this.thighLength,
        this.shinLength,
        legRBend,
      );
      kneeR = res.mid;
      footR = res.end;
    }

    // Active anti-skate footLock world-pin overrides
    if (!this._resolvingFootLockPin && this.footLock) {
      let tLock = Number.isFinite(this._evalTime) ? this._evalTime : 0;
      const tlEvalT = this._activeTimeline?._evaluatingTime;
      if (typeof tlEvalT === 'number' && Number.isFinite(tlEvalT)) {
        const sceneFps = this._activeTimeline?.fps ?? this._stage?.fps ?? LAYOUT.fps ?? 60;
        const effFpsStep = typeof this.getEffectiveFpsStep === 'function'
          ? this.getEffectiveFpsStep()
          : (this.fpsStep ?? this.characterFps);
        const effFpsPhase = typeof this.getEffectiveFpsPhase === 'function'
          ? this.getEffectiveFpsPhase()
          : (this.fpsPhase ?? 0);
        tLock = normZero(quantizeTime(tlEvalT, sceneFps, effFpsStep, effFpsPhase));
      }
      const lockRes = solveFootLockTargets(this.footLock, tLock, {
        groundY: this.groundSpace === 'world' ? this.groundY : null,
        resolvePin: (side, win) => this._resolveFootLockPin(side, win, tLock),
        worldToLocal: (worldPt) => worldToRigLocal(this, worldPt),
      });
      if (lockRes.left && lockRes.left.localTarget) {
        const res = solveTwoBoneIK(
          hipL,
          lockRes.left.localTarget,
          this.thighLength,
          this.shinLength,
          legLBend,
        );
        kneeL = res.mid;
        footL = res.end;
      }
      if (lockRes.right && lockRes.right.localTarget) {
        const res = solveTwoBoneIK(
          hipR,
          lockRes.right.localTarget,
          this.thighLength,
          this.shinLength,
          legRBend,
        );
        kneeR = res.mid;
        footR = res.end;
      }
    }

    // Ground-plane floor clamp (prevents ankle penetration below groundY)
    if (this.groundY != null && Number.isFinite(this.groundY)) {
      if (this.groundSpace === 'local') {
        if (footL.y > this.groundY) {
          const clamped = clampGroundY(footL, this.groundY);
          const res = solveTwoBoneIK(hipL, clamped, this.thighLength, this.shinLength, legLBend);
          kneeL = res.mid;
          footL = res.end;
        }
        if (footR.y > this.groundY) {
          const clamped = clampGroundY(footR, this.groundY);
          const res = solveTwoBoneIK(hipR, clamped, this.thighLength, this.shinLength, legRBend);
          kneeR = res.mid;
          footR = res.end;
        }
      } else {
        const wm = this.getWorldMatrix();
        const inv = invertMatrix(wm);
        if (inv) {
          const wFootL = transformPoint(wm, footL.x, footL.y);
          if (wFootL.y > this.groundY) {
            const clampedW = clampGroundY(wFootL, this.groundY);
            const localTarget = transformPoint(inv, clampedW.x, clampedW.y);
            const res = solveTwoBoneIK(hipL, localTarget, this.thighLength, this.shinLength, legLBend);
            kneeL = res.mid;
            footL = res.end;
          }
          const wFootR = transformPoint(wm, footR.x, footR.y);
          if (wFootR.y > this.groundY) {
            const clampedW = clampGroundY(wFootR, this.groundY);
            const localTarget = transformPoint(inv, clampedW.x, clampedW.y);
            const res = solveTwoBoneIK(hipR, localTarget, this.thighLength, this.shinLength, legRBend);
            kneeR = res.mid;
            footR = res.end;
          }
        }
      }
    }

    return {
      pelvis,
      torso,
      head,
      shoulderL,
      elbowL,
      handL,
      shoulderR,
      elbowR,
      handR,
      hipL,
      kneeL,
      footL,
      hipR,
      kneeR,
      footR,
    };
  }

  _syncJointNodes(pts) {
    const j = this._joints;
    if (!j) return;

    j.pelvis.x = pts.pelvis.x;
    j.pelvis.y = pts.pelvis.y;

    j.torso.x = pts.torso.x - pts.pelvis.x;
    j.torso.y = pts.torso.y - pts.pelvis.y;

    j.head.x = pts.head.x - pts.torso.x;
    j.head.y = pts.head.y - pts.torso.y;

    j.shoulderL.x = pts.shoulderL.x - pts.torso.x;
    j.shoulderL.y = pts.shoulderL.y - pts.torso.y;
    j.elbowL.x = pts.elbowL.x - pts.shoulderL.x;
    j.elbowL.y = pts.elbowL.y - pts.shoulderL.y;
    j.handL.x = pts.handL.x - pts.elbowL.x;
    j.handL.y = pts.handL.y - pts.elbowL.y;

    j.shoulderR.x = pts.shoulderR.x - pts.torso.x;
    j.shoulderR.y = pts.shoulderR.y - pts.torso.y;
    j.elbowR.x = pts.elbowR.x - pts.shoulderR.x;
    j.elbowR.y = pts.elbowR.y - pts.shoulderR.y;
    j.handR.x = pts.handR.x - pts.elbowR.x;
    j.handR.y = pts.handR.y - pts.elbowR.y;

    j.hipL.x = pts.hipL.x - pts.pelvis.x;
    j.hipL.y = pts.hipL.y - pts.pelvis.y;
    j.kneeL.x = pts.kneeL.x - pts.hipL.x;
    j.kneeL.y = pts.kneeL.y - pts.hipL.y;
    j.footL.x = pts.footL.x - pts.kneeL.x;
    j.footL.y = pts.footL.y - pts.kneeL.y;

    j.hipR.x = pts.hipR.x - pts.pelvis.x;
    j.hipR.y = pts.hipR.y - pts.pelvis.y;
    j.kneeR.x = pts.kneeR.x - pts.hipR.x;
    j.kneeR.y = pts.kneeR.y - pts.hipR.y;
    j.footR.x = pts.footR.x - pts.kneeR.x;
    j.footR.y = pts.footR.y - pts.kneeR.y;

    if (this._lastJointPts) {
      let maxDiffSq = 0;
      for (const name of JOINT_NAMES) {
        const dx = pts[name].x - this._lastJointPts[name].x;
        const dy = pts[name].y - this._lastJointPts[name].y;
        const d2 = dx * dx + dy * dy;
        if (d2 > maxDiffSq) maxDiffSq = d2;
      }
      if (maxDiffSq > 1e-6) {
        this._prevJointPts = this._lastJointPts;
        this._lastJointPts = cloneJointPts(pts);
      }
    } else {
      this._lastJointPts = cloneJointPts(pts);
    }

    this._syncPropAttachments(pts);
  }

  _getSocketLocalTransform(socketOrBone, pts) {
    if (typeof socketOrBone !== 'string' || !STICK_PROP_SOCKETS_SET.has(socketOrBone)) {
      throw new RangeError(
        `Unknown StickCharacterRig socket "${socketOrBone}"; expected one of: ${STICK_PROP_SOCKETS.join(', ')}`,
      );
    }

    const dxH = pts.head.x - pts.torso.x;
    const dyH = pts.head.y - pts.torso.y;
    const hLen = Math.hypot(dxH, dyH);
    const neckEnd = hLen > this.headRadius + 1e-6
      ? {
          x: pts.head.x - (dxH / hLen) * this.headRadius,
          y: pts.head.y - (dyH / hLen) * this.headRadius,
        }
      : pts.torso;

    let origin;
    let parent;
    let defaultAngle = 0;

    switch (socketOrBone) {
      case 'pelvis':
        origin = pts.pelvis;
        parent = null;
        defaultAngle = -Math.PI * 0.5;
        break;
      case 'torso':
        origin = pts.torso;
        parent = pts.pelvis;
        defaultAngle = -Math.PI * 0.5;
        break;
      case 'neck':
        origin = {
          x: 0.5 * (pts.torso.x + neckEnd.x),
          y: 0.5 * (pts.torso.y + neckEnd.y),
        };
        parent = null;
        defaultAngle = -Math.PI * 0.5;
        break;
      case 'head':
        origin = pts.head;
        parent = pts.torso;
        defaultAngle = -Math.PI * 0.5;
        break;
      case 'shoulderL':
        origin = pts.shoulderL;
        parent = pts.pelvis;
        defaultAngle = -Math.PI * 0.5;
        break;
      case 'shoulderR':
        origin = pts.shoulderR;
        parent = pts.pelvis;
        defaultAngle = -Math.PI * 0.5;
        break;
      case 'elbowL':
        origin = pts.elbowL;
        parent = pts.shoulderL;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'elbowR':
        origin = pts.elbowR;
        parent = pts.shoulderR;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'handL':
        origin = pts.handL;
        parent = pts.elbowL;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'handR':
        origin = pts.handR;
        parent = pts.elbowR;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'hipL':
        origin = pts.hipL;
        parent = pts.pelvis;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'hipR':
        origin = pts.hipR;
        parent = pts.pelvis;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'kneeL':
        origin = pts.kneeL;
        parent = pts.hipL;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'kneeR':
        origin = pts.kneeR;
        parent = pts.hipR;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'footL':
        origin = pts.footL;
        parent = pts.kneeL;
        defaultAngle = Math.PI * 0.5;
        break;
      case 'footR':
        origin = pts.footR;
        parent = pts.kneeR;
        defaultAngle = Math.PI * 0.5;
        break;
      default:
        origin = pts.pelvis;
        parent = null;
        defaultAngle = 0;
    }

    let dx;
    let dy;
    if (socketOrBone === 'pelvis') {
      dx = pts.torso.x - pts.pelvis.x;
      dy = pts.torso.y - pts.pelvis.y;
    } else if (socketOrBone === 'neck') {
      dx = pts.head.x - pts.torso.x;
      dy = pts.head.y - pts.torso.y;
    } else {
      dx = origin.x - parent.x;
      dy = origin.y - parent.y;
    }

    const len = Math.hypot(dx, dy);
    const angle = len < 1e-9 ? defaultAngle : Math.atan2(dy, dx);
    return {
      x: normZero(origin.x),
      y: normZero(origin.y),
      angle: normZero(angle),
    };
  }

  _computeSocketWorldFromPts(socketOrBone, pts) {
    const local = this._getSocketLocalTransform(socketOrBone, pts);
    const m = this.getWorldMatrix();
    const wp = transformPoint(m, local.x, local.y);

    const cosL = Math.cos(local.angle);
    const sinL = Math.sin(local.angle);
    const txRaw = m[0] * cosL + m[2] * sinL;
    const tyRaw = m[1] * cosL + m[3] * sinL;
    const tLen = Math.hypot(txRaw, tyRaw);

    let tx;
    let ty;
    if (!Number.isFinite(tLen) || tLen < 1e-9) {
      tx = this.facing >= 0 ? 1 : -1;
      ty = 0;
    } else {
      tx = txRaw / tLen;
      ty = tyRaw / tLen;
    }

    const rotation = normZero(Math.atan2(ty, tx));
    return {
      socket: socketOrBone,
      x: normZero(wp.x),
      y: normZero(wp.y),
      angle: rotation,
      rotation,
      tangentX: normZero(tx),
      tangentY: normZero(ty),
      normalX: normZero(-ty),
      normalY: normZero(tx),
      scaleX: normZero(Math.hypot(m[0], m[1])),
      scaleY: normZero(Math.hypot(m[2], m[3])),
      facing: this.facing,
    };
  }

  getSocketWorldTransform(socketOrBone, frame = null) {
    if (typeof socketOrBone !== 'string' || !STICK_PROP_SOCKETS_SET.has(socketOrBone)) {
      throw new RangeError(
        `Unknown StickCharacterRig socket "${socketOrBone}"; expected one of: ${STICK_PROP_SOCKETS.join(', ')}`,
      );
    }
    if (frame !== null && frame !== undefined && (typeof frame !== 'number' || !Number.isFinite(frame))) {
      throw new RangeError(`getSocketWorldTransform frame must be finite, got ${frame}`);
    }
    const pts = this._solveJoints();
    this._syncJointNodes(pts);
    return this._computeSocketWorldFromPts(socketOrBone, pts);
  }

  attachProp(socketOrBone, propNode, opts = {}) {
    if (typeof socketOrBone !== 'string' || !STICK_PROP_SOCKETS_SET.has(socketOrBone)) {
      throw new RangeError(
        `Unknown StickCharacterRig socket "${socketOrBone}"; expected one of: ${STICK_PROP_SOCKETS.join(', ')}`,
      );
    }
    if (!propNode || typeof propNode !== 'object' || !('x' in propNode) || !('y' in propNode)) {
      throw new TypeError('StickCharacterRig.attachProp requires a propNode with numeric x and y properties');
    }
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.attachProp opts must be a plain object');
    }
    const safeOpts = opts ?? {};
    const offsetX = safeOpts.offsetX ?? 0;
    const offsetY = safeOpts.offsetY ?? 0;
    const rotationOffset = safeOpts.rotationOffset ?? 0;
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY) || !Number.isFinite(rotationOffset)) {
      throw new RangeError('StickCharacterRig.attachProp offsetX, offsetY, rotationOffset must be finite');
    }
    const space = safeOpts.space ?? (propNode.parent === this ? 'child' : 'world');
    if (space !== 'child' && space !== 'world') {
      throw new RangeError(`StickCharacterRig.attachProp space must be 'child' or 'world', got "${space}"`);
    }

    if (!this._propAttachments) {
      this._propAttachments = new Map();
    }
    this._propAttachments.set(propNode, {
      socket: socketOrBone,
      offsetX: normZero(offsetX),
      offsetY: normZero(offsetY),
      rotationOffset: normZero(rotationOffset),
      inheritRotation: safeOpts.inheritRotation !== false,
      inheritFacing: Boolean(safeOpts.inheritFacing ?? false),
      space,
    });

    const pts = this._solveJoints();
    this._syncPropAttachments(pts);
    return this;
  }

  detachProp(propNode) {
    if (!this._propAttachments) return false;
    return this._propAttachments.delete(propNode);
  }

  syncAttachedProps() {
    if (this._propAttachments && this._propAttachments.size > 0) {
      this._syncPropAttachments();
    }
    return this;
  }

  onTimelineEvaluate(t = null, timeline = null) {
    if (timeline && this._activeTimeline !== timeline) {
      const prevTl = this._activeTimeline;
      this._activeTimeline = timeline;
      if (this._footLockPinCache) {
        if (prevTl && prevTl !== timeline) {
          this._footLockPinCache.clear();
        } else {
          for (const [k, entry] of this._footLockPinCache.entries()) {
            if (!entry?.fromTimeline) {
              this._footLockPinCache.delete(k);
            }
          }
        }
      }
    }
    if (typeof t === 'number' && Number.isFinite(t)) {
      const sceneFps = timeline?.fps ?? this._stage?.fps ?? this._activeTimeline?.fps ?? LAYOUT.fps ?? 60;
      const effFpsStep = typeof this.getEffectiveFpsStep === 'function'
        ? this.getEffectiveFpsStep()
        : (this.fpsStep ?? this.characterFps);
      const effFpsPhase = typeof this.getEffectiveFpsPhase === 'function'
        ? this.getEffectiveFpsPhase()
        : (this.fpsPhase ?? 0);
      this._evalTime = normZero(quantizeTime(t, sceneFps, effFpsStep, effFpsPhase));
    }
    if (!this._resolvingFootLockPin && (this.footLock || this.groundY != null)) {
      this._syncJointNodes(this._solveJoints());
    } else {
      this.syncAttachedProps();
    }
  }

  onBeforeRender(t = null) {
    if (typeof t === 'number' && Number.isFinite(t)) {
      const sceneFps = this._stage?.fps ?? this._activeTimeline?.fps ?? LAYOUT.fps ?? 60;
      const effFpsStep = typeof this.getEffectiveFpsStep === 'function'
        ? this.getEffectiveFpsStep()
        : (this.fpsStep ?? this.characterFps);
      const effFpsPhase = typeof this.getEffectiveFpsPhase === 'function'
        ? this.getEffectiveFpsPhase()
        : (this.fpsPhase ?? 0);
      this._evalTime = normZero(quantizeTime(t, sceneFps, effFpsStep, effFpsPhase));
    }
    if (!this._resolvingFootLockPin && (this.footLock || this.groundY != null)) {
      this._syncJointNodes(this._solveJoints());
    } else {
      this.syncAttachedProps();
    }
  }

  _syncPropAttachments(pts = null) {
    if (this._syncingProps || !this._propAttachments || this._propAttachments.size === 0) {
      return;
    }
    this._syncingProps = true;
    try {
      const resolvedPts = pts ?? this._solveJoints();
      for (const [propNode, cfg] of this._propAttachments.entries()) {
        if (!propNode || typeof propNode !== 'object') continue;
        if (cfg.space === 'child' || propNode.parent === this) {
          const local = this._getSocketLocalTransform(cfg.socket, resolvedPts);
          const cosL = Math.cos(local.angle);
          const sinL = Math.sin(local.angle);
          const nx = -sinL;
          const ny = cosL;
          propNode.x = normZero(local.x + cosL * cfg.offsetX + nx * cfg.offsetY);
          propNode.y = normZero(local.y + sinL * cfg.offsetX + ny * cfg.offsetY);
          if (cfg.inheritRotation && 'rotation' in propNode) {
            propNode.rotation = normZero(local.angle + cfg.rotationOffset);
          }
          if (cfg.inheritFacing && 'scaleX' in propNode && Number.isFinite(propNode.scaleX)) {
            const mag = Math.abs(propNode.scaleX) || 1;
            propNode.scaleX = mag * (this.facing >= 0 ? 1 : -1);
          }
        } else {
          const st = this._computeSocketWorldFromPts(cfg.socket, resolvedPts);
          const wx = st.x + st.tangentX * cfg.offsetX + st.normalX * cfg.offsetY;
          const wy = st.y + st.tangentY * cfg.offsetX + st.normalY * cfg.offsetY;

          if (propNode.parent && typeof propNode.parent.getWorldMatrix === 'function') {
            const inv = invertMatrix(propNode.parent.getWorldMatrix());
            if (inv) {
              const lp = transformPoint(inv, wx, wy);
              propNode.x = normZero(lp.x);
              propNode.y = normZero(lp.y);
              if (cfg.inheritRotation && 'rotation' in propNode) {
                const ltx = inv[0] * st.tangentX + inv[2] * st.tangentY;
                const lty = inv[1] * st.tangentX + inv[3] * st.tangentY;
                const lLen = Math.hypot(ltx, lty);
                const localRot = lLen > 1e-9 ? Math.atan2(lty, ltx) : st.rotation;
                propNode.rotation = normZero(localRot + cfg.rotationOffset);
              }
            } else {
              propNode.x = normZero(wx);
              propNode.y = normZero(wy);
              if (cfg.inheritRotation && 'rotation' in propNode) {
                propNode.rotation = normZero(st.rotation + cfg.rotationOffset);
              }
            }
          } else {
            propNode.x = normZero(wx);
            propNode.y = normZero(wy);
            if (cfg.inheritRotation && 'rotation' in propNode) {
              propNode.rotation = normZero(st.rotation + cfg.rotationOffset);
            }
          }

          if (cfg.inheritFacing && 'scaleX' in propNode && Number.isFinite(propNode.scaleX)) {
            const mag = Math.abs(propNode.scaleX) || 1;
            propNode.scaleX = mag * (this.facing >= 0 ? 1 : -1);
          }
        }
      }
    } finally {
      this._syncingProps = false;
    }
  }

  getJointPositions() {
    const pts = this._solveJoints();
    this._syncJointNodes(pts);
    return pts;
  }

  getLocalBounds() {
    const pts = this._solveJoints();
    this._syncJointNodes(pts);
    const pad = Math.max(0, this.strokeWidth * 0.5);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const name of JOINT_NAMES) {
      const p = pts[name];
      if (p.x - pad < minX) minX = p.x - pad;
      if (p.y - pad < minY) minY = p.y - pad;
      if (p.x + pad > maxX) maxX = p.x + pad;
      if (p.y + pad > maxY) maxY = p.y + pad;
    }

    const hr = this.headRadius + pad;
    if (pts.head.x - hr < minX) minX = pts.head.x - hr;
    if (pts.head.y - hr < minY) minY = pts.head.y - hr;
    if (pts.head.x + hr > maxX) maxX = pts.head.x + hr;
    if (pts.head.y + hr > maxY) maxY = pts.head.y + hr;

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  setPose(poseNameOrPartial, opts = {}) {
    const base = typeof poseNameOrPartial === 'string' ? STICK_POSES.idle : this.pose;
    this.pose = normalizePoseInput(poseNameOrPartial, base);
    if (opts.preserveIk !== true) {
      this.ikTargets = { handL: null, handR: null, footL: null, footR: null };
    }
    this._syncJointNodes(this._solveJoints());
    return this;
  }

  clearIkTargets() {
    this.ikTargets = { handL: null, handR: null, footL: null, footR: null };
    this.headLookConfig = null;
    this._headLookNode = null;
    this._syncJointNodes(this._solveJoints());
    return this;
  }

  setIkTarget(limbName, targetPtOrNull, opts = {}) {
    if (typeof limbName !== 'string' || !IK_LIMBS.has(limbName)) {
      throw new RangeError(
        `Unknown IK limb "${limbName}"; expected one of: handL, handR, footL, footR`,
      );
    }
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.setIkTarget opts must be a plain object');
    }
    this.ikTargets[limbName] = targetPtOrNull == null ? null : clonePoint(targetPtOrNull);
    if (!this.ikBendOverrides) {
      this.ikBendOverrides = { handL: null, handR: null, footL: null, footR: null };
    }
    if (targetPtOrNull == null) {
      this.ikBendOverrides[limbName] = null;
    } else {
      const bendOpt = opts?.kneeBend ?? opts?.elbowBend ?? opts?.bendDir;
      if (bendOpt !== undefined && bendOpt !== null) {
        if (typeof bendOpt !== 'number' || !Number.isFinite(bendOpt)) {
          throw new RangeError(`setIkTarget bendDir must be finite, got ${bendOpt}`);
        }
        this.ikBendOverrides[limbName] = bendOpt >= 0 ? 1 : -1;
      }
    }
    this._syncJointNodes(this._solveJoints());
    return this;
  }

  /**
   * Schedule a deterministic C1 spline pose-track clip onto a Timeline.
   */
  playPoseTrack(timeline, keyframes, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('StickCharacterRig.playPoseTrack requires a Timeline instance');
    }
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.playPoseTrack opts must be a plain object');
    }
    const safeOpts = opts ?? {};
    const interpolation = safeOpts.interpolation ?? 'catmull-rom';
    const alpha = safeOpts.alpha ?? 0.5;
    const ease = safeOpts.ease ?? 'linear';
    resolveEasing(ease);

    if (safeOpts.at !== undefined && (typeof safeOpts.at !== 'number' || !Number.isFinite(safeOpts.at))) {
      throw new RangeError(`StickCharacterRig.playPoseTrack at must be finite, got ${safeOpts.at}`);
    }
    if (safeOpts.duration !== undefined && (typeof safeOpts.duration !== 'number' || !Number.isFinite(safeOpts.duration) || safeOpts.duration < 0)) {
      throw new RangeError(`StickCharacterRig.playPoseTrack duration must be non-negative finite, got ${safeOpts.duration}`);
    }

    // Eagerly validate keyframes & pose track options before mutating timeline/rig state
    evaluatePoseTrack(keyframes, 0, {
      interpolation,
      alpha,
      posePresets: STICK_POSES,
      basePose: this.pose,
    });

    const nextFootLock = safeOpts.footLock !== undefined ? normalizeFootLockConfig(safeOpts.footLock) : undefined;

    const startAt = safeOpts.at !== undefined ? Math.max(0, num(safeOpts.at, timeline.cursor)) : timeline.cursor;
    const duration = Math.max(0.05, num(safeOpts.duration, 1.0));
    const baseX = num(this.x, 0);
    const baseY = num(this.y, 0);
    const anchor = safeOpts.anchor ?? 'bottom';
    const applyRootOffset = safeOpts.applyRootOffset !== false;
    const applySquash = safeOpts.applySquash !== false;
    const applyExpression = safeOpts.applyExpression !== false;

    timeline.action(
      (p) => {
        const sample = evaluatePoseTrack(keyframes, p, {
          interpolation,
          alpha,
          posePresets: STICK_POSES,
          basePose: this.pose,
        });
        this.pose = sample.pose;
        if (applyRootOffset) {
          this.x = normZero(baseX + sample.x);
          this.y = normZero(baseY + sample.y);
        }
        if (applySquash) {
          this.setSquash(sample.squash, { anchor });
        }
        if (applyExpression) {
          this.expression = sample.expression;
          if (sample.eyeLookOffset) {
            this.eyeLookOffset = sample.eyeLookOffset;
          }
          if (safeOpts.showExpression !== undefined) {
            this.showExpression = Boolean(safeOpts.showExpression);
          } else {
            this.showExpression = true;
          }
        }
        if (safeOpts.applyFacing === true) {
          this.facing = sample.facing;
        }
        this._syncJointNodes(this._solveJoints());
      },
      {
        target: this,
        at: startAt,
        duration,
        ease,
        persist: safeOpts.persist ?? true,
        advance: false,
        sfx: safeOpts.sfx,
        label: safeOpts.label || 'stick_pose_track',
      },
    );

    timeline.registerTarget(this);
    this._activeTimeline = timeline;

    if (safeOpts.replaceFootLock === true) {
      if (nextFootLock) {
        this.setFootLock(nextFootLock, { timeline });
      } else if (safeOpts.footLock === null) {
        this.clearFootLock();
      }
    } else if (nextFootLock) {
      if (this.footLock) {
        const merged = {
          left: [...(this.footLock.left || []), ...nextFootLock.left],
          right: [...(this.footLock.right || []), ...nextFootLock.right],
        };
        if (nextFootLock.sampleAt) merged.sampleAt = nextFootLock.sampleAt;
        else if (this.footLock.sampleAt) merged.sampleAt = this.footLock.sampleAt;
        this.setFootLock(merged, { timeline });
      } else {
        this.setFootLock(nextFootLock, { timeline });
      }
    }

    if (safeOpts.advance !== false && safeOpts.at === undefined) {
      timeline.cursor = Math.max(timeline.cursor, startAt + duration);
    }
    return timeline;
  }

  walkCycle(phase = this.walkPhase) {
    if (!Number.isFinite(phase)) {
      throw new RangeError(`walkCycle phase must be a finite number, got ${phase}`);
    }
    this.walkPhase = Number(phase);
    const a = 2 * Math.PI * this.walkPhase;
    const swing = Math.sin(a);
    const liftL = Math.max(0, swing);
    const liftR = Math.max(0, -swing);

    this.pose = {
      torsoTilt: 0.08 + 0.03 * Math.abs(Math.cos(a)),
      headTilt: -0.03 * Math.abs(Math.cos(a)),
      hipL: 0.48 * swing,
      hipR: -0.48 * swing,
      kneeL: 0.15 + 0.55 * liftL,
      kneeR: 0.15 + 0.55 * liftR,
      shoulderL: -0.40 * swing,
      shoulderR: 0.40 * swing,
      elbowL: 0.35 + 0.20 * Math.max(0, -swing),
      elbowR: 0.35 + 0.20 * Math.max(0, swing),
    };

    this._syncJointNodes(this._solveJoints());
    return this;
  }

  /**
   * Attach deterministic foley SFX cues onto a Timeline with strict preset validation.
   */
  attachSfxCues(timeline, cues = []) {
    if (!timeline || typeof timeline.sfx !== 'function') {
      throw new TypeError('attachSfxCues requires a Timeline instance');
    }
    const list = Array.isArray(cues) ? cues : [cues];
    for (const raw of list) {
      if (!raw) continue;
      if (typeof raw === 'string') {
        const preset = resolveFoleyPreset(raw);
        if (!preset) {
          throw new RangeError(`Unknown foley preset in StickCharacterRig.attachSfxCues: "${raw}"`);
        }
        timeline.sfx(preset, timeline.cursor);
        continue;
      }
      if (typeof raw !== 'object') {
        throw new TypeError('attachSfxCues cues must be preset strings or cue objects');
      }
      const preset = raw.sampleId ? 'sample' : resolveFoleyPreset(raw.preset ?? raw.id);
      if (!preset) {
        throw new RangeError(`Unknown foley preset in StickCharacterRig.attachSfxCues: "${raw.preset ?? raw.id}"`);
      }
      const time = raw.time !== undefined ? num(raw.time, timeline.cursor) : timeline.cursor;
      const cueObj = {
        preset,
        id: raw.id ?? preset,
        sampleId: raw.sampleId,
        volume: raw.volume ?? raw.gain ?? 0.75,
        pitch: raw.pitch ?? 1.0,
        pan: clamp(num(raw.pan, 0), -1, 1),
        duration: raw.duration,
        label: raw.label != null ? String(raw.label).normalize('NFC') : 'stick_rig',
      };
      timeline.sfx(cueObj, Math.max(0, time));
    }
    return this;
  }

  /**
   * Anticipation crouch -> parabolic arcMove jump with follow-through -> landing squash + hitStop.
   */
  jumpTo(timeline, targetPt, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError('StickCharacterRig.jumpTo requires a Timeline instance');
    }
    if (!targetPt || typeof targetPt !== 'object' || !Number.isFinite(targetPt.x) || !Number.isFinite(targetPt.y)) {
      throw new RangeError('StickCharacterRig.jumpTo requires finite targetPt { x, y }');
    }

    const easeName = opts.ease ?? 'power3.inOut';
    resolveEasing(easeName);

    timeline.registerTarget(this);
    this._activeTimeline = timeline;

    const startAt = opts.at !== undefined ? Math.max(0, num(opts.at, timeline.cursor)) : timeline.cursor;
    const duration = Math.max(0.05, num(opts.duration, 0.65));
    const anticipationDuration = opts.anticipationDuration !== undefined
      ? Math.max(0, num(opts.anticipationDuration, 0))
      : Math.min(0.14, duration * 0.22);
    const landingDuration = opts.landingDuration !== undefined
      ? Math.max(0, num(opts.landingDuration, 0))
      : Math.min(0.16, duration * 0.25);
    const arcHeight = Number.isFinite(opts.arcHeight) ? Number(opts.arcHeight) : Math.max(40, this.height * 0.55);

    const p0 = opts.from
      ? clonePoint(opts.from)
      : { x: num(this.x, 0), y: num(this.y, 0) };
    const p1 = clonePoint(targetPt);
    const dx = p1.x - p0.x;
    const jumpFacing = opts.keepFacing === true ? this.facing : (Math.abs(dx) > 1 ? (dx >= 0 ? 1 : -1) : this.facing);
    const hitStopFrames = opts.hitStopFrames !== undefined ? Math.max(0, Math.round(num(opts.hitStopFrames, 0))) : 2;

    const tJumpStart = startAt + anticipationDuration;
    const tLand = tJumpStart + duration;

    // 1. Anticipation crouch
    if (anticipationDuration > 0) {
      timeline.action(
        () => {
          this.facing = jumpFacing;
          this.setPose('brace');
        },
        {
          target: this,
          at: startAt,
          duration: anticipationDuration,
          ease: 'linear',
          persist: false,
          advance: false,
          label: 'stick_jump_anticipate',
        },
      );
      squashStretch(this, opts.anticipationSquash ?? 0.84, {
        timeline,
        at: startAt,
        duration: anticipationDuration,
        anchor: 'bottom',
        ease: 'power2.inOut',
        returnToRest: true,
        persist: false,
        advance: false,
      });
      if (opts.sfx !== false) {
        this.attachSfxCues(timeline, [{ preset: 'tick', time: startAt, volume: 0.45, label: 'jump_anticipate' }]);
      }
    }

    // 2. Airborne arcMove + follow-through limb tilt
    timeline.action(
      (p) => {
        this.facing = jumpFacing;
        this.setPose('jump');
        const arcSlope = (1 - 2 * p);
        this.pose.headTilt = clamp(-0.18 * arcSlope, -0.35, 0.35);
        this.pose.shoulderL = STICK_POSES.jump.shoulderL - 0.32 * arcSlope;
        this.pose.shoulderR = STICK_POSES.jump.shoulderR - 0.25 * arcSlope;
        this._syncJointNodes(this._solveJoints());
      },
      {
        target: this,
        at: tJumpStart,
        duration,
        ease: 'linear',
        persist: false,
        advance: false,
        label: 'stick_jump_pose',
      },
    );

    arcMove(timeline, this, p0, p1, arcHeight, {
      at: tJumpStart,
      duration,
      ease: easeName,
      persist: true,
      advance: false,
      sfx: opts.sfx === false ? undefined : (opts.sfx ?? 'whoosh'),
      label: opts.label || 'stick_jump',
    });

    if (opts.followThroughNode && typeof opts.followThroughNode === 'object') {
      followThrough(opts.followThroughNode, this, {
        timeline,
        at: tJumpStart,
        duration: duration + landingDuration,
        lagFrames: opts.lagFrames ?? 4,
        offsetX: opts.followThroughOffsetX ?? 0,
        offsetY: opts.followThroughOffsetY ?? -this.height * 0.4,
        sway: opts.sway ?? 0.01,
      });
    }

    // 3. Landing squash + impact SFX + optional hitStop
    timeline.action(
      () => {
        this.facing = jumpFacing;
        this.setPose('idle');
      },
      {
        target: this,
        at: tLand,
        duration: Math.max(0.0001, landingDuration),
        ease: 'linear',
        persist: true,
        advance: false,
        label: 'stick_jump_land_pose',
      },
    );

    if (landingDuration > 0) {
      squashStretch(this, opts.landingSquash ?? 0.80, {
        timeline,
        at: tLand,
        duration: landingDuration,
        anchor: 'bottom',
        ease: 'power2.out',
        returnToRest: true,
        persist: true,
        advance: false,
      });
    }

    if (opts.sfx !== false) {
      this.attachSfxCues(timeline, [{
        preset: opts.landSfx ?? 'impact',
        time: tLand,
        volume: 0.72,
        label: 'jump_land',
      }]);
    }

    if (hitStopFrames > 0) {
      hitStop(timeline, hitStopFrames, { at: tLand });
    }

    if (opts.advance !== false && opts.at === undefined) {
      timeline.cursor = Math.max(timeline.cursor, tLand + landingDuration);
    }

    return timeline;
  }

  /**
   * Physically push a MathExpr / TextNode / Table / Axes / Node by deltaX
   * with hand IK locked onto the target's world-space edge.
   */
  pushNode(timeline, targetNode, deltaX, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError('StickCharacterRig.pushNode requires a Timeline instance');
    }
    if (!targetNode || typeof targetNode.getWorldBounds !== 'function') {
      throw new TypeError('StickCharacterRig.pushNode requires a targetNode with getWorldBounds()');
    }
    if (!Number.isFinite(deltaX)) {
      throw new RangeError(`StickCharacterRig.pushNode requires finite deltaX, got ${deltaX}`);
    }

    const easeName = opts.ease ?? 'power2.inOut';
    resolveEasing(easeName);

    timeline.registerTarget(this);
    timeline.registerTarget(targetNode);
    this._activeTimeline = timeline;

    const startAt = opts.at !== undefined ? Math.max(0, num(opts.at, timeline.cursor)) : timeline.cursor;
    const duration = Math.max(0.05, num(opts.duration, 1.2));
    const pushDir = deltaX >= 0 ? 1 : -1;
    const scaleRatio = this.height / 180;
    const cycles = Math.max(0.5, num(opts.walkCycles, Math.max(1, Math.abs(deltaX) / (110 * scaleRatio))));

    const initWb = targetNode.getWorldBounds();
    const targetStartX = num(targetNode.x, 0);
    const targetEndX = targetStartX + Number(deltaX);

    const edgeOffsetFromTargetX = pushDir > 0
      ? (initWb.x - targetStartX)
      : (initWb.x + initWb.width - targetStartX);
    const contactDist = this.torsoLength * Math.sin(STICK_POSES.push.torsoTilt)
      + (this.upperArmLength + this.forearmLength) * 0.72;
    const rigOffsetFromTargetX = edgeOffsetFromTargetX - pushDir * contactDist;
    const rigStartX = targetStartX + rigOffsetFromTargetX;
    const rigEndX = targetEndX + rigOffsetFromTargetX;
    const rigY = opts.y !== undefined
      ? num(opts.y, 0)
      : (initWb.y + initWb.height * 0.5 + this.torsoLength * 0.65);

    timeline.action(
      (p) => {
        const curTargetX = lerp(targetStartX, targetEndX, p);
        targetNode.x = curTargetX;
        this.x = lerp(rigStartX, rigEndX, p);
        this.y = rigY;
        this.facing = pushDir;
        this.walkPhase = p * cycles;

        const stride = Math.sin(2 * Math.PI * this.walkPhase);
        this.pose = {
          ...STICK_POSES.push,
          hipL: -0.45 + 0.35 * stride,
          hipR: 0.45 - 0.35 * stride,
          kneeL: 0.25 + 0.35 * Math.max(0, stride),
          kneeR: 0.40 + 0.35 * Math.max(0, -stride),
        };

        const curWb = targetNode.getWorldBounds();
        const worldEdgeX = pushDir > 0 ? curWb.x : (curWb.x + curWb.width);
        const worldContactY = curWb.y + curWb.height * 0.5;
        const localContact = worldToRigLocal(this, { x: worldEdgeX, y: worldContactY });
        this.ikTargets = {
          handL: { x: localContact.x, y: localContact.y - 3 * scaleRatio },
          handR: { x: localContact.x, y: localContact.y + 3 * scaleRatio },
          footL: null,
          footR: null,
        };
        this._syncJointNodes(this._solveJoints());
      },
      {
        target: this,
        meta: { targets: [this, targetNode].filter(Boolean) },
        at: startAt,
        duration,
        ease: easeName,
        persist: true,
        advance: false,
        label: opts.label || 'stick_push',
      },
    );

    if (opts.sfx !== false) {
      this.attachSfxCues(timeline, [
        { preset: opts.sfx ?? 'subDrop', time: startAt, volume: 0.65, label: 'push_start' },
        { preset: 'whoosh', time: startAt + Math.min(0.08, duration * 0.2), volume: 0.5, label: 'push_slide' },
      ]);
    }

    if (opts.advance !== false && opts.at === undefined) {
      timeline.cursor = Math.max(timeline.cursor, startAt + duration);
    }

    return timeline;
  }

  /**
   * Climb along a vertical coordinate line of an Axes node via c2pWorld(xCoord, y)
   * with alternating hand/foot rung IK and 'tick' SFX cues.
   */
  climbAxes(timeline, axesNode, xCoord, yStart, yEnd, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('StickCharacterRig.climbAxes requires a Timeline instance');
    }
    if (!axesNode || typeof axesNode.c2pWorld !== 'function') {
      throw new TypeError('StickCharacterRig.climbAxes requires an axesNode with c2pWorld()');
    }
    if (!Number.isFinite(xCoord) || !Number.isFinite(yStart) || !Number.isFinite(yEnd)) {
      throw new RangeError('StickCharacterRig.climbAxes requires finite xCoord, yStart, yEnd');
    }

    const easeName = opts.ease ?? 'linear';
    resolveEasing(easeName);

    timeline.registerTarget(this);
    this._activeTimeline = timeline;

    const startAt = opts.at !== undefined ? Math.max(0, num(opts.at, timeline.cursor)) : timeline.cursor;
    const duration = Math.max(0.05, num(opts.duration, 1.5));
    const rungs = Math.max(2, Math.floor(num(opts.rungs, 6)));
    const climbFacing = opts.facing === -1 ? -1 : 1;
    const scaleRatio = this.height / 180;
    const climbOffset = opts.offsetX !== undefined ? num(opts.offsetX, 0) : (-climbFacing * 26 * scaleRatio);

    timeline.action(
      (p) => {
        const yData = lerp(yStart, yEnd, p);
        const axisPt = axesNode.c2pWorld(xCoord, yData);
        this.x = axisPt.x + climbOffset;
        this.y = axisPt.y;
        this.facing = climbFacing;
        this.walkPhase = p * rungs * 0.5;
        this.pose = { ...STICK_POSES.climb };

        const cycle = p * rungs;
        const reachL = Math.sin(Math.PI * cycle);
        const reachR = -Math.sin(Math.PI * cycle);
        const handSpreadY = 14 * scaleRatio;
        const footSpreadY = 12 * scaleRatio;

        const worldHandL = {
          x: axisPt.x,
          y: axisPt.y - 46 * scaleRatio - handSpreadY * Math.max(0, reachL),
        };
        const worldHandR = {
          x: axisPt.x,
          y: axisPt.y - 46 * scaleRatio - handSpreadY * Math.max(0, reachR),
        };
        const worldFootL = {
          x: axisPt.x,
          y: axisPt.y + 48 * scaleRatio - footSpreadY * Math.max(0, reachR),
        };
        const worldFootR = {
          x: axisPt.x,
          y: axisPt.y + 48 * scaleRatio - footSpreadY * Math.max(0, reachL),
        };

        this.ikTargets = {
          handL: worldToRigLocal(this, worldHandL),
          handR: worldToRigLocal(this, worldHandR),
          footL: worldToRigLocal(this, worldFootL),
          footR: worldToRigLocal(this, worldFootR),
        };
        this._syncJointNodes(this._solveJoints());
      },
      {
        target: this,
        at: startAt,
        duration,
        ease: easeName,
        persist: true,
        advance: false,
        label: opts.label || 'stick_climb',
      },
    );

    if (opts.sfx !== false) {
      const cues = [];
      for (let r = 0; r < rungs; r++) {
        cues.push({
          preset: opts.sfx ?? 'tick',
          time: startAt + (r / rungs) * duration,
          volume: 0.45,
          pitch: 0.94 + (r % 2) * 0.12,
          label: `climb_rung_${r}`,
        });
      }
      this.attachSfxCues(timeline, cues);
    }

    if (opts.advance !== false && opts.at === undefined) {
      timeline.cursor = Math.max(timeline.cursor, startAt + duration);
    }

    return timeline;
  }

  /**
   * Arc-length parameterized curve walk with slope lean, foot-contact grounding,
   * and phase-coupled stride (zero foot skating).
   */
  walkAlongCurve(pathOrPoints, progress, opts = {}) {
    if (typeof progress !== 'number' || !Number.isFinite(progress)) {
      throw new RangeError(`walkAlongCurve progress must be a finite number, got ${progress}`);
    }
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('walkAlongCurve opts must be a plain object');
    }
    const safeOpts = opts ?? {};
    const readOptNum = (val, fallback, name) => {
      if (val === undefined) return fallback;
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new RangeError(`walkAlongCurve ${name} must be a finite number, got ${val}`);
      }
      return val;
    };
    const strideLength = safeOpts.strideLength !== undefined
      ? safeOpts.strideLength
      : 2 * (this.thighLength + this.shinLength) * 0.52;
    assertPositiveFinite(strideLength, 'walkAlongCurve strideLength');
    const phaseOffset = readOptNum(safeOpts.phaseOffset, 0, 'phaseOffset');
    const slopeLean = readOptNum(safeOpts.slopeLean, 0.22, 'slopeLean');
    const offsetX = readOptNum(safeOpts.offsetX, 0, 'offsetX');
    const offsetY = readOptNum(safeOpts.offsetY, 0, 'offsetY');
    const hasFootContactOffsetY = safeOpts.footContactOffsetY !== undefined;
    const footContactOffsetY = hasFootContactOffsetY
      ? readOptNum(safeOpts.footContactOffsetY, 0, 'footContactOffsetY')
      : 0;

    const sampler = buildCurveSampler(pathOrPoints);
    const u = safeOpts.clampProgress === false ? progress : clamp(progress, 0, 1);
    const totalLength = sampler.totalLength;
    const s = u * totalLength;
    const sample = sampler.sampleAtLength(s);

    const tx = sample.tx;
    const ty = sample.ty;
    const tangentAngle = Math.atan2(ty, tx);

    if (safeOpts.autoFacing !== false && Math.abs(tx) > 1e-4) {
      this.facing = tx >= 0 ? 1 : -1;
    }

    const walkPhase = totalLength < 1e-6 ? phaseOffset : phaseOffset + s / strideLength;
    this.walkCycle(walkPhase);

    this.pose.torsoTilt += clamp(-ty * slopeLean, -0.35, 0.35);

    this.x = normZero(sample.x + offsetX);
    const pts = this._solveJoints();

    if (hasFootContactOffsetY) {
      this.y = normZero(sample.y + footContactOffsetY + offsetY);
    } else if (safeOpts.alignFeetToCurve !== false) {
      const lowestFootLocalY = Math.max(pts.footL.y, pts.footR.y);
      const sy = Number.isFinite(this.scaleY) ? this.scaleY : 1;
      this.y = normZero(sample.y - lowestFootLocalY * sy + offsetY);
    } else {
      this.y = normZero(sample.y + offsetY);
    }

    this._syncJointNodes(this._solveJoints());

    return {
      x: this.x,
      y: this.y,
      tangentAngle: normZero(tangentAngle),
      walkPhase: normZero(walkPhase),
      arcLength: normZero(s),
      totalLength: normZero(totalLength),
    };
  }

  /**
   * Schedule walkAlongCurve onto a Timeline with deterministic half-stride footstep ticks.
   */
  walkAlong(timeline, pathOrPoints, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('StickCharacterRig.walkAlong requires a Timeline instance');
    }
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.walkAlong opts must be a plain object');
    }
    const safeOpts = opts ?? {};
    const easeName = safeOpts.ease ?? 'linear';
    resolveEasing(easeName);

    const sampler = buildCurveSampler(pathOrPoints);
    const strideLength = safeOpts.strideLength !== undefined
      ? safeOpts.strideLength
      : 2 * (this.thighLength + this.shinLength) * 0.52;
    assertPositiveFinite(strideLength, 'walkAlong strideLength');
    for (const key of ['phaseOffset', 'slopeLean', 'offsetX', 'offsetY', 'footContactOffsetY']) {
      if (safeOpts[key] !== undefined && (typeof safeOpts[key] !== 'number' || !Number.isFinite(safeOpts[key]))) {
        throw new RangeError(`walkAlong ${key} must be a finite number, got ${safeOpts[key]}`);
      }
    }

    timeline.registerTarget(this);
    this._activeTimeline = timeline;

    const startAt = safeOpts.at !== undefined ? Math.max(0, num(safeOpts.at, timeline.cursor)) : timeline.cursor;
    const duration = Math.max(0.05, num(safeOpts.duration, 1.5));

    timeline.action(
      (p) => {
        this.walkAlongCurve(pathOrPoints, p, safeOpts);
      },
      {
        target: this,
        at: startAt,
        duration,
        ease: easeName,
        persist: safeOpts.persist ?? true,
        advance: false,
        label: safeOpts.label || 'stick_walk_along',
      },
    );

    if (safeOpts.sfx !== false && sampler.totalLength > 1e-6) {
      const totalCycles = sampler.totalLength / strideLength;
      const cues = [];
      let stepPhase = 0.25;
      let idx = 0;
      while (stepPhase <= totalCycles + 1e-6) {
        const u = clamp(stepPhase / totalCycles, 0, 1);
        cues.push({
          preset: typeof safeOpts.sfx === 'string' ? safeOpts.sfx : 'tick',
          time: startAt + u * duration,
          volume: 0.42,
          pitch: 0.94 + (idx % 2) * 0.1,
          label: `walk_step_${idx}`,
        });
        stepPhase += 0.5;
        idx++;
      }
      if (cues.length > 0) {
        this.attachSfxCues(timeline, cues);
      }
    }

    if (safeOpts.advance !== false && safeOpts.at === undefined) {
      timeline.cursor = Math.max(timeline.cursor, startAt + duration);
    }

    return timeline;
  }

  /**
   * Alan Becker 3-phase acting macro: Anticipation -> Strike (with optional SwingSmear & hitStop) -> Overshoot & Follow-Through.
   */
  anticipateAndStrike(timeline, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function' || typeof timeline.to !== 'function') {
      throw new TypeError('StickCharacterRig.anticipateAndStrike requires a Timeline instance');
    }
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.anticipateAndStrike opts must be a plain object');
    }
    const safeOpts = opts ?? {};
    const easeName = safeOpts.ease ?? 'power2.out';
    resolveEasing(easeName);

    const anticipationDuration = safeOpts.anticipationDuration !== undefined
      ? assertNonNegativeFinite(safeOpts.anticipationDuration, 'anticipateAndStrike anticipationDuration')
      : 0.14;
    const strikeDuration = safeOpts.strikeDuration !== undefined
      ? assertPositiveFinite(safeOpts.strikeDuration, 'anticipateAndStrike strikeDuration')
      : 0.18;
    const settleDuration = safeOpts.settleDuration !== undefined
      ? assertNonNegativeFinite(safeOpts.settleDuration, 'anticipateAndStrike settleDuration')
      : 0.24;

    const anticipationPoseObj = normalizePoseInput(safeOpts.anticipationPose ?? 'brace', STICK_POSES.idle);
    const strikePoseObj = normalizePoseInput(safeOpts.strikePose ?? 'point', STICK_POSES.idle);
    const restPoseObj = normalizePoseInput(safeOpts.restPose ?? 'idle', STICK_POSES.idle);
    const strikeIk = safeOpts.strikeIkTargets ? normalizeIkTargets(safeOpts.strikeIkTargets) : null;
    const overshootAmp = num(safeOpts.overshootAmp, 0.18);
    const hitStopFrames = safeOpts.hitStopFrames !== undefined
      ? Math.max(0, Math.round(num(safeOpts.hitStopFrames, 0)))
      : 2;

    const startAt = safeOpts.at !== undefined ? Math.max(0, num(safeOpts.at, timeline.cursor)) : timeline.cursor;
    const tStrike = startAt + anticipationDuration;
    const tSettle = tStrike + strikeDuration;
    let smearNode = null;
    if (safeOpts.smearNode !== undefined && safeOpts.smearNode !== null) {
      if (typeof safeOpts.smearNode !== 'object' || Array.isArray(safeOpts.smearNode)) {
        throw new TypeError('StickCharacterRig.anticipateAndStrike opts.smearNode must be a Node/object or null');
      }
      smearNode = safeOpts.smearNode;
    }
    const initialSmearOpacity =
      smearNode && typeof smearNode.opacity === 'number' && Number.isFinite(smearNode.opacity)
        ? clamp(smearNode.opacity, 0, 1)
        : 0.55;

    timeline.registerTarget(this);
    this._activeTimeline = timeline;
    if (smearNode) timeline.registerTarget(smearNode);

    const interpPose = (poseA, poseB, u) => {
      const out = {};
      for (const k of STICK_POSE_BONE_KEYS) {
        out[k] = lerp(poseA[k], poseB[k], u);
      }
      return out;
    };

    // Phase 1: Anticipation
    if (anticipationDuration > 0) {
      const startBase = { ...this.pose };
      timeline.action(
        (p) => {
          this.pose = interpPose(startBase, anticipationPoseObj, p);
          this._syncJointNodes(this._solveJoints());
        },
        {
          target: this,
          at: startAt,
          duration: anticipationDuration,
          ease: 'power2.inOut',
          persist: false,
          advance: false,
          label: 'stick_anticipate',
        },
      );
      squashStretch(this, safeOpts.anticipationSquash ?? 0.84, {
        timeline,
        at: startAt,
        duration: anticipationDuration,
        anchor: 'bottom',
        ease: 'power2.inOut',
        returnToRest: true,
        persist: false,
        advance: false,
      });
      if (safeOpts.sfx !== false) {
        this.attachSfxCues(timeline, [{
          preset: 'tick',
          time: startAt,
          volume: 0.45,
          label: 'anticipate_brace',
        }]);
      }
    }

    // Phase 2: Strike
    timeline.action(
      (p) => {
        this.pose = interpPose(anticipationPoseObj, strikePoseObj, p);
        if (strikeIk) {
          this.ikTargets = normalizeIkTargets(strikeIk);
        }
        if (smearNode) {
          smearNode.visible = true;
          if ('opacity' in smearNode) smearNode.opacity = initialSmearOpacity;
          if ('drawProgress' in smearNode) smearNode.drawProgress = p;
        }
        this._syncJointNodes(this._solveJoints());
      },
      {
        target: this,
        meta: smearNode ? { targets: [this, smearNode] } : undefined,
        at: tStrike,
        duration: strikeDuration,
        ease: easeName,
        persist: true,
        advance: false,
        label: 'stick_strike',
      },
    );
    squashStretch(this, safeOpts.strikeStretch ?? 1.14, {
      timeline,
      at: tStrike,
      duration: strikeDuration,
      anchor: 'bottom',
      ease: 'power2.out',
      returnToRest: true,
      persist: false,
      advance: false,
    });

    if (safeOpts.sfx !== false) {
      this.attachSfxCues(timeline, [
        { preset: safeOpts.strikeSfx ?? 'whoosh', time: tStrike, volume: 0.68, label: 'strike_swing' },
        { preset: safeOpts.impactSfx ?? 'impact', time: tSettle, volume: 0.72, label: 'strike_impact' },
      ]);
    }

    if (hitStopFrames > 0) {
      hitStop(timeline, hitStopFrames, { at: tSettle });
    }

    // Phase 3: Overshoot & Follow-Through
    if (settleDuration > 0) {
      timeline.action(
        (u) => {
          let blend;
          if (u < 0.35) {
            const p = u / 0.35;
            blend = p * (2 - p);
          } else {
            const tail = (u - 0.35) / 0.65;
            const damped = overshootAmp * Math.exp(-4.5 * tail) * Math.sin(2 * Math.PI * 1.2 * tail) * (1 - u);
            blend = 1 + damped;
          }
          this.pose = interpPose(strikePoseObj, restPoseObj, blend);
          if (strikeIk && u >= 0.999) {
            this.ikTargets = { handL: null, handR: null, footL: null, footR: null };
          }
          if (smearNode) {
            if ('opacity' in smearNode) {
              smearNode.opacity = clamp((1 - u) * initialSmearOpacity, 0, 1);
            }
            if (u >= 0.999) smearNode.visible = false;
          }
          this._syncJointNodes(this._solveJoints());
        },
        {
          target: this,
          meta: smearNode ? { targets: [this, smearNode] } : undefined,
          at: tSettle,
          duration: settleDuration,
          ease: 'linear',
          persist: true,
          advance: false,
          label: 'stick_follow_through',
        },
      );
    } else if (smearNode) {
      timeline.action(
        (u) => {
          if (u >= 0.999) {
            smearNode.visible = false;
          }
        },
        {
          target: smearNode,
          at: tSettle,
          duration: 0.0001,
          ease: 'linear',
          persist: true,
          advance: false,
          label: 'stick_smear_hide',
        },
      );
    }

    if (safeOpts.advance !== false && safeOpts.at === undefined) {
      timeline.cursor = Math.max(timeline.cursor, tSettle + settleDuration);
    }

    return timeline;
  }

  enableSwingSmear(opts = {}) {
    if (opts !== undefined && (!opts || typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('StickCharacterRig.enableSwingSmear opts must be a plain object');
    }
    const safeOpts = opts ?? {};
    const limb = safeOpts.limb ?? 'handR';
    if (typeof limb !== 'string' || !Object.hasOwn(SWING_LIMB_MAP, limb)) {
      throw new RangeError(
        `Unknown StickCharacterRig swing smear limb "${limb}"; expected one of: ${Object.keys(SWING_LIMB_MAP).join(', ')}`,
      );
    }
    const lookbackFrames = safeOpts.lookbackFrames ?? 2;
    assertPositiveFinite(lookbackFrames, 'enableSwingSmear lookbackFrames');

    const color = safeOpts.color ?? PALETTE.inkPure;
    let opacity = 0.55;
    if (safeOpts.opacity !== undefined) {
      if (
        typeof safeOpts.opacity !== 'number'
        || !Number.isFinite(safeOpts.opacity)
        || safeOpts.opacity < 0
        || safeOpts.opacity > 1
      ) {
        throw new RangeError(
          `StickCharacterRig.enableSwingSmear opacity must be a finite number in [0, 1], got ${safeOpts.opacity}`,
        );
      }
      opacity = safeOpts.opacity;
    }
    let subArcs = 3;
    if (safeOpts.subArcs !== undefined) {
      if (typeof safeOpts.subArcs !== 'number' || !Number.isInteger(safeOpts.subArcs) || safeOpts.subArcs < 1) {
        throw new RangeError(
          `StickCharacterRig.enableSwingSmear subArcs must be an integer >= 1, got ${safeOpts.subArcs}`,
        );
      }
      subArcs = safeOpts.subArcs;
    }
    const smearTimeline = safeOpts.timeline ?? null;
    if (smearTimeline !== null && typeof smearTimeline.evaluateTime !== 'function') {
      throw new TypeError('StickCharacterRig.enableSwingSmear opts.timeline must be a Timeline instance');
    }
    this._swingSmearTimeline = smearTimeline;

    let autoThresholdRadPerSec = null;
    if (safeOpts.autoThresholdRadPerSec !== undefined && safeOpts.autoThresholdRadPerSec !== null) {
      if (typeof safeOpts.autoThresholdRadPerSec !== 'number' || !Number.isFinite(safeOpts.autoThresholdRadPerSec) || safeOpts.autoThresholdRadPerSec < 0) {
        throw new RangeError(
          `StickCharacterRig.enableSwingSmear autoThresholdRadPerSec must be null or finite >= 0, got ${safeOpts.autoThresholdRadPerSec}`,
        );
      }
      autoThresholdRadPerSec = normZero(safeOpts.autoThresholdRadPerSec);
    }

    this.swingSmearConfig = {
      enabled: safeOpts.enabled !== false,
      limb,
      color,
      opacity,
      lookbackFrames,
      subArcs,
      autoThresholdRadPerSec,
    };
    this.smearColor = this.swingSmearConfig.enabled ? color : null;
    return this;
  }

  getLimbAngularVelocity(limbName = 'handR', t = 0, fps = 60, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const lookbackFrames = safeOpts.lookbackFrames ?? this.swingSmearConfig?.lookbackFrames ?? 2;
    const timeline = safeOpts.timeline ?? this._swingSmearTimeline ?? this._activeTimeline ?? null;
    const arc = this.getLimbArcSample(limbName, t, fps, {
      ...safeOpts,
      lookbackFrames,
      timeline,
    });
    const dt = Math.max(1e-9, lookbackFrames / fps);
    const angularVelocity = Math.abs(arc.sweep) / dt;
    const threshold = safeOpts.thresholdRadPerSec ?? this.swingSmearConfig?.autoThresholdRadPerSec ?? null;
    const active = threshold == null ? Math.abs(arc.sweep) > 1e-3 : angularVelocity >= threshold;
    return {
      limb: limbName,
      angularVelocity: normZero(angularVelocity),
      sweep: arc.sweep,
      dt: normZero(dt),
      active,
    };
  }

  getLimbArcSample(limbName = 'handR', t = 0, fps = 60, opts = {}) {
    if (typeof limbName !== 'string' || !Object.hasOwn(SWING_LIMB_MAP, limbName)) {
      throw new RangeError(
        `Unknown StickCharacterRig limb "${limbName}"; expected one of: ${Object.keys(SWING_LIMB_MAP).join(', ')}`,
      );
    }
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError(`getLimbArcSample t must be finite, got ${t}`);
    }
    assertPositiveFinite(fps, 'getLimbArcSample fps');

    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const lookbackFrames = safeOpts.lookbackFrames !== undefined
      ? assertPositiveFinite(safeOpts.lookbackFrames, 'getLimbArcSample lookbackFrames')
      : 2;
    const dt = lookbackFrames / fps;
    const mapEntry = SWING_LIMB_MAP[limbName];
    const pivotSocket = safeOpts.pivotSocket ?? mapEntry.pivot;
    if (!STICK_PROP_SOCKETS_SET.has(pivotSocket)) {
      throw new RangeError(`Unknown StickCharacterRig pivotSocket "${pivotSocket}"`);
    }
    const space = safeOpts.space === 'local' ? 'local' : 'world';

    const readPair = () => {
      const pts = this._solveJoints();
      const pivotLocal = this._getSocketLocalTransform(pivotSocket, pts);
      const tipLocal = pts[mapEntry.tip];
      const midLocal = mapEntry.mid === 'neck'
        ? {
            x: 0.5 * (pts.torso.x + pts.head.x),
            y: 0.5 * (pts.torso.y + pts.head.y),
          }
        : pts[mapEntry.mid];

      if (space === 'local') {
        return {
          pivot: { x: pivotLocal.x, y: pivotLocal.y },
          mid: { x: midLocal.x, y: midLocal.y },
          tip: { x: tipLocal.x, y: tipLocal.y },
        };
      }
      const m = this.getWorldMatrix();
      return {
        pivot: transformPoint(m, pivotLocal.x, pivotLocal.y),
        mid: transformPoint(m, midLocal.x, midLocal.y),
        tip: transformPoint(m, tipLocal.x, tipLocal.y),
      };
    };

    let prevPair;
    let currPair;
    const tl = safeOpts.timeline ?? null;
    if (tl && typeof tl.evaluateTime === 'function') {
      const prevTlTime = tl._lastEvaluatedTime;
      const hadPrevEval = typeof prevTlTime === 'number' && Number.isFinite(prevTlTime);
      let liveSnapshots = null;
      if (hadPrevEval) {
        const rigsToPreserve = new Set([this]);
        const collectRigTargets = (node, seen = new WeakSet()) => {
          if (!node || typeof node !== 'object' || seen.has(node)) return;
          seen.add(node);
          if (typeof node.setIkTarget === 'function') {
            rigsToPreserve.add(node);
          }
          if (Array.isArray(node.children)) {
            for (const child of node.children) collectRigTargets(child, seen);
          }
        };
        if (tl._targets instanceof Set || Array.isArray(tl._targets)) {
          for (const target of tl._targets) {
            if (target && typeof target === 'object' && typeof target.setIkTarget === 'function') {
              rigsToPreserve.add(target);
            }
          }
        }
        if (tl._rootNodes instanceof Set || Array.isArray(tl._rootNodes)) {
          for (const rootNode of tl._rootNodes) collectRigTargets(rootNode);
        } else if (tl._rootNode) {
          collectRigTargets(tl._rootNode);
        }
        liveSnapshots = [];
        for (const rig of rigsToPreserve) {
          liveSnapshots.push({
            rig,
            x: rig.x,
            y: rig.y,
            scaleX: rig.scaleX,
            scaleY: rig.scaleY,
            rotation: rig.rotation,
            facing: rig.facing,
            pose: { ...rig.pose },
            poseLayers: Array.isArray(rig.poseLayers)
              ? rig.poseLayers.map((l) => (l && typeof l === 'object' ? { ...l, pose: l.pose ? { ...l.pose } : l.pose } : l))
              : rig.poseLayers,
            ikTargets: normalizeIkTargets(rig.ikTargets),
            ikBendOverrides: rig.ikBendOverrides ? { ...rig.ikBendOverrides } : null,
            footLock: rig.footLock
              ? {
                  left: Array.isArray(rig.footLock.left) ? rig.footLock.left.map((w) => (Array.isArray(w) ? [...w] : { ...w })) : [],
                  right: Array.isArray(rig.footLock.right) ? rig.footLock.right.map((w) => (Array.isArray(w) ? [...w] : { ...w })) : [],
                  ...(typeof rig.footLock.sampleAt === 'function' ? { sampleAt: rig.footLock.sampleAt } : {}),
                }
              : null,
            headLookConfig: rig.headLookConfig
              ? {
                  ...rig.headLookConfig,
                  ...(rig.headLookConfig.point ? { point: { ...rig.headLookConfig.point } } : {}),
                  ...(rig.headLookConfig.fallbackPoint ? { fallbackPoint: { ...rig.headLookConfig.fallbackPoint } } : {}),
                }
              : null,
            expression: rig.expression,
            expressionColor: rig.expressionColor,
            showExpression: rig.showExpression,
            characterFps: rig.characterFps,
            fpsStep: rig.fpsStep,
            walkPhase: rig.walkPhase,
            groundY: rig.groundY,
            groundSpace: rig.groundSpace,
            eyeLookOffset: rig.eyeLookOffset ? { ...rig.eyeLookOffset } : null,
            swingSmearConfig: rig.swingSmearConfig ? { ...rig.swingSmearConfig } : null,
            smearColor: rig.smearColor,
            evalTime: rig._evalTime,
          });
        }
      }
      try {
        tl.evaluateTime(t - dt);
        prevPair = readPair();
        tl.evaluateTime(t);
        currPair = readPair();
      } finally {
        if (hadPrevEval) {
          if (Math.abs(prevTlTime - t) > 1e-9) {
            tl.evaluateTime(prevTlTime);
          }
          if (liveSnapshots) {
            for (const snap of liveSnapshots) {
              const r = snap.rig;
              r.x = snap.x;
              r.y = snap.y;
              r.scaleX = snap.scaleX;
              r.scaleY = snap.scaleY;
              r.rotation = snap.rotation;
              r.facing = snap.facing;
              r.pose = snap.pose;
              r.poseLayers = snap.poseLayers;
              r.ikTargets = snap.ikTargets;
              if (snap.ikBendOverrides) r.ikBendOverrides = snap.ikBendOverrides;
              r.footLock = snap.footLock;
              r.headLookConfig = snap.headLookConfig;
              r.expression = snap.expression;
              r.expressionColor = snap.expressionColor;
              r.showExpression = snap.showExpression;
              r.characterFps = snap.characterFps;
              r.fpsStep = snap.fpsStep;
              r.walkPhase = snap.walkPhase;
              r.groundY = snap.groundY;
              r.groundSpace = snap.groundSpace;
              r.eyeLookOffset = snap.eyeLookOffset;
              r.swingSmearConfig = snap.swingSmearConfig;
              r.smearColor = snap.smearColor;
              r._evalTime = snap.evalTime;
              if (r._joints) {
                r._syncJointNodes(r._solveJoints());
              }
            }
          }
        } else {
          if (typeof tl.reset === 'function') {
            tl.reset();
          } else if (typeof tl._resetAllTargets === 'function') {
            tl._resetAllTargets();
          }
          tl._lastEvaluatedTime = undefined;
        }
      }
    } else {
      currPair = readPair();
      prevPair = currPair;
    }

    const dxPrev = prevPair.tip.x - prevPair.pivot.x;
    const dyPrev = prevPair.tip.y - prevPair.pivot.y;
    const dxCurr = currPair.tip.x - currPair.pivot.x;
    const dyCurr = currPair.tip.y - currPair.pivot.y;

    const rPrev = Math.hypot(dxPrev, dyPrev);
    const rCurr = Math.hypot(dxCurr, dyCurr);
    const radiusOuter = Math.max(1e-3, Math.max(rPrev, rCurr));
    const radiusInner = Math.max(0, Math.min(
      Math.hypot(currPair.mid.x - currPair.pivot.x, currPair.mid.y - currPair.pivot.y) * 0.65,
      radiusOuter * 0.65,
    ));

    const startAngle = rPrev > 1e-9 ? Math.atan2(dyPrev, dxPrev) : 0;
    const rawEndAngle = rCurr > 1e-9 ? Math.atan2(dyCurr, dxCurr) : startAngle;
    const delta = Math.atan2(Math.sin(rawEndAngle - startAngle), Math.cos(rawEndAngle - startAngle));
    const endAngle = startAngle + delta;

    return {
      limb: limbName,
      pivotSocket,
      center: { x: normZero(currPair.pivot.x), y: normZero(currPair.pivot.y) },
      radiusInner: normZero(radiusInner),
      radiusOuter: normZero(radiusOuter),
      startAngle: normZero(startAngle),
      endAngle: normZero(endAngle),
      sweep: normZero(delta),
      p0Start: { x: normZero(prevPair.mid.x), y: normZero(prevPair.mid.y) },
      p0End: { x: normZero(currPair.mid.x), y: normZero(currPair.mid.y) },
      p1Start: { x: normZero(prevPair.tip.x), y: normZero(prevPair.tip.y) },
      p1End: { x: normZero(currPair.tip.x), y: normZero(currPair.tip.y) },
    };
  }

  getNeckAnchorWorld(frame = null) {
    const st = this.getSocketWorldTransform('neck', frame);
    return {
      x: st.x,
      y: st.y,
      angle: st.angle,
      rotation: st.rotation,
      facing: st.facing,
    };
  }

  getShoulderAnchorWorld(side = 'back', frame = null) {
    if (typeof side !== 'string' || !SHOULDER_SIDES.has(side)) {
      throw new RangeError(
        `Unknown getShoulderAnchorWorld side "${side}"; expected 'L', 'R', 'back', or 'front'`,
      );
    }
    let socket;
    if (side === 'L') socket = 'shoulderL';
    else if (side === 'R') socket = 'shoulderR';
    else if (side === 'back') socket = this.facing >= 0 ? 'shoulderL' : 'shoulderR';
    else socket = this.facing >= 0 ? 'shoulderR' : 'shoulderL';

    const st = this.getSocketWorldTransform(socket, frame);
    return {
      x: st.x,
      y: st.y,
      angle: st.angle,
      rotation: st.rotation,
      facing: st.facing,
    };
  }

  getAuditSubBounds(frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const safeFrame = Number.isFinite(frame) ? frame : 0;
    const effFps = Number.isFinite(this._stage?.fps) && this._stage.fps > 0
      ? this._stage.fps
      : (Number.isFinite(this._activeTimeline?.fps) && this._activeTimeline.fps > 0
        ? this._activeTimeline.fps
        : LAYOUT.fps);
    const effFpsStep = typeof this.getEffectiveFpsStep === 'function'
      ? this.getEffectiveFpsStep()
      : (this.fpsStep ?? this.characterFps);
    const effFpsPhase = typeof this.getEffectiveFpsPhase === 'function'
      ? this.getEffectiveFpsPhase()
      : (this.fpsPhase ?? 0);
    const t = quantizeTime(safeFrame / effFps, effFps, effFpsStep, effFpsPhase);
    const pts = this._solveJoints();
    const m = this.getWorldMatrix();
    const pad = Math.max(0, this.strokeWidth * 0.5);

    const mapLocalBox = (minX, minY, maxX, maxY) => {
      const p1 = transformPoint(m, minX, minY);
      const p2 = transformPoint(m, maxX, minY);
      const p3 = transformPoint(m, maxX, maxY);
      const p4 = transformPoint(m, minX, maxY);
      const x0 = Math.min(p1.x, p2.x, p3.x, p4.x);
      const y0 = Math.min(p1.y, p2.y, p3.y, p4.y);
      const x1 = Math.max(p1.x, p2.x, p3.x, p4.x);
      const y1 = Math.max(p1.y, p2.y, p3.y, p4.y);
      return {
        x: normZero(x0),
        y: normZero(y0),
        width: normZero(Math.max(0, x1 - x0)),
        height: normZero(Math.max(0, y1 - y0)),
      };
    };

    const hr = this.headRadius + pad;
    const headBox = mapLocalBox(pts.head.x - hr, pts.head.y - hr, pts.head.x + hr, pts.head.y + hr);

    let bMinX = Infinity;
    let bMinY = Infinity;
    let bMaxX = -Infinity;
    let bMaxY = -Infinity;
    for (const name of JOINT_NAMES) {
      if (name === 'head') continue;
      const p = pts[name];
      if (p.x - pad < bMinX) bMinX = p.x - pad;
      if (p.y - pad < bMinY) bMinY = p.y - pad;
      if (p.x + pad > bMaxX) bMaxX = p.x + pad;
      if (p.y + pad > bMaxY) bMaxY = p.y + pad;
    }
    const bodyBox = mapLocalBox(bMinX, bMinY, bMaxX, bMaxY);

    const out = [
      { id: `${this.id}_head`, kind: 'character-head', allowOverlap: true, ...headBox },
      { id: `${this.id}_body`, kind: 'character-body', allowOverlap: true, ...bodyBox },
    ];

    const cfg = this.swingSmearConfig;
    const smearTl = this._swingSmearTimeline ?? this._activeTimeline ?? null;
    if (cfg?.enabled && cfg.opacity > 0 && smearTl && !this._inSwingSmearSample) {
      this._inSwingSmearSample = true;
      try {
        const arc = this.getLimbArcSample(cfg.limb, t, effFps, {
          lookbackFrames: cfg.lookbackFrames,
          space: 'local',
          timeline: smearTl,
        });
        const dt = Math.max(1e-9, cfg.lookbackFrames / effFps);
        const angVel = Math.abs(arc.sweep) / dt;
        const thresholdOk = cfg.autoThresholdRadPerSec == null || angVel >= cfg.autoThresholdRadPerSec;
        if (thresholdOk && Math.abs(arc.sweep) > 1e-3 && arc.radiusOuter > 1e-3) {
          const rOut = arc.radiusOuter;
          const smearBox = mapLocalBox(
            arc.center.x - rOut,
            arc.center.y - rOut,
            arc.center.x + rOut,
            arc.center.y + rOut,
          );
          out.push({ id: `${this.id}_smear`, kind: 'smear-wedge', allowOverlap: true, ...smearBox });
        }
      } finally {
        this._inSwingSmearSample = false;
      }
    }

    return out;
  }

  _drawExpression(ctx, headCenter, headAngle, f, effPose) {
    const r = this.headRadius;
    if (!Number.isFinite(r) || r <= 1) return;

    const expr = this.expression || 'neutral';
    const isLightFill = typeof this.headFill === 'string'
      && (this.headFill.toLowerCase() === '#ffffff' || this.headFill.toLowerCase() === '#f5f5f7');
    const ink = this.expressionColor || (isLightFill ? PALETTE.bg : this.stroke);
    const lw = Math.max(1.2, Math.min(this.strokeWidth * 0.65, r * 0.13));

    let lookShiftX = 0;
    let lookShiftY = 0;
    if (this.headLookConfig) {
      const spineAngle = -Math.PI * 0.5 + f * num(effPose.torsoTilt, 0);
      const relTilt = Math.atan2(Math.sin(headAngle - spineAngle), Math.cos(headAngle - spineAngle));
      lookShiftX += clamp(relTilt * 0.35, -0.22, 0.22) * r;
    }
    const eyeOx = clamp(num(this.eyeLookOffset?.x, 0), -1, 1);
    const eyeOy = clamp(num(this.eyeLookOffset?.y, 0), -1, 1);
    lookShiftX += eyeOx * r * 0.24;
    lookShiftY += eyeOy * r * 0.20;

    const baseFacingShiftX = f * r * 0.14;
    let gx = baseFacingShiftX + lookShiftX;
    let gy = lookShiftY;
    const gMag = Math.hypot(gx, gy);
    const maxG = r * 0.26;
    if (gMag > maxG && gMag > 1e-6) {
      gx = (gx / gMag) * maxG;
      gy = (gy / gMag) * maxG;
    }

    const eyeSpan = r * 0.30;
    const eyeY = -r * 0.08 + gy;
    const lx = gx - eyeSpan;
    const rx = gx + eyeSpan;
    const eyeR = Math.max(1.2, r * 0.095);
    const mouthY = r * 0.30 + gy * 0.45;

    ctx.save();
    ctx.translate(headCenter.x, headCenter.y);
    ctx.rotate(headAngle + Math.PI * 0.5);
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawDot = (cx, cy, rad) => {
      ctx.beginPath();
      drawCircleFallback(ctx, cx, cy, rad);
      ctx.fill();
    };

    const drawArcStroke = (x0, y0, cx, cy, x1, y1) => {
      const c1x = x0 + (2 / 3) * (cx - x0);
      const c1y = y0 + (2 / 3) * (cy - y0);
      const c2x = x1 + (2 / 3) * (cx - x1);
      const c2y = y1 + (2 / 3) * (cy - y1);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1);
      ctx.stroke();
    };

    if (expr === 'neutral') {
      drawDot(lx, eyeY, eyeR);
      drawDot(rx, eyeY, eyeR);
      ctx.beginPath();
      ctx.moveTo(gx - r * 0.18, mouthY);
      ctx.lineTo(gx + r * 0.18, mouthY);
      ctx.stroke();
    } else if (expr === 'curious') {
      drawDot(lx, eyeY, eyeR * 0.9);
      drawDot(rx, eyeY - r * 0.02, eyeR * 1.25);
      // Raised eyebrow on right eye
      drawArcStroke(rx - r * 0.14, eyeY - r * 0.24, rx, eyeY - r * 0.36, rx + r * 0.14, eyeY - r * 0.22);
      ctx.beginPath();
      ctx.moveTo(lx - r * 0.12, eyeY - r * 0.20);
      ctx.lineTo(lx + r * 0.12, eyeY - r * 0.20);
      ctx.stroke();
      // Small open 'o' mouth
      ctx.beginPath();
      drawCircleFallback(ctx, gx + f * r * 0.06, mouthY + r * 0.02, Math.max(1.5, r * 0.09));
      ctx.stroke();
    } else if (expr === 'focused') {
      // Narrowed horizontal slit eyes + V-shaped determined brows
      ctx.beginPath();
      ctx.moveTo(lx - r * 0.12, eyeY);
      ctx.lineTo(lx + r * 0.10, eyeY);
      ctx.moveTo(rx - r * 0.10, eyeY);
      ctx.lineTo(rx + r * 0.12, eyeY);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(lx - r * 0.16, eyeY - r * 0.22);
      ctx.lineTo(lx + r * 0.12, eyeY - r * 0.12);
      ctx.moveTo(rx + r * 0.16, eyeY - r * 0.22);
      ctx.lineTo(rx - r * 0.12, eyeY - r * 0.12);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(gx - r * 0.20, mouthY + r * 0.02);
      ctx.lineTo(gx + r * 0.20, mouthY + r * 0.02);
      ctx.stroke();
    } else if (expr === 'excited') {
      // Happy ^ ^ arched eyes + wide upward smile
      drawArcStroke(lx - r * 0.13, eyeY + r * 0.04, lx, eyeY - r * 0.16, lx + r * 0.13, eyeY + r * 0.04);
      drawArcStroke(rx - r * 0.13, eyeY + r * 0.04, rx, eyeY - r * 0.16, rx + r * 0.13, eyeY + r * 0.04);
      drawArcStroke(gx - r * 0.28, mouthY - r * 0.04, gx, mouthY + r * 0.28, gx + r * 0.28, mouthY - r * 0.04);
    } else if (expr === 'shocked') {
      // Wide circular rings + pinpoint pupils + high brows + 'O' mouth
      const bigEyeR = r * 0.16;
      ctx.beginPath();
      drawCircleFallback(ctx, lx, eyeY - r * 0.02, bigEyeR);
      ctx.stroke();
      ctx.beginPath();
      drawCircleFallback(ctx, rx, eyeY - r * 0.02, bigEyeR);
      ctx.stroke();
      drawDot(lx, eyeY - r * 0.02, eyeR * 0.45);
      drawDot(rx, eyeY - r * 0.02, eyeR * 0.45);
      drawArcStroke(lx - r * 0.13, eyeY - r * 0.28, lx, eyeY - r * 0.38, lx + r * 0.13, eyeY - r * 0.28);
      drawArcStroke(rx - r * 0.13, eyeY - r * 0.28, rx, eyeY - r * 0.38, rx + r * 0.13, eyeY - r * 0.28);
      ctx.beginPath();
      drawCircleFallback(ctx, gx, mouthY + r * 0.06, Math.max(1.8, r * 0.15));
      ctx.stroke();
    } else if (expr === 'proud') {
      // Confident half-closed relaxed eyes + asymmetric smirk
      drawArcStroke(lx - r * 0.12, eyeY - r * 0.02, lx, eyeY + r * 0.08, lx + r * 0.12, eyeY - r * 0.02);
      drawArcStroke(rx - r * 0.12, eyeY - r * 0.02, rx, eyeY + r * 0.08, rx + r * 0.12, eyeY - r * 0.02);
      ctx.beginPath();
      ctx.moveTo(lx - r * 0.12, eyeY - r * 0.18);
      ctx.lineTo(lx + r * 0.12, eyeY - r * 0.22);
      ctx.moveTo(rx - r * 0.12, eyeY - r * 0.22);
      ctx.lineTo(rx + r * 0.12, eyeY - r * 0.18);
      ctx.stroke();
      drawArcStroke(gx - r * 0.20, mouthY + r * 0.02, gx + f * r * 0.08, mouthY + r * 0.16, gx + r * 0.24, mouthY - r * 0.06);
    } else if (expr === 'thinking') {
      // Upward-glancing eyes + asymmetric thinking brow + offset wavy/short mouth
      drawDot(lx + f * r * 0.04, eyeY - r * 0.06, eyeR * 0.95);
      drawDot(rx + f * r * 0.04, eyeY - r * 0.06, eyeR * 0.95);
      ctx.beginPath();
      ctx.moveTo(lx - r * 0.14, eyeY - r * 0.22);
      ctx.lineTo(lx + r * 0.12, eyeY - r * 0.26);
      ctx.stroke();
      drawArcStroke(rx - r * 0.14, eyeY - r * 0.22, rx, eyeY - r * 0.34, rx + r * 0.14, eyeY - r * 0.22);
      ctx.beginPath();
      ctx.moveTo(gx - r * 0.14, mouthY + r * 0.04);
      ctx.lineTo(gx + r * 0.16, mouthY - r * 0.02);
      ctx.stroke();
    }

    ctx.restore();
  }

  draw(ctx, t = 0, stage = null) {
    if (!ctx) return;
    const rawT = typeof t === 'number' && Number.isFinite(t) ? t : 0;
    const effFps = stage?.fps ?? this._stage?.fps ?? this._activeTimeline?.fps ?? LAYOUT.fps ?? 60;
    const effFpsStep = typeof this.getEffectiveFpsStep === 'function'
      ? this.getEffectiveFpsStep()
      : (this.fpsStep ?? this.characterFps);
    const effFpsPhase = typeof this.getEffectiveFpsPhase === 'function'
      ? this.getEffectiveFpsPhase()
      : (this.fpsPhase ?? 0);
    const effT = quantizeTime(rawT, effFps, effFpsStep, effFpsPhase);
    if ((this.footLock || this.groundY != null) && Math.abs(effT - this._evalTime) > 1e-9) {
      this._evalTime = effT;
    }
    const pts = this._solveJoints();
    this._syncJointNodes(pts);

    const cfg = this.swingSmearConfig;
    const frameIdx = Math.round(effT * effFps);
    if (this._limbTrajectoryHistory) {
      this._limbTrajectoryHistory.set(frameIdx, cloneJointPts(pts));
    }

    let smearArc = null;
    if (cfg?.enabled && cfg.opacity > 0 && !this._inSwingSmearSample) {
      const smearTl = this._swingSmearTimeline ?? this._activeTimeline ?? stage?._activeTimeline ?? null;
      if (smearTl && typeof smearTl.evaluateTime === 'function') {
        this._inSwingSmearSample = true;
        try {
          smearArc = this.getLimbArcSample(cfg.limb, effT, effFps, {
            lookbackFrames: cfg.lookbackFrames,
            space: 'local',
            timeline: smearTl,
          });
        } finally {
          this._inSwingSmearSample = false;
        }
      } else {
        const lookbackStep = Math.max(1, Math.round(cfg.lookbackFrames));
        const prevPts = this._limbTrajectoryHistory?.get(frameIdx - lookbackStep) ?? this._prevJointPts;
        if (prevPts) {
          const mapEntry = SWING_LIMB_MAP[cfg.limb];
          const prevPivot = this._getSocketLocalTransform(mapEntry.pivot, prevPts);
          const currPivot = this._getSocketLocalTransform(mapEntry.pivot, pts);
          const prevTip = prevPts[mapEntry.tip];
          const currTip = pts[mapEntry.tip];
          const prevMid = mapEntry.mid === 'neck'
            ? { x: 0.5 * (prevPts.torso.x + prevPts.head.x), y: 0.5 * (prevPts.torso.y + prevPts.head.y) }
            : prevPts[mapEntry.mid];
          const currMid = mapEntry.mid === 'neck'
            ? { x: 0.5 * (pts.torso.x + pts.head.x), y: 0.5 * (pts.torso.y + pts.head.y) }
            : pts[mapEntry.mid];

          const dxPrev = prevTip.x - prevPivot.x;
          const dyPrev = prevTip.y - prevPivot.y;
          const dxCurr = currTip.x - currPivot.x;
          const dyCurr = currTip.y - currPivot.y;
          const rPrev = Math.hypot(dxPrev, dyPrev);
          const rCurr = Math.hypot(dxCurr, dyCurr);
          const radiusOuter = Math.max(1e-3, Math.max(rPrev, rCurr));
          const radiusInner = Math.max(
            0,
            Math.min(
              Math.hypot(currMid.x - currPivot.x, currMid.y - currPivot.y) * 0.65,
              radiusOuter * 0.65,
            ),
          );
          const startAngle = rPrev > 1e-9 ? Math.atan2(dyPrev, dxPrev) : 0;
          const rawEndAngle = rCurr > 1e-9 ? Math.atan2(dyCurr, dxCurr) : startAngle;
          const sweep = Math.atan2(Math.sin(rawEndAngle - startAngle), Math.cos(rawEndAngle - startAngle));
          smearArc = {
            center: { x: currPivot.x, y: currPivot.y },
            radiusInner,
            radiusOuter,
            startAngle,
            endAngle: startAngle + sweep,
            sweep,
          };
        }
      }

      if (smearArc && cfg.autoThresholdRadPerSec != null) {
        const dtSmear = Math.max(1e-9, cfg.lookbackFrames / effFps);
        const angVel = Math.abs(smearArc.sweep) / dtSmear;
        if (angVel < cfg.autoThresholdRadPerSec) {
          smearArc = null;
        }
      }
    }

    const f = this.facing >= 0 ? 1 : -1;
    const dxH = pts.head.x - pts.torso.x;
    const dyH = pts.head.y - pts.torso.y;
    const hLen = Math.hypot(dxH, dyH);
    const neckEnd = hLen > this.headRadius + 1e-6
      ? {
          x: pts.head.x - (dxH / hLen) * this.headRadius,
          y: pts.head.y - (dyH / hLen) * this.headRadius,
        }
      : pts.torso;

    ctx.save();

    if (smearArc && Math.abs(smearArc.sweep) > 1e-3 && smearArc.radiusOuter > 1e-3) {
      const { center, radiusInner, radiusOuter, startAngle, endAngle } = smearArc;
      const steps = 12;
      const baseAlpha = ctx.globalAlpha ?? 1;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = lerp(startAngle, endAngle, i / steps);
        const px = center.x + radiusOuter * Math.cos(a);
        const py = center.y + radiusOuter * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = steps; i >= 0; i--) {
        const a = lerp(startAngle, endAngle, i / steps);
        const px = center.x + radiusInner * Math.cos(a);
        const py = center.y + radiusInner * Math.sin(a);
        ctx.lineTo(px, py);
      }
      if (typeof ctx.closePath === 'function') ctx.closePath();
      ctx.globalAlpha = baseAlpha * cfg.opacity * 0.28;
      ctx.fillStyle = cfg.color;
      ctx.fill();

      const span = Math.max(1, radiusOuter - radiusInner);
      for (let k = 1; k <= cfg.subArcs; k++) {
        const frac = k / (cfg.subArcs + 1);
        const rk = lerp(radiusInner, radiusOuter, frac);
        const arcStart = lerp(startAngle, endAngle, 0.15 + 0.15 * (1 - frac));
        ctx.globalAlpha = baseAlpha * cfg.opacity * (0.45 + 0.40 * frac);
        ctx.strokeStyle = cfg.color;
        ctx.lineWidth = Math.max(1, span * 0.045 * (0.7 + 0.5 * frac));
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const a = lerp(arcStart, endAngle, s / steps);
          const px = center.x + rk * Math.cos(a);
          const py = center.y + rk * Math.sin(a);
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.strokeStyle = this.stroke;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const strokePolyline = (points) => {
      if (points.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.stroke();
    };

    // Back limbs, spine, front limbs
    strokePolyline([pts.hipL, pts.kneeL, pts.footL]);
    strokePolyline([pts.shoulderL, pts.elbowL, pts.handL]);
    strokePolyline([pts.pelvis, pts.torso, neckEnd]);
    strokePolyline([pts.hipR, pts.kneeR, pts.footR]);
    strokePolyline([pts.shoulderR, pts.elbowR, pts.handR]);

    // Head circle
    ctx.beginPath();
    drawCircleFallback(ctx, pts.head.x, pts.head.y, this.headRadius);
    if (this.headFill && this.headFill !== 'none' && this.headFill !== 'transparent') {
      ctx.fillStyle = this.headFill;
      ctx.fill();
    }
    if (this.stroke && this.strokeWidth > 0) {
      ctx.stroke();
    }

    // Minimal Obsidian facial expression grammar (strictly inside head circle)
    if (this.showExpression) {
      const headAngle = hLen > 1e-6 ? Math.atan2(dyH, dxH) : (-Math.PI * 0.5);
      this._drawExpression(ctx, pts.head, headAngle, f, this.evaluatePose(this.pose));
    }

    // Optional single surgical accent headband
    if (this.showAccentBand) {
      const bandColor = this.accentColor || this._accentColor || PALETTE.accentAmber;
      const spineAngle = Math.atan2(dyH, dxH);
      const perpAngle = spineAngle + Math.PI * 0.5;
      const bandCenter = {
        x: pts.head.x + Math.cos(spineAngle) * (this.headRadius * 0.25),
        y: pts.head.y + Math.sin(spineAngle) * (this.headRadius * 0.25),
      };
      const halfSpan = this.headRadius * 0.92;
      ctx.save();
      ctx.strokeStyle = bandColor;
      ctx.lineWidth = Math.max(2, this.strokeWidth * 0.85);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(
        bandCenter.x - Math.cos(perpAngle) * halfSpan,
        bandCenter.y - Math.sin(perpAngle) * halfSpan,
      );
      ctx.lineTo(
        bandCenter.x + Math.cos(perpAngle) * halfSpan,
        bandCenter.y + Math.sin(perpAngle) * halfSpan,
      );
      // Trailing ribbon tail opposite facing direction
      const tailOriginX = bandCenter.x - f * this.headRadius * 0.88;
      const tailOriginY = bandCenter.y;
      ctx.moveTo(tailOriginX, tailOriginY);
      ctx.lineTo(tailOriginX - f * this.headRadius * 0.65, tailOriginY + this.headRadius * 0.22);
      ctx.stroke();
      ctx.restore();
    }

    // Optional joint dots
    if (this.jointRadius > 0) {
      ctx.fillStyle = this.stroke;
      for (const name of ['pelvis', 'torso', 'elbowL', 'handL', 'elbowR', 'handR', 'kneeL', 'footL', 'kneeR', 'footR']) {
        const p = pts[name];
        ctx.beginPath();
        drawCircleFallback(ctx, p.x, p.y, this.jointRadius);
        ctx.fill();
      }
    }

    ctx.restore();
  }
}

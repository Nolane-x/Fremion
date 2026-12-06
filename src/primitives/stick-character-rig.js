/**
 * StickCharacterRig — Minimal Alan Becker-Inspired 2D FK/IK Joint Rig
 * - Pure 2D hierarchical Node tree (15 joints: pelvis -> torso/hips -> head/arms/legs)
 * - Clamped analytical 2-bone law-of-cosines IK (zero NaNs at coincident or over-extended targets)
 * - Snapshot-safe state (this._joints + prototype getter `joints`) for deterministic Timeline seeking
 * - Motion-FX & AudioEventGraph integration: walkCycle, jumpTo, pushNode, climbAxes, attachSfxCues
 * - Zero 3D/mesh rigging, deterministic integer-frame evaluation, zero unseeded randomness or platform-only imports
 */

import { Node, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { resolveFoleyPreset } from '../audio/foley.js';
import { squashStretch, arcMove, followThrough, hitStop } from './motion-fx.js';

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
        const v = Number(poseInput[k]);
        if (!Number.isFinite(v)) {
          throw new RangeError(`Pose angle "${k}" must be finite, got ${poseInput[k]}`);
        }
        out[k] = v;
      }
    }
    return out;
  }
  throw new TypeError('StickCharacterRig pose must be a preset name or plain pose object');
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
 */
export function solveTwoBoneIK(root, target, l1, l2, bendDir = 1, eps = 1e-4) {
  if (!root || typeof root !== 'object' || !Number.isFinite(root.x) || !Number.isFinite(root.y)) {
    throw new RangeError('solveTwoBoneIK requires finite root { x, y }');
  }
  if (!target || typeof target !== 'object' || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    throw new RangeError('solveTwoBoneIK requires finite target { x, y }');
  }
  assertPositiveFinite(l1, 'solveTwoBoneIK l1');
  assertPositiveFinite(l2, 'solveTwoBoneIK l2');
  assertNonNegativeFinite(eps, 'solveTwoBoneIK eps');
  if (!Number.isFinite(bendDir)) {
    throw new RangeError(`solveTwoBoneIK bendDir must be finite, got ${bendDir}`);
  }

  const s = bendDir >= 0 ? 1 : -1;
  const dx = target.x - root.x;
  const dy = target.y - root.y;
  const dRaw = Math.hypot(dx, dy);

  const effEps = Math.min(eps, Math.min(l1, l2) * 0.25);
  const dMin = Math.abs(l1 - l2) + effEps;
  const dMax = l1 + l2 - effEps;
  const d = dMin >= dMax ? 0.5 * (dMin + dMax) : clamp(dRaw, dMin, dMax);
  const phi = dRaw < 1e-9 ? Math.PI * 0.5 : Math.atan2(dy, dx);

  const cosAlpha = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const alpha = Math.acos(cosAlpha);
  const theta1 = phi + s * alpha;

  const mid = {
    x: root.x + l1 * Math.cos(theta1),
    y: root.y + l1 * Math.sin(theta1),
  };

  const cosGamma = clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1);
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

    this.pose = normalizePoseInput(opts.pose, STICK_POSES.idle);
    this.ikTargets = normalizeIkTargets(opts.ikTargets);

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
    this._syncJointNodes(this._solveJoints());
  }

  /**
   * Non-enumerable prototype getter exposing the 15 joint Nodes while remaining
   * immune to Node.captureInitialState() / deepClone() stripping.
   */
  get joints() {
    return this._joints;
  }

  resetToInitialState() {
    super.resetToInitialState();
    if (this._joints) {
      this._syncJointNodes(this._solveJoints());
    }
  }

  _solveJoints() {
    const scaleRatio = this.height / 180;
    const f = this.facing >= 0 ? 1 : -1;
    const phase = Number.isFinite(this.walkPhase) ? this.walkPhase : 0;
    const pelvisBobY = phase !== 0
      ? -Math.abs(Math.sin(2 * Math.PI * phase)) * (6 * scaleRatio)
      : 0;

    const pelvis = { x: 0, y: pelvisBobY };
    const spineAngle = -Math.PI * 0.5 + f * num(this.pose.torsoTilt, 0);
    const torso = {
      x: pelvis.x + this.torsoLength * Math.cos(spineAngle),
      y: pelvis.y + this.torsoLength * Math.sin(spineAngle),
    };

    const headAngle = spineAngle + f * num(this.pose.headTilt, 0);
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
    const upperArmLAngle = Math.PI * 0.5 - f * num(this.pose.shoulderL, 0);
    const forearmLAngle = upperArmLAngle - f * num(this.pose.elbowL, 0);
    let elbowL = {
      x: shoulderL.x + this.upperArmLength * Math.cos(upperArmLAngle),
      y: shoulderL.y + this.upperArmLength * Math.sin(upperArmLAngle),
    };
    let handL = {
      x: elbowL.x + this.forearmLength * Math.cos(forearmLAngle),
      y: elbowL.y + this.forearmLength * Math.sin(forearmLAngle),
    };

    // Right arm FK
    const upperArmRAngle = Math.PI * 0.5 - f * num(this.pose.shoulderR, 0);
    const forearmRAngle = upperArmRAngle - f * num(this.pose.elbowR, 0);
    let elbowR = {
      x: shoulderR.x + this.upperArmLength * Math.cos(upperArmRAngle),
      y: shoulderR.y + this.upperArmLength * Math.sin(upperArmRAngle),
    };
    let handR = {
      x: elbowR.x + this.forearmLength * Math.cos(forearmRAngle),
      y: elbowR.y + this.forearmLength * Math.sin(forearmRAngle),
    };

    // Left leg FK (anatomical backward knee bend)
    const thighLAngle = Math.PI * 0.5 - f * num(this.pose.hipL, 0);
    const shinLAngle = thighLAngle + f * num(this.pose.kneeL, 0);
    let kneeL = {
      x: hipL.x + this.thighLength * Math.cos(thighLAngle),
      y: hipL.y + this.thighLength * Math.sin(thighLAngle),
    };
    let footL = {
      x: kneeL.x + this.shinLength * Math.cos(shinLAngle),
      y: kneeL.y + this.shinLength * Math.sin(shinLAngle),
    };

    // Right leg FK
    const thighRAngle = Math.PI * 0.5 - f * num(this.pose.hipR, 0);
    const shinRAngle = thighRAngle + f * num(this.pose.kneeR, 0);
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
    if (ik.handL && Number.isFinite(ik.handL.x) && Number.isFinite(ik.handL.y)) {
      const res = solveTwoBoneIK(
        shoulderL,
        ik.handL,
        this.upperArmLength,
        this.forearmLength,
        num(this.bendDirs?.armL, 1) * f,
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
        num(this.bendDirs?.armR, 1) * f,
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
        num(this.bendDirs?.legL, -1) * f,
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
        num(this.bendDirs?.legR, -1) * f,
      );
      kneeR = res.mid;
      footR = res.end;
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

  setIkTarget(limbName, targetPtOrNull) {
    if (typeof limbName !== 'string' || !IK_LIMBS.has(limbName)) {
      throw new RangeError(
        `Unknown IK limb "${limbName}"; expected one of: handL, handR, footL, footR`,
      );
    }
    this.ikTargets[limbName] = targetPtOrNull == null ? null : clonePoint(targetPtOrNull);
    this._syncJointNodes(this._solveJoints());
    return this;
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

  draw(ctx, _t, _stage) {
    if (!ctx) return;
    const pts = this._solveJoints();
    this._syncJointNodes(pts);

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

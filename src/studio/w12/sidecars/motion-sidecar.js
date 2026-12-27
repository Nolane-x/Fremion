/**
 * Fremion Studio — Wave 12 System 4: Character Motion Designer Sidecar (`W12-M7`, `ADR-061`)
 *
 * Schema: `'fremion.motion/v2'` (`<stem>.motion.json`)
 *
 * 100% browser-safe pure JS ESM (ZERO `node:*` imports).
 * Shared identically by Browser Studio AND Headless Chrome/FFmpeg renderer for
 * bit-identical integer-frame character motion evaluation, anatomical joint
 * clamping, pose mirroring, override/additive layer blending, action clip
 * playback, and lossless Wave 13 forward-compatible seams.
 */

import { clamp, lerp, resolveEasing } from '../../../core/easing.js';
import { invertMatrix, transformPoint } from '../../../core/node.js';
import {
  STICK_POSE_BONE_KEYS,
  STICK_BONE_GROUPS,
  STICK_PROP_SOCKETS,
  STICK_POSES,
  CHARACTER_EXPRESSIONS,
  VALID_CHARACTER_FPS,
  solveTwoBoneIK,
} from '../../../primitives/stick-character-rig.js';
import { quantizeCharacterFrame } from '../../../primitives/stick-kinematics.js';
import {
  FORBIDDEN_GUARD_IDENTIFIERS,
  BLEND_TREE_TYPES,
  STATE_MACHINE_DEFAULTS,
  parseGuardExpression,
  createMotionStateMachine,
} from '../../../primitives/motion-state-machine.js';
import { resolveFoleyPreset } from '../../../audio/foley.js';

export const MOTION_SCHEMA = 'fremion.motion/v2';

export {
  STICK_POSE_BONE_KEYS,
  STICK_BONE_GROUPS,
  STICK_PROP_SOCKETS,
  STICK_POSES,
  CHARACTER_EXPRESSIONS,
  VALID_CHARACTER_FPS,
};

export const STICK_JOINT_NAMES = Object.freeze([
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

export const STICK_IK_LIMBS = Object.freeze(['handL', 'handR', 'footL', 'footR']);
export const MOTION_SPACES = Object.freeze(['2d', '2.5d', '3d']);
export const LAYER_MODES = Object.freeze(['override', 'additive']);
export const RETARGET_KINDS = Object.freeze(['manual', 'video-pose', 'motion-lib']);
export const PHYSICS_MODES = Object.freeze(['follow', 'cloth', 'rigid', 'spring', 'contact']);
export const JOINT_RULES = Object.freeze(['hinge', 'ball', 'spine']);
export const POSE_SOURCES = Object.freeze(['builtin', 'project', 'personal']);

export const MAX_CHARACTERS = 16;
export const MAX_LAYERS_PER_CHAR = 32;
export const MAX_KEYFRAMES_PER_LAYER = 512;
export const MAX_CLIPS_PER_CHAR = 128;
export const MAX_POSES = 256;
export const MAX_PHYSICS_BINDINGS = 32;
export const MAX_STATE_MACHINE_STATES = 64;
export const MAX_STATE_MACHINE_TRANSITIONS = 128;

export const STICK_SKELETON_EDGES = Object.freeze([
  Object.freeze(['pelvis', 'torso']),
  Object.freeze(['torso', 'head']),
  Object.freeze(['torso', 'shoulderL']),
  Object.freeze(['shoulderL', 'elbowL']),
  Object.freeze(['elbowL', 'handL']),
  Object.freeze(['torso', 'shoulderR']),
  Object.freeze(['shoulderR', 'elbowR']),
  Object.freeze(['elbowR', 'handR']),
  Object.freeze(['pelvis', 'hipL']),
  Object.freeze(['hipL', 'kneeL']),
  Object.freeze(['kneeL', 'footL']),
  Object.freeze(['pelvis', 'hipR']),
  Object.freeze(['hipR', 'kneeR']),
  Object.freeze(['kneeR', 'footR']),
]);

export const HARD_JOINT_LIMITS = Object.freeze({
  torsoTilt: Object.freeze({ minAngle: -1.8, maxAngle: 1.8, twistLimit: 0.8, rule: 'spine' }),
  headTilt: Object.freeze({ minAngle: -1.5, maxAngle: 1.5, twistLimit: 1.1, rule: 'spine' }),
  shoulderL: Object.freeze({ minAngle: -Math.PI, maxAngle: Math.PI, twistLimit: 1.8, rule: 'ball' }),
  elbowL: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.9, rule: 'hinge' }),
  shoulderR: Object.freeze({ minAngle: -Math.PI, maxAngle: Math.PI, twistLimit: 1.8, rule: 'ball' }),
  elbowR: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.9, rule: 'hinge' }),
  hipL: Object.freeze({ minAngle: -2.6, maxAngle: 2.6, twistLimit: 1.2, rule: 'ball' }),
  kneeL: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.6, rule: 'hinge' }),
  hipR: Object.freeze({ minAngle: -2.6, maxAngle: 2.6, twistLimit: 1.2, rule: 'ball' }),
  kneeR: Object.freeze({ minAngle: -0.1, maxAngle: 2.75, twistLimit: 0.6, rule: 'hinge' }),
});

export const DEFAULT_JOINT_CONSTRAINTS = Object.freeze({
  torsoTilt: Object.freeze({ minAngle: -1.1, maxAngle: 1.2, twistLimit: 0.4, rule: 'spine' }),
  headTilt: Object.freeze({ minAngle: -0.9, maxAngle: 0.9, twistLimit: 0.6, rule: 'spine' }),
  shoulderL: Object.freeze({ minAngle: -2.6, maxAngle: 2.9, twistLimit: 1.2, rule: 'ball' }),
  elbowL: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.5, rule: 'hinge' }),
  shoulderR: Object.freeze({ minAngle: -2.6, maxAngle: 2.9, twistLimit: 1.2, rule: 'ball' }),
  elbowR: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.5, rule: 'hinge' }),
  hipL: Object.freeze({ minAngle: -1.8, maxAngle: 2.0, twistLimit: 0.7, rule: 'ball' }),
  kneeL: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.35, rule: 'hinge' }),
  hipR: Object.freeze({ minAngle: -1.8, maxAngle: 2.0, twistLimit: 0.7, rule: 'ball' }),
  kneeR: Object.freeze({ minAngle: 0.0, maxAngle: 2.55, twistLimit: 0.35, rule: 'hinge' }),
});

function poseObj(overrides = {}) {
  return Object.freeze({ ...STICK_POSES.idle, ...overrides });
}

export const BUILTIN_MOTION_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'idle',
    label: 'Idle',
    defaultDurationFrames: 90,
    expression: 'neutral',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.03, headTilt: 0.0 }), expression: 'neutral' }),
      Object.freeze({ u: 0.5, pose: poseObj({ torsoTilt: 0.06, headTilt: -0.02, shoulderL: -0.26, shoulderR: 0.28 }), expression: 'neutral' }),
      Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.03, headTilt: 0.0 }), expression: 'neutral' }),
    ]),
  }),
  Object.freeze({
    id: 'walk',
    label: 'Walk Cycle',
    defaultDurationFrames: 60,
    expression: 'focused',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.08, hipL: 0.52, kneeL: 0.18, hipR: -0.48, kneeR: 0.58, shoulderL: -0.42, elbowL: 0.42, shoulderR: 0.46, elbowR: 0.36 }), expression: 'focused' }),
      Object.freeze({ u: 0.25, pose: poseObj({ torsoTilt: 0.11, hipL: 0.05, kneeL: 0.12, hipR: 0.12, kneeR: 0.85, shoulderL: 0.0, elbowL: 0.32, shoulderR: 0.0, elbowR: 0.32 }), expression: 'focused' }),
      Object.freeze({ u: 0.5, pose: poseObj({ torsoTilt: 0.08, hipL: -0.48, kneeL: 0.58, hipR: 0.52, kneeR: 0.18, shoulderL: 0.46, elbowL: 0.36, shoulderR: -0.42, elbowR: 0.42 }), expression: 'focused' }),
      Object.freeze({ u: 0.75, pose: poseObj({ torsoTilt: 0.11, hipL: 0.12, kneeL: 0.85, hipR: 0.05, kneeR: 0.12, shoulderL: 0.0, elbowL: 0.32, shoulderR: 0.0, elbowR: 0.32 }), expression: 'focused' }),
      Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.08, hipL: 0.52, kneeL: 0.18, hipR: -0.48, kneeR: 0.58, shoulderL: -0.42, elbowL: 0.42, shoulderR: 0.46, elbowR: 0.36 }), expression: 'focused' }),
    ]),
  }),
  Object.freeze({
    id: 'wave',
    label: 'Wave Greeting',
    defaultDurationFrames: 72,
    expression: 'proud',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: poseObj({ shoulderR: 0.25, elbowR: 0.35 }), expression: 'neutral' }),
      Object.freeze({ u: 0.22, pose: poseObj({ torsoTilt: -0.04, headTilt: -0.08, shoulderR: 2.35, elbowR: 1.05 }), expression: 'proud' }),
      Object.freeze({ u: 0.45, pose: poseObj({ torsoTilt: -0.06, headTilt: -0.06, shoulderR: 2.55, elbowR: 0.45 }), expression: 'excited' }),
      Object.freeze({ u: 0.68, pose: poseObj({ torsoTilt: -0.04, headTilt: -0.08, shoulderR: 2.25, elbowR: 1.15 }), expression: 'excited' }),
      Object.freeze({ u: 0.85, pose: poseObj({ torsoTilt: -0.03, headTilt: -0.05, shoulderR: 2.48, elbowR: 0.52 }), expression: 'proud' }),
      Object.freeze({ u: 1, pose: poseObj({ shoulderR: 0.25, elbowR: 0.35 }), expression: 'neutral' }),
    ]),
  }),
  Object.freeze({
    id: 'point',
    label: 'Point & Explain',
    defaultDurationFrames: 60,
    expression: 'curious',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
      Object.freeze({ u: 0.3, pose: { ...STICK_POSES.point }, expression: 'curious' }),
      Object.freeze({ u: 0.72, pose: poseObj({ ...STICK_POSES.point, shoulderR: 1.62, elbowR: 0.14, headTilt: -0.08 }), expression: 'focused' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
    ]),
  }),
  Object.freeze({
    id: 'jump',
    label: 'Jump & Land',
    defaultDurationFrames: 60,
    expression: 'excited',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
      Object.freeze({ u: 0.2, pose: { ...STICK_POSES.brace }, expression: 'focused' }),
      Object.freeze({ u: 0.5, pose: { ...STICK_POSES.jump }, expression: 'excited' }),
      Object.freeze({ u: 0.8, pose: { ...STICK_POSES.brace }, expression: 'shocked' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.idle }, expression: 'proud' }),
    ]),
  }),
  Object.freeze({
    id: 'push',
    label: 'Push Force',
    defaultDurationFrames: 75,
    expression: 'focused',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.brace }, expression: 'focused' }),
      Object.freeze({ u: 0.45, pose: { ...STICK_POSES.push }, expression: 'focused' }),
      Object.freeze({ u: 0.75, pose: poseObj({ ...STICK_POSES.push, torsoTilt: 0.44, shoulderR: 1.38, shoulderL: 1.3 }), expression: 'focused' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
    ]),
  }),
  Object.freeze({
    id: 'climb',
    label: 'Climb Rungs',
    defaultDurationFrames: 72,
    expression: 'focused',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.climb }, expression: 'focused' }),
      Object.freeze({ u: 0.5, pose: mirrorPoseRaw(STICK_POSES.climb), expression: 'focused' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.climb }, expression: 'focused' }),
    ]),
  }),
  Object.freeze({
    id: 'brace',
    label: 'Brace Stance',
    defaultDurationFrames: 48,
    expression: 'focused',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
      Object.freeze({ u: 0.35, pose: { ...STICK_POSES.brace }, expression: 'focused' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.brace }, expression: 'focused' }),
    ]),
  }),
  Object.freeze({
    id: 'think_to_eureka',
    label: 'Think to Eureka',
    defaultDurationFrames: 90,
    expression: 'thinking',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.14, headTilt: 0.18, shoulderR: 1.15, elbowR: 1.85 }), expression: 'thinking' }),
      Object.freeze({ u: 0.55, pose: poseObj({ torsoTilt: 0.12, headTilt: 0.22, shoulderR: 1.25, elbowR: 1.95 }), expression: 'curious' }),
      Object.freeze({ u: 0.8, pose: poseObj({ torsoTilt: -0.08, headTilt: -0.14, shoulderL: 2.3, elbowL: 0.35, shoulderR: 2.45, elbowR: 0.25 }), expression: 'excited' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.point }, expression: 'proud' }),
    ]),
  }),
  Object.freeze({
    id: 'walk_cycle_60',
    label: 'Walk Cycle (60f)',
    defaultDurationFrames: 60,
    expression: 'focused',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.08, hipL: 0.52, kneeL: 0.18, hipR: -0.48, kneeR: 0.58, shoulderL: -0.42, elbowL: 0.42, shoulderR: 0.46, elbowR: 0.36 }), expression: 'focused' }),
      Object.freeze({ u: 0.5, pose: poseObj({ torsoTilt: 0.08, hipL: -0.48, kneeL: 0.58, hipR: 0.52, kneeR: 0.18, shoulderL: 0.46, elbowL: 0.36, shoulderR: -0.42, elbowR: 0.42 }), expression: 'focused' }),
      Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.08, hipL: 0.52, kneeL: 0.18, hipR: -0.48, kneeR: 0.58, shoulderL: -0.42, elbowL: 0.42, shoulderR: 0.46, elbowR: 0.36 }), expression: 'focused' }),
    ]),
  }),
  Object.freeze({
    id: 'wave_greeting',
    label: 'Wave Greeting (Lib)',
    defaultDurationFrames: 66,
    expression: 'proud',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
      Object.freeze({ u: 0.3, pose: poseObj({ shoulderR: 2.35, elbowR: 1.0 }), expression: 'proud' }),
      Object.freeze({ u: 0.6, pose: poseObj({ shoulderR: 2.55, elbowR: 0.4 }), expression: 'excited' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
    ]),
  }),
  Object.freeze({
    id: 'point_and_explain',
    label: 'Point & Explain (Lib)',
    defaultDurationFrames: 60,
    expression: 'curious',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
      Object.freeze({ u: 0.35, pose: { ...STICK_POSES.point }, expression: 'curious' }),
      Object.freeze({ u: 0.75, pose: poseObj({ ...STICK_POSES.point, shoulderL: 0.55, elbowL: 0.65 }), expression: 'focused' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
    ]),
  }),
  Object.freeze({
    id: 'celebrate_jump',
    label: 'Celebrate Jump (Lib)',
    defaultDurationFrames: 60,
    expression: 'excited',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.brace }, expression: 'focused' }),
      Object.freeze({ u: 0.5, pose: poseObj({ ...STICK_POSES.jump, shoulderL: 2.45, shoulderR: 2.55 }), expression: 'excited' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.idle }, expression: 'proud' }),
    ]),
  }),
  Object.freeze({
    id: 'push_equation',
    label: 'Push Equation (Lib)',
    defaultDurationFrames: 75,
    expression: 'focused',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.brace }, expression: 'focused' }),
      Object.freeze({ u: 0.5, pose: { ...STICK_POSES.push }, expression: 'focused' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.idle }, expression: 'neutral' }),
    ]),
  }),
  Object.freeze({
    id: 'climb_axis_rungs',
    label: 'Climb Axis Rungs (Lib)',
    defaultDurationFrames: 72,
    expression: 'focused',
    keyframes: Object.freeze([
      Object.freeze({ u: 0, pose: { ...STICK_POSES.climb }, expression: 'focused' }),
      Object.freeze({ u: 0.5, pose: mirrorPoseRaw(STICK_POSES.climb), expression: 'focused' }),
      Object.freeze({ u: 1, pose: { ...STICK_POSES.climb }, expression: 'focused' }),
    ]),
  }),
  Object.freeze({ id: 'anticipation_strike', label: 'Anticipation Strike (Lib)', defaultDurationFrames: 45, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.2, headTilt: -0.1, shoulderL: 0.62, elbowL: 1.55, shoulderR: 0.98, elbowR: 1.42, hipL: -0.45, kneeL: 0.48, hipR: 0.48, kneeR: 0.55 }), expression: 'focused' }),
    Object.freeze({ u: 0.28, pose: poseObj({ torsoTilt: 0.54, headTilt: -0.28, shoulderL: -0.96, elbowL: 0.56, shoulderR: -0.82, elbowR: 0.66, hipL: 0.94, kneeL: 1.76, hipR: 0.84, kneeR: 1.66 }), expression: 'focused' }),
    Object.freeze({ u: 0.55, pose: poseObj({ torsoTilt: -0.14, headTilt: -0.16, shoulderL: -0.45, elbowL: 1.66, shoulderR: 2.86, elbowR: 0.12, hipL: -0.34, kneeL: 0.14, hipR: 0.42, kneeR: 0.22 }), expression: 'excited' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.2, headTilt: -0.1, shoulderL: 0.62, elbowL: 1.55, shoulderR: 0.98, elbowR: 1.42, hipL: -0.45, kneeL: 0.48, hipR: 0.48, kneeR: 0.55 }), expression: 'focused' }),
  ]) }),
  Object.freeze({ id: 'backflip_settle', label: 'Backflip Settle (Lib)', defaultDurationFrames: 60, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.54, headTilt: -0.28, shoulderL: -0.96, elbowL: 0.56, shoulderR: -0.82, elbowR: 0.66, hipL: 0.94, kneeL: 1.76, hipR: 0.84, kneeR: 1.66 }), expression: 'focused' }),
    Object.freeze({ u: 0.3, pose: poseObj({ torsoTilt: 0.48, headTilt: 0.34, shoulderL: 1.12, elbowL: 1.36, shoulderR: 1.18, elbowR: 1.36, hipL: 1.42, kneeL: 1.96, hipR: 1.36, kneeR: 1.9 }), expression: 'excited' }),
    Object.freeze({ u: 0.56, pose: poseObj({ torsoTilt: -0.36, headTilt: 0.18, shoulderL: -0.58, elbowL: 1.25, shoulderR: 0.92, elbowR: 1.15, hipL: -0.12, kneeL: 0.18, hipR: 1.54, kneeR: 0.06 }), expression: 'focused' }),
    Object.freeze({ u: 0.8, pose: poseObj({ torsoTilt: 0.48, headTilt: -0.22, shoulderL: -1.26, elbowL: 0.34, shoulderR: 0.86, elbowR: 0.16, hipL: -0.68, kneeL: 0.46, hipR: 0.98, kneeR: 1.56 }), expression: 'proud' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.1, headTilt: -0.06, shoulderL: -0.32, elbowL: 0.65, shoulderR: 0.42, elbowR: 0.72, hipL: -0.24, kneeL: 0.22, hipR: 0.28, kneeR: 0.24 }), expression: 'neutral' }),
  ]) }),
  Object.freeze({ id: 'dodge_and_counter', label: 'Dodge And Counter (Lib)', defaultDurationFrames: 60, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.2, headTilt: -0.1, shoulderL: 0.62, elbowL: 1.55, shoulderR: 0.98, elbowR: 1.42, hipL: -0.45, kneeL: 0.48, hipR: 0.48, kneeR: 0.55 }), expression: 'focused' }),
    Object.freeze({ u: 0.28, pose: poseObj({ torsoTilt: -0.78, headTilt: -0.2, shoulderL: 0.76, elbowL: 0.86, shoulderR: -0.66, elbowR: 0.96, hipL: 0.56, kneeL: 1.16, hipR: -0.16, kneeR: 0.96 }), expression: 'shocked' }),
    Object.freeze({ u: 0.52, pose: poseObj({ torsoTilt: 0.54, headTilt: -0.28, shoulderL: -0.96, elbowL: 0.56, shoulderR: -0.82, elbowR: 0.66, hipL: 0.94, kneeL: 1.76, hipR: 0.84, kneeR: 1.66 }), expression: 'focused' }),
    Object.freeze({ u: 0.74, pose: poseObj({ torsoTilt: -0.36, headTilt: 0.18, shoulderL: -0.58, elbowL: 1.25, shoulderR: 0.92, elbowR: 1.15, hipL: -0.12, kneeL: 0.18, hipR: 1.54, kneeR: 0.06 }), expression: 'focused' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.2, headTilt: -0.1, shoulderL: 0.62, elbowL: 1.55, shoulderR: 0.98, elbowR: 1.42, hipL: -0.45, kneeL: 0.48, hipR: 0.48, kneeR: 0.55 }), expression: 'proud' }),
  ]) }),
  Object.freeze({ id: 'double_take_shock', label: 'Double Take Shock (Lib)', defaultDurationFrames: 57, expression: 'neutral', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.04, headTilt: 0, shoulderL: -0.2, elbowL: 0.28, shoulderR: 0.24, elbowR: 0.34, hipL: -0.16, kneeL: 0.12, hipR: 0.2, kneeR: 0.14 }), expression: 'neutral' }),
    Object.freeze({ u: 0.3, pose: poseObj({ torsoTilt: 0.18, headTilt: -0.22, shoulderL: -0.18, elbowL: 0.36, shoulderR: 0.72, elbowR: 0.86, hipL: -0.16, kneeL: 0.16, hipR: 0.22, kneeR: 0.18 }), expression: 'curious' }),
    Object.freeze({ u: 0.58, pose: poseObj({ torsoTilt: -0.26, headTilt: -0.12, shoulderL: 1.86, elbowL: 0.96, shoulderR: 1.98, elbowR: 0.88, hipL: -0.34, kneeL: 0.54, hipR: 0.42, kneeR: 0.62 }), expression: 'shocked' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.2, headTilt: -0.1, shoulderL: 0.62, elbowL: 1.55, shoulderR: 0.98, elbowR: 1.42, hipL: -0.45, kneeL: 0.48, hipR: 0.48, kneeR: 0.55 }), expression: 'focused' }),
  ]) }),
  Object.freeze({ id: 'dramatic_reveal_turn', label: 'Dramatic Reveal Turn (Lib)', defaultDurationFrames: 57, expression: 'neutral', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: -0.22, headTilt: 0.12, shoulderL: -0.42, elbowL: 0.95, shoulderR: 0.35, elbowR: 1.15, hipL: -0.15, kneeL: 0.18, hipR: 0.36, kneeR: 0.08 }), expression: 'neutral' }),
    Object.freeze({ u: 0.32, pose: poseObj({ torsoTilt: 0.18, headTilt: -0.22, shoulderL: -0.18, elbowL: 0.36, shoulderR: 0.72, elbowR: 0.86, hipL: -0.16, kneeL: 0.16, hipR: 0.22, kneeR: 0.18 }), expression: 'curious' }),
    Object.freeze({ u: 0.62, pose: poseObj({ torsoTilt: -0.26, headTilt: -0.12, shoulderL: 1.86, elbowL: 0.96, shoulderR: 1.98, elbowR: 0.88, hipL: -0.34, kneeL: 0.54, hipR: 0.42, kneeR: 0.62 }), expression: 'shocked' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: -0.04, headTilt: -0.05, shoulderL: 1.08, elbowL: 0.42, shoulderR: 1.34, elbowR: 0.34, hipL: -0.2, kneeL: 0.14, hipR: 0.24, kneeR: 0.14 }), expression: 'proud' }),
  ]) }),
  Object.freeze({ id: 'drop_in_landing', label: 'Drop In Landing (Lib)', defaultDurationFrames: 54, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.48, headTilt: 0.34, shoulderL: 1.12, elbowL: 1.36, shoulderR: 1.18, elbowR: 1.36, hipL: 1.42, kneeL: 1.96, hipR: 1.36, kneeR: 1.9 }), expression: 'focused' }),
    Object.freeze({ u: 0.36, pose: poseObj({ torsoTilt: 0.42, headTilt: -0.2, shoulderL: -0.95, elbowL: 1.35, shoulderR: 1.15, elbowR: 1.3, hipL: -0.78, kneeL: 1.35, hipR: 0.78, kneeR: 0.42 }), expression: 'focused' }),
    Object.freeze({ u: 0.62, pose: poseObj({ torsoTilt: 0.48, headTilt: -0.22, shoulderL: -1.26, elbowL: 0.34, shoulderR: 0.86, elbowR: 0.16, hipL: -0.68, kneeL: 0.46, hipR: 0.98, kneeR: 1.56 }), expression: 'proud' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.1, headTilt: -0.06, shoulderL: -0.32, elbowL: 0.65, shoulderR: 0.42, elbowR: 0.72, hipL: -0.24, kneeL: 0.22, hipR: 0.28, kneeR: 0.24 }), expression: 'focused' }),
  ]) }),
  Object.freeze({ id: 'hero_leap_land', label: 'Hero Leap Land (Lib)', defaultDurationFrames: 66, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.1, headTilt: -0.06, shoulderL: -0.32, elbowL: 0.65, shoulderR: 0.42, elbowR: 0.72, hipL: -0.24, kneeL: 0.22, hipR: 0.28, kneeR: 0.24 }), expression: 'focused' }),
    Object.freeze({ u: 0.2, pose: poseObj({ torsoTilt: 0.54, headTilt: -0.28, shoulderL: -0.96, elbowL: 0.56, shoulderR: -0.82, elbowR: 0.66, hipL: 0.94, kneeL: 1.76, hipR: 0.84, kneeR: 1.66 }), expression: 'focused' }),
    Object.freeze({ u: 0.52, pose: poseObj({ torsoTilt: 0.48, headTilt: 0.34, shoulderL: 1.12, elbowL: 1.36, shoulderR: 1.18, elbowR: 1.36, hipL: 1.42, kneeL: 1.96, hipR: 1.36, kneeR: 1.9 }), expression: 'excited' }),
    Object.freeze({ u: 0.78, pose: poseObj({ torsoTilt: 0.48, headTilt: -0.22, shoulderL: -1.26, elbowL: 0.34, shoulderR: 0.86, elbowR: 0.16, hipL: -0.68, kneeL: 0.46, hipR: 0.98, kneeR: 1.56 }), expression: 'proud' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.2, headTilt: -0.1, shoulderL: 0.62, elbowL: 1.55, shoulderR: 0.98, elbowR: 1.42, hipL: -0.45, kneeL: 0.48, hipR: 0.48, kneeR: 0.55 }), expression: 'focused' }),
  ]) }),
  Object.freeze({ id: 'lift_and_place', label: 'Lift And Place (Lib)', defaultDurationFrames: 78, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.1, headTilt: -0.06, shoulderL: -0.32, elbowL: 0.65, shoulderR: 0.42, elbowR: 0.72, hipL: -0.24, kneeL: 0.22, hipR: 0.28, kneeR: 0.24 }), expression: 'focused' }),
    Object.freeze({ u: 0.22, pose: poseObj({ torsoTilt: 0.54, headTilt: -0.28, shoulderL: -0.96, elbowL: 0.56, shoulderR: -0.82, elbowR: 0.66, hipL: 0.94, kneeL: 1.76, hipR: 0.84, kneeR: 1.66 }), expression: 'focused' }),
    Object.freeze({ u: 0.54, pose: poseObj({ torsoTilt: 0.04, headTilt: -0.18, shoulderL: 2.82, elbowL: 0.28, shoulderR: 2.88, elbowR: 0.24, hipL: -0.26, kneeL: 0.48, hipR: 0.3, kneeR: 0.48 }), expression: 'focused' }),
    Object.freeze({ u: 0.8, pose: poseObj({ torsoTilt: -0.04, headTilt: -0.05, shoulderL: 1.08, elbowL: 0.42, shoulderR: 1.34, elbowR: 0.34, hipL: -0.2, kneeL: 0.26, hipR: 0.24, kneeR: 0.26 }), expression: 'proud' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.04, headTilt: 0, shoulderL: -0.2, elbowL: 0.28, shoulderR: 0.24, elbowR: 0.34, hipL: -0.16, kneeL: 0.12, hipR: 0.2, kneeR: 0.14 }), expression: 'neutral' }),
  ]) }),
  Object.freeze({ id: 'pace_while_thinking', label: 'Pace While Thinking (Lib)', defaultDurationFrames: 90, expression: 'thinking', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.06, headTilt: 0.18, shoulderL: 0.46, elbowL: 1.46, shoulderR: 0.94, elbowR: 1.88, hipL: -0.14, kneeL: 0.12, hipR: 0.18, kneeR: 0.14 }), expression: 'thinking' }),
    Object.freeze({ u: 0.25, pose: poseObj({ torsoTilt: 0.08, headTilt: -0.02, shoulderL: -0.12, elbowL: 0.35, shoulderR: 0.94, elbowR: 1.88, hipL: 0.06, kneeL: 0.14, hipR: 0.46, kneeR: 1.02 }), expression: 'thinking' }),
    Object.freeze({ u: 0.5, pose: poseObj({ torsoTilt: 0.06, headTilt: 0.18, shoulderL: 0.46, elbowL: 1.46, shoulderR: 0.94, elbowR: 1.88, hipL: -0.14, kneeL: 0.12, hipR: 0.18, kneeR: 0.14 }), expression: 'thinking' }),
    Object.freeze({ u: 0.75, pose: poseObj({ torsoTilt: 0.08, headTilt: -0.02, shoulderL: -0.12, elbowL: 0.35, shoulderR: 0.94, elbowR: 1.88, hipL: 0.06, kneeL: 0.14, hipR: 0.46, kneeR: 1.02 }), expression: 'curious' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.06, headTilt: 0.18, shoulderL: 0.46, elbowL: 1.46, shoulderR: 0.94, elbowR: 1.88, hipL: -0.14, kneeL: 0.12, hipR: 0.18, kneeR: 0.14 }), expression: 'thinking' }),
  ]) }),
  Object.freeze({ id: 'slide_stop_skid', label: 'Slide Stop Skid (Lib)', defaultDurationFrames: 51, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.68, headTilt: -0.34, shoulderL: -1.2, elbowL: 0.2, shoulderR: -1.06, elbowR: 0.24, hipL: -0.86, kneeL: 0.16, hipR: 0.86, kneeR: 1.12 }), expression: 'focused' }),
    Object.freeze({ u: 0.42, pose: poseObj({ torsoTilt: -0.24, headTilt: 0.12, shoulderL: 1.42, elbowL: 0.38, shoulderR: 1.52, elbowR: 0.32, hipL: -0.28, kneeL: 0.34, hipR: 0.88, kneeR: 1.16 }), expression: 'focused' }),
    Object.freeze({ u: 0.72, pose: poseObj({ torsoTilt: 0.54, headTilt: -0.28, shoulderL: -0.96, elbowL: 0.56, shoulderR: -0.82, elbowR: 0.66, hipL: 0.94, kneeL: 1.76, hipR: 0.84, kneeR: 1.66 }), expression: 'focused' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.1, headTilt: -0.06, shoulderL: -0.32, elbowL: 0.65, shoulderR: 0.42, elbowR: 0.72, hipL: -0.24, kneeL: 0.22, hipR: 0.28, kneeR: 0.24 }), expression: 'neutral' }),
  ]) }),
  Object.freeze({ id: 'sprint_dash_60', label: 'Sprint Dash 60 (Lib)', defaultDurationFrames: 39, expression: 'focused', keyframes: Object.freeze([
    Object.freeze({ u: 0, pose: poseObj({ torsoTilt: 0.54, headTilt: -0.28, shoulderL: -0.96, elbowL: 0.56, shoulderR: -0.82, elbowR: 0.66, hipL: 0.94, kneeL: 1.76, hipR: 0.84, kneeR: 1.66 }), expression: 'focused' }),
    Object.freeze({ u: 0.22, pose: poseObj({ torsoTilt: 0.68, headTilt: -0.34, shoulderL: -1.2, elbowL: 0.2, shoulderR: -1.06, elbowR: 0.24, hipL: -0.86, kneeL: 0.16, hipR: 0.86, kneeR: 1.12 }), expression: 'focused' }),
    Object.freeze({ u: 0.5, pose: poseObj({ torsoTilt: 0.46, headTilt: -0.24, shoulderL: 1.05, elbowL: 1.55, shoulderR: -0.85, elbowR: 1.4, hipL: -0.72, kneeL: 0.24, hipR: 0.94, kneeR: 1.26 }), expression: 'focused' }),
    Object.freeze({ u: 0.78, pose: poseObj({ torsoTilt: 0.42, headTilt: -0.2, shoulderL: -0.95, elbowL: 1.35, shoulderR: 1.15, elbowR: 1.3, hipL: -0.78, kneeL: 1.35, hipR: 0.78, kneeR: 0.42 }), expression: 'excited' }),
    Object.freeze({ u: 1, pose: poseObj({ torsoTilt: 0.68, headTilt: -0.34, shoulderL: -1.2, elbowL: 0.2, shoulderR: -1.06, elbowR: 0.24, hipL: -0.86, kneeL: 0.16, hipR: 0.86, kneeR: 1.12 }), expression: 'focused' }),
  ]) }),
]);

const ACTION_MAP = new Map(BUILTIN_MOTION_ACTIONS.map((a) => [a.id, a]));
const BUILTIN_ACTIONS_DICT = Object.freeze(Object.fromEntries(BUILTIN_MOTION_ACTIONS.map((a) => [a.id, a])));
const BONE_KEY_SET = new Set(STICK_POSE_BONE_KEYS);
const BONE_GROUP_SET = new Set(Object.keys(STICK_BONE_GROUPS));
const SOCKET_SET = new Set(STICK_PROP_SOCKETS);
const EXPRESSION_SET = new Set(CHARACTER_EXPRESSIONS);
const VALID_FPS_SET = new Set(VALID_CHARACTER_FPS);
const SPACE_SET = new Set(MOTION_SPACES);
const LAYER_MODE_SET = new Set(LAYER_MODES);
const RETARGET_KIND_SET = new Set(RETARGET_KINDS);
const PHYSICS_MODE_SET = new Set(PHYSICS_MODES);
const JOINT_RULE_SET = new Set(JOINT_RULES);
const ALLOWED_RULES_BY_HARD_RULE = Object.freeze({
  hinge: new Set(['hinge']),
  spine: new Set(['spine', 'ball']),
  ball: new Set(['ball']),
});
const POSE_SOURCE_SET = new Set(POSE_SOURCES);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

const TOP_KEYS = new Set(['schema', 'seq', 'enabled', 'characters', 'poses']);
const CHAR_KEYS = new Set([
  'id', 'rigId', 'name', 'enabled', 'space', 'facing', 'fps', 'expression',
  'lookAt', 'basePose', 'jointConstraints', 'layers', 'clips', 'ikTargets',
  'stateMachine', 'retargetSource', 'behaviorIntent', 'physicsBindings',
]);
const LOOKAT_KEYS = new Set(['enabled', 'targetX', 'targetY', 'targetNodeId']);
const CONSTRAINT_KEYS = new Set(['minAngle', 'maxAngle', 'twistLimit', 'rule']);
const IK_TARGETS_KEYS = new Set(['handL', 'handR', 'footL', 'footR']);
const POINT_KEYS = new Set(['x', 'y']);
const LAYER_KEYS = new Set(['id', 'name', 'enabled', 'mode', 'weight', 'boneGroup', 'keyframes']);
const KEYFRAME_KEYS = new Set(['id', 'frame', 'pose', 'expression', 'facing', 'lookAt', 'ikTargets', 'easing']);
const CLIP_KEYS = new Set([
  'id', 'name', 'actionId', 'enabled', 'startFrame', 'durationFrames', 'speed',
  'trimIn', 'trimOut', 'loop', 'reverse', 'blendInFrames', 'blendOutFrames',
  'weight', 'mode', 'boneGroup',
]);
const POSE_ENTRY_KEYS = new Set(['id', 'name', 'category', 'tags', 'pose', 'expression', 'source']);
const SM_KEYS = new Set([
  'id', 'states', 'transitions', 'params',
  'enabled', 'seed', 'blendTrees', 'layers', 'triggers', 'events', 'fps', 'durationFrames',
]);
const SM_STATE_KEYS = new Set([
  'id', 'label', 'clipId', 'actionId', 'isInitial',
  'blendTreeId', 'pose', 'pose3d', 'expression', 'loop', 'speed', 'durationFrames',
  'onEnterSfx', 'onExitSfx', 'footPlantSfx',
]);
const SM_TRANS_KEYS = new Set([
  'id', 'from', 'to', 'condition', 'durationFrames', 'easing',
  'priority', 'trigger', 'hasExitTime', 'exitTime', 'onTransitionSfx', 'interruptible',
]);
const SM_EVENT_KEYS = new Set(['frame', 'type', 'name', 'value']);
const SM_LAYER_KEYS = new Set(['id', 'enabled', 'boneGroup', 'mode', 'weight', 'pose', 'pose3d', 'blendTreeId', 'clipId', 'actionId', 'expression']);
const SM_SFX_KEYS = new Set(['preset', 'id', 'gain', 'volume', 'pitch', 'pan']);
const SM_SFX_SCHEDULE_KEYS = new Set(['preset', 'id', 'gain', 'volume', 'pitch', 'pan', 'frames', 'u', 'intervalFrames', 'offsetFrames']);
const FORBIDDEN_GUARD_ID_SET = new Set(FORBIDDEN_GUARD_IDENTIFIERS);
const SM_POSE3D_CH_KEYS = new Set(['abduction', 'twist']);
const SM_BLEND_TREE_SET = new Set(BLEND_TREE_TYPES);
const RETARGET_KEYS = new Set(['kind', 'sourceRef', 'confidenceMin', 'fps', 'mapping']);
const BEHAVIOR_KEYS = new Set(['mood', 'focusTargetId', 'energy', 'notes']);
const PHYSICS_KEYS = new Set(['socket', 'targetId', 'mode', 'stiffness', 'damping', 'seed']);

const BASE_RIG_SNAPSHOTS = new WeakMap();
const SIDECAR_ACTIVE_STAGES = new WeakMap();
const SM_MACHINE_CACHE = new Map();
const SM_MACHINE_CACHE_MAX = 64;

function stableStringify(val) {
  if (val === null || val === undefined) return 'null';
  const t = typeof val;
  if (t === 'number') return Number.isFinite(val) ? String(normZero(val)) : 'null';
  if (t === 'boolean' || t === 'string') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return `[${val.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (t === 'object') {
    const keys = Object.keys(val).sort();
    const parts = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (val[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${stableStringify(val[k])}`);
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

function nfc(v) {
  return v === undefined || v === null ? '' : String(v).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || Math.abs(n) < 1e-12 ? 0 : n;
}

function roundNum(val, digits = 4) {
  const f = 10 ** digits;
  return normZero(Math.round(Number(val) * f) / f);
}

function makeError(statusCode, message) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertObjectWithAllowedKeys(raw, allowedSet, label) {
  if (!isPlainObject(raw)) {
    throw makeError(400, `${label} must be a plain JSON object`);
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
    }
    if (!allowedSet.has(key)) {
      throw makeError(400, `Unknown key "${key}" in ${label}`);
    }
  }
}

export function assertSafeKeysDeep(val, label = 'motion', depth = 0) {
  if (depth > 16) {
    throw makeError(400, `Maximum nesting depth exceeded in ${label}`);
  }
  if (!val || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      assertSafeKeysDeep(val[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
    }
    assertSafeKeysDeep(val[key], `${label}.${key}`, depth + 1);
  }
}

function assertSafeId(raw, label) {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a string identifier`);
  }
  const id = nfc(raw).trim();
  if (!SAFE_ID_RE.test(id) || FORBIDDEN_KEYS.has(id)) {
    throw makeError(400, `Invalid identifier "${id}" in ${label}`);
  }
  return id;
}

function assertFiniteNumber(raw, label, { min = -Infinity, max = Infinity } = {}) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw makeError(400, `${label} must be a finite number`);
  }
  if (raw < min || raw > max) {
    throw makeError(400, `${label} must be between ${min} and ${max}, got ${raw}`);
  }
  return normZero(raw);
}

function assertNonNegInt(raw, label, max = 10_000_000) {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > max) {
    throw makeError(400, `${label} must be an integer between 0 and ${max}`);
  }
  return raw;
}

function assertPosInt(raw, label, max = 10_000_000) {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > max) {
    throw makeError(400, `${label} must be an integer between 1 and ${max}`);
  }
  return raw;
}

function assertBoolean(raw, label) {
  if (typeof raw !== 'boolean') {
    throw makeError(400, `${label} must be a boolean`);
  }
  return raw;
}

function assertEasingName(raw, label) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw makeError(400, `${label} must be a non-empty easing name`);
  }
  const clean = nfc(raw).trim();
  resolveEasing(clean);
  return clean;
}

function mirrorPoseRaw(pose) {
  const src = { ...STICK_POSES.idle, ...(pose || {}) };
  return Object.freeze({
    torsoTilt: normZero(-Number(src.torsoTilt || 0)),
    headTilt: normZero(-Number(src.headTilt || 0)),
    shoulderL: normZero(Number(src.shoulderR || 0)),
    elbowL: normZero(Number(src.elbowR || 0)),
    shoulderR: normZero(Number(src.shoulderL || 0)),
    elbowR: normZero(Number(src.elbowL || 0)),
    hipL: normZero(Number(src.hipR || 0)),
    kneeL: normZero(Number(src.kneeR || 0)),
    hipR: normZero(Number(src.hipL || 0)),
    kneeR: normZero(Number(src.kneeL || 0)),
  });
}

/**
 * Deterministic left/right pose mirror helper.
 * Swaps shoulderL<->R, elbowL<->R, hipL<->R, kneeL<->R and negates torsoTilt/headTilt.
 */
export function mirrorPoseLR(pose) {
  const src = pose && typeof pose === 'object' ? pose : {};
  const out = {};
  for (const k of STICK_POSE_BONE_KEYS) {
    const val = src[k] !== undefined ? src[k] : STICK_POSES.idle[k];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw makeError(400, `Pose bone "${k}" must be a finite number`);
    }
  }
  out.torsoTilt = normZero(-(src.torsoTilt !== undefined ? src.torsoTilt : STICK_POSES.idle.torsoTilt));
  out.headTilt = normZero(-(src.headTilt !== undefined ? src.headTilt : STICK_POSES.idle.headTilt));
  out.shoulderL = normZero(src.shoulderR !== undefined ? src.shoulderR : STICK_POSES.idle.shoulderR);
  out.elbowL = normZero(src.elbowR !== undefined ? src.elbowR : STICK_POSES.idle.elbowR);
  out.shoulderR = normZero(src.shoulderL !== undefined ? src.shoulderL : STICK_POSES.idle.shoulderL);
  out.elbowR = normZero(src.elbowL !== undefined ? src.elbowL : STICK_POSES.idle.elbowL);
  out.hipL = normZero(src.hipR !== undefined ? src.hipR : STICK_POSES.idle.hipR);
  out.kneeL = normZero(src.kneeR !== undefined ? src.kneeR : STICK_POSES.idle.kneeR);
  out.hipR = normZero(src.hipL !== undefined ? src.hipL : STICK_POSES.idle.hipL);
  out.kneeR = normZero(src.kneeL !== undefined ? src.kneeL : STICK_POSES.idle.kneeL);
  return out;
}

export function createDefaultJointConstraints() {
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    out[bone] = { ...DEFAULT_JOINT_CONSTRAINTS[bone] };
  }
  return out;
}

/**
 * Clamp any full or partial pose object deterministically against anatomical joint constraints.
 */
export function clampPoseToConstraints(pose, jointConstraints = DEFAULT_JOINT_CONSTRAINTS, { fillDefaults = false } = {}) {
  const src = pose && typeof pose === 'object' ? pose : {};
  const limits = jointConstraints && typeof jointConstraints === 'object' ? jointConstraints : DEFAULT_JOINT_CONSTRAINTS;
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    if (!Object.hasOwn(src, bone) || src[bone] === undefined) {
      if (!fillDefaults) continue;
      const base = STICK_POSES.idle[bone];
      const c = limits[bone] || DEFAULT_JOINT_CONSTRAINTS[bone];
      out[bone] = normZero(clamp(base, c.minAngle, c.maxAngle));
      continue;
    }
    const raw = src[bone];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw makeError(400, `Pose bone "${bone}" must be a finite number`);
    }
    const c = limits[bone] || DEFAULT_JOINT_CONSTRAINTS[bone];
    const hard = HARD_JOINT_LIMITS[bone];
    const minA = Math.max(hard.minAngle, Number.isFinite(c.minAngle) ? c.minAngle : hard.minAngle);
    const maxA = Math.min(hard.maxAngle, Number.isFinite(c.maxAngle) ? c.maxAngle : hard.maxAngle);
    out[bone] = normZero(clamp(raw, minA, Math.max(minA, maxA)));
  }
  return out;
}

export function validateJointConstraints(raw, label = 'jointConstraints') {
  if (raw === undefined || raw === null) return createDefaultJointConstraints();
  assertObjectWithAllowedKeys(raw, BONE_KEY_SET, label);
  const out = createDefaultJointConstraints();
  for (const bone of Object.getOwnPropertyNames(raw)) {
    const cRaw = raw[bone];
    if (cRaw === undefined || cRaw === null) continue;
    assertObjectWithAllowedKeys(cRaw, CONSTRAINT_KEYS, `${label}.${bone}`);
    const hard = HARD_JOINT_LIMITS[bone];
    const def = DEFAULT_JOINT_CONSTRAINTS[bone];
    const minAngle = cRaw.minAngle !== undefined
      ? assertFiniteNumber(cRaw.minAngle, `${label}.${bone}.minAngle`, { min: hard.minAngle, max: hard.maxAngle })
      : def.minAngle;
    const maxAngle = cRaw.maxAngle !== undefined
      ? assertFiniteNumber(cRaw.maxAngle, `${label}.${bone}.maxAngle`, { min: hard.minAngle, max: hard.maxAngle })
      : def.maxAngle;
    if (minAngle > maxAngle) {
      throw makeError(400, `${label}.${bone}.minAngle (${minAngle}) must be <= maxAngle (${maxAngle})`);
    }
    const twistLimit = cRaw.twistLimit !== undefined
      ? assertFiniteNumber(cRaw.twistLimit, `${label}.${bone}.twistLimit`, { min: 0, max: hard.twistLimit })
      : def.twistLimit;
    const rule = cRaw.rule !== undefined ? nfc(cRaw.rule).trim() : def.rule;
    if (!JOINT_RULE_SET.has(rule)) {
      throw makeError(400, `${label}.${bone}.rule must be one of ${JOINT_RULES.join(', ')}`);
    }
    const allowedRules = ALLOWED_RULES_BY_HARD_RULE[hard.rule];
    if (!allowedRules || !allowedRules.has(rule)) {
      throw makeError(
        400,
        `${label}.${bone}.rule "${rule}" is incompatible with "${bone}" (${hard.rule}); allowed: ${allowedRules ? [...allowedRules].join(', ') : hard.rule}`,
      );
    }
    out[bone] = { minAngle, maxAngle, twistLimit, rule };
  }
  return out;
}

function validatePose(raw, label, { allowPartial = false, strictHardLimits = false } = {}) {
  if (!isPlainObject(raw)) {
    throw makeError(400, `${label} must be a plain object`);
  }
  assertObjectWithAllowedKeys(raw, BONE_KEY_SET, label);
  const out = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    if (Object.hasOwn(raw, bone) && raw[bone] !== undefined) {
      const hard = HARD_JOINT_LIMITS[bone];
      const min = strictHardLimits ? hard.minAngle : hard.minAngle - 1;
      const max = strictHardLimits ? hard.maxAngle : hard.maxAngle + 1;
      out[bone] = assertFiniteNumber(raw[bone], `${label}.${bone}`, { min, max });
    } else if (!allowPartial) {
      out[bone] = STICK_POSES.idle[bone];
    }
  }
  return out;
}

function validatePointOrNull(raw, label) {
  if (raw === undefined || raw === null) return null;
  assertObjectWithAllowedKeys(raw, POINT_KEYS, label);
  return {
    x: assertFiniteNumber(raw.x, `${label}.x`, { min: -20000, max: 20000 }),
    y: assertFiniteNumber(raw.y, `${label}.y`, { min: -20000, max: 20000 }),
  };
}

function validateIkTargets(raw, label = 'ikTargets', { allowNullObject = false } = {}) {
  if (raw === undefined || raw === null) {
    return allowNullObject ? null : { handL: null, handR: null, footL: null, footR: null };
  }
  assertObjectWithAllowedKeys(raw, IK_TARGETS_KEYS, label);
  const out = { handL: null, handR: null, footL: null, footR: null };
  for (const limb of STICK_IK_LIMBS) {
    out[limb] = validatePointOrNull(raw[limb], `${label}.${limb}`);
  }
  return out;
}

function validateLookAt(raw, label = 'lookAt', { allowNullObject = false } = {}) {
  if (raw === undefined || raw === null) {
    return allowNullObject ? null : { enabled: false, targetX: 0, targetY: 0, targetNodeId: '' };
  }
  assertObjectWithAllowedKeys(raw, LOOKAT_KEYS, label);
  const targetNodeId = raw.targetNodeId !== undefined ? nfc(raw.targetNodeId).trim().slice(0, 120) : '';
  if (FORBIDDEN_KEYS.has(targetNodeId)) {
    throw makeError(400, `Forbidden key "${targetNodeId}" in ${label}.targetNodeId`);
  }
  return {
    enabled: raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : false,
    targetX: raw.targetX !== undefined ? assertFiniteNumber(raw.targetX, `${label}.targetX`, { min: -50000, max: 50000 }) : 0,
    targetY: raw.targetY !== undefined ? assertFiniteNumber(raw.targetY, `${label}.targetY`, { min: -50000, max: 50000 }) : 0,
    targetNodeId,
  };
}

function assertSmIdent(raw, label, maxLen = 64) {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a string identifier`);
  }
  const clean = nfc(raw).trim();
  if (!clean) {
    throw makeError(400, `${label} must be a non-empty string`);
  }
  if (clean.length > maxLen) {
    throw makeError(400, `${label} exceeds max length ${maxLen}`);
  }
  if (FORBIDDEN_GUARD_ID_SET.has(clean)) {
    throw makeError(400, `Forbidden identifier "${clean}" in ${label}`);
  }
  return clean;
}

function assertSmOptionalRef(raw, label, maxLen = 80) {
  if (raw === null) return null;
  return assertSmIdent(raw, label, maxLen);
}

function validateSmSfx(raw, label, { allowSchedule = false } = {}) {
  if (raw === null) return null;
  if (typeof raw === 'string') {
    const clean = nfc(raw).trim();
    const preset = resolveFoleyPreset(clean);
    if (!preset) {
      throw makeError(400, `${label} references unknown foley preset "${clean}"`);
    }
    return preset;
  }
  assertObjectWithAllowedKeys(raw, allowSchedule ? SM_SFX_SCHEDULE_KEYS : SM_SFX_KEYS, label);
  const presetName = nfc(raw.preset ?? raw.id).trim();
  const preset = resolveFoleyPreset(presetName);
  if (!preset) {
    throw makeError(400, `${label}.preset references unknown foley preset "${presetName}"`);
  }
  const out = { preset };
  if (raw.gain !== undefined && raw.volume !== undefined) {
    throw makeError(400, `${label} must not specify both "gain" and "volume"`);
  }
  if (raw.gain !== undefined) out.gain = assertFiniteNumber(raw.gain, `${label}.gain`, { min: 0, max: 2 });
  if (raw.volume !== undefined) out.volume = assertFiniteNumber(raw.volume, `${label}.volume`, { min: 0, max: 2 });
  if (raw.pitch !== undefined) out.pitch = assertFiniteNumber(raw.pitch, `${label}.pitch`, { min: 0.25, max: 4.0 });
  if (raw.pan !== undefined) out.pan = assertFiniteNumber(raw.pan, `${label}.pan`, { min: -1, max: 1 });
  if (allowSchedule) {
    if (raw.frames !== undefined) {
      if (!Array.isArray(raw.frames)) throw makeError(400, `${label}.frames must be an array`);
      out.frames = raw.frames.map((f, i) => assertNonNegInt(f, `${label}.frames[${i}]`, 100_000));
    }
    if (raw.u !== undefined) {
      if (!Array.isArray(raw.u)) throw makeError(400, `${label}.u must be an array`);
      out.u = raw.u.map((v, i) => assertFiniteNumber(v, `${label}.u[${i}]`, { min: 0, max: 1 }));
    }
    if (raw.intervalFrames !== undefined) out.intervalFrames = assertPosInt(raw.intervalFrames, `${label}.intervalFrames`, 100_000);
    if (raw.offsetFrames !== undefined) out.offsetFrames = assertNonNegInt(raw.offsetFrames, `${label}.offsetFrames`, 100_000);
  }
  return out;
}

function validateSmPose3d(raw, label) {
  if (raw === null) return null;
  assertObjectWithAllowedKeys(raw, BONE_KEY_SET, label);
  const out = {};
  for (const bone of Object.getOwnPropertyNames(raw)) {
    const ch = raw[bone];
    if (ch === undefined || ch === null) continue;
    assertObjectWithAllowedKeys(ch, SM_POSE3D_CH_KEYS, `${label}.${bone}`);
    const entry = {};
    if (ch.abduction !== undefined) {
      const abd = assertFiniteNumber(ch.abduction, `${label}.${bone}.abduction`, { min: -Math.PI, max: Math.PI });
      if (HARD_JOINT_LIMITS[bone].rule === 'hinge' && abd !== 0) {
        throw makeError(400, `${label}.${bone}.abduction must be 0 for hinge joint "${bone}"`);
      }
      entry.abduction = abd;
    }
    if (ch.twist !== undefined) entry.twist = assertFiniteNumber(ch.twist, `${label}.${bone}.twist`, { min: -Math.PI, max: Math.PI });
    out[bone] = entry;
  }
  return out;
}

function validateSmBlendTreeItem(item, type, label) {
  if (!isPlainObject(item)) throw makeError(400, `${label} must be a plain object`);
  assertSafeKeysDeep(item, label);
  const allowed = new Set(['id', 'clipId', 'actionId', 'pose', 'pose3d', 'expression', 'speed', ...(type === '1d' ? ['threshold'] : ['x', 'y'])]);
  assertObjectWithAllowedKeys(item, allowed, label);
  const out = {};
  if (item.id !== undefined) out.id = assertSafeId(item.id, `${label}.id`);
  if (item.clipId !== undefined) out.clipId = assertSmOptionalRef(item.clipId, `${label}.clipId`);
  if (item.actionId !== undefined) out.actionId = assertSmOptionalRef(item.actionId, `${label}.actionId`);
  if (item.pose !== undefined) out.pose = validatePose(item.pose, `${label}.pose`, { allowPartial: true });
  if (item.pose3d !== undefined) out.pose3d = validateSmPose3d(item.pose3d, `${label}.pose3d`);
  if (item.expression !== undefined && item.expression !== null) {
    const cleanExpr = nfc(item.expression).trim();
    if (!EXPRESSION_SET.has(cleanExpr)) {
      throw makeError(400, `${label}.expression "${cleanExpr}" must be one of ${CHARACTER_EXPRESSIONS.join(', ')}`);
    }
    out.expression = cleanExpr;
  }
  if (item.speed !== undefined) out.speed = assertFiniteNumber(item.speed, `${label}.speed`, { min: 0.01, max: 16 });
  if (type === '1d') {
    out.threshold = assertFiniteNumber(item.threshold, `${label}.threshold`, { min: -10000, max: 10000 });
  } else {
    out.x = assertFiniteNumber(item.x, `${label}.x`, { min: -10000, max: 10000 });
    out.y = assertFiniteNumber(item.y, `${label}.y`, { min: -10000, max: 10000 });
  }
  return out;
}

function validateSmBlendTrees(raw, label) {
  const validateOne = (bt, btIdHint, oneLabel) => {
    if (!isPlainObject(bt)) throw makeError(400, `${oneLabel} must be a plain object`);
    const type = typeof bt.type === 'string' ? nfc(bt.type).trim() : '';
    if (!SM_BLEND_TREE_SET.has(type)) {
      throw makeError(400, `${oneLabel}.type must be one of ${BLEND_TREE_TYPES.join(', ')}`);
    }
    const listKey = type === '1d' ? 'stops' : 'nodes';
    const altKey = type === '1d' ? 'nodes' : 'stops';
    if (Object.hasOwn(bt, altKey) && bt[altKey] !== undefined) {
      throw makeError(400, `${oneLabel} of type "${type}" must use "${listKey}", not "${altKey}"`);
    }
    const allowed = new Set(['id', 'type', listKey, ...(type === '1d' ? ['param', 'defaultValue'] : ['paramX', 'paramY', 'defaultX', 'defaultY'])]);
    assertObjectWithAllowedKeys(bt, allowed, oneLabel);
    const rawItems = bt[listKey];
    if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 64) {
      throw makeError(400, `${oneLabel}.${listKey} must be an array with 1..64 entries`);
    }
    const out = { type };
    if (bt.id !== undefined) out.id = assertSafeId(bt.id, `${oneLabel}.id`);
    else if (btIdHint) out.id = assertSafeId(btIdHint, `${oneLabel}.id`);
    if (type === '1d') {
      if (bt.param !== undefined) out.param = assertSmIdent(bt.param, `${oneLabel}.param`, 64);
      if (bt.defaultValue !== undefined) out.defaultValue = assertFiniteNumber(bt.defaultValue, `${oneLabel}.defaultValue`);
      out.stops = rawItems.map((it, idx) => validateSmBlendTreeItem(it, '1d', `${oneLabel}.stops[${idx}]`));
    } else {
      if (bt.paramX !== undefined) out.paramX = assertSmIdent(bt.paramX, `${oneLabel}.paramX`, 64);
      if (bt.paramY !== undefined) out.paramY = assertSmIdent(bt.paramY, `${oneLabel}.paramY`, 64);
      if (bt.defaultX !== undefined) out.defaultX = assertFiniteNumber(bt.defaultX, `${oneLabel}.defaultX`);
      if (bt.defaultY !== undefined) out.defaultY = assertFiniteNumber(bt.defaultY, `${oneLabel}.defaultY`);
      out.nodes = rawItems.map((it, idx) => validateSmBlendTreeItem(it, '2d', `${oneLabel}.nodes[${idx}]`));
    }
    return out;
  };

  if (Array.isArray(raw)) {
    if (raw.length > 32) throw makeError(400, `${label} must have <= 32 blendTrees`);
    const ids = new Set();
    const out = raw.map((bt, idx) => {
      const valid = validateOne(bt, `bt_${idx}`, `${label}[${idx}]`);
      if (ids.has(valid.id)) throw makeError(400, `Duplicate blendTree id "${valid.id}" in ${label}`);
      ids.add(valid.id);
      return valid;
    });
    return { value: out, ids };
  }
  if (isPlainObject(raw)) {
    const out = {};
    const ids = new Set();
    for (const k of Object.getOwnPropertyNames(raw)) {
      if (FORBIDDEN_KEYS.has(k)) throw makeError(400, `Forbidden key "${k}" in ${label}`);
      const safeK = assertSafeId(k, `${label}.${k}`);
      const valid = validateOne(raw[k], safeK, `${label}.${k}`);
      if (ids.has(valid.id)) throw makeError(400, `Duplicate blendTree id "${valid.id}" in ${label}`);
      ids.add(valid.id);
      out[safeK] = valid;
    }
    return { value: out, ids };
  }
  throw makeError(400, `${label} must be an array or plain object`);
}

function validateSmLayers(raw, label, blendTreeIds) {
  if (!Array.isArray(raw) || raw.length > MAX_LAYERS_PER_CHAR) {
    throw makeError(400, `${label} must be an array with <= ${MAX_LAYERS_PER_CHAR} items`);
  }
  return raw.map((layer, idx) => {
    assertObjectWithAllowedKeys(layer, SM_LAYER_KEYS, `${label}[${idx}]`);
    const out = {};
    if (layer.id !== undefined) out.id = assertSafeId(layer.id, `${label}[${idx}].id`);
    if (layer.enabled !== undefined) out.enabled = assertBoolean(layer.enabled, `${label}[${idx}].enabled`);
    if (layer.boneGroup !== undefined) {
      const bg = nfc(layer.boneGroup).trim();
      if (!BONE_GROUP_SET.has(bg)) {
        throw makeError(400, `${label}[${idx}].boneGroup "${bg}" must be one of ${Object.keys(STICK_BONE_GROUPS).join(', ')}`);
      }
      out.boneGroup = bg;
    }
    if (layer.mode !== undefined) {
      const mode = nfc(layer.mode).trim();
      if (!LAYER_MODE_SET.has(mode)) throw makeError(400, `${label}[${idx}].mode must be 'override' or 'additive'`);
      out.mode = mode;
    }
    if (layer.weight !== undefined) out.weight = assertFiniteNumber(layer.weight, `${label}[${idx}].weight`, { min: 0, max: 1 });
    if (layer.pose !== undefined) out.pose = validatePose(layer.pose, `${label}[${idx}].pose`, { allowPartial: true });
    if (layer.pose3d !== undefined) out.pose3d = validateSmPose3d(layer.pose3d, `${label}[${idx}].pose3d`);
    if (layer.blendTreeId !== undefined) {
      if (layer.blendTreeId === null) {
        out.blendTreeId = null;
      } else {
        const btid = assertSmIdent(layer.blendTreeId, `${label}[${idx}].blendTreeId`, 80);
        if (!blendTreeIds.has(btid)) {
          throw makeError(400, `${label}[${idx}].blendTreeId "${btid}" does not exist in blendTrees`);
        }
        out.blendTreeId = btid;
      }
    }
    if (layer.clipId !== undefined) out.clipId = assertSmOptionalRef(layer.clipId, `${label}[${idx}].clipId`);
    if (layer.actionId !== undefined) out.actionId = assertSmOptionalRef(layer.actionId, `${label}[${idx}].actionId`);
    if (layer.expression !== undefined) {
      if (layer.expression === null) {
        out.expression = null;
      } else {
        const cleanExpr = nfc(layer.expression).trim();
        if (!EXPRESSION_SET.has(cleanExpr)) {
          throw makeError(400, `${label}[${idx}].expression "${cleanExpr}" must be one of ${CHARACTER_EXPRESSIONS.join(', ')}`);
        }
        out.expression = cleanExpr;
      }
    }
    return out;
  });
}

function validateSmEvents(raw, label, declaredTriggerSet = null) {
  if (!Array.isArray(raw) || raw.length > 1024) {
    throw makeError(400, `${label} must be an array with <= 1024 items`);
  }
  return raw.map((ev, idx) => {
    assertObjectWithAllowedKeys(ev, SM_EVENT_KEYS, `${label}[${idx}]`);
    const frame = assertNonNegInt(ev.frame, `${label}[${idx}].frame`, 10_000_000);
    const type = typeof ev.type === 'string' ? nfc(ev.type).trim() : '';
    if (type !== 'setParam' && type !== 'trigger') {
      throw makeError(400, `${label}[${idx}].type must be 'setParam' or 'trigger'`);
    }
    const name = assertSmIdent(ev.name, `${label}[${idx}].name`, 64);
    if (type === 'trigger' && declaredTriggerSet && !declaredTriggerSet.has(name)) {
      throw makeError(400, `${label}[${idx}].name "${name}" is not declared in triggers`);
    }
    const out = { frame, type, name };
    if (type === 'setParam') {
      const v = ev.value;
      if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
        out.value = normZero(v);
      } else if (typeof v === 'string') {
        const nv = nfc(v);
        if (nv.length > 160) {
          throw makeError(400, `${label}[${idx}].value exceeds max string length 160`);
        }
        out.value = nv;
      } else {
        throw makeError(400, `${label}[${idx}].value must be boolean, finite number, or string`);
      }
    }
    return out;
  });
}

function validateSmTriggers(raw, label) {
  if (!Array.isArray(raw) || raw.length > 128) {
    throw makeError(400, `${label} must be an array with <= 128 trigger names`);
  }
  const seen = new Set();
  return raw.map((t, idx) => {
    const clean = assertSmIdent(t, `${label}[${idx}]`, 64);
    if (seen.has(clean)) throw makeError(400, `Duplicate trigger "${clean}" in ${label}`);
    seen.add(clean);
    return clean;
  });
}

export function validateStateMachine(raw, label = 'stateMachine') {
  if (raw === undefined || raw === null) return null;
  assertObjectWithAllowedKeys(raw, SM_KEYS, label);
  const id = assertSafeId(raw.id || 'sm_main', `${label}.id`);

  let validatedBlendTrees;
  let blendTreeIds = new Set();
  if (raw.blendTrees !== undefined) {
    const btRes = validateSmBlendTrees(raw.blendTrees, `${label}.blendTrees`);
    validatedBlendTrees = btRes.value;
    blendTreeIds = btRes.ids;
  }

  let validatedTriggers;
  let declaredTriggerSet = null;
  if (raw.triggers !== undefined) {
    validatedTriggers = validateSmTriggers(raw.triggers, `${label}.triggers`);
    declaredTriggerSet = new Set(validatedTriggers);
  }

  const statesRaw = raw.states === undefined ? [] : raw.states;
  if (!Array.isArray(statesRaw) || statesRaw.length > MAX_STATE_MACHINE_STATES) {
    throw makeError(400, `${label}.states must be an array with <= ${MAX_STATE_MACHINE_STATES} items`);
  }
  const stateIds = new Set();
  const states = statesRaw.map((st, idx) => {
    assertObjectWithAllowedKeys(st, SM_STATE_KEYS, `${label}.states[${idx}]`);
    const sid = assertSafeId(st.id, `${label}.states[${idx}].id`);
    if (stateIds.has(sid)) throw makeError(400, `Duplicate stateMachine state id "${sid}"`);
    stateIds.add(sid);
    const outState = {
      id: sid,
      label: nfc(st.label ?? sid).trim().slice(0, 80) || sid,
      clipId: st.clipId !== undefined && st.clipId !== null ? assertSmIdent(st.clipId, `${label}.states[${idx}].clipId`, 80) : null,
      actionId: st.actionId !== undefined && st.actionId !== null ? assertSmIdent(st.actionId, `${label}.states[${idx}].actionId`, 80) : null,
      isInitial: st.isInitial === true,
    };
    if (st.blendTreeId !== undefined) {
      if (st.blendTreeId === null) {
        outState.blendTreeId = null;
      } else {
        const btid = assertSmIdent(st.blendTreeId, `${label}.states[${idx}].blendTreeId`, 80);
        if (!blendTreeIds.has(btid)) {
          throw makeError(400, `${label}.states[${idx}].blendTreeId "${btid}" does not exist in blendTrees`);
        }
        outState.blendTreeId = btid;
      }
    }
    if (st.pose !== undefined) {
      outState.pose = validatePose(st.pose, `${label}.states[${idx}].pose`, { allowPartial: true });
    }
    if (st.pose3d !== undefined) {
      outState.pose3d = validateSmPose3d(st.pose3d, `${label}.states[${idx}].pose3d`);
    }
    if (st.expression !== undefined) {
      if (st.expression === null) {
        outState.expression = null;
      } else {
        const cleanExpr = nfc(st.expression).trim();
        if (!EXPRESSION_SET.has(cleanExpr)) {
          throw makeError(400, `${label}.states[${idx}].expression "${cleanExpr}" must be one of ${CHARACTER_EXPRESSIONS.join(', ')}`);
        }
        outState.expression = cleanExpr;
      }
    }
    if (st.loop !== undefined) outState.loop = assertBoolean(st.loop, `${label}.states[${idx}].loop`);
    if (st.speed !== undefined) outState.speed = assertFiniteNumber(st.speed, `${label}.states[${idx}].speed`, { min: 0.01, max: 16 });
    if (st.durationFrames !== undefined) {
      outState.durationFrames = st.durationFrames === null ? null : assertPosInt(st.durationFrames, `${label}.states[${idx}].durationFrames`, 100_000);
    }
    if (st.onEnterSfx !== undefined) outState.onEnterSfx = validateSmSfx(st.onEnterSfx, `${label}.states[${idx}].onEnterSfx`);
    if (st.onExitSfx !== undefined) outState.onExitSfx = validateSmSfx(st.onExitSfx, `${label}.states[${idx}].onExitSfx`);
    if (st.footPlantSfx !== undefined) outState.footPlantSfx = validateSmSfx(st.footPlantSfx, `${label}.states[${idx}].footPlantSfx`, { allowSchedule: true });
    return outState;
  });

  const transRaw = raw.transitions === undefined ? [] : raw.transitions;
  if (!Array.isArray(transRaw) || transRaw.length > MAX_STATE_MACHINE_TRANSITIONS) {
    throw makeError(400, `${label}.transitions must be an array with <= ${MAX_STATE_MACHINE_TRANSITIONS} items`);
  }
  const transIds = new Set();
  const transitions = transRaw.map((tr, idx) => {
    assertObjectWithAllowedKeys(tr, SM_TRANS_KEYS, `${label}.transitions[${idx}]`);
    const tid = assertSafeId(tr.id, `${label}.transitions[${idx}].id`);
    if (transIds.has(tid)) throw makeError(400, `Duplicate stateMachine transition id "${tid}"`);
    transIds.add(tid);
    const from = tr.from === '*' ? '*' : assertSafeId(tr.from, `${label}.transitions[${idx}].from`);
    const to = assertSafeId(tr.to, `${label}.transitions[${idx}].to`);
    if ((from !== '*' && !stateIds.has(from)) || !stateIds.has(to)) {
      throw makeError(400, `${label}.transitions[${idx}] references unknown state (${from} -> ${to})`);
    }
    if (tr.condition !== undefined && tr.condition !== null && typeof tr.condition !== 'string') {
      throw makeError(400, `${label}.transitions[${idx}].condition must be a string`);
    }
    const condition = tr.condition === undefined || tr.condition === null ? '' : nfc(tr.condition).trim();
    if (condition.length > 0) {
      try {
        parseGuardExpression(condition);
      } catch (err) {
        throw makeError(400, `Invalid guard expression in ${label}.transitions[${idx}].condition: ${err.message}`);
      }
    }
    const outTrans = {
      id: tid,
      from,
      to,
      condition,
      durationFrames: tr.durationFrames !== undefined ? assertNonNegInt(tr.durationFrames, `${label}.transitions[${idx}].durationFrames`, 3600) : 12,
      easing: tr.easing !== undefined ? assertEasingName(tr.easing, `${label}.transitions[${idx}].easing`) : 'power3.inOut',
    };
    if (tr.priority !== undefined) outTrans.priority = assertFiniteNumber(tr.priority, `${label}.transitions[${idx}].priority`, { min: -10000, max: 10000 });
    if (tr.trigger !== undefined) {
      if (tr.trigger === null) {
        outTrans.trigger = null;
      } else if (typeof tr.trigger !== 'string') {
        throw makeError(400, `${label}.transitions[${idx}].trigger must be a string or null`);
      } else {
        const trimmedTrigger = nfc(tr.trigger).trim();
        if (trimmedTrigger === '') {
          outTrans.trigger = null;
        } else {
          const validTrigger = assertSmIdent(trimmedTrigger, `${label}.transitions[${idx}].trigger`, 64);
          if (declaredTriggerSet && !declaredTriggerSet.has(validTrigger)) {
            throw makeError(400, `${label}.transitions[${idx}].trigger "${validTrigger}" is not declared in triggers`);
          }
          outTrans.trigger = validTrigger;
        }
      }
    }
    if (tr.hasExitTime !== undefined) outTrans.hasExitTime = assertBoolean(tr.hasExitTime, `${label}.transitions[${idx}].hasExitTime`);
    if (tr.exitTime !== undefined) outTrans.exitTime = assertFiniteNumber(tr.exitTime, `${label}.transitions[${idx}].exitTime`, { min: 0, max: 1 });
    if (tr.onTransitionSfx !== undefined) outTrans.onTransitionSfx = validateSmSfx(tr.onTransitionSfx, `${label}.transitions[${idx}].onTransitionSfx`);
    if (tr.interruptible !== undefined) outTrans.interruptible = assertBoolean(tr.interruptible, `${label}.transitions[${idx}].interruptible`);
    return outTrans;
  });

  const params = {};
  if (raw.params !== undefined && raw.params !== null) {
    if (!isPlainObject(raw.params)) {
      throw makeError(400, `${label}.params must be a plain object`);
    }
    for (const k of Object.getOwnPropertyNames(raw.params)) {
      const cleanKey = assertSmIdent(k, `${label}.params.${k}`, 64);
      if (Object.hasOwn(params, cleanKey)) {
        throw makeError(400, `Duplicate trimmed param key "${cleanKey}" in ${label}.params`);
      }
      const v = raw.params[k];
      if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
        params[cleanKey] = normZero(v);
      } else if (typeof v === 'string') {
        const nv = nfc(v);
        if (nv.length > 160) {
          throw makeError(400, `${label}.params.${cleanKey} exceeds max string length 160`);
        }
        params[cleanKey] = nv;
      } else {
        throw makeError(400, `${label}.params.${cleanKey} must be boolean, finite number, or string`);
      }
    }
  }

  const out = { id, states, transitions, params };
  if (raw.enabled !== undefined) out.enabled = assertBoolean(raw.enabled, `${label}.enabled`);
  if (raw.seed !== undefined) out.seed = assertNonNegInt(raw.seed, `${label}.seed`, 4_294_967_295);
  if (raw.blendTrees !== undefined) out.blendTrees = validatedBlendTrees;
  if (raw.layers !== undefined) out.layers = validateSmLayers(raw.layers, `${label}.layers`, blendTreeIds);
  if (raw.triggers !== undefined) out.triggers = validatedTriggers;
  if (raw.events !== undefined) out.events = validateSmEvents(raw.events, `${label}.events`, declaredTriggerSet);
  if (raw.fps !== undefined) out.fps = assertFiniteNumber(raw.fps, `${label}.fps`, { min: 1, max: 240 });
  if (raw.durationFrames !== undefined) out.durationFrames = assertPosInt(raw.durationFrames, `${label}.durationFrames`, 1_000_000);
  return out;
}

export function validateRetargetSource(raw, label = 'retargetSource') {
  if (raw === undefined || raw === null) return null;
  assertObjectWithAllowedKeys(raw, RETARGET_KEYS, label);
  const kind = raw.kind !== undefined ? nfc(raw.kind).trim() : 'manual';
  if (!RETARGET_KIND_SET.has(kind)) {
    throw makeError(400, `${label}.kind must be one of ${RETARGET_KINDS.join(', ')}`);
  }
  const sourceRef = nfc(raw.sourceRef ?? '').trim().slice(0, 260);
  const confidenceMin = raw.confidenceMin !== undefined
    ? assertFiniteNumber(raw.confidenceMin, `${label}.confidenceMin`, { min: 0, max: 1 })
    : 0.5;
  const fps = raw.fps !== undefined
    ? assertFiniteNumber(raw.fps, `${label}.fps`, { min: 1, max: 240 })
    : 60;
  const mapping = {};
  if (raw.mapping !== undefined && raw.mapping !== null) {
    if (!isPlainObject(raw.mapping)) throw makeError(400, `${label}.mapping must be a plain object`);
    for (const k of Object.getOwnPropertyNames(raw.mapping)) {
      const normKey = nfc(k).trim().slice(0, 64);
      if (!normKey) {
        throw makeError(400, `${label}.mapping key must be a non-empty string`);
      }
      if (FORBIDDEN_KEYS.has(k) || FORBIDDEN_KEYS.has(normKey)) {
        throw makeError(400, `Forbidden key "${k}" in ${label}.mapping`);
      }
      const target = raw.mapping[k];
      if (typeof target !== 'string') throw makeError(400, `${label}.mapping.${k} must be a string`);
      const cleanT = nfc(target).trim();
      if (!BONE_KEY_SET.has(cleanT) && !SOCKET_SET.has(cleanT)) {
        throw makeError(400, `${label}.mapping.${k} target "${cleanT}" must be a valid bone key or prop socket`);
      }
      if (Object.hasOwn(mapping, normKey)) {
        throw makeError(400, `Duplicate normalized key "${normKey}" in ${label}.mapping`);
      }
      mapping[normKey] = cleanT;
    }
  }
  return { kind, sourceRef, confidenceMin, fps, mapping };
}

export function validateBehaviorIntent(raw, label = 'behaviorIntent') {
  if (raw === undefined || raw === null) return null;
  assertObjectWithAllowedKeys(raw, BEHAVIOR_KEYS, label);
  const mood = nfc(raw.mood ?? 'neutral').trim().slice(0, 64) || 'neutral';
  const focusTargetId = nfc(raw.focusTargetId ?? '').trim().slice(0, 120);
  const energy = raw.energy !== undefined
    ? assertFiniteNumber(raw.energy, `${label}.energy`, { min: 0, max: 1 })
    : 0.5;
  const notes = nfc(raw.notes ?? '').trim().slice(0, 1000);
  return { mood, focusTargetId, energy, notes };
}

export function validatePhysicsBindings(raw, label = 'physicsBindings') {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_PHYSICS_BINDINGS) {
    throw makeError(400, `${label} must be an array with <= ${MAX_PHYSICS_BINDINGS} bindings`);
  }
  const seenKeys = new Set();
  return raw.map((item, idx) => {
    assertObjectWithAllowedKeys(item, PHYSICS_KEYS, `${label}[${idx}]`);
    const socket = nfc(item.socket).trim();
    if (!SOCKET_SET.has(socket)) {
      throw makeError(400, `${label}[${idx}].socket "${socket}" must be one of ${STICK_PROP_SOCKETS.join(', ')}`);
    }
    const targetId = nfc(item.targetId ?? '').trim().slice(0, 120);
    if (!targetId) {
      throw makeError(400, `${label}[${idx}].targetId must be a non-empty string`);
    }
    const bindKey = `${socket}::${targetId}`;
    if (seenKeys.has(bindKey)) {
      throw makeError(400, `Duplicate physics binding "${socket} -> ${targetId}" in ${label}[${idx}]`);
    }
    seenKeys.add(bindKey);
    const mode = item.mode !== undefined ? nfc(item.mode).trim() : 'spring';
    if (!PHYSICS_MODE_SET.has(mode)) {
      throw makeError(400, `${label}[${idx}].mode must be one of ${PHYSICS_MODES.join(', ')}`);
    }
    const stiffness = item.stiffness !== undefined
      ? assertFiniteNumber(item.stiffness, `${label}[${idx}].stiffness`, { min: 0, max: 10000 })
      : 120;
    const damping = item.damping !== undefined
      ? assertFiniteNumber(item.damping, `${label}[${idx}].damping`, { min: 0, max: 100 })
      : 12;
    const seed = item.seed !== undefined
      ? assertNonNegInt(item.seed, `${label}[${idx}].seed`, 2_147_483_647)
      : 42;
    return { socket, targetId, mode, stiffness, damping, seed };
  });
}

export function validateMotionKeyframe(raw, label = 'keyframe') {
  assertObjectWithAllowedKeys(raw, KEYFRAME_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const frame = assertNonNegInt(raw.frame, `${label}.frame`);
  const pose = raw.pose !== undefined ? validatePose(raw.pose, `${label}.pose`, { allowPartial: true }) : {};
  let expression = null;
  if (raw.expression !== undefined && raw.expression !== null) {
    const cleanExpr = nfc(raw.expression).trim();
    if (!EXPRESSION_SET.has(cleanExpr)) {
      throw makeError(400, `${label}.expression "${cleanExpr}" must be one of ${CHARACTER_EXPRESSIONS.join(', ')}`);
    }
    expression = cleanExpr;
  }
  let facing = null;
  if (raw.facing !== undefined && raw.facing !== null) {
    if (raw.facing !== 1 && raw.facing !== -1) {
      throw makeError(400, `${label}.facing must be 1, -1, or null`);
    }
    facing = raw.facing;
  }
  const lookAt = validateLookAt(raw.lookAt, `${label}.lookAt`, { allowNullObject: true });
  const ikTargets = validateIkTargets(raw.ikTargets, `${label}.ikTargets`, { allowNullObject: true });
  const easing = raw.easing !== undefined ? assertEasingName(raw.easing, `${label}.easing`) : 'power3.inOut';
  return { id, frame, pose, expression, facing, lookAt, ikTargets, easing };
}

export function validateMotionLayer(raw, label = 'layer') {
  assertObjectWithAllowedKeys(raw, LAYER_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const name = nfc(raw.name ?? id).trim().slice(0, 80) || id;
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : true;
  const mode = raw.mode !== undefined ? nfc(raw.mode).trim() : 'override';
  if (!LAYER_MODE_SET.has(mode)) {
    throw makeError(400, `${label}.mode must be 'override' or 'additive'`);
  }
  const weight = raw.weight !== undefined ? assertFiniteNumber(raw.weight, `${label}.weight`, { min: 0, max: 1 }) : 1;
  const boneGroup = raw.boneGroup !== undefined ? nfc(raw.boneGroup).trim() : 'all';
  if (!BONE_GROUP_SET.has(boneGroup)) {
    throw makeError(400, `${label}.boneGroup "${boneGroup}" must be one of ${Object.keys(STICK_BONE_GROUPS).join(', ')}`);
  }
  const rawKfs = raw.keyframes === undefined ? [] : raw.keyframes;
  if (!Array.isArray(rawKfs) || rawKfs.length > MAX_KEYFRAMES_PER_LAYER) {
    throw makeError(400, `${label}.keyframes must be an array with <= ${MAX_KEYFRAMES_PER_LAYER} entries`);
  }
  const seenIds = new Set();
  const seenFrames = new Set();
  const keyframes = rawKfs.map((kf, idx) => {
    const valid = validateMotionKeyframe(kf, `${label}.keyframes[${idx}]`);
    if (seenIds.has(valid.id)) {
      throw makeError(400, `Duplicate keyframe id "${valid.id}" in layer "${id}"`);
    }
    if (seenFrames.has(valid.frame)) {
      throw makeError(400, `Duplicate keyframe frame ${valid.frame} in layer "${id}"`);
    }
    seenIds.add(valid.id);
    seenFrames.add(valid.frame);
    return valid;
  });
  keyframes.sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
  return { id, name, enabled, mode, weight, boneGroup, keyframes };
}

export function validateMotionClip(raw, label = 'clip') {
  assertObjectWithAllowedKeys(raw, CLIP_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const actionId = nfc(raw.actionId).trim();
  if (!ACTION_MAP.has(actionId)) {
    throw makeError(400, `${label}.actionId "${actionId}" is unknown; valid actions: ${BUILTIN_MOTION_ACTIONS.map((a) => a.id).join(', ')}`);
  }
  const defAction = ACTION_MAP.get(actionId);
  const name = nfc(raw.name ?? defAction.label).trim().slice(0, 80) || defAction.label;
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : true;
  const startFrame = raw.startFrame !== undefined ? assertNonNegInt(raw.startFrame, `${label}.startFrame`) : 0;
  const durationFrames = raw.durationFrames !== undefined
    ? assertPosInt(raw.durationFrames, `${label}.durationFrames`, 100_000)
    : defAction.defaultDurationFrames;
  const speed = raw.speed !== undefined ? assertFiniteNumber(raw.speed, `${label}.speed`, { min: 0.1, max: 8 }) : 1;
  const trimIn = raw.trimIn !== undefined ? assertFiniteNumber(raw.trimIn, `${label}.trimIn`, { min: 0, max: 0.99 }) : 0;
  const trimOut = raw.trimOut !== undefined ? assertFiniteNumber(raw.trimOut, `${label}.trimOut`, { min: trimIn + 0.01, max: 1 }) : 1;
  if (trimOut <= trimIn) {
    throw makeError(400, `${label}.trimOut (${trimOut}) must be > trimIn (${trimIn})`);
  }
  const loop = raw.loop !== undefined ? assertBoolean(raw.loop, `${label}.loop`) : false;
  const reverse = raw.reverse !== undefined ? assertBoolean(raw.reverse, `${label}.reverse`) : false;
  const blendInFrames = raw.blendInFrames !== undefined ? assertNonNegInt(raw.blendInFrames, `${label}.blendInFrames`, 3600) : 6;
  const blendOutFrames = raw.blendOutFrames !== undefined ? assertNonNegInt(raw.blendOutFrames, `${label}.blendOutFrames`, 3600) : 6;
  const weight = raw.weight !== undefined ? assertFiniteNumber(raw.weight, `${label}.weight`, { min: 0, max: 1 }) : 1;
  const mode = raw.mode !== undefined ? nfc(raw.mode).trim() : 'override';
  if (!LAYER_MODE_SET.has(mode)) {
    throw makeError(400, `${label}.mode must be 'override' or 'additive'`);
  }
  const boneGroup = raw.boneGroup !== undefined ? nfc(raw.boneGroup).trim() : 'all';
  if (!BONE_GROUP_SET.has(boneGroup)) {
    throw makeError(400, `${label}.boneGroup "${boneGroup}" must be one of ${Object.keys(STICK_BONE_GROUPS).join(', ')}`);
  }
  return {
    id,
    name,
    actionId,
    enabled,
    startFrame,
    durationFrames,
    speed,
    trimIn,
    trimOut,
    loop,
    reverse,
    blendInFrames,
    blendOutFrames,
    weight,
    mode,
    boneGroup,
  };
}

export function validatePoseEntry(raw, label = 'pose') {
  assertObjectWithAllowedKeys(raw, POSE_ENTRY_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const name = nfc(raw.name ?? id).trim().slice(0, 80) || id;
  const category = nfc(raw.category ?? 'Custom').trim().slice(0, 48) || 'Custom';
  const tagsRaw = raw.tags === undefined ? [] : raw.tags;
  if (!Array.isArray(tagsRaw) || tagsRaw.length > 16) {
    throw makeError(400, `${label}.tags must be an array with <= 16 strings`);
  }
  const tags = tagsRaw.map((t, i) => {
    if (typeof t !== 'string') throw makeError(400, `${label}.tags[${i}] must be a string`);
    return nfc(t).trim().slice(0, 32);
  }).filter(Boolean);
  const pose = validatePose(raw.pose ?? STICK_POSES.idle, `${label}.pose`, { allowPartial: false, strictHardLimits: true });
  const expression = raw.expression !== undefined ? nfc(raw.expression).trim() : 'neutral';
  if (!EXPRESSION_SET.has(expression)) {
    throw makeError(400, `${label}.expression "${expression}" must be one of ${CHARACTER_EXPRESSIONS.join(', ')}`);
  }
  const source = raw.source !== undefined ? nfc(raw.source).trim() : 'project';
  if (!POSE_SOURCE_SET.has(source)) {
    throw makeError(400, `${label}.source must be one of ${POSE_SOURCES.join(', ')}`);
  }
  return { id, name, category, tags, pose, expression, source };
}

export function validateCharacterEntry(raw, label = 'character') {
  assertObjectWithAllowedKeys(raw, CHAR_KEYS, label);
  const rigId = assertSafeId(raw.rigId || raw.id, `${label}.rigId`);
  const id = raw.id !== undefined ? assertSafeId(raw.id, `${label}.id`) : rigId;
  const name = nfc(raw.name ?? rigId).trim().slice(0, 80) || rigId;
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : true;
  const space = raw.space !== undefined ? nfc(raw.space).trim() : '2d';
  if (!SPACE_SET.has(space)) {
    throw makeError(400, `${label}.space must be one of ${MOTION_SPACES.join(', ')}`);
  }
  const facing = raw.facing !== undefined ? raw.facing : 1;
  if (facing !== 1 && facing !== -1) {
    throw makeError(400, `${label}.facing must be 1 or -1`);
  }
  const fps = raw.fps !== undefined ? raw.fps : 60;
  if (!VALID_FPS_SET.has(fps)) {
    throw makeError(400, `${label}.fps must be one of ${VALID_CHARACTER_FPS.join(', ')}`);
  }
  const expression = raw.expression !== undefined ? nfc(raw.expression).trim() : 'neutral';
  if (!EXPRESSION_SET.has(expression)) {
    throw makeError(400, `${label}.expression must be one of ${CHARACTER_EXPRESSIONS.join(', ')}`);
  }
  const jointConstraints = validateJointConstraints(raw.jointConstraints, `${label}.jointConstraints`);
  const basePose = clampPoseToConstraints(
    validatePose(raw.basePose ?? STICK_POSES.idle, `${label}.basePose`, { allowPartial: false }),
    jointConstraints,
    { fillDefaults: true },
  );
  const lookAt = validateLookAt(raw.lookAt, `${label}.lookAt`, { allowNullObject: false });
  const ikTargets = validateIkTargets(raw.ikTargets, `${label}.ikTargets`, { allowNullObject: false });

  const rawLayers = raw.layers === undefined ? [] : raw.layers;
  if (!Array.isArray(rawLayers) || rawLayers.length > MAX_LAYERS_PER_CHAR) {
    throw makeError(400, `${label}.layers must be an array with <= ${MAX_LAYERS_PER_CHAR} items`);
  }
  const seenLayerIds = new Set();
  const layers = rawLayers.map((l, idx) => {
    const valid = validateMotionLayer(l, `${label}.layers[${idx}]`);
    if (seenLayerIds.has(valid.id)) {
      throw makeError(400, `Duplicate layer id "${valid.id}" in character "${rigId}"`);
    }
    seenLayerIds.add(valid.id);
    return valid;
  });

  const rawClips = raw.clips === undefined ? [] : raw.clips;
  if (!Array.isArray(rawClips) || rawClips.length > MAX_CLIPS_PER_CHAR) {
    throw makeError(400, `${label}.clips must be an array with <= ${MAX_CLIPS_PER_CHAR} items`);
  }
  const seenClipIds = new Set();
  const clips = rawClips.map((c, idx) => {
    const valid = validateMotionClip(c, `${label}.clips[${idx}]`);
    if (seenClipIds.has(valid.id)) {
      throw makeError(400, `Duplicate clip id "${valid.id}" in character "${rigId}"`);
    }
    seenClipIds.add(valid.id);
    return valid;
  });

  const stateMachine = validateStateMachine(raw.stateMachine, `${label}.stateMachine`);
  const retargetSource = validateRetargetSource(raw.retargetSource, `${label}.retargetSource`);
  const behaviorIntent = validateBehaviorIntent(raw.behaviorIntent, `${label}.behaviorIntent`);
  const physicsBindings = validatePhysicsBindings(raw.physicsBindings, `${label}.physicsBindings`);

  return {
    id,
    rigId,
    name,
    enabled,
    space,
    facing,
    fps,
    expression,
    lookAt,
    basePose,
    jointConstraints,
    layers,
    clips,
    ikTargets,
    stateMachine,
    retargetSource,
    behaviorIntent,
    physicsBindings,
  };
}

export function validateMotionSidecar(raw) {
  assertSafeKeysDeep(raw, 'motion sidecar');
  assertObjectWithAllowedKeys(raw, TOP_KEYS, 'motion sidecar');
  if (raw.schema !== undefined && raw.schema !== MOTION_SCHEMA) {
    throw makeError(400, `Unsupported motion sidecar schema "${raw.schema}"; expected "${MOTION_SCHEMA}"`);
  }
  const seq = raw.seq === undefined ? 0 : assertNonNegInt(raw.seq, 'motion.seq', Number.MAX_SAFE_INTEGER);
  const enabled = raw.enabled === undefined ? false : assertBoolean(raw.enabled, 'motion.enabled');

  const rawChars = raw.characters === undefined ? [] : raw.characters;
  if (!Array.isArray(rawChars) || rawChars.length > MAX_CHARACTERS) {
    throw makeError(400, `motion.characters must be an array with <= ${MAX_CHARACTERS} items`);
  }
  const seenRigIds = new Set();
  const characters = rawChars.map((ch, idx) => {
    const valid = validateCharacterEntry(ch, `characters[${idx}]`);
    if (seenRigIds.has(valid.rigId)) {
      throw makeError(400, `Duplicate character rigId "${valid.rigId}"`);
    }
    seenRigIds.add(valid.rigId);
    return valid;
  });

  const rawPoses = raw.poses === undefined ? [] : raw.poses;
  if (!Array.isArray(rawPoses) || rawPoses.length > MAX_POSES) {
    throw makeError(400, `motion.poses must be an array with <= ${MAX_POSES} items`);
  }
  const seenPoseIds = new Set();
  const poses = rawPoses.map((p, idx) => {
    const valid = validatePoseEntry(p, `poses[${idx}]`);
    if (seenPoseIds.has(valid.id)) {
      throw makeError(400, `Duplicate pose id "${valid.id}"`);
    }
    seenPoseIds.add(valid.id);
    return valid;
  });

  return {
    schema: MOTION_SCHEMA,
    seq,
    enabled,
    characters,
    poses,
  };
}

export function buildBuiltinPoses() {
  return Object.entries(STICK_POSES).map(([key, pose]) => ({
    id: `builtin_${key}`,
    name: key.charAt(0).toUpperCase() + key.slice(1),
    category: 'Built-in',
    tags: ['builtin', key],
    pose: { ...pose },
    expression: key === 'jump' ? 'excited' : (key === 'point' ? 'curious' : (key === 'push' || key === 'climb' || key === 'brace' ? 'focused' : 'neutral')),
    source: 'builtin',
  }));
}

export function createDefaultCharacterEntry(rigId, opts = {}) {
  const safeId = assertSafeId(rigId, 'rigId');
  const constraints = opts.jointConstraints ? validateJointConstraints(opts.jointConstraints) : createDefaultJointConstraints();
  const basePose = clampPoseToConstraints(opts.basePose ?? STICK_POSES.idle, constraints, { fillDefaults: true });
  return validateCharacterEntry({
    id: opts.id || safeId,
    rigId: safeId,
    name: opts.name || safeId,
    enabled: opts.enabled !== false,
    space: opts.space || '2d',
    facing: opts.facing === -1 ? -1 : 1,
    fps: opts.fps ?? 60,
    expression: opts.expression || 'neutral',
    lookAt: opts.lookAt || { enabled: false, targetX: 0, targetY: 0, targetNodeId: '' },
    basePose,
    jointConstraints: constraints,
    layers: opts.layers || [],
    clips: opts.clips || [],
    ikTargets: opts.ikTargets || { handL: null, handR: null, footL: null, footR: null },
    stateMachine: opts.stateMachine ?? null,
    retargetSource: opts.retargetSource ?? null,
    behaviorIntent: opts.behaviorIntent ?? null,
    physicsBindings: opts.physicsBindings ?? [],
  });
}

export function createDefaultMotionSidecar(seq = 0) {
  return {
    schema: MOTION_SCHEMA,
    seq: Number.isInteger(seq) && seq >= 0 ? seq : 0,
    enabled: false,
    characters: [],
    poses: [],
  };
}

export function cloneMotionSidecar(doc) {
  const safe = validateMotionSidecar(doc);
  return JSON.parse(JSON.stringify(safe));
}

export function duplicateClip(clip, opts = {}) {
  const valid = validateMotionClip(clip, 'clip');
  const nextId = opts.id || `${valid.id}_copy`;
  const startFrame = opts.startFrame !== undefined ? opts.startFrame : valid.startFrame + valid.durationFrames;
  return validateMotionClip({
    ...valid,
    id: nextId,
    name: opts.name || `${valid.name} Copy`,
    startFrame,
  });
}

export function reverseClip(clip) {
  const valid = validateMotionClip(clip, 'clip');
  return validateMotionClip({
    ...valid,
    reverse: !valid.reverse,
  });
}

export function stretchClip(clip, opts = {}) {
  const valid = validateMotionClip(clip, 'clip');
  if (typeof opts === 'number') {
    const speed = clamp(opts, 0.1, 8);
    return validateMotionClip({ ...valid, speed });
  }
  const nextSpeed = opts.speed !== undefined ? clamp(opts.speed, 0.1, 8) : valid.speed;
  const nextDur = opts.durationFrames !== undefined ? Math.max(1, Math.round(opts.durationFrames)) : valid.durationFrames;
  return validateMotionClip({ ...valid, speed: nextSpeed, durationFrames: nextDur });
}

export function trimClip(clip, trimIn, trimOut) {
  const valid = validateMotionClip(clip, 'clip');
  return validateMotionClip({
    ...valid,
    trimIn,
    trimOut,
  });
}

function sampleActionAtU(actionDef, u) {
  const kfs = actionDef.keyframes;
  if (!kfs || kfs.length === 0) {
    return { pose: { ...STICK_POSES.idle }, expression: actionDef.expression || 'neutral' };
  }
  const cu = clamp(u, 0, 1);
  if (kfs.length === 1 || cu <= kfs[0].u) {
    return { pose: { ...kfs[0].pose }, expression: kfs[0].expression || actionDef.expression || 'neutral' };
  }
  const last = kfs[kfs.length - 1];
  if (cu >= last.u) {
    return { pose: { ...last.pose }, expression: last.expression || actionDef.expression || 'neutral' };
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
  const pose = {};
  for (const bone of STICK_POSE_BONE_KEYS) {
    pose[bone] = normZero(lerp(a.pose[bone], b.pose[bone], s));
  }
  const discreteKf = localT >= 1 ? b : a;
  return { pose, expression: discreteKf.expression || actionDef.expression || 'neutral' };
}

function applyWeightedPose(targetPose, sourcePose, weight, mode, boneGroup, basePose) {
  const groupBones = STICK_BONE_GROUPS[boneGroup] || STICK_POSE_BONE_KEYS;
  const w = clamp(weight, 0, 1);
  if (w <= 0) return;
  for (const bone of groupBones) {
    if (!Object.hasOwn(sourcePose, bone) || !Number.isFinite(sourcePose[bone])) continue;
    if (mode === 'additive') {
      const refVal = basePose && Number.isFinite(basePose[bone]) ? basePose[bone] : 0;
      targetPose[bone] = normZero(targetPose[bone] + w * (sourcePose[bone] - refVal));
    } else {
      targetPose[bone] = normZero(lerp(targetPose[bone], sourcePose[bone], w));
    }
  }
}

function evaluateCharacterStateMachine(charDoc, qFrame, sceneFps, explicitDurationFrames) {
  const sm = charDoc.stateMachine;
  const smFps = Number.isFinite(sm.fps) && sm.fps > 0 ? sm.fps : sceneFps;
  const defaultSpan = STATE_MACHINE_DEFAULTS.durationFrames;
  const effDuration = Number.isInteger(explicitDurationFrames) && explicitDurationFrames >= 1
    ? explicitDurationFrames
    : (Number.isInteger(sm.durationFrames) && sm.durationFrames >= 1
      ? sm.durationFrames
      : Math.max(defaultSpan, Math.ceil((qFrame + 1) / defaultSpan) * defaultSpan));
  const clips = Array.isArray(charDoc.clips) ? charDoc.clips : [];
  const sig = stableStringify({
    sm,
    sceneFps: smFps,
    durationFrames: effDuration,
    jointConstraints: charDoc.jointConstraints ?? null,
    clips,
    basePose: charDoc.basePose ?? null,
  });

  let machine = SM_MACHINE_CACHE.get(sig);
  if (machine) {
    // Refresh LRU recency order on cache hit.
    SM_MACHINE_CACHE.delete(sig);
    SM_MACHINE_CACHE.set(sig, machine);
  } else {
    const clipMap = new Map(clips.filter(Boolean).map((c) => [c.id, c]));
    const clipResolver = (clipId, localFrame, ctx) => {
      const clip = clipMap.get(clipId);
      if (!clip) return null;
      if (clip.enabled === false || clip.weight <= 0) {
        return { pose: null, pose3d: null, expression: null, skipped: true };
      }
      const actionDef = ACTION_MAP.get(clip.actionId);
      if (!actionDef) return null;
      const effDur = Math.max(1, clip.durationFrames ?? actionDef.defaultDurationFrames ?? 60);
      const speed = (clip.speed ?? 1) * (ctx?.speed ?? 1);
      const loop = ctx?.loop === false
        ? false
        : (clip.loop !== undefined ? Boolean(clip.loop) : Boolean(ctx?.loop ?? true));
      let rawU = (localFrame * speed) / effDur;
      rawU = loop ? (rawU - Math.floor(rawU)) : clamp(rawU, 0, 1);
      if (clip.reverse) rawU = 1 - rawU;
      const trimIn = clamp(clip.trimIn ?? 0, 0, 0.99);
      const trimOut = clamp(clip.trimOut ?? 1, trimIn + 0.01, 1);
      return sampleActionAtU(actionDef, lerp(trimIn, trimOut, rawU));
    };

    machine = createMotionStateMachine({
      ...sm,
      fps: smFps,
      durationFrames: effDuration,
      actions: BUILTIN_ACTIONS_DICT,
      clips: clipResolver,
      jointConstraints: charDoc.jointConstraints ?? null,
    });
    machine.bake();
    SM_MACHINE_CACHE.set(sig, machine);
    if (SM_MACHINE_CACHE.size > SM_MACHINE_CACHE_MAX) {
      const oldestKey = SM_MACHINE_CACHE.keys().next().value;
      SM_MACHINE_CACHE.delete(oldestKey);
    }
  }

  return machine.evaluateAtFrame(qFrame);
}

/**
 * Pure integer-frame character motion evaluator.
 * Strictly zero mutable state / frame-order accumulators -> forward & backward seek are bit-identical!
 */
export function evaluateMotionCharacterAtFrame(charDoc, frame = 0, opts = {}) {
  if (!charDoc || typeof charDoc !== 'object' || !charDoc.enabled) {
    return { active: false };
  }
  const sceneFps = Number.isFinite(opts.sceneFps) && opts.sceneFps > 0 ? opts.sceneFps : 60;
  const charFps = VALID_FPS_SET.has(charDoc.fps) ? charDoc.fps : 60;
  const rawFrame = Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : 0;
  const qFrame = charFps < sceneFps ? quantizeCharacterFrame(rawFrame, sceneFps, charFps) : rawFrame;

  const pose = { ...STICK_POSES.idle, ...(charDoc.basePose || {}) };
  let expression = charDoc.expression || 'neutral';
  let expressionOverridden = false;
  let facing = charDoc.facing === -1 ? -1 : 1;
  let lookAt = charDoc.lookAt
    ? { ...charDoc.lookAt }
    : { enabled: false, targetX: 0, targetY: 0, targetNodeId: '' };
  const ikTargets = charDoc.ikTargets
    ? {
        handL: charDoc.ikTargets.handL ? { ...charDoc.ikTargets.handL } : null,
        handR: charDoc.ikTargets.handR ? { ...charDoc.ikTargets.handR } : null,
        footL: charDoc.ikTargets.footL ? { ...charDoc.ikTargets.footL } : null,
        footR: charDoc.ikTargets.footR ? { ...charDoc.ikTargets.footR } : null,
      }
    : { handL: null, handR: null, footL: null, footR: null };

  // 1. Evaluate active Action Clips
  const clips = Array.isArray(charDoc.clips) ? charDoc.clips : [];
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    if (!clip || !clip.enabled || clip.weight <= 0) continue;
    const actionDef = ACTION_MAP.get(clip.actionId);
    if (!actionDef) continue;
    const effDur = Math.max(1, clip.durationFrames);
    const localF = qFrame - clip.startFrame;
    if (localF < 0 || localF >= effDur) continue;

    let rawU = (localF * clip.speed) / effDur;
    if (clip.loop) {
      rawU = rawU - Math.floor(rawU);
    } else {
      rawU = clamp(rawU, 0, 1);
    }
    if (clip.reverse) {
      rawU = 1 - rawU;
    }
    const trimIn = clamp(clip.trimIn ?? 0, 0, 0.99);
    const trimOut = clamp(clip.trimOut ?? 1, trimIn + 0.01, 1);
    const mappedU = lerp(trimIn, trimOut, rawU);

    let env = 1;
    if (clip.blendInFrames > 0 && localF < clip.blendInFrames) {
      env = Math.min(env, clamp(localF / clip.blendInFrames, 0, 1));
    }
    if (clip.blendOutFrames > 0 && effDur - 1 - localF < clip.blendOutFrames) {
      env = Math.min(env, clamp((effDur - 1 - localF) / clip.blendOutFrames, 0, 1));
    }

    const effW = clip.weight * env;
    if (effW <= 0) continue;
    const sample = sampleActionAtU(actionDef, mappedU);
    applyWeightedPose(pose, sample.pose, effW, clip.mode, clip.boneGroup, clip.mode === 'additive' ? STICK_POSES.idle : null);
    if (clip.mode === 'override' && effW >= 0.5 && sample.expression) {
      if (sample.expression !== 'neutral' || expression !== 'neutral') {
        expression = sample.expression;
        expressionOverridden = true;
      }
    }
  }

  // 1.5. Evaluate optional Wave 13 MotionStateMachine when explicitly enabled
  if (
    charDoc.stateMachine
    && charDoc.stateMachine.enabled === true
    && Array.isArray(charDoc.stateMachine.states)
    && charDoc.stateMachine.states.length > 0
  ) {
    const smRes = evaluateCharacterStateMachine(charDoc, qFrame, sceneFps, opts.durationFrames);
    if (smRes.hasExplicitPose !== false) {
      for (const bone of STICK_POSE_BONE_KEYS) {
        if (Number.isFinite(smRes.pose[bone])) {
          pose[bone] = normZero(smRes.pose[bone]);
        }
      }
    }
    if (smRes.hasExplicitExpression !== false && smRes.expression && EXPRESSION_SET.has(smRes.expression)) {
      if (smRes.expression !== 'neutral' || expression !== 'neutral') {
        expression = smRes.expression;
        expressionOverridden = true;
      }
    }
  }

  // 2. Evaluate Motion Layers & Keyframe Tracks
  const layers = Array.isArray(charDoc.layers) ? charDoc.layers : [];
  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i];
    if (!layer || !layer.enabled || layer.weight <= 0) continue;
    const kfs = Array.isArray(layer.keyframes) ? layer.keyframes : [];
    if (kfs.length === 0) continue;

    const sorted = kfs.length === 1 ? kfs : kfs.slice().sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
    let k0 = null;
    let k1 = null;
    let rawU = 0;
    let u = 0;
    if (qFrame <= sorted[0].frame) {
      k0 = sorted[0];
      k1 = sorted[0];
      rawU = 0;
      u = 0;
    } else if (qFrame >= sorted[sorted.length - 1].frame) {
      k0 = sorted[sorted.length - 1];
      k1 = sorted[sorted.length - 1];
      rawU = 0;
      u = 0;
    } else {
      for (let j = 0; j < sorted.length - 1; j += 1) {
        if (qFrame >= sorted[j].frame && qFrame <= sorted[j + 1].frame) {
          k0 = sorted[j];
          k1 = sorted[j + 1];
          const span = k1.frame - k0.frame;
          rawU = span > 0 ? clamp((qFrame - k0.frame) / span, 0, 1) : 0;
          const easeFn = resolveEasing(k1.easing || k0.easing || 'power3.inOut');
          u = easeFn(rawU);
          break;
        }
      }
    }
    if (!k0) continue;

    const groupBones = STICK_BONE_GROUPS[layer.boneGroup] || STICK_POSE_BONE_KEYS;
    const layerPose = {};
    for (const bone of groupBones) {
      const has0 = k0.pose && Object.hasOwn(k0.pose, bone);
      const has1 = k1 && k1.pose && Object.hasOwn(k1.pose, bone);
      if (!has0 && !has1) continue;
      if (layer.mode === 'additive') {
        const v0 = has0 ? k0.pose[bone] : 0;
        const v1 = has1 ? k1.pose[bone] : v0;
        layerPose[bone] = normZero(lerp(v0, v1, u));
      } else {
        const v0 = has0 ? k0.pose[bone] : pose[bone];
        const v1 = has1 ? k1.pose[bone] : v0;
        layerPose[bone] = normZero(lerp(v0, v1, u));
      }
    }

    const w = clamp(layer.weight, 0, 1);
    for (const bone of Object.keys(layerPose)) {
      if (layer.mode === 'additive') {
        pose[bone] = normZero(pose[bone] + w * layerPose[bone]);
      } else {
        pose[bone] = normZero(lerp(pose[bone], layerPose[bone], w));
      }
    }

    const discreteKf = (qFrame === k1.frame || rawU >= 1) ? k1 : k0;
    if (discreteKf.expression && EXPRESSION_SET.has(discreteKf.expression) && layer.mode === 'override' && w >= 0.5) {
      expression = discreteKf.expression;
      expressionOverridden = true;
    }
    if ((discreteKf.facing === 1 || discreteKf.facing === -1) && layer.mode === 'override' && w >= 0.5) {
      facing = discreteKf.facing;
    }
    if (discreteKf.lookAt && typeof discreteKf.lookAt === 'object' && layer.mode === 'override' && w >= 0.5) {
      lookAt = { ...discreteKf.lookAt };
    }
    if (((k0.ikTargets && typeof k0.ikTargets === 'object') || (k1?.ikTargets && typeof k1.ikTargets === 'object')) && layer.mode === 'override' && w >= 0.5) {
      for (const limb of STICK_IK_LIMBS) {
        const p0 = k0.ikTargets?.[limb] || null;
        const p1 = k1?.ikTargets?.[limb] || null;
        if (qFrame === k1.frame || rawU >= 1) {
          if (p1) ikTargets[limb] = { ...p1 };
        } else if (p0) {
          const endPt = p1 || p0;
          ikTargets[limb] = {
            x: normZero(lerp(p0.x, endPt.x, u)),
            y: normZero(lerp(p0.y, endPt.y, u)),
          };
        }
      }
    }
  }

  const clampedPose = clampPoseToConstraints(pose, charDoc.jointConstraints, { fillDefaults: true });

  return {
    active: true,
    rigId: charDoc.rigId,
    frame: qFrame,
    space: charDoc.space || '2d',
    fps: charFps,
    pose: clampedPose,
    expression,
    expressionOverridden,
    facing,
    lookAt,
    ikTargets,
  };
}

function wrapAngleRad(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * Analytical 2-bone IK helper producing constrained FK bone angles for a StickCharacterRig limb.
 */
export function solveRigIkWithConstraints(rig, limbName, targetLocalPt, jointConstraints = DEFAULT_JOINT_CONSTRAINTS) {
  if (!rig || typeof rig.getJointPositions !== 'function') {
    throw makeError(400, 'Valid StickCharacterRig instance is required for IK solving');
  }
  if (!STICK_IK_LIMBS.includes(limbName)) {
    throw makeError(400, `Unknown IK limb "${limbName}"`);
  }
  const f = rig.facing === -1 ? -1 : 1;
  const pts = rig.getJointPositions();
  const isArm = limbName === 'handL' || limbName === 'handR';
  const isLeft = limbName === 'handL' || limbName === 'footL';
  const rootName = isArm ? (isLeft ? 'shoulderL' : 'shoulderR') : (isLeft ? 'hipL' : 'hipR');
  const l1 = isArm ? rig.upperArmLength : rig.thighLength;
  const l2 = isArm ? rig.forearmLength : rig.shinLength;
  const bendDir = (isArm
    ? (isLeft ? rig.bendDirs?.armL ?? 1 : rig.bendDirs?.armR ?? 1)
    : (isLeft ? rig.bendDirs?.legL ?? -1 : rig.bendDirs?.legR ?? -1)) * f;

  const solved = solveTwoBoneIK(pts[rootName], targetLocalPt, l1, l2, bendDir);
  const partialPose = {};
  if (isArm) {
    const kUpper = isLeft ? 'shoulderL' : 'shoulderR';
    const kLower = isLeft ? 'elbowL' : 'elbowR';
    partialPose[kUpper] = normZero(wrapAngleRad(f * (Math.PI * 0.5 - solved.theta1)));
    partialPose[kLower] = normZero(wrapAngleRad(f * (solved.theta1 - solved.theta2)));
  } else {
    const kUpper = isLeft ? 'hipL' : 'hipR';
    const kLower = isLeft ? 'kneeL' : 'kneeR';
    partialPose[kUpper] = normZero(wrapAngleRad(f * (Math.PI * 0.5 - solved.theta1)));
    partialPose[kLower] = normZero(wrapAngleRad(f * (solved.theta2 - solved.theta1)));
  }
  const clampedPartial = clampPoseToConstraints(partialPose, jointConstraints, { fillDefaults: false });
  return {
    limb: limbName,
    pose: clampedPartial,
    solved,
  };
}

export function isStickCharacterRigNode(node) {
  return Boolean(
    node
    && typeof node === 'object'
    && node._joints
    && typeof node.setPose === 'function'
    && typeof node.getJointPositions === 'function'
    && node.pose
    && typeof node.pose === 'object',
  );
}

export function collectStageRigNodes(stage) {
  const out = [];
  if (!stage) return out;
  const seen = new WeakSet();
  const walk = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (isStickCharacterRigNode(node)) {
      out.push(node);
    }
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) walk(pn);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return out;
}

export function findStageNodeById(stage, nodeId) {
  const target = nfc(nodeId).trim();
  if (!stage || !target) return null;
  const seen = new WeakSet();
  const walk = (node) => {
    if (!node || seen.has(node)) return null;
    seen.add(node);
    const id1 = nfc(node.id).trim();
    const id2 = nfc(node.meta?.fremion?.nodeId).trim();
    if (id1 === target || id2 === target) return node;
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) {
        const hit = walk(pn);
        if (hit) return hit;
      }
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        const hit = walk(ch);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(stage.root) || walk(stage.hud) || null;
}

export function discoverStageCharacterRigs(stage) {
  const rigs = collectStageRigNodes(stage);
  return rigs.map((rig) => {
    const pts = rig.getJointPositions();
    const wm = typeof rig.getWorldMatrix === 'function' ? rig.getWorldMatrix() : [1, 0, 0, 1, rig.x ?? 0, rig.y ?? 0];
    const worldJoints = {};
    for (const name of STICK_JOINT_NAMES) {
      if (pts[name]) {
        worldJoints[name] = transformPoint(wm, pts[name].x, pts[name].y);
      }
    }
    return {
      rigId: nfc(rig.id),
      label: nfc(rig.meta?.label || rig.id),
      x: normZero(rig.x ?? 0),
      y: normZero(rig.y ?? 0),
      facing: rig.facing === -1 ? -1 : 1,
      fps: rig.characterFps ?? 60,
      expression: rig.expression || 'neutral',
      pose: { ...STICK_POSES.idle, ...(rig.pose || {}) },
      ikTargets: rig.ikTargets ? {
        handL: rig.ikTargets.handL ? { ...rig.ikTargets.handL } : null,
        handR: rig.ikTargets.handR ? { ...rig.ikTargets.handR } : null,
        footL: rig.ikTargets.footL ? { ...rig.ikTargets.footL } : null,
        footR: rig.ikTargets.footR ? { ...rig.ikTargets.footR } : null,
      } : { handL: null, handR: null, footL: null, footR: null },
      joints: worldJoints,
      sockets: [...STICK_PROP_SOCKETS],
      ikLimbs: [...STICK_IK_LIMBS],
      bounds: typeof rig.getWorldBounds === 'function' ? rig.getWorldBounds() : null,
    };
  });
}

function snapshotRigBase(rig) {
  if (!rig || BASE_RIG_SNAPSHOTS.has(rig)) return;
  const src = rig._initialState && typeof rig._initialState === 'object' ? rig._initialState : rig;
  const rawHeadLookCfg = src.headLookConfig ?? rig.headLookConfig ?? null;
  const rawIk = src.ikTargets ?? rig.ikTargets ?? null;
  BASE_RIG_SNAPSHOTS.set(rig, {
    pose: { ...STICK_POSES.idle, ...(src.pose || rig.pose || {}) },
    expression: src.expression ?? rig.expression ?? 'neutral',
    showExpression: src.showExpression !== undefined ? Boolean(src.showExpression) : Boolean(rig.showExpression),
    facing: src.facing === -1 ? -1 : (rig.facing === -1 ? -1 : 1),
    characterFps: src.characterFps ?? rig.characterFps ?? 60,
    fpsStep: src.fpsStep ?? rig.fpsStep ?? 60,
    ikTargets: {
      handL: rawIk?.handL ? { ...rawIk.handL } : null,
      handR: rawIk?.handR ? { ...rawIk.handR } : null,
      footL: rawIk?.footL ? { ...rawIk.footL } : null,
      footR: rawIk?.footR ? { ...rawIk.footR } : null,
    },
    headLookConfig: rawHeadLookCfg ? JSON.parse(JSON.stringify(rawHeadLookCfg)) : null,
    headLookNode: rig._initialHeadLookNode ?? rig._headLookNode ?? null,
  });
}

function restoreRigBase(rig) {
  if (!rig || !BASE_RIG_SNAPSHOTS.has(rig)) return false;
  const snap = BASE_RIG_SNAPSHOTS.get(rig);
  rig.pose = { ...snap.pose };
  rig.expression = snap.expression;
  rig.showExpression = snap.showExpression;
  rig.facing = snap.facing;
  rig.characterFps = snap.characterFps;
  rig.fpsStep = snap.fpsStep;
  rig.ikTargets = {
    handL: snap.ikTargets.handL ? { ...snap.ikTargets.handL } : null,
    handR: snap.ikTargets.handR ? { ...snap.ikTargets.handR } : null,
    footL: snap.ikTargets.footL ? { ...snap.ikTargets.footL } : null,
    footR: snap.ikTargets.footR ? { ...snap.ikTargets.footR } : null,
  };
  rig.headLookConfig = snap.headLookConfig ? JSON.parse(JSON.stringify(snap.headLookConfig)) : null;
  rig._headLookNode = snap.headLookNode ?? null;
  if (typeof rig._syncJointNodes === 'function' && typeof rig._solveJoints === 'function') {
    rig._syncJointNodes(rig._solveJoints());
  }
  BASE_RIG_SNAPSHOTS.delete(rig);
  return true;
}

export function restoreStageMotionBase(stage) {
  if (!stage) return false;
  let restored = false;
  for (const rig of collectStageRigNodes(stage)) {
    if (restoreRigBase(rig)) restored = true;
  }
  SIDECAR_ACTIVE_STAGES.delete(stage);
  return restored;
}

export function restoreStageMotionBaseIfActive(stage) {
  if (!stage || !SIDECAR_ACTIVE_STAGES.get(stage)) return false;
  return restoreStageMotionBase(stage);
}

/**
 * Apply validated `fremion.motion/v2` sidecar deterministically to all matching StickCharacterRig nodes.
 * Never mutates `_initialState` permanently; restores cleanly when disabled/inactive.
 */
export function applyMotionSidecar(stage, doc, frame = 0, opts = {}) {
  if (!stage) return { active: false, appliedCount: 0, characters: [] };
  if (!doc || typeof doc !== 'object') {
    restoreStageMotionBaseIfActive(stage);
    return { active: false, appliedCount: 0, characters: [] };
  }
  const safeDoc = validateMotionSidecar(doc);

  if (!safeDoc.enabled || safeDoc.characters.length === 0) {
    restoreStageMotionBaseIfActive(stage);
    return { active: false, appliedCount: 0, characters: [] };
  }

  const byRigId = new Map(safeDoc.characters.map((ch) => [ch.rigId, ch]));
  const rigs = collectStageRigNodes(stage);
  const applied = [];

  const stageDuration = [
    opts.durationFrames,
    stage?.durationInFrames,
    stage?.timeline?.durationInFrames,
    stage?.meta?.durationFrames,
  ].find((v) => Number.isInteger(v) && v >= 1);

  for (const rig of rigs) {
    const rid = nfc(rig.id);
    const altId = nfc(rig.meta?.fremion?.nodeId);
    const charDoc = byRigId.get(rid) || (altId ? byRigId.get(altId) : null);
    if (!charDoc || !charDoc.enabled) {
      restoreRigBase(rig);
      continue;
    }

    snapshotRigBase(rig);
    const snap = BASE_RIG_SNAPSHOTS.get(rig);
    const evalRes = evaluateMotionCharacterAtFrame(charDoc, frame, {
      sceneFps: opts.sceneFps ?? stage.fps ?? 60,
      ...(stageDuration !== undefined ? { durationFrames: stageDuration } : {}),
    });
    if (!evalRes.active) {
      restoreRigBase(rig);
      continue;
    }

    rig.facing = evalRes.facing;
    rig.characterFps = evalRes.fps;
    rig.fpsStep = evalRes.fps;

    const hasExprOverride = Boolean(evalRes.expressionOverridden || (charDoc.expression && charDoc.expression !== 'neutral'));
    rig.expression = hasExprOverride ? evalRes.expression : (snap?.expression ?? evalRes.expression);
    rig.showExpression = Boolean(snap?.showExpression || hasExprOverride);
    rig.pose = { ...evalRes.pose };

    const nextIkTargets = {
      handL: snap?.ikTargets?.handL ? { ...snap.ikTargets.handL } : null,
      handR: snap?.ikTargets?.handR ? { ...snap.ikTargets.handR } : null,
      footL: snap?.ikTargets?.footL ? { ...snap.ikTargets.footL } : null,
      footR: snap?.ikTargets?.footR ? { ...snap.ikTargets.footR } : null,
    };
    for (const limb of STICK_IK_LIMBS) {
      if (evalRes.ikTargets[limb]) {
        nextIkTargets[limb] = { ...evalRes.ikTargets[limb] };
      }
    }
    rig.ikTargets = nextIkTargets;

    if (evalRes.lookAt?.enabled && typeof rig.headLookAt === 'function') {
      const targetNode = evalRes.lookAt.targetNodeId
        ? findStageNodeById(stage, evalRes.lookAt.targetNodeId)
        : null;
      if (targetNode) {
        rig.headLookAt(targetNode);
      } else {
        rig.headLookAt({ x: evalRes.lookAt.targetX, y: evalRes.lookAt.targetY });
      }
    } else {
      rig.headLookConfig = snap?.headLookConfig ? JSON.parse(JSON.stringify(snap.headLookConfig)) : null;
      rig._headLookNode = snap?.headLookNode ?? null;
      if (typeof rig._syncJointNodes === 'function' && typeof rig._solveJoints === 'function') {
        rig._syncJointNodes(rig._solveJoints());
      }
    }

    applied.push({ rigId: rid, frame: evalRes.frame, space: evalRes.space, pose: evalRes.pose });
  }

  if (applied.length > 0) {
    SIDECAR_ACTIVE_STAGES.set(stage, true);
  } else {
    SIDECAR_ACTIVE_STAGES.delete(stage);
  }
  return { active: applied.length > 0, appliedCount: applied.length, characters: applied };
}

export function worldPointToRigLocal(rig, worldPt) {
  const inv = invertMatrix(rig.getWorldMatrix());
  if (!inv) {
    return { x: worldPt.x - (rig.x ?? 0), y: worldPt.y - (rig.y ?? 0) };
  }
  return transformPoint(inv, worldPt.x, worldPt.y);
}

export function mergeMotionPatch(currentDoc, patch) {
  const base = cloneMotionSidecar(currentDoc || createDefaultMotionSidecar(0));
  if (!isPlainObject(patch)) {
    throw makeError(400, 'Motion patch must be a plain object');
  }
  assertSafeKeysDeep(patch, 'motion patch');
  const allowed = new Set(['enabled', 'characters', 'poses']);
  for (const k of Object.keys(patch)) {
    if (!allowed.has(k)) throw makeError(400, `Unknown motion patch key "${k}"`);
  }
  if (patch.enabled !== undefined) base.enabled = assertBoolean(patch.enabled, 'patch.enabled');
  if (patch.characters !== undefined) {
    if (!Array.isArray(patch.characters)) throw makeError(400, 'patch.characters must be an array');
    const mergedChars = base.characters.slice();
    const indexByRig = new Map(mergedChars.map((c, idx) => [c.rigId, idx]));
    for (let i = 0; i < patch.characters.length; i += 1) {
      const incoming = patch.characters[i];
      if (!isPlainObject(incoming)) {
        throw makeError(400, `patch.characters[${i}] must be a plain object`);
      }
      const rid = nfc(incoming.rigId || incoming.id).trim();
      if (rid && indexByRig.has(rid)) {
        const idx = indexByRig.get(rid);
        const existing = mergedChars[idx];
        const nextCh = { ...existing, ...incoming };
        if (isPlainObject(incoming.basePose) && isPlainObject(existing.basePose)) {
          nextCh.basePose = { ...existing.basePose, ...incoming.basePose };
        }
        if (isPlainObject(incoming.jointConstraints) && isPlainObject(existing.jointConstraints)) {
          const mergedConstraints = { ...existing.jointConstraints };
          for (const bone of Object.getOwnPropertyNames(incoming.jointConstraints)) {
            const incC = incoming.jointConstraints[bone];
            const exC = existing.jointConstraints[bone];
            if (isPlainObject(incC) && isPlainObject(exC)) {
              mergedConstraints[bone] = { ...exC, ...incC };
            } else {
              mergedConstraints[bone] = incC;
            }
          }
          nextCh.jointConstraints = mergedConstraints;
        }
        if (isPlainObject(incoming.lookAt) && isPlainObject(existing.lookAt)) {
          nextCh.lookAt = { ...existing.lookAt, ...incoming.lookAt };
        }
        if (isPlainObject(incoming.ikTargets) && isPlainObject(existing.ikTargets)) {
          nextCh.ikTargets = { ...existing.ikTargets, ...incoming.ikTargets };
        }
        if (isPlainObject(incoming.behaviorIntent) && isPlainObject(existing.behaviorIntent)) {
          nextCh.behaviorIntent = { ...existing.behaviorIntent, ...incoming.behaviorIntent };
        }
        mergedChars[idx] = nextCh;
      } else {
        mergedChars.push(incoming);
        if (rid) indexByRig.set(rid, mergedChars.length - 1);
      }
    }
    base.characters = mergedChars;
  }
  if (patch.poses !== undefined) {
    if (!Array.isArray(patch.poses)) throw makeError(400, 'patch.poses must be an array');
    const mergedPoses = base.poses.slice();
    const indexById = new Map(mergedPoses.map((p, idx) => [p.id, idx]));
    for (let i = 0; i < patch.poses.length; i += 1) {
      const incoming = patch.poses[i];
      if (!isPlainObject(incoming)) {
        throw makeError(400, `patch.poses[${i}] must be a plain object`);
      }
      const pid = nfc(incoming.id).trim();
      if (pid && indexById.has(pid)) {
        const idx = indexById.get(pid);
        const existingPose = mergedPoses[idx];
        const nextPose = { ...existingPose, ...incoming };
        if (isPlainObject(incoming.pose) && isPlainObject(existingPose.pose)) {
          nextPose.pose = { ...existingPose.pose, ...incoming.pose };
        }
        mergedPoses[idx] = nextPose;
      } else {
        mergedPoses.push(incoming);
        if (pid) indexById.set(pid, mergedPoses.length - 1);
      }
    }
    base.poses = mergedPoses;
  }
  base.seq = (currentDoc?.seq ?? 0) + 1;
  return validateMotionSidecar(base);
}

export { roundNum };

export default {
  MOTION_SCHEMA,
  STICK_JOINT_NAMES,
  STICK_POSE_BONE_KEYS,
  STICK_BONE_GROUPS,
  STICK_IK_LIMBS,
  STICK_PROP_SOCKETS,
  STICK_POSES,
  CHARACTER_EXPRESSIONS,
  VALID_CHARACTER_FPS,
  HARD_JOINT_LIMITS,
  DEFAULT_JOINT_CONSTRAINTS,
  BUILTIN_MOTION_ACTIONS,
  STICK_SKELETON_EDGES,
  clampPoseToConstraints,
  mirrorPoseLR,
  validateJointConstraints,
  validateMotionKeyframe,
  validateMotionLayer,
  validateMotionClip,
  validatePoseEntry,
  validateCharacterEntry,
  validateMotionSidecar,
  validateStateMachine,
  validateRetargetSource,
  validateBehaviorIntent,
  validatePhysicsBindings,
  buildBuiltinPoses,
  createDefaultJointConstraints,
  createDefaultCharacterEntry,
  createDefaultMotionSidecar,
  cloneMotionSidecar,
  duplicateClip,
  reverseClip,
  stretchClip,
  trimClip,
  evaluateMotionCharacterAtFrame,
  solveRigIkWithConstraints,
  isStickCharacterRigNode,
  collectStageRigNodes,
  discoverStageCharacterRigs,
  applyMotionSidecar,
  restoreStageMotionBase,
  restoreStageMotionBaseIfActive,
  worldPointToRigLocal,
  mergeMotionPatch,
};

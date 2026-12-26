/**
 * W13-M4 (ADR-070): Split Browser/Node Video-to-Motion Pipeline Unit Suite
 *
 * CI job: `unit-matrix` (pure Node, ZERO Chrome/FFmpeg).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  STICK_POSE_BONE_KEYS,
  STICK_POSES,
  StickCharacterRig,
} from '../src/primitives/stick-character-rig.js';
import {
  VALID_CHARACTER_FPS,
} from '../src/primitives/stick-kinematics.js';
import {
  MEDIAPIPE_POSE_33_NAMES,
  DEFAULT_MEDIAPIPE_BONE_MAPPING,
  SAVITZKY_GOLAY_KERNELS,
  RETARGET_MAX_KEYFRAMES,
  RETARGET_HARD_JOINT_LIMITS,
  RETARGET_DEFAULT_JOINT_CONSTRAINTS,
  FOOT_LOCK_DIAGNOSTICS_SYMBOL,
  validateRetargetSidecarOptions,
  clampPoseToHardLimits,
  filterOneEuroSeries,
  applySavitzkyGolay,
  fillOcclusionGaps,
  detectFootContactWindows,
  lockFootContacts,
  retargetLandmarksToPose,
  simplifyKeyframesDouglasPeucker,
  extractSilhouetteFeaturesFromRgba,
  retargetPoseStreamToMotion,
  retargetSilhouetteStreamToMotion,
} from '../src/primitives/motion-retargeter.js';
import {
  VIDEO_EXTRACTOR_DEFAULTS,
  extractVideoMotionFeatures,
  extractVideoToMotionSidecar,
} from '../src/render/video-motion-extractor.js';
import {
  HARD_JOINT_LIMITS,
  DEFAULT_JOINT_CONSTRAINTS,
  MAX_KEYFRAMES_PER_LAYER,
  validateRetargetSource,
  validateMotionSidecar,
} from '../src/studio/w12/sidecars/motion-sidecar.js';
import { createPrng } from '../src/core/prng.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function buildMediaPipe33FromRig(rig, { z = 0, visibility = 0.99 } = {}) {
  const joints = rig._solveJoints();
  const arr = new Array(33).fill(null);
  const put = (name, pt) => {
    const idx = MEDIAPIPE_POSE_33_NAMES.indexOf(name);
    arr[idx] = { x: pt.x, y: pt.y, z, visibility };
  };
  put('nose', joints.head);
  put('left_shoulder', joints.shoulderL);
  put('right_shoulder', joints.shoulderR);
  put('left_elbow', joints.elbowL);
  put('right_elbow', joints.elbowR);
  put('left_wrist', joints.handL);
  put('right_wrist', joints.handR);
  put('left_hip', joints.hipL);
  put('right_hip', joints.hipR);
  put('left_knee', joints.kneeL);
  put('right_knee', joints.kneeR);
  put('left_ankle', joints.footL);
  put('right_ankle', joints.footR);
  return arr;
}

function buildGenericFromRig(rig) {
  const j = rig._solveJoints();
  return {
    pelvis: { x: j.pelvis.x, y: j.pelvis.y },
    torso: { x: j.torso.x, y: j.torso.y },
    head: { x: j.head.x, y: j.head.y },
    shoulderL: { x: j.shoulderL.x, y: j.shoulderL.y },
    elbowL: { x: j.elbowL.x, y: j.elbowL.y },
    handL: { x: j.handL.x, y: j.handL.y },
    shoulderR: { x: j.shoulderR.x, y: j.shoulderR.y },
    elbowR: { x: j.elbowR.x, y: j.elbowR.y },
    handR: { x: j.handR.x, y: j.handR.y },
    hipL: { x: j.hipL.x, y: j.hipL.y },
    kneeL: { x: j.kneeL.x, y: j.kneeL.y },
    footL: { x: j.footL.x, y: j.footL.y },
    hipR: { x: j.hipR.x, y: j.hipR.y },
    kneeR: { x: j.kneeR.x, y: j.kneeR.y },
    footR: { x: j.footR.x, y: j.footR.y },
  };
}

function stddev(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

describe('W13-M4: Constants, Sidecar Parity & Static Browser Safety', () => {
  it('exports exact frozen MediaPipe 33 names, bone mapping, SG kernels, and joint limits matching motion-sidecar.js', () => {
    assert.equal(Object.isFrozen(MEDIAPIPE_POSE_33_NAMES), true);
    assert.equal(MEDIAPIPE_POSE_33_NAMES.length, 33);
    assert.equal(MEDIAPIPE_POSE_33_NAMES[0], 'nose');
    assert.equal(MEDIAPIPE_POSE_33_NAMES[11], 'left_shoulder');
    assert.equal(MEDIAPIPE_POSE_33_NAMES[12], 'right_shoulder');
    assert.equal(MEDIAPIPE_POSE_33_NAMES[23], 'left_hip');
    assert.equal(MEDIAPIPE_POSE_33_NAMES[24], 'right_hip');
    assert.equal(MEDIAPIPE_POSE_33_NAMES[27], 'left_ankle');
    assert.equal(MEDIAPIPE_POSE_33_NAMES[28], 'right_ankle');
    assert.equal(MEDIAPIPE_POSE_33_NAMES[32], 'right_foot_index');
    assert.equal(new Set(MEDIAPIPE_POSE_33_NAMES).size, 33);

    assert.equal(Object.isFrozen(DEFAULT_MEDIAPIPE_BONE_MAPPING), true);
    const validatedSrc = validateRetargetSource({
      kind: 'video-pose',
      sourceRef: 'sample.mp4',
      confidenceMin: 0.5,
      fps: 30,
      mapping: { ...DEFAULT_MEDIAPIPE_BONE_MAPPING },
    });
    assert.deepEqual(validatedSrc.mapping, DEFAULT_MEDIAPIPE_BONE_MAPPING);

    assert.equal(RETARGET_MAX_KEYFRAMES, 512);
    assert.equal(RETARGET_MAX_KEYFRAMES, MAX_KEYFRAMES_PER_LAYER);
    assert.deepEqual(RETARGET_HARD_JOINT_LIMITS, HARD_JOINT_LIMITS);
    assert.deepEqual(RETARGET_DEFAULT_JOINT_CONSTRAINTS, DEFAULT_JOINT_CONSTRAINTS);

    // Exact integer-rational Savitzky-Golay kernel moments
    for (const [name, kernel] of Object.entries(SAVITZKY_GOLAY_KERNELS)) {
      assert.equal(Object.isFrozen(kernel), true, `${name} must be frozen`);
      assert.equal(Object.isFrozen(kernel.coeffs), true, `${name}.coeffs must be frozen`);
      assert.equal(Number.isInteger(kernel.denom), true);
      let sum = 0;
      let m2 = 0;
      const half = (kernel.coeffs.length - 1) >> 1;
      for (let i = 0; i < kernel.coeffs.length; i += 1) {
        const c = kernel.coeffs[i];
        const k = i - half;
        assert.equal(Number.isInteger(c), true, `${name} coeff must be integer`);
        sum += c;
        m2 += c * k * k;
      }
      assert.equal(sum, kernel.denom, `${name} coefficients must sum exactly to denom`);
      assert.equal(m2, 0, `${name} second moment must vanish for exact quadratic preservation`);
    }
  });

  it('keeps motion-retargeter browser-safe and isolates Node-only video-motion-extractor from index/primitives', async () => {
    const retargeterSrc = await fs.readFile(path.join(REPO_ROOT, 'src/primitives/motion-retargeter.js'), 'utf8');
    for (const forbidden of [
      /from\s+['"]node:/,
      /\.\.\/(?:studio|render)\//,
      /\bMath\.random\s*\(/,
      /\bDate\.now\s*\(/,
      /\bperformance\.now\s*\(/,
      /\bGeorgia\b/i,
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
    ]) {
      assert.equal(forbidden.test(retargeterSrc), false, `motion-retargeter.js violated ${forbidden}`);
    }

    const indexSrc = await fs.readFile(path.join(REPO_ROOT, 'src/index.js'), 'utf8');
    assert.equal(indexSrc.includes('video-motion-extractor'), false);

    const primFiles = (await fs.readdir(path.join(REPO_ROOT, 'src/primitives'))).filter((f) => f.endsWith('.js'));
    for (const f of primFiles) {
      const code = await fs.readFile(path.join(REPO_ROOT, 'src/primitives', f), 'utf8');
      assert.equal(code.includes('video-motion-extractor'), false, `${f} must not import video-motion-extractor`);
    }
  });

  it('clamps poses cleanly through HARD_JOINT_LIMITS and rejects malformed inputs', () => {
    const clamped = clampPoseToHardLimits({
      torsoTilt: 9.0,
      headTilt: -9.0,
      shoulderL: 4.5,
      elbowL: -0.9,
      shoulderR: -4.5,
      elbowR: 5.0,
      hipL: 5.0,
      kneeL: -2.0,
      hipR: -5.0,
      kneeR: 9.0,
    });
    assert.equal(clamped.torsoTilt, HARD_JOINT_LIMITS.torsoTilt.maxAngle);
    assert.equal(clamped.headTilt, HARD_JOINT_LIMITS.headTilt.minAngle);
    assert.equal(clamped.shoulderL, HARD_JOINT_LIMITS.shoulderL.maxAngle);
    assert.equal(clamped.elbowL, HARD_JOINT_LIMITS.elbowL.minAngle);
    assert.equal(clamped.shoulderR, HARD_JOINT_LIMITS.shoulderR.minAngle);
    assert.equal(clamped.elbowR, HARD_JOINT_LIMITS.elbowR.maxAngle);
    assert.equal(clamped.hipL, HARD_JOINT_LIMITS.hipL.maxAngle);
    assert.equal(clamped.kneeL, HARD_JOINT_LIMITS.kneeL.minAngle);
    assert.equal(clamped.hipR, HARD_JOINT_LIMITS.hipR.minAngle);
    assert.equal(clamped.kneeR, HARD_JOINT_LIMITS.kneeR.maxAngle);

    // Custom tighter constraint intersection
    const soft = clampPoseToHardLimits({ elbowL: 2.6 }, RETARGET_DEFAULT_JOINT_CONSTRAINTS);
    assert.equal(soft.elbowL, RETARGET_DEFAULT_JOINT_CONSTRAINTS.elbowL.maxAngle);

    assert.throws(() => clampPoseToHardLimits({ unknownBone: 0 }), RangeError);
    assert.throws(() => clampPoseToHardLimits({ elbowL: NaN }), RangeError);
    assert.throws(() => clampPoseToHardLimits({ elbowL: '1' }), TypeError);
    assert.throws(() => clampPoseToHardLimits({}, { elbowL: { minAngle: 2.0, maxAngle: 1.0 } }), RangeError);
    assert.throws(() => clampPoseToHardLimits(JSON.parse('{"__proto__":{"x":1}}')), RangeError);
  });
});

describe('W13-M4: One-Euro & Savitzky-Golay Deterministic Signal Filters', () => {
  it('suppresses stationary jitter while tracking high-velocity steps faster than pure low-pass', () => {
    const rng = createPrng(1337);
    const noisy = Array.from({ length: 120 }, () => 1.0 + (rng.next() * 2 - 1) * 0.12);
    const noisySnap = [...noisy];
    const filtered = filterOneEuroSeries(noisy, { fps: 60, minCutoff: 1.0, beta: 0.05, dCutoff: 1.0 });
    assert.deepEqual(noisy, noisySnap, 'filterOneEuroSeries must not mutate input');
    assert.deepEqual(
      filterOneEuroSeries(noisy, { fps: 60, minCutoff: 1.0, beta: 0.05, dCutoff: 1.0 }),
      filtered,
      'One-Euro must be bit-identical across runs',
    );
    assert.ok(stddev(filtered.slice(10)) < stddev(noisy.slice(10)) * 0.45);

    // High-velocity step response comparison: beta > 0 tracks faster than beta = 0
    const step = [...new Array(20).fill(0), ...new Array(20).fill(10)];
    const adaptive = filterOneEuroSeries(step, { fps: 60, minCutoff: 1.0, beta: 0.1, dCutoff: 1.0 });
    const staticLp = filterOneEuroSeries(step, { fps: 60, minCutoff: 1.0, beta: 0.0, dCutoff: 1.0 });
    assert.ok(adaptive[25] > staticLp[25], `Adaptive ${adaptive[25]} must track faster than static LP ${staticLp[25]}`);

    // Vec3 + metadata passthrough
    const vecs = [
      { x: 0, y: 1, z: 2, visibility: 0.9 },
      { x: 1, y: 2, z: 3, visibility: 0.8 },
    ];
    const outVecs = filterOneEuroSeries(vecs, { fps: 30 });
    assert.equal(outVecs[1].visibility, 0.8);
    assert.ok(Number.isFinite(outVecs[1].z));
    assert.deepEqual(filterOneEuroSeries([]), []);

    assert.throws(() => filterOneEuroSeries('bad'), TypeError);
    assert.throws(() => filterOneEuroSeries([0, NaN]), RangeError);
    assert.throws(() => filterOneEuroSeries([null]), TypeError);
    assert.throws(() => filterOneEuroSeries([0], { fps: 0 }), RangeError);
    assert.throws(() => filterOneEuroSeries([0], { minCutoff: -1 }), RangeError);
    assert.throws(() => filterOneEuroSeries([0], { beta: -0.1 }), RangeError);
    assert.throws(() => filterOneEuroSeries([{ x: 0, y: 0, z: 1 }, { x: 1, y: 1 }]), TypeError);
  });

  it('preserves cubic polynomials exactly on interior samples for w5, w7, and w9 and rejects invalid windows', () => {
    const poly = Array.from({ length: 24 }, (_, i) => 0.1 * i * i * i - 0.5 * i * i + 2.0 * i - 3.0);
    for (const w of [5, 7, 9]) {
      const half = (w - 1) >> 1;
      const smoothed = applySavitzkyGolay(poly, w);
      assert.equal(smoothed.length, poly.length);
      for (let i = half; i < poly.length - half; i += 1) {
        assert.ok(
          Math.abs(smoothed[i] - poly[i]) < 1e-10,
          `SG w${w} failed cubic preservation at i=${i}: ${smoothed[i]} vs ${poly[i]}`,
        );
      }
    }

    // Short array & vec preservation
    const shortVec = [{ x: 2, y: 5 }, { x: 2, y: 5 }, { x: 2, y: 5 }];
    const shortOut = applySavitzkyGolay(shortVec, 7);
    assert.equal(shortOut.length, 3);
    assert.ok(Math.abs(shortOut[1].x - 2) < 1e-12);
    assert.deepEqual(applySavitzkyGolay([], 5), []);

    for (const badW of [0, 3, 4, 6, 8, 11, -5, '5', NaN]) {
      assert.throws(() => applySavitzkyGolay([1, 2, 3], badW), RangeError, `Expected RangeError for windowSize=${badW}`);
    }
    assert.throws(() => applySavitzkyGolay('nope', 5), TypeError);
  });
});

describe('W13-M4: Occlusion Gaps & Anti-Skate Foot-Contact Locking', () => {
  it('interpolates interior gaps with non-uniform frames and holds leading/trailing gaps with provenance', () => {
    const frames = [
      { frame: 0, landmarks: { kneeL: null, hipL: { x: 10, y: 20, visibility: 0.9 } } },
      { frame: 2, landmarks: { kneeL: { x: 0, y: 0, visibility: 0.9 }, hipL: { x: 12, y: 20, visibility: 0.9 } } },
      { frame: 4, landmarks: { kneeL: { x: 999, y: 999, visibility: 0.1 }, hipL: { x: 14, y: 20, visibility: 0.9 } } },
      { frame: 10, landmarks: { kneeL: { x: 8, y: 16, visibility: 0.95 }, hipL: { x: 20, y: 20, visibility: 0.9 } } },
      { frame: 12, landmarks: { kneeL: null, hipL: { x: 22, y: 20, visibility: 0.9 } } },
    ];
    const snap = JSON.stringify(frames);
    const filled = fillOcclusionGaps(frames, { confidenceMin: 0.5 });
    assert.equal(JSON.stringify(frames), snap, 'fillOcclusionGaps must not mutate input');

    // Leading hold from frame 2
    assert.equal(filled[0].landmarks.kneeL.x, 0);
    assert.equal(filled[0].landmarks.kneeL.interpolated, true);
    assert.equal(filled[0].landmarks.kneeL.confidence, 0);

    // Non-uniform interpolation at frame 4 between 2 and 10 => u = (4-2)/(10-2) = 0.25
    assert.ok(Math.abs(filled[2].landmarks.kneeL.x - 2) < 1e-12);
    assert.ok(Math.abs(filled[2].landmarks.kneeL.y - 4) < 1e-12);
    assert.equal(filled[2].landmarks.kneeL.interpolated, true);
    assert.equal(filled[2].landmarks.kneeL.confidence, 0.1);

    // Observed preserved
    assert.equal(filled[3].landmarks.kneeL.interpolated, false);
    assert.equal(filled[3].landmarks.kneeL.confidence, 0.95);

    // Trailing hold from frame 10
    assert.equal(filled[4].landmarks.kneeL.x, 8);
    assert.equal(filled[4].landmarks.kneeL.y, 16);
    assert.equal(filled[4].landmarks.kneeL.interpolated, true);

    assert.throws(() => fillOcclusionGaps([
      { frame: 5, landmarks: {} },
      { frame: 2, landmarks: {} },
    ]), RangeError);
    assert.throws(() => fillOcclusionGaps([{ frame: 0, landmarks: [] }, { frame: 1, landmarks: {} }]), TypeError);
    assert.throws(() => fillOcclusionGaps([{ frame: 0, landmarks: {} }], { confidenceMin: 2 }), RangeError);
  });

  it('detects grounded foot windows and pins anchor coordinates with exact 0.00 px skate', () => {
    const track = [
      { frame: 0, x: 0, y: 80 },    // air
      { frame: 1, x: 10, y: 92 },   // air descending
      { frame: 2, x: 20.0, y: 100.0 },
      { frame: 3, x: 20.4, y: 100.1 },
      { frame: 4, x: 19.7, y: 99.9 },
      { frame: 5, x: 20.2, y: 100.0 },
      { frame: 6, x: 20.0, y: 100.0 },
      { frame: 7, x: 28.0, y: 94.0 },  // lift
      { frame: 8, x: 40.0, y: 80.0 },  // air
    ];
    const wins = detectFootContactWindows(track, { velocityThreshold: 1.0, minFrames: 3 });
    assert.equal(Object.isFrozen(wins), true);
    assert.equal(wins.length, 1);
    assert.equal(wins[0].startFrame, 2);
    assert.equal(wins[0].endFrame, 6);
    assert.equal(Object.isFrozen(wins[0]), true);

    const locked = lockFootContacts(track, wins, { releaseBlendFrames: 2 });
    let maxSkate = 0;
    for (const pt of locked) {
      if (pt.frame >= 2 && pt.frame <= 6) {
        assert.equal(pt.locked, true);
        const skate = Math.hypot(pt.x - wins[0].anchorX, pt.y - wins[0].anchorY);
        if (skate > maxSkate) maxSkate = skate;
      } else {
        assert.equal(pt.locked, false);
      }
    }
    assert.equal(maxSkate, 0, 'Locked contact window must exhibit exact 0.00 px skate');

    // Frame 7 smoothly released toward raw (28, 94) with residual from frame 6
    assert.equal(locked[8].x, 40.0);
    assert.equal(locked[8].y, 80.0);

    // Single-sample edge case with minFrames: 1
    const single = detectFootContactWindows([{ frame: 0, x: 5, y: 10 }], { minFrames: 1 });
    assert.equal(single.length, 1);

    assert.throws(() => detectFootContactWindows(track, { minFrames: 0 }), RangeError);
    assert.throws(() => lockFootContacts(track, [
      { startFrame: 2, endFrame: 5, anchorX: 0, anchorY: 0 },
      { startFrame: 4, endFrame: 7, anchorX: 0, anchorY: 0 },
    ]), RangeError);
    assert.throws(() => lockFootContacts(track, [
      { startFrame: 5, endFrame: 2, anchorX: 0, anchorY: 0 },
    ]), RangeError);
  });
});

describe('W13-M4: Exact FK Round-Trip Against StickCharacterRig._solveJoints()', () => {
  it('inverts all built-in STICK_POSES and custom asymmetric poses across facing +1 and -1 with < 1e-10 rad error', () => {
    const cases = [];
    for (const [poseName, pose] of Object.entries(STICK_POSES)) {
      cases.push({ label: `STICK_POSES.${poseName} f=+1`, pose, facing: 1 });
      cases.push({ label: `STICK_POSES.${poseName} f=-1`, pose, facing: -1 });
    }
    cases.push({
      label: 'custom asymmetric f=+1',
      pose: {
        torsoTilt: 0.42, headTilt: -0.35,
        shoulderL: -1.1, elbowL: 1.4,
        shoulderR: 2.3, elbowR: 0.55,
        hipL: -0.8, kneeL: 1.25,
        hipR: 0.95, kneeR: 0.35,
      },
      facing: 1,
    });
    cases.push({
      label: 'custom asymmetric f=-1',
      pose: {
        torsoTilt: -0.31, headTilt: 0.28,
        shoulderL: 2.6, elbowL: 0.15,
        shoulderR: -0.9, elbowR: 2.1,
        hipL: 0.65, kneeL: 1.9,
        hipR: -0.75, kneeR: 0.05,
      },
      facing: -1,
    });
    cases.push({
      label: 'pi boundary shoulderL f=+1',
      pose: { ...STICK_POSES.idle, shoulderL: Math.PI, elbowL: 0 },
      facing: 1,
    });

    let globalMaxAngleErr = 0;
    let globalMaxJointErr = 0;

    for (const tc of cases) {
      const expected = clampPoseToHardLimits(tc.pose, RETARGET_HARD_JOINT_LIMITS);
      const rig = new StickCharacterRig({ id: 'fk_src', facing: tc.facing, pose: expected });
      const mp33 = buildMediaPipe33FromRig(rig);
      const generic = buildGenericFromRig(rig);

      for (const [fmt, lm] of [['mediapipe33', mp33], ['generic', generic]]) {
        const res = retargetLandmarksToPose(lm, { facing: tc.facing, confidenceMin: 0.5 });
        for (const bone of STICK_POSE_BONE_KEYS) {
          const diffRaw = Math.abs(res.pose[bone] - expected[bone]);
          const diff = Math.min(diffRaw, Math.abs(diffRaw - 2 * Math.PI));
          if (diff > globalMaxAngleErr) globalMaxAngleErr = diff;
          assert.ok(diff < 1e-10, `${tc.label} (${fmt}) bone ${bone} error ${diff} >= 1e-10`);
        }

        // Re-inject into StickCharacterRig and compare exact solved joint positions
        const rigCheck = new StickCharacterRig({ id: 'fk_dst', facing: tc.facing, pose: res.pose });
        const jA = rig._solveJoints();
        const jB = rigCheck._solveJoints();
        for (const jName of Object.keys(jA)) {
          const jErr = Math.hypot(jA[jName].x - jB[jName].x, jA[jName].y - jB[jName].y);
          if (jErr > globalMaxJointErr) globalMaxJointErr = jErr;
          assert.ok(jErr < 1e-10, `${tc.label} (${fmt}) joint ${jName} error ${jErr}`);
        }
      }
    }

    assert.ok(globalMaxAngleErr < 1e-10, `Max FK angle error ${globalMaxAngleErr}`);
    assert.ok(globalMaxJointErr < 1e-10, `Max FK joint error ${globalMaxJointErr}`);

    // Error paths
    assert.throws(() => retargetLandmarksToPose([]), RangeError);
    assert.throws(() => retargetLandmarksToPose({}), RangeError);
    assert.throws(() => retargetLandmarksToPose({ head: { x: 0, y: 0 } }, { facing: 0 }), RangeError);
    assert.throws(() => retargetLandmarksToPose('bad'), TypeError);
    assert.throws(() => retargetLandmarksToPose(JSON.parse('{"__proto__":{"x":1}}')), RangeError);
  });
});

describe('W13-M4: Douglas-Peucker Adaptive Compression & Silhouette Moments', () => {
  it('eliminates collinear points, respects epsilon, and enforces <= 512 cap even on identical-epsilon sawtooth ties', () => {
    const collinear = Array.from({ length: 10 }, (_, frame) => ({
      frame,
      pose: { ...STICK_POSES.idle, torsoTilt: frame * 0.05 },
    }));
    const simple = simplifyKeyframesDouglasPeucker(collinear, { epsilon: 0 });
    assert.equal(simple.length, 2);
    assert.equal(simple[0].frame, 0);
    assert.equal(simple[1].frame, 9);

    // Dense 1,500-frame sinusoidal curve capped strictly <= 512
    const denseSin = Array.from({ length: 1500 }, (_, frame) => ({
      frame,
      pose: {
        ...STICK_POSES.idle,
        shoulderR: Math.sin(frame * 0.05) * 1.4,
        elbowR: 0.8 + Math.cos(frame * 0.07) * 0.6,
        hipL: Math.sin(frame * 0.08) * 0.9,
      },
    }));
    const compressed = simplifyKeyframesDouglasPeucker(denseSin, { epsilon: 0.001, maxKeyframes: RETARGET_MAX_KEYFRAMES });
    assert.ok(compressed.length <= 512 && compressed.length >= 2);
    assert.equal(compressed[0].frame, 0);
    assert.equal(compressed[compressed.length - 1].frame, 1499);

    // Pathological identical-height sawtooth tie (1,200 frames, cap 32)
    const sawtooth = Array.from({ length: 1200 }, (_, frame) => ({
      frame,
      pose: { ...STICK_POSES.idle, torsoTilt: frame % 2 === 0 ? 0.5 : -0.5 },
    }));
    const tied = simplifyKeyframesDouglasPeucker(sawtooth, { epsilon: 0.01, maxKeyframes: 32 });
    assert.ok(tied.length <= 32 && tied.length >= 2);
    assert.equal(tied[0].frame, 0);
    assert.equal(tied[tied.length - 1].frame, 1199);

    assert.throws(() => simplifyKeyframesDouglasPeucker([]), RangeError);
    assert.throws(() => simplifyKeyframesDouglasPeucker([
      { frame: 5, pose: {} },
      { frame: 5, pose: {} },
    ]), RangeError);
    assert.throws(() => simplifyKeyframesDouglasPeucker(collinear, { maxKeyframes: 513 }), RangeError);
    assert.throws(() => simplifyKeyframesDouglasPeucker(collinear, { maxKeyframes: 1 }), RangeError);
    assert.throws(() => simplifyKeyframesDouglasPeucker(collinear, { channels: ['bogus'] }), RangeError);
  });

  it('extracts deterministic RGBA silhouette centroids, bbox, principal axis tilt, and eccentricity', () => {
    const w = 40;
    const h = 40;
    const blank = new Uint8ClampedArray(w * h * 4);
    const emptyFeat = extractSilhouetteFeaturesFromRgba(blank, w, h);
    assert.deepEqual(emptyFeat, {
      count: 0,
      coverage: 0,
      centroidX: null,
      centroidY: null,
      bbox: null,
      principalAxisRad: 0,
      eccentricity: 0,
    });

    // Vertical bar centered near (20, 20)
    const bar = new Uint8ClampedArray(w * h * 4);
    for (let y = 5; y <= 35; y += 1) {
      for (let x = 18; x <= 22; x += 1) {
        const idx = (y * w + x) * 4;
        bar[idx] = 250; bar[idx + 1] = 250; bar[idx + 2] = 250; bar[idx + 3] = 255;
      }
    }
    const barFeat = extractSilhouetteFeaturesFromRgba(bar, w, h, { threshold: 50 });
    assert.equal(barFeat.count, 31 * 5);
    assert.equal(barFeat.centroidX, 20);
    assert.equal(barFeat.centroidY, 20);
    assert.deepEqual(barFeat.bbox, { x: 18, y: 5, width: 5, height: 31 });
    assert.ok(Math.abs(Math.abs(barFeat.principalAxisRad) - Math.PI * 0.5) < 1e-9);
    assert.ok(barFeat.eccentricity > 0.95);

    // Background subtraction mode
    const bg = new Uint8ClampedArray(w * h * 4);
    bg.fill(240);
    const fgDark = new Uint8ClampedArray(bg);
    for (let y = 10; y <= 14; y += 1) {
      for (let x = 8; x <= 12; x += 1) {
        const idx = (y * w + x) * 4;
        fgDark[idx] = 10; fgDark[idx + 1] = 10; fgDark[idx + 2] = 10; fgDark[idx + 3] = 255;
      }
    }
    const bgFeat = extractSilhouetteFeaturesFromRgba(fgDark, w, h, {
      mode: 'background',
      backgroundRgba: bg,
      threshold: 40,
    });
    assert.equal(bgFeat.centroidX, 10);
    assert.equal(bgFeat.centroidY, 12);

    assert.throws(() => extractSilhouetteFeaturesFromRgba(new Uint8Array(10), w, h), RangeError);
    assert.throws(() => extractSilhouetteFeaturesFromRgba([], w, h), TypeError);
    assert.throws(() => extractSilhouetteFeaturesFromRgba(blank, w, h, { mode: 'background' }), RangeError);
    assert.throws(() => extractSilhouetteFeaturesFromRgba(blank, w, h, { mode: 'background', backgroundRgba: [300, -10, 0] }), RangeError);
    assert.throws(() => extractSilhouetteFeaturesFromRgba(blank, w, h, { mode: 'background', backgroundRgba: [10, 20, 30, 256] }), RangeError);
    assert.throws(() => extractSilhouetteFeaturesFromRgba(blank, w, h, { threshold: 300 }), RangeError);
  });
});

describe('W13-M4: End-to-End fremion.motion/v2 Emission & Extractor Guardrails', () => {
  it('retargets a 700-frame MediaPipe 33 stream with gaps, jitter, NFC labels, and non-canonical fps into validated fremion.motion/v2', () => {
    const rng = createPrng(2026);
    const frames = [];
    for (let f = 0; f < 700; f += 1) {
      const wave = Math.sin(f * 0.04) * 0.8;
      const pose = {
        ...STICK_POSES.idle,
        torsoTilt: 0.08 + Math.sin(f * 0.03) * 0.12,
        shoulderR: 0.6 + wave,
        elbowR: 0.4 + Math.abs(wave) * 0.5,
      };
      if (f === 0) pose.shoulderL = Math.PI; // boundary test for roundBoneAngleSafe!
      const rig = new StickCharacterRig({ id: 'src', facing: 1, pose });
      const lm = buildMediaPipe33FromRig(rig, { visibility: 0.95 });
      // Inject deterministic jitter + occlusion gaps
      for (let i = 0; i < lm.length; i += 1) {
        if (!lm[i]) continue;
        lm[i] = { ...lm[i], x: lm[i].x + (rng.next() * 2 - 1) * 0.5, y: lm[i].y + (rng.next() * 2 - 1) * 0.5 };
      }
      if (f >= 15 && f <= 18) lm[16] = null; // occluded right_wrist
      if (f === 40) lm[14] = { x: 9999, y: 9999, visibility: 0.05 }; // low-confidence spike
      frames.push({ frame: f, landmarks: lm });
    }

    const doc = retargetPoseStreamToMotion(
      { fps: 25, frames },
      {
        rigId: 'actor_vn',
        name: 'Nhân vật thử nghiệm'.normalize('NFD'),
        layerName: 'Chuyển động video'.normalize('NFD'),
        sourceRef: 'điệu-múa.mp4'.normalize('NFD'),
        epsilon: 0.005,
        savitzkyGolay: 7,
      },
    );

    const validated = validateMotionSidecar(doc);
    assert.equal(validated.schema, 'fremion.motion/v2');
    assert.equal(validated.seq, 1);
    assert.equal(validated.enabled, true);
    assert.equal(validated.poses.length, 0);
    assert.equal(validated.characters.length, 1);
    const ch = validated.characters[0];
    assert.equal(ch.rigId, 'actor_vn');
    assert.equal(ch.name, 'Nhân vật thử nghiệm'.normalize('NFC'));
    assert.equal(ch.layers[0].name, 'Chuyển động video'.normalize('NFC'));
    assert.equal(ch.retargetSource.sourceRef, 'điệu-múa.mp4'.normalize('NFC'));
    assert.equal(ch.retargetSource.kind, 'video-pose');
    assert.equal(ch.retargetSource.fps, 25);
    assert.ok(VALID_CHARACTER_FPS.includes(ch.fps));
    assert.equal(ch.fps, 24);
    assert.ok(ch.layers[0].keyframes.length >= 2 && ch.layers[0].keyframes.length <= 512);

    assert.throws(() => retargetPoseStreamToMotion({ fps: 0, frames }), RangeError);
    assert.throws(() => retargetPoseStreamToMotion({ fps: 30, frames: [] }), RangeError);
    assert.throws(() => retargetPoseStreamToMotion({ fps: 30, frames }, { savitzkyGolay: 3 }), RangeError);
    assert.throws(() => retargetPoseStreamToMotion({ fps: 30, frames }, { mapping: { nose: 'invalidSocket' } }), RangeError);

    // Explicit foot-lock branch inside retargetPoseStreamToMotion (planted feet, shifting hips)
    const stanceFrames = Array.from({ length: 12 }, (_, frame) => ({
      frame,
      landmarks: {
        pelvis: { x: 0, y: -5 + Math.sin(frame * 0.5) * 4 },
        torso: { x: 0, y: -61 + Math.sin(frame * 0.5) * 4 },
        head: { x: 0, y: -87 + Math.sin(frame * 0.5) * 4 },
        shoulderL: { x: 0, y: -61 }, elbowL: { x: -12, y: -35 }, handL: { x: -8, y: -5 },
        shoulderR: { x: 0, y: -61 }, elbowR: { x: 12, y: -35 }, handR: { x: 8, y: -5 },
        hipL: { x: 0, y: -5 + Math.sin(frame * 0.5) * 4 },
        kneeL: { x: -8, y: 36 },
        footL: { x: -12 + (frame % 2 === 0 ? 0.3 : -0.3), y: 74 },
        hipR: { x: 0, y: -5 + Math.sin(frame * 0.5) * 4 },
        kneeR: { x: 8, y: 36 },
        footR: { x: 12 + (frame % 2 === 0 ? -0.3 : 0.3), y: 74 },
      },
    }));
    const stanceDoc = retargetPoseStreamToMotion(
      { fps: 30, frames: stanceFrames },
      {
        oneEuro: false,
        savitzkyGolay: false,
        facing: 1,
        epsilon: 0,
        footLock: { velocityThreshold: 2.0, floorTolerance: 5, minFrames: 3 },
      },
    );
    const stanceValid = validateMotionSidecar(stanceDoc);
    assert.ok(stanceValid.characters[0].layers[0].keyframes.length >= 2);
  });

  it('retargets silhouette streams deterministically with facing inference and validates extractor bounds', async () => {
    const leftStream = {
      sourceRef: 'walk-left.mp4',
      width: 160,
      height: 90,
      fps: 30,
      frames: Array.from({ length: 45 }, (_, frame) => ({
        frame,
        coverage: 0.12,
        centroidX: 120 - frame * 2,
        centroidY: 45,
        principalAxisRad: Math.PI * 0.5 - 0.15,
        eccentricity: 0.9,
        velocityX: frame === 0 ? 0 : -2,
        velocityY: 0,
        speed: frame === 0 ? 0 : 2,
      })),
    };
    const sidecar = retargetSilhouetteStreamToMotion(leftStream, { rigId: 'walker_l' });
    const validated = validateMotionSidecar(sidecar);
    assert.equal(validated.characters[0].facing, -1);
    assert.equal(validated.characters[0].retargetSource.kind, 'video-pose');
    assert.ok(validated.characters[0].layers[0].keyframes.length >= 2);
    assert.ok(validated.characters[0].layers[0].keyframes.length <= 512);

    // Extractor defaults & pre-spawn bound rejections
    assert.equal(VIDEO_EXTRACTOR_DEFAULTS.maxWidth, 160);
    assert.equal(VIDEO_EXTRACTOR_DEFAULTS.maxHeight, 90);
    assert.equal(VIDEO_EXTRACTOR_DEFAULTS.maxFrames, 300);

    const ac = new AbortController();
    ac.abort(new Error('pre-aborted'));
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { signal: ac.signal }), /pre-aborted/);
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { maxWidth: 321 }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { maxHeight: 181 }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { maxFrames: 601 }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { targetFps: 0 }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { targetFps: 61 }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures(''), TypeError);

    const missing = path.join(os.tmpdir(), 'fremion-definitely-missing-w13m4.mp4');
    await assert.rejects(() => extractVideoMotionFeatures(missing));
  });

  it('covers inferFacing branches, scale-invariant default footLock, negative-knee flip, releaseBlendFrames, dominantFacing majority, and pre-spawn extractor validation', async () => {
    // All inferFacing priority branches: left foot -> right foot -> nose-ear -> nose-shoulder -> default +1
    assert.equal(retargetLandmarksToPose({ left_heel: { x: 10, y: 0 }, left_foot_index: { x: 5, y: 0 }, head: { x: 0, y: -10 } }).facing, -1);
    assert.equal(retargetLandmarksToPose({ right_heel: { x: 10, y: 0 }, right_foot_index: { x: 2, y: 0 }, head: { x: 0, y: -10 } }).facing, -1);
    assert.equal(retargetLandmarksToPose({ nose: { x: 2, y: 0 }, left_ear: { x: 10, y: 0 }, right_ear: { x: 8, y: 0 } }).facing, -1);
    assert.equal(retargetLandmarksToPose({ head: { x: 2, y: 0 }, torso: { x: 10, y: 0 } }).facing, -1);
    assert.equal(retargetLandmarksToPose({ head: { x: 5, y: 0 }, torso: { x: 5, y: 50 } }).facing, 1);

    // Single-frame stream & all-zero-visibility rejection
    const singleDoc = retargetPoseStreamToMotion({
      fps: 30,
      frames: [{ frame: 0, landmarks: { head: { x: 0, y: -80 }, torso: { x: 0, y: -56 }, pelvis: { x: 0, y: 0 } } }],
    });
    assert.equal(validateMotionSidecar(singleDoc).characters[0].layers[0].keyframes.length, 1);
    assert.throws(() => retargetPoseStreamToMotion({
      fps: 30,
      frames: [{ frame: 0, landmarks: { head: { x: 1, y: 2, visibility: 0 }, torso: { x: 1, y: 10, visibility: 0 } } }],
    }), RangeError);

    // Normalized [0, 1] translating walk cycle must NOT be locked in place by default footLock
    const normFrames = Array.from({ length: 30 }, (_, frame) => {
      const x = 0.2 + (frame / 29) * 0.6;
      return {
        frame,
        landmarks: {
          pelvis: { x, y: 0.5 }, torso: { x, y: 0.3 }, head: { x, y: 0.2 },
          hipL: { x, y: 0.5 }, kneeL: { x: x + 0.02, y: 0.65 }, footL: { x, y: 0.8 },
        },
      };
    });
    const normLocked = retargetPoseStreamToMotion({ fps: 30, frames: normFrames }, { oneEuro: false, savitzkyGolay: false, epsilon: 0 });
    const normUnlocked = retargetPoseStreamToMotion({ fps: 30, frames: normFrames }, { oneEuro: false, savitzkyGolay: false, epsilon: 0, footLock: false });
    assert.deepEqual(
      normLocked.characters[0].layers[0].keyframes,
      normUnlocked.characters[0].layers[0].keyframes,
      'Normalized [0, 1] rapid foot motion must not trigger pixel-scale default footLock',
    );

    // Negative raw knee exceeding minAngle (-0.1) during footLock must flip to anatomical bend (+1) and hit anchor
    const thighLen = 42;
    const shinLen = 40;
    const thA0 = Math.PI * 0.5 - 0.04;
    const shA0 = thA0 - 0.08;
    const footX0 = thighLen * Math.cos(thA0) + shinLen * Math.cos(shA0);
    const footY0 = thighLen * Math.sin(thA0) + shinLen * Math.sin(shA0);
    const negKneeFrames = Array.from({ length: 10 }, (_, frame) => {
      const hipY = frame < 3 ? 0 : 12;
      const hipA = Math.PI * 0.5 - 0.02;
      return {
        frame,
        landmarks: {
          pelvis: { x: 0, y: hipY }, torso: { x: 0, y: hipY - 56 }, head: { x: 0, y: hipY - 82 },
          hipL: { x: 0, y: hipY },
          kneeL: { x: thighLen * Math.cos(hipA), y: hipY + thighLen * Math.sin(hipA) },
          footL: { x: footX0 + (frame % 2) * 0.2, y: footY0 },
        },
      };
    });
    const negKneeDoc = retargetPoseStreamToMotion(
      { fps: 30, frames: negKneeFrames },
      { oneEuro: false, savitzkyGolay: false, facing: 1, epsilon: 0, footLock: { velocityThreshold: 2.0, floorTolerance: 5, minFrames: 3 } },
    );
    const lastKf = negKneeDoc.characters[0].layers[0].keyframes.at(-1);
    assert.ok(lastKf.pose.kneeL > 0, `Expected anatomical positive knee bend after flip, got ${lastKf.pose.kneeL}`);
    const medS = Math.hypot(
      footX0 - thighLen * Math.cos(Math.PI * 0.5 - 0.02),
      footY0 - (12 + thighLen * Math.sin(Math.PI * 0.5 - 0.02)),
    );
    const recThA = Math.PI * 0.5 - lastKf.pose.hipL;
    const recShA = recThA + lastKf.pose.kneeL;
    const recErr = Math.hypot(
      thighLen * Math.cos(recThA) + medS * Math.cos(recShA) - (footX0 + 0.1),
      12 + thighLen * Math.sin(recThA) + medS * Math.sin(recShA) - footY0,
    );
    assert.ok(recErr < 0.05, `Expected locked foot anchor error < 0.05 px after knee flip, got ${recErr}`);

    // releaseBlendFrames must smoothly decay end-of-window delta without knee spikes
    const releaseFrames = Array.from({ length: 12 }, (_, frame) => {
      const stance = frame <= 5;
      const fx = stance ? (frame % 2) * 1.5 : 10 + (frame - 6) * 8;
      const fy = stance ? 76 : 70 - (frame - 6) * 5;
      return {
        frame,
        landmarks: {
          pelvis: { x: 0, y: 0 }, torso: { x: 0, y: -56 }, head: { x: 0, y: -82 },
          hipL: { x: 0, y: 0 }, kneeL: { x: fx * 0.5 + 3, y: fy * 0.5 }, footL: { x: fx, y: fy },
        },
      };
    });
    const rel0 = retargetPoseStreamToMotion({ fps: 30, frames: releaseFrames }, { oneEuro: false, savitzkyGolay: false, epsilon: 0, facing: 1, footLock: { velocityThreshold: 3, minFrames: 3, releaseBlendFrames: 0 } });
    const rel4 = retargetPoseStreamToMotion({ fps: 30, frames: releaseFrames }, { oneEuro: false, savitzkyGolay: false, epsilon: 0, facing: 1, footLock: { velocityThreshold: 3, minFrames: 3, releaseBlendFrames: 4 } });
    const rel0F6 = rel0.characters[0].layers[0].keyframes.find((k) => k.frame === 6);
    const rel4F6 = rel4.characters[0].layers[0].keyframes.find((k) => k.frame === 6);
    const rel0F9 = rel0.characters[0].layers[0].keyframes.find((k) => k.frame === 9);
    const rel4F9 = rel4.characters[0].layers[0].keyframes.find((k) => k.frame === 9);
    const rel0F10 = rel0.characters[0].layers[0].keyframes.find((k) => k.frame === 10);
    const rel4F10 = rel4.characters[0].layers[0].keyframes.find((k) => k.frame === 10);
    const d6 = Math.abs(rel4F6.pose.hipL - rel0F6.pose.hipL);
    const d9 = Math.abs(rel4F9.pose.hipL - rel0F9.pose.hipL);
    assert.ok(d6 > 1e-3, `releaseBlendFrames must smoothly blend leg FK angles at frame 6 (got d6=${d6})`);
    assert.ok(d9 < d6, `releaseBlendFrames delta must decay smoothly (d9=${d9} >= d6=${d6})`);
    assert.ok(Math.abs(rel4F9.pose.kneeL - rel0F9.pose.kneeL) < 0.25, `releaseBlendFrames must not spike kneeL at frame 9 (${rel4F9.pose.kneeL} vs ${rel0F9.pose.kneeL})`);
    assert.equal(rel4F10.pose.hipL, rel0F10.pose.hipL);

    // Majority-vote dominantFacing (frame 0 faces +1, frames 1..10 face -1)
    const majFrames = Array.from({ length: 11 }, (_, frame) => {
      const dir = frame === 0 ? 1 : -1;
      return {
        frame,
        landmarks: {
          pelvis: { x: 0, y: 0 }, torso: { x: 0, y: -56 }, head: { x: 0, y: -82 },
          left_heel: { x: 0, y: 76 }, left_foot_index: { x: dir * 10, y: 76 },
          hipL: { x: 0, y: 0 }, kneeL: { x: dir * 4, y: 38 }, footL: { x: 0, y: 76 },
        },
      };
    });
    const majDoc = retargetPoseStreamToMotion({ fps: 30, frames: majFrames }, { oneEuro: false, savitzkyGolay: false, footLock: false });
    assert.equal(majDoc.characters[0].facing, -1);

    // Pre-spawn extractor validation & extractVideoToMotionSidecar strict opts check
    await assert.rejects(() => extractVideoToMotionSidecar('nonexistent.mp4', 'bad-opts'), TypeError);
    await assert.rejects(() => extractVideoToMotionSidecar('nonexistent.mp4', []), TypeError);
    await assert.rejects(() => extractVideoMotionFeatures('nonexistent.mp4', { mode: 'background' }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures('nonexistent.mp4', { mode: 'background', backgroundRgba: [300, 0, 0] }), RangeError);
  });

  it('closes all 15 QA findings: contiguous-run smoothing, custom mapping, up-front validation, provenance, scale-aware footLock, diagnostics, mod-PI unwrap, surrogate slicing, fallbackPose, oneEuro.fps, and alpha diff', async () => {
    const hasLoneSurrogate = (s) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

    // [HIGH #1] Non-uniform frame gaps partitioned into contiguous runs for One-Euro & SG5 (pose + silhouette)
    const runA = Array.from({ length: 5 }, (_, i) => ({
      frame: i,
      landmarks: {
        pelvis: { x: 0, y: 0 },
        torso: { x: 0, y: -50 },
        head: { x: i * 1.5, y: -80 },
      },
    }));
    const runB = Array.from({ length: 5 }, (_, i) => ({
      frame: 50 + i,
      landmarks: {
        pelvis: { x: 0, y: 0 },
        torso: { x: 0, y: -50 },
        head: { x: 100 + i * 2.5, y: -80 },
      },
    }));
    const poseGapOpts = { oneEuro: { minCutoff: 1.0, beta: 0.05 }, savitzkyGolay: 5, footLock: false, epsilon: 0 };
    const poseCombined = retargetPoseStreamToMotion({ fps: 30, frames: [...runA, ...runB] }, poseGapOpts);
    const poseOnlyA = retargetPoseStreamToMotion({ fps: 30, frames: runA }, poseGapOpts);
    const poseOnlyB = retargetPoseStreamToMotion({ fps: 30, frames: runB }, poseGapOpts);
    assert.deepEqual(
      poseCombined.characters[0].layers[0].keyframes.slice(0, 5).map((k) => k.pose),
      poseOnlyA.characters[0].layers[0].keyframes.map((k) => k.pose),
      'Run A must not be polluted by Run B across non-uniform gap',
    );
    assert.deepEqual(
      poseCombined.characters[0].layers[0].keyframes.slice(5).map((k) => k.pose),
      poseOnlyB.characters[0].layers[0].keyframes.map((k) => k.pose),
      'Run B must start with fresh One-Euro state and isolated SG5 window',
    );

    const silRunA = Array.from({ length: 5 }, (_, i) => ({
      frame: i, coverage: 0.1, centroidX: 20 + i * 3, centroidY: 45,
      principalAxisRad: 1.4, eccentricity: 0.8, velocityX: 3, velocityY: 0, speed: 3,
    }));
    const silRunB = Array.from({ length: 5 }, (_, i) => ({
      frame: 40 + i, coverage: 0.1, centroidX: 140 - i * 4, centroidY: 45,
      principalAxisRad: 1.8, eccentricity: 0.8, velocityX: 3, velocityY: 0, speed: 3,
    }));
    const silOpts = { oneEuro: { minCutoff: 1.0, beta: 0.05 }, savitzkyGolay: 5, epsilon: 0, facing: 1 };
    const silCombined = retargetSilhouetteStreamToMotion({ fps: 30, width: 160, height: 90, frames: [...silRunA, ...silRunB] }, silOpts);
    const silOnlyA = retargetSilhouetteStreamToMotion({ fps: 30, width: 160, height: 90, frames: silRunA }, silOpts);
    const silOnlyB = retargetSilhouetteStreamToMotion({ fps: 30, width: 160, height: 90, frames: silRunB }, silOpts);
    assert.deepEqual(
      silCombined.characters[0].layers[0].keyframes.slice(0, 5).map((k) => k.pose),
      silOnlyA.characters[0].layers[0].keyframes.map((k) => k.pose),
    );
    // Run B pose includes continuous stridePhase from frame 4, so verify smoothing did not leak torsoTilt jump from Run A's principalAxisRad:
    const silBNoFilter = retargetSilhouetteStreamToMotion(
      { fps: 30, width: 160, height: 90, frames: [...silRunA, ...silRunB] },
      { oneEuro: false, savitzkyGolay: false, epsilon: 0, facing: 1 },
    );
    const silBFirstTorso = silCombined.characters[0].layers[0].keyframes[5].pose.torsoTilt;
    const silBFirstRaw = silBNoFilter.characters[0].layers[0].keyframes[5].pose.torsoTilt;
    assert.ok(Math.abs(silBFirstTorso - silBFirstRaw) < 0.05, `Run B start torsoTilt ${silBFirstTorso} bled from Run A (raw ${silBFirstRaw})`);
    assert.equal(silOnlyB.characters[0].layers[0].keyframes.length, 5);

    // [HIGH #2] Custom-ONLY opts.mapping in retargetLandmarksToPose() & retargetPoseStreamToMotion() (including footLock)
    const refPose = clampPoseToHardLimits(STICK_POSES.push, RETARGET_HARD_JOINT_LIMITS);
    const rigRef = new StickCharacterRig({ id: 'map_ref', facing: 1, pose: refPose });
    const jRef = rigRef._solveJoints();
    const customMap = {
      m_pelvis: 'pelvis', m_torso: 'torso', m_head: 'head',
      m_shL: 'shoulderL', m_elL: 'elbowL', m_haL: 'handL',
      m_shR: 'shoulderR', m_elR: 'elbowR', m_haR: 'handR',
      m_hiL: 'hipL', m_knL: 'kneeL', m_ftL: 'footL',
      m_hiR: 'hipR', m_knR: 'kneeR', m_ftR: 'footR',
    };
    const customOnlyLm = {
      m_pelvis: jRef.pelvis, m_torso: jRef.torso, m_head: jRef.head,
      m_shL: jRef.shoulderL, m_elL: jRef.elbowL, m_haL: jRef.handL,
      m_shR: jRef.shoulderR, m_elR: jRef.elbowR, m_haR: jRef.handR,
      m_hiL: jRef.hipL, m_knL: jRef.kneeL, m_ftL: jRef.footL,
      m_hiR: jRef.hipR, m_knR: jRef.kneeR, m_ftR: jRef.footR,
    };
    const mappedRes = retargetLandmarksToPose(customOnlyLm, { facing: 1, mapping: customMap });
    for (const bone of STICK_POSE_BONE_KEYS) {
      assert.ok(Math.abs(mappedRes.pose[bone] - refPose[bone]) < 1e-10, `Custom-mapped bone ${bone} mismatch`);
    }
    // Custom key takes priority BEFORE canonical fallback when both exist
    const precedenceRes = retargetLandmarksToPose(
      { pelvis: { x: 0, y: 0 }, torso: { x: 0, y: -50 }, head: { x: 999, y: -80 }, m_head: { x: 0, y: -80 } },
      { facing: 1, mapping: { m_head: 'head' } },
    );
    assert.ok(Math.abs(precedenceRes.pose.headTilt) < 1e-10, 'Custom-mapped m_head must take priority over canonical head');
    // Explicitly remapped canonical source key must NOT leak into its original bone fallback slot
    const noLeakRes = retargetLandmarksToPose(
      {
        left_hip: { x: 50, y: -50 },
        pelvis: { x: 0, y: 0 },
        elbowL: { x: 50, y: -10 },
        kneeL: { x: 0, y: 40 },
        footL: { x: 0, y: 80 },
      },
      { facing: 1, mapping: { left_hip: 'shoulderL' } },
    );
    assert.ok(Math.abs(noLeakRes.pose.hipL) < 1e-10, `Remapped left_hip leaked into hipL fallback (${noLeakRes.pose.hipL})`);
    assert.ok(Math.abs(noLeakRes.pose.shoulderL) < 1e-10, `Expected left_hip mapped to shoulderL to point straight down (${noLeakRes.pose.shoulderL})`);
    const swapOccludedRes = retargetLandmarksToPose(
      {
        pelvis: { x: 0, y: 0 },
        left_shoulder: { x: 0, y: -50 },
        right_shoulder: null,
        elbowL: { x: 30, y: -50 },
        elbowR: { x: 0, y: -20 },
      },
      { facing: 1, mapping: { left_shoulder: 'shoulderR', right_shoulder: 'shoulderL' } },
    );
    assert.ok(Math.abs(swapOccludedRes.pose.shoulderR) < 1e-10, 'Swapped left_shoulder must drive shoulderR');
    assert.equal(swapOccludedRes.pose.shoulderL, STICK_POSES.idle.shoulderL, 'Occluded right_shoulder must not fall back to remapped left_shoulder');
    // Stream with ONLY custom-mapped keys succeeds and runs footLock cleanly
    const customStream = Array.from({ length: 6 }, (_, frame) => ({
      frame,
      landmarks: {
        ...customOnlyLm,
        m_ftL: { x: jRef.footL.x + (frame % 2) * 0.2, y: jRef.footL.y },
        m_hiL: { x: jRef.hipL.x, y: jRef.hipL.y + (frame >= 3 ? 4 : 0) },
      },
    }));
    const customDoc = retargetPoseStreamToMotion(
      { fps: 30, frames: customStream },
      { mapping: customMap, oneEuro: false, savitzkyGolay: false, facing: 1, epsilon: 0, footLock: { velocityThreshold: 2, floorTolerance: 5, minFrames: 3 } },
    );
    assert.deepEqual(validateMotionSidecar(customDoc).characters[0].retargetSource.mapping, customMap);
    const customDocNoLock = retargetPoseStreamToMotion(
      { fps: 30, frames: customStream },
      { mapping: customMap, oneEuro: false, savitzkyGolay: false, facing: 1, epsilon: 0, footLock: false },
    );
    assert.notDeepEqual(
      customDoc.characters[0].layers[0].keyframes.at(-1).pose,
      customDocNoLock.characters[0].layers[0].keyframes.at(-1).pose,
      'Custom-mapped keys must participate in footLock',
    );
    // Silhouette provenance mapping accepted & invalid target rejected
    const silMapStream = { fps: 30, width: 160, height: 90, frames: silRunA };
    const silMapDoc = retargetSilhouetteStreamToMotion(silMapStream, { mapping: { body_axis: 'torsoTilt' } });
    assert.deepEqual(validateMotionSidecar(silMapDoc).characters[0].retargetSource.mapping, { body_axis: 'torsoTilt' });
    assert.throws(() => retargetSilhouetteStreamToMotion(silMapStream, { mapping: { body_axis: 'nope' } }), RangeError);

    // [MEDIUM #3] Pre-spawn validateRetargetSidecarOptions & extractVideoToMotionSidecar rejections
    assert.throws(() => validateRetargetSidecarOptions({ maxKeyframes: 999 }), RangeError);
    const badSidecarCases = [
      [{ maxKeyframes: 999 }, RangeError],
      [{ rigId: 'bad id!' }, RangeError],
      [{ layerId: '../escape' }, RangeError],
      [{ savitzkyGolay: 3 }, RangeError],
      [{ expression: 'nope' }, RangeError],
      [{ space: '4d' }, RangeError],
      [{ easing: 'nonexistentEase' }, Error],
      [{ confidenceMin: 1.5 }, RangeError],
      [{ epsilon: -0.1 }, RangeError],
      [{ jointConstraints: { elbowL: { minAngle: 2, maxAngle: 1 } } }, RangeError],
      [{ mapping: { nose: 'invalid' } }, RangeError],
      [{ facing: 0 }, RangeError],
      [{ characterFps: 17 }, RangeError],
      [{ seq: -1 }, RangeError],
      [{ oneEuro: { minCutoff: -1 } }, RangeError],
      [{ footLock: { minFrames: 0 } }, RangeError],
      [{ onFootLockDiagnostic: 'not-a-fn' }, TypeError],
    ];
    for (const [badOpts, errCtor] of badSidecarCases) {
      await assert.rejects(() => extractVideoToMotionSidecar('definitely-not-on-disk.mp4', badOpts), errCtor);
    }

    // [MEDIUM #4] Unconditional up-front oneEuro & footLock validation on 1-frame streams
    const onePoseFrame = { fps: 30, frames: [{ frame: 0, landmarks: { head: { x: 0, y: -80 }, torso: { x: 0, y: -50 } } }] };
    const oneSilFrame = { fps: 30, width: 100, height: 100, frames: [silRunA[0]] };
    for (const [badOpts, errCtor] of [
      [{ oneEuro: 'bad' }, TypeError],
      [{ oneEuro: null }, TypeError],
      [{ oneEuro: { minCutoff: -1 } }, RangeError],
      [{ oneEuro: { beta: -0.2 } }, RangeError],
      [{ oneEuro: { dCutoff: 0 } }, RangeError],
      [{ oneEuro: { fps: 0 } }, RangeError],
      [{ footLock: [] }, TypeError],
      [{ footLock: null }, TypeError],
      [{ footLock: { minFrames: 0 } }, RangeError],
      [{ footLock: { velocityThreshold: -1 } }, RangeError],
      [{ footLock: { floorTolerance: NaN } }, RangeError],
      [{ footLock: { floorY: 'bad' } }, TypeError],
      [{ footLock: { releaseBlendFrames: -1 } }, RangeError],
    ]) {
      assert.throws(() => retargetPoseStreamToMotion(onePoseFrame, badOpts), errCtor);
      assert.throws(() => retargetSilhouetteStreamToMotion(oneSilFrame, badOpts), errCtor);
    }

    // [MEDIUM #5] fillOcclusionGaps duplicate frames, bad-coord provenance, and all-missing sanitization
    assert.throws(() => fillOcclusionGaps([{ frame: 2, landmarks: {} }, { frame: 2, landmarks: {} }]), RangeError);
    const badCoordFilled = fillOcclusionGaps([
      { frame: 0, landmarks: { k: { x: 1, y: 2, visibility: 0.9 } } },
      { frame: 1, landmarks: { k: { x: NaN, y: Infinity, z: NaN, visibility: 0.99 } } },
      { frame: 2, landmarks: { k: { x: 3, y: 6, visibility: 0.9 } } },
    ]);
    assert.equal(badCoordFilled[1].landmarks.k.x, 2);
    assert.equal(badCoordFilled[1].landmarks.k.y, 4);
    assert.equal(badCoordFilled[1].landmarks.k.confidence, 0);
    assert.equal(badCoordFilled[1].landmarks.k.interpolated, true);
    assert.equal(Object.hasOwn(badCoordFilled[1].landmarks.k, 'visibility'), false);

    const allMissingFilled = fillOcclusionGaps([
      { frame: 0, landmarks: { k: { x: NaN, y: 5, z: Infinity, visibility: 0.95 } } },
      { frame: 1, landmarks: { k: { x: 1, y: 2, visibility: 0.1 } } },
    ], { confidenceMin: 0.5 });
    assert.equal(allMissingFilled[0].landmarks.k.x, null);
    assert.equal(allMissingFilled[0].landmarks.k.y, 5);
    assert.equal(allMissingFilled[0].landmarks.k.z, null);
    assert.equal(allMissingFilled[0].landmarks.k.confidence, 0);
    assert.equal(allMissingFilled[0].landmarks.k.interpolated, false);
    assert.equal(Object.hasOwn(allMissingFilled[0].landmarks.k, 'visibility'), false);
    assert.equal(allMissingFilled[1].landmarks.k.confidence, 0);
    assert.equal(allMissingFilled[1].landmarks.k.interpolated, false);
    // z: undefined treated identically to absent z (does not coerce to null or strip visibility)
    const zUndefFilled = fillOcclusionGaps([
      { frame: 0, landmarks: { k: { x: 1, y: 2, z: undefined, visibility: 0.1 } } },
    ], { confidenceMin: 0.5 });
    assert.equal(Object.hasOwn(zUndefFilled[0].landmarks.k, 'z'), false);
    assert.equal(zUndefFilled[0].landmarks.k.visibility, 0.1);
    assert.equal(zUndefFilled[0].landmarks.k.confidence, 0);
    assert.equal(zUndefFilled[0].landmarks.k.interpolated, false);

    // [MEDIUM #6 & LOW #14] Non-plain opts, probeTimeoutMs, pre-probe backgroundRgba length, darkForeground type
    for (const badObj of [new Date(), new Map(), [], 'bad']) {
      await assert.rejects(() => extractVideoMotionFeatures('x.mp4', badObj), TypeError);
      await assert.rejects(() => extractVideoToMotionSidecar('x.mp4', badObj), TypeError);
    }
    for (const badTimeout of [0, -1, NaN, Infinity, 1.5, 'bad', 120_001]) {
      await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { probeTimeoutMs: badTimeout }), RangeError);
    }
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { mode: 'background', backgroundRgba: new Uint8Array(0) }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { mode: 'auto', backgroundRgba: new Uint8Array(10) }), RangeError);
    await assert.rejects(() => extractVideoMotionFeatures('x.mp4', { darkForeground: 'yes' }), TypeError);

    // [MEDIUM #7] Direct detectFootContactWindows scale-aware default velocityThreshold
    const normFastWalk = Array.from({ length: 10 }, (_, frame) => ({ frame, x: frame * 0.1, y: 0.8 }));
    assert.equal(detectFootContactWindows(normFastWalk).length, 0, 'Normalized [0, 1] 0.1/frame walk must not lock');
    const normWalkWithStance = [
      { frame: 0, x: 0.1, y: 0.65 }, { frame: 1, x: 0.2, y: 0.72 },
      { frame: 2, x: 0.3, y: 0.80 }, { frame: 3, x: 0.301, y: 0.80 }, { frame: 4, x: 0.302, y: 0.80 },
      { frame: 5, x: 0.45, y: 0.70 }, { frame: 6, x: 0.65, y: 0.65 },
    ];
    const normWins = detectFootContactWindows(normWalkWithStance);
    assert.equal(normWins.length, 1);
    assert.equal(normWins[0].startFrame, 2);
    assert.equal(normWins[0].endFrame, 4);
    const pxStationary = [
      { frame: 0, x: 200.0, y: 500.0 },
      { frame: 1, x: 200.8, y: 500.2 },
      { frame: 2, x: 200.1, y: 499.8 },
      { frame: 3, x: 200.5, y: 500.1 },
    ];
    assert.equal(detectFootContactWindows(pxStationary).length, 1, 'Pixel-scale < 2px stationary jitter must lock');

    // [MEDIUM #8] Alternate knee sign under tight hip constraints & residual diagnostics when unreachable
    const tL = 42;
    const sL = 40;
    const hipTestA = 0.3;
    const kneeTestA = 0.4; // positive knee gives hip = +0.3 (let's clamp hipL maxAngle below +0.3 so -1 knee wins!)
    const fThA = Math.PI * 0.5 - hipTestA;
    const fShA = fThA + kneeTestA;
    const fxA = tL * Math.cos(fThA) + sL * Math.cos(fShA);
    const fyA = tL * Math.sin(fThA) + sL * Math.sin(fShA);
    const altKneeFrames = Array.from({ length: 5 }, (_, frame) => ({
      frame,
      landmarks: {
        pelvis: { x: 0, y: 0 }, torso: { x: 0, y: -56 }, head: { x: 0, y: -82 },
        hipL: { x: 0, y: 0 },
        kneeL: { x: tL * Math.cos(fThA), y: tL * Math.sin(fThA) },
        footL: { x: fxA, y: fyA },
      },
    }));
    const tightAltConstraints = {
      hipL: { minAngle: -1.8, maxAngle: 0.05 },
      kneeL: { minAngle: -0.1, maxAngle: 2.55 },
    };
    const altDiags = [];
    const altDoc = retargetPoseStreamToMotion(
      { fps: 30, frames: altKneeFrames },
      {
        oneEuro: false, savitzkyGolay: false, facing: 1, epsilon: 0,
        jointConstraints: tightAltConstraints,
        footLock: { velocityThreshold: 2, floorTolerance: 5, minFrames: 3 },
        onFootLockDiagnostic: (d) => {
          altDiags.push(d);
          assert.equal(Object.isFrozen(d), true, 'Diagnostic payload must be frozen');
          assert.throws(() => { d.residual = 0; }, TypeError);
        },
      },
    );
    assert.ok(altDoc[FOOT_LOCK_DIAGNOSTICS_SYMBOL].length >= 1, 'Expected residual diagnostics under tight unreachable constraints');
    assert.equal(altDiags.length, altDoc[FOOT_LOCK_DIAGNOSTICS_SYMBOL].length);
    assert.ok(altDiags[0].residual > 1, `Expected meaningful residual > 1 px, got ${altDiags[0].residual}`);
    validateMotionSidecar(altDoc); // non-enumerable symbol must not break sidecar validation!

    // [MEDIUM #8b] Verify alternate knee sign (-1) actually beats (+1) when hipL allows -1 solution inside kneeMinAngle
    const thNeg = Math.PI * 0.5 - (-0.05);
    const shNeg = thNeg - 0.06; // knee = -0.06 (inside hard limit [-0.1, 2.75])
    const fxNeg = tL * Math.cos(thNeg) + sL * Math.cos(shNeg);
    const fyNeg = tL * Math.sin(thNeg) + sL * Math.sin(shNeg);
    const altSolvableFrames = Array.from({ length: 4 }, (_, frame) => ({
      frame,
      landmarks: {
        pelvis: { x: 0, y: 0 }, torso: { x: 0, y: -56 }, head: { x: 0, y: -82 },
        hipL: { x: 0, y: 0 },
        kneeL: { x: tL * Math.cos(Math.PI * 0.5 - 0.01), y: tL * Math.sin(Math.PI * 0.5 - 0.01) },
        footL: { x: fxNeg, y: fyNeg },
      },
    }));
    const solvableDiags = [];
    const solvableDoc = retargetPoseStreamToMotion(
      { fps: 30, frames: altSolvableFrames },
      {
        oneEuro: false, savitzkyGolay: false, facing: 1, epsilon: 0,
        jointConstraints: { hipL: { minAngle: -1.8, maxAngle: -0.02 }, kneeL: { minAngle: -0.1, maxAngle: 2.55 } },
        footLock: { velocityThreshold: 2, floorTolerance: 5, minFrames: 3 },
        onFootLockDiagnostic: (d) => solvableDiags.push(d),
      },
    );
    const skf = solvableDoc.characters[0].layers[0].keyframes[0].pose;
    assert.ok(skf.kneeL < 0 && skf.kneeL >= -0.1, `Expected alternate negative knee inside [-0.1, 0], got ${skf.kneeL}`);
    assert.equal(solvableDiags.length, 0, 'Alternate knee sign reaching anchor must emit zero residual diagnostics');

    // [LOW #10] Silhouette principalAxisRad mod-PI unwrap across 0, +/-PI/2, and exact -PI/2 vertical bar
    const flipStream = {
      fps: 30, width: 160, height: 90,
      frames: [
        { frame: 0, principalAxisRad: 0.01, eccentricity: 1, velocityX: 0, speed: 0 },
        { frame: 1, principalAxisRad: -0.01, eccentricity: 1, velocityX: 0, speed: 0 },
        { frame: 2, principalAxisRad: 0.02, eccentricity: 1, velocityX: 0, speed: 0 },
      ],
    };
    const flipDoc = retargetSilhouetteStreamToMotion(flipStream, { oneEuro: false, savitzkyGolay: false, epsilon: 0, facing: 1 });
    const fKfs = flipDoc.characters[0].layers[0].keyframes;
    assert.ok(Math.abs(fKfs[1].pose.torsoTilt - fKfs[0].pose.torsoTilt) < 0.05, `principalAxisRad jump across 0: ${fKfs[0].pose.torsoTilt} -> ${fKfs[1].pose.torsoTilt}`);

    const pi2Stream = {
      fps: 30, width: 160, height: 90,
      frames: [
        { frame: 0, principalAxisRad: -Math.PI * 0.5, eccentricity: 1, velocityX: 0, speed: 0 },
        { frame: 1, principalAxisRad: Math.PI * 0.5 - 0.01, eccentricity: 1, velocityX: 0, speed: 0 },
        { frame: 2, principalAxisRad: -Math.PI * 0.5 + 0.01, eccentricity: 1, velocityX: 0, speed: 0 },
      ],
    };
    const pi2Doc = retargetSilhouetteStreamToMotion(pi2Stream, { oneEuro: false, savitzkyGolay: false, epsilon: 0, facing: 1 });
    const pKfs = pi2Doc.characters[0].layers[0].keyframes;
    assert.ok(Math.abs(pKfs[0].pose.torsoTilt) < 0.01, `Exact -PI/2 vertical bar must have ~0 tilt, got ${pKfs[0].pose.torsoTilt}`);
    assert.ok(Math.abs(pKfs[2].pose.torsoTilt - pKfs[1].pose.torsoTilt) < 0.05);

    // [LOW #11] UTF-16 surrogate-pair-safe slicing surviving validateMotionSidecar() intact
    const surrDoc = retargetPoseStreamToMotion(onePoseFrame, {
      name: `${'a'.repeat(79)}😀tail`,
      layerName: `${'b'.repeat(78)}😀tail`,
      sourceRef: `${'c'.repeat(259)}😀tail`,
      mapping: { [`${'k'.repeat(63)}😀`]: 'head' },
    });
    const surrValidated = validateMotionSidecar(surrDoc);
    for (const candidate of [surrDoc, surrValidated]) {
      const ch = candidate.characters[0];
      const mapKey = Object.keys(ch.retargetSource.mapping)[0];
      assert.equal(hasLoneSurrogate(ch.name), false);
      assert.equal(hasLoneSurrogate(ch.layers[0].name), false);
      assert.equal(hasLoneSurrogate(ch.retargetSource.sourceRef), false);
      assert.equal(hasLoneSurrogate(mapKey), false);
      assert.equal(ch.name, 'a'.repeat(79));
      assert.equal(ch.layers[0].name, `${'b'.repeat(78)}😀`);
      assert.equal(ch.layers[0].name.length, 80);
      assert.equal(ch.retargetSource.sourceRef, 'c'.repeat(259));
      assert.equal(mapKey, 'k'.repeat(63));
    }

    // [LOW #12] fallbackPose validation in retargetLandmarksToPose
    const simpleLm = { head: { x: 0, y: -50 } };
    assert.throws(() => retargetLandmarksToPose(simpleLm, { fallbackPose: { elbowL: NaN } }), RangeError);
    assert.throws(() => retargetLandmarksToPose(simpleLm, { fallbackPose: { elbowL: '0.5' } }), TypeError);
    assert.throws(() => retargetLandmarksToPose(simpleLm, { fallbackPose: { fakeBone: 0 } }), RangeError);
    assert.throws(() => retargetLandmarksToPose(simpleLm, { fallbackPose: JSON.parse('{"__proto__":{"x":1}}') }), RangeError);

    // [LOW #13] Explicit oneEuro.fps honored (not silently overwritten with sourceFps)
    const stepFrames = Array.from({ length: 12 }, (_, frame) => ({
      frame,
      landmarks: { pelvis: { x: 0, y: 0 }, torso: { x: 0, y: -50 }, head: { x: frame < 4 ? 0 : 40, y: -80 } },
    }));
    const fps60Default = retargetPoseStreamToMotion({ fps: 60, frames: stepFrames }, { savitzkyGolay: false, footLock: false, epsilon: 0, facing: 1 });
    const fps60Explicit = retargetPoseStreamToMotion({ fps: 60, frames: stepFrames }, { oneEuro: { fps: 60 }, savitzkyGolay: false, footLock: false, epsilon: 0, facing: 1 });
    const fps10Explicit = retargetPoseStreamToMotion({ fps: 60, frames: stepFrames }, { oneEuro: { fps: 10 }, savitzkyGolay: false, footLock: false, epsilon: 0, facing: 1 });
    assert.deepEqual(fps60Explicit.characters[0].layers[0].keyframes, fps60Default.characters[0].layers[0].keyframes);
    assert.notDeepEqual(fps10Explicit.characters[0].layers[0].keyframes, fps60Default.characters[0].layers[0].keyframes);

    const silStep = Array.from({ length: 12 }, (_, frame) => ({
      frame, principalAxisRad: frame < 4 ? 1.57 : 1.0, eccentricity: 1, velocityX: 0, speed: 0,
    }));
    const silFps10 = retargetSilhouetteStreamToMotion({ fps: 60, width: 160, height: 90, frames: silStep }, { oneEuro: { fps: 10 }, savitzkyGolay: false, epsilon: 0, facing: 1 });
    const silFps60 = retargetSilhouetteStreamToMotion({ fps: 60, width: 160, height: 90, frames: silStep }, { savitzkyGolay: false, epsilon: 0, facing: 1 });
    assert.notDeepEqual(silFps10.characters[0].layers[0].keyframes, silFps60.characters[0].layers[0].keyframes);

    // [LOW #15] Alpha channel factored into background subtraction + simplifyKeyframesDouglasPeucker frame validation
    const aw = 4;
    const ah = 4;
    const alphaImg = new Uint8ClampedArray(aw * ah * 4);
    for (let i = 0; i < aw * ah; i += 1) {
      alphaImg[i * 4] = 120; alphaImg[i * 4 + 1] = 120; alphaImg[i * 4 + 2] = 120; alphaImg[i * 4 + 3] = 0;
    }
    alphaImg[(1 * aw + 2) * 4 + 3] = 255; // Same RGB as bg, opaque alpha!
    const alphaFeat = extractSilhouetteFeaturesFromRgba(alphaImg, aw, ah, {
      mode: 'background',
      backgroundRgba: [120, 120, 120, 0],
      threshold: 40,
    });
    assert.equal(alphaFeat.count, 1);
    assert.equal(alphaFeat.centroidX, 2);
    assert.equal(alphaFeat.centroidY, 1);

    assert.throws(() => simplifyKeyframesDouglasPeucker([{ frame: -1, pose: {} }, { frame: 1, pose: {} }]), RangeError);
    assert.throws(() => simplifyKeyframesDouglasPeucker([{ frame: 0.5, pose: {} }, { frame: 1, pose: {} }]), RangeError);
  });
});

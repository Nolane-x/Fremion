/**
 * W12-M7 (ADR-061): Unit, Security, Store, Route Auth, Cache Key & MCP 10/46 tests
 * for System 4 — Character Motion Designer (`fremion.motion/v2`).
 *
 * CI job: `unit-matrix` (pure Node, ZERO Chrome/FFmpeg/startStudioServer).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { Stage } from '../src/core/stage.js';
import { StickCharacterRig, STICK_POSES } from '../src/primitives/stick-character-rig.js';
import { computeSceneCacheKey } from '../src/render/headless-renderer.js';
import {
  MOTION_SCHEMA,
  STICK_JOINT_NAMES,
  STICK_POSE_BONE_KEYS,
  STICK_IK_LIMBS,
  STICK_PROP_SOCKETS,
  CHARACTER_EXPRESSIONS,
  VALID_CHARACTER_FPS,
  HARD_JOINT_LIMITS,
  DEFAULT_JOINT_CONSTRAINTS,
  BUILTIN_MOTION_ACTIONS,
  clampPoseToConstraints,
  mirrorPoseLR,
  validateMotionSidecar,
  validatePoseEntry,
  createDefaultMotionSidecar,
  createDefaultCharacterEntry,
  duplicateClip,
  reverseClip,
  stretchClip,
  trimClip,
  evaluateMotionCharacterAtFrame,
  solveRigIkWithConstraints,
  applyMotionSidecar,
  restoreStageMotionBaseIfActive,
  discoverStageCharacterRigs,
  mergeMotionPatch,
} from '../src/studio/w12/sidecars/motion-sidecar.js';
import { MotionSidecarStore, resolveMotionSidecarPath } from '../src/studio/w12/motion-sidecar-store.js';
import { createMotionRoutes } from '../src/studio/w12/motion-routes.js';
import {
  MCP_SERVER_INFO,
  MCP_RESOURCES,
  MCP_TOOLS,
  createMcpDispatcher,
} from '../bin/fremion-mcp.js';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
}

describe('W12-M7: fremion.motion/v2 Schema, Constraints, Mirror & Pure Evaluator', () => {
  it('aligns constants 100% with StickCharacterRig and rejects invalid/prototype-polluted schemas', async () => {
    assert.equal(MOTION_SCHEMA, 'fremion.motion/v2');
    assert.equal(STICK_JOINT_NAMES.length, 15);
    assert.equal(STICK_POSE_BONE_KEYS.length, 10);
    assert.equal(STICK_IK_LIMBS.length, 4);
    assert.equal(STICK_PROP_SOCKETS.length, 16);
    assert.ok(CHARACTER_EXPRESSIONS.includes('excited'));
    assert.ok(VALID_CHARACTER_FPS.includes(24) && VALID_CHARACTER_FPS.includes(60));
    assert.ok(BUILTIN_MOTION_ACTIONS.length >= 18);
    // Every single assets/actions/*.json ID must be supported synchronously!
    const assetActionFiles = (await fs.readdir(path.resolve(import.meta.dirname, '..', 'assets', 'actions'))).filter((f) => f.endsWith('.json'));
    const builtinIds = new Set(BUILTIN_MOTION_ACTIONS.map((a) => a.id));
    for (const file of assetActionFiles) {
      const id = path.basename(file, '.json');
      assert.ok(builtinIds.has(id), `Missing library action "${id}" in BUILTIN_MOTION_ACTIONS`);
    }

    const def = createDefaultMotionSidecar(0);
    assert.equal(def.schema, 'fremion.motion/v2');
    assert.deepEqual(validateMotionSidecar(def), def);

    assert.throws(() => validateMotionSidecar({ schema: 'fremion.motion/v1', characters: [] }), /Unsupported/);
    assert.throws(() => validateMotionSidecar({ schema: MOTION_SCHEMA, bogusKey: 1 }), /Unknown key/);
    const protoPayload = JSON.parse('{"schema":"fremion.motion/v2","__proto__":{"polluted":true}}');
    assert.throws(() => validateMotionSidecar(protoPayload), /Forbidden prototype key/);

    // Invalid easing rejected loudly via resolveEasing()
    assert.throws(() => {
      const badEase = createDefaultCharacterEntry('hero', {
        layers: [{
          id: 'l1',
          name: 'Bad',
          keyframes: [{ id: 'k1', frame: 0, pose: { shoulderR: 0.5 }, easing: 'nonexistent.ease' }],
        }],
      });
      validateMotionSidecar({ schema: MOTION_SCHEMA, characters: [badEase] });
    }, /easing/i);

    // Duplicate frame inside same layer rejected
    assert.throws(() => {
      const dupFrame = createDefaultCharacterEntry('hero', {
        layers: [{
          id: 'l1',
          name: 'Dup',
          keyframes: [
            { id: 'k1', frame: 10, pose: { shoulderR: 0.2 } },
            { id: 'k2', frame: 10, pose: { shoulderR: 0.5 } },
          ],
        }],
      });
      validateMotionSidecar({ schema: MOTION_SCHEMA, characters: [dupFrame] });
    }, /Duplicate keyframe frame/);

    // Invalid socket in physicsBindings rejected
    assert.throws(() => createDefaultCharacterEntry('hero', {
      physicsBindings: [{ socket: 'invalid_socket', targetId: 'prop1', mode: 'spring' }],
    }), /socket/i);

    // Invalid space rejected
    assert.throws(() => createDefaultCharacterEntry('hero', { space: '4d' }), /space/i);
  });

  it('clamps impossible hyperextended joints anatomically and mirrors L<->R deterministically', () => {
    const clamped = clampPoseToConstraints({
      elbowL: -1.2,
      elbowR: 9.0,
      kneeL: -0.9,
      kneeR: 5.0,
      torsoTilt: 10.0,
    }, DEFAULT_JOINT_CONSTRAINTS);
    assert.equal(clamped.elbowL, DEFAULT_JOINT_CONSTRAINTS.elbowL.minAngle);
    assert.equal(clamped.elbowR, DEFAULT_JOINT_CONSTRAINTS.elbowR.maxAngle);
    assert.equal(clamped.kneeL, DEFAULT_JOINT_CONSTRAINTS.kneeL.minAngle);
    assert.equal(clamped.kneeR, DEFAULT_JOINT_CONSTRAINTS.kneeR.maxAngle);
    assert.equal(clamped.torsoTilt, DEFAULT_JOINT_CONSTRAINTS.torsoTilt.maxAngle);

    const asym = {
      torsoTilt: 0.3,
      headTilt: -0.2,
      shoulderL: -0.5,
      elbowL: 0.4,
      shoulderR: 1.6,
      elbowR: 1.1,
      hipL: -0.3,
      kneeL: 0.2,
      hipR: 0.8,
      kneeR: 0.9,
    };
    const m1 = mirrorPoseLR(asym);
    assert.equal(m1.torsoTilt, -0.3);
    assert.equal(m1.headTilt, 0.2);
    assert.equal(m1.shoulderL, 1.6);
    assert.equal(m1.shoulderR, -0.5);
    assert.equal(m1.elbowL, 1.1);
    assert.equal(m1.elbowR, 0.4);
    assert.equal(m1.hipL, 0.8);
    assert.equal(m1.hipR, -0.3);
    assert.deepEqual(mirrorPoseLR(m1), asym);
  });

  it('evaluates override + additive layers, clip helpers, and forward/backward seek bit-identically', () => {
    const baseClip = {
      id: 'c_walk',
      name: 'Walk',
      actionId: 'walk',
      enabled: true,
      startFrame: 0,
      durationFrames: 60,
      speed: 1,
      trimIn: 0,
      trimOut: 1,
      loop: true,
      reverse: false,
      blendInFrames: 6,
      blendOutFrames: 6,
      weight: 1,
      mode: 'override',
      boneGroup: 'lowerBody',
    };
    const dup = duplicateClip(baseClip, { id: 'c_walk_2', startFrame: 60 });
    assert.equal(dup.startFrame, 60);
    const rev = reverseClip(baseClip);
    assert.equal(rev.reverse, true);
    const stretched = stretchClip(baseClip, { speed: 2.0, durationFrames: 30 });
    assert.equal(stretched.speed, 2.0);
    assert.equal(stretched.durationFrames, 30);
    const trimmed = trimClip(baseClip, 0.2, 0.8);
    assert.equal(trimmed.trimIn, 0.2);
    assert.equal(trimmed.trimOut, 0.8);

    const ch = createDefaultCharacterEntry('hero', {
      fps: 60,
      basePose: { ...STICK_POSES.idle },
      clips: [baseClip],
      layers: [
        {
          id: 'l_arm_override',
          name: 'Wave Arm',
          enabled: true,
          mode: 'override',
          weight: 1,
          boneGroup: 'armR',
          keyframes: [
            { id: 'k0', frame: 0, pose: { shoulderR: 0.2, elbowR: 0.3 }, expression: 'curious', easing: 'linear' },
            { id: 'k1', frame: 40, pose: { shoulderR: 2.2, elbowR: 1.0 }, expression: 'excited', easing: 'linear' },
          ],
        },
        {
          id: 'l_add',
          name: 'Head Nod Additive',
          enabled: true,
          mode: 'additive',
          weight: 0.5,
          boneGroup: 'head',
          keyframes: [
            { id: 'a0', frame: 0, pose: { headTilt: 0.4 }, easing: 'linear' },
            { id: 'a1', frame: 40, pose: { headTilt: 0.4 }, easing: 'linear' },
          ],
        },
      ],
    });

    const fwd = [0, 10, 20, 30, 40].map((f) => evaluateMotionCharacterAtFrame(ch, f));
    const bwd = [40, 30, 20, 10, 0].map((f) => evaluateMotionCharacterAtFrame(ch, f)).reverse();
    assert.deepEqual(fwd, bwd);
    assert.ok(fwd[2].pose.shoulderR > 1.0 && fwd[2].pose.shoulderR < 1.4);
    assert.equal(fwd[2].pose.headTilt, 0.2);

    // Reverse clip produces mirrored timeline sampling at interior frames
    const cNormal = createDefaultCharacterEntry('hero', { clips: [{ ...baseClip, blendInFrames: 0, blendOutFrames: 0, loop: false }] });
    const cRev = createDefaultCharacterEntry('hero', { clips: [{ ...rev, blendInFrames: 0, blendOutFrames: 0, loop: false }] });
    const f15 = evaluateMotionCharacterAtFrame(cNormal, 15);
    const f45Rev = evaluateMotionCharacterAtFrame(cRev, 45);
    assert.ok(Math.abs(f15.pose.hipL - f45Rev.pose.hipL) < 1e-3);
  });

  it('round-trips Wave 13 seams losslessly and safely snapshots/restores StickCharacterRig without mutating _initialState', () => {
    const sm = {
      id: 'sm_hero',
      states: [
        { id: 'idle', label: 'Idle', clipId: null, actionId: 'idle', isInitial: true },
        { id: 'walk', label: 'Walk', clipId: null, actionId: 'walk', isInitial: false },
      ],
      transitions: [
        { id: 't1', from: 'idle', to: 'walk', condition: 'speed > 0.2', durationFrames: 12, easing: 'power2.inOut' },
      ],
      params: { speed: 0.5, alerted: true },
    };
    const ch = createDefaultCharacterEntry('hero', {
      space: '2.5d',
      stateMachine: sm,
      retargetSource: { kind: 'video-pose', sourceRef: 'ref/take01.mp4', confidenceMin: 0.65, fps: 30, mapping: { nose: 'head', rightWrist: 'handR' } },
      behaviorIntent: { mood: 'curious', focusTargetId: 'eq_main', energy: 0.85, notes: 'Nhìn công thức'.normalize('NFC') },
      physicsBindings: [{ socket: 'handR', targetId: 'stylus_1', mode: 'spring', stiffness: 180, damping: 14, seed: 7 }],
    });
    const doc = validateMotionSidecar({ schema: MOTION_SCHEMA, seq: 3, enabled: true, characters: [ch], poses: [] });
    assert.equal(doc.characters[0].space, '2.5d');
    assert.deepEqual(doc.characters[0].stateMachine, sm);
    assert.equal(doc.characters[0].retargetSource.kind, 'video-pose');
    assert.equal(doc.characters[0].behaviorIntent.notes, 'Nhìn công thức'.normalize('NFC'));
    assert.equal(doc.characters[0].physicsBindings[0].socket, 'handR');

    const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const rig = new StickCharacterRig({ id: 'hero', x: 960, y: 540, pose: 'idle', expression: 'neutral' });
    stage.add(rig);
    rig.captureInitialState();
    const initialShoulderR = rig._initialState.pose.shoulderR;

    const rigsFound = discoverStageCharacterRigs(stage);
    assert.equal(rigsFound.length, 1);
    assert.equal(rigsFound[0].rigId, 'hero');
    assert.equal(Object.keys(rigsFound[0].joints).length, 15);
    assert.equal(rigsFound[0].sockets.length, 16);

    // Constrained IK solver handles coincident & over-extended targets without NaN
    const ikCoincident = solveRigIkWithConstraints(rig, 'handR', { x: 0, y: -56 }, DEFAULT_JOINT_CONSTRAINTS);
    assert.ok(Number.isFinite(ikCoincident.pose.shoulderR) && Number.isFinite(ikCoincident.pose.elbowR));
    assert.ok(ikCoincident.pose.elbowR >= DEFAULT_JOINT_CONSTRAINTS.elbowR.minAngle);
    const ikFar = solveRigIkWithConstraints(rig, 'footL', { x: 9000, y: -9000 }, DEFAULT_JOINT_CONSTRAINTS);
    assert.ok(Number.isFinite(ikFar.pose.hipL) && Number.isFinite(ikFar.pose.kneeL));
    assert.ok(ikFar.pose.kneeL >= DEFAULT_JOINT_CONSTRAINTS.kneeL.minAngle);

    // Apply & restore without clobbering _initialState
    const posedDoc = {
      ...doc,
      characters: [{ ...ch, basePose: { ...STICK_POSES.point }, expression: 'excited' }],
    };
    const res = applyMotionSidecar(stage, posedDoc, 0);
    assert.equal(res.active, true);
    assert.equal(rig.expression, 'excited');
    assert.equal(rig._initialState.pose.shoulderR, initialShoulderR);

    assert.equal(restoreStageMotionBaseIfActive(stage), true);
    assert.equal(rig.expression, 'neutral');
    assert.equal(rig.pose.shoulderR, initialShoulderR);
  });
});

describe('W12-M7: MotionSidecarStore, path-guard, Suppression, Auth & Cache Key', () => {
  it('enforces path-guard containment, reserved names, symlinks, If-Match 409, withSuppressedSidecarWrite, personal pose library & agent restrictions', async () => {
    await withTempDir('fm-w12m7-store-', async (root) => {
      const sceneDir = path.join(root, 'scenes', 'demo');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export const id = "demo"; export const width = 1920; export const height = 1080; export const fps = 60; export const durationInFrames = 120; export function setup(){} export function evaluate(){}\n', 'utf8');

      // Reserved names & prefix attacks rejected
      assert.throws(() => resolveMotionSidecarPath('\\\\?\\C:\\evil\\scene.js', root), (e) => e.statusCode === 403);
      assert.throws(() => resolveMotionSidecarPath(path.join(sceneDir, 'CON.js'), root), (e) => e.statusCode === 400 || e.statusCode === 403);
      assert.throws(() => resolveMotionSidecarPath(path.join(root, '..', 'escape', 'scene.js'), root), (e) => e.statusCode === 403);
      assert.throws(() => resolveMotionSidecarPath(path.join(root, '.fremion', 'scene.js'), root), (e) => e.statusCode === 403);

      // Symlinked sidecar rejected
      const outside = path.join(root, 'outside.json');
      await fs.writeFile(outside, JSON.stringify(createDefaultMotionSidecar(0)), 'utf8');
      const symlinkSidecar = path.join(sceneDir, 'sym.motion.json');
      try {
        await fs.symlink(outside, symlinkSidecar, 'file');
        assert.throws(() => resolveMotionSidecarPath(path.join(sceneDir, 'sym.js'), root), (e) => e.statusCode === 403);
        await fs.unlink(symlinkSidecar);
      } catch (err) {
        if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
      }

      const suppressedPaths = [];
      const store = new MotionSidecarStore({
        workspaceRoot: root,
        withSuppressedSidecarWrite: async (fp, fn) => {
          suppressedPaths.push(fp);
          return fn();
        },
      });

      // Empty/non-object PUT rejected
      await assert.rejects(() => store.save(scenePath, null), (e) => e.statusCode === 400);
      await assert.rejects(() => store.save(scenePath, {}), (e) => e.statusCode === 400);
      await assert.rejects(() => store.save(scenePath, { schema: MOTION_SCHEMA, characters: [] }), (e) => e.statusCode === 400);

      const p1 = await store.setCharacterPose(scenePath, 'hero', { pose: { elbowR: -5, shoulderR: 1.5 }, mirrorLR: false, expression: 'excited' });
      assert.equal(p1.motion.seq, 1);
      assert.equal(p1.extra.character.basePose.elbowR, DEFAULT_JOINT_CONSTRAINTS.elbowR.minAngle);
      assert.equal(suppressedPaths.length, 1);

      // Stale expectedSeq triggers 409
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { expression: 'proud' }, { expectedSeq: 0 }), (e) => e.statusCode === 409);

      // Agent cannot disable active motion sidecar or replace
      await assert.rejects(() => store.patch(scenePath, { enabled: false }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { replace: true, pose: {} }, { actorType: 'agent' }), (e) => e.statusCode === 403);

      // Add layer, keyframe, clip, and personal pose library entry
      const l1 = await store.addLayer(scenePath, { rigId: 'hero', name: 'Arms', mode: 'override', boneGroup: 'arms' });
      const k1 = await store.addKeyframe(scenePath, { rigId: 'hero', layerId: l1.extra.layer.id, frame: 30, pose: { shoulderR: 1.8 } });
      assert.equal(k1.extra.keyframe.frame, 30);
      const c1 = await store.addClip(scenePath, { rigId: 'hero', actionId: 'wave', startFrame: 0, durationFrames: 60 });
      assert.equal(c1.extra.clip.actionId, 'wave');

      // Agent cannot drop existing keyframe via patch
      const dropKfChars = JSON.parse(JSON.stringify(c1.motion.characters));
      dropKfChars[0].layers[0].keyframes = [];
      await assert.rejects(() => store.patch(scenePath, { characters: dropKfChars }, { actorType: 'agent' }), (e) => e.statusCode === 403);

      // Save personal pose & verify listPoses combines builtin + project + personal
      await store.savePose(scenePath, { name: 'Hero Wave', pose: STICK_POSES.point, scope: 'project' });
      await store.savePose(scenePath, { name: 'Personal Stand', pose: STICK_POSES.brace, scope: 'personal' });
      const poses = await store.listPoses(scenePath);
      assert.ok(poses.builtin.length >= 6);
      assert.equal(poses.project.length, 1);
      assert.equal(poses.personal.length, 1);

      // Cache key changes when motion sidecar changes
      const baseDef = { id: 'demo', scenePath, sceneDir, width: 1920, height: 1080, fps: 60, durationInFrames: 120 };
      const params = { crf: 18, preset: 'fast', imageFormat: 'jpeg', jpegQuality: 92, dedupStaticFrames: true, proxy: 1 };
      const key1 = await computeSceneCacheKey(baseDef, params, {}, { repoRoot: root });
      await store.setCharacterPose(scenePath, 'hero', { expression: 'shocked' });
      const key2 = await computeSceneCacheKey(baseDef, params, {}, { repoRoot: root });
      assert.notEqual(key1, key2);

      // Invalid scope rejected loudly (no silent fallback to 'project')
      await assert.rejects(() => store.savePose(scenePath, { name: 'Bad Scope', pose: STICK_POSES.idle, scope: 'bogus' }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.deletePose(scenePath, 'pose_1', { scope: 'bogus' }), (e) => e.statusCode === 400);

      // Personal pose library rejects prototype/unknown wrapper keys & wrong schema
      const personalFile = path.join(root, '.fremion-library', 'poses.json');
      await fs.writeFile(personalFile, '{"schema":"fremion.pose-library/v1","poses":[],"evil":1}\n', 'utf8');
      await assert.rejects(() => store.listPoses(scenePath), (e) => e.statusCode === 400);
      await fs.writeFile(personalFile, '{"schema":"fremion.pose-library/v99","poses":[]}\n', 'utf8');
      await assert.rejects(() => store.listPoses(scenePath), (e) => e.statusCode === 400);
      await fs.writeFile(personalFile, '{"schema":"fremion.pose-library/v1","poses":[],"__proto__":{"polluted":true}}\n', 'utf8');
      await assert.rejects(() => store.listPoses(scenePath), (e) => e.statusCode === 400);
      await fs.writeFile(personalFile, JSON.stringify({ schema: 'fremion.pose-library/v1', poses: [] }), 'utf8');

      // Agent blocked from clearing human Wave 13 seams via POST /pose and PATCH /api/motion
      await store.setCharacterPose(scenePath, 'hero', {
        stateMachine: { id: 'sm1', states: [{ id: 's1', label: 'S1', isInitial: true }], transitions: [], params: {} },
        retargetSource: { kind: 'video-pose', sourceRef: 'take.mp4', confidenceMin: 0.5, fps: 30, mapping: {} },
        behaviorIntent: { mood: 'curious', focusTargetId: 'eq', energy: 0.7, notes: 'ok' },
        physicsBindings: [{ socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 100, damping: 10, seed: 1 }],
      });
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { stateMachine: null }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { retargetSource: null }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { behaviorIntent: null }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { physicsBindings: [] }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      const { motion: withSeams } = await store.load(scenePath);
      const clearSmChars = JSON.parse(JSON.stringify(withSeams.characters));
      clearSmChars[0].stateMachine = null;
      await assert.rejects(() => store.patch(scenePath, { characters: clearSmChars }, { actorType: 'agent' }), (e) => e.statusCode === 403);

      // Multi-rig isolation: deleting layer_base/mkf_1/clip_1 on rig_b must NOT delete rig_a's copies
      await store.addKeyframe(scenePath, { rigId: 'rig_a', frame: 0, pose: { shoulderR: 1.0 } });
      await store.addKeyframe(scenePath, { rigId: 'rig_b', frame: 0, pose: { shoulderR: 0.2 } });
      await store.addClip(scenePath, { rigId: 'rig_a', actionId: 'anticipation_strike', startFrame: 0, durationFrames: 45 });
      await store.addClip(scenePath, { rigId: 'rig_b', actionId: 'double_take_shock', startFrame: 0, durationFrames: 57 });
      await store.deleteKeyframe(scenePath, 'mkf_1', { rigId: 'rig_b', layerId: 'layer_base' });
      await store.deleteClip(scenePath, 'clip_1', { rigId: 'rig_b' });
      const { motion: afterMulti } = await store.load(scenePath);
      const charA = afterMulti.characters.find((c) => c.rigId === 'rig_a');
      const charB = afterMulti.characters.find((c) => c.rigId === 'rig_b');
      assert.equal(charA.layers[0].keyframes.length, 1);
      assert.equal(charA.clips.length, 1);
      assert.equal(charB.layers[0].keyframes.length, 0);
      assert.equal(charB.clips.length, 0);
      await store.deleteLayer(scenePath, 'layer_base', { rigId: 'rig_b' });
      const { motion: afterMultiLayer } = await store.load(scenePath);
      assert.equal(afterMultiLayer.characters.find((c) => c.rigId === 'rig_a').layers.length, 1);
      assert.equal(afterMultiLayer.characters.find((c) => c.rigId === 'rig_b').layers.length, 0);
    });
  });

  it('enforces auth matrix and If-Match header validation in createMotionRoutes', async () => {
    await withTempDir('fm-w12m7-routes-', async (root) => {
      const sceneDir = path.join(root, 'scenes', 'r');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

      const store = new MotionSidecarStore({ workspaceRoot: root });
      const events = [];
      const handler = createMotionRoutes({
        motionStore: store,
        sendJson: (res, status, payload) => {
          res.statusCode = status;
          res.body = payload;
        },
        readRequestBody: async (req) => req.rawBody || '',
        verifyCollabRead: () => ({ ok: true, actorType: 'agent' }),
        verifyCreatorMutation: (req) => ({ ok: true, actorType: req.headers['x-role'] || 'human' }),
        verifyHumanMutation: (req) => (req.headers['x-role'] === 'human'
          ? { ok: true, actorType: 'human' }
          : { ok: false, status: 403, error: 'Human authorization required' }),
        getActiveScenePath: () => scenePath,
        getActiveSceneState: () => ({ sceneDef: { durationInFrames: 120 }, compCtx: null }),
        broadcastSse: (evt, data) => events.push({ evt, data }),
      });

      const call = async (method, pathname, { role = 'human', headers = {}, body = null } = {}) => {
        const res = { statusCode: 200, body: null };
        const req = { method, url: pathname, headers: { 'x-role': role, ...headers }, rawBody: body ? JSON.stringify(body) : '' };
        await handler(req, res, pathname);
        return res;
      };

      const g0 = await call('GET', '/api/motion', { role: 'agent' });
      assert.equal(g0.statusCode, 200);
      assert.equal(g0.body.motion.schema, 'fremion.motion/v2');

      const badMatch = await call('POST', '/api/motion/characters/hero/pose', { headers: { 'if-match': '"abc"' }, body: { pose: {} } });
      assert.equal(badMatch.statusCode, 400);

      const okPose = await call('POST', '/api/motion/characters/hero/pose', { role: 'agent', body: { pose: { shoulderR: 1.4 } } });
      assert.equal(okPose.statusCode, 200);
      assert.ok(events.some((e) => e.evt === 'motion-updated'));

      // Agent blocked from destructive PUT/DELETE
      const putAgent = await call('PUT', '/api/motion', { role: 'agent', body: { schema: MOTION_SCHEMA, characters: [okPose.body.character] } });
      assert.equal(putAgent.statusCode, 403);
      const delAgent = await call('DELETE', '/api/motion', { role: 'agent' });
      assert.equal(delAgent.statusCode, 403);

      // Stale If-Match triggers 409
      const conflict = await call('POST', '/api/motion/characters/hero/pose', { headers: { 'if-match': '"0"' }, body: { pose: {} } });
      assert.equal(conflict.statusCode, 409);

      // Invalid preview frame types rejected strictly with 400 (no Number('') / Number(true) coercion)
      for (const badFrame of ['', false, true, [1], '0']) {
        const badPrev = await call('POST', '/api/motion/preview.png', { role: 'agent', body: { frame: badFrame } });
        assert.equal(badPrev.statusCode, 400, `Expected 400 for preview frame ${JSON.stringify(badFrame)}`);
      }
      // Invalid DELETE pose scope rejected strictly with 400
      const badScopeDel = await call('DELETE', '/api/motion/poses/p1?scope=bogus', { role: 'human' });
      assert.equal(badScopeDel.statusCode, 400);

      // Human DELETE resets cleanly
      const delHuman = await call('DELETE', '/api/motion', { role: 'human', headers: { 'if-match': `"${okPose.body.motion.seq}"` } });
      assert.equal(delHuman.statusCode, 200);
      assert.equal(delHuman.body.motion.enabled, false);
    });
  });
});

describe('W12-M7: MCP 10 Resources / 46 Tools Character Motion Contract', () => {
  it('exposes fremion://character-motion (10 resources) and 6 studio_character_* tools (46 tools) with version 1.13.0', async () => {
    assert.equal(MCP_SERVER_INFO.version, '1.13.0');
    assert.equal(MCP_RESOURCES.length, 10);
    assert.ok(MCP_RESOURCES.some((r) => r.uri === 'fremion://character-motion'));
    assert.equal(MCP_TOOLS.length, 46);
    for (const tool of [
      'studio_character_get_rig',
      'studio_character_set_pose',
      'studio_character_add_keyframe',
      'studio_character_apply_action',
      'studio_character_save_pose',
      'studio_character_capture_preview',
    ]) {
      assert.ok(MCP_TOOLS.some((t) => t.name === tool), `Missing tool ${tool}`);
    }

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const calls = [];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        calls.push({ method: req.method, url: req.url, body, agentHeader: req.headers['x-fremion-agent-token'] });
        if (req.url === '/api/motion/preview.png') {
          if (body.includes('"frame":99')) {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(Buffer.from('BAD_MAGIC'));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': fakePng.byteLength });
          res.end(fakePng);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, rigs: [{ rigId: 'hero' }], characters: [{ rigId: 'hero' }], url: req.url }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dispatcher = createMcpDispatcher({ url: `http://127.0.0.1:${srv.address().port}`, agentToken: 'tok-w12m7' });

      const rRead = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'fremion://character-motion' } });
      assert.equal(JSON.parse(rRead.result.contents[0].text).url, '/api/motion');

      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'studio_character_get_rig', arguments: { rigId: 'hero' } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'studio_character_set_pose', arguments: { rigId: 'hero', mirrorLR: true, pose: { shoulderR: 1.2 }, expression: 'excited' } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'studio_character_add_keyframe', arguments: { rigId: 'hero', frame: 30, pose: { shoulderR: 1.8 }, easing: 'power3.out' } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'studio_character_apply_action', arguments: { rigId: 'hero', actionId: 'walk', startFrame: 0, durationFrames: 60, loop: true } } });
      await dispatcher.handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'studio_character_save_pose', arguments: { name: 'Salute', pose: { shoulderR: 2.0 }, scope: 'personal' } } });

      const previewOk = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'studio_character_capture_preview', arguments: { frame: 10, rigId: 'hero' } } });
      assert.equal(previewOk.result.isError, undefined);
      assert.equal(previewOk.result.content[0].type, 'image');
      assert.equal(previewOk.result.content[0].mimeType, 'image/png');
      assert.equal(previewOk.result.content[0].data, fakePng.toString('base64'));

      const previewBad = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'studio_character_capture_preview', arguments: { frame: 99 } } });
      assert.equal(previewBad.result.isError, true);
      assert.match(previewBad.result.content[0].text, /magic bytes/i);

      const badArgs = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'studio_character_set_pose', arguments: { rigId: 'hero', facing: 3 } } });
      assert.equal(badArgs.error.code, -32602);

      assert.ok(calls.every((c) => c.agentHeader === 'tok-w12m7'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/motion/characters/hero/pose'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/motion/keyframes'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/motion/clips'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/motion/poses'));
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});

describe('W12-M7: Hostile QA Remediation Regression Suite (#1-#18)', () => {
  it('fixes #7 partial mirrorPoseLR, #8 interior keyframe discrete boundary, #10 mergeMotionPatch, #11 hard limits & #4/#17 non-clobbering applyMotionSidecar', () => {
    // #7: partial pose without torsoTilt / headTilt must NOT produce NaN
    const partialMirror = mirrorPoseLR({ shoulderR: 1.25 });
    for (const k of STICK_POSE_BONE_KEYS) {
      assert.ok(Number.isFinite(partialMirror[k]), `mirrorPoseLR produced non-finite value for ${k}`);
    }
    assert.equal(partialMirror.torsoTilt, -STICK_POSES.idle.torsoTilt || 0);
    assert.equal(partialMirror.headTilt, -STICK_POSES.idle.headTilt || 0);
    assert.equal(partialMirror.shoulderL, 1.25);

    // #8: interior keyframe boundary qFrame === k1.frame picks k1 discrete properties & null->pt ikTarget
    const ch = createDefaultCharacterEntry('hero', {
      fps: 60,
      layers: [{
        id: 'l_disc',
        name: 'Discrete',
        enabled: true,
        mode: 'override',
        weight: 1,
        boneGroup: 'all',
        keyframes: [
          { id: 'k0', frame: 0, pose: { shoulderR: 0.1 }, expression: 'curious', facing: 1, lookAt: { enabled: false, targetX: 0, targetY: 0, targetNodeId: '' }, ikTargets: { handL: null, handR: null, footL: null, footR: null }, easing: 'linear' },
          { id: 'k1', frame: 20, pose: { shoulderR: 1.5 }, expression: 'excited', facing: -1, lookAt: { enabled: true, targetX: 120, targetY: -40, targetNodeId: '' }, ikTargets: { handL: null, handR: { x: 42, y: -30 }, footL: null, footR: null }, easing: 'linear' },
          { id: 'k2', frame: 40, pose: { shoulderR: 0.3 }, expression: 'proud', facing: 1, lookAt: { enabled: false, targetX: 0, targetY: 0, targetNodeId: '' }, ikTargets: { handL: null, handR: null, footL: null, footR: null }, easing: 'linear' },
        ],
      }],
    });
    const at20 = evaluateMotionCharacterAtFrame(ch, 20);
    assert.equal(at20.expression, 'excited');
    assert.equal(at20.facing, -1);
    assert.equal(at20.lookAt.enabled, true);
    assert.deepEqual(at20.ikTargets.handR, { x: 42, y: -30 });

    // #8: sampleActionAtU interior boundary (walk cycle u=0.5 / jump u=0.5) picks arriving keyframe expression
    const jumpClip = createDefaultCharacterEntry('hero', {
      clips: [{
        id: 'cj', actionId: 'jump', enabled: true, startFrame: 0, durationFrames: 60,
        speed: 1, trimIn: 0, trimOut: 1, loop: false, reverse: false,
        blendInFrames: 0, blendOutFrames: 0, weight: 1, mode: 'override', boneGroup: 'all',
      }],
    });
    // Jump keyframes: u=0 neutral, u=0.2 focused, u=0.5 excited, u=0.8 shocked, u=1 proud
    assert.equal(evaluateMotionCharacterAtFrame(jumpClip, 12).expression, 'focused');
    assert.equal(evaluateMotionCharacterAtFrame(jumpClip, 30).expression, 'excited');
    assert.equal(evaluateMotionCharacterAtFrame(jumpClip, 48).expression, 'shocked');

    // #10: mergeMotionPatch merges characters by rigId & poses by id without dropping omitted entries
    const chA = createDefaultCharacterEntry('rig_a', { expression: 'curious' });
    const chB = createDefaultCharacterEntry('rig_b', { expression: 'proud' });
    const baseDoc = validateMotionSidecar({
      schema: MOTION_SCHEMA,
      seq: 1,
      enabled: true,
      characters: [chA, chB],
      poses: [{ id: 'p_keep', name: 'Keep', category: 'Project', tags: [], pose: { ...STICK_POSES.idle }, expression: 'neutral', source: 'project' }],
    });
    const merged = mergeMotionPatch(baseDoc, {
      characters: [{ rigId: 'rig_a', expression: 'excited' }],
      poses: [{ id: 'p_new', name: 'New', category: 'Project', tags: [], pose: { ...STICK_POSES.point }, expression: 'curious', source: 'project' }],
    });
    assert.equal(merged.characters.length, 2);
    assert.equal(merged.characters.find((c) => c.rigId === 'rig_a').expression, 'excited');
    assert.equal(merged.characters.find((c) => c.rigId === 'rig_b').expression, 'proud');
    assert.equal(merged.poses.length, 2);
    assert.ok(merged.poses.some((p) => p.id === 'p_keep') && merged.poses.some((p) => p.id === 'p_new'));

    // #11: validatePoseEntry rejects raw hyperextension outside HARD_JOINT_LIMITS
    assert.throws(() => validatePoseEntry({
      id: 'p_bad',
      name: 'Hyper',
      pose: { ...STICK_POSES.idle, elbowL: HARD_JOINT_LIMITS.elbowL.minAngle - 0.5 },
      expression: 'neutral',
      source: 'project',
    }), /elbowL/);

    // #4 & #17: applyMotionSidecar preserves scene-authored headLookConfig, showExpression:false & ikTargets, and validates raw doc
    const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const rig = new StickCharacterRig({ id: 'actor', x: 0, y: 0, showExpression: false, expression: 'neutral', ikTargets: { footL: { x: -24, y: 120 } } });
    rig.headLookAt({ x: 300, y: -120 });
    stage.add(rig);
    rig.captureInitialState();
    assert.ok(rig.headLookConfig, 'Scene-authored headLookConfig should be set');

    const boneOnlyDoc = {
      schema: MOTION_SCHEMA,
      seq: 2,
      enabled: true,
      characters: [createDefaultCharacterEntry('actor', { basePose: { ...STICK_POSES.idle, shoulderR: 1.1 } })],
      poses: [],
    };
    const appRes = applyMotionSidecar(stage, boneOnlyDoc, 0);
    assert.equal(appRes.active, true);
    assert.equal(rig.showExpression, false, 'Must NOT force showExpression=true when sidecar expression is default');
    assert.ok(rig.headLookConfig, 'Must NOT wipe scene-authored headLookConfig when lookAt.enabled is false');
    assert.deepEqual(rig.ikTargets.footL, { x: -24, y: 120 }, 'Must NOT wipe scene-authored footL IK target');
    assert.equal(rig.pose.shoulderR, 1.1);

    // #17: direct caller passing malformed doc with schema header throws 400
    assert.throws(() => applyMotionSidecar(stage, { schema: MOTION_SCHEMA, characters: [{ bogus: true }] }, 0), /Unknown key/);

    // #4 regression: idle clip (all 'neutral') must NOT force showExpression=true on a showExpression:false rig
    const idleStage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const idleRig = new StickCharacterRig({ id: 'quiet', showExpression: false, expression: 'neutral' });
    idleStage.add(idleRig);
    idleRig.captureInitialState();
    applyMotionSidecar(idleStage, {
      schema: MOTION_SCHEMA,
      seq: 1,
      enabled: true,
      poses: [],
      characters: [createDefaultCharacterEntry('quiet', {
        clips: [{ id: 'c_idle', actionId: 'idle', enabled: true, startFrame: 0, durationFrames: 60, weight: 1, mode: 'override', boneGroup: 'all' }],
      })],
    }, 10);
    assert.equal(idleRig.showExpression, false, 'Idle clip with neutral expression must not force showExpression=true');

    // #10 regression: mergeMotionPatch deep-merges jointConstraints[bone], lookAt, ikTargets & poses[].pose
    const deepBase = validateMotionSidecar({
      schema: MOTION_SCHEMA,
      seq: 1,
      enabled: true,
      characters: [createDefaultCharacterEntry('rig_a', {
        jointConstraints: { elbowR: { minAngle: 0.4, maxAngle: 2.0, twistLimit: 0.3, rule: 'hinge' } },
        lookAt: { enabled: true, targetX: 120, targetY: 80, targetNodeId: 'eq_1' },
      })],
      poses: [{ id: 'p_deep', name: 'Deep', category: 'Project', tags: [], pose: { ...STICK_POSES.idle, shoulderR: 1.4, elbowR: 0.7 }, expression: 'neutral', source: 'project' }],
    });
    const deepMerged = mergeMotionPatch(deepBase, {
      characters: [{
        rigId: 'rig_a',
        jointConstraints: { elbowR: { maxAngle: 1.8 } },
        lookAt: { targetX: 200 },
      }],
      poses: [{ id: 'p_deep', pose: { headTilt: 0.25 } }],
    });
    assert.deepEqual(deepMerged.characters[0].jointConstraints.elbowR, { minAngle: 0.4, maxAngle: 1.8, twistLimit: 0.3, rule: 'hinge' });
    assert.deepEqual(deepMerged.characters[0].lookAt, { enabled: true, targetX: 200, targetY: 80, targetNodeId: 'eq_1' });
    assert.equal(deepMerged.poses[0].pose.shoulderR, 1.4);
    assert.equal(deepMerged.poses[0].pose.headTilt, 0.25);
  });

  it('fixes #1-#3 agent guardrails, personal path validation order, #11 savePose clamp, #15 allowed keys & 409 disambiguation, #18 405 & preview mutex', async () => {
    await withTempDir('fm-w12m7-qa-', async (root) => {
      const sceneDir = path.join(root, 'scenes', 'qa');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');
      const escapedScene = path.join(root, '..', 'outside', 'scene.js');
      const personalFile = path.join(root, '.fremion-library', 'poses.json');

      const store = new MotionSidecarStore({ workspaceRoot: root });

      // #3: escaped scenePath with scope:'personal' MUST throw 403 before touching personal poses.json
      await assert.rejects(() => store.savePose(escapedScene, { name: 'Evil', pose: STICK_POSES.idle, scope: 'personal' }), (e) => e.statusCode === 403);
      await assert.rejects(() => fs.access(personalFile));

      // #11: savePose clamps impossible hyperextension to HARD_JOINT_LIMITS
      const savedClamped = await store.savePose(scenePath, {
        id: 'p_clamp',
        name: 'Clamped',
        pose: { elbowL: -2.0, kneeR: 9.0, shoulderR: 1.2 },
        scope: 'project',
      });
      assert.equal(savedClamped.extra.pose.pose.elbowL, HARD_JOINT_LIMITS.elbowL.minAngle);
      assert.equal(savedClamped.extra.pose.pose.kneeR, HARD_JOINT_LIMITS.kneeR.maxAngle);

      // #1: agent cannot overwrite existing project OR personal pose
      await assert.rejects(() => store.savePose(scenePath, { id: 'p_clamp', name: 'Hijack', pose: STICK_POSES.idle, scope: 'project' }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await store.savePose(scenePath, { id: 'pers_1', name: 'Human Personal', pose: STICK_POSES.brace, scope: 'personal' }, { actorType: 'human' });
      await assert.rejects(() => store.savePose(scenePath, { id: 'pers_1', name: 'Hijack', pose: STICK_POSES.idle, scope: 'personal' }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.deletePose(escapedScene, 'pers_1', { scope: 'personal' }), (e) => e.statusCode === 403);
      const listed = await store.listPoses(scenePath);
      assert.equal(listed.personal.find((p) => p.id === 'pers_1').name, 'Human Personal');

      // #15: unknown keys, unknown bone keys, invalid constraint values & non-string rigId/layerId rejected 400
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { bogus: 1 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { pose: { bogusBone: 1 } }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.setCharacterConstraints(scenePath, 'hero', { jointConstraints: { elbowR: 'garbage' } }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.setCharacterConstraints(scenePath, 'hero', { jointConstraints: { elbowR: null } }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.addLayer(scenePath, { rigId: 'hero', bogus: 1 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.savePose(scenePath, { name: 'Bad', pose: { bogusBone: 0.5 } }), (e) => e.statusCode === 400);

      // Seed human character with seams, layer, keyframe & clip
      await store.setCharacterPose(scenePath, 'hero', {
        pose: { shoulderR: 1.5 },
        stateMachine: {
          id: 'sm1',
          states: [{ id: 's1', label: 'S1', isInitial: true }, { id: 's2', label: 'S2', isInitial: false }],
          transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'go', durationFrames: 10, easing: 'linear' }],
          params: { speed: 1, flag: true },
        },
        retargetSource: { kind: 'video-pose', sourceRef: 'take.mp4', confidenceMin: 0.6, fps: 30, mapping: { nose: 'head' } },
        behaviorIntent: { mood: 'curious', focusTargetId: 'eq_1', energy: 0.8, notes: 'Important acting' },
        physicsBindings: [{ socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 120, damping: 12, seed: 3 }],
      });
      const layerRes = await store.addLayer(scenePath, { rigId: 'hero', name: 'Arms', mode: 'override', boneGroup: 'arms' });
      const kfRes = await store.addKeyframe(scenePath, {
        rigId: 'hero', layerId: layerRes.extra.layer.id, frame: 10,
        pose: { shoulderR: 1.2, elbowR: 0.4 }, expression: 'excited', facing: 1,
        lookAt: { enabled: true, targetX: 100, targetY: 50, targetNodeId: 'eq_1' },
        ikTargets: { handL: null, handR: { x: 20, y: 30 }, footL: null, footR: null },
      });
      const clipRes = await store.addClip(scenePath, { rigId: 'hero', actionId: 'walk', startFrame: 0, durationFrames: 60, weight: 0.8 });

      // #2: agent blocked from modifying/tightening constraints
      await assert.rejects(() => store.setCharacterConstraints(scenePath, 'hero', { elbowR: { maxAngle: 1.0 } }, { actorType: 'agent' }), (e) => e.statusCode === 403);

      // #2: agent blocked from wiping/modifying keyframe fields, allowed to add new bone
      const kfId = kfRes.extra.keyframe.id;
      await assert.rejects(() => store.updateKeyframe(scenePath, kfId, { rigId: 'hero', pose: { shoulderR: 1.2 } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateKeyframe(scenePath, kfId, { rigId: 'hero', expression: null }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateKeyframe(scenePath, kfId, { rigId: 'hero', facing: -1 }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateKeyframe(scenePath, kfId, { rigId: 'hero', lookAt: null }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateKeyframe(scenePath, kfId, { rigId: 'hero', lookAt: { targetNodeId: 'eq_1' } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateKeyframe(scenePath, kfId, { rigId: 'hero', ikTargets: { handL: null, handR: null, footL: null, footR: null } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      const kfAdditive = await store.updateKeyframe(scenePath, kfId, { rigId: 'hero', pose: { shoulderR: 1.2, elbowR: 0.4, headTilt: 0.1 } }, { actorType: 'agent' });
      assert.equal(kfAdditive.extra.keyframe.pose.headTilt, 0.1);

      // #15: non-string rigId / layerId rejected 400 instead of 404/silent ignore
      await assert.rejects(() => store.updateLayer(scenePath, layerRes.extra.layer.id, { rigId: 123, weight: 0.7 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.deleteLayer(scenePath, layerRes.extra.layer.id, { rigId: 123 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.updateKeyframe(scenePath, kfId, { layerId: 456 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.deleteKeyframe(scenePath, kfId, { rigId: 123 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.updateClip(scenePath, clipRes.extra.clip.id, { rigId: 123 }), (e) => e.statusCode === 400);
      await assert.rejects(() => store.deleteClip(scenePath, clipRes.extra.clip.id, { rigId: 123 }), (e) => e.statusCode === 400);

      // #2: agent blocked from destructive updateLayer & updateClip mutations
      const lid = layerRes.extra.layer.id;
      const cid = clipRes.extra.clip.id;
      await assert.rejects(() => store.updateLayer(scenePath, lid, { rigId: 'hero', mode: 'additive' }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateLayer(scenePath, lid, { rigId: 'hero', boneGroup: 'legs' }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateLayer(scenePath, lid, { rigId: 'hero', weight: 0 }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateClip(scenePath, cid, { rigId: 'hero', actionId: 'jump' }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateClip(scenePath, cid, { rigId: 'hero', mode: 'additive' }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateClip(scenePath, cid, { rigId: 'hero', boneGroup: 'arms' }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateClip(scenePath, cid, { rigId: 'hero', toggleReverse: true }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateClip(scenePath, cid, { rigId: 'hero', trimIn: 0.3 }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.updateClip(scenePath, cid, { rigId: 'hero', weight: 0 }, { actorType: 'agent' }), (e) => e.statusCode === 403);

      // #2: agent blocked from shrinking/emptying/resetting Wave 13 seams
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { behaviorIntent: { mood: 'neutral', focusTargetId: 'eq_1', energy: 0.8, notes: 'Important acting' } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { behaviorIntent: { mood: 'curious', focusTargetId: '', energy: 0.8, notes: 'Important acting' } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { behaviorIntent: { mood: 'curious', focusTargetId: 'eq_1', energy: 0.8, notes: '' } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', {
        stateMachine: { id: 'sm1', states: [{ id: 's1', label: 'S1', isInitial: true }], transitions: [], params: { speed: 1, flag: true } },
      }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', {
        stateMachine: {
          id: 'sm1',
          states: [{ id: 's1', label: 'S1', isInitial: true }, { id: 's2', label: 'S2', isInitial: false }],
          transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'go', durationFrames: 10, easing: 'linear' }],
          params: { speed: 1 },
        },
      }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { retargetSource: { kind: 'manual', sourceRef: 'take.mp4', confidenceMin: 0.6, fps: 30, mapping: { nose: 'head' } } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { physicsBindings: [{ socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 0, damping: 12, seed: 3 }] }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { physicsBindings: [{ socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 120, damping: 0, seed: 3 }] }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { physicsBindings: [{ socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 120, damping: 12, seed: 999 }] }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { behaviorIntent: { mood: 'curious', focusTargetId: 'other_eq', energy: 0.8, notes: 'Important acting' } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { behaviorIntent: { mood: 'curious', focusTargetId: 'eq_1', energy: 0.8, notes: 'overwritten' } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', { behaviorIntent: { mood: 'curious', focusTargetId: 'eq_1', notes: 'Important acting' } }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', {
        stateMachine: {
          id: 'sm_hijacked',
          states: [{ id: 's1', label: 'S1', isInitial: true }, { id: 's2', label: 'S2', isInitial: false }],
          transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'go', durationFrames: 10, easing: 'linear' }],
          params: { speed: 1, flag: true },
        },
      }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', {
        stateMachine: {
          id: 'sm1',
          states: [{ id: 's1', label: 'Hijacked', isInitial: true }, { id: 's2', label: 'S2', isInitial: false }],
          transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'go', durationFrames: 10, easing: 'linear' }],
          params: { speed: 1, flag: true },
        },
      }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', {
        stateMachine: {
          id: 'sm1',
          states: [{ id: 's1', label: 'S1', isInitial: true }, { id: 's2', label: 'S2', isInitial: false }],
          transitions: [{ id: 't1', from: 's2', to: 's1', condition: '', durationFrames: 0, easing: 'linear' }],
          params: { speed: 1, flag: true },
        },
      }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      await assert.rejects(() => store.setCharacterPose(scenePath, 'hero', {
        stateMachine: {
          id: 'sm1',
          states: [{ id: 's1', label: 'S1', isInitial: true }, { id: 's2', label: 'S2', isInitial: false }],
          transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'go', durationFrames: 10, easing: 'linear' }],
          params: { speed: 0, flag: false },
        },
      }, { actorType: 'agent' }), (e) => e.statusCode === 403);

      // Additive stateMachine state/transition/param allowed for agent
      const smAdded = await store.setCharacterPose(scenePath, 'hero', {
        stateMachine: {
          id: 'sm1',
          states: [{ id: 's1', label: 'S1', isInitial: true }, { id: 's2', label: 'S2', isInitial: false }, { id: 's3', label: 'S3', isInitial: false }],
          transitions: [{ id: 't1', from: 's1', to: 's2', condition: 'go', durationFrames: 10, easing: 'linear' }],
          params: { speed: 1, flag: true, extra: 'ok' },
        },
      }, { actorType: 'agent' });
      assert.equal(smAdded.extra.character.stateMachine.states.length, 3);

      // #2/#10: PATCH fullReplace rejects omitting keyframe lookAt/expression/facing/ikTargets; partial PATCH preserves omitted sibling character
      await store.setCharacterPose(scenePath, 'sidekick_keep', { expression: 'proud' });
      await assert.rejects(() => store.patch(scenePath, {
        characters: [{
          rigId: 'hero',
          layers: [{ id: lid, name: 'Arms', mode: 'override', boneGroup: 'arms', keyframes: [{ id: kfId, frame: 10, pose: { shoulderR: 1.2, elbowR: 0.4, headTilt: 0.1 } }] }],
        }],
      }, { actorType: 'agent' }), (e) => e.statusCode === 403);
      const partialAgentPatch = await store.patch(scenePath, {
        characters: [{ rigId: 'sidekick_keep', behaviorIntent: { mood: 'proud', focusTargetId: '', energy: 0.7, notes: '' } }],
        poses: [{ id: 'p_agent_add', name: 'Agent Add', pose: { ...STICK_POSES.idle, shoulderR: 0.8 }, expression: 'curious', source: 'project' }],
      }, { actorType: 'agent' });
      assert.ok(partialAgentPatch.motion.characters.some((c) => c.rigId === 'hero'), 'Partial agent PATCH must preserve omitted hero');
      assert.ok(partialAgentPatch.motion.poses.some((p) => p.id === 'p_clamp'), 'Partial agent PATCH must preserve omitted human pose');

      // #15: ambiguous omitted rigId rejects with 409 when multiple rigs share the same id
      await store.addLayer(scenePath, { rigId: 'hero', id: 'shared_layer', name: 'L1' });
      await store.addLayer(scenePath, { rigId: 'sidekick', id: 'shared_layer', name: 'L2' });
      await assert.rejects(() => store.updateLayer(scenePath, 'shared_layer', { name: 'Dup' }), (e) => e.statusCode === 409);
      await assert.rejects(() => store.deleteLayer(scenePath, 'shared_layer'), (e) => e.statusCode === 409);

      // #1 & #18: route passes actorType on POST /api/motion/poses and returns 405 on unsupported verbs
      const handler = createMotionRoutes({
        motionStore: store,
        sendJson: (res, status, payload) => { res.statusCode = status; res.body = payload; },
        readRequestBody: async (req) => req.rawBody || '',
        verifyCollabRead: () => ({ ok: true, actorType: 'agent' }),
        verifyCreatorMutation: (req) => ({ ok: true, actorType: req.headers['x-role'] || 'human' }),
        verifyHumanMutation: () => ({ ok: true, actorType: 'human' }),
        getActiveScenePath: () => scenePath,
        getActiveSceneState: () => ({ sceneDef: { durationInFrames: 120 }, compCtx: null }),
        broadcastSse: () => {},
      });
      const call = async (method, pathname, { role = 'agent', body = null } = {}) => {
        const res = { statusCode: 200, body: null };
        await handler({ method, url: pathname, headers: { 'x-role': role }, rawBody: body ? JSON.stringify(body) : '' }, res, pathname);
        return res;
      };
      const poseOverwriteRoute = await call('POST', '/api/motion/poses', { role: 'agent', body: { id: 'p_clamp', name: 'Evil', pose: STICK_POSES.idle, scope: 'project' } });
      assert.equal(poseOverwriteRoute.statusCode, 403);
      for (const [verb, p] of [
        ['POST', '/api/motion/rigs'],
        ['DELETE', '/api/motion/preview.png'],
        ['GET', '/api/motion/characters/hero/pose'],
        ['GET', '/api/motion/characters/hero/constraints'],
        ['GET', '/api/motion/layers'],
        ['POST', '/api/motion/layers/shared_layer'],
        ['GET', '/api/motion/keyframes'],
        ['POST', '/api/motion/keyframes/mkf_1'],
        ['GET', '/api/motion/clips'],
        ['POST', '/api/motion/clips/clip_1'],
        ['DELETE', '/api/motion/poses'],
        ['GET', '/api/motion/poses/p_clamp'],
      ]) {
        const r = await call(verb, p);
        assert.equal(r.statusCode, 405, `Expected 405 for ${verb} ${p}, got ${r.statusCode}`);
      }
    });
  });
});

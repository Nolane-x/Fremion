import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  PALETTE,
  Node,
  Stage,
  Timeline,
  RenderGate,
  AssetRegistry,
  StickCharacterRig,
  STICK_POSE_BONE_KEYS,
  CHARACTER_EXPRESSIONS,
  SpringRibbon,
  ArchivalMedia,
  GeoMap2D,
  SvgIcon,
  FOLEY_PRESETS,
  OfflineMixer,
  decodeWav,
  auditAssets,
  auditAudioMix,
  auditAudioGraph,
  runVisualAudit,
  POSE_SCHEMA_VERSION,
  ACTION_SCHEMA_VERSION,
  validatePosePreset,
  validateActionClip,
  PoseActionLibrary,
  loadPosePreset,
  loadActionClip,
  applyPosePreset,
  playCharacterAction,
  sequenceCharacterActions,
} from '../src/index.js';
import { captureSceneFrames } from '../src/render/headless-renderer.js';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const EXPECTED_POSE_IDS = [
  'idle_relaxed', 'idle_alert', 'ready_stance', 'lean_back_chill',
  'walk_contact_a', 'walk_pass_a', 'run_drive', 'run_flight',
  'point_board', 'present_two_hand', 'explain_open', 'eureka_up', 'salute_nod',
  'push_heavy', 'pull_rope', 'lift_overhead', 'climb_reach', 'balance_beam',
  'crouch_anticipate', 'dash_lean', 'uppercut_strike', 'kick_extend',
  'air_tuck', 'superhero_land', 'wall_brace', 'dodge_matrix',
  'think_chin', 'curious_tilt', 'shock_recoil', 'proud_hips', 'celebrate_arms', 'exhausted_slump',
];

const EXPECTED_ACTION_IDS = [
  'walk_cycle_60', 'sprint_dash_60', 'hero_leap_land', 'push_equation',
  'climb_axis_rungs', 'point_and_explain', 'double_take_shock', 'think_to_eureka',
  'anticipation_strike', 'backflip_settle', 'slide_stop_skid', 'celebrate_jump',
  'wave_greeting', 'lift_and_place', 'dodge_and_counter', 'pace_while_thinking',
  'dramatic_reveal_turn', 'drop_in_landing',
];

test('PoseActionLibrary loads all 32 poses and 18 actions with SHA-256 verification, distinct silhouettes, and NFC search', async () => {
  const gate = new RenderGate();
  const lib = new PoseActionLibrary({
    baseUrl: REPO_ROOT,
    renderGate: gate,
  });
  const res = await lib.loadAll({ verifySha256: true });
  await gate.waitForReady({ checkFonts: false, checkMedia: false });

  assert.ok(res.poseCount >= 32, `Expected >= 32 poses, got ${res.poseCount}`);
  assert.ok(res.actionCount >= 18, `Expected >= 18 actions, got ${res.actionCount}`);

  // Verify exact 32 pose IDs and 18 action IDs
  for (const id of EXPECTED_POSE_IDS) {
    const pose = lib.getPose(id);
    assert.ok(pose, `Missing required pose "${id}"`);
    assert.equal(pose.schema, POSE_SCHEMA_VERSION);
    assert.equal(lib.getPose(`pose/${id}`), pose);
    assert.equal(lib.getPose(`assets/poses/${id}.json`), pose);
    assert.equal(pose.name, pose.name.normalize('NFC'));
    assert.equal(pose.category, pose.category.normalize('NFC'));
    assert.ok(CHARACTER_EXPRESSIONS.includes(pose.expression));
    for (const k of STICK_POSE_BONE_KEYS) {
      assert.equal(typeof pose.bones[k], 'number');
      assert.ok(Number.isFinite(pose.bones[k]));
    }
  }

  // All 32 poses must be biomechanically distinct silhouettes
  const poseSignatures = new Set(
    res.poses.map((p) => STICK_POSE_BONE_KEYS.map((k) => p.bones[k].toFixed(3)).join(',')),
  );
  assert.equal(poseSignatures.size, res.poses.length, 'Every pose must produce a distinct bone configuration');

  const foleySet = new Set(FOLEY_PRESETS);
  for (const id of EXPECTED_ACTION_IDS) {
    const act = lib.getAction(id);
    assert.ok(act, `Missing required action "${id}"`);
    assert.equal(act.schema, ACTION_SCHEMA_VERSION);
    assert.equal(lib.getAction(`action/${id}`), act);
    assert.equal(lib.getAction(`assets/actions/${id}.json`), act);
    assert.equal(act.defaultFps, 60);
    assert.ok(act.durationSec > 0);
    assert.ok(act.keyframes.length >= 3);
    assert.ok(act.sfx.length >= 1, `Action "${id}" must have coupled Foley SFX cues`);
    for (const cue of act.sfx) {
      assert.ok(foleySet.has(cue.preset), `Action "${id}" uses invalid FOLEY_PRESETS "${cue.preset}"`);
    }
    for (const kf of act.keyframes) {
      if (kf.poseId) {
        assert.ok(lib.getPose(kf.poseId), `Action "${id}" references missing pose "${kf.poseId}"`);
      }
    }
  }

  // Full AssetRegistry.verifyAll() SHA-256 check across pose & action categories
  const regVerify = await lib.registry.verifyAll();
  assert.equal(regVerify.valid, true, `AssetRegistry.verifyAll failed: ${JSON.stringify(regVerify.errors)}`);
  assert.ok(lib.registry.list({ category: 'pose' }).length >= 32);
  assert.ok(lib.registry.list({ category: 'action' }).length >= 18);

  // NFC-normalized filtering & Studio v4 drawer search
  const extremePoses = lib.listPoses({ category: 'Alan Becker Kinetic Extremes' });
  assert.equal(extremePoses.length, 8);
  const strikeActions = lib.listActions({ tag: 'smear' });
  assert.ok(strikeActions.some((a) => a.id === 'anticipation_strike'));
  // NFD Vietnamese query matches NFC name
  const nfdQuery = 'Bu\u031B\u0300ng sa\u0301ng'.normalize('NFD');
  const vnMatches = lib.listPoses({ query: nfdQuery });
  assert.ok(vnMatches.some((p) => p.id === 'eureka_up'));
});

test('validatePosePreset & validateActionClip enforce strict schemas, reject prototype pollution, unknown keys, NaN, bad expressions/SFX/footLock', () => {
  const validPose = {
    schema: POSE_SCHEMA_VERSION,
    id: 'test_pose',
    name: 'Test Pose',
    category: 'Stance & Idle',
    tags: ['test'],
    bones: {
      torsoTilt: 0.1, headTilt: 0, shoulderL: 0.2, elbowL: 0.3,
      shoulderR: -0.2, elbowR: 0.3, hipL: -0.1, kneeL: 0.1, hipR: 0.1, kneeR: 0.1,
    },
    expression: 'neutral',
  };
  const frozenPose = validatePosePreset(validPose);
  assert.equal(Object.isFrozen(frozenPose), true);
  assert.equal(Object.isFrozen(frozenPose.bones), true);

  // Non-plain objects & prototype pollution
  assert.throws(() => validatePosePreset(null), TypeError);
  assert.throws(() => validatePosePreset([]), TypeError);
  assert.throws(() => validatePosePreset(new Date()), TypeError);
  assert.throws(() => validatePosePreset(JSON.parse('{"schema":"fremion.pose/v1","__proto__":{"polluted":true}}')), TypeError);
  const directProto = Object.defineProperty({ ...validPose }, '__proto__', { value: {}, enumerable: true });
  assert.throws(() => validatePosePreset(directProto), TypeError);
  const directCtor = { ...validPose, constructor: 'evil' };
  assert.throws(() => validatePosePreset(directCtor), TypeError);

  // Invalid schema, unknown keys, NaN/Infinity bones, bad expression
  assert.throws(() => validatePosePreset({ ...validPose, schema: 'fremion.pose/v99' }), RangeError);
  assert.throws(() => validatePosePreset({ ...validPose, extraField: 123 }), RangeError);
  assert.throws(() => validatePosePreset({ ...validPose, bones: { ...validPose.bones, torsoTilt: NaN } }), RangeError);
  assert.throws(() => validatePosePreset({ ...validPose, bones: { ...validPose.bones, hipR: Infinity } }), RangeError);
  assert.throws(() => validatePosePreset({ ...validPose, bones: { ...validPose.bones, extraBone: 0 } }), RangeError);
  assert.throws(() => validatePosePreset({ ...validPose, expression: 'angry' }), RangeError);
  assert.throws(() => validatePosePreset({ ...validPose, squash: 0 }), RangeError);

  const validAction = {
    schema: ACTION_SCHEMA_VERSION,
    id: 'test_action',
    name: 'Test Action',
    category: 'Locomotion',
    tags: ['test'],
    defaultFps: 60,
    durationSec: 1.0,
    interpolation: 'catmull-rom',
    keyframes: [
      { t: 0.0, poseId: 'pose/idle_relaxed', offsetX: 0, offsetY: 0, expression: 'neutral' },
      { t: 0.5, poseId: 'pose/crouch_anticipate', offsetX: 20, offsetY: 4, squash: 0.85, expression: 'focused' },
      { t: 1.0, poseId: 'pose/idle_alert', offsetX: 40, offsetY: 0, expression: 'proud' },
    ],
    footLock: { left: [[0.0, 0.4]], right: [[0.5, 0.9]] },
    sfx: [{ u: 0.2, preset: 'tick', volume: 0.5 }],
  };
  const frozenAction = validateActionClip(validAction);
  assert.equal(Object.isFrozen(frozenAction), true);

  // Action validation failures
  assert.throws(() => validateActionClip(null), TypeError);
  assert.throws(() => validateActionClip(JSON.parse('{"schema":"fremion.action/v1","__proto__":{}}')), TypeError);
  assert.throws(() => validateActionClip({ ...validAction, schema: 'fremion.action/v2' }), RangeError);
  assert.throws(() => validateActionClip({ ...validAction, unknownProp: true }), RangeError);
  assert.throws(() => validateActionClip({ ...validAction, defaultFps: 50 }), RangeError);
  assert.throws(() => validateActionClip({ ...validAction, durationSec: 0 }), RangeError);
  assert.throws(() => validateActionClip({ ...validAction, durationSec: NaN }), RangeError);
  assert.throws(() => validateActionClip({ ...validAction, interpolation: 'bezier' }), RangeError);
  assert.throws(() => validateActionClip({ ...validAction, keyframes: validAction.keyframes.slice(0, 2) }), RangeError);
  assert.throws(() => validateActionClip({
    ...validAction,
    keyframes: [
      { t: 0.0, poseId: 'pose/idle_relaxed' },
      { t: 0.7, poseId: 'pose/idle_alert' },
      { t: 0.4, poseId: 'pose/ready_stance' },
    ],
  }), RangeError);
  assert.throws(() => validateActionClip({
    ...validAction,
    footLock: { left: [[-0.1, 0.5]], right: [] },
  }), RangeError);
  assert.throws(() => validateActionClip({
    ...validAction,
    footLock: { left: [[0.2, 1.2]], right: [] },
  }), RangeError);
  assert.throws(() => validateActionClip({
    ...validAction,
    sfx: [{ u: 0.5, preset: 'invalid_preset_name', volume: 0.5 }],
  }), RangeError);
  assert.throws(() => validateActionClip({
    ...validAction,
    sfx: [{ u: 0.5, preset: 'subdrop', volume: 0.5 }],
  }), RangeError);
});

test('loadPosePreset, loadActionClip, and AssetAuditor reject remote URLs, traversal, tampered SHA-256, and unmanifested IDs', async () => {
  // Standalone offline loaders
  const pose = await loadPosePreset('pose/eureka_up', { baseUrl: REPO_ROOT, verifySha256: true });
  assert.equal(pose.id, 'eureka_up');
  const clip = await loadActionClip('walk_cycle_60', { baseUrl: REPO_ROOT, verifySha256: true });
  assert.equal(clip.id, 'walk_cycle_60');

  // Remote URL & path traversal rejection
  await assert.rejects(() => loadPosePreset('https://evil.test/pose.json'), Error);
  await assert.rejects(() => loadActionClip('http://evil.test/action.json'), Error);
  await assert.rejects(() => loadPosePreset('../../../etc/passwd'), Error);
  await assert.rejects(() => loadActionClip('action/../secret'), Error);
  await assert.rejects(() => loadPosePreset('pose/does_not_exist', { baseUrl: REPO_ROOT }), RangeError);

  // Tampered SHA-256 rejection
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w6m4-tamper-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'assets', 'poses'), { recursive: true });
    const samplePose = await fs.readFile(path.join(REPO_ROOT, 'assets', 'poses', 'idle_relaxed.json'), 'utf8');
    await fs.writeFile(path.join(tmpDir, 'assets', 'poses', 'idle_relaxed.json'), samplePose, 'utf8');
    await fs.writeFile(
      path.join(tmpDir, 'assets', 'manifest.json'),
      JSON.stringify({
        version: 1,
        generatedBy: 'test',
        assets: [{
          id: 'pose/idle_relaxed',
          path: 'assets/poses/idle_relaxed.json',
          category: 'pose',
          mimeType: 'application/json',
          sha256: '0'.repeat(64),
          bytes: Buffer.byteLength(samplePose),
        }],
      }),
      'utf8',
    );
    await assert.rejects(
      () => loadPosePreset('pose/idle_relaxed', { baseUrl: tmpDir, verifySha256: true }),
      /SHA-256 mismatch/,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // AssetAuditor pass on scene using applyPosePreset + playCharacterAction
  const lib = new PoseActionLibrary({ baseUrl: REPO_ROOT });
  await lib.loadAll({ verifySha256: true });

  const stageOk = new Stage();
  const tlOk = new Timeline({ fps: 60, duration: 2 });
  const rigOk = new StickCharacterRig({ id: 'audit_ok_rig', x: 0, y: 120 });
  stageOk.add(rigOk);
  tlOk.registerRoot(stageOk.root);
  applyPosePreset(rigOk, 'pose/idle_relaxed', { library: lib });
  playCharacterAction(rigOk, tlOk, 'action/anticipation_strike', { at: 0.2, library: lib });
  tlOk.bake();

  assert.equal(rigOk._appliedAssetIds.has('pose/idle_relaxed'), true);
  assert.equal(rigOk._appliedAssetIds.has('action/anticipation_strike'), true);

  const okAudit = await auditAssets({
    stage: stageOk,
    timeline: tlOk,
    rootDir: REPO_ROOT,
    verifySha256: true,
  });
  assert.equal(okAudit.passed, true, `AssetAuditor failed on valid action scene: ${JSON.stringify(okAudit.errors)}`);
  assert.ok(okAudit.metrics.referencedManifestAssets >= 2);

  // AssetAuditor fails loudly on missing, remote, and traversal pose/action refs
  const stageBadMissing = new Stage();
  const badRigMissing = new StickCharacterRig({ id: 'bad_rig_missing' });
  badRigMissing._appliedAssetIds = new Set(['action/not_in_manifest']);
  stageBadMissing.add(badRigMissing);
  const resBadMissing = await auditAssets({ stage: stageBadMissing, rootDir: REPO_ROOT, checkFonts: false });
  assert.equal(resBadMissing.passed, false);
  assert.ok(resBadMissing.errors.some((e) => e.rule === 'asset-missing-manifest-entry'));

  const stageBadRemote = new Stage();
  const badRigRemote = new StickCharacterRig({ id: 'bad_rig_remote' });
  badRigRemote.poseId = 'https://cdn.evil.test/pose.json';
  badRigRemote.actionAssetId = '../outside/hack.json';
  stageBadRemote.add(badRigRemote);
  const resBadRemote = await auditAssets({ stage: stageBadRemote, rootDir: REPO_ROOT, checkFonts: false });
  assert.equal(resBadRemote.passed, false);
  assert.ok(resBadRemote.errors.some((e) => e.rule === 'asset-remote-url-forbidden'));
  assert.ok(resBadRemote.errors.some((e) => e.rule === 'asset-path-traversal-forbidden'));
});

test('playCharacterAction & sequenceCharacterActions preserve seek-invariance, Timeline.bake() sibling isolation, footLock <= 0.01px, SpringRibbon, and OfflineMixer <= -1.0 dBTP', async () => {
  const lib = new PoseActionLibrary({ baseUrl: REPO_ROOT });
  await lib.loadAll({ verifySha256: true });

  // Uncached / missing references fail loudly before mutating timeline
  const errTl = new Timeline({ fps: 60, duration: 2 });
  const errRig = new StickCharacterRig({ id: 'err_rig' });
  assert.throws(() => playCharacterAction(errRig, errTl, 'walk_cycle_60'), RangeError);
  assert.throws(() => playCharacterAction(errRig, errTl, {
    schema: ACTION_SCHEMA_VERSION,
    id: 'bad_ref',
    name: 'Bad Ref',
    category: 'Locomotion',
    tags: ['bad'],
    defaultFps: 60,
    durationSec: 1.0,
    interpolation: 'catmull-rom',
    keyframes: [
      { t: 0, poseId: 'pose/nonexistent_pose' },
      { t: 0.5, poseId: 'pose/idle_relaxed' },
      { t: 1, poseId: 'pose/idle_alert' },
    ],
    sfx: [],
  }, { library: lib }), RangeError);
  assert.equal(errTl.actions.length, 0);

  // 1. Seek-invariance (0 -> 240 -> 45 -> 180 -> 0 -> 240), sibling isolation, and <= 0.01 px footLock
  const stage = new Stage();
  const tl = new Timeline({ fps: 60, duration: 4.5 });
  const sibling = new Node({ id: 'sibling_box', x: 100, y: -50 });
  const rig = new StickCharacterRig({
    id: 'hero_rig',
    x: -200,
    y: 120,
    height: 360,
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
  });
  const scarf = new SpringRibbon({
    id: 'hero_scarf',
    segments: 8,
    segmentLength: 10,
    anchor: { rig, socket: 'neck' },
    color: PALETTE.accentAmber,
    durationInFrames: 270,
  });

  stage.add(sibling, rig, scarf);
  tl.registerRoot(stage.root);
  tl.to(sibling, { x: 400 }, { at: 0, duration: 3.0, ease: 'linear' });

  // Sequence 3 actions (walk_cycle_60 x2 -> anticipation_strike -> point_and_explain)
  const seqRes = sequenceCharacterActions(rig, tl, [
    { action: 'action/walk_cycle_60', loopCount: 2, scaleRoot: 2 },
    { action: 'action/anticipation_strike', scaleRoot: 2 },
    { action: 'action/point_and_explain', scaleRoot: 2 },
  ], {
    at: 0,
    crossfadeSec: 0.12,
    library: lib,
    ribbon: scarf,
  });

  assert.equal(seqRes.segments.length, 3);
  assert.ok(seqRes.endAt > 3.0);

  // Bake leaves sibling & rig in exact initial state
  tl.bake();
  assert.equal(sibling.x, 100);
  assert.equal(rig.x, -200);

  const snapAt = (frame) => {
    tl.evaluateFrame(frame);
    return {
      rigX: rig.x,
      rigY: rig.y,
      scaleX: rig.scaleX,
      scaleY: rig.scaleY,
      facing: rig.facing,
      expression: rig.expression,
      pose: { ...rig.pose },
      handR: rig.joints.handR.getWorldPosition(),
      footL: rig.joints.footL.getWorldPosition(),
      footR: rig.joints.footR.getWorldPosition(),
      siblingX: sibling.x,
      scarfPt: scarf.getPointAtFrame(Math.min(frame, scarf.durationInFrames - 1), 4),
    };
  };

  const s0A = snapAt(0);
  const s240A = snapAt(240);
  const s45A = snapAt(45);
  const s180A = snapAt(180);
  const s0B = snapAt(0);
  const s240B = snapAt(240);
  const s45B = snapAt(45);
  const s180B = snapAt(180);

  assert.deepEqual(s0B, s0A);
  assert.deepEqual(s240B, s240A);
  assert.deepEqual(s45B, s45A);
  assert.deepEqual(s180B, s180A);
  assert.ok(s180A.rigX > s0A.rigX, 'Character must advance horizontally along sequence');
  assert.ok(Math.abs(s45A.scaleX * s45A.scaleY - 1) < 1e-12, 'Volume-preserving squash invariant');

  // Standalone single-clip footLock verification (walk_cycle_60): right foot locked [0.0..0.42] -> 0..0.336s (frames 0..20)
  const walkTl = new Timeline({ fps: 60, duration: 1.0 });
  const walkRig = new StickCharacterRig({ id: 'walk_lock_rig', x: -100, y: 120, height: 360 });
  walkTl.registerTarget(walkRig);
  playCharacterAction(walkRig, walkTl, 'walk_cycle_60', {
    at: 0,
    scaleRoot: 1.5,
    library: lib,
  });
  walkTl.bake();

  walkTl.evaluateFrame(0);
  const rStart = walkRig.joints.footR.getWorldPosition();
  const xStart = walkRig.x;
  walkTl.evaluateFrame(20);
  const rEnd = walkRig.joints.footR.getWorldPosition();
  const xEnd = walkRig.x;
  assert.ok(xEnd - xStart > 25, `Expected pelvis travel > 25px during footLock, got ${xEnd - xStart}`);
  const rDrift = Math.hypot(rEnd.x - rStart.x, rEnd.y - rStart.y);
  assert.ok(rDrift <= 0.01, `Expected footR lock drift <= 0.01 px, got ${rDrift}`);

  // Left foot locked [0.5..0.92] -> frames 24..44
  walkTl.evaluateFrame(24);
  const lStart = walkRig.joints.footL.getWorldPosition();
  walkTl.evaluateFrame(44);
  const lEnd = walkRig.joints.footL.getWorldPosition();
  const lDrift = Math.hypot(lEnd.x - lStart.x, lEnd.y - lStart.y);
  assert.ok(lDrift <= 0.01, `Expected footL lock drift <= 0.01 px, got ${lDrift}`);

  // muteSfx: true produces zero SFX events
  const mutedTl = new Timeline({ fps: 60, duration: 1.0 });
  const mutedRig = new StickCharacterRig({ id: 'muted_rig' });
  playCharacterAction(mutedRig, mutedTl, 'hero_leap_land', { at: 0, muteSfx: true, library: lib });
  assert.equal(mutedTl.sfxEvents.length, 0);

  // OfflineMixer + AudioAuditor with real coupled Foley cues <= -1.0 dBTP (strictTruePeak: true)
  const graph = tl.toAudioEventGraph();
  assert.ok(graph.sfxEvents.length >= 6, `Expected >= 6 Foley cues, got ${graph.sfxEvents.length}`);
  const graphAudit = auditAudioGraph(graph);
  assert.equal(graphAudit.passed, true, `AudioGraph audit failed: ${JSON.stringify(graphAudit.errors)}`);

  const defaultMixer = new OfflineMixer({ sampleRate: 48000 });
  const defaultMixOut = await defaultMixer.mix(graph);
  const defaultAudit = auditAudioMix(decodeWav(defaultMixOut.wavBytes), graph, {
    strictLoudness: false,
    strictTruePeak: true,
  });
  assert.equal(defaultAudit.passed, true, `Default OfflineMixer AudioMix audit failed: ${JSON.stringify(defaultAudit.errors)}`);
  assert.ok(defaultAudit.metrics.truePeakDbtp <= -1.0, `Expected <= -1.0 dBTP, got ${defaultAudit.metrics.truePeakDbtp}`);

  const mixer = new OfflineMixer({ sampleRate: 48000, mastering: true });
  const mixOut = await mixer.mix(graph);
  const decoded = decodeWav(mixOut.wavBytes);
  const mixAudit = auditAudioMix(decoded, graph, {
    strictLoudness: false,
    strictTruePeak: true,
  });
  assert.equal(mixAudit.passed, true, `Mastered AudioMix audit failed: ${JSON.stringify(mixAudit.errors)}`);
  assert.ok(mixAudit.metrics.truePeakDbtp <= -1.0, `Expected <= -1.0 dBTP, got ${mixAudit.metrics.truePeakDbtp}`);
});

test('Alan Becker kinetic actions render visibly distinct frames in Chrome CDP and pass VisualAuditor', async (t) => {
  const tc = await resolveToolchain();
  if (!tc.browser.ok) {
    t.skip(`Chrome/Edge unavailable: ${tc.browser.error}`);
    return;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w6m4-cdp-'));
  try {
    const sdkUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
    const baseUrl = REPO_ROOT;
    const scenePath = path.join(tmpDir, 'w6m4-action-showcase.mjs');
    await fs.writeFile(
      scenePath,
      `import {
  PALETTE,
  TextNode,
  StickCharacterRig,
  PoseActionLibrary,
  sequenceCharacterActions,
} from ${JSON.stringify(sdkUrl)};

export const id = 'w6m4-action-library-showcase';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 180;

export async function setup({ stage, timeline, renderGate }) {
  const library = new PoseActionLibrary({
    renderGate,
  });
  await library.loadAll({ verifySha256: true });

  const actor = new StickCharacterRig({
    id: 'w6m4_actor',
    x: -240,
    y: 120,
    height: 360,
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    expression: 'focused',
  });

  const caption = new TextNode({
    id: 'w6m4_caption',
    text: 'Thư viện tư thế & hành động Alan Becker'.normalize('NFC'),
    x: 0,
    y: -310,
    fontSize: 42,
    color: PALETTE.inkPure,
  });

  stage.add(actor, caption);
  sequenceCharacterActions(actor, timeline, [
    { action: 'action/walk_cycle_60', scaleRoot: 2 },
    { action: 'action/anticipation_strike', scaleRoot: 2 },
    { action: 'action/think_to_eureka', scaleRoot: 2 },
  ], {
    at: 0,
    crossfadeSec: 0.1,
    library,
  });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
      'utf8',
    );

    const sampleFrames = [0, 30, 65, 95, 130, 165];
    const captured = await captureSceneFrames(scenePath, { frames: sampleFrames });
    assert.equal(captured.length, sampleFrames.length);
    const uniqueFrames = new Set(captured.map((c) => c.buffer.toString('base64')));
    assert.equal(uniqueFrames.size, sampleFrames.length, 'Every kinetic action sample frame must render distinctly');

    const audit = await runVisualAudit(scenePath, { frames: sampleFrames });
    assert.equal(audit.passed, true, `VisualAudit failed: ${JSON.stringify(audit.violations)}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('All 18 actions satisfy <= 0.01px footLock drift, sequenceCharacterActions handles facing/mixed characterFps/per-segment smear, and browser AssetAuditor checks category & fetchFn', async () => {
  const lib = new PoseActionLibrary({ baseUrl: REPO_ROOT });
  await lib.loadAll({ verifySha256: true });

  // 1. Every single footLock window across all 18 action clips at height=180 & height=360
  for (const h of [180, 360]) {
    for (const clip of lib.listActions()) {
      const tl = new Timeline({ fps: 60, duration: clip.durationSec + 0.5 });
      const rig = new StickCharacterRig({ id: `fl_${h}_${clip.id}`, x: 0, y: 120, height: h });
      tl.registerTarget(rig);
      playCharacterAction(rig, tl, clip.id, { at: 0, scaleRoot: h / 180, library: lib });
      tl.bake();
      for (const side of ['left', 'right']) {
        const joint = side === 'left' ? 'footL' : 'footR';
        for (const [u0, u1] of clip.footLock[side]) {
          const f0 = Math.ceil(u0 * clip.durationSec * 60);
          const f1 = Math.floor(u1 * clip.durationSec * 60);
          if (f1 > f0) {
            tl.evaluateFrame(f0);
            const p0 = rig.joints[joint].getWorldPosition();
            for (let f = f0 + 1; f <= f1; f++) {
              tl.evaluateFrame(f);
              const pf = rig.joints[joint].getWorldPosition();
              const drift = Math.hypot(pf.x - p0.x, pf.y - p0.y);
              assert.ok(
                drift <= 0.01,
                `Action "${clip.id}" (h=${h}) ${side} [${u0}, ${u1}] frame ${f} drifted ${drift.toFixed(4)}px`,
              );
            }
          }
        }
      }
    }
  }

  // 2. Facing carry-over across sequenceCharacterActions segments
  {
    const tl = new Timeline({ fps: 60, duration: 3.0 });
    const rig = new StickCharacterRig({ id: 'seq_face', x: 0, y: 120, facing: -1 });
    tl.registerTarget(rig);
    sequenceCharacterActions(rig, tl, [
      { action: 'walk_cycle_60', facing: -1 },
      { action: 'point_and_explain' },
    ], { at: 0, crossfadeSec: 0.1, library: lib });
    tl.bake();
    tl.evaluateFrame(20);
    assert.equal(rig.facing, -1);
    tl.evaluateFrame(80);
    assert.equal(rig.facing, -1, 'Subsequent segment without explicit facing must preserve carryFacing = -1');
  }

  // 3. Mixed characterFps validation + independent per-segment cadence
  {
    const badTl = new Timeline({ fps: 60, duration: 2.0 });
    const badRig = new StickCharacterRig({ id: 'seq_bad_fps' });
    assert.throws(() => sequenceCharacterActions(badRig, badTl, [
      { action: 'walk_cycle_60', characterFps: 12 },
      { action: 'anticipation_strike', characterFps: 999 },
    ], { library: lib }), RangeError);

    const tl = new Timeline({ fps: 60, duration: 3.0 });
    const rig = new StickCharacterRig({ id: 'seq_mixed_fps', x: 0, y: 120 });
    tl.registerTarget(rig);
    sequenceCharacterActions(rig, tl, [
      { action: 'walk_cycle_60', characterFps: 12 },
      { action: 'anticipation_strike', characterFps: 60 },
    ], { at: 0, crossfadeSec: 0, library: lib });
    tl.bake();

    // Segment 0 (12fps): frames 0..4 hold identical pose
    tl.evaluateFrame(1);
    const p1 = { ...rig.pose };
    tl.evaluateFrame(3);
    const p3 = { ...rig.pose };
    assert.deepEqual(p3, p1);
    assert.equal(rig.characterFps, 12);

    // Segment 1 (60fps): consecutive frames 55 & 56 evolve smoothly
    tl.evaluateFrame(55);
    const p55 = { ...rig.pose };
    tl.evaluateFrame(56);
    const p56 = { ...rig.pose };
    const diff = Math.abs(p56.shoulderR - p55.shoulderR) + Math.abs(p56.torsoTilt - p55.torsoTilt);
    assert.ok(diff > 1e-4, `Expected 60fps segment 1 to update frame-by-frame, got diff=${diff}`);
    assert.equal(rig.characterFps, 60);
  }

  // 4. Per-segment smear toggling & limb switching
  {
    const tl = new Timeline({ fps: 60, duration: 3.0 });
    const rig = new StickCharacterRig({ id: 'seq_smear', x: 0, y: 120 });
    tl.registerTarget(rig);
    sequenceCharacterActions(rig, tl, [
      { action: 'walk_cycle_60' },
      { action: 'anticipation_strike' },
      { action: 'backflip_settle' },
    ], { at: 0, crossfadeSec: 0.05, library: lib });
    tl.bake();
    tl.evaluateFrame(10);
    assert.equal(rig.swingSmearConfig, null);
    tl.evaluateFrame(65);
    assert.equal(rig.swingSmearConfig?.limb, 'handR');
    tl.evaluateFrame(115);
    assert.equal(rig.swingSmearConfig?.limb, 'footR');
  }

  // 5. applyPosePreset resets squash back to 1 when switching to unsquashed pose
  {
    const rig = new StickCharacterRig({ id: 'squash_reset_rig', x: 0, y: 120 });
    applyPosePreset(rig, 'crouch_anticipate', { library: lib });
    assert.ok(Math.abs(rig.scaleY - 0.8) < 1e-6);
    applyPosePreset(rig, 'idle_relaxed', { library: lib });
    assert.ok(Math.abs(rig.scaleY - 1.0) < 1e-6);
    assert.ok(Math.abs(rig.scaleX - 1.0) < 1e-6);
  }

  // 6. opts.registry caching & strict offline check + browser fetchFn AssetAuditor
  {
    const fetchFn = async (url) => {
      const rel = url.replace(/^\/+/, '');
      const buf = await fs.readFile(path.resolve(REPO_ROOT, rel));
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    };
    const reg = new AssetRegistry({ verifySha256: true });
    await reg.load({ fetchFn });
    await loadPosePreset('pose/eureka_up', { registry: reg, fetchFn, verifySha256: true });
    await loadActionClip('action/walk_cycle_60', { registry: reg, fetchFn, verifySha256: true });

    const stage = new Stage();
    const tl = new Timeline({ fps: 60, duration: 1.5 });
    const rig = new StickCharacterRig({ id: 'reg_rig', x: 0, y: 120 });
    stage.add(rig);
    tl.registerRoot(stage.root);
    applyPosePreset(rig, 'pose/eureka_up', { registry: reg });
    playCharacterAction(rig, tl, 'action/walk_cycle_60', { at: 0, registry: reg });
    tl.bake();

    const okAudit = await auditAssets({
      stage,
      timeline: tl,
      registry: reg,
      verifySha256: true,
      fetchFn,
      checkDisk: false,
      checkFonts: false,
    });
    assert.equal(okAudit.passed, true, `Browser-fetch AssetAuditor failed: ${JSON.stringify(okAudit.errors)}`);
    assert.ok(okAudit.metrics.referencedManifestAssets >= 3);

    // Cross-category spoofing rejected
    const badStage = new Stage();
    const badRig = new StickCharacterRig({ id: 'bad_cat_rig' });
    badRig.poseId = 'action/walk_cycle_60';
    badStage.add(badRig);
    const badAudit = await auditAssets({ stage: badStage, registry: reg, checkDisk: false, checkFonts: false });
    assert.equal(badAudit.passed, false);
    assert.ok(badAudit.errors.some((e) => e.rule === 'asset-missing-manifest-entry'));
  }
});

test('src/primitives/stick-action-library.js satisfies R5 browser-safe static purity constraints', async () => {
  const raw = await fs.readFile(path.join(REPO_ROOT, 'src', 'primitives', 'stick-action-library.js'), 'utf8');
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/\bMath\.random\s*\(/.test(src), false);
  assert.equal(/\bDate\.now\s*\(/.test(src), false);
  assert.equal(/\b_nextId\b/.test(src), false);
  assert.equal(/\bGeorgia\b/i.test(src), false);
  assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(src), false);
  assert.equal(/src\/(?:render|studio)\/|['"]\.\.\/(?:render|studio)\//.test(src), false);
  assert.equal(/manifest-verifier\.js/i.test(src), false);
});

test('W6-M4 DeepInvestigator QA remediations (HIGH 1-4, MEDIUM 1-5, LOW 1-3)', async () => {
  const lib = new PoseActionLibrary({ baseUrl: REPO_ROOT });
  await lib.loadAll({ verifySha256: true });

  // -------------------------------------------------------------------------
  // HIGH-1: file://, UNC (\\server\share), and %2e/%2f/%5c traversal rejections
  // -------------------------------------------------------------------------
  for (const badBase of [
    'file:///C:/repo',
    'file://localhost/repo',
    '\\\\evil\\share',
    '//evil/share',
    'C:/repo/%2e%2e/etc',
    '/tmp/%2f/bad',
    '/tmp/%5c/bad',
    '../outside',
  ]) {
    assert.throws(() => new PoseActionLibrary({ baseUrl: badBase }), Error, `Expected baseUrl rejection for ${badBase}`);
  }

  // loadPosePreset('pose/%2e%2e') must fail upfront BEFORE manifest lookup
  let fetchCalledUpfront = 0;
  const spyNoLookupFetch = async () => {
    fetchCalledUpfront += 1;
    throw new Error('Manifest lookup should NOT have been called');
  };
  await assert.rejects(
    () => loadPosePreset('pose/%2e%2e', { fetchFn: spyNoLookupFetch }),
    Error,
  );
  assert.equal(fetchCalledUpfront, 0, 'Unsafe locator must fail upfront before manifest lookup');

  for (const badLoc of [
    'file:///etc/passwd',
    'file:///C:/repo/assets/poses/idle_relaxed.json',
    '\\\\server\\share\\pose.json',
    '//server/share/pose.json',
    'pose/%2e%2e',
    'pose/%2fsecret',
    'pose/%5csecret',
    'assets/poses/%2e%2e/secret.json',
    '../../assets/poses/idle_relaxed.json',
  ]) {
    await assert.rejects(() => loadPosePreset(badLoc, { baseUrl: REPO_ROOT }), Error);
    await assert.rejects(() => loadActionClip(badLoc, { baseUrl: REPO_ROOT }), Error);
    assert.throws(() => applyPosePreset(new StickCharacterRig(), badLoc, { library: lib }), Error);
    assert.throws(() => playCharacterAction(new StickCharacterRig(), new Timeline(), badLoc, { library: lib }), Error);
    assert.throws(() => sequenceCharacterActions(new StickCharacterRig(), new Timeline(), [badLoc], { library: lib }), Error);
  }

  // AssetAuditor: StickCharacterRig, POSE_ACTION_PROP_SET, manifestPath, and general assetRefs traversal + file:// checkDisk:false
  {
    const badRigStage = new Stage();
    const rigBadSrc = new StickCharacterRig({ id: 'rig_bad_src' });
    rigBadSrc.src = '../../assets/poses/idle_relaxed.json';
    const rigBadFilePose = new StickCharacterRig({ id: 'rig_bad_file' });
    rigBadFilePose.poseId = 'file:///C:/repo/assets/poses/idle_relaxed.json';
    const rigBadUnc = new StickCharacterRig({ id: 'rig_bad_unc' });
    rigBadUnc.actionId = '\\\\server\\share\\assets\\actions\\walk_cycle_60.json';
    const rigBadEnc = new StickCharacterRig({ id: 'rig_bad_enc' });
    rigBadEnc.poseAssetId = 'pose/%2e%2e';
    const rigBadManifestProp = new StickCharacterRig({ id: 'rig_bad_manifest' });
    rigBadManifestProp.manifestPath = '../outside/manifest.json';
    badRigStage.add(rigBadSrc, rigBadFilePose, rigBadUnc, rigBadEnc, rigBadManifestProp);

    const resRigBad = await auditAssets({
      stage: badRigStage,
      registry: lib.registry,
      checkDisk: false,
      checkFonts: false,
    });
    assert.equal(resRigBad.passed, false);
    assert.equal(resRigBad.errors.filter((e) => e.rule === 'asset-path-traversal-forbidden').length, 5);
    assert.equal(resRigBad.metrics.referencedManifestAssets, 0, 'file:/// on StickCharacterRig must NEVER silently match manifest');

    // Non-GeoMap2D/ArchivalMedia node (SvgIcon) with file:///.../assets/... fails and never matches manifest
    const badSvgStage = new Stage();
    badSvgStage.root.children.push({
      id: 'bad_svg_file',
      type: 'SvgIcon',
      src: 'file:///C:/repo/assets/icons/atom.svg',
    });
    const resSvgFile = await auditAssets({
      stage: badSvgStage,
      registry: lib.registry,
      checkDisk: false,
      checkFonts: false,
    });
    assert.equal(resSvgFile.passed, false);
    assert.ok(resSvgFile.errors.some((e) => e.rule === 'asset-path-traversal-forbidden'));
    assert.equal(resSvgFile.metrics.referencedManifestAssets, 0);

    // General assetRefs traversal (UNC, %2e/%2f/%5c, internal .., non-assets ..) on ArchivalMedia/GeoMap2D
    const badMediaStage = new Stage();
    badMediaStage.root.children.push(
      { id: 'm_unc', type: 'ArchivalMedia', src: '\\\\server\\share\\plate.png' },
      { id: 'm_enc', type: 'ArchivalMedia', src: 'assets/archival/%2e%2e/secret.png' },
      { id: 'm_int', type: 'ArchivalMedia', src: '../../assets/../package.json' },
      { id: 'm_ext', type: 'GeoMap2D', src: '../../etc/passwd' },
    );
    const resMediaBad = await auditAssets({
      stage: badMediaStage,
      registry: lib.registry,
      checkDisk: false,
      checkFonts: false,
    });
    assert.equal(resMediaBad.passed, false);
    assert.equal(resMediaBad.errors.filter((e) => e.rule === 'asset-path-traversal-forbidden').length, 4);

    // Unsafe opts.manifestPath rejected
    const resBadManifestOpt = await auditAssets({
      manifestPath: 'assets/%2e%2e/manifest.json',
      checkFonts: false,
    });
    assert.equal(resBadManifestOpt.passed, false);
    assert.ok(resBadManifestOpt.errors.some((e) => e.rule === 'asset-path-traversal-forbidden'));

    // T3-P5 & w5m6 compatibility: local repo file:/// and clean ../../assets/ on GeoMap2D & ArchivalMedia PASS
    const compatStage = new Stage();
    const mapCompat = new GeoMap2D({
      id: 'compat_map',
      src: pathToFileURL(path.join(REPO_ROOT, 'assets', 'maps', 'vietnam-regions-provinces.geojson')).href,
      syncLoad: false,
    });
    const mediaCompat = new ArchivalMedia({
      id: 'compat_plate',
      src: '../../assets/archival/manuscript-diagram-plate-hd.png',
      syncLoad: false,
    });
    compatStage.add(mapCompat, mediaCompat);
    const resCompat = await auditAssets({
      stage: compatStage,
      rootDir: REPO_ROOT,
      checkDisk: true,
      checkFonts: false,
    });
    assert.equal(resCompat.passed, true, `T3-P5/w5m6 compat audit failed: ${JSON.stringify(resCompat.errors)}`);
  }

  // -------------------------------------------------------------------------
  // HIGH-2: Prototype pollution & allowlist in validateActionClip (kf.ease)
  // -------------------------------------------------------------------------
  {
    const baseClip = {
      schema: ACTION_SCHEMA_VERSION,
      id: 'ease_test',
      name: 'Ease Test',
      category: 'Locomotion',
      tags: ['test'],
      defaultFps: 60,
      durationSec: 1.0,
      interpolation: 'catmull-rom',
      keyframes: [
        { t: 0, poseId: 'pose/idle_relaxed', ease: { kind: 'cubicBezier', x1: 0.2, y1: 0, x2: 0.8, y2: 1 } },
        { t: 0.5, poseId: 'pose/idle_alert', ease: { kind: 'spring', stiffness: 240, damping: 20, mass: 1, overshootClamping: true } },
        { t: 1, poseId: 'pose/idle_relaxed' },
      ],
      sfx: [],
    };
    const okClip = validateActionClip(baseClip);
    assert.equal(Object.isFrozen(okClip.keyframes[0].ease), true);
    assert.equal(Object.isFrozen(okClip.keyframes[1].ease), true);

    const pollutedEase = JSON.parse('{"kind":"preset","name":"linear","__proto__":{"polluted":true}}');
    assert.throws(() => validateActionClip({
      ...baseClip,
      keyframes: [
        { t: 0, poseId: 'pose/idle_relaxed', ease: pollutedEase },
        { t: 0.5, poseId: 'pose/idle_alert' },
        { t: 1, poseId: 'pose/idle_relaxed' },
      ],
    }), TypeError);

    assert.throws(() => validateActionClip({
      ...baseClip,
      keyframes: [
        { t: 0, poseId: 'pose/idle_relaxed', ease: { kind: 'cubicBezier', x1: 0.2, y1: 0, x2: 0.8, y2: 1, extraProp: 1 } },
        { t: 0.5, poseId: 'pose/idle_alert' },
        { t: 1, poseId: 'pose/idle_relaxed' },
      ],
    }), RangeError);
  }

  // -------------------------------------------------------------------------
  // HIGH-3 & HIGH-4: Mixed characterFps rig.fpsStep sync, crossfade quantization, and u=1.0 completion
  // -------------------------------------------------------------------------
  {
    // HIGH-4: walk_cycle_60 (durationSec = 0.8) at characterFps = 12 reaches u = 1.0 (rig.x === 80) at frame 60 (t = 1.0s)
    const endTl = new Timeline({ fps: 60, duration: 1.5 });
    const endRig = new StickCharacterRig({ id: 'h4_rig', x: 0, y: 120 });
    endTl.registerTarget(endRig);
    sequenceCharacterActions(endRig, endTl, [
      { action: 'walk_cycle_60', characterFps: 12 },
    ], { at: 0, library: lib });
    endTl.bake();
    endTl.evaluateFrame(60);
    assert.equal(endRig.x, 80, `Expected walk_cycle_60 at 12fps to reach x=80 at frame 60, got ${endRig.x}`);

    // HIGH-3: rig.fpsStep & getEffectiveFpsStep() stay synchronized with curr.characterFps
    const mixTl = new Timeline({ fps: 60, duration: 3.0 });
    const mixRig = new StickCharacterRig({ id: 'h3_rig', x: 0, y: 120 });
    mixTl.registerTarget(mixRig);
    sequenceCharacterActions(mixRig, mixTl, [
      { action: 'walk_cycle_60', characterFps: 12 },
      { action: 'anticipation_strike', characterFps: 60 },
    ], { at: 0, crossfadeSec: 0, library: lib });
    mixTl.bake();
    mixTl.evaluateFrame(10);
    assert.equal(mixRig.characterFps, 12);
    assert.equal(mixRig.fpsStep, 12);
    assert.equal(mixRig.getEffectiveFpsStep(), 12);
    mixTl.evaluateFrame(60);
    assert.equal(mixRig.characterFps, 60);
    assert.equal(mixRig.fpsStep, 60);
    assert.equal(mixRig.getEffectiveFpsStep(), 60);

    // HIGH-3: Crossfade alpha quantized to curr.characterFps (12fps) when curr.characterFps < sceneFps
    const cfTl = new Timeline({ fps: 60, duration: 2.0 });
    const cfRig = new StickCharacterRig({ id: 'h3_cf_rig', x: 0, y: 120 });
    cfTl.registerTarget(cfRig);
    sequenceCharacterActions(cfRig, cfTl, [
      { action: 'walk_cycle_60', characterFps: 12 },
      { action: 'anticipation_strike', characterFps: 12 },
    ], { at: 0, crossfadeSec: 0.2, library: lib });
    cfTl.bake();
    // Crossfade starts at 0.8 - 0.2 = 0.6s (frame 36) -> frames 36..39 share the same 12fps bucket
    cfTl.evaluateFrame(36);
    const cfPose36 = { ...cfRig.pose };
    cfTl.evaluateFrame(38);
    const cfPose38 = { ...cfRig.pose };
    assert.deepEqual(cfPose38, cfPose36, 'Crossfade at 12fps must hold quantized blend across sub-frames');
  }

  // -------------------------------------------------------------------------
  // MEDIUM-1: Multiple playCharacterAction calls preserve per-window cadence, smear, root chaining, and forwarded opts
  // -------------------------------------------------------------------------
  {
    const tl = new Timeline({ fps: 60, duration: 2.5 });
    const rig = new StickCharacterRig({ id: 'm1_rig', x: 0, y: 120 });
    tl.registerTarget(rig);

    playCharacterAction(rig, tl, 'walk_cycle_60', {
      characterFps: 12,
      smear: false,
      showExpression: false,
      library: lib,
    });
    playCharacterAction(rig, tl, 'anticipation_strike', {
      characterFps: 60,
      showExpression: true,
      library: lib,
    });
    tl.bake();

    // Window 1 (12fps, no smear, showExpression: false): frames 1 & 3 identical, fpsStep=12
    tl.evaluateFrame(1);
    const w1Pose1 = { ...rig.pose };
    assert.equal(rig.characterFps, 12);
    assert.equal(rig.fpsStep, 12);
    assert.equal(rig.swingSmearConfig, null);
    assert.equal(rig.showExpression, false);
    tl.evaluateFrame(3);
    assert.deepEqual({ ...rig.pose }, w1Pose1);

    // Window 2 (60fps, smear active, showExpression: true, root chained at x=80): frames 55 vs 56 evolve
    tl.evaluateFrame(48);
    assert.equal(rig.x, 80, `Expected sequential playCharacterAction to start Window 2 at chained rootX=80, got ${rig.x}`);
    tl.evaluateFrame(55);
    const w2X55 = rig.x;
    const w2Pose55 = { ...rig.pose };
    assert.equal(rig.characterFps, 60);
    assert.equal(rig.fpsStep, 60);
    assert.equal(rig.swingSmearConfig?.limb, 'handR');
    assert.equal(rig.showExpression, true);
    assert.ok(w2X55 > 60 && w2X55 < 80, `Expected anticipation_strike root chained around 80 - ~10.4, got ${w2X55}`);
    tl.evaluateFrame(56);
    const diff = Math.abs(rig.pose.shoulderR - w2Pose55.shoulderR) + Math.abs(rig.pose.torsoTilt - w2Pose55.torsoTilt);
    assert.ok(diff > 1e-4, `Expected 60fps window 2 to advance smoothly, got diff=${diff}`);

    // Forwarded applyRootOffset: false, applySquash: false, applyExpression: false, persist: false
    const optTl = new Timeline({ fps: 60, duration: 2.0 });
    const optRig = new StickCharacterRig({ id: 'm1_opts_rig', x: 10, y: 120, expression: 'curious' });
    optTl.registerTarget(optRig);
    playCharacterAction(optRig, optTl, 'walk_cycle_60', {
      at: 0,
      applyRootOffset: false,
      applySquash: false,
      applyExpression: false,
      persist: false,
      library: lib,
    });
    optTl.bake();
    optTl.evaluateFrame(24);
    assert.equal(optRig.x, 10);
    assert.equal(optRig.y, 120);
    assert.equal(optRig.scaleY, 1);
    assert.equal(optRig.expression, 'curious');
    optTl.evaluateFrame(55); // past end with persist: false -> reset to initial
    assert.equal(optRig.x, 10);
  }

  // -------------------------------------------------------------------------
  // MEDIUM-2: applyPosePreset returns rig.y with 0.00 px drift across squashed <-> unsquashed poses
  // -------------------------------------------------------------------------
  {
    const rig = new StickCharacterRig({ id: 'm2_drift_rig', x: 0, y: 120 });
    applyPosePreset(rig, 'idle_relaxed', { library: lib });
    const y0 = rig.y;
    applyPosePreset(rig, 'crouch_anticipate', { library: lib });
    assert.notEqual(rig.y, y0);
    applyPosePreset(rig, 'superhero_land', { library: lib });
    applyPosePreset(rig, 'idle_relaxed', { library: lib });
    assert.ok(Math.abs(rig.y - y0) < 1e-9, `Expected 0.00 px drift, got ${Math.abs(rig.y - y0)}`);
    assert.equal(rig.scaleY, 1);
    assert.equal(rig.scaleX, 1);
  }

  // -------------------------------------------------------------------------
  // MEDIUM-3: coupleRibbonToRig syncs ribbon.fps on non-60fps timelines and forces anchorSpace='world'
  // -------------------------------------------------------------------------
  {
    const tl30 = new Timeline({ fps: 30, duration: 2.0 });
    const rig30 = new StickCharacterRig({ id: 'm3_rig', x: -50, y: 120 });
    tl30.registerTarget(rig30);
    const ribbon = new SpringRibbon({ id: 'm3_ribbon', segments: 6, segmentLength: 10 });
    assert.equal(ribbon.anchorSpace, 'local');
    assert.equal(ribbon.fps, 60);

    playCharacterAction(rig30, tl30, 'walk_cycle_60', { at: 0, ribbon, library: lib });
    assert.equal(ribbon._anchorRig, rig30);
    assert.equal(ribbon.anchorSpace, 'world');
    assert.equal(ribbon.fps, 30);
    assert.equal(ribbon.trace.fps, 30);
    assert.ok(ribbon.durationInFrames >= Math.ceil(0.8 * 30));
  }

  // -------------------------------------------------------------------------
  // MEDIUM-4: validateActionClip rejects footLock[i][2], unknown kf.pose strings, and invalid kf.tangents keys
  // -------------------------------------------------------------------------
  {
    const base = {
      schema: ACTION_SCHEMA_VERSION,
      id: 'm4_clip',
      name: 'M4 Clip',
      category: 'Locomotion',
      tags: ['test'],
      defaultFps: 60,
      durationSec: 1.0,
      interpolation: 'hermite',
      keyframes: [
        { t: 0, pose: 'idle', tangents: { shoulderR: 1.0, x: 0, y: 0, squash: 0 } },
        { t: 0.5, pose: 'brace' },
        { t: 1.0, pose: 'point' },
      ],
      footLock: { left: [[0, 0.5]], right: [] },
      sfx: [],
    };
    const validBuiltin = validateActionClip(base);
    assert.equal(validBuiltin.keyframes[0].pose, 'idle');

    // Built-in string pose 'point' actually applies STICK_POSES.point on the rig
    const m4Tl = new Timeline({ fps: 60, duration: 1.2 });
    const m4Rig = new StickCharacterRig({ id: 'm4_rig' });
    m4Tl.registerTarget(m4Rig);
    playCharacterAction(m4Rig, m4Tl, validBuiltin, { at: 0 });
    m4Tl.bake();
    m4Tl.evaluateFrame(60);
    assert.ok(Math.abs(m4Rig.pose.shoulderR - 1.55) < 1e-6, `Expected STICK_POSES.point shoulderR=1.55, got ${m4Rig.pose.shoulderR}`);

    assert.throws(() => validateActionClip({
      ...base,
      footLock: { left: [[0, 0.5, { x: 0, y: 0 }]], right: [] },
    }), RangeError);
    assert.throws(() => validateActionClip({
      ...base,
      keyframes: [
        { t: 0, pose: 'nonexistent_pose' },
        { t: 0.5, pose: 'brace' },
        { t: 1.0, pose: 'point' },
      ],
    }), RangeError);
    assert.throws(() => validateActionClip({
      ...base,
      keyframes: [
        { t: 0, pose: '../evil' },
        { t: 0.5, pose: 'brace' },
        { t: 1.0, pose: 'point' },
      ],
    }), Error);
    assert.throws(() => validateActionClip({
      ...base,
      keyframes: [
        { t: 0, pose: 'idle', tangents: { unknownChannel: 1 } },
        { t: 0.5, pose: 'brace' },
        { t: 1.0, pose: 'point' },
      ],
    }), RangeError);
  }

  // -------------------------------------------------------------------------
  // MEDIUM-5: keyframesSeamEqual preserves ease, eyeLookOffset, and tangents on loopCount > 1
  // -------------------------------------------------------------------------
  {
    const loopClip = validateActionClip({
      schema: ACTION_SCHEMA_VERSION,
      id: 'm5_seam_clip',
      name: 'Seam Clip',
      category: 'Acting & Expression',
      tags: ['loop'],
      defaultFps: 60,
      durationSec: 1.0,
      interpolation: 'hermite',
      keyframes: [
        {
          t: 0,
          pose: 'idle',
          offsetX: 0,
          offsetY: 0,
          ease: 'expo.out',
          eyeLookOffset: { x: 0.8, y: 0 },
          tangents: { x: 400 },
        },
        {
          t: 0.5,
          pose: 'point',
          offsetX: 100,
          offsetY: 0,
          ease: 'linear',
          eyeLookOffset: { x: 0, y: 0 },
        },
        {
          t: 1,
          pose: 'idle',
          offsetX: 0,
          offsetY: 0,
          ease: 'linear',
          eyeLookOffset: { x: -0.6, y: 0 },
          tangents: { x: 0 },
        },
      ],
      sfx: [],
    });
    const loopTl = new Timeline({ fps: 60, duration: 2.5 });
    const loopRig = new StickCharacterRig({ id: 'm5_rig', x: 0, y: 120 });
    loopTl.registerTarget(loopRig);
    playCharacterAction(loopRig, loopTl, loopClip, { at: 0, loopCount: 2 });
    loopTl.bake();

    // Exact seam (t = 1.0s, frame 60) ends loop 1 at -0.6; right after (t = 1.05s, frame 63) loop 2's t=0 keyframe takes effect (0.8 -> 0 with expo.out)
    loopTl.evaluateFrame(60);
    assert.ok(Math.abs(loopRig.eyeLookOffset.x - (-0.6)) < 1e-6, `Expected loop 1 end eyeLookOffset.x=-0.6 at frame 60, got ${loopRig.eyeLookOffset.x}`);
    loopTl.evaluateFrame(3); // t = 0.05s in loop 1
    const xLoop1 = loopRig.x;
    const eyeLoop1 = { ...loopRig.eyeLookOffset };
    loopTl.evaluateFrame(63); // t = 1.05s in loop 2
    const xLoop2 = loopRig.x;
    const eyeLoop2 = { ...loopRig.eyeLookOffset };
    assert.ok(Math.abs(xLoop2 - xLoop1) < 1e-6, `Expected loop 2 ease/tangent parity (${xLoop2} vs ${xLoop1})`);
    assert.ok(eyeLoop2.x > 0.3 && Math.abs(eyeLoop2.x - eyeLoop1.x) < 1e-6, `Expected preserved loop 2 eyeLookOffset, got ${eyeLoop2.x} vs ${eyeLoop1.x}`);
  }

  // -------------------------------------------------------------------------
  // LOW-1: Single read in _readJsonAsset + REGISTRY_CACHE invalidation on manifest change
  // -------------------------------------------------------------------------
  {
    const fetchCounts = new Map();
    const manifestBytes = await fs.readFile(path.join(REPO_ROOT, 'assets', 'manifest.json'));
    const manifestObj = JSON.parse(manifestBytes.toString('utf8'));
    const countFetchFn = async (url) => {
      const rel = url.replace(/^\/+/, '');
      fetchCounts.set(rel, (fetchCounts.get(rel) ?? 0) + 1);
      const buf = await fs.readFile(path.resolve(REPO_ROOT, rel));
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    };
    const cacheReg = new AssetRegistry({ verifySha256: true });
    await cacheReg.load({ fetchFn: countFetchFn });
    await loadPosePreset('pose/idle_relaxed', { registry: cacheReg, fetchFn: countFetchFn, verifySha256: true });
    assert.equal(fetchCounts.get('assets/poses/idle_relaxed.json'), 1, 'Expected single fetch/read when verifySha256: true');

    // Replace registry.manifest -> REGISTRY_CACHE must invalidate automatically
    const emptyManifest = { version: 1, generatedBy: 'test-rotated', assets: [] };
    cacheReg._applyManifest(emptyManifest);
    assert.throws(
      () => applyPosePreset(new StickCharacterRig(), 'pose/idle_relaxed', { registry: cacheReg }),
      RangeError,
    );
    assert.equal(cacheReg.manifest.generatedBy, 'test-rotated');
    assert.ok(manifestObj.assets.length > 0);
  }

  // -------------------------------------------------------------------------
  // LOW-2: PoseActionLibrary({ renderGate }) + loadAll({ fetchFn }) avoids constructor fetch race
  // -------------------------------------------------------------------------
  {
    const origFetch = globalThis.fetch;
    let globalFetchCalls = 0;
    globalThis.fetch = async () => {
      globalFetchCalls += 1;
      throw new Error('Unexpected global fetch call during PoseActionLibrary({ renderGate }) construction');
    };
    try {
      const customFetch = async (url) => {
        const rel = url.replace(/^\/+/, '');
        const buf = await fs.readFile(path.resolve(REPO_ROOT, rel));
        return {
          ok: true,
          status: 200,
          async arrayBuffer() {
            return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          },
        };
      };
      const gate = new RenderGate();
      const gatedLib = new PoseActionLibrary({ renderGate: gate });
      const res = await gatedLib.loadAll({ fetchFn: customFetch, verifySha256: true });
      await gate.waitForReady({ checkFonts: false, checkMedia: false });
      assert.equal(globalFetchCalls, 0);
      assert.ok(res.poseCount >= 32);
      assert.ok(res.actionCount >= 18);
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  // -------------------------------------------------------------------------
  // LOW-3: docs/ROADMAP.md references ADR (001–024+)
  // -------------------------------------------------------------------------
  {
    const roadmap = await fs.readFile(path.join(REPO_ROOT, 'docs', 'ROADMAP.md'), 'utf8');
    const adrRange = roadmap.match(/\(`001`–`(\d{3})`\)/);
    assert.ok(
      adrRange && Number.parseInt(adrRange[1], 10) >= 24,
      `docs/ROADMAP.md must reference ADR range 001–024+, got ${adrRange ? adrRange[0] : 'no match'}`,
    );
  }
});

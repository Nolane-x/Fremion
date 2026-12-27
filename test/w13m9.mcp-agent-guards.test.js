/**
 * Wave 13 Milestone 9 (`W13-M9` / `ADR-075`):
 * Pillar 7 — MCP Evolution (`8/34` -> `10/46`) & Non-Destructive Agent HTTP `403` Guards.
 *
 * Pure-Node + live Studio HTTP + `createMcpDispatcher` + real stdio MCP server.
 * Zero Chrome/FFmpeg required; strictly deterministic (no unseeded RNG or wall-clock calls).
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  MCP_RESOURCES,
  MCP_SERVER_INFO,
  MCP_TOOLS,
  createMcpDispatcher,
  validateToolArgsAgainstSchema,
} from '../bin/fremion-mcp.js';
import * as studioServerMod from '../src/studio/server.js';
import { MotionSidecarStore } from '../src/studio/w12/motion-sidecar-store.js';
import { CameraSidecarStore } from '../src/studio/w12/camera-sidecar-store.js';
import { CompositorSidecarStore } from '../src/studio/w12/compositor-sidecar-store.js';
import { GraphSidecarStore } from '../src/studio/w12/graph-sidecar-store.js';
import { createDefaultCompositorSidecar } from '../src/studio/w12/sidecars/compositor-sidecar.js';
import { createDefaultGraphSidecar, GRAPH_SCHEMA, mergeGraphPatch } from '../src/studio/w12/sidecars/graph-sidecar.js';
import { validateCameraSidecar } from '../src/studio/w12/sidecars/camera-sidecar.js';
import { validateRetargetSource, validatePhysicsBindings } from '../src/studio/w12/sidecars/motion-sidecar.js';
import { MEDIAPIPE_POSE_33_NAMES } from '../src/primitives/motion-retargeter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
const launchStudioHttp = studioServerMod.startStudioServer;

function makeTempSceneSource() {
  return [
    `import { StickCharacterRig } from ${JSON.stringify(INDEX_URL)};`,
    'export default {',
    "  id: 'w13m9_mcp_scene',",
    '  width: 1920,',
    '  height: 1080,',
    '  fps: 60,',
    '  durationInFrames: 180,',
    '  setup(ctx) {',
    "    const rig = new StickCharacterRig({ id: 'hero', x: 960, y: 760 });",
    '    ctx.stage.add(rig);',
    '  },',
    '};',
    '',
  ].join('\n');
}

function makeMediaPipe33Frame(frameIdx) {
  const s = Math.sin(frameIdx * 0.25);
  const landmarks = MEDIAPIPE_POSE_33_NAMES.map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }));
  const set = (name, x, y, z = 0) => {
    const idx = MEDIAPIPE_POSE_33_NAMES.indexOf(name);
    landmarks[idx] = { x, y, z, visibility: 0.99 };
  };
  set('nose', 0.5, 0.22);
  set('left_shoulder', 0.45, 0.34);
  set('right_shoulder', 0.55, 0.34);
  set('left_elbow', 0.40, 0.44 + s * 0.04);
  set('right_elbow', 0.60, 0.42 - s * 0.05);
  set('left_wrist', 0.36, 0.54 + s * 0.06);
  set('right_wrist', 0.64, 0.36 - s * 0.08);
  set('left_hip', 0.46, 0.56);
  set('right_hip', 0.54, 0.56);
  set('left_knee', 0.45, 0.72);
  set('right_knee', 0.55 + s * 0.02, 0.72);
  set('left_ankle', 0.45, 0.88);
  set('right_ankle', 0.55 + s * 0.02, 0.88);
  set('left_heel', 0.44, 0.90);
  set('right_heel', 0.54 + s * 0.02, 0.90);
  set('left_foot_index', 0.47, 0.90);
  set('right_foot_index', 0.57 + s * 0.02, 0.90);
  return { frame: frameIdx, landmarks };
}

function makeSampleMask(id, name = 'Mặt nạ Hero') {
  return {
    id,
    name: name.normalize('NFD'),
    enabled: true,
    fillRule: 'nonzero',
    inverted: false,
    featherPx: 6,
    featherPasses: 2,
    supersample: 2,
    segmentsPerCurve: 12,
    keyframes: [
      {
        frame: 0,
        easing: 'linear',
        controlPoints: [
          { x: 100, y: 100, inTangent: { x: 0, y: 0 }, outTangent: { x: 20, y: 0 } },
          { x: 300, y: 100, inTangent: { x: -20, y: 0 }, outTangent: { x: 0, y: 20 } },
          { x: 200, y: 280, inTangent: { x: 20, y: -10 }, outTangent: { x: -20, y: -10 } },
        ],
      },
      {
        frame: 30,
        easing: 'power3.inOut',
        controlPoints: [
          { x: 120, y: 110, inTangent: { x: 0, y: 0 }, outTangent: { x: 20, y: 0 } },
          { x: 320, y: 110, inTangent: { x: -20, y: 0 }, outTangent: { x: 0, y: 20 } },
          { x: 220, y: 290, inTangent: { x: 20, y: -10 }, outTangent: { x: -20, y: -10 } },
        ],
      },
    ],
  };
}

function makeSampleTrack(id, name = 'Bảng phẳng') {
  return {
    id,
    name,
    enabled: true,
    keyframes: [
      {
        frame: 0,
        quad: [
          { x: 100, y: 100 },
          { x: 400, y: 100 },
          { x: 400, y: 300 },
          { x: 100, y: 300 },
        ],
        homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        reprojectionError: 0.12,
        valid: true,
      },
      {
        frame: 30,
        quad: [
          { x: 120, y: 105 },
          { x: 420, y: 105 },
          { x: 420, y: 305 },
          { x: 120, y: 305 },
        ],
        homography: [1, 0, 20, 0, 1, 5, 0, 0, 1],
        reprojectionError: 0.18,
        valid: true,
      },
    ],
  };
}

async function withTempWorkspace(prefix, fn) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await fn(tmpDir);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe('W13-M9: MCP Schema Inventory (`10/46`, version `1.12.1`)', () => {
  it('exposes exactly 10 unique resources and 46 unique tools while keeping version 1.12.1', () => {
    assert.equal(MCP_SERVER_INFO.version, '1.12.1');
    assert.equal(MCP_RESOURCES.length, 10);
    assert.equal(MCP_TOOLS.length, 46);

    const resUris = MCP_RESOURCES.map((r) => r.uri);
    assert.equal(new Set(resUris).size, 10, 'Duplicate MCP resource URI detected');
    assert.ok(resUris.includes('fremion://compositor'));
    assert.ok(resUris.includes('fremion://graph'));

    const toolNames = MCP_TOOLS.map((t) => t.name);
    assert.equal(new Set(toolNames).size, 46, 'Duplicate MCP tool name detected');
    for (const required of [
      'studio_compositor_get',
      'studio_compositor_patch',
      'studio_compositor_add_layer',
      'studio_compositor_add_mask',
      'studio_compositor_add_track',
      'studio_graph_get',
      'studio_graph_patch',
      'studio_graph_add_node',
      'studio_graph_validate_asset',
      'studio_character_set_state_machine',
      'studio_character_retarget_landmarks',
      'studio_camera_apply_match_move',
    ]) {
      assert.ok(toolNames.includes(required), `Missing required W13-M9 MCP tool "${required}"`);
    }
  });

  it('rejects nested prototype pollution, Symbols, getters, non-enum keys, and duplicate NFC keys with -32602', async () => {
    const dispatcher = createMcpDispatcher({ url: 'http://127.0.0.1:1', agentToken: 'tok_unused_12345' });

    const callTool = (name, args) => dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });

    // Nested __proto__ via JSON.parse
    const protoNested = JSON.parse('{"patch":{"colorGrade":{"__proto__":{"polluted":true}}}}');
    const rProto = await callTool('studio_compositor_patch', protoNested);
    assert.equal(rProto.error?.code, -32602);
    assert.equal(({}).polluted, undefined);

    // constructor / prototype inside open objects
    const rCtor = await callTool('studio_graph_patch', { patch: { metadata: { constructor: {} } } });
    assert.equal(rCtor.error?.code, -32602);
    const rProt = await callTool('studio_graph_validate_asset', { asset: { prototype: {} } });
    assert.equal(rProt.error?.code, -32602);

    // Symbol key inside open object
    const symObj = { id: 'l1' };
    symObj[Symbol('evil')] = 1;
    const rSym = await callTool('studio_compositor_add_layer', { layer: symObj });
    assert.equal(rSym.error?.code, -32602);

    // Getter accessor inside open object
    const getterObj = { id: 'sm_1' };
    Object.defineProperty(getterObj, 'seed', { get: () => 42, enumerable: true });
    const rGet = await callTool('studio_character_set_state_machine', { rigId: 'hero', stateMachine: getterObj });
    assert.equal(rGet.error?.code, -32602);

    // Non-enumerable key inside open object
    const nonEnumObj = { id: 'n1', op: 'constNumber' };
    Object.defineProperty(nonEnumObj, 'hidden', { value: 1, enumerable: false });
    const rNonEnum = await callTool('studio_graph_add_node', { node: nonEnumObj });
    assert.equal(rNonEnum.error?.code, -32602);

    // Duplicate NFC/NFD keys inside open object
    const dupNfcObj = {
      'ca\u0301': 1,
      'c\u00e1': 2,
    };
    const rDupNfc = await callTool('studio_compositor_patch', { patch: { metadata: dupNfcObj } });
    assert.equal(rDupNfc.error?.code, -32602);

    // Nested prototype key inside trackResult array item
    const badTrackResult = JSON.parse('{"frames":[{"frame":0,"homography":[1,0,0,0,1,0,0,0,1],"__proto__":{"x":1}}]}');
    const rTrackProto = await callTool('studio_camera_apply_match_move', { trackResult: badTrackResult });
    assert.equal(rTrackProto.error?.code, -32602);
  });
});

describe('W13-M9: Hardened HTTP 403 Non-Destructive Agent Guards', () => {
  it('motion-sidecar-store.js blocks every Wave 13 stateMachine mutation/clear/dup while allowing additive updates', async () => {
    await withTempWorkspace('fm-w13m9-motion-guards-', async (root) => {
      const sceneDir = path.join(root, 'scenes', 'm');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

      const store = new MotionSidecarStore({ workspaceRoot: root });

      // Agent CAN initialize stateMachine when oldCh.stateMachine === null
      await store.setCharacterPose(scenePath, 'init_actor', {
        stateMachine: {
          id: 'sm_init',
          enabled: true,
          seed: 7,
          states: [{ id: 'idle', label: 'Đứng yên', isInitial: true }],
          transitions: [],
          params: { speed: 0 },
        },
      }, { actorType: 'agent' });

      // Seed rich human-authored Wave 13 stateMachine (array blendTrees + named & anonymous layers + triggers + events)
      const richSm = {
        id: 'sm_human',
        enabled: true,
        seed: 2026,
        fps: 60,
        durationFrames: 240,
        triggers: ['attack', 'jump'],
        params: { speed: 0.5, grounded: true, mood: 'Tập trung' },
        blendTrees: [
          {
            id: 'bt_loco',
            type: '1d',
            param: 'speed',
            defaultValue: 0,
            stops: [
              { id: 'stop_idle', threshold: 0, actionId: 'idle', speed: 1 },
              { id: 'stop_walk', threshold: 1, actionId: 'walk', speed: 1.2 },
            ],
          },
        ],
        layers: [
          { id: 'sm_l1', enabled: true, boneGroup: 'arms', mode: 'override', weight: 0.8, actionId: 'wave' },
          { enabled: true, boneGroup: 'head', mode: 'additive', weight: 0.5, pose: { headTilt: 0.1 } },
        ],
        states: [
          {
            id: 'idle',
            label: 'Đứng yên',
            actionId: 'idle',
            isInitial: true,
            blendTreeId: 'bt_loco',
            pose: { torsoTilt: 0.05 },
            pose3d: { shoulderR: { abduction: 0.1, twist: 0.05 } },
            expression: 'focused',
            loop: true,
            speed: 1,
            durationFrames: 90,
            onEnterSfx: { preset: 'tick', gain: 0.4 },
            onExitSfx: 'click',
            footPlantSfx: { preset: 'tick', intervalFrames: 30, offsetFrames: 10 },
          },
          {
            id: 'walk',
            label: 'Đi bộ',
            actionId: 'walk',
            isInitial: false,
          },
        ],
        transitions: [
          {
            id: 'tr_1',
            from: 'idle',
            to: 'walk',
            condition: 'speed > 0.4 && grounded',
            durationFrames: 12,
            easing: 'power3.inOut',
            priority: 5,
            trigger: 'jump',
            hasExitTime: true,
            exitTime: 0.75,
            onTransitionSfx: { preset: 'whoosh', gain: 0.3 },
            interruptible: false,
          },
        ],
        events: [
          { frame: 30, type: 'setParam', name: 'speed', value: 0.9 },
          { frame: 60, type: 'trigger', name: 'jump' },
        ],
      };

      const savedHuman = await store.setCharacterPose(scenePath, 'hero', { stateMachine: richSm }, { actorType: 'human' });
      const baseSm = savedHuman.extra.character.stateMachine;
      const cloneSm = () => JSON.parse(JSON.stringify(baseSm));

      const badAgentSmList = [
        // Clear stateMachine
        null,
        // Top-level Wave 13 scalars
        { ...cloneSm(), enabled: false },
        { ...cloneSm(), seed: 99 },
        { ...cloneSm(), fps: 30 },
        { ...cloneSm(), durationFrames: 120 },
        (() => { const s = cloneSm(); delete s.seed; return s; })(),
        (() => { const s = cloneSm(); delete s.enabled; return s; })(),
        (() => { const s = cloneSm(); delete s.blendTrees; return s; })(),
        (() => { const s = cloneSm(); delete s.layers; return s; })(),
        (() => { const s = cloneSm(); delete s.triggers; return s; })(),
        (() => { const s = cloneSm(); delete s.events; return s; })(),
        // State Wave 13 fields & extra unknown fields (guard/foleyPreset/blendTree)
        (() => { const s = cloneSm(); s.states[0].pose.torsoTilt = 0.2; return s; })(),
        (() => { const s = cloneSm(); delete s.states[0].pose; return s; })(),
        (() => { const s = cloneSm(); s.states[0].pose3d.shoulderR.twist = 0.9; return s; })(),
        (() => { const s = cloneSm(); s.states[0].blendTreeId = null; return s; })(),
        (() => { const s = cloneSm(); s.states[0].blendTree = 'fake'; return s; })(),
        (() => { const s = cloneSm(); s.states[0].expression = 'shocked'; return s; })(),
        (() => { const s = cloneSm(); s.states[0].loop = false; return s; })(),
        (() => { const s = cloneSm(); s.states[0].speed = 2; return s; })(),
        (() => { const s = cloneSm(); s.states[0].durationFrames = 45; return s; })(),
        (() => { const s = cloneSm(); s.states[0].onEnterSfx = { preset: 'whoosh', gain: 0.4 }; return s; })(),
        (() => { const s = cloneSm(); s.states[0].onExitSfx = 'whoosh'; return s; })(),
        (() => { const s = cloneSm(); s.states[0].footPlantSfx.intervalFrames = 15; return s; })(),
        // Duplicate trimmed state id -> 403 before merge
        (() => { const s = cloneSm(); s.states.push({ ...s.states[0], id: '  idle  ' }); return s; })(),
        // Transition Wave 13 fields & extra unknown keys
        (() => { const s = cloneSm(); s.transitions[0].hasExitTime = false; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].exitTime = 0.2; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].priority = 1; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].trigger = 'attack'; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].onTransitionSfx = { preset: 'impact', gain: 0.3 }; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].interruptible = true; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].guard = 'true'; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].foleyPreset = 'click'; return s; })(),
        // Duplicate trimmed transition id -> 403
        (() => { const s = cloneSm(); s.transitions.push({ ...s.transitions[0], id: '  tr_1  ' }); return s; })(),
        // Params mutation / removal / duplicate trimmed key & type-coercion bypasses -> 403
        (() => { const s = cloneSm(); s.params.speed = 1.5; return s; })(),
        (() => { const s = cloneSm(); delete s.params.mood; return s; })(),
        (() => { const s = cloneSm(); s.params['  speed  '] = 9; return s; })(),
        (() => { const s = cloneSm(); s.states[0].label = ['Đứng yên']; return s; })(),
        (() => { const s = cloneSm(); s.states[0].clipId = ['x']; return s; })(),
        (() => { const s = cloneSm(); s.states[0].actionId = ['idle']; return s; })(),
        (() => { const s = cloneSm(); s.states[0].isInitial = 'yes'; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].condition = ['speed > 0.4 && grounded']; return s; })(),
        (() => { const s = cloneSm(); s.transitions[0].easing = ['power3.inOut']; return s; })(),
        // BlendTrees mutation / container mismatch / duplicate id
        (() => { const s = cloneSm(); s.blendTrees[0].stops[0].threshold = 0.2; return s; })(),
        (() => { const s = cloneSm(); s.blendTrees = { bt_loco: s.blendTrees[0] }; return s; })(),
        (() => { const s = cloneSm(); s.blendTrees.push({ ...s.blendTrees[0], id: '  bt_loco  ' }); return s; })(),
        // Layers named mutation / anonymous reorder / duplicate id
        (() => { const s = cloneSm(); s.layers[0].weight = 0.1; return s; })(),
        (() => { const s = cloneSm(); s.layers[1].pose.headTilt = 0.3; return s; })(),
        (() => { const s = cloneSm(); s.layers.push({ ...s.layers[0], id: '  sm_l1  ' }); return s; })(),
        (() => { const s = cloneSm(); s.layers.splice(1, 1); return s; })(),
        // Triggers drop / duplicate trimmed
        (() => { const s = cloneSm(); s.triggers = ['attack']; return s; })(),
        (() => { const s = cloneSm(); s.triggers = ['attack', 'jump', '  jump  ']; return s; })(),
        // Events drop / modify
        (() => { const s = cloneSm(); s.events = [s.events[0]]; return s; })(),
        (() => { const s = cloneSm(); s.events[0].value = 0.1; return s; })(),
      ];

      for (let i = 0; i < badAgentSmList.length; i += 1) {
        await assert.rejects(
          () => store.setCharacterPose(scenePath, 'hero', { stateMachine: badAgentSmList[i] }, { actorType: 'agent' }),
          (err) => err?.statusCode === 403,
          `Expected 403 for bad stateMachine mutation #${i}`,
        );
      }

      // Non-destructive agent addition (new state, transition, blendTree, layer, trigger, event, param) succeeds!
      const additiveSm = cloneSm();
      additiveSm.triggers.push('wave_hi');
      additiveSm.params.agentEnergy = 0.9;
      additiveSm.blendTrees.push({
        id: 'bt_agent',
        type: '2d',
        paramX: 'speed',
        paramY: 'agentEnergy',
        nodes: [{ x: 0, y: 0, actionId: 'idle' }],
      });
      additiveSm.layers.push({ id: 'sm_l_agent', enabled: true, boneGroup: 'armR', mode: 'additive', weight: 0.4, actionId: 'point' });
      additiveSm.states.push({ id: 'wave_state', label: 'Vẫy tay', actionId: 'wave', isInitial: false });
      additiveSm.transitions.push({ id: 'tr_agent', from: 'walk', to: 'wave_state', condition: 'agentEnergy > 0.5', trigger: 'wave_hi' });
      additiveSm.events.push({ frame: 90, type: 'trigger', name: 'wave_hi' });

      const added = await store.setCharacterPose(scenePath, 'hero', { stateMachine: additiveSm }, { actorType: 'agent' });
      assert.equal(added.extra.character.stateMachine.states.length, 3);
      assert.equal(added.extra.character.stateMachine.params.agentEnergy, 0.9);
      assert.equal(added.extra.character.stateMachine.seed, 2026);
      assert.equal(added.extra.character.stateMachine.layers.length, 3);
      assert.equal(added.extra.character.stateMachine.blendTrees.length, 2);

      // Literal string label "null" must NOT be bypassed by passing label: null
      const nullLabelSm = {
        id: 'sm_null_label',
        states: [{ id: 's_null', label: 'null', isInitial: true }, { id: 's_next', label: 'Next', isInitial: false }],
        transitions: [{ id: 'tr_nt', from: 's_null', to: 's_next', trigger: null }],
        params: {},
      };
      await store.setCharacterPose(scenePath, 'hero_nl', { stateMachine: nullLabelSm }, { actorType: 'human' });
      await assert.rejects(
        () => store.setCharacterPose(scenePath, 'hero_nl', {
          stateMachine: { ...nullLabelSm, states: [{ id: 's_null', label: null, isInitial: true }, nullLabelSm.states[1]] },
        }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );
      // trigger: null accepts '' (normalizes to null) and rejects forbidden identifiers with 400
      await store.setCharacterPose(scenePath, 'hero_nl', {
        stateMachine: { ...nullLabelSm, transitions: [{ ...nullLabelSm.transitions[0], trigger: '' }] },
      }, { actorType: 'agent' });
      for (const badTrig of ['  __proto__  ', 'constructor', 'prototype']) {
        await assert.rejects(
          () => store.setCharacterPose(scenePath, 'hero_nl', {
            stateMachine: { ...nullLabelSm, transitions: [{ ...nullLabelSm.transitions[0], trigger: badTrig }] },
          }, { actorType: 'agent' }),
          (err) => err?.statusCode === 400,
        );
      }
      // Absent trigger on human transition rejects agent trigger injection (incl. __proto__) with 403
      const absentTrigSm = {
        id: 'sm_absent_trig',
        states: [{ id: 'a', isInitial: true }, { id: 'b', isInitial: false }],
        transitions: [{ id: 't_a', from: 'a', to: 'b' }],
        params: {},
      };
      await store.setCharacterPose(scenePath, 'hero_at', { stateMachine: absentTrigSm }, { actorType: 'human' });
      await assert.rejects(
        () => store.setCharacterPose(scenePath, 'hero_at', {
          stateMachine: { ...absentTrigSm, transitions: [{ id: 't_a', from: 'a', to: 'b', trigger: '__proto__' }] },
        }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );

      // Object-form blendTrees duplicate NFC key & mutation -> 403
      const objBtSm = {
        id: 'sm_obj',
        states: [{ id: 's1', isInitial: true }],
        transitions: [],
        params: {},
        blendTrees: {
          bt_map: { type: '1d', stops: [{ threshold: 0, actionId: 'idle' }] },
        },
      };
      await store.setCharacterPose(scenePath, 'hero_obj', { stateMachine: objBtSm }, { actorType: 'human' });
      await assert.rejects(
        () => store.setCharacterPose(scenePath, 'hero_obj', {
          stateMachine: {
            ...objBtSm,
            blendTrees: { bt_map: objBtSm.blendTrees.bt_map, '  bt_map  ': objBtSm.blendTrees.bt_map },
          },
        }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );
      await assert.rejects(
        () => store.setCharacterPose(scenePath, 'hero_obj', {
          stateMachine: {
            ...objBtSm,
            blendTrees: { bt_map: { type: '1d', stops: [{ threshold: 0.5, actionId: 'idle' }] } },
          },
        }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );
    });
  });

  it('compositor-sidecar-store.js locks enabled against ANY flip (false->true and true->false -> 403)', async () => {
    await withTempWorkspace('fm-w13m9-comp-enabled-', async (root) => {
      const sceneDir = path.join(root, 'scenes', 'c');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

      const store = new CompositorSidecarStore({ workspaceRoot: root });
      // Default enabled is false -> agent cannot flip false -> true
      await assert.rejects(
        () => store.patch(scenePath, { enabled: true }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );
      await assert.rejects(
        () => store.patch(scenePath, { enabled: 'yes' }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );
      // Human enables -> agent cannot flip true -> false
      const enabledDoc = createDefaultCompositorSidecar(0);
      enabledDoc.enabled = true;
      await store.save(scenePath, enabledDoc, { expectedSeq: 0 });
      await assert.rejects(
        () => store.patch(scenePath, { enabled: false }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );
    });
  });

  it('graph-sidecar-store.js locks scalar fields (width/height/x/y/name/stroke/fill/accentColor) and invalid same-length ports -> 403', async () => {
    await withTempWorkspace('fm-w13m9-graph-guards-', async (root) => {
      const sceneDir = path.join(root, 'scenes', 'g');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

      const store = new GraphSidecarStore({ workspaceRoot: root });
      const base = createDefaultGraphSidecar(0);
      base.enabled = true;
      base.nodes = [
        { id: 'n1', op: 'constNumber', params: { value: 40 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
        { id: 'p1', op: 'polygonRing', params: { sides: 6 }, inputs: [{ name: 'radius', type: 'number' }], outputs: [{ name: 'geometry', type: 'geometry' }] },
      ];
      base.edges = [{ id: 'e1', fromNode: 'n1', fromPort: 'value', toNode: 'p1', toPort: 'radius' }];
      const saved = await store.save(scenePath, base, { expectedSeq: 0 });

      const lockedScalars = [
        { width: 800 },
        { height: 500 },
        { x: 120 },
        { y: -40 },
        { name: 'Hijacked Graph' },
        { name: 123 },
        { stroke: '#14B8A6' },
        { fill: '#111115' },
        { accentColor: '#60A5FA' },
        { accentColor: 'bad' },
      ];
      for (const patch of lockedScalars) {
        await assert.rejects(
          () => store.patch(scenePath, patch, { actorType: 'agent' }),
          (err) => err?.statusCode === 403,
          `Expected 403 for locked graph scalar patch ${JSON.stringify(patch)}`,
        );
      }

      // Same-length invalid / mutated inputs & outputs on existing node MUST return 403 (never fall through to 400!)
      const badPortPatches = [
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], inputs: [{ name: 'bad' }] }] },
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], inputs: [{ name: 'radius', type: 'string' }] }] },
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], inputs: [{ name: 'radius', type: 'number', optional: true }] }] },
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], inputs: [{ name: 'radius', type: 'number', extra: 1 }] }] },
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], inputs: { radius: 'string' } }] },
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], inputs: { wrong: 'number' } }] },
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], outputs: [{ name: 'geometry', type: 'mesh' }] }] },
        { nodes: [{ ...saved.graph.nodes[0], outputs: [{ name: 'value', type: 'number', multiple: true }] }, saved.graph.nodes[1]] },
        { nodes: [saved.graph.nodes[0], { ...saved.graph.nodes[1], outputs: [{ name: 'geometry', type: 'geometry', default: {} }] }] },
      ];
      for (const patch of badPortPatches) {
        await assert.rejects(
          () => store.patch(scenePath, patch, { actorType: 'agent' }),
          (err) => err?.statusCode === 403,
          `Expected 403 (not 400!) for graph port patch ${JSON.stringify(patch)}`,
        );
      }

      // Duplicate NFC keys inside port default object MUST return 403 (not 400!)
      const nfcDefaultGraph = createDefaultGraphSidecar(saved.graph.seq);
      nfcDefaultGraph.enabled = true;
      nfcDefaultGraph.nodes = [
        ...saved.graph.nodes,
        { id: 'n_nfc', op: 'customOp', params: {}, inputs: [{ name: 'cfg', type: 'any', default: { 'c\u00e1': 2 } }], outputs: [{ name: 'out', type: 'any' }] },
      ];
      nfcDefaultGraph.edges = saved.graph.edges;
      await store.save(scenePath, nfcDefaultGraph, { expectedSeq: saved.graph.seq });
      await assert.rejects(
        () => store.patch(scenePath, {
          nodes: [
            ...saved.graph.nodes,
            { ...nfcDefaultGraph.nodes[2], inputs: [{ name: 'cfg', type: 'any', default: { 'ca\u0301': 1, 'c\u00e1': 2 } }] },
          ],
        }, { actorType: 'agent' }),
        (err) => err?.statusCode === 403,
      );

      // Valid round-trip with shorthand object-map ports + adding a brand new node succeeds!
      const okAdded = await store.patch(scenePath, {
        nodes: [
          saved.graph.nodes[0],
          { ...saved.graph.nodes[1], inputs: { radius: 'number' } },
          nfcDefaultGraph.nodes[2],
          { id: 'w1', op: 'waveSine', params: {}, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
        ],
      }, { actorType: 'agent' });
      assert.equal(okAdded.graph.nodes.length, 4);

      // MEDIUM-1: top-level graph.id locked against string mismatch AND non-string -> 403
      for (const badId of ['hijacked_graph', 123, null]) {
        await assert.rejects(
          () => store.patch(scenePath, { id: badId }, { actorType: 'agent' }),
          (err) => err?.statusCode === 403,
          `Expected 403 for graph.id=${JSON.stringify(badId)}`,
        );
      }

      // LOW-4: deepMergeMetadata normalizes NFD keys to NFC without creating duplicate keys
      const mergedNfd = mergeGraphPatch(
        { ...okAdded.graph, metadata: { 'caf\u00e9': { count: 1 } } },
        { metadata: { 'cafe\u0301': { extra: 2 } } },
      );
      assert.deepEqual(Object.keys(mergedNfd.metadata), ['caf\u00e9']);
      assert.deepEqual(mergedNfd.metadata['caf\u00e9'], { count: 1, extra: 2 });
    });
  });

  it('enforces W13-M9 QA remediation guards (HIGH-1/2, MEDIUM-2/3/4/5, LOW-3) on motion & camera stores', async () => {
    // Direct validators reject duplicate normalized keys with 400 (HIGH-1, HIGH-2)
    const long64 = 'k'.repeat(64);
    assert.throws(() => validateRetargetSource({ mapping: { left_hip: 'hipL', '  left_hip  ': 'hipR' } }), (e) => e.statusCode === 400);
    assert.throws(() => validateRetargetSource({ mapping: { 'cafe\u0301': 'head', 'caf\u00e9': 'torsoTilt' } }), (e) => e.statusCode === 400);
    assert.throws(() => validateRetargetSource({ mapping: { [`${long64}a`]: 'head', [`${long64}b`]: 'torsoTilt' } }), (e) => e.statusCode === 400);
    assert.throws(() => validateRetargetSource({ mapping: { '   ': 'head' } }), (e) => e.statusCode === 400);

    const long120 = 't'.repeat(120);
    assert.throws(() => validatePhysicsBindings([
      { socket: 'handR', targetId: 'wand' },
      { socket: 'handR', targetId: '  wand  ' },
    ]), (e) => e.statusCode === 400);
    assert.throws(() => validatePhysicsBindings([
      { socket: 'handR', targetId: 'cafe\u0301' },
      { socket: 'handR', targetId: 'caf\u00e9' },
    ]), (e) => e.statusCode === 400);
    assert.throws(() => validatePhysicsBindings([
      { socket: 'handR', targetId: `${long120}a` },
      { socket: 'handR', targetId: `${long120}b` },
    ]), (e) => e.statusCode === 400);

    // LOW-3: array accessor / non-enumerable / forbidden own keys rejected with -32602
    const disp = createMcpDispatcher({ url: 'http://127.0.0.1:1', agentToken: 'tok_arr_12345' });
    const callArrTool = (arr) => disp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'studio_graph_add_node', arguments: { node: { id: 'n_arr', op: 'constNumber' }, edges: arr } },
    });
    const arrGetter = [];
    Object.defineProperty(arrGetter, 'bad', { get: () => 1, enumerable: true });
    assert.equal((await callArrTool(arrGetter)).error?.code, -32602);
    const arrNonEnum = [];
    Object.defineProperty(arrNonEnum, 'hidden', { value: 1, enumerable: false });
    assert.equal((await callArrTool(arrNonEnum)).error?.code, -32602);
    const arrProto = [];
    Object.defineProperty(arrProto, 'constructor', { value: {}, enumerable: true });
    assert.equal((await callArrTool(arrProto)).error?.code, -32602);
    const arrExtraNestedGetter = [];
    const nestedPoison = {};
    Object.defineProperty(nestedPoison, 'evil', { get: () => 1, enumerable: true });
    arrExtraNestedGetter.extra = nestedPoison;
    assert.equal((await callArrTool(arrExtraNestedGetter)).error?.code, -32602);
    const arrItemGetter = [nestedPoison];
    assert.match(validateToolArgsAgainstSchema(arrItemGetter, { type: 'array' }) || '', /accessor/i);

    await withTempWorkspace('fm-w13m9-qa-rem-', async (root) => {
      const sceneDir = path.join(root, 'scenes', 'rem');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

      const mStore = new MotionSidecarStore({ workspaceRoot: root });
      const cStore = new CameraSidecarStore({ workspaceRoot: root });

      await mStore.setCharacterPose(scenePath, 'hero', {
        retargetSource: {
          kind: 'video-pose',
          sourceRef: '',
          confidenceMin: 0.6,
          fps: 30,
          mapping: { left_hip: 'hipL', 'caf\u00e9': 'head', [long64]: 'torsoTilt' },
        },
        behaviorIntent: { mood: 'curious', focusTargetId: 'eq_1', energy: 0.7, notes: 'keep' },
        physicsBindings: [
          { socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 150, damping: 14, seed: 7 },
          { socket: 'handL', targetId: 'caf\u00e9', mode: 'rigid', stiffness: 120, damping: 12, seed: 42 },
          { socket: 'footR', targetId: long120, mode: 'follow', stiffness: 100, damping: 10, seed: 5 },
        ],
      }, { actorType: 'human' });
      const lRes = await mStore.addLayer(scenePath, { rigId: 'hero', id: 'l_h', name: 'H' });
      const kRes = await mStore.addKeyframe(scenePath, { rigId: 'hero', layerId: lRes.extra.layer.id, id: 'k_h', frame: 0, pose: { shoulderR: 0.5 } });
      const clRes = await mStore.addClip(scenePath, { rigId: 'hero', id: 'c_h', actionId: 'walk', startFrame: 10, durationFrames: 60, speed: 1, loop: false, blendInFrames: 6, blendOutFrames: 6, weight: 0.8 });
      const baseDoc = (await mStore.load(scenePath)).motion;
      const baseHero = baseDoc.characters[0];

      // HIGH-1: retargetSource.mapping collisions & non-string value -> 403
      for (const badMap of [
        { left_hip: 'hipL', '  left_hip  ': 'hipR', 'caf\u00e9': 'head', [long64]: 'torsoTilt' },
        { left_hip: 'hipL', 'cafe\u0301': 'elbowR', 'caf\u00e9': 'head', [long64]: 'torsoTilt' },
        { left_hip: 'hipL', 'caf\u00e9': 'head', [`${long64}a`]: 'torsoTilt', [`${long64}b`]: 'headTilt' },
        { left_hip: 123, 'caf\u00e9': 'head', [long64]: 'torsoTilt' },
      ]) {
        await assert.rejects(
          () => mStore.setCharacterPose(scenePath, 'hero', { retargetSource: { ...baseHero.retargetSource, mapping: badMap } }, { actorType: 'agent' }),
          (e) => e?.statusCode === 403,
        );
      }

      // HIGH-2: physicsBindings duplicate normalized collisions -> 403
      for (const badBinds of [
        [...baseHero.physicsBindings, { socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 99, damping: 14, seed: 7 }],
        [...baseHero.physicsBindings, { socket: 'handR', targetId: '  wand  ', mode: 'spring', stiffness: 99, damping: 14, seed: 7 }],
        [...baseHero.physicsBindings, { socket: 'handL', targetId: 'cafe\u0301', mode: 'rigid', stiffness: 1, damping: 1, seed: 42 }],
        [...baseHero.physicsBindings, { socket: 'footR', targetId: `${long120}xyz`, mode: 'follow', stiffness: 1, damping: 1, seed: 5 }],
      ]) {
        await assert.rejects(
          () => mStore.setCharacterPose(scenePath, 'hero', { physicsBindings: badBinds }, { actorType: 'agent' }),
          (e) => e?.statusCode === 403,
        );
      }

      // MEDIUM-2: non-string / non-number coercions on seams throw 403 (never 400 / String() coercion)
      for (const badPatch of [
        { retargetSource: { ...baseHero.retargetSource, kind: 123 } },
        { retargetSource: { ...baseHero.retargetSource, sourceRef: ['take.mp4'] } },
        { retargetSource: { ...baseHero.retargetSource, confidenceMin: '0.6' } },
        { retargetSource: { ...baseHero.retargetSource, fps: '30' } },
        { behaviorIntent: { ...baseHero.behaviorIntent, mood: 42 } },
        { behaviorIntent: { ...baseHero.behaviorIntent, focusTargetId: 99 } },
        { behaviorIntent: { ...baseHero.behaviorIntent, notes: { toString: () => 'keep' } } },
        { behaviorIntent: { ...baseHero.behaviorIntent, energy: '0.7' } },
        { physicsBindings: [{ ...baseHero.physicsBindings[0], mode: 123 }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] },
        { physicsBindings: [{ ...baseHero.physicsBindings[0], stiffness: '150' }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] },
        { physicsBindings: [{ ...baseHero.physicsBindings[0], damping: null }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] },
        { physicsBindings: [{ ...baseHero.physicsBindings[0], seed: '7' }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] },
      ]) {
        await assert.rejects(
          () => mStore.setCharacterPose(scenePath, 'hero', badPatch, { actorType: 'agent' }),
          (e) => e?.statusCode === 403,
          `Expected 403 for coerced seam patch ${JSON.stringify(badPatch)}`,
        );
      }

      // MEDIUM-3: retargetSource.sourceRef ''->'agent.mp4', behaviorIntent.energy, physicsBindings tuning, and clip timing/weight locked -> 403
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { retargetSource: { ...baseHero.retargetSource, sourceRef: 'agent.mp4' } }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { behaviorIntent: { ...baseHero.behaviorIntent, energy: 0.9 } }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { physicsBindings: [{ ...baseHero.physicsBindings[0], stiffness: 90 }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { physicsBindings: [{ ...baseHero.physicsBindings[0], damping: 20 }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { physicsBindings: [{ ...baseHero.physicsBindings[0], mode: 'cloth' }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { physicsBindings: [{ ...baseHero.physicsBindings[0], seed: 8 }, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      for (const clipDelta of [
        { actionId: 'idle' },
        { enabled: false },
        { enabled: 'false' },
        { startFrame: 99 },
        { durationFrames: 30 },
        { speed: 2 },
        { trimIn: 0.2 },
        { trimOut: 0.8 },
        { loop: true },
        { reverse: true },
        { blendInFrames: 2 },
        { blendOutFrames: 2 },
        { weight: 0.3 },
        { mode: 'additive' },
        { boneGroup: 'arms' },
      ]) {
        await assert.rejects(
          () => mStore.patch(scenePath, { characters: [{ rigId: 'hero', clips: [{ ...clRes.extra.clip, ...clipDelta }] }] }, { actorType: 'agent' }),
          (e) => e?.statusCode === 403,
          `Expected 403 for clip patch ${JSON.stringify(clipDelta)}`,
        );
      }
      // Non-boolean enabled on active character / layer -> 403 (never 400)
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { enabled: 'false' }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.patch(scenePath, { characters: [{ rigId: 'hero', enabled: 'false' }] }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.patch(scenePath, { characters: [{ rigId: 'hero', layers: [{ ...lRes.extra.layer, enabled: 'false' }] }] }, { actorType: 'agent' }), (e) => e?.statusCode === 403);

      // TOCTOU getter bypasses on setCharacterPose (retargetSource.mapping & physicsBindings.stiffness) rejected with 400 before mutation
      let mapReads = 0;
      const toctouMap = { 'caf\u00e9': 'head', [long64]: 'torsoTilt' };
      Object.defineProperty(toctouMap, 'left_hip', { enumerable: true, get: () => (++mapReads < 3 ? 'hipL' : 'hipR') });
      await assert.rejects(
        () => mStore.setCharacterPose(scenePath, 'hero', { retargetSource: { ...baseHero.retargetSource, mapping: toctouMap } }, { actorType: 'agent' }),
        (e) => e?.statusCode === 400,
      );
      let stiffReads = 0;
      const toctouBind = { ...baseHero.physicsBindings[0] };
      Object.defineProperty(toctouBind, 'stiffness', { enumerable: true, get: () => (++stiffReads < 5 ? 150 : 1) });
      await assert.rejects(
        () => mStore.setCharacterPose(scenePath, 'hero', { physicsBindings: [toctouBind, baseHero.physicsBindings[1], baseHero.physicsBindings[2]] }, { actorType: 'agent' }),
        (e) => e?.statusCode === 400,
      );

      // jointConstraints: null, bone: null, explicit undefined, or padded bone key on PATCH & POST /constraints -> 403 (never wipe human locks!)
      await mStore.setCharacterConstraints(scenePath, 'hero', { shoulderR: { minAngle: -0.2, maxAngle: 0.2, twistLimit: 0.2, rule: 'ball' } }, { actorType: 'human' });
      for (const badJc of [
        null,
        { shoulderR: null },
        { shoulderR: undefined },
        { shoulderR: { minAngle: undefined } },
        { '  shoulderR  ': { minAngle: -2 } },
      ]) {
        await assert.rejects(
          () => mStore.patch(scenePath, { characters: [{ rigId: 'hero', jointConstraints: badJc }] }, { actorType: 'agent' }),
          (e) => e?.statusCode === 403,
          `Expected 403 for PATCH jointConstraints=${JSON.stringify(badJc)}`,
        );
      }
      await assert.rejects(
        () => mStore.setCharacterConstraints(scenePath, 'hero', { jointConstraints: null }, { actorType: 'agent' }),
        (e) => e?.statusCode === 403,
      );
      await assert.rejects(
        () => mStore.setCharacterConstraints(scenePath, 'hero', { shoulderR: null }, { actorType: 'agent' }),
        (e) => e?.statusCode === 403,
      );
      const afterJc = (await mStore.load(scenePath)).motion.characters.find((c) => c.rigId === 'hero').jointConstraints.shoulderR;
      assert.equal(afterJc.minAngle, -0.2);
      assert.equal(afterJc.maxAngle, 0.2);

      // MEDIUM-5: dupIds on PATCH layers/keyframes/clips -> 403, explicit energy:undefined -> 403, getter in patch() -> 400
      await assert.rejects(
        () => mStore.patch(scenePath, { characters: [{ rigId: 'hero', layers: [lRes.extra.layer, { ...lRes.extra.layer, id: '  l_h  ', mode: 'additive' }] }] }, { actorType: 'agent' }),
        (e) => e?.statusCode === 403,
      );
      await assert.rejects(
        () => mStore.patch(scenePath, { characters: [{ rigId: 'hero', layers: [{ ...lRes.extra.layer, keyframes: [kRes.extra.keyframe, { ...kRes.extra.keyframe, id: '  k_h  ', frame: 20 }] }] }] }, { actorType: 'agent' }),
        (e) => e?.statusCode === 403,
      );
      await assert.rejects(
        () => mStore.patch(scenePath, { characters: [{ rigId: 'hero', clips: [clRes.extra.clip, { ...clRes.extra.clip, id: '  c_h  ', speed: 2 }] }] }, { actorType: 'agent' }),
        (e) => e?.statusCode === 403,
      );
      await assert.rejects(
        () => mStore.patch(scenePath, { characters: [{ rigId: 'hero', behaviorIntent: { energy: undefined } }] }, { actorType: 'agent' }),
        (e) => e?.statusCode === 403,
      );
      const getterPatch = {};
      Object.defineProperty(getterPatch, 'enabled', { get: () => true, enumerable: true });
      await assert.rejects(() => mStore.patch(scenePath, getterPatch, { actorType: 'agent' }), (e) => e?.statusCode === 400);

      // MEDIUM-4: human-disabled motion & camera (seq > 0, enabled: false) stay locked against agent re-enable
      await mStore.patch(scenePath, { enabled: false }, { actorType: 'human' });
      await assert.rejects(() => mStore.patch(scenePath, { enabled: true }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { enable: true }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      const poseWhileDisabled = await mStore.setCharacterPose(scenePath, 'hero', { pose: { headTilt: 0.1 } }, { actorType: 'agent' });
      assert.equal(poseWhileDisabled.motion.enabled, false, 'Agent POST /pose must not flip human-disabled motion back on');
      await assert.rejects(() => mStore.setCharacterPose(scenePath, 'hero', { enable: 'yes' }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      await assert.rejects(() => mStore.addLayer(scenePath, { rigId: 'hero', id: 'l_en_fail', enable: true }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      assert.equal((await mStore.addLayer(scenePath, { rigId: 'hero', id: 'l_dis_ok' }, { actorType: 'agent' })).motion.enabled, false);
      assert.equal((await mStore.addKeyframe(scenePath, { rigId: 'hero', layerId: 'l_dis_ok', id: 'k_dis_ok', frame: 5 }, { actorType: 'agent' })).motion.enabled, false);
      assert.equal((await mStore.addClip(scenePath, { rigId: 'hero', id: 'c_dis_ok', actionId: 'idle' }, { actorType: 'agent' })).motion.enabled, false);
      await assert.rejects(() => mStore.setCharacterConstraints(scenePath, 'hero', { enable: true }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
      assert.equal((await mStore.setCharacterConstraints(scenePath, 'hero', {}, { actorType: 'agent' })).motion.enabled, false);

      await cStore.patch(scenePath, { enabled: false }, { actorType: 'human' });
      await assert.rejects(() => cStore.patch(scenePath, { enabled: true }, { actorType: 'agent' }), (e) => e?.statusCode === 403);
    });
  });
});

describe('W13-M9: Live End-to-End 12 New MCP Tools & 2 New Resources against startStudioServer', () => {
  it('executes all 12 tools + reads fremion://compositor & fremion://graph + enforces 403/412 & stdio parity', async () => {
    await withTempWorkspace('fm-w13m9-live-', async (tmpRoot) => {
      const projectsRoot = path.join(tmpRoot, 'projects');
      const packagesRoot = path.join(tmpRoot, 'packages');
      const userLibraryRoot = path.join(tmpRoot, 'user-lib');
      const sceneDir = path.join(tmpRoot, 'scenes', 'live');
      const registryPath = path.join(tmpRoot, 'sessions.json');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, makeTempSceneSource(), 'utf8');

      const desktopToken = 'desk_tok_w13m9_1234567890';
      const agentToken = 'agent_tok_w13m9_1234567890';
      const studio = await launchStudioHttp(scenePath, {
        port: 0,
        host: '127.0.0.1',
        watch: false,
        desktopMode: true,
        desktopToken,
        agentToken,
        projectsRoot,
        packagesRoot,
        userLibraryRoot,
        sessionRegistryPath: registryPath,
      });

      const callMcp = async (dispatcher, name, args = {}) => dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      });

      const parseTextJson = (res) => {
        assert.equal(res.error, undefined, `Unexpected RPC error: ${JSON.stringify(res.error)}`);
        assert.equal(res.result?.isError, undefined, `Unexpected tool error: ${res.result?.content?.[0]?.text}`);
        return JSON.parse(res.result.content[0].text);
      };

      const humanHeaders = {
        'Content-Type': 'application/json',
        Origin: studio.url,
        'X-Fremion-Token': studio.csrfToken,
        'X-Fremion-Desktop-Token': desktopToken,
      };

      try {
        const dispatcher = createMcpDispatcher({ url: studio.url, agentToken });
        await dispatcher.handleMessage({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });

        // 1. Resources: fremion://compositor & fremion://graph
        const compRes = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'fremion://compositor' } });
        assert.equal(JSON.parse(compRes.result.contents[0].text).compositor.schema, 'fremion.compositor/v1');
        const graphRes = await dispatcher.handleMessage({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'fremion://graph' } });
        assert.equal(JSON.parse(graphRes.result.contents[0].text).graph.schema, 'fremion.graph/v1');

        // 2. Compositor tools (get, patch 403/412, add_layer, add_mask, add_track)
        const c0 = parseTextJson(await callMcp(dispatcher, 'studio_compositor_get'));
        assert.equal(c0.compositor.seq, 0);
        assert.equal(c0.compositor.enabled, false);

        // Agent cannot flip compositor enabled false -> true
        const cFlipErr = await callMcp(dispatcher, 'studio_compositor_patch', { patch: { enabled: true }, expectedSeq: 0 });
        assert.equal(cFlipErr.result.isError, true);
        assert.match(cFlipErr.result.content[0].text, /403/);

        const cLayer = parseTextJson(await callMcp(dispatcher, 'studio_compositor_add_layer', {
          layer: { id: 'layer_fg', name: 'Lớp chính'.normalize('NFD'), kind: 'solid', color: '#14B8A6' },
          expectedSeq: 0,
        }));
        assert.equal(cLayer.compositor.seq, 1);
        assert.equal(cLayer.compositor.layers[0].name, 'Lớp chính'.normalize('NFC'));

        // Duplicate layer id rejected
        const cDupLayer = await callMcp(dispatcher, 'studio_compositor_add_layer', {
          layer: { id: 'layer_fg', kind: 'stage' },
        });
        assert.equal(cDupLayer.result.isError, true);
        assert.match(cDupLayer.result.content[0].text, /already exists/i);

        // Stale expectedSeq triggers HTTP 412 via If-Match
        const cStale = await callMcp(dispatcher, 'studio_compositor_patch', {
          patch: { layers: cLayer.compositor.layers },
          expectedSeq: 0,
        });
        assert.equal(cStale.result.isError, true);
        assert.match(cStale.result.content[0].text, /412/);

        const cMask = parseTextJson(await callMcp(dispatcher, 'studio_compositor_add_mask', {
          mask: makeSampleMask('mask_hero'),
          expectedSeq: 1,
        }));
        assert.equal(cMask.compositor.seq, 2);
        assert.equal(cMask.compositor.masks[0].id, 'mask_hero');
        assert.equal(cMask.compositor.masks[0].name, 'Mặt nạ Hero'.normalize('NFC'));

        const cTrack = parseTextJson(await callMcp(dispatcher, 'studio_compositor_add_track', {
          track: makeSampleTrack('track_board', 'Bảng 2D'),
          expectedSeq: 2,
        }));
        assert.equal(cTrack.compositor.seq, 3);
        assert.equal(cTrack.compositor.tracks[0].id, 'track_board');

        // Reject garbageMaskId self-cycle, non-convex quad, and singular homography
        const cMaskCyc = await callMcp(dispatcher, 'studio_compositor_add_mask', {
          mask: { ...makeSampleMask('mask_cyc'), garbageMaskId: 'mask_cyc' },
        });
        assert.equal(cMaskCyc.result.isError, true);
        assert.match(cMaskCyc.result.content[0].text, /cyclic/i);
        const cNonConvex = await callMcp(dispatcher, 'studio_compositor_add_track', {
          track: { id: 'tr_nc', keyframes: [{ frame: 0, quad: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 100 }] }] },
        });
        assert.equal(cNonConvex.result.isError, true);
        assert.match(cNonConvex.result.content[0].text, /convex/i);
        const cSingular = await callMcp(dispatcher, 'studio_compositor_add_track', {
          track: { id: 'tr_sg', keyframes: [{ frame: 0, quad: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], homography: [1, 2, 3, 2, 4, 6, 3, 6, 9] }] },
        });
        assert.equal(cSingular.result.isError, true);
        assert.match(cSingular.result.content[0].text, /singular/i);

        // Additive patch succeeds while preserving human/existing layers
        const cPatch = parseTextJson(await callMcp(dispatcher, 'studio_compositor_patch', {
          patch: {
            layers: [...cTrack.compositor.layers, { id: 'layer_bg', name: 'Nền', kind: 'stage' }],
          },
          expectedSeq: 3,
        }));
        assert.equal(cPatch.compositor.seq, 4);
        assert.equal(cPatch.compositor.layers.length, 2);

        // 3. Procedural Graph tools (get, patch 403/412, add_node, validate_asset zero disk write)
        const g0 = parseTextJson(await callMcp(dispatcher, 'studio_graph_get'));
        assert.equal(g0.graph.seq, 0);

        const gScalar403 = await callMcp(dispatcher, 'studio_graph_patch', { patch: { width: 1280 } });
        assert.equal(gScalar403.result.isError, true);
        assert.match(gScalar403.result.content[0].text, /403/);

        const gNode1 = parseTextJson(await callMcp(dispatcher, 'studio_graph_add_node', {
          node: { id: 'n_val', op: 'constNumber', params: { value: 110 }, inputs: [], outputs: [{ name: 'value', type: 'number' }] },
          expectedSeq: 0,
        }));
        assert.equal(gNode1.graph.seq, 1);

        const gNode2 = parseTextJson(await callMcp(dispatcher, 'studio_graph_add_node', {
          node: { id: 'n_poly', op: 'polygonRing', params: { sides: 6 }, inputs: [{ name: 'radius', type: 'number' }], outputs: [{ name: 'geometry', type: 'geometry' }] },
          edges: [{ id: 'e_val_poly', fromNode: 'n_val', fromPort: 'value', toNode: 'n_poly', toPort: 'radius' }],
          expectedSeq: 1,
        }));
        assert.equal(gNode2.graph.seq, 2);
        assert.equal(gNode2.graph.edges.length, 1);

        // Reject edge not touching the new node
        const gBadEdge = await callMcp(dispatcher, 'studio_graph_add_node', {
          node: { id: 'n_sin', op: 'waveSine', inputs: [], outputs: [{ name: 'value', type: 'number' }] },
          edges: [{ id: 'e_unrelated', fromNode: 'n_val', fromPort: 'value', toNode: 'n_poly', toPort: 'radius' }],
        });
        assert.equal(gBadEdge.result.isError, true);
        assert.match(gBadEdge.result.content[0].text, /connect into or from/i);

        // Stale If-Match -> 412
        const gStale = await callMcp(dispatcher, 'studio_graph_patch', {
          patch: { nodes: gNode2.graph.nodes },
          expectedSeq: 0,
        });
        assert.equal(gStale.result.isError, true);
        assert.match(gStale.result.content[0].text, /412/);

        // Validate .fremion-graph.json (valid + cyclic), confirm zero disk writes in sceneDir
        const filesBeforeValidate = (await fs.readdir(sceneDir)).sort();
        const valOk = parseTextJson(await callMcp(dispatcher, 'studio_graph_validate_asset', {
          asset: {
            schemaVersion: GRAPH_SCHEMA,
            id: 'sub_ok',
            name: 'Mẫu đồ thị',
            nodes: [{ id: 'w', op: 'waveSine', inputs: [], outputs: [{ name: 'value', type: 'number' }] }],
            edges: [],
          },
        }));
        assert.equal(valOk.valid, true);
        assert.equal(valOk.asset.nodeCount, 1);

        const valCycle = await callMcp(dispatcher, 'studio_graph_validate_asset', {
          asset: {
            schemaVersion: GRAPH_SCHEMA,
            id: 'sub_cycle',
            nodes: [
              { id: 'a', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
              { id: 'b', op: 'mathAdd', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }] },
            ],
            edges: [
              { id: 'e1', fromNode: 'a', fromPort: 'value', toNode: 'b', toPort: 'a' },
              { id: 'e2', fromNode: 'b', fromPort: 'value', toNode: 'a', toPort: 'a' },
            ],
          },
        });
        assert.equal(valCycle.result.isError, true);
        assert.match(valCycle.result.content[0].text, /400/);
        const filesAfterValidate = (await fs.readdir(sceneDir)).sort();
        assert.deepEqual(filesAfterValidate, filesBeforeValidate);

        // 4. Character state machine tool (init, additive update, 403 on human field modification)
        const smInit = parseTextJson(await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero',
          stateMachine: {
            id: 'sm_live',
            enabled: true,
            seed: 42,
            triggers: ['go'],
            states: [{ id: 'idle', label: 'Đứng yên', actionId: 'idle', isInitial: true, pose: { torsoTilt: 0.04 } }],
            transitions: [],
            params: { speed: 0 },
          },
        }));
        assert.equal(smInit.character.stateMachine.seed, 42);

        const smAdd = parseTextJson(await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero',
          stateMachine: {
            states: [{ id: 'walk', label: 'Đi bộ', actionId: 'walk', isInitial: false }],
            transitions: [{ id: 't_go', from: 'idle', to: 'walk', condition: 'speed > 0.2', trigger: 'go' }],
            params: { boost: true },
          },
        }));
        assert.equal(smAdd.character.stateMachine.states.length, 2);
        assert.equal(smAdd.character.stateMachine.transitions.length, 1);
        assert.equal(smAdd.character.stateMachine.params.boost, true);
        assert.equal(smAdd.character.stateMachine.params.speed, 0);

        const smMutate403 = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero',
          stateMachine: { seed: 999 },
        });
        assert.equal(smMutate403.result.isError, true);
        assert.match(smMutate403.result.content[0].text, /403/);

        const smMutateState403 = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero',
          stateMachine: { states: [{ id: 'idle', label: 'Tampered', isInitial: true }] },
        });
        assert.equal(smMutateState403.result.isError, true);
        assert.match(smMutateState403.result.content[0].text, /403/);

        // Whitespace-padded param, whitespace-padded object blendTree, and extra unknown key on existing state -> server 403 (not local 400!)
        const smPadParam403 = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero',
          stateMachine: { params: { '  speed  ': 9 } },
        });
        assert.equal(smPadParam403.result.isError, true);
        assert.match(smPadParam403.result.content[0].text, /403/);

        const smExtraKey403 = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero',
          stateMachine: { states: [{ id: 'idle', label: 'Đứng yên', isInitial: true, blendTree: 'fake' }] },
        });
        assert.equal(smExtraKey403.result.isError, true);
        assert.match(smExtraKey403.result.content[0].text, /403/);

        // Object-map blendTrees + anonymous layer round-trip deduplication
        const anonLayer = { enabled: true, boneGroup: 'head', mode: 'additive', weight: 0.5, pose: { headTilt: 0.1 } };
        const btInit = parseTextJson(await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_anon',
          stateMachine: {
            id: 'sm_anon',
            states: [{ id: 's1', isInitial: true }],
            transitions: [],
            params: {},
            blendTrees: { bt_map: { type: '1d', stops: [{ threshold: 0, actionId: 'idle' }] } },
            layers: [anonLayer],
          },
        }));
        assert.equal(btInit.character.stateMachine.layers.length, 1);

        const smPadBt403 = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_anon',
          stateMachine: { blendTrees: { '  bt_map  ': { type: '1d', stops: [{ threshold: 9, actionId: 'idle' }] } } },
        });
        assert.equal(smPadBt403.result.isError, true);
        assert.match(smPadBt403.result.content[0].text, /403/);

        const anonRoundTrip = parseTextJson(await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_anon',
          stateMachine: {
            layers: [anonLayer, { id: 'l_named', enabled: true, boneGroup: 'arms', mode: 'additive', weight: 0.3, pose: { shoulderR: 0.2 } }],
          },
        }));
        assert.equal(anonRoundTrip.character.stateMachine.layers.length, 2, 'Re-sending existing anonymous layer must not duplicate it');

        // LOW-1 & LOW-2: padded anonymous layer enums and sub-1e-12 setParam event value do not duplicate on re-send
        const evTiny = { frame: 10, type: 'setParam', name: 'speed', value: 1e-13 };
        await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_anon',
          stateMachine: { events: [evTiny] },
        });
        const anonPaddedRoundTrip = parseTextJson(await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_anon',
          stateMachine: {
            layers: [{ enabled: true, boneGroup: '  head  ', mode: '  additive  ', weight: 0.5, pose: { headTilt: 0.1 } }],
            events: [{ frame: 10, type: 'setParam', name: 'speed', value: 0 }],
          },
        }));
        assert.equal(anonPaddedRoundTrip.character.stateMachine.layers.length, 2, 'Trimmed anonymous layer must match existing entry');
        assert.equal(anonPaddedRoundTrip.character.stateMachine.events.length, 1, '1e-13 event value must match 0 without duplicating');

        // LOW-6: unchanged existing state + invalid brand-new state fails pre-flight locally (not HTTP 400 from server)
        const preflightFail = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_anon',
          stateMachine: {
            states: [
              anonPaddedRoundTrip.character.stateMachine.states[0],
              { id: 's_bad_new', isInitial: false, totallyInvalid: true },
            ],
          },
        });
        assert.equal(preflightFail.result.isError, true);
        assert.doesNotMatch(preflightFail.result.content[0].text, /HTTP 400|\[400\]/);
        assert.match(preflightFail.result.content[0].text, /Unknown key/i);

        // LOW-6: absent scalar key on human stateMachine forwards to server 403; omitting null clipId/actionId + invalid new state fails pre-flight locally
        const smAbsHuman = parseTextJson(await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_abs',
          stateMachine: { id: 'sm_abs', states: [{ id: 's1', isInitial: true }], transitions: [], params: {} },
        }));
        assert.equal(smAbsHuman.character.stateMachine.durationFrames, undefined);
        const smAbsScalar403 = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_abs',
          stateMachine: { durationFrames: 'bad' },
        });
        assert.equal(smAbsScalar403.result.isError, true);
        assert.match(smAbsScalar403.result.content[0].text, /403/);
        const smOmitNullPreflight = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_abs',
          stateMachine: {
            states: [
              { id: 's1', label: 's1', actionId: null, isInitial: true },
              { id: 's_bad_null', isInitial: false, totallyInvalid: true },
            ],
          },
        });
        assert.equal(smOmitNullPreflight.result.isError, true);
        assert.doesNotMatch(smOmitNullPreflight.result.content[0].text, /Studio API error/);
        assert.match(smOmitNullPreflight.result.content[0].text, /Unknown key/i);

        // LOW-5: stale If-Match on motion returns 409 (preserving w12m7 contract)
        const smStale409 = await callMcp(dispatcher, 'studio_character_set_state_machine', {
          rigId: 'hero_anon',
          stateMachine: { params: { extra: 1 } },
          expectedSeq: 0,
        });
        assert.equal(smStale409.result.isError, true);
        assert.match(smStale409.result.content[0].text, /409/);

        // 5. Character retarget landmarks tool (real 33-landmark MediaPipe JSON -> persisted clip/layer, non-destructive)
        const landmarkFrames = Array.from({ length: 12 }, (_, idx) => makeMediaPipe33Frame(idx));
        const ret1 = parseTextJson(await callMcp(dispatcher, 'studio_character_retarget_landmarks', {
          rigId: 'hero',
          fps: 60,
          landmarkFrames,
          options: { sourceRef: 'clip-vn.mp4', savitzkyGolay: 5, epsilon: 0.01 },
        }));
        assert.equal(ret1.retargetedLayerId, 'retarget_base');
        assert.ok(ret1.keyframeCount >= 2 && ret1.keyframeCount <= 512);
        assert.equal(ret1.preservedExistingRetargetSource, false);
        const heroAfterRet1 = ret1.motion.characters.find((c) => c.rigId === 'hero');
        assert.equal(heroAfterRet1.retargetSource.sourceRef, 'clip-vn.mp4');
        assert.ok(heroAfterRet1.stateMachine.states.length === 2, 'Retarget must preserve human stateMachine');

        // Calling again on existing character preserves human retargetSource & allocates unique layerId
        const ret2 = parseTextJson(await callMcp(dispatcher, 'studio_character_retarget_landmarks', {
          rigId: 'hero',
          fps: 30,
          landmarkFrames: landmarkFrames.slice(0, 8),
          options: { sourceRef: 'take2.mp4' },
        }));
        assert.equal(ret2.retargetedLayerId, 'retarget_base_2');
        assert.equal(ret2.preservedExistingRetargetSource, true);
        const heroAfterRet2 = ret2.motion.characters.find((c) => c.rigId === 'hero');
        assert.equal(heroAfterRet2.layers.length, 2);
        assert.equal(heroAfterRet2.retargetSource.sourceRef, 'clip-vn.mp4');

        // Non-contiguous frame gaps + occluded landmark + existing character restrictive jointConstraints
        const constrRes = await fetch(`${studio.url}/api/motion/characters/hero_constr/constraints`, {
          method: 'POST',
          headers: humanHeaders,
          body: JSON.stringify({ shoulderR: { minAngle: -0.2, maxAngle: 0.2, twistLimit: 0.2, rule: 'ball' } }),
        });
        assert.equal(constrRes.status, 200);
        const gapFrames = [0, 1, 2, 20, 21, 22].map((f) => {
          const fr = makeMediaPipe33Frame(f);
          fr.landmarks[MEDIAPIPE_POSE_33_NAMES.indexOf('right_elbow')] = { x: 0.6, y: 0.28, z: 0, visibility: 0.99 };
          fr.landmarks[MEDIAPIPE_POSE_33_NAMES.indexOf('right_wrist')] = { x: 0.68, y: 0.16, z: 0, visibility: f === 1 ? 0.05 : 0.99 };
          return fr;
        });
        const retConstr = parseTextJson(await callMcp(dispatcher, 'studio_character_retarget_landmarks', {
          rigId: 'hero_constr',
          fps: 60,
          landmarkFrames: gapFrames,
          options: { sourceRef: 'gap-constr.mp4' },
        }));
        const constrChar = retConstr.motion.characters.find((c) => c.rigId === 'hero_constr');
        for (const kf of constrChar.layers[0].keyframes) {
          assert.ok(kf.pose.shoulderR >= -0.2001 && kf.pose.shoulderR <= 0.2001, `Expected shoulderR clamped to [-0.2, 0.2], got ${kf.pose.shoulderR}`);
        }

        // HIGH-3: looser options.jointConstraints, rule change, empty interval, or null rejected loudly before retargeting
        for (const badConstraints of [
          { shoulderR: { minAngle: -2.6, maxAngle: 2.9 } },
          { shoulderR: { twistLimit: 1.2 } },
          { shoulderR: { rule: 'hinge' } },
          { shoulderR: { minAngle: 0.1, maxAngle: -0.1 } },
          null,
        ]) {
          const retLoose = await callMcp(dispatcher, 'studio_character_retarget_landmarks', {
            rigId: 'hero_constr',
            fps: 60,
            landmarkFrames: gapFrames,
            options: { layerId: 'retarget_loose_fail', jointConstraints: badConstraints },
          });
          assert.equal(retLoose.result.isError, true, `Expected rejection for options.jointConstraints=${JSON.stringify(badConstraints)}`);
        }
        // Tighter options.jointConstraints allowed and strictly honored
        const retTight = parseTextJson(await callMcp(dispatcher, 'studio_character_retarget_landmarks', {
          rigId: 'hero_constr',
          fps: 60,
          landmarkFrames: gapFrames,
          options: { layerId: 'retarget_tight_ok', jointConstraints: { shoulderR: { minAngle: -0.1, maxAngle: 0.1 } } },
        }));
        const tightLayer = retTight.motion.characters.find((c) => c.rigId === 'hero_constr').layers.find((l) => l.id === 'retarget_tight_ok');
        for (const kf of tightLayer.keyframes) {
          assert.ok(kf.pose.shoulderR >= -0.1001 && kf.pose.shoulderR <= 0.1001, `Expected shoulderR clamped to [-0.1, 0.1], got ${kf.pose.shoulderR}`);
        }

        // MEDIUM-4: human disables motion -> retarget tool must NOT flip motion.enabled back to true
        const mDisableRes = await fetch(`${studio.url}/api/motion`, {
          method: 'PATCH',
          headers: humanHeaders,
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(mDisableRes.status, 200);
        const retWhileDisabled = parseTextJson(await callMcp(dispatcher, 'studio_character_retarget_landmarks', {
          rigId: 'hero_constr',
          fps: 60,
          landmarkFrames: gapFrames.slice(0, 3),
          options: { layerId: 'retarget_disabled_ok' },
        }));
        assert.equal(retWhileDisabled.motion.enabled, false, 'Retarget must preserve human-disabled motion.enabled === false');

        // Live HTTP PATCH /api/motion & POST /api/motion/layers end-to-end with X-Fremion-Agent-Token
        const agentHeaders = { 'Content-Type': 'application/json', 'X-Fremion-Agent-Token': agentToken };
        await fetch(`${studio.url}/api/motion/characters/h_http/pose`, {
          method: 'POST',
          headers: humanHeaders,
          body: JSON.stringify({
            retargetSource: { kind: 'video-pose', sourceRef: '', confidenceMin: 0.5, fps: 60, mapping: { left_hip: 'hipL' } },
            physicsBindings: [{ socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 150, damping: 12, seed: 42 }],
            behaviorIntent: { mood: 'focused', focusTargetId: 'eq', energy: 0.8, notes: 'n' },
          }),
        });
        const httpLayerRes = await fetch(`${studio.url}/api/motion/layers`, {
          method: 'POST',
          headers: humanHeaders,
          body: JSON.stringify({ rigId: 'h_http', id: 'lh' }),
        });
        const httpLayer = (await httpLayerRes.json()).layer;
        const httpDupMap = await fetch(`${studio.url}/api/motion`, {
          method: 'PATCH',
          headers: agentHeaders,
          body: JSON.stringify({ characters: [{ rigId: 'h_http', retargetSource: { kind: 'video-pose', sourceRef: '', confidenceMin: 0.5, fps: 60, mapping: { left_hip: 'hipL', '  left_hip  ': 'hipR' } } }] }),
        });
        assert.equal(httpDupMap.status, 403);
        const httpDupBind = await fetch(`${studio.url}/api/motion`, {
          method: 'PATCH',
          headers: agentHeaders,
          body: JSON.stringify({ characters: [{ rigId: 'h_http', physicsBindings: [{ socket: 'handR', targetId: 'wand', mode: 'spring', stiffness: 150, damping: 12, seed: 42 }, { socket: 'handR', targetId: '  wand  ', mode: 'spring', stiffness: 1, damping: 1, seed: 42 }] }] }),
        });
        assert.equal(httpDupBind.status, 403);
        const httpDupLayer = await fetch(`${studio.url}/api/motion`, {
          method: 'PATCH',
          headers: agentHeaders,
          body: JSON.stringify({ characters: [{ rigId: 'h_http', layers: [httpLayer, { ...httpLayer, id: '  lh  ' }] }] }),
        });
        assert.equal(httpDupLayer.status, 403);
        const httpNullJc = await fetch(`${studio.url}/api/motion`, {
          method: 'PATCH',
          headers: agentHeaders,
          body: JSON.stringify({ characters: [{ rigId: 'h_http', jointConstraints: null }] }),
        });
        assert.equal(httpNullJc.status, 403);
        await fetch(`${studio.url}/api/motion`, { method: 'PATCH', headers: humanHeaders, body: JSON.stringify({ enabled: false }) });
        const httpLayerDisabled = await fetch(`${studio.url}/api/motion/layers`, {
          method: 'POST',
          headers: agentHeaders,
          body: JSON.stringify({ rigId: 'h_http', id: 'l_agent_http' }),
        });
        assert.equal(httpLayerDisabled.status, 201);
        assert.equal((await httpLayerDisabled.json()).motion.enabled, false, 'Live HTTP POST /api/motion/layers must preserve human-disabled motion.enabled === false');

        // 6. Camera apply match-move tool (works on default disabled camera AND preserves existing human camera)
        const camBefore = parseTextJson(await callMcp(dispatcher, 'studio_camera_apply_match_move', {
          trackResult: { homography: [1, 0, 5, 0, 1, 0, 0, 0, 1] },
          cameraId: 'cam_mm_init',
        }));
        assert.equal(camBefore.camera.enabled, true);
        assert.equal(camBefore.appliedCameraId, 'cam_mm_init');
        const existingCamId = camBefore.camera.cameras.find((c) => c.id !== 'cam_mm_init').id;

        const mm1 = parseTextJson(await callMcp(dispatcher, 'studio_camera_apply_match_move', {
          trackResult: {
            width: 1920,
            height: 1080,
            frames: [
              { frame: 0, homography: [1, 0, 0, 0, 1, 0, 0, 0, 1], valid: true },
              { frame: 30, homography: [1.02, 0, 18, 0, 1.02, -6, 0, 0, 1], valid: true },
            ],
          },
          cameraId: 'cam_mm_hero',
          name: 'Máy quay Match-Move',
          focalMm: 35,
          projection: 'perspective3d',
          aspectRatio: '16:9',
        }));
        assert.equal(mm1.appliedCameraId, 'cam_mm_hero');
        assert.equal(mm1.keyframeCount, 2);
        const validatedCamDoc = validateCameraSidecar(mm1.camera);
        assert.ok(validatedCamDoc.cameras.some((c) => c.id === existingCamId), 'Must preserve existing human camera');
        assert.ok(validatedCamDoc.cameras.some((c) => c.id === 'cam_mm_hero'));

        // Explicit duplicate cameraId must fail loudly
        const mmDup = await callMcp(dispatcher, 'studio_camera_apply_match_move', {
          trackResult: { homography: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          cameraId: existingCamId,
        });
        assert.equal(mmDup.result.isError, true);
        assert.match(mmDup.result.content[0].text, /already exists/i);

        // Omitted cameraId allocates cam_matchmove, then cam_matchmove_2 cleanly
        const mmAuto1 = parseTextJson(await callMcp(dispatcher, 'studio_camera_apply_match_move', {
          trackResult: { homography: [1, 0, 10, 0, 1, 0, 0, 0, 1] },
        }));
        const mmAuto2 = parseTextJson(await callMcp(dispatcher, 'studio_camera_apply_match_move', {
          trackResult: { homography: [1, 0, 20, 0, 1, 0, 0, 0, 1] },
        }));
        assert.equal(mmAuto1.appliedCameraId, 'cam_matchmove');
        assert.equal(mmAuto2.appliedCameraId, 'cam_matchmove_2');

        // LOW-5: stale If-Match on camera returns 409 (preserving w12m6 contract)
        const camStale409 = await callMcp(dispatcher, 'studio_camera_apply_match_move', {
          trackResult: { homography: [1, 0, 30, 0, 1, 0, 0, 0, 1] },
          cameraId: 'cam_stale_409',
          expectedSeq: 0,
        });
        assert.equal(camStale409.result.isError, true);
        assert.match(camStale409.result.content[0].text, /409/);

        // MEDIUM-4: human disables camera (seq > 0, enabled: false) -> match-move tool must NOT flip camera.enabled back to true
        const cDisableRes = await fetch(`${studio.url}/api/camera`, {
          method: 'PATCH',
          headers: humanHeaders,
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(cDisableRes.status, 200);
        const mmWhileDisabled = parseTextJson(await callMcp(dispatcher, 'studio_camera_apply_match_move', {
          trackResult: { homography: [1, 0, 40, 0, 1, 0, 0, 0, 1] },
          cameraId: 'cam_while_disabled',
        }));
        assert.equal(mmWhileDisabled.camera.enabled, false, 'Match-move must preserve human-disabled camera.enabled === false');

        // 7. Real stdio MCP subprocess check (10/46, version 1.12.1)
        const mcpBin = path.join(REPO_ROOT, 'bin', 'fremion-mcp.js');
        const child = spawn(process.execPath, [mcpBin, '--url', studio.url, '--agent-token', agentToken], {
          cwd: REPO_ROOT,
          env: { ...process.env, FREMION_SESSION_REGISTRY: registryPath },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const pending = new Map();
        let stdoutBuf = '';
        let stderrBuf = '';
        child.stdout.on('data', (chunk) => {
          stdoutBuf += chunk.toString('utf8');
          let nl;
          while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
            const line = stdoutBuf.slice(0, nl).trim();
            stdoutBuf = stdoutBuf.slice(nl + 1);
            if (!line) continue;
            const msg = JSON.parse(line);
            if (msg.id !== undefined && pending.has(msg.id)) {
              const resolver = pending.get(msg.id);
              pending.delete(msg.id);
              resolver(msg);
            }
          }
        });
        child.stderr.on('data', (d) => { stderrBuf += d.toString('utf8'); });
        let rpcId = 0;
        const rpc = (method, params) => new Promise((resolve, reject) => {
          const id = ++rpcId;
          const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}; stderr=${stderrBuf}`)), 10_000);
          pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });
        try {
          const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'w13m9', version: '1.0.0' } });
          assert.equal(init.result.serverInfo.version, '1.12.1');
          const rList = await rpc('resources/list', {});
          assert.equal(rList.result.resources.length, 10);
          const tList = await rpc('tools/list', {});
          assert.equal(tList.result.tools.length, 46);
          const rComp = await rpc('resources/read', { uri: 'fremion://compositor' });
          assert.equal(JSON.parse(rComp.result.contents[0].text).compositor.layers.length, 2);
          const rGraph = await rpc('resources/read', { uri: 'fremion://graph' });
          assert.equal(JSON.parse(rGraph.result.contents[0].text).graph.nodes.length, 2);
        } finally {
          child.stdin.end();
          await new Promise((resolve) => child.once('exit', resolve));
        }
      } finally {
        await studio.close();
      }
    });
  });
});

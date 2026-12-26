/**
 * W13-M3 (ADR-069): Rive-Inspired Deterministic `MotionStateMachine` Unit Suite
 *
 * CI job: `unit-matrix` (pure Node, ZERO Chrome/FFmpeg).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { Stage } from '../src/core/stage.js';
import { Timeline } from '../src/core/timeline.js';
import { createTimelineAudioBridge } from '../src/audio/offline-mixer.js';
import {
  STICK_POSE_BONE_KEYS,
  STICK_BONE_GROUPS,
  STICK_POSES,
  StickCharacterRig,
} from '../src/primitives/stick-character-rig.js';
import {
  CharacterRig3D,
  DEFAULT_JOINT_CONSTRAINTS_3D,
} from '../src/primitives/character-rig-3d.js';
import {
  FORBIDDEN_GUARD_IDENTIFIERS,
  BLEND_TREE_TYPES,
  STATE_MACHINE_DEFAULTS,
  parseGuardExpression,
  evaluateGuardAst,
  compileGuardExpression,
  evaluateBlendTree1D,
  evaluateBlendTree2D,
  evaluateBlendTree,
  blendMotionLayers,
  MotionStateMachine,
  createMotionStateMachine,
} from '../src/primitives/motion-state-machine.js';
import {
  MOTION_SCHEMA,
  BUILTIN_MOTION_ACTIONS,
  DEFAULT_JOINT_CONSTRAINTS,
  validateJointConstraints,
  validateStateMachine,
  validateMotionSidecar,
  createDefaultCharacterEntry,
  evaluateMotionCharacterAtFrame,
  applyMotionSidecar,
} from '../src/studio/w12/sidecars/motion-sidecar.js';
import { MotionSidecarStore } from '../src/studio/w12/motion-sidecar-store.js';

describe('W13-M3: Zero-eval Guard AST Parser & Evaluator', () => {
  it('parses literals, Vietnamese NFC strings, operator precedence, unary ops, and empty guards', () => {
    assert.deepEqual(FORBIDDEN_GUARD_IDENTIFIERS, [
      '__proto__', 'constructor', 'prototype', 'globalThis', 'window', 'document', 'process', 'Function', 'eval', 'this',
    ]);
    assert.deepEqual(BLEND_TREE_TYPES, ['1d', '2d']);
    assert.equal(STATE_MACHINE_DEFAULTS.fps, 60);

    const emptyAst = parseGuardExpression('   ');
    assert.equal(Object.isFrozen(emptyAst), true);
    assert.equal(evaluateGuardAst(emptyAst, {}), true);
    assert.equal(evaluateGuardAst(parseGuardExpression(null), {}), true);
    assert.equal(evaluateGuardAst(parseGuardExpression(''), {}), true);

    // Full precedence: || < && < == != === !== < < <= > >= < + - < * / % < unary
    const compiled = compileGuardExpression('1 + 2 * 3 == 7 && !(speed < 0.5) || label === "nhảy"');
    assert.equal(Object.isFrozen(compiled), true);
    assert.equal(Object.isFrozen(compiled.ast), true);
    assert.deepEqual(compiled.identifiers, ['speed', 'label']);
    assert.equal(compiled.evaluate({ speed: 0.8, label: 'đi' }), true);
    assert.equal(compiled.evaluate({ speed: 0.1, label: 'đi' }), false);
    assert.equal(compiled.evaluate({ speed: 0.1, label: 'nhảy' }), true);
    // Reject unsupported escape sequences strictly
    assert.throws(() => parseGuardExpression("'nha\\x41y'"), SyntaxError);
    assert.throws(() => parseGuardExpression("'nha\\u0309y'"), SyntaxError);
    const viEsc = compileGuardExpression("quote == 'chào \\'bạn\\' \\\\ ok'");
    assert.equal(viEsc.evaluate({ quote: "chào 'bạn' \\ ok" }), true);
    const nfcExpr = compileGuardExpression(`state == '${'nhảy'.normalize('NFD')}'`);
    assert.equal(nfcExpr.evaluate({ state: 'nhảy'.normalize('NFC') }), true);

    // Unary +, -, ! and modulo/division
    assert.equal(evaluateGuardAst(parseGuardExpression('-x + +2'), { x: 5 }), -3);
    assert.equal(evaluateGuardAst(parseGuardExpression('(10 % 3) === 1'), {}), true);
    assert.equal(evaluateGuardAst(parseGuardExpression('10 / 4 == 2.5'), {}), true);
    assert.equal(evaluateGuardAst(parseGuardExpression('a !== b'), { a: 1, b: '1' }), true);
    assert.equal(evaluateGuardAst(parseGuardExpression('a != b'), { a: 1, b: '1' }), false);
    assert.equal(evaluateGuardAst(parseGuardExpression('true && !false'), {}), true);
    assert.equal(evaluateGuardAst(parseGuardExpression('speed > 0.2'), { speed: 0.5 }), true);
    assert.equal(evaluateGuardAst(parseGuardExpression('go'), { go: true }), true);
    assert.equal(evaluateGuardAst(parseGuardExpression('missingParam == 1'), {}), false);
    assert.equal(evaluateGuardAst(parseGuardExpression('missingParam'), {}), undefined);

    // Prototype-safe: never reads inherited Object.prototype properties
    assert.equal(evaluateGuardAst(parseGuardExpression('toString'), {}), undefined);
    const customProto = Object.create({ inheritedFlag: true });
    assert.equal(evaluateGuardAst(parseGuardExpression('inheritedFlag'), customProto), undefined);

    // Division & modulo by zero throw RangeError (short-circuit skips dead branch)
    assert.throws(() => evaluateGuardAst(parseGuardExpression('1 / 0'), {}), RangeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('x % y'), { x: 7, y: 0 }), RangeError);
    assert.equal(evaluateGuardAst(parseGuardExpression('false && (1 / 0 == 1)'), {}), false);
    assert.equal(evaluateGuardAst(parseGuardExpression('true || (1 % 0 == 0)'), {}), true);
  });

  it('rejects forbidden identifiers, property/index access, calls, assignments, bitwise ops, excess length/depth, and invalid env', () => {
    for (const id of FORBIDDEN_GUARD_IDENTIFIERS) {
      assert.throws(() => parseGuardExpression(id), SyntaxError, `Expected forbidden identifier "${id}" to throw`);
    }
    for (const bad of [
      'a.b',
      'a[0]',
      'fn()',
      'speed = 1',
      'a & b',
      'a | b',
      '~a',
      'a ^ b',
      '(a + b',
      'a + b)',
      '1.',
      '1.2.3',
      '12abc',
      '"unterminated',
      'a === ',
      'a b',
    ]) {
      assert.throws(() => parseGuardExpression(bad), SyntaxError, `Expected syntax rejection for "${bad}"`);
    }

    assert.throws(() => parseGuardExpression('a'.repeat(257)), RangeError);
    assert.throws(() => parseGuardExpression('('.repeat(35) + '1' + ')'.repeat(35)), RangeError);
    assert.throws(() => parseGuardExpression('!'.repeat(35) + 'true'), RangeError);
    assert.throws(() => parseGuardExpression(123), TypeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('x'), null), TypeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('x'), []), TypeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('x'), 'env'), TypeError);
    assert.throws(() => evaluateGuardAst({ type: 'Identifier', name: '__proto__' }, {}), SyntaxError);
    assert.throws(() => evaluateGuardAst({ type: 'BogusNode' }, {}), SyntaxError);
  });
});

describe('W13-M3: 1D & 2D Deterministic Blend Trees & Layered Bone Blending', () => {
  it('evaluates 1D blend tree with sorting, boundary clamping, linear interpolation, and poseResolver', () => {
    const tree1d = {
      type: '1d',
      param: 'speed',
      stops: [
        { id: 'run', threshold: 1, pose: { shoulderR: 2.0, elbowR: 1.0 }, expression: 'excited' },
        { id: 'idle', threshold: 0, pose: { shoulderR: 0.0, elbowR: 0.0 }, expression: 'neutral' },
        { id: 'walk', threshold: 0.5, pose: { shoulderR: 1.0, elbowR: 0.4 }, expression: 'focused' },
      ],
    };

    const low = evaluateBlendTree1D(tree1d, -2);
    assert.equal(low.pose.shoulderR, 0);
    assert.equal(low.expression, 'neutral');
    assert.equal(low.weights.reduce((s, w) => s + w.weight, 0), 1);

    const mid = evaluateBlendTree(tree1d, { speed: 0.75 });
    assert.ok(Math.abs(mid.pose.shoulderR - 1.5) < 1e-9);
    assert.ok(Math.abs(mid.pose.elbowR - 0.7) < 1e-9);
    assert.ok(Math.abs(mid.weights.reduce((s, w) => s + w.weight, 0) - 1) < 1e-12);

    const high = evaluateBlendTree1D(tree1d, 9);
    assert.equal(high.pose.shoulderR, 2.0);
    assert.equal(high.expression, 'excited');

    // Resolver path for clipId/actionId stops
    const resolved = evaluateBlendTree1D({
      stops: [
        { threshold: 0, actionId: 'a0' },
        { threshold: 1, actionId: 'a1' },
      ],
    }, 0.25, (stop) => ({
      pose: { headTilt: stop.actionId === 'a0' ? 0 : 0.8 },
      pose3d: { shoulderR: { abduction: stop.actionId === 'a0' ? 0 : 0.4, twist: 0 } },
      expression: stop.actionId === 'a0' ? 'neutral' : 'proud',
    }));
    assert.ok(Math.abs(resolved.pose.headTilt - 0.2) < 1e-9);
    assert.ok(Math.abs(resolved.pose3d.shoulderR.abduction - 0.1) < 1e-9);
    assert.equal(resolved.expression, 'neutral');
  });

  it('evaluates 2D blend tree with exact triangle barycentric weights, coincident nodes, collinear IDW fallback, and unity partition', () => {
    const triTree = {
      type: '2d',
      paramX: 'aimX',
      paramY: 'aimY',
      nodes: [
        { id: 'n0', x: 0, y: 0, pose: { shoulderR: 0.0, headTilt: 0.0 }, expression: 'neutral' },
        { id: 'n1', x: 1, y: 0, pose: { shoulderR: 1.0, headTilt: 0.2 }, expression: 'focused' },
        { id: 'n2', x: 0, y: 1, pose: { shoulderR: 0.5, headTilt: -0.4 }, expression: 'curious' },
      ],
    };

    // Exact interior barycentric point (0.25, 0.5) => weights [0.25, 0.25, 0.5]
    const interior = evaluateBlendTree(triTree, { aimX: 0.25, aimY: 0.5 });
    assert.ok(Math.abs(interior.weights[0].weight - 0.25) < 1e-9);
    assert.ok(Math.abs(interior.weights[1].weight - 0.25) < 1e-9);
    assert.ok(Math.abs(interior.weights[2].weight - 0.5) < 1e-9);
    assert.ok(Math.abs(interior.pose.shoulderR - 0.5) < 1e-9);
    assert.equal(interior.expression, 'curious');

    // Coincident node => exact 1.0 weight, zero NaN
    const exact = evaluateBlendTree2D(triTree, 1, 0);
    assert.equal(exact.weights[1].weight, 1);
    assert.equal(exact.weights[0].weight, 0);
    assert.equal(exact.pose.shoulderR, 1.0);

    // Outside convex hull => smooth IDW fallback summing strictly to 1
    const outside = evaluateBlendTree2D(triTree, 2.5, 2.5);
    assert.ok(Math.abs(outside.weights.reduce((s, w) => s + w.weight, 0) - 1) < 1e-12);
    assert.ok(outside.weights.every((w) => Number.isFinite(w.weight) && w.weight >= 0 && w.weight <= 1));

    // Degenerate collinear 3-node layout => safe IDW fallback (zero NaN!)
    const collinear = evaluateBlendTree2D({
      nodes: [
        { id: 'a', x: 0, y: 0, pose: { shoulderR: 0 } },
        { id: 'b', x: 1, y: 1, pose: { shoulderR: 1 } },
        { id: 'c', x: 2, y: 2, pose: { shoulderR: 2 } },
      ],
    }, 1.5, 1.5);
    assert.ok(Number.isFinite(collinear.pose.shoulderR));
    assert.ok(Math.abs(collinear.weights.reduce((s, w) => s + w.weight, 0) - 1) < 1e-12);

    // 4-node quad IDW layout
    const quad = evaluateBlendTree2D({
      nodes: [
        { id: 'tl', x: -1, y: 1, pose: { torsoTilt: -0.2 } },
        { id: 'tr', x: 1, y: 1, pose: { torsoTilt: 0.2 } },
        { id: 'bl', x: -1, y: -1, pose: { torsoTilt: -0.4 } },
        { id: 'br', x: 1, y: -1, pose: { torsoTilt: 0.4 } },
      ],
    }, 0, 0);
    assert.ok(Math.abs(quad.pose.torsoTilt) < 1e-9);
    assert.ok(Math.abs(quad.weights.reduce((s, w) => s + w.weight, 0) - 1) < 1e-12);

    assert.throws(() => evaluateBlendTree({ type: '3d', nodes: [] }, {}), RangeError);
    assert.throws(() => evaluateBlendTree1D({ stops: [] }, 0), RangeError);
    assert.throws(() => evaluateBlendTree2D({ nodes: [{ x: NaN, y: 0 }] }, 0, 0), RangeError);
  });

  it('blends override and additive layers across all 11 shipped STICK_BONE_GROUPS with jointConstraints', () => {
    const groups = Object.keys(STICK_BONE_GROUPS);
    assert.equal(groups.length, 11);

    for (const bg of groups) {
      const target = {};
      for (const bone of STICK_POSE_BONE_KEYS) target[bone] = 1.0;
      const base = {};
      for (const bone of STICK_POSE_BONE_KEYS) base[bone] = 0.0;
      const res = blendMotionLayers(base, [{ boneGroup: bg, mode: 'override', weight: 1, pose: target }]);
      for (const bone of STICK_POSE_BONE_KEYS) {
        const expected = STICK_BONE_GROUPS[bg].includes(bone) ? 1.0 : 0.0;
        assert.equal(res.pose[bone], expected, `Group "${bg}" mismatch on bone "${bone}"`);
      }
    }

    // Additive wave + override legs + 3D clamping
    const base = { ...STICK_POSES.idle, hipL: 0.5, hipR: -0.5 };
    const blended = blendMotionLayers(
      base,
      [
        { boneGroup: 'armR', mode: 'override', weight: 1, pose: { shoulderR: 2.2, elbowR: 9.0 }, expression: 'excited' },
        { boneGroup: 'head', mode: 'additive', weight: 0.5, pose: { headTilt: 0.4 } },
        { boneGroup: 'armR', mode: 'override', weight: 1, pose3d: { shoulderR: { abduction: 0.3, twist: 0.2 } } },
        { boneGroup: 'spine', enabled: false, mode: 'override', weight: 1, pose: { torsoTilt: 1.0 } },
      ],
      { jointConstraints: DEFAULT_JOINT_CONSTRAINTS_3D },
    );
    assert.equal(blended.pose.hipL, 0.5);
    assert.equal(blended.pose.shoulderR, 2.2);
    assert.equal(blended.pose.elbowR, DEFAULT_JOINT_CONSTRAINTS_3D.elbowR.maxAngle);
    assert.ok(Math.abs(blended.pose.headTilt - 0.2) < 1e-9);
    assert.equal(blended.pose3d.shoulderR.abduction, 0.3);
    assert.equal(blended.pose.torsoTilt, STICK_POSES.idle.torsoTilt);
    assert.equal(blended.expression, 'excited');

    assert.throws(() => blendMotionLayers(base, [{ boneGroup: 'tail', mode: 'override', weight: 1 }]), RangeError);
    assert.throws(() => blendMotionLayers(base, [{ boneGroup: 'arms', mode: 'multiply', weight: 1 }]), RangeError);
    assert.throws(() => blendMotionLayers(base, [{ boneGroup: 'arms', mode: 'override', weight: 1.5 }]), RangeError);
  });
});

describe('W13-M3: MotionStateMachine Bake, Chaos Seek, Triggers, Loops, Audio & Rig Binding', () => {
  it('simulates transitions, blend trees, exit time, interruption rules, wildcard from:*, and chaos seek bit-identically', () => {
    const sm = createMotionStateMachine({
      id: 'sm_hero',
      fps: 60,
      durationFrames: 240,
      seed: 42,
      params: { speed: 0, grounded: true },
      blendTrees: [
        {
          id: 'bt_loco',
          type: '1d',
          param: 'speed',
          stops: [
            { id: 'slow', threshold: 0.2, pose: { hipL: 0.2, hipR: -0.2 }, expression: 'neutral' },
            { id: 'fast', threshold: 1.0, pose: { hipL: 0.8, hipR: -0.8 }, expression: 'focused' },
          ],
        },
      ],
      states: [
        { id: 'idle', isInitial: true, pose: STICK_POSES.idle, expression: 'neutral', onEnterSfx: 'click', onExitSfx: 'tick' },
        { id: 'move', blendTreeId: 'bt_loco', durationFrames: 40, footPlantSfx: { preset: 'tick', gain: 0.35, frames: [10, 30] } },
        { id: 'jump', pose: STICK_POSES.jump, expression: 'excited', loop: false, durationFrames: 30, onEnterSfx: 'whoosh' },
        { id: 'recover', pose: STICK_POSES.brace, expression: 'proud', durationFrames: 20, onEnterSfx: 'impact' },
      ],
      transitions: [
        { id: 't_start_move', from: 'idle', to: 'move', condition: 'speed > 0.1 && grounded', durationFrames: 12, easing: 'linear', priority: 1, onTransitionSfx: 'whooshSharp' },
        { id: 't_jump', from: '*', to: 'jump', trigger: 'jumpNow', durationFrames: 6, easing: 'power2.out', priority: 10 },
        { id: 't_land', from: 'jump', to: 'recover', condition: 'grounded', hasExitTime: true, exitTime: 1, durationFrames: 8, easing: 'power3.out', interruptible: false },
        { id: 't_back_idle', from: 'recover', to: 'idle', hasExitTime: true, exitTime: 1, durationFrames: 6, easing: 'linear' },
      ],
      layers: [
        { id: 'wave_overlay', boneGroup: 'armR', mode: 'override', weight: 1, pose: { shoulderR: 2.3, elbowR: 0.6 } },
      ],
      events: [
        { frame: 20, type: 'setParam', name: 'speed', value: 0.6 },
        { frame: 60, type: 'setParam', name: 'speed', value: 1.0 },
        { frame: 90, type: 'trigger', name: 'jumpNow' },
        { frame: 90, type: 'setParam', name: 'grounded', value: false },
        { frame: 130, type: 'setParam', name: 'grounded', value: true },
      ],
    }).bake();

    const tape = sm.getTape();
    assert.ok(Array.isArray(tape) && tape.length > 0 && Object.isFrozen(tape));
    assert.equal(sm.evaluateAtFrame(0).stateId, 'idle');
    assert.equal(sm.evaluateAtFrame(19).stateId, 'idle');
    assert.equal(sm.evaluateAtFrame(20).stateId, 'move');
    assert.ok(Math.abs(sm.evaluateAtFrame(26).transitionProgress - 0.5) < 1e-9);
    // Mid-blendTree speed ramp at frame 60
    assert.ok(Math.abs(sm.evaluateAtFrame(60).pose.hipL - 0.8) < 1e-9);
    // Single-frame trigger launches jump at frame 90 (wildcard priority 10)
    assert.equal(sm.evaluateAtFrame(90).stateId, 'jump');
    // Still airborne before frame 130 despite exitTime satisfied at 120
    assert.equal(sm.evaluateAtFrame(125).stateId, 'jump');
    // Lands at frame 130 -> recover
    assert.equal(sm.evaluateAtFrame(130).stateId, 'recover');
    // Returns to idle after recover exitTime (130 + 20 = 150)
    assert.equal(sm.evaluateAtFrame(150).stateId, 'idle');
    // Layered armR override remains active across all states
    assert.equal(sm.evaluateAtFrame(60).pose.shoulderR, 2.3);

    // Chaos seek bit-identical invariant
    const seq = [0, 239, 120, 26, 239, 90, 60, 0, 130, 150];
    const firstPass = seq.map((f) => sm.evaluateAtFrame(f));
    const revPass = seq.slice().reverse().map((f) => sm.evaluateAtFrame(f)).reverse();
    assert.deepEqual(firstPass, revPass);

    // Strict bounds check vs clamped default
    assert.equal(sm.evaluateAtFrame(999).frame, 239);
    assert.throws(() => sm.evaluateAtFrame(999, { strict: true }), RangeError);
    assert.throws(() => sm.evaluateAtFrame(NaN), TypeError);

    // Edge-triggered audio cues + dedupe across repeated bindAudioCues calls
    const cues = sm.getAudioCues();
    assert.ok(cues.some((c) => c.reason === 'enter' && c.stateId === 'idle' && c.frame === 0));
    assert.ok(cues.some((c) => c.reason === 'transition' && c.transitionId === 't_start_move' && c.frame === 20));
    assert.ok(cues.some((c) => c.reason === 'footPlant' && c.stateId === 'move'));
    assert.ok(cues.some((c) => c.reason === 'enter' && c.stateId === 'recover' && c.frame === 130));

    const tl = new Timeline({ fps: 60, duration: 4 });
    const b1 = sm.bindAudioCues(tl);
    assert.equal(b1.added, cues.length);
    assert.equal(b1.skipped, 0);
    const b2 = sm.bindAudioCues(tl);
    assert.equal(b2.added, 0);
    assert.equal(b2.skipped, cues.length);
    assert.equal(tl.sfxEvents.length, cues.length);

    // Bridge compatibility (`createTimelineAudioBridge`)
    const tl2 = new Timeline({ fps: 60, duration: 4 });
    const bridge = createTimelineAudioBridge(tl2);
    const b3 = sm.bindAudioCues(bridge);
    assert.equal(b3.added, cues.length);
    assert.equal(sm.bindAudioCues(bridge).added, 0);
    assert.equal(tl2.toAudioEventGraph().sfxEvents.length, cues.length);
  });

  it('bounds zero-duration transition loops at maxTransitionsPerFrame and clears single-frame triggers', () => {
    const loopSm = createMotionStateMachine({
      id: 'sm_loop',
      fps: 60,
      durationFrames: 5,
      maxTransitionsPerFrame: 4,
      states: [
        { id: 'A', isInitial: true, onEnterSfx: 'tick' },
        { id: 'B', onEnterSfx: 'click' },
      ],
      transitions: [
        { id: 'ab', from: 'A', to: 'B', condition: 'true', durationFrames: 0 },
        { id: 'ba', from: 'B', to: 'A', condition: 'true', durationFrames: 0 },
      ],
    }).bake();

    // 4 transitions on frame 0: A->B->A->B->A => stays in A without hanging
    assert.equal(loopSm.evaluateAtFrame(0).stateId, 'A');
    const frame0Enters = loopSm.getAudioCues().filter((c) => c.frame === 0 && c.reason === 'enter');
    // 1 initial enter + 4 chained enters
    assert.equal(frame0Enters.length, 5);

    // Single-frame trigger does NOT linger to frame 11
    const trigSm = createMotionStateMachine({
      id: 'sm_trig',
      fps: 60,
      durationFrames: 30,
      states: [
        { id: 'wait', isInitial: true },
        { id: 'step1' },
        { id: 'step2' },
      ],
      transitions: [
        { id: 't1', from: 'wait', to: 'step1', trigger: 'go', durationFrames: 0 },
        { id: 't2', from: 'step1', to: 'step2', trigger: 'go', durationFrames: 0 },
      ],
      events: [
        { frame: 10, type: 'trigger', name: 'go' },
      ],
    }).bake();
    assert.equal(trigSm.evaluateAtFrame(9).stateId, 'wait');
    assert.equal(trigSm.evaluateAtFrame(10).stateId, 'step1');
    assert.equal(trigSm.evaluateAtFrame(11).stateId, 'step1');

    // Non-interruptible transition ignores trigger mid-blend
    const nonInt = createMotionStateMachine({
      id: 'sm_noint',
      durationFrames: 40,
      states: [{ id: 'a', isInitial: true }, { id: 'b' }, { id: 'c' }],
      transitions: [
        { id: 'ab', from: 'a', to: 'b', trigger: 'start', durationFrames: 12, interruptible: false },
        { id: 'bc', from: 'b', to: 'c', trigger: 'cut', durationFrames: 0 },
      ],
      events: [
        { frame: 5, type: 'trigger', name: 'start' },
        { frame: 10, type: 'trigger', name: 'cut' },
        { frame: 20, type: 'trigger', name: 'cut' },
      ],
    }).bake();
    assert.equal(nonInt.evaluateAtFrame(10).stateId, 'b');
    assert.equal(nonInt.evaluateAtFrame(19).stateId, 'b');
    assert.equal(nonInt.evaluateAtFrame(20).stateId, 'c');

    // Rejects invalid configs loudly
    assert.throws(() => createMotionStateMachine({ states: [] }), RangeError);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], transitions: [{ id: 't', from: 'a', to: 'missing' }] }), RangeError);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a', onEnterSfx: 'not_a_foley' }] }), RangeError);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], transitions: [{ id: 't', from: 'a', to: 'a', easing: 'bogus.ease' }] }), /Unknown easing/);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], events: [{ frame: 0, type: 'hack', name: 'x' }] }), RangeError);
  });

  it('freezes fromParams when crossfading out of a blendTree state whose param changed at the transition frame', () => {
    const sm = createMotionStateMachine({
      id: 'sm_from_params',
      fps: 60,
      durationFrames: 60,
      params: { speed: 1.0 },
      blendTrees: [
        {
          id: 'loco',
          type: '1d',
          param: 'speed',
          stops: [
            { threshold: 0, pose: { hipL: 0 } },
            { threshold: 1, pose: { hipL: 1.0 } },
          ],
        },
      ],
      states: [
        { id: 'move', isInitial: true, blendTreeId: 'loco' },
        { id: 'stop', pose: { hipL: 0 } },
      ],
      transitions: [
        { id: 'halt', from: 'move', to: 'stop', condition: 'speed == 0', durationFrames: 10, easing: 'linear' },
      ],
      events: [{ frame: 20, type: 'setParam', name: 'speed', value: 0 }],
    }).bake();

    // At frame 25 (50% through blend from hipL=1.0 to hipL=0.0), hipL MUST be ~0.5, NOT snapped to 0!
    const mid = sm.evaluateAtFrame(25);
    assert.equal(mid.stateId, 'stop');
    assert.ok(Math.abs(mid.pose.hipL - 0.5) < 1e-6, `Expected hipL=0.5, got ${mid.pose.hipL}`);
  });

  it('binds cleanly to both 2D StickCharacterRig and 3D CharacterRig3D and round-trips toJSON()', () => {
    const sm = createMotionStateMachine({
      id: 'sm_dual',
      fps: 60,
      durationFrames: 60,
      states: [
        { id: 'idle', isInitial: true, pose: STICK_POSES.idle, expression: 'neutral', pose3d: { shoulderR: { abduction: 0, twist: 0 } } },
        { id: 'wave', pose: STICK_POSES.point, expression: 'excited', pose3d: { shoulderR: { abduction: 0.4, twist: 0.2 } }, onEnterSfx: 'chime' },
      ],
      transitions: [
        { id: 'go_wave', from: 'idle', to: 'wave', trigger: 'greet', durationFrames: 10, easing: 'linear' },
      ],
      events: [{ frame: 10, type: 'trigger', name: 'greet' }],
    }).bake();

    const rig2d = new StickCharacterRig({ id: 'hero2d', pose: 'idle' });
    const rig3d = new CharacterRig3D({ id: 'hero3d', spaceBlend: 1, pose: 'idle' });
    const tl = new Timeline({ fps: 60, duration: 1 });
    sm.bindToRig(rig2d, tl);
    sm.bindToRig(rig3d, tl, { bindAudio: true });
    tl.bake();
    tl.evaluateFrame(30);

    assert.equal(rig2d.expression, 'excited');
    assert.ok(Math.abs(rig2d.pose.shoulderR - STICK_POSES.point.shoulderR) < 1e-6);
    assert.equal(rig3d.expression, 'excited');
    assert.ok(Math.abs(rig3d.pose.shoulderR - STICK_POSES.point.shoulderR) < 1e-6);
    assert.ok(Math.abs(rig3d.pose3d.shoulderR.abduction - 0.4) < 1e-6);
    // Audio deduped cleanly even across both bindToRig calls
    assert.equal(tl.sfxEvents.length, 1);

    const json = sm.toJSON();
    assert.equal(json.id, 'sm_dual');
    const rehydrated = createMotionStateMachine(json).bake();
    assert.deepEqual(rehydrated.evaluateAtFrame(15), sm.evaluateAtFrame(15));
  });
});

describe('W13-M3: Backward-Compatible Additive fremion.motion/v2 Integration', () => {
  it('preserves exact Wave 12 shape when Wave 13 fields are omitted and rejects unsafe guard strings', () => {
    const legacySm = {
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
    assert.deepEqual(validateStateMachine(legacySm), legacySm);

    // Rejects forbidden guard expression with statusCode 400
    assert.throws(() => validateStateMachine({
      ...legacySm,
      transitions: [{ ...legacySm.transitions[0], condition: 'eval("1")' }],
    }), (err) => err.statusCode === 400);

    // Rejects unknown foley preset with statusCode 400
    assert.throws(() => validateStateMachine({
      ...legacySm,
      states: [{ ...legacySm.states[0], onEnterSfx: 'bogus_sfx' }, legacySm.states[1]],
    }), (err) => err.statusCode === 400);

    // Legacy enabled!==true does not run state machine inside evaluateMotionCharacterAtFrame
    const legacyChar = createDefaultCharacterEntry('hero', {
      basePose: { ...STICK_POSES.idle, shoulderR: 0.99 },
      stateMachine: legacySm,
    });
    assert.equal(evaluateMotionCharacterAtFrame(legacyChar, 10).pose.shoulderR, 0.99);
  });

  it('executes MotionStateMachine inside evaluateMotionCharacterAtFrame when enabled:true, invalidates on mutation, and lets layers override', () => {
    const sm = {
      id: 'sm_live',
      enabled: true,
      fps: 60,
      durationFrames: 120,
      seed: 9,
      params: { mode: 'calm' },
      states: [
        { id: 'calm', label: 'Calm', clipId: null, actionId: null, isInitial: true, pose: { shoulderL: 0.1, shoulderR: 0.1 }, expression: 'neutral' },
        { id: 'alert', label: 'Alert', clipId: null, actionId: null, isInitial: false, pose: { shoulderL: 1.5, shoulderR: 1.5 }, expression: 'shocked' },
      ],
      transitions: [
        { id: 't_alert', from: '*', to: 'alert', condition: "mode == 'alert'", durationFrames: 0, easing: 'linear', priority: 5 },
      ],
      events: [{ frame: 20, type: 'setParam', name: 'mode', value: 'alert' }],
    };

    const doc = validateMotionSidecar({
      schema: MOTION_SCHEMA,
      seq: 1,
      enabled: true,
      poses: [],
      characters: [
        createDefaultCharacterEntry('hero', {
          jointConstraints: DEFAULT_JOINT_CONSTRAINTS,
          stateMachine: sm,
          layers: [
            {
              id: 'l_override',
              name: 'Override ArmR',
              enabled: true,
              mode: 'override',
              weight: 1,
              boneGroup: 'armR',
              keyframes: [{ id: 'k0', frame: 0, pose: { shoulderR: 0.42 }, easing: 'linear' }],
            },
          ],
        }),
      ],
    });

    const ch = doc.characters[0];
    assert.equal(ch.stateMachine.enabled, true);
    assert.equal(ch.stateMachine.transitions[0].from, '*');

    const f10 = evaluateMotionCharacterAtFrame(ch, 10);
    assert.equal(f10.pose.shoulderL, 0.1);
    assert.ok(Math.abs(f10.pose.shoulderR - 0.42) < 1e-12); // explicit layer overrides SM

    const f25 = evaluateMotionCharacterAtFrame(ch, 25);
    assert.equal(f25.pose.shoulderL, 1.5);
    assert.ok(Math.abs(f25.pose.shoulderR - 0.42) < 1e-12); // explicit layer overrides SM
    assert.equal(f25.expression, 'shocked');

    // In-place mutation invalidates WeakMap memo cleanly (never stale!)
    ch.stateMachine.params.mode = 'alert';
    const f10AfterMut = evaluateMotionCharacterAtFrame(ch, 10);
    assert.equal(f10AfterMut.pose.shoulderL, 1.5);
    assert.equal(f10AfterMut.expression, 'shocked');

    // Check BUILTIN_MOTION_ACTIONS compatibility when actionId is referenced
    const actionChar = createDefaultCharacterEntry('actor', {
      stateMachine: {
        id: 'sm_act',
        enabled: true,
        states: [{ id: 'w', isInitial: true, actionId: BUILTIN_MOTION_ACTIONS[1].id }],
        transitions: [],
        params: {},
      },
    });
    const evAct = evaluateMotionCharacterAtFrame(actionChar, 15);
    assert.equal(evAct.active, true);
    assert.ok(Number.isFinite(evAct.pose.hipL));
  });

  it('keeps src/primitives/motion-state-machine.js free of banned APIs and dynamic code execution', async () => {
    const filePath = path.resolve(import.meta.dirname, '..', 'src', 'primitives', 'motion-state-machine.js');
    const code = await fs.readFile(filePath, 'utf8');
    assert.equal(/\beval\s*\(/.test(code), false, 'Must not call eval()');
    assert.equal(/\bnew\s+Function\b/.test(code), false, 'Must not call new Function');
    assert.equal(/\bFunction\s*\(/.test(code), false, 'Must not call Function()');
    assert.equal(/\bMath\.random\s*\(/.test(code), false, 'Must not call Math.random()');
    assert.equal(/\bDate\.now\s*\(/.test(code), false, 'Must not call Date.now()');
    assert.equal(/\bperformance\.now\s*\(/.test(code), false, 'Must not call performance.now()');
    assert.equal(/\bnode:/i.test(code), false, 'Must not import Node built-ins');
    assert.equal(/georgia/i.test(code), false, 'Must not reference banned font');
    const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const importRe = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
    let m;
    while ((m = importRe.exec(stripped)) !== null) {
      assert.equal(/(?:^|\/)(?:studio|render)(?:\/|$)/.test(m[1]), false, `Must not import studio/render: ${m[1]}`);
    }
  });

  it('catches hostile edge cases: AST chain depth, IDW overflow, distinct-seed cues, spatial pan, instant chains, declared triggers, sidecar validation & store 403 guards', async () => {
    // 1. Binary chain depth > 32 rejected at parse time (matches evaluateGuardAst limit)
    assert.throws(() => parseGuardExpression(Array(35).fill('1').join('+')), RangeError);

    // 2. 2D IDW fallback remains scale-invariant at extreme coordinates (no 1/(d*d) underflow to nodes[0])
    const hugeRes = evaluateBlendTree2D({
      nodes: [
        { id: 'far', x: -1e160, y: 0, pose: { shoulderR: 0 } },
        { id: 'near', x: 1e160, y: 0, pose: { shoulderR: 1 } },
      ],
    }, 0.9e160, 0);
    assert.ok(hugeRes.weights[1].weight > 0.99, `Expected near node to dominate, got ${JSON.stringify(hugeRes.weights)}`);
    assert.ok(Math.abs(hugeRes.weights.reduce((s, w) => s + w.weight, 0) - 1) < 1e-12);

    const maxFiniteRes = evaluateBlendTree2D({
      nodes: [
        { id: 'far', x: -1e308, y: 0, pose: { shoulderR: 0 } },
        { id: 'near', x: 0.5e308, y: 0, pose: { shoulderR: 1 } },
      ],
    }, 1e308, 0);
    assert.ok(maxFiniteRes.weights[1].weight > 0.9, `Expected near node to dominate at 1e308, got ${JSON.stringify(maxFiniteRes.weights)}`);
    assert.ok(Math.abs(maxFiniteRes.weights.reduce((s, w) => s + w.weight, 0) - 1) < 1e-12);

    // 3. Distinct seeds with same id do not collide in bindAudioCues
    const tlSeed = new Timeline({ fps: 60, duration: 2 });
    const smSeed1 = createMotionStateMachine({ id: 'sm_main', seed: 1, durationFrames: 60, states: [{ id: 'idle', isInitial: true, onEnterSfx: 'click' }] });
    const smSeed2 = createMotionStateMachine({ id: 'sm_main', seed: 2, durationFrames: 60, states: [{ id: 'idle', isInitial: true, onEnterSfx: 'click' }] });
    smSeed1.bindAudioCues(tlSeed);
    smSeed2.bindAudioCues(tlSeed);
    assert.equal(tlSeed.sfxEvents.length, 2);

    // 4. Spatial auto-pan stays enabled when pan is omitted, and respects explicit pan when provided
    const tlPan = new Timeline({ fps: 60, duration: 2 });
    const rigPan = new StickCharacterRig({ id: 'hero', x: 700, y: 0 });
    const smPan = createMotionStateMachine({
      id: 'sm_pan',
      durationFrames: 60,
      states: [
        { id: 'idle', isInitial: true, onEnterSfx: 'click' },
        { id: 'loud', onEnterSfx: { preset: 'impact', pan: -0.6 } },
      ],
      transitions: [{ id: 'go', from: 'idle', to: 'loud', trigger: 'hit', durationFrames: 0 }],
      events: [{ frame: 10, type: 'trigger', name: 'hit' }],
    }).bake();
    smPan.bindToRig(rigPan, tlPan);
    assert.equal(tlPan.sfxEvents[0]._explicitPan, false);
    assert.equal(tlPan.sfxEvents[1]._explicitPan, true);
    assert.equal(tlPan.sfxEvents[1].pan, -0.6);
    const panRehydrated = createMotionStateMachine(smPan.toJSON()).bake();
    const tlPan2 = new Timeline({ fps: 60, duration: 2 });
    panRehydrated.bindToRig(rigPan, tlPan2);
    assert.equal(tlPan2.sfxEvents[0]._explicitPan, false);
    assert.equal(tlPan2.sfxEvents[1]._explicitPan, true);

    // 5. Instant zero-duration chain A->B->C on a setParam frame evaluates B with updated params
    const smChain = createMotionStateMachine({
      id: 'chain_setparam',
      durationFrames: 30,
      params: { speed: 0 },
      blendTrees: [{
        id: 'bt',
        type: '1d',
        param: 'speed',
        stops: [{ threshold: 0, pose: { hipL: 0 } }, { threshold: 1, pose: { hipL: 1 } }],
      }],
      states: [
        { id: 'a', isInitial: true, pose: { hipL: 0 } },
        { id: 'b', blendTreeId: 'bt' },
        { id: 'c', pose: { hipL: 0.5 } },
      ],
      transitions: [
        { id: 'ab', from: 'a', to: 'b', condition: 'speed == 1', durationFrames: 0, priority: 2 },
        { id: 'bc', from: 'b', to: 'c', condition: 'speed == 1', durationFrames: 10, easing: 'linear', priority: 1 },
      ],
      events: [{ frame: 10, type: 'setParam', name: 'speed', value: 1 }],
    }).bake();
    assert.ok(Math.abs(smChain.evaluateAtFrame(15).pose.hipL - 0.75) < 1e-6);

    // 6. Declared triggers list enforced in both MotionStateMachine and validateStateMachine
    assert.throws(() => createMotionStateMachine({
      id: 'sm_decl',
      triggers: ['jump'],
      states: [{ id: 'a', isInitial: true }, { id: 'b' }],
      transitions: [{ id: 't1', from: 'a', to: 'b', trigger: 'typo' }],
    }), RangeError);
    assert.throws(() => createMotionStateMachine({
      id: 'sm_decl_ev',
      triggers: ['jump'],
      states: [{ id: 'a', isInitial: true }],
      events: [{ frame: 0, type: 'trigger', name: 'typo' }],
    }), RangeError);

    // 7. validateStateMachine refuses silent condition truncation, forbidden identifiers, bad types, dup obj blendTree ids, dangling refs, and schedule keys on non-schedule SFX
    const baseSm = { id: 'sm_v', states: [{ id: 'a', isInitial: true }, { id: 'b' }], transitions: [], params: {} };
    assert.throws(() => validateStateMachine({
      ...baseSm,
      transitions: [{ id: 't1', from: 'a', to: 'b', condition: 'x' + ' '.repeat(199) + '&& eval(1)' }],
    }), (err) => err.statusCode === 400);
    const valid216 = Array(22).fill('flag12').join(' && ');
    assert.equal(validateStateMachine({
      ...baseSm,
      transitions: [{ id: 't1', from: 'a', to: 'b', condition: valid216 }],
    }).transitions[0].condition.length, 216);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      transitions: [{ id: 't1', from: 'a', to: 'b', condition: 'a'.repeat(257) }],
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      transitions: [{ id: 't1', from: 'a', to: 'b', trigger: '__proto__' }],
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      transitions: [{ id: 't1', from: 'a', to: 'b', trigger: 123 }],
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      events: [{ frame: 0, type: 'trigger', name: 'eval' }],
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      triggers: ['window'],
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      blendTrees: {
        x: { id: 'dup', type: '1d', stops: [{ threshold: 0 }] },
        y: { id: 'dup', type: '1d', stops: [{ threshold: 0 }] },
      },
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      blendTrees: [{ id: 'bt1', type: '1d', param: '__proto__', stops: [{ threshold: 0 }] }],
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      id: 'sm_dangling',
      states: [{ id: 'a', isInitial: true, blendTreeId: 'ghost' }],
      transitions: [],
      params: {},
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...baseSm,
      triggers: ['jump'],
      transitions: [{ id: 't1', from: 'a', to: 'b', trigger: 'other' }],
    }), (err) => err.statusCode === 400);
    assert.throws(() => validateStateMachine({
      id: 'sm_sched',
      states: [{ id: 'a', isInitial: true, onEnterSfx: { preset: 'click', frames: [1] } }],
      transitions: [],
      params: {},
    }), (err) => err.statusCode === 400);

    // 8. evaluateMotionCharacterAtFrame respects state.loop:false even if referenced clip has loop:true
    const loopChar = createDefaultCharacterEntry('hero', {
      clips: [{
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
        blendInFrames: 0,
        blendOutFrames: 0,
        weight: 1,
        mode: 'override',
        boneGroup: 'all',
      }],
      stateMachine: {
        id: 'sm_clip_noloop',
        enabled: true,
        states: [{ id: 'w', isInitial: true, clipId: 'c_walk', loop: false }],
        transitions: [],
        params: {},
      },
    });
    const ev75 = evaluateMotionCharacterAtFrame(loopChar, 75);
    const ev59 = evaluateMotionCharacterAtFrame(loopChar, 59);
    assert.ok(Math.abs(ev75.pose.hipL - ev59.pose.hipL) < 0.05, `Expected non-looping clamp at frame 75 (~${ev59.pose.hipL}), got ${ev75.pose.hipL}`);

    // 9. MotionSidecarStore compatibility with authored Wave 13 stateMachine (from: '*', additive patch allowed, mutating from:'*' blocked 403)
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-w13m3-store-'));
    try {
      const sceneDir = path.join(tmpRoot, 'scenes', 'demo');
      await fs.mkdir(sceneDir, { recursive: true });
      const scenePath = path.join(sceneDir, 'scene.js');
      await fs.writeFile(scenePath, 'export default {};\n', 'utf8');
      const store = new MotionSidecarStore({ workspaceRoot: tmpRoot });

      const w13Sm = {
        id: 'sm_w13',
        enabled: true,
        fps: 60,
        durationFrames: 120,
        seed: 7,
        params: { speed: 0.5 },
        triggers: ['go'],
        blendTrees: [{ id: 'bt1', type: '1d', param: 'speed', stops: [{ threshold: 0, pose: { hipL: 0 } }, { threshold: 1, pose: { hipL: 1 } }] }],
        layers: [{ id: 'l1', boneGroup: 'armR', mode: 'override', weight: 1, pose: { shoulderR: 1.5 } }],
        states: [
          { id: 'idle', label: 'Idle', clipId: null, actionId: null, isInitial: true, onEnterSfx: 'click' },
          { id: 'move', label: 'Move', clipId: null, actionId: null, isInitial: false, blendTreeId: 'bt1' },
        ],
        transitions: [
          { id: 't1', from: '*', to: 'move', condition: 'speed > 0.2', trigger: 'go', durationFrames: 10, easing: 'linear', priority: 5, interruptible: false },
        ],
        events: [{ frame: 20, type: 'trigger', name: 'go' }],
      };

      await store.setCharacterPose(scenePath, 'hero', { stateMachine: w13Sm }, { actorType: 'human' });

      const badMut = structuredClone(w13Sm);
      badMut.transitions[0].from = 'idle';
      await assert.rejects(
        () => store.setCharacterPose(scenePath, 'hero', { stateMachine: badMut }, { actorType: 'agent' }),
        (err) => err.statusCode === 403,
      );

      const badTrig = structuredClone(w13Sm);
      badTrig.transitions[0].trigger = '__proto__';
      await assert.rejects(
        () => store.setCharacterPose(scenePath, 'hero', { stateMachine: badTrig }, { actorType: 'agent' }),
        (err) => err.statusCode === 400,
      );

      const additive = structuredClone(w13Sm);
      additive.params.mood = 'calm';
      additive.states.push({ id: 'wave', label: 'Wave', clipId: null, actionId: 'wave', isInitial: false });
      const saved = await store.setCharacterPose(scenePath, 'hero', { stateMachine: additive }, { actorType: 'agent' });
      assert.equal(saved.extra.character.stateMachine.enabled, true);
      assert.equal(saved.extra.character.stateMachine.transitions[0].from, '*');
      assert.equal(saved.extra.character.stateMachine.states.length, 3);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });
});

describe('W13-M3: Hostile QA Remediation Regression Suite (#1-#14)', () => {
  it('#1 caches baked MotionStateMachine across applyMotionSidecar() calls via bounded LRU Map and stage durationInFrames', () => {
    const origBake = MotionStateMachine.prototype.bake;
    let bakeCalls = 0;
    MotionStateMachine.prototype.bake = function spyBake() {
      bakeCalls += 1;
      return origBake.call(this);
    };
    try {
      const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
      stage.durationInFrames = 1500;
      const rig = new StickCharacterRig({ id: 'lru_hero', pose: 'idle' });
      stage.add(rig);
      rig.captureInitialState();

      const doc = {
        schema: MOTION_SCHEMA,
        seq: 1,
        enabled: true,
        poses: [],
        characters: [
          createDefaultCharacterEntry('lru_hero', {
            stateMachine: {
              id: 'sm_lru_test',
              enabled: true,
              params: { go: false },
              states: [
                { id: 'idle', isInitial: true, pose: { shoulderR: 0.2 }, expression: 'neutral' },
                { id: 'wave', pose: { shoulderR: 1.8 }, expression: 'excited' },
              ],
              transitions: [
                { id: 't1', from: 'idle', to: 'wave', condition: 'go', durationFrames: 0 },
              ],
              events: [{ frame: 400, type: 'setParam', name: 'go', value: true }],
            },
          }),
        ],
      };

      // 30 repeated applyMotionSidecar() calls (each re-validating into new objects) => 1 bake!
      for (let f = 0; f < 30; f += 1) {
        applyMotionSidecar(stage, doc, f);
      }
      assert.equal(bakeCalls, 1, `Expected 1 bake across 30 frames, got ${bakeCalls}`);

      // Seeking across [10, 500, 700, 500, 1300, 10] with stage.durationInFrames => still 1 bake total!
      for (const f of [10, 500, 700, 500, 1300, 10]) {
        applyMotionSidecar(stage, doc, f);
      }
      assert.equal(bakeCalls, 1, `Expected 1 bake under chaos seek with stage.durationInFrames, got ${bakeCalls}`);

      // Property key reordering yields canonical cache hit (no extra bake)
      const reordered = structuredClone(doc);
      reordered.characters[0].stateMachine = {
        events: reordered.characters[0].stateMachine.events,
        transitions: reordered.characters[0].stateMachine.transitions,
        states: reordered.characters[0].stateMachine.states,
        params: { go: false },
        enabled: true,
        id: 'sm_lru_test',
      };
      applyMotionSidecar(stage, reordered, 15);
      assert.equal(bakeCalls, 1, 'Canonical JSON key should ignore object key order');

      // Stage without durationInFrames caches 600f buckets without thrashing on revisit
      const noDurStage = new Stage({ width: 1920, height: 1080, fps: 60 });
      const rig2 = new StickCharacterRig({ id: 'lru_bucket_hero', pose: 'idle' });
      noDurStage.add(rig2);
      rig2.captureInitialState();
      const bucketDoc = {
        ...doc,
        characters: [createDefaultCharacterEntry('lru_bucket_hero', {
          stateMachine: { ...doc.characters[0].stateMachine, id: 'sm_bucket_unique' },
        })],
      };
      const beforeBucket = bakeCalls;
      for (const f of [10, 500, 700, 500, 1300, 10]) {
        applyMotionSidecar(noDurStage, bucketDoc, f);
      }
      assert.equal(bakeCalls - beforeBucket, 3, 'Expected exactly 3 bucket bakes (600, 1200, 1800) with LRU reuse');
    } finally {
      MotionStateMachine.prototype.bake = origBake;
    }

    // Verify bounded LRU eviction (> 64 distinct signatures)
    const stageEvict = new Stage({ width: 1920, height: 1080, fps: 60 });
    stageEvict.durationInFrames = 120;
    const evRig = new StickCharacterRig({ id: 'lru_evict', pose: 'idle' });
    stageEvict.add(evRig);
    evRig.captureInitialState();
    let evictBakes = 0;
    const origBake2 = MotionStateMachine.prototype.bake;
    MotionStateMachine.prototype.bake = function spyBake2() {
      evictBakes += 1;
      return origBake2.call(this);
    };
    try {
      const makeDoc = (i) => ({
        schema: MOTION_SCHEMA,
        seq: 1,
        enabled: true,
        poses: [],
        characters: [createDefaultCharacterEntry('lru_evict', {
          stateMachine: {
            id: `sm_evict_${i}`,
            enabled: true,
            states: [{ id: 'idle', isInitial: true, pose: { shoulderR: 0.1 } }],
            transitions: [],
            params: { idx: i },
          },
        })],
      });
      for (let i = 0; i < 70; i += 1) {
        applyMotionSidecar(stageEvict, makeDoc(i), 0);
      }
      assert.equal(evictBakes, 70);
      // Oldest entry (0) was evicted -> rebakes; newest entry (69) hits cache -> no rebake
      applyMotionSidecar(stageEvict, makeDoc(69), 0);
      assert.equal(evictBakes, 70);
      applyMotionSidecar(stageEvict, makeDoc(0), 0);
      assert.equal(evictBakes, 71);
    } finally {
      MotionStateMachine.prototype.bake = origBake2;
    }
  });

  it('#2 validates per-bone jointConstraint rule compatibility against HARD_JOINT_LIMITS', () => {
    assert.equal(validateJointConstraints({ torsoTilt: { rule: 'ball' } }).torsoTilt.rule, 'ball');
    assert.equal(validateJointConstraints({ elbowL: { rule: 'hinge' } }).elbowL.rule, 'hinge');
    assert.equal(validateJointConstraints({ shoulderL: { rule: 'ball' } }).shoulderL.rule, 'ball');

    assert.throws(() => validateJointConstraints({ torsoTilt: { rule: 'hinge' } }), (err) => err.statusCode === 400);
    assert.throws(() => validateJointConstraints({ headTilt: { rule: 'hinge' } }), (err) => err.statusCode === 400);
    assert.throws(() => validateJointConstraints({ elbowL: { rule: 'ball' } }), (err) => err.statusCode === 400);
    assert.throws(() => validateJointConstraints({ kneeR: { rule: 'spine' } }), (err) => err.statusCode === 400);
    assert.throws(() => validateJointConstraints({ shoulderL: { rule: 'hinge' } }), (err) => err.statusCode === 400);
    assert.throws(() => validateJointConstraints({ hipR: { rule: 'spine' } }), (err) => err.statusCode === 400);
  });

  it('#3 forwards startTime in bindToRig/bindAudioCues, dedupes per startTime, and preserves spatial target on addSfx bridge', () => {
    const sm = createMotionStateMachine({
      id: 'sm_offset',
      fps: 60,
      durationFrames: 60,
      states: [
        { id: 'idle', isInitial: true, onEnterSfx: 'click' },
        { id: 'wave', onEnterSfx: 'chime' },
      ],
      transitions: [{ id: 't', from: 'idle', to: 'wave', trigger: 'go', durationFrames: 0 }],
      events: [{ frame: 30, type: 'trigger', name: 'go' }],
    }).bake();

    const rigA = new StickCharacterRig({ id: 'rigA', x: -400, y: 0 });
    const rigB = new StickCharacterRig({ id: 'rigB', x: 400, y: 0 });
    const tl = new Timeline({ fps: 60, duration: 10 });
    sm.bindToRig(rigA, tl, { startTime: 0 });
    sm.bindToRig(rigB, tl, { startTime: 5 });
    assert.equal(tl.sfxEvents.length, 4);
    assert.deepEqual(tl.sfxEvents.map((e) => e.time), [0, 0.5, 5, 5.5]);
    assert.throws(() => sm.bindAudioCues(tl, { startTime: -1 }), RangeError);
    assert.throws(() => sm.bindToRig(rigA, tl, { startTime: -0.5 }), RangeError);

    // Bridge spatial auto-pan target preserved directly on payload
    const tlBridge = new Timeline({ fps: 60, duration: 10 });
    const bridge = createTimelineAudioBridge(tlBridge);
    const res = sm.bindAudioCues(bridge, { startTime: 2, target: rigB });
    assert.equal(res.added, 2);
    assert.equal(tlBridge.sfxEvents[0].time, 2);
    assert.equal(tlBridge.sfxEvents[1].time, 2.5);
    assert.equal(tlBridge._sfxTargets.get(tlBridge.sfxEvents[0]), rigB);
    assert.equal(tlBridge._sfxTargets.get(tlBridge.sfxEvents[1]), rigB);
    // Repeat with same startTime dedupes; different startTime emits again
    assert.equal(sm.bindAudioCues(bridge, { startTime: 2, target: rigB }).added, 0);
    assert.equal(sm.bindAudioCues(bridge, { startTime: 4, target: rigA }).added, 2);
  });

  it('#4 resets pose3d to zero on states without pose3d and restores snapshotted showExpression on seek', () => {
    const sm = createMotionStateMachine({
      id: 'sm_seek_clean',
      fps: 60,
      durationFrames: 60,
      states: [
        { id: 'calm', isInitial: true, pose: STICK_POSES.idle, expression: 'neutral' },
        { id: 'hero', pose: STICK_POSES.point, expression: 'excited', pose3d: { shoulderR: { abduction: 0.5, twist: 0.3 } } },
      ],
      transitions: [
        { id: 'go_hero', from: 'calm', to: 'hero', trigger: 'up', durationFrames: 0 },
      ],
      events: [{ frame: 10, type: 'trigger', name: 'up' }],
    }).bake();

    const rig3d = new CharacterRig3D({ id: 'r3d', spaceBlend: 1, showExpression: false, expression: 'neutral' });
    const rig2d = new StickCharacterRig({ id: 'r2d', showExpression: false, expression: 'neutral' });
    rig3d.captureInitialState?.();
    rig2d.captureInitialState?.();

    sm.applyToRig(rig3d, 20);
    assert.equal(rig3d.showExpression, true);
    assert.ok(Math.abs(rig3d.pose3d.shoulderR.abduction - 0.5) < 1e-6);
    assert.ok(Math.abs(rig3d.pose3d.shoulderR.twist - 0.3) < 1e-6);

    sm.applyToRig(rig3d, 0);
    assert.equal(rig3d.showExpression, false);
    assert.equal(rig3d.expression, 'neutral');
    for (const bone of STICK_POSE_BONE_KEYS) {
      assert.equal(rig3d.pose3d[bone].abduction, 0, `Expected zero abduction on ${bone}`);
      assert.equal(rig3d.pose3d[bone].twist, 0, `Expected zero twist on ${bone}`);
    }

    sm.applyToRig(rig2d, 20);
    assert.equal(rig2d.showExpression, true);
    sm.applyToRig(rig2d, 0);
    assert.equal(rig2d.showExpression, false);
    assert.equal(rig2d.expression, 'neutral');
  });

  it('#5 scales footPlantSfx (u, intervalFrames, frames) and hasExitTime by state.speed without skipping strikes', () => {
    const fastSm = createMotionStateMachine({
      id: 'sm_speed_fast',
      fps: 60,
      durationFrames: 80,
      states: [
        { id: 'run', isInitial: true, durationFrames: 40, speed: 2, footPlantSfx: { preset: 'tick', u: [0.25, 0.75] } },
        { id: 'done', pose: STICK_POSES.idle },
      ],
      transitions: [
        { id: 'exit_run', from: 'run', to: 'done', hasExitTime: true, exitTime: 1, durationFrames: 0 },
      ],
    }).bake();
    // speed=2, dur=40 => exits at frame 20 (NOT frame 40)
    assert.equal(fastSm.evaluateAtFrame(19).stateId, 'run');
    assert.equal(fastSm.evaluateAtFrame(20).stateId, 'done');
    const fastSteps = fastSm.getAudioCues().filter((c) => c.reason === 'footPlant').map((c) => c.frame);
    assert.deepEqual(fastSteps, [5, 15]);

    // Super-fast speed=10 looping never skips normalized u=0.5 crossings
    const warpSm = createMotionStateMachine({
      id: 'sm_speed_warp',
      fps: 60,
      durationFrames: 10,
      states: [
        { id: 'warp', isInitial: true, durationFrames: 20, speed: 10, loop: true, footPlantSfx: { preset: 'tick', u: [0.5] } },
      ],
      transitions: [],
    }).bake();
    const warpSteps = warpSm.getAudioCues().filter((c) => c.reason === 'footPlant').map((c) => c.frame);
    assert.deepEqual(warpSteps, [1, 3, 5, 7, 9]);

    // Slow speed=0.5 doubles exit time and footstep spacing
    const slowSm = createMotionStateMachine({
      id: 'sm_speed_slow',
      fps: 60,
      durationFrames: 100,
      states: [
        { id: 'walk', isInitial: true, durationFrames: 40, speed: 0.5, footPlantSfx: { preset: 'tick', intervalFrames: 10, offsetFrames: 5 } },
        { id: 'stop' },
      ],
      transitions: [
        { id: 'exit_walk', from: 'walk', to: 'stop', hasExitTime: true, exitTime: 1, durationFrames: 0 },
      ],
    }).bake();
    assert.equal(slowSm.evaluateAtFrame(79).stateId, 'walk');
    assert.equal(slowSm.evaluateAtFrame(80).stateId, 'stop');
    const slowSteps = slowSm.getAudioCues().filter((c) => c.reason === 'footPlant').map((c) => c.frame);
    assert.deepEqual(slowSteps, [10, 30, 50, 70]);
  });

  it('#6 & #7 enforce strict validateStateMachine contract & reject whitespace-padded forbidden/duplicate keys', () => {
    const base = { id: 'sm_c', states: [{ id: 'a', isInitial: true }, { id: 'b' }], transitions: [], params: {} };

    // #6: params key validation, length limits (no silent truncation)
    assert.throws(() => validateStateMachine({ ...base, params: { globalThis: 1 } }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({ ...base, params: { eval: 1 } }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({ ...base, params: { window: 1 } }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({ ...base, params: { ['k'.repeat(65)]: 1 } }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({ ...base, params: { note: 'x'.repeat(161) } }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({ ...base, events: [{ frame: 0, type: 'setParam', name: 'note', value: 'x'.repeat(161) }] }), (e) => e.statusCode === 400);

    // #6: whitespace-only trigger normalizes to null
    const normTrig = validateStateMachine({
      ...base,
      transitions: [{ id: 't1', from: 'a', to: 'b', trigger: '   ' }],
    });
    assert.equal(normTrig.transitions[0].trigger, null);

    // #6: validateSmSfx rejects { gain, volume } together & pitch outside [0.25, 4.0]
    assert.throws(() => validateStateMachine({
      id: 'sm_sfx',
      states: [{ id: 'a', isInitial: true, onEnterSfx: { preset: 'click', gain: 0.5, volume: 0.5 } }],
      transitions: [],
      params: {},
    }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({
      id: 'sm_pitch_low',
      states: [{ id: 'a', isInitial: true, onEnterSfx: { preset: 'click', pitch: 0.1 } }],
      transitions: [],
      params: {},
    }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({
      id: 'sm_pitch_high',
      states: [{ id: 'a', isInitial: true, onEnterSfx: { preset: 'click', pitch: 5.0 } }],
      transitions: [],
      params: {},
    }), (e) => e.statusCode === 400);

    // #6: validateSmPose3d rejects non-zero abduction on hinge bones, permits 0
    assert.throws(() => validateStateMachine({
      id: 'sm_hinge_abd',
      states: [{ id: 'a', isInitial: true, pose3d: { elbowL: { abduction: 0.2 } } }],
      transitions: [],
      params: {},
    }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({
      id: 'sm_knee_abd',
      states: [{ id: 'a', isInitial: true, pose3d: { kneeR: { abduction: -0.1 } } }],
      transitions: [],
      params: {},
    }), (e) => e.statusCode === 400);
    assert.doesNotThrow(() => validateStateMachine({
      id: 'sm_hinge_zero',
      states: [{ id: 'a', isInitial: true, pose3d: { elbowL: { abduction: 0, twist: 0.1 } } }],
      transitions: [],
      params: {},
    }));

    // #6: validateSmBlendTrees enforces stops for 1d, nodes for 2d, forbids both
    assert.throws(() => validateStateMachine({
      ...base,
      blendTrees: [{ id: 'bt1', type: '1d', nodes: [{ threshold: 0 }] }],
    }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...base,
      blendTrees: [{ id: 'bt2', type: '2d', stops: [{ x: 0, y: 0 }] }],
    }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({
      ...base,
      blendTrees: [{ id: 'bt3', type: '1d', stops: [{ threshold: 0 }], nodes: [{ threshold: 0 }] }],
    }), (e) => e.statusCode === 400);

    // #7: whitespace-padded forbidden identifiers & duplicate trimmed keys
    assert.throws(() => validateStateMachine({ ...base, params: { ' __proto__ ': 1 } }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({ ...base, params: { ' eval ': 1 } }), (e) => e.statusCode === 400);
    assert.throws(() => validateStateMachine({ ...base, params: { speed: 1, ' speed ': 2 } }), (e) => e.statusCode === 400);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], params: { ' eval ': 1 } }), SyntaxError);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], params: { speed: 1, ' speed ': 2 } }), RangeError);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], clips: { ' globalThis ': {} } }), SyntaxError);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], clips: { c1: { keyframes: [] }, ' c1 ': { keyframes: [] } } }), RangeError);
    assert.throws(() => createMotionStateMachine({ states: [{ id: 'a' }], actions: new Map([[' window ', {}]]) }), SyntaxError);
  });

  it('#8 & #9 preserve basePose/clips/expression on empty SM states, throw on unresolved clipId/actionId, and skip disabled/zero-weight clips', () => {
    // #8: empty state preserves charDoc.basePose, Step 1 clip pose & charDoc.expression
    const emptySmChar = createDefaultCharacterEntry('hero', {
      basePose: { ...STICK_POSES.idle, shoulderR: 1.33 },
      expression: 'proud',
      stateMachine: {
        id: 'sm_empty',
        enabled: true,
        states: [{ id: 'empty', isInitial: true }],
        transitions: [],
        params: {},
      },
    });
    const evEmpty = evaluateMotionCharacterAtFrame(emptySmChar, 0);
    assert.equal(evEmpty.pose.shoulderR, 1.33);
    assert.equal(evEmpty.expression, 'proud');

    // #8: unresolved clipId / actionId throws RangeError instead of silently falling back to idle
    const missingClipChar = createDefaultCharacterEntry('hero', {
      stateMachine: {
        id: 'sm_missing_clip',
        enabled: true,
        states: [{ id: 's', isInitial: true, clipId: 'ghost_clip' }],
        transitions: [],
        params: {},
      },
    });
    assert.throws(() => evaluateMotionCharacterAtFrame(missingClipChar, 0), RangeError);

    const missingActionChar = createDefaultCharacterEntry('hero', {
      stateMachine: {
        id: 'sm_missing_action',
        enabled: true,
        states: [{ id: 's', isInitial: true, actionId: 'ghost_action' }],
        transitions: [],
        params: {},
      },
    });
    assert.throws(() => evaluateMotionCharacterAtFrame(missingActionChar, 0), RangeError);

    // #9: clip.enabled === false or clip.weight <= 0 is skipped (does NOT throw and preserves basePose/expression)
    const disabledClipChar = createDefaultCharacterEntry('hero', {
      basePose: { ...STICK_POSES.idle, shoulderL: 0.77 },
      expression: 'curious',
      clips: [
        {
          id: 'c_off',
          name: 'Off',
          actionId: 'walk',
          enabled: false,
          startFrame: 0,
          durationFrames: 60,
          speed: 1,
          trimIn: 0,
          trimOut: 1,
          loop: true,
          reverse: false,
          blendInFrames: 0,
          blendOutFrames: 0,
          weight: 1,
          mode: 'override',
          boneGroup: 'all',
        },
        {
          id: 'c_zero',
          name: 'Zero',
          actionId: 'jump',
          enabled: true,
          startFrame: 0,
          durationFrames: 60,
          speed: 1,
          trimIn: 0,
          trimOut: 1,
          loop: true,
          reverse: false,
          blendInFrames: 0,
          blendOutFrames: 0,
          weight: 0,
          mode: 'override',
          boneGroup: 'all',
        },
      ],
      stateMachine: {
        id: 'sm_disabled_clip',
        enabled: true,
        states: [
          { id: 'off', isInitial: true, clipId: 'c_off' },
          { id: 'zero', clipId: 'c_zero' },
        ],
        transitions: [{ id: 't', from: 'off', to: 'zero', trigger: 'swap', durationFrames: 0 }],
        events: [{ frame: 10, type: 'trigger', name: 'swap' }],
        params: {},
      },
    });
    const evOff = evaluateMotionCharacterAtFrame(disabledClipChar, 5);
    assert.equal(evOff.pose.shoulderL, 0.77);
    assert.equal(evOff.expression, 'curious');
    const evZero = evaluateMotionCharacterAtFrame(disabledClipChar, 15);
    assert.equal(evZero.pose.shoulderL, 0.77);
    assert.equal(evZero.expression, 'curious');
  });

  it('#10 handles extreme-scale 2D IDW (1.5e308) and barycentric triangles (1e-5, 1e155, 1e160)', () => {
    const idwMax = evaluateBlendTree2D({
      nodes: [
        { id: 'far', x: -1.5e308, y: 0, pose: { shoulderR: 0 } },
        { id: 'near', x: 1e308, y: 0, pose: { shoulderR: 1 } },
      ],
    }, 1.5e308, 0);
    assert.ok(idwMax.weights[1].weight > 0.95);
    assert.ok(Math.abs(idwMax.weights.reduce((s, w) => s + w.weight, 0) - 1) < 1e-12);

    for (const scale of [1e-5, 1e155, 1e160]) {
      const tri = evaluateBlendTree2D({
        nodes: [
          { id: 'a', x: 0, y: 0, pose: { shoulderR: 0 } },
          { id: 'b', x: scale, y: 0, pose: { shoulderR: 1 } },
          { id: 'c', x: 0, y: scale, pose: { shoulderR: 2 } },
        ],
      }, 0.25 * scale, 0.25 * scale);
      assert.ok(Math.abs(tri.weights[0].weight - 0.5) < 1e-9, `scale ${scale}: w0=${tri.weights[0].weight}`);
      assert.ok(Math.abs(tri.weights[1].weight - 0.25) < 1e-9, `scale ${scale}: w1=${tri.weights[1].weight}`);
      assert.ok(Math.abs(tri.weights[2].weight - 0.25) < 1e-9, `scale ${scale}: w2=${tri.weights[2].weight}`);
    }
  });

  it('#11 hardens guard NaN/Infinity, non-plain env, trimmed condition length, and annotated bake() errors', () => {
    assert.throws(() => evaluateGuardAst(parseGuardExpression('1 / missing'), {}), RangeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('1 % missing'), {}), RangeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('-missing'), {}), TypeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('big * 10'), { big: 1e308 }), RangeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('big + big'), { big: 1e308 }), RangeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('x'), new Date()), TypeError);
    assert.throws(() => evaluateGuardAst(parseGuardExpression('x'), new Map()), TypeError);
    assert.equal(evaluateGuardAst(parseGuardExpression('x'), Object.assign(Object.create(null), { x: 7 })), 7);

    // Padded condition <= 256 after trim passes constructor matching validateStateMachine
    const paddedCond = `${' '.repeat(10)}${Array(25).fill('flag12').join(' && ')}${' '.repeat(10)}`;
    assert.ok(paddedCond.length > 256 && paddedCond.trim().length <= 256);
    assert.doesNotThrow(() => createMotionStateMachine({
      states: [{ id: 'a', isInitial: true }, { id: 'b' }],
      transitions: [{ id: 't_pad', from: 'a', to: 'b', condition: paddedCond }],
    }));

    // Runtime guard error during bake() includes frame and transition id
    const badGuardSm = createMotionStateMachine({
      id: 'sm_bad_guard',
      durationFrames: 20,
      params: { denom: 1 },
      states: [{ id: 'a', isInitial: true }, { id: 'b' }],
      transitions: [{ id: 't_div', from: 'a', to: 'b', condition: '1 / denom > 2' }],
      events: [{ frame: 7, type: 'setParam', name: 'denom', value: 0 }],
    });
    assert.throws(
      () => badGuardSm.bake(),
      (err) => err instanceof RangeError && /frame 7/.test(err.message) && /t_div/.test(err.message),
    );
  });

  it('#12 skips explicit unconditional zero-duration self-transitions while preserving trigger/blended self-transitions', () => {
    const sm = createMotionStateMachine({
      id: 'sm_self',
      durationFrames: 10,
      maxTransitionsPerFrame: 4,
      states: [
        { id: 'idle', isInitial: true, onEnterSfx: 'click' },
      ],
      transitions: [
        { id: 'spam', from: 'idle', to: 'idle', condition: 'true', durationFrames: 0 },
        { id: 'trig_self', from: 'idle', to: 'idle', trigger: 'ping', durationFrames: 0 },
      ],
      events: [{ frame: 5, type: 'trigger', name: 'ping' }],
    }).bake();
    const enters = sm.getAudioCues().filter((c) => c.reason === 'enter');
    // Only frame 0 initial enter + frame 5 trigger-gated self-transition (zero spam!)
    assert.deepEqual(enters.map((c) => c.frame), [0, 5]);
  });

  it('#13 enforces jointConstraints immutability & toJSON() round-trip, strict volumeScale, and pre-round strict frame bounds', () => {
    const jc = { elbowR: { minAngle: 0, maxAngle: 1.2, twistLimit: 0.3, rule: 'hinge' } };
    const sm = createMotionStateMachine({
      id: 'sm_jc',
      durationFrames: 10,
      jointConstraints: jc,
      states: [{ id: 'a', isInitial: true, pose: { elbowR: 2.4 } }],
      transitions: [],
    }).bake();
    assert.equal(sm.evaluateAtFrame(0).pose.elbowR, 1.2);
    // Mutating caller object after bake must not corrupt evaluations
    jc.elbowR.maxAngle = 2.5;
    assert.equal(sm.evaluateAtFrame(0).pose.elbowR, 1.2);
    assert.equal(Object.isFrozen(sm.jointConstraints), true);
    const rehydrated = createMotionStateMachine(sm.toJSON()).bake();
    assert.equal(rehydrated.evaluateAtFrame(0).pose.elbowR, 1.2);

    const tl = new Timeline({ fps: 60, duration: 1 });
    assert.throws(() => sm.bindAudioCues(tl, { volumeScale: -1 }), RangeError);
    assert.throws(() => sm.bindAudioCues(tl, { volumeScale: 100 }), RangeError);

    assert.throws(() => sm.evaluateAtFrame(-0.4, { strict: true }), RangeError);
    assert.throws(() => sm.evaluateAtFrame(9.4, { strict: true }), RangeError);
    assert.equal(sm.evaluateAtFrame(-0.4).frame, 0);
    assert.equal(sm.evaluateAtFrame(9.4).frame, 9);
  });
});

/**
 * W13-M1 (ADR-067): Architecture Lock & Unified Sidecar Parity Foundation tests (pure-Node).
 *
 * Verifies:
 * 1. Canonical 9-stage `SIDECAR_EVAL_ORDER` & browser-safety of `sidecar-pipeline.js`.
 * 2. Full-order execution spy (`timings -> content -> designSystem -> layout -> workspace -> motion -> graph -> camera -> compositor`),
 *    `camera` sampling `afterRestore` re-applying `motion` THEN `graph`, and loud errors when `graph`/`compositor` hooks are missing.
 * 3. `rawTimings` non-plain-object rejection (`TypeError`), `strictTopLevel` forwarding, and layout validation
 *    rejecting `__proto__`, `constructor`, `prototype`, `distance <= nearClip`, non-finite transforms, and unknown keys.
 * 4. `headless-renderer.js:applySidecarsToScene` parity across all 7 shipped sidecars + `graph`/`compositor` hooks.
 * 5. `visual-auditor.js:applySidecarsToScene` synchronous `timings` + `layout` support + loud errors on W11/W12/W13 sidecars (incl. `*Sidecar` aliases).
 * 6. Static source invariants across `headless-renderer.js`, `visual-auditor.js`, and `bin/fremion.js`.
 * 7. Docs contract sync (`WAVE13_VISION.md` §4.2), zero broken relative markdown links, and zero Wave 13 ADR-064..066 collisions.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  Stage,
  Timeline,
  TextNode,
  Camera3D,
  Viewport3D,
  StickCharacterRig,
  applySidecarsToScene as applySidecarsVisualAuditor,
  runVisualAudit as runInlineVisualAudit,
} from '../src/index.js';
import {
  applySidecarsToScene as applySidecarsHeadless,
} from '../src/render/headless-renderer.js';
import {
  validateLayoutSidecar as validateLayoutServer,
  applyLayoutSidecar as applyLayoutServer,
} from '../src/studio/server.js';
import {
  SIDECAR_EVAL_ORDER,
  SIDECAR_CAMERA3D_UPDATER_ID,
  validateLayoutPatchForStage,
  applyLayoutPatchToStage,
  evaluateSidecarsAtFrame,
  applyAllSidecarsToScene,
} from '../src/studio/w12/sidecars/sidecar-pipeline.js';
import { createDefaultCameraSidecar, createDefaultCameraEntry } from '../src/studio/w12/sidecars/camera-sidecar.js';
import { createDefaultMotionSidecar, createDefaultCharacterEntry } from '../src/studio/w12/sidecars/motion-sidecar.js';
import { createDefaultWorkspaceSidecar } from '../src/studio/w12/sidecars/layout-guides-eval.js';
import { createDefaultDesignSystem } from '../src/studio/w12/sidecars/design-tokens-eval.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function stripJsComments(code) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < code.length) {
        out += code[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < code.length && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractStaticModuleSpecifiers(code) {
  const stripped = stripJsComments(code);
  const specs = [];
  const re = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

function makeRichStageAndTimeline() {
  const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
  const tl = new Timeline({ fps: 60, duration: 4 });
  const label = new TextNode({ id: 'hero_title', text: 'Chuyển động xác định', x: 10, y: 20, fontSize: 40 });
  const vp = new Viewport3D({
    id: 'vp_main',
    width: 640,
    height: 360,
    camera3d: new Camera3D({ phi: 1.0, theta: -0.5, gamma: 0, zoom: 1, distance: 8, nearClip: 0.6 }),
  });
  const rig = new StickCharacterRig({ id: 'actor_1', x: 0, y: 0 });
  stage.add(label);
  stage.add(vp);
  stage.add(rig);
  tl.registerRoot(stage.root);
  tl.registerRoot(stage.hud);
  tl.bake();
  return { stage, tl, label, vp, rig };
}

function makeTrackingCameraSidecar(targetNodeId = 'hero_title', damping = 0.5) {
  const cam = createDefaultCameraSidecar(1);
  cam.enabled = true;
  const entry = createDefaultCameraEntry('cam_main', 'Main Camera');
  entry.transform = { x: 0, y: 0, zoom: 1, rotation: 0 };
  entry.tracking = {
    enabled: true,
    targetNodeId,
    mode: 'follow',
    offsetX: 0,
    offsetY: 0,
    damping,
    pivotX: 0,
    pivotY: 0,
  };
  cam.cameras = [entry];
  cam.activeCameraId = 'cam_main';
  return cam;
}

function makeMotionSidecar(targetId = 'actor_1') {
  const motion = createDefaultMotionSidecar(1);
  motion.enabled = true;
  const ch = createDefaultCharacterEntry(targetId, 'Actor 1');
  ch.fps = 60;
  motion.characters = [ch];
  return motion;
}

function makeWorkspaceSidecar() {
  const ws = createDefaultWorkspaceSidecar(1);
  ws.nodeStates = {
    hero_title: { locked: false, hidden: false, zOrder: 5, label: 'Hero Title', pivot: { x: 0, y: 0, preset: 'MC' } },
  };
  return ws;
}

function makeDesignSystemSidecar() {
  const ds = createDefaultDesignSystem();
  ds.seq = 1;
  ds.styleBindings = { hero_title: { kind: 'text', styleId: 'metric' } };
  return ds;
}

function makeContentSidecar() {
  return {
    version: 1,
    addedNodes: [{ id: 'added_dot', kind: 'circle', radius: 12, x: 50, y: -40 }],
    deletedNodeIds: [],
    nodeOverrides: {},
    sfxCues: [],
  };
}

function makeTimingsSidecar() {
  return {
    version: 1,
    beats: [{ id: 'b1', start: 0, end: 2 }],
    markers: {},
  };
}

function makeLayoutSidecar() {
  return {
    version: 1,
    nodes: { hero_title: { x: 120, y: -30 } },
    waypoints: {},
  };
}

describe('W13-M1 (ADR-067): Unified Sidecar Parity Foundation', () => {
  it('locks canonical frozen 9-stage SIDECAR_EVAL_ORDER', () => {
    assert.deepEqual(SIDECAR_EVAL_ORDER, [
      'timings',
      'content',
      'designSystem',
      'layout',
      'workspace',
      'motion',
      'graph',
      'camera',
      'compositor',
    ]);
    assert.equal(Object.isFrozen(SIDECAR_EVAL_ORDER), true);
  });

  it('sidecar-pipeline.js and its static imports are 100% browser-safe ESM', async () => {
    const entry = path.join(REPO_ROOT, 'src', 'studio', 'w12', 'sidecars', 'sidecar-pipeline.js');
    const georgiaValidatorAllowlist = new Set(['src/studio/content-sidecar.js']);
    const visited = new Set();
    const queue = [entry];

    while (queue.length > 0) {
      const file = queue.shift();
      if (visited.has(file)) continue;
      visited.add(file);
      const src = await fs.readFile(file, 'utf8');
      const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/');

      assert.equal(/\bMath\.random\s*\(/.test(src), false, `Math.random forbidden in ${rel}`);
      assert.equal(/\bDate\.now\s*\(/.test(src), false, `Date.now forbidden in ${rel}`);
      assert.equal(/\bperformance\.now\s*\(/.test(src), false, `performance.now forbidden in ${rel}`);
      if (!georgiaValidatorAllowlist.has(rel)) {
        assert.equal(/\bGeorgia\b/i.test(src), false, `Georgia forbidden in ${rel}`);
      }
      if (rel.startsWith('src/studio/w12/sidecars/')) {
        assert.equal(/\.filter\s*=/.test(stripJsComments(src)), false, `ctx.filter forbidden in ${rel}`);
      }

      for (const spec of extractStaticModuleSpecifiers(src)) {
        assert.equal(spec.startsWith('node:'), false, `${rel} must not statically import ${spec}`);
        assert.equal(/(?:^|\/)render(?:\/|$)/.test(spec), false, `${rel} must not import render module ${spec}`);
        if (spec.startsWith('./') || spec.startsWith('../')) {
          queue.push(path.resolve(path.dirname(file), spec));
        }
      }
    }
    assert.ok(visited.size >= 6, `Expected pipeline + 5 sidecar modules, visited ${visited.size}`);
  });

  it('executes all 9 stages in canonical order and re-applies motion THEN graph during camera sampling afterRestore', () => {
    const { stage, tl, label, rig } = makeRichStageAndTimeline();
    const trace = [];

    const origLoadTimings = tl.loadTimings.bind(tl);
    tl.loadTimings = (doc) => {
      trace.push('timings');
      return origLoadTimings(doc);
    };

    const origAdd = stage.add.bind(stage);
    stage.add = (...args) => {
      if (args[0]?.id === 'added_dot') trace.push('content');
      return origAdd(...args);
    };

    let dsSeen = false;
    let lastFontSize = label.fontSize;
    Object.defineProperty(label, 'fontSize', {
      configurable: true,
      get() {
        return lastFontSize;
      },
      set(v) {
        if (!dsSeen && v === 56) {
          dsSeen = true;
          trace.push('designSystem');
        }
        lastFontSize = v;
      },
    });

    let layoutSeen = false;
    let lastX = label.x;
    Object.defineProperty(label, 'x', {
      configurable: true,
      get() {
        return lastX;
      },
      set(v) {
        if (!layoutSeen && v === 120) {
          layoutSeen = true;
          trace.push('layout');
        }
        lastX = v;
      },
    });

    let wsSeen = false;
    Object.defineProperty(label, 'zIndex', {
      configurable: true,
      get() {
        return this._testZ ?? 0;
      },
      set(v) {
        if (!wsSeen && v === 5) {
          wsSeen = true;
          trace.push('workspace');
        }
        this._testZ = v;
      },
    });

    // Track motion application via rig.pose setter and graph/compositor hooks via call trace.
    let motionCallCount = 0;
    const motionDoc = makeMotionSidecar('actor_1');
    motionDoc.characters[0].layers = [{
      id: 'layer_body',
      name: 'Body',
      enabled: true,
      mode: 'override',
      boneGroup: 'all',
      weight: 1,
      keyframes: [{ id: 'kf0', frame: 0, easing: 'linear', pose: { torsoTilt: 0.25 } }],
    }];

    let lastPose = rig.pose;
    Object.defineProperty(rig, 'pose', {
      configurable: true,
      get() {
        return lastPose;
      },
      set(v) {
        if (v && typeof v === 'object' && Math.abs((v.torsoTilt ?? 0) - 0.25) < 1e-6) {
          motionCallCount += 1;
          trace.push('motion');
        }
        lastPose = v;
      },
    });

    const compEvalFrames = [];
    const mockComp = {
      evaluate(fr) {
        compEvalFrames.push(fr);
        tl.evaluateFrame(fr);
        label.x = 120 + fr * 2;
        if (fr === 0) {
          rig.pose = { ...rig.pose, torsoTilt: 0 };
        }
        trace.push(`compEval:${fr}`);
      },
    };
    const compCtx = { stage, timeline: tl };

    const result = applyAllSidecarsToScene(stage, tl, {
      timings: makeTimingsSidecar(),
      content: makeContentSidecar(),
      designSystem: makeDesignSystemSidecar(),
      layout: makeLayoutSidecar(),
      workspace: makeWorkspaceSidecar(),
      motion: motionDoc,
      graph: { schema: 'fremion.graph/v1', id: 'g1' },
      camera: makeTrackingCameraSidecar('hero_title', 0.5),
      compositor: { schema: 'fremion.compositor/v1', id: 'c1' },
      applyGraph: (_st, doc, fr) => {
        trace.push(`graph:${fr}:${doc.id}`);
        return { applied: doc.id, frame: fr };
      },
      applyCompositor: (_st, doc, fr) => {
        trace.push(`compositor:${fr}:${doc.id}`);
        return { applied: doc.id, frame: fr };
      },
    }, {
      frame: 10,
      sceneFps: 60,
      comp: mockComp,
      compCtx,
    });

    assert.deepEqual(result.order, SIDECAR_EVAL_ORDER);
    assert.deepEqual(result.graph, { applied: 'g1', frame: 10 });
    assert.deepEqual(result.compositor, { applied: 'c1', frame: 10 });

    // Confirm canonical top-level sequence across all 9 stages before camera historical sampling
    const iTimings = trace.indexOf('timings');
    const iContent = trace.indexOf('content');
    const iDesignSystem = trace.indexOf('designSystem');
    const iLayout = trace.indexOf('layout');
    const iWorkspace = trace.indexOf('workspace');
    const iMotion = trace.indexOf('motion');
    const iGraph = trace.indexOf('graph:10:g1');
    const iComp = trace.indexOf('compositor:10:c1');
    assert.ok(iTimings >= 0, `timings missing from trace: ${JSON.stringify(trace)}`);
    assert.ok(iContent > iTimings, `content must follow timings: ${JSON.stringify(trace)}`);
    assert.ok(iDesignSystem > iContent, `designSystem must follow content: ${JSON.stringify(trace)}`);
    assert.ok(iLayout > iDesignSystem, `layout must follow designSystem: ${JSON.stringify(trace)}`);
    assert.ok(iWorkspace > iLayout, `workspace must follow layout: ${JSON.stringify(trace)}`);
    assert.ok(iMotion > iWorkspace, `motion must follow workspace: ${JSON.stringify(trace)}`);
    assert.ok(iGraph > iMotion, `graph must follow motion: ${JSON.stringify(trace)}`);
    assert.ok(iComp > iGraph, `compositor must follow graph: ${JSON.stringify(trace)}`);

    // Camera tracking with damping samples historical frames and afterRestore MUST re-apply motion THEN graph
    assert.ok(compEvalFrames.length > 0, 'Expected camera follow sampling to call comp.evaluate');
    const lastGraphIdx = trace.lastIndexOf('graph:10:g1');
    const lastMotionIdx = trace.lastIndexOf('motion');
    const compIdx = trace.indexOf('compositor:10:c1');
    assert.ok(motionCallCount >= 2, `Expected motion re-applied during camera afterRestore, got ${motionCallCount}`);
    assert.ok(lastMotionIdx < lastGraphIdx, `afterRestore must apply motion BEFORE graph: ${JSON.stringify(trace)}`);
    assert.ok(lastGraphIdx < compIdx, `graph must finish BEFORE compositor: ${JSON.stringify(trace)}`);
    assert.equal(lastPose.torsoTilt, 0.25);

    // Direct evaluateSidecarsAtFrame spy verifying exact dynamic order + afterRestore
    const dynTrace = [];
    const dynRes = evaluateSidecarsAtFrame(stage, tl, {
      motion: motionDoc,
      graph: { id: 'g_dyn' },
      camera: makeTrackingCameraSidecar('hero_title', 0.4),
      compositor: { id: 'c_dyn' },
    }, 5, {
      sceneFps: 60,
      comp: {
        evaluate(fr) {
          dynTrace.push(`sample:${fr}`);
        },
      },
      compCtx,
      applyGraph: (_s, doc, fr) => {
        dynTrace.push(`graph:${fr}:${doc.id}`);
        return true;
      },
      applyCompositor: (_s, doc, fr) => {
        dynTrace.push(`compositor:${fr}:${doc.id}`);
        return true;
      },
    });
    assert.deepEqual(dynRes.order, ['motion', 'graph', 'camera', 'compositor']);
    const firstGraph = dynTrace.indexOf('graph:5:g_dyn');
    const secondGraph = dynTrace.lastIndexOf('graph:5:g_dyn');
    const dynComp = dynTrace.indexOf('compositor:5:c_dyn');
    assert.ok(secondGraph > firstGraph, `Expected graph re-applied in camera afterRestore: ${JSON.stringify(dynTrace)}`);
    assert.ok(secondGraph < dynComp, `Expected compositor after camera afterRestore: ${JSON.stringify(dynTrace)}`);
  });

  it('throws loudly when graph or compositor sidecar is provided without its hook', () => {
    const { stage, tl } = makeRichStageAndTimeline();

    assert.throws(
      () => evaluateSidecarsAtFrame(stage, tl, { graph: { schema: 'fremion.graph/v1' } }, 0),
      /applyGraph/,
    );
    assert.throws(
      () => evaluateSidecarsAtFrame(stage, tl, { compositor: { schema: 'fremion.compositor/v1' } }, 0),
      /applyCompositor/,
    );
    assert.throws(
      () => applyAllSidecarsToScene(stage, tl, { graphSidecar: {} }),
      /applyGraph/,
    );
    assert.throws(
      () => applyAllSidecarsToScene(stage, tl, { compositorSidecar: {} }),
      /applyCompositor/,
    );
    assert.throws(
      () => applyAllSidecarsToScene(stage, tl, { graph: false }),
      /applyGraph/,
    );
    assert.throws(
      () => applyAllSidecarsToScene(stage, tl, { compositor: 0 }),
      /applyCompositor/,
    );
  });

  it('rejects non-plain sidecars with TypeError when validate !== false and enforces strictTopLevel', () => {
    const { stage, tl } = makeRichStageAndTimeline();

    for (const bad of [[], 'not-an-object', 42, true, false, new Date(), new Map()]) {
      for (const key of ['timings', 'content', 'designSystem', 'workspace', 'motion', 'camera']) {
        assert.throws(
          () => applyAllSidecarsToScene(stage, tl, { [key]: bad }),
          TypeError,
          `applyAllSidecarsToScene must reject non-plain "${key}"`,
        );
        assert.throws(
          () => applySidecarsHeadless(stage, tl, { [key]: bad }),
          TypeError,
          `headless applySidecarsToScene must reject non-plain "${key}"`,
        );
      }
      for (const key of ['motion', 'camera']) {
        assert.throws(
          () => evaluateSidecarsAtFrame(stage, tl, { [key]: bad }, 0),
          TypeError,
          `evaluateSidecarsAtFrame must reject non-plain "${key}" by default`,
        );
      }
      assert.throws(
        () => applySidecarsVisualAuditor(stage, tl, { timings: bad }),
        TypeError,
        'visual-auditor applySidecarsToScene must reject non-plain "timings"',
      );
    }

    // When validate === false, non-plain timings/content/designSystem/workspace/layout/motion/camera are skipped cleanly
    const skippedRes = applyAllSidecarsToScene(stage, tl, {
      timings: [],
      content: 'bad',
      designSystem: 42,
      layout: false,
      workspace: false,
      motion: 'bad',
      camera: [],
    }, { validate: false });
    assert.equal(skippedRes.layout, null);
    assert.deepEqual(skippedRes.order, []);

    for (const badLayoutVal of [false, [], 'bad', 42]) {
      const r = applyAllSidecarsToScene(stage, tl, { layout: badLayoutVal }, { validate: false });
      assert.equal(r.layout, null);
      assert.equal(r.order.includes('layout'), false);
    }

    // Non-enumerable __proto__ own property must be blocked even when custom validateLayout (server.js) is injected
    const nonEnumProtoTop = {};
    Object.defineProperty(nonEnumProtoTop, '__proto__', { value: 1, enumerable: false });
    const nonEnumProtoNodes = {};
    Object.defineProperty(nonEnumProtoNodes, '__proto__', { value: { x: 5 }, enumerable: false });
    const nonEnumProtoPadded = {};
    Object.defineProperty(nonEnumProtoPadded, '  __proto__  ', { value: { x: 5 }, enumerable: false });
    const nonEnumProtoPatch = {};
    Object.defineProperty(nonEnumProtoPatch, '__proto__', { value: 5, enumerable: false });
    const nonEnumProtoCam = {};
    Object.defineProperty(nonEnumProtoCam, '__proto__', { value: 5, enumerable: false });
    for (const badLayout of [
      nonEnumProtoTop,
      { version: 1, nodes: nonEnumProtoNodes },
      { version: 1, nodes: nonEnumProtoPadded },
      { version: 1, waypoints: nonEnumProtoNodes },
      { version: 1, nodes: { hero_title: nonEnumProtoPatch } },
      { version: 1, nodes: { vp_main: { camera3d: nonEnumProtoCam } } },
      { version: 1, waypoints: { wp1: nonEnumProtoPatch } },
    ]) {
      assert.throws(() => validateLayoutServer(badLayout, { stage }), (err) => err?.statusCode === 400);
      assert.throws(() => applySidecarsHeadless(stage, tl, { layout: badLayout }), RangeError);
      assert.throws(() => applySidecarsVisualAuditor(stage, tl, { layout: badLayout }), RangeError);
    }

    // nodes: null, waypoints: null, camera3d: null rejection parity
    for (const nullLayout of [
      { version: 1, nodes: null },
      { version: 1, waypoints: null },
      { version: 1, nodes: { vp_main: { camera3d: null } } },
    ]) {
      assert.throws(() => validateLayoutPatchForStage(nullLayout, stage), TypeError);
      assert.throws(() => applySidecarsVisualAuditor(stage, tl, { layout: nullLayout }), TypeError);
      assert.throws(() => validateLayoutServer(nullLayout, { stage }), (err) => err?.statusCode === 400);
    }

    // strictTopLevel defaults to true across sidecar-pipeline, visual-auditor, and server.js (including non-enumerable top-level keys)
    const nonEnumNodesTop = { version: 1 };
    Object.defineProperty(nonEnumNodesTop, 'nodes', { value: { hero_title: { x: 1 } }, enumerable: false });
    const nonEnumExtraTop = { version: 1, nodes: {} };
    Object.defineProperty(nonEnumExtraTop, 'extraKey', { value: true, enumerable: false });
    for (const badTop of [nonEnumNodesTop, nonEnumExtraTop]) {
      assert.throws(() => validateLayoutServer(badTop, { stage }), (err) => err?.statusCode === 400);
      assert.throws(() => validateLayoutPatchForStage(badTop, stage), RangeError);
      assert.throws(() => applySidecarsVisualAuditor(stage, tl, { layout: badTop }), RangeError);
    }
    assert.throws(
      () => applyAllSidecarsToScene(stage, tl, { layout: { version: 1, extraKey: true, nodes: {} } }),
      RangeError,
    );
    assert.throws(
      () => applyAllSidecarsToScene(stage, tl, { layout: { version: 2, nodes: {} } }),
      RangeError,
    );
    assert.throws(
      () => applySidecarsVisualAuditor(stage, tl, { layout: { version: 1, extraKey: true, nodes: {} } }),
      RangeError,
    );
    assert.throws(
      () => applySidecarsVisualAuditor(stage, tl, { layout: { version: 2, nodes: {} } }),
      RangeError,
    );
    assert.doesNotThrow(
      () => applyAllSidecarsToScene(stage, tl, { layout: { version: 1, extraKey: true, nodes: {} } }, { strictTopLevel: false }),
    );
    assert.doesNotThrow(
      () => applySidecarsVisualAuditor(stage, tl, { layout: { version: 1, extraKey: true, nodes: {} }, strictTopLevel: false }),
    );
  });

  it('normalizes NFD Vietnamese and whitespace-padded layout node/waypoint IDs consistently across pipeline and visual-auditor', () => {
    const stageA = new Stage({ width: 1920, height: 1080, fps: 60 });
    const tlA = new Timeline({ fps: 60, duration: 2 });
    const nodeA = new TextNode({ id: 'tiêu_đề'.normalize('NFC'), text: 'Xin chào', x: 0, y: 0 });
    stageA.add(nodeA);
    stageA.meta = { cameraJourney: { waypoints: [{ id: 'điểm_1'.normalize('NFC'), x: 0, y: 0, zoom: 1, rotation: 0 }] } };
    tlA.registerRoot(stageA.root);
    tlA.bake();

    const nfdLayout = {
      version: 1,
      nodes: { [`  ${'tiêu_đề'.normalize('NFD')}  `]: { x: 222, y: -40 } },
      waypoints: { [` ${'điểm_1'.normalize('NFD')} `]: { x: 75, zoom: 1.5 } },
    };
    applyAllSidecarsToScene(stageA, tlA, { layout: nfdLayout });
    assert.equal(nodeA.x, 222);
    assert.equal(nodeA.y, -40);
    assert.equal(stageA.meta.cameraJourney.waypoints[0].x, 75);
    assert.equal(stageA.meta.cameraJourney.waypoints[0].zoom, 1.5);

    const stageB = new Stage({ width: 1920, height: 1080, fps: 60 });
    const tlB = new Timeline({ fps: 60, duration: 2 });
    const nodeB = new TextNode({ id: 'tiêu_đề'.normalize('NFC'), text: 'Xin chào', x: 0, y: 0 });
    stageB.add(nodeB);
    stageB.meta = { cameraJourney: { waypoints: [{ id: 'điểm_1'.normalize('NFC'), x: 0, y: 0, zoom: 1, rotation: 0 }] } };
    tlB.registerRoot(stageB.root);
    tlB.bake();

    applySidecarsVisualAuditor(stageB, tlB, { layout: nfdLayout });
    assert.equal(nodeB.x, 222);
    assert.equal(nodeB.y, -40);
    assert.equal(stageB.meta.cameraJourney.waypoints[0].x, 75);
    assert.equal(stageB.meta.cameraJourney.waypoints[0].zoom, 1.5);

    // Duplicate normalized keys MUST use last-write-wins identically across server, pipeline, and visual-auditor
    const dupCases = [
      {
        layout: {
          version: 1,
          nodes: { hero_dup: { x: 10 }, '  hero_dup  ': { x: 20 } },
          waypoints: { wp_dup: { x: 11 }, '  wp_dup  ': { x: 22 } },
        },
        expectNodeX: 20,
        expectWpX: 22,
      },
      {
        layout: {
          version: 1,
          nodes: { '  hero_dup  ': { x: 30 }, hero_dup: { x: 40 } },
          waypoints: { '  wp_dup  ': { x: 33 }, wp_dup: { x: 44 } },
        },
        expectNodeX: 40,
        expectWpX: 44,
      },
    ];
    for (const tc of dupCases) {
      const serverClean = validateLayoutServer(tc.layout);
      assert.equal(serverClean.nodes.hero_dup.x, tc.expectNodeX);
      assert.equal(serverClean.waypoints.wp_dup.x, tc.expectWpX);

      const s1 = new Stage({ width: 1920, height: 1080, fps: 60 });
      const t1 = new Timeline({ fps: 60, duration: 2 });
      const n1 = new TextNode({ id: 'hero_dup', text: 'Dup', x: 0, y: 0 });
      s1.add(n1);
      s1.meta = { cameraJourney: { waypoints: [{ id: 'wp_dup', x: 0, y: 0, zoom: 1, rotation: 0 }] } };
      t1.registerRoot(s1.root);
      t1.bake();
      applyAllSidecarsToScene(s1, t1, { layout: tc.layout });
      assert.equal(n1.x, tc.expectNodeX);
      assert.equal(s1.meta.cameraJourney.waypoints[0].x, tc.expectWpX);

      const s2 = new Stage({ width: 1920, height: 1080, fps: 60 });
      const t2 = new Timeline({ fps: 60, duration: 2 });
      const n2 = new TextNode({ id: 'hero_dup', text: 'Dup', x: 0, y: 0 });
      s2.add(n2);
      s2.meta = { cameraJourney: { waypoints: [{ id: 'wp_dup', x: 0, y: 0, zoom: 1, rotation: 0 }] } };
      t2.registerRoot(s2.root);
      t2.bake();
      applySidecarsVisualAuditor(s2, t2, { layout: tc.layout });
      assert.equal(n2.x, tc.expectNodeX);
      assert.equal(s2.meta.cameraJourney.waypoints[0].x, tc.expectWpX);
    }
  });

  it('validateLayoutPatchForStage & applyLayoutPatchToStage block prototype keys, bad nearClip, non-finite values, and unknown keys atomically', () => {
    const { stage, tl, label, vp } = makeRichStageAndTimeline();
    const origX = label.x;

    const protoNodes = JSON.parse('{"version":1,"nodes":{"__proto__":{"x":5}}}');
    const protoWps = JSON.parse('{"version":1,"waypoints":{"__proto__":{"x":5}}}');
    const protoTop = JSON.parse('{"__proto__":{"polluted":1},"nodes":{}}');
    const nonEnumProtoNodes = {};
    Object.defineProperty(nonEnumProtoNodes, '__proto__', { value: { x: 5 }, enumerable: false });

    assert.throws(() => validateLayoutPatchForStage(protoNodes, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage(protoWps, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage(protoTop, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: nonEnumProtoNodes }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { constructor: { x: 5 } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ waypoints: { prototype: { x: 5 } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { '  constructor  ': { x: 5 } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { vp_main: { camera3d: { distance: 0.6 } } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { vp_main: { camera3d: { distance: 0.2 } } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { vp_main: { camera3d: { zoom: 0 } } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { vp_main: { camera3d: { unknownKey: 1 } } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { hero_title: { x: Number.NaN } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { hero_title: { scaleX: Infinity } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { hero_title: { opacity: 0.5 } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ waypoints: { wp1: { zoom: 0.01 } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ waypoints: { wp1: { bogus: 1 } } }, stage), RangeError);
    assert.throws(() => validateLayoutPatchForStage({ nodes: { hero_title: { camera3d: new Date() } } }, stage), TypeError);

    // Pre-validation in applyLayoutPatchToStage prevents partial mutation before throwing on nearClip or phi: NaN
    assert.throws(
      () => applyLayoutPatchToStage(stage, tl, {
        version: 1,
        nodes: {
          hero_title: { x: 999 },
          vp_main: { camera3d: { distance: 0.6 } },
        },
        waypoints: {},
      }),
      RangeError,
    );
    assert.equal(label.x, origX, 'Stage node must not be partially mutated before nearClip validation fails');

    assert.throws(
      () => applyLayoutPatchToStage(stage, tl, {
        version: 1,
        nodes: {
          hero_title: { x: 999 },
          vp_main: { camera3d: { phi: Number.NaN } },
        },
        waypoints: {},
      }),
      RangeError,
    );
    assert.equal(label.x, origX, 'Stage node must not be partially mutated before camera3d phi: NaN fails');

    // Trimmed Viewport3D IDs must match nearClip validation identically across pipeline, visual-auditor, and server.js
    const trimStage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const trimTl = new Timeline({ fps: 60, duration: 2 });
    const trimLabel = new TextNode({ id: 'lbl_trim', text: 'Trim', x: 10, y: 20 });
    const trimVp = new Viewport3D({
      id: '  vp_trim  ',
      width: 640,
      height: 360,
      camera3d: new Camera3D({ phi: 1.0, theta: -0.5, gamma: 0, zoom: 1, distance: 8, nearClip: 0.6 }),
    });
    trimStage.add(trimLabel);
    trimStage.add(trimVp);
    trimTl.registerRoot(trimStage.root);
    trimTl.bake();
    const badTrimLayout = {
      version: 1,
      nodes: {
        lbl_trim: { x: 777 },
        vp_trim: { camera3d: { distance: 0.5 } },
      },
      waypoints: {},
    };
    assert.throws(() => validateLayoutServer(badTrimLayout, { stage: trimStage }), (err) => err?.statusCode === 400);
    assert.throws(() => applyLayoutPatchToStage(trimStage, trimTl, badTrimLayout), RangeError);
    assert.equal(trimLabel.x, 10, 'applyLayoutPatchToStage must not mutate before trimmed Viewport3D nearClip check');
    assert.throws(() => applySidecarsVisualAuditor(trimStage, trimTl, { layout: badTrimLayout }), RangeError);
    assert.equal(trimLabel.x, 10, 'visual-auditor applySidecarsToScene must not mutate before trimmed Viewport3D nearClip check');
    assert.throws(() => applyLayoutServer(trimStage, trimTl, badTrimLayout), (err) => err?.statusCode === 400);
    assert.equal(trimLabel.x, 10, 'server.js applyLayoutSidecar must not mutate before trimmed Viewport3D nearClip check');

    // server.js applyLayoutSidecar must trim padded stage node and waypoint IDs after validateLayoutSidecar
    const padStage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const padTl = new Timeline({ fps: 60, duration: 2 });
    const padLabel = new TextNode({ id: '  lbl_pad  ', text: 'Pad', x: 1, y: 2 });
    padStage.add(padLabel);
    padStage.meta = { cameraJourney: { waypoints: [{ id: '  wp_pad  ', x: 0, y: 0, zoom: 1, rotation: 0 }] } };
    padTl.registerRoot(padStage.root);
    padTl.bake();
    const padClean = validateLayoutServer(
      { version: 1, nodes: { lbl_pad: { x: 99 } }, waypoints: { wp_pad: { x: 55 } } },
      { stage: padStage },
    );
    applyLayoutServer(padStage, padTl, padClean);
    assert.equal(padLabel.x, 99, 'server.js applyLayoutSidecar must trim padded node IDs');
    assert.equal(padStage.meta.cameraJourney.waypoints[0].x, 55, 'server.js applyLayoutSidecar must trim padded waypoint IDs');

    // server.js applyLayoutSidecar atomicity on phi: NaN
    assert.throws(
      () => applyLayoutServer(stage, tl, { version: 1, nodes: { hero_title: { x: 999 }, vp_main: { camera3d: { phi: Number.NaN } } }, waypoints: {} }),
      (err) => err?.statusCode === 400,
    );
    assert.equal(label.x, origX, 'server.js applyLayoutSidecar must not mutate before camera3d phi: NaN check');

    // Shared trimmed meta.fremion.nodeId across two Viewport3D nodes uses strictest nearClip atomically across all 3
    const shStage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const shTl = new Timeline({ fps: 60, duration: 2 });
    const shLbl = new TextNode({ id: 'aaa_first', text: 'First', x: 10, y: 20 });
    const shVp1 = new Viewport3D({ id: 'vp_1', meta: { fremion: { nodeId: 'shared_vp' } }, width: 400, height: 300, camera3d: new Camera3D({ nearClip: 0.2, distance: 5 }) });
    const shVp2 = new Viewport3D({ id: 'vp_2', meta: { fremion: { nodeId: 'shared_vp' } }, width: 400, height: 300, camera3d: new Camera3D({ nearClip: 0.8, distance: 5 }) });
    shStage.add(shLbl);
    shStage.add(shVp1);
    shStage.add(shVp2);
    shTl.registerRoot(shStage.root);
    shTl.bake();
    const sharedBadLayout = { version: 1, nodes: { aaa_first: { x: 999 }, shared_vp: { camera3d: { distance: 0.5 } } }, waypoints: {} };
    assert.throws(() => validateLayoutServer(sharedBadLayout, { stage: shStage }), (err) => err?.statusCode === 400);
    assert.throws(() => applyLayoutServer(shStage, shTl, sharedBadLayout), (err) => err?.statusCode === 400);
    assert.equal(shLbl.x, 10);
    assert.equal(shVp1.camera3d.distance, 5);
    assert.throws(() => validateLayoutPatchForStage(sharedBadLayout, shStage), RangeError);
    assert.throws(() => applyLayoutPatchToStage(shStage, shTl, sharedBadLayout), RangeError);
    assert.equal(shLbl.x, 10);
    assert.equal(shVp1.camera3d.distance, 5);
    assert.throws(() => applySidecarsVisualAuditor(shStage, shTl, { layout: sharedBadLayout }), RangeError);
    assert.equal(shLbl.x, 10);
    assert.equal(shVp1.camera3d.distance, 5);

    // Valid camera3d override attaches SIDECAR_CAMERA3D_UPDATER_ID with priority === -1e9
    applyLayoutPatchToStage(stage, tl, {
      version: 1,
      nodes: { vp_main: { camera3d: { distance: 9.5, phi: 0.8 } } },
      waypoints: {},
    });
    assert.equal(vp.camera3d.distance, 9.5);
    assert.equal(vp.camera3d.phi, 0.8);
    assert.equal(typeof SIDECAR_CAMERA3D_UPDATER_ID, 'string');
    const sidecarUpdater = vp._updaters.find((u) => u.id === SIDECAR_CAMERA3D_UPDATER_ID);
    assert.ok(sidecarUpdater, `Expected vp._updaters to hold "${SIDECAR_CAMERA3D_UPDATER_ID}"`);
    assert.equal(sidecarUpdater.priority, -1e9);
  });

  it('skipDynamic skips pass-1 dynamic hooks and deferNearClip forwards cleanly in headless-renderer', () => {
    const { stage, tl, label } = makeRichStageAndTimeline();
    let graphCalls = 0;
    let compCalls = 0;
    const motionDoc = makeMotionSidecar('actor_1');
    const camDoc = makeTrackingCameraSidecar('hero_title', 0.25);

    const pass1 = applySidecarsHeadless(stage, tl, {
      timings: makeTimingsSidecar(),
      layout: makeLayoutSidecar(),
      workspace: makeWorkspaceSidecar(),
      designSystem: makeDesignSystemSidecar(),
      content: makeContentSidecar(),
      motion: motionDoc,
      camera: camDoc,
      graph: { id: 'g_skip' },
      compositor: { id: 'c_skip' },
      applyGraph: () => {
        graphCalls += 1;
        return { ok: true };
      },
      applyCompositor: () => {
        compCalls += 1;
        return { ok: true };
      },
      skipDynamic: true,
    });
    assert.equal(graphCalls, 0, 'skipDynamic pass 1 must NOT invoke applyGraph');
    assert.equal(compCalls, 0, 'skipDynamic pass 1 must NOT invoke applyCompositor');
    assert.equal(pass1.motion, null);
    assert.equal(pass1.graph, null);
    assert.equal(pass1.camera, null);
    assert.equal(pass1.compositor, null);
    assert.deepEqual(pass1.order, ['timings', 'content', 'designSystem', 'layout', 'workspace']);
    assert.equal(label.x, 120);

    // deferNearClip forwarding on headless-renderer.js:applySidecarsToScene
    const deferLayout = { version: 1, nodes: { vp_main: { camera3d: { distance: 0.1 } } }, waypoints: {} };
    assert.throws(
      () => applySidecarsHeadless(null, null, { layout: deferLayout }),
      /nearClip/i,
    );
    assert.doesNotThrow(
      () => applySidecarsHeadless(null, null, { layout: deferLayout, deferNearClip: true }),
    );
    assert.doesNotThrow(
      () => applyAllSidecarsToScene(null, null, { layout: deferLayout, deferNearClip: true }),
    );
    assert.throws(
      () => applyAllSidecarsToScene(null, null, { layout: deferLayout, deferNearClip: true }, { deferNearClip: false }),
      /nearClip/i,
    );
  });

  it('headless-renderer applySidecarsToScene matches sidecar-pipeline across all 7 shipped sidecars plus graph/compositor hooks', () => {
    const a = makeRichStageAndTimeline();
    const b = makeRichStageAndTimeline();

    const motionDoc = makeMotionSidecar('actor_1');
    motionDoc.characters[0].layers = [{
      id: 'layer_parity',
      name: 'Parity',
      enabled: true,
      mode: 'override',
      boneGroup: 'all',
      weight: 1,
      keyframes: [{ id: 'kf0', frame: 0, easing: 'linear', pose: { torsoTilt: 0.35 } }],
    }];

    const bundle = {
      timings: makeTimingsSidecar(),
      content: makeContentSidecar(),
      designSystem: makeDesignSystemSidecar(),
      layout: makeLayoutSidecar(),
      workspace: makeWorkspaceSidecar(),
      motion: motionDoc,
      camera: makeTrackingCameraSidecar('hero_title', 0.25),
      graph: { id: 'g_parity' },
      compositor: { id: 'c_parity' },
      applyGraph: (_st, doc, fr) => ({ ok: 'g', id: doc.id, fr }),
      applyCompositor: (_st, doc, fr) => ({ ok: 'c', id: doc.id, fr }),
      frame: 12,
    };

    const resHeadless = applySidecarsHeadless(a.stage, a.tl, bundle);
    const resPipeline = applyAllSidecarsToScene(b.stage, b.tl, bundle, { strictTopLevel: true });

    const expectedKeys = ['layout', 'timings', 'content', 'workspace', 'designSystem', 'camera', 'motion', 'graph', 'compositor', 'order'];
    for (const key of expectedKeys) {
      assert.ok(Object.hasOwn(resHeadless, key), `Missing return key "${key}" on headless applySidecarsToScene`);
    }
    assert.deepEqual(resHeadless.order, SIDECAR_EVAL_ORDER);
    assert.deepEqual(resHeadless.order, resPipeline.order);
    assert.deepEqual(resHeadless.graph, resPipeline.graph);
    assert.deepEqual(resHeadless.compositor, resPipeline.compositor);
    assert.equal(a.label.x, b.label.x);
    assert.equal(a.label.y, b.label.y);
    assert.equal(a.stage.camera.x, b.stage.camera.x);
    assert.equal(a.stage.camera.y, b.stage.camera.y);
    assert.equal(a.rig.pose.torsoTilt, 0.35, 'Expected motion layer to mutate rig.pose.torsoTilt');
    assert.equal(a.rig.pose.torsoTilt, b.rig.pose.torsoTilt);
  });

  it('runVisualAudit rejects sidecar path strings for inline scene objects without scenePath', async () => {
    const inlineScene = { id: 'inline-qa', width: 1920, height: 1080, fps: 60, durationInFrames: 60, setup() {} };
    for (const key of [
      'layout',
      'layoutPath',
      'timings',
      'timingsPath',
      'content',
      'contentPath',
      'workspace',
      'workspacePath',
      'designSystem',
      'designSystemPath',
      'camera',
      'cameraPath',
      'motion',
      'motionPath',
    ]) {
      // Throws synchronously during option validation before launching Chrome
      await assert.rejects(
        () => runInlineVisualAudit(inlineScene, { [key]: `scene.${key}.json` }),
        (err) => err instanceof TypeError
          && /require[s]? a scenePath/i.test(err.message)
          && /plain object or false/i.test(err.message),
        `Expected clear scenePath TypeError for inline "${key}" path string`,
      );
    }
  });

  it('visual-auditor applySidecarsToScene keeps synchronous timings + layout and throws loudly on unsupported W11/W12/W13 sidecars', () => {
    const { stage, tl, label, vp } = makeRichStageAndTimeline();

    // Null/undefined unsupported keys are ignored cleanly
    const okRes = applySidecarsVisualAuditor(stage, tl, {
      timings: makeTimingsSidecar(),
      layout: { version: 1, nodes: { hero_title: { x: 88, y: 44 }, vp_main: { camera3d: { distance: 10 } } }, waypoints: {} },
      content: null,
      designSystem: undefined,
      workspace: null,
      motion: undefined,
      camera: null,
      graph: undefined,
      compositor: null,
    });
    assert.equal(label.x, 88);
    assert.equal(label.y, 44);
    assert.equal(vp.camera3d.distance, 10);
    assert.ok(okRes.layout);
    assert.ok(okRes.timings);

    const unsupportedPairs = [
      ['content', makeContentSidecar()],
      ['contentSidecar', makeContentSidecar()],
      ['designSystem', makeDesignSystemSidecar()],
      ['designSystemSidecar', makeDesignSystemSidecar()],
      ['workspace', makeWorkspaceSidecar()],
      ['workspaceSidecar', makeWorkspaceSidecar()],
      ['motion', makeMotionSidecar('actor_1')],
      ['motionSidecar', makeMotionSidecar('actor_1')],
      ['camera', makeTrackingCameraSidecar('hero_title')],
      ['cameraSidecar', makeTrackingCameraSidecar('hero_title')],
      ['graph', { schema: 'fremion.graph/v1' }],
      ['graphSidecar', { schema: 'fremion.graph/v1' }],
      ['compositor', { schema: 'fremion.compositor/v1' }],
      ['compositorSidecar', { schema: 'fremion.compositor/v1' }],
    ];
    for (const [key, val] of unsupportedPairs) {
      assert.throws(
        () => applySidecarsVisualAuditor(stage, tl, { [key]: val }),
        (err) => err instanceof Error
          && /headless-renderer\.js/.test(err.message)
          && /sidecar-pipeline\.js/.test(err.message),
        `Expected loud redirect error for "${key}"`,
      );
    }
  });

  it('enforces static forwarding & zero studio/render static-import invariants across renderer, server, auditor, and CLI', async () => {
    const [hrSrc, srvSrc, vaSrc, cliSrc] = await Promise.all([
      fs.readFile(path.join(REPO_ROOT, 'src', 'render', 'headless-renderer.js'), 'utf8'),
      fs.readFile(path.join(REPO_ROOT, 'src', 'studio', 'server.js'), 'utf8'),
      fs.readFile(path.join(REPO_ROOT, 'src', 'qa', 'visual-auditor.js'), 'utf8'),
      fs.readFile(path.join(REPO_ROOT, 'bin', 'fremion.js'), 'utf8'),
    ]);

    // 1. Zero static studio/render imports in src/qa/visual-auditor.js
    const vaSpecs = extractStaticModuleSpecifiers(vaSrc);
    for (const spec of vaSpecs) {
      assert.equal(
        /(?:^|\/)(?:studio|render)(?:\/|$)/.test(spec),
        false,
        `src/qa/visual-auditor.js must NOT statically import "${spec}"`,
      );
    }

    // 2. Dynamic sidecar-pipeline.js usage & zero stale inline applyActiveLayoutPatch
    assert.match(vaSrc, /import\('\/src\/studio\/w12\/sidecars\/sidecar-pipeline\.js'\)/);
    assert.equal(vaSrc.includes('applyActiveLayoutPatch'), false, 'Stale applyActiveLayoutPatch duplicate must be removed');
    assert.match(hrSrc, /import\('\/src\/studio\/w12\/sidecars\/sidecar-pipeline\.js'\)/);
    assert.equal(hrSrc.includes('motionMod.applyMotionSidecar'), false, 'Inline motionMod duplicate must be removed from headless-renderer.js');
    assert.equal(hrSrc.includes('cameraMod.applyCameraSidecarWithSampling'), false, 'Inline cameraMod duplicate must be removed from headless-renderer.js');

    // 3. Forwarding checks: mixSceneAudioToWav, server mixSceneSegmentPcm, renderSceneToMp4 [single + chunked], captureSceneFrames, runVisualAudit, bin/fremion.js
    const mixStart = hrSrc.indexOf('async function mixSceneAudioToWav(');
    const mixBlock = hrSrc.slice(mixStart, mixStart + 1150);
    for (const k of ['workspace', 'designSystem', 'camera', 'motion', 'contentSvgXmlBySrc', 'skipDynamic: true']) {
      assert.ok(mixBlock.includes(k), `mixSceneAudioToWav must forward "${k}"`);
    }

    const mp4Start = hrSrc.indexOf('await mixSceneAudioToWav(');
    const mp4Block = hrSrc.slice(mp4Start, mp4Start + 600);
    for (const k of ['workspace: sidecars.workspace', 'designSystem: sidecars.designSystem', 'camera: sidecars.camera', 'motion: sidecars.motion']) {
      assert.ok(mp4Block.includes(k), `renderSceneToMp4 must forward "${k}" to mixSceneAudioToWav`);
    }

    const harnessKeys = [
      'layoutSidecar: sidecars.layout',
      'timingsSidecar: sidecars.timings',
      'contentSidecar: sidecars.content',
      'workspaceSidecar: sidecars.workspace',
      'designSystemSidecar: sidecars.designSystem',
      'cameraSidecar: sidecars.camera',
      'motionSidecar: sidecars.motion',
      'contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc',
    ];
    const capStart = hrSrc.indexOf('export async function captureSceneFrames(');
    const capEnd = hrSrc.indexOf('export async function ' + 'renderScene' + 'Thumbnail(', capStart);
    const capBlock = hrSrc.slice(capStart, capEnd);
    for (const k of harnessKeys) {
      assert.ok(capBlock.includes(k), `captureSceneFrames must forward "${k}"`);
    }

    const renderMp4Start = hrSrc.indexOf('export async function ' + 'renderScene' + 'ToMp4(');
    const singleHarnessStart = hrSrc.indexOf('withSceneCdpHarness(', renderMp4Start);
    const chunkHarnessStart = hrSrc.indexOf('withSceneCdpHarness(', singleHarnessStart + 20);
    const singleBlock = hrSrc.slice(singleHarnessStart, singleHarnessStart + 650);
    const chunkBlock = hrSrc.slice(chunkHarnessStart, chunkHarnessStart + 650);
    for (const k of harnessKeys) {
      assert.ok(singleBlock.includes(k), `single-session renderSceneToMp4 must forward "${k}"`);
      assert.ok(chunkBlock.includes(k), `chunked renderSceneToMp4 must forward "${k}"`);
    }

    assert.match(srvSrc, /import\s*\{\s*evaluateSidecarsAtFrame\s*\}\s*from\s*'\.\/w12\/sidecars\/sidecar-pipeline\.js'/);
    const srvMixStart = srvSrc.indexOf('const mixSceneSegmentPcm =');
    const srvMixBlock = srvSrc.slice(srvMixStart, srvMixStart + 1000);
    for (const k of ['skipDynamic: true', 'sidecars.motion || sidecars.camera || sidecars.graph || sidecars.compositor', 'evaluateSidecarsAtFrame(']) {
      assert.ok(srvMixBlock.includes(k), `server.js mixSceneSegmentPcm must wire "${k}"`);
    }

    const vaRunStart = vaSrc.indexOf('export async function ' + 'runVisualAudit' + '(');
    const vaRunEnd = vaSrc.indexOf('\nconst ALLOWED_CAMERA3D_SIDECAR_KEYS', vaRunStart);
    assert.ok(vaRunEnd > vaRunStart, 'Expected bounded end marker for runVisualAudit');
    const vaRunBlock = vaSrc.slice(vaRunStart, vaRunEnd);
    for (const k of ['workspaceSidecar', 'designSystemSidecar', 'cameraSidecar', 'motionSidecar', 'contentSvgXmlBySrc', 'evaluateFrameWithSidecars']) {
      assert.ok(vaRunBlock.includes(k), `runVisualAudit must wire "${k}"`);
    }

    const cliResolveStart = cliSrc.indexOf('const sidecars = await resolveSceneSidecars(');
    const cliResolveBlock = cliSrc.slice(cliResolveStart, cliResolveStart + 220);
    assert.ok(cliResolveBlock.includes('deferNearClip: true'), 'bin/fremion.js cmdAudit must pass deferNearClip: true to resolveSceneSidecars');

    const cliNonFullStart = cliSrc.indexOf('if (!parsed.options.full)');
    const cliNonFullBlock = cliSrc.slice(cliNonFullStart, cliNonFullStart + 500);
    for (const k of ['workspaceSidecar: sidecars.workspace', 'designSystemSidecar: sidecars.designSystem', 'cameraSidecar: sidecars.camera', 'motionSidecar: sidecars.motion', 'contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc']) {
      assert.ok(cliNonFullBlock.includes(k), `bin/fremion.js non-full audit must forward "${k}"`);
    }

    const cliAuditStart = cliSrc.indexOf('applySidecarsToScene(compCtx.stage, compCtx.timeline,');
    const cliAuditBlock = cliSrc.slice(cliAuditStart, cliAuditStart + 1300);
    for (const k of [
      'workspace: sidecars.workspace',
      'designSystem: sidecars.designSystem',
      'camera: sidecars.camera',
      'motion: sidecars.motion',
      'graph: sidecars.graph',
      'compositor: sidecars.compositor',
      'skipDynamic: true',
      'sidecars.motion || sidecars.camera || sidecars.graph || sidecars.compositor',
      'evaluateSidecarsAtFrame(',
      'workspaceSidecar: sidecars.workspace',
      'designSystemSidecar: sidecars.designSystem',
      'cameraSidecar: sidecars.camera',
      'motionSidecar: sidecars.motion',
    ]) {
      assert.ok(cliAuditBlock.includes(k), `bin/fremion.js runFullAudit must forward "${k}"`);
    }

    const fullReportStart = cliSrc.indexOf('const fullReport = {');
    const fullReportBlock = cliSrc.slice(fullReportStart, fullReportStart + 500);
    for (const k of [
      'layoutApplied',
      'timingsApplied',
      'contentApplied',
      'workspaceApplied',
      'designSystemApplied',
      'cameraApplied',
      'motionApplied',
    ]) {
      assert.ok(fullReportBlock.includes(k), `bin/fremion.js fullReport.sidecars must include "${k}"`);
    }
  });

  it('syncs WAVE13_VISION.md §4.2 with shipped camera-sidecar.js, has zero broken relative doc links, and zero Wave 13 ADR-064..066 collisions', async () => {
    const visionSrc = await fs.readFile(path.join(REPO_ROOT, 'docs', 'WAVE13_VISION.md'), 'utf8');
    const sec42Start = visionSrc.indexOf('### 4.2');
    const sec42End = visionSrc.indexOf('## 5.', sec42Start);
    const sec42 = visionSrc.slice(sec42Start, sec42End);

    for (const key of [
      'perspective3d',
      'orthographic3d',
      'framing',
      'focalMm',
      'aspectRatio',
      'safeZones',
      'camera3d',
      'controlMode',
      'pos3d',
      'target3d',
      'up3d',
      'fovDeg',
      'near',
      'far',
      'azimuthDeg',
      'elevationDeg',
      'distance',
    ]) {
      assert.ok(sec42.includes(key), `docs/WAVE13_VISION.md §4.2 missing shipped camera-sidecar key "${key}"`);
    }

    // Validate all relative markdown links across touched W13-M1 docs
    const docRelPaths = [
      'docs/WAVE13_DEEP_RESEARCH.md',
      'docs/adr/067-wave13-alan-becker-vfx-architecture.md',
      'docs/adr/README.md',
      'docs/WAVE13_VISION.md',
      'docs/ROADMAP.md',
    ];
    const mdLinkRe = /\[[^\]]+\]\(([^)#]+)(?:#[^)]*)?\)/g;

    for (const relDoc of docRelPaths) {
      const absDoc = path.join(REPO_ROOT, relDoc);
      const text = await fs.readFile(absDoc, 'utf8');
      let m;
      while ((m = mdLinkRe.exec(text)) !== null) {
        const href = m[1].trim();
        if (!href || /^(?:https?:|mailto:|data:)/i.test(href)) continue;
        const target = path.resolve(path.dirname(absDoc), href);
        await assert.doesNotReject(
          () => fs.access(target),
          `Broken relative link "${href}" in ${relDoc} -> ${target}`,
        );
      }
    }

    // Check zero leftover ADR-064..066 Wave 13 collisions across all 5 Wave 13 docs
    const drSrc = await fs.readFile(path.join(REPO_ROOT, 'docs', 'WAVE13_DEEP_RESEARCH.md'), 'utf8');
    const adr67Src = await fs.readFile(path.join(REPO_ROOT, 'docs', 'adr', '067-wave13-alan-becker-vfx-architecture.md'), 'utf8');
    const adrReadmeSrc = await fs.readFile(path.join(REPO_ROOT, 'docs', 'adr', 'README.md'), 'utf8');
    const roadmapSrc = await fs.readFile(path.join(REPO_ROOT, 'docs', 'ROADMAP.md'), 'utf8');
    for (const [name, src] of [
      ['docs/WAVE13_DEEP_RESEARCH.md', drSrc],
      ['docs/adr/067-wave13-alan-becker-vfx-architecture.md', adr67Src],
      ['docs/adr/README.md', adrReadmeSrc],
      ['docs/WAVE13_VISION.md', visionSrc],
      ['docs/ROADMAP.md', roadmapSrc],
    ]) {
      assert.equal(/06[456]-wave13/i.test(src), false, `Leftover Wave 13 ADR 064..066 filename in ${name}`);
      assert.equal(/W13-M[1-9]\d?\s*[^|\n]{0,40}ADR-06[456]\b/.test(src), false, `Leftover W13 milestone mapped to ADR-064..066 in ${name}`);
      assert.equal(/Pillar\s+\d[^(\n]*\([^)\n]*ADR-06[456]\b/.test(src), false, `Leftover Wave 13 Pillar mapped to ADR-064..066 in ${name}`);
    }
    assert.ok(drSrc.includes('ADR-067') && drSrc.includes('ADR-076'), 'WAVE13_DEEP_RESEARCH.md must reference ADR-067..ADR-076');
    assert.ok(drSrc.includes('v1.12.1'), 'WAVE13_DEEP_RESEARCH.md must reference v1.12.1 baseline');
    assert.equal(stripJsComments('const url = "http://example.com"; // trailing\n/* block */ const x = 1;'), 'const url = "http://example.com"; \n const x = 1;');
  });
});

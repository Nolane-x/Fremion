import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, afterEach } from 'node:test';

import { Stage } from '../src/core/stage.js';
import { Camera } from '../src/core/camera.js';
import { Timeline } from '../src/core/timeline.js';
import { VectorPath } from '../src/primitives/vector-path.js';
import { Camera3D, Viewport3D } from '../src/primitives/camera-3d.js';
import {
  CAMERA_SCHEMA,
  CAMERA_PRESETS,
  createDefaultCameraSidecar,
  createDefaultCameraEntry,
  validateCameraSidecar,
  evalCubicBezier2D,
  evaluateCameraPathAtFrame,
  sampleCameraPathPolyline,
  buildCameraPresetKeyframes,
  evaluateTargetTracking,
  resolveActiveCameraAtFrame,
  evaluateCameraSidecarAtFrame,
  applyCameraSidecar,
  applyCameraSidecarWithSampling,
  restoreStageCameraBase,
  restoreStageCameraBaseIfActive,
  focalMmToHorizontalFovDeg,
  collectStageCamera3dNodes,
  mergeCameraPatch,
} from '../src/studio/w12/sidecars/camera-sidecar.js';
import { CameraSidecarStore, resolveCameraSidecarPath } from '../src/studio/w12/camera-sidecar-store.js';
import { createCameraRoutes } from '../src/studio/w12/camera-routes.js';
import { resolveSceneSidecars, applySidecarsToScene, computeSceneCacheKey } from '../src/render/headless-renderer.js';
import { resolveSidecarPath } from '../src/studio/server.js';

const tempRoots = [];

async function makeTempDir(prefix = 'fremion-w12m6-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
  }
});

describe('W12-M6: Camera Sidecar Schema & Validation (fremion.camera/v1)', () => {
  it('validates clean default document and rejects unknown keys & prototype pollution recursively', () => {
    const def = createDefaultCameraSidecar(0);
    assert.equal(def.schema, CAMERA_SCHEMA);
    assert.equal(def.enabled, false);
    assert.equal(def.cameras.length, 1);
    assert.equal(def.activeCameraId, 'cam_main');

    const roundTrip = validateCameraSidecar(def);
    assert.deepEqual(roundTrip, def);

    // Unknown top-level key
    assert.throws(() => validateCameraSidecar({ ...def, extraKey: 1 }), /Unknown key/i);
    // Unknown nested key
    const badCam = structuredClone(def);
    badCam.cameras[0].transform.skew = 0.5;
    assert.throws(() => validateCameraSidecar(badCam), /Unknown key/i);

    // Wrong schema
    assert.throws(() => validateCameraSidecar({ ...def, schema: 'fremion.camera/v99' }), /Unsupported camera sidecar schema/i);

    // Prototype pollution (__proto__ via JSON.parse, constructor, prototype)
    const protoTop = JSON.parse('{"schema":"fremion.camera/v1","__proto__":{"polluted":true}}');
    assert.throws(() => validateCameraSidecar(protoTop), /Forbidden prototype key/i);
    const protoNested = JSON.parse('{"schema":"fremion.camera/v1","cameras":[{"id":"c1","transform":{"constructor":{"x":1}}}]}');
    assert.throws(() => validateCameraSidecar(protoNested), /Forbidden prototype key/i);
    const protoDeep = JSON.parse('{"schema":"fremion.camera/v1","cameras":[{"id":"c1","keyframes":[{"id":"k1","frame":0,"inHandle":{"prototype":{}}}]}]}');
    assert.throws(() => validateCameraSidecar(protoDeep), /Forbidden prototype key/i);
  });

  it('throws loudly on unknown easing names and invalid numeric bounds', () => {
    const doc = createDefaultCameraSidecar(0);
    doc.cameras[0].keyframes = [
      { id: 'kf_1', frame: 0, x: 0, y: 0, zoom: 1, rotation: 0, easing: 'notARealEasing', pathMode: 'linear' },
    ];
    assert.throws(() => validateCameraSidecar(doc), /Unknown easing/i);

    const badZoom = createDefaultCameraSidecar(0);
    badZoom.cameras[0].transform.zoom = 0;
    assert.throws(() => validateCameraSidecar(badZoom), /between/i);

    const badFocal = createDefaultCameraSidecar(0);
    badFocal.cameras[0].framing.focalMm = 999;
    assert.throws(() => validateCameraSidecar(badFocal), /between/i);

    const badShotRange = createDefaultCameraSidecar(0);
    badShotRange.shots = [{ id: 's1', name: 'Bad', cameraId: 'cam_main', startFrame: 60, endFrame: 30, transition: 'cut' }];
    assert.throws(() => validateCameraSidecar(badShotRange), /endFrame/i);

    const badShotRef = createDefaultCameraSidecar(0);
    badShotRef.shots = [{ id: 's1', name: 'Bad', cameraId: 'cam_missing', startFrame: 0, endFrame: 30, transition: 'cut' }];
    assert.throws(() => validateCameraSidecar(badShotRef), /does not reference/i);

    const bad3dRange = createDefaultCameraSidecar(0);
    bad3dRange.cameras[0].camera3d.near = 10;
    bad3dRange.cameras[0].camera3d.far = 5;
    assert.throws(() => validateCameraSidecar(bad3dRange), /between|far/i);
  });
});

describe('W12-M6: Deterministic Bézier Path, Presets, Tracking & Multi-Shot Cuts', () => {
  it('evaluates cubic Bézier curves identically on forward & backward seeking', () => {
    const cam = createDefaultCameraEntry('cam_bezier', 'Bezier');
    cam.keyframes = [
      { id: 'k1', frame: 0, x: -200, y: 0, zoom: 1, rotation: 0, easing: 'linear', pathMode: 'bezier', inHandle: { dx: 0, dy: 0 }, outHandle: { dx: 50, dy: -200 }, hold: false },
      { id: 'k2', frame: 100, x: 200, y: 0, zoom: 4, rotation: Math.PI * 0.25, easing: 'linear', pathMode: 'bezier', inHandle: { dx: -50, dy: -200 }, outHandle: { dx: 0, dy: 0 }, hold: false },
    ];

    const forward = [];
    for (let f = 0; f <= 100; f += 5) forward.push(evaluateCameraPathAtFrame(cam, f));
    const backward = [];
    for (let f = 100; f >= 0; f -= 5) backward.push(evaluateCameraPathAtFrame(cam, f));
    backward.reverse();

    assert.deepEqual(forward, backward);
    // Midpoint at t=0.5 curves strongly upward (negative y)
    const mid = evaluateCameraPathAtFrame(cam, 50);
    assert.ok(mid.y < -100, `Expected curved upward midpoint y < -100, got ${mid.y}`);
    // Log-zoom midpoint between 1 and 4 is 2
    assert.ok(Math.abs(mid.zoom - 2) < 1e-6, `Expected log-interpolated zoom=2, got ${mid.zoom}`);

    const directPt = evalCubicBezier2D({ x: -200, y: 0 }, { x: -150, y: -200 }, { x: 150, y: -200 }, { x: 200, y: 0 }, 0.5);
    assert.equal(mid.x, directPt.x);
    assert.equal(mid.y, directPt.y);

    const polyline = sampleCameraPathPolyline(cam, 16);
    assert.equal(polyline.length, 17);
    assert.equal(polyline[0].keyframeId, 'k1');
    assert.equal(polyline[polyline.length - 1].keyframeId, 'k2');
  });

  it('honors hold keyframes cleanly', () => {
    const cam = createDefaultCameraEntry('cam_hold', 'Hold');
    cam.keyframes = [
      { id: 'k1', frame: 0, x: 10, y: 20, zoom: 1.5, rotation: 0.1, easing: 'linear', pathMode: 'linear', inHandle: { dx: 0, dy: 0 }, outHandle: { dx: 0, dy: 0 }, hold: true },
      { id: 'k2', frame: 60, x: 300, y: -150, zoom: 2.5, rotation: 0.8, easing: 'linear', pathMode: 'linear', inHandle: { dx: 0, dy: 0 }, outHandle: { dx: 0, dy: 0 }, hold: false },
    ];
    assert.deepEqual(evaluateCameraPathAtFrame(cam, 30), { x: 10, y: 20, zoom: 1.5, rotation: 0.1 });
    assert.deepEqual(evaluateCameraPathAtFrame(cam, 59), { x: 10, y: 20, zoom: 1.5, rotation: 0.1 });
    assert.deepEqual(evaluateCameraPathAtFrame(cam, 60), { x: 300, y: -150, zoom: 2.5, rotation: 0.8 });
  });

  it('generates all 6 built-in camera presets and throws on unknown preset', () => {
    assert.equal(CAMERA_PRESETS.length, 6);
    const expectedIds = ['editorial-push', 'reveal-pan', 'equation-zoom', 'overview-pullback', 'dolly-track', 'orbit-3d-preview'];
    assert.deepEqual(CAMERA_PRESETS.map((p) => p.id), expectedIds);

    for (const preset of CAMERA_PRESETS) {
      const built = buildCameraPresetKeyframes(preset.id, { startFrame: 30, endFrame: 150, anchorX: 100, anchorY: -40, baseZoom: 1.2 });
      assert.ok(Array.isArray(built.keyframes) && built.keyframes.length >= 2);
      assert.equal(built.keyframes[0].frame, 30);
      assert.equal(built.keyframes[built.keyframes.length - 1].frame, 150);
      if (preset.id === 'orbit-3d-preview') {
        assert.equal(built.projection, 'perspective3d');
        assert.ok(built.camera3d);
      }
    }
    assert.throws(() => buildCameraPresetKeyframes('unknown-preset'), /Unknown camera preset/i);
  });

  it('evaluates deterministic target tracking (lock, follow, lookAt) identically regardless of seek order', () => {
    const samplePos = (nodeId, f) => (nodeId === 'hero' ? { x: f * 10, y: f * 4 } : null);
    const base = { x: 0, y: 0, zoom: 1, rotation: 0 };

    const lockRes = evaluateTargetTracking(null, { enabled: true, targetNodeId: 'hero', mode: 'lock', offsetX: 50, offsetY: -20, damping: 0.5, pivotX: 0, pivotY: 0 }, base, 20, { sampleTargetPosAtFrame: samplePos });
    assert.equal(lockRes.x, 250);
    assert.equal(lockRes.y, 60);
    assert.equal(lockRes.tracked, true);

    const followA = evaluateTargetTracking(null, { enabled: true, targetNodeId: 'hero', mode: 'follow', offsetX: 0, offsetY: 0, damping: 0.5, pivotX: 0, pivotY: 0 }, base, 40, { sampleTargetPosAtFrame: samplePos });
    // Seek elsewhere then back
    evaluateTargetTracking(null, { enabled: true, targetNodeId: 'hero', mode: 'follow', offsetX: 0, offsetY: 0, damping: 0.5, pivotX: 0, pivotY: 0 }, base, 5, { sampleTargetPosAtFrame: samplePos });
    const followB = evaluateTargetTracking(null, { enabled: true, targetNodeId: 'hero', mode: 'follow', offsetX: 0, offsetY: 0, damping: 0.5, pivotX: 0, pivotY: 0 }, base, 40, { sampleTargetPosAtFrame: samplePos });
    assert.deepEqual(followA, followB);
    assert.ok(followA.x > 0 && followA.x < 400);

    const lookRes = evaluateTargetTracking(null, { enabled: true, targetNodeId: 'hero', mode: 'lookAt', offsetX: 0, offsetY: 0, damping: 0, pivotX: 0, pivotY: 0 }, base, 10, { sampleTargetPosAtFrame: samplePos });
    assert.ok(Math.abs(lookRes.rotation - Math.atan2(40, 100)) < 1e-6);
  });

  it('switches cameras across shot cuts and interpolates transitions deterministically', () => {
    const camA = createDefaultCameraEntry('cam_a', 'Wide');
    camA.transform = { x: -100, y: 0, zoom: 1, rotation: 0 };
    const camB = createDefaultCameraEntry('cam_b', 'Close');
    camB.transform = { x: 200, y: 50, zoom: 2, rotation: 0.2 };

    const doc = validateCameraSidecar({
      schema: CAMERA_SCHEMA,
      seq: 1,
      enabled: true,
      activeCameraId: 'cam_a',
      cameras: [camA, camB],
      shots: [
        { id: 'sh_1', name: 'Open', cameraId: 'cam_a', startFrame: 0, endFrame: 59, transition: 'cut', transitionFrames: 0 },
        { id: 'sh_2', name: 'Close', cameraId: 'cam_b', startFrame: 60, endFrame: 120, transition: 'ease', transitionFrames: 20, easing: 'linear' },
      ],
    });

    const at50 = resolveActiveCameraAtFrame(doc, 50);
    assert.equal(at50.primaryCamera.id, 'cam_a');
    assert.equal(at50.activeShot.id, 'sh_1');

    const at70 = evaluateCameraSidecarAtFrame(null, doc, 70); // halfway through 20-frame ease
    assert.equal(at70.cameraId, 'cam_b');
    assert.ok(Math.abs(at70.x - 50) < 1e-6);
    assert.ok(Math.abs(at70.y - 25) < 1e-6);
    assert.ok(Math.abs(at70.zoom - Math.SQRT2) < 1e-6);

    const at100 = evaluateCameraSidecarAtFrame(null, doc, 100);
    assert.equal(at100.x, 200);
    assert.equal(at100.y, 50);
    assert.equal(at100.zoom, 2);
  });
});

describe('W12-M6: Stage Base Snapshot/Restore & Wave 13 3D Camera Seam', () => {
  it('snapshots base camera state and restores cleanly on disable/reset without mutating authored camera', () => {
    const stage = new Stage({ camera: new Camera({ x: 42, y: -18, zoom: 1.35, rotation: 0.12 }) });
    stage.camera.captureInitialState();

    const doc = createDefaultCameraSidecar(1);
    doc.enabled = true;
    doc.cameras[0].transform = { x: 300, y: 120, zoom: 2.5, rotation: -0.4 };

    applyCameraSidecar(stage, doc, 0);
    assert.equal(stage.camera.x, 300);
    assert.equal(stage.camera.y, 120);
    assert.equal(stage.camera.zoom, 2.5);
    assert.equal(stage.camera.rotation, -0.4);

    // Disable restores base snapshot cleanly
    doc.enabled = false;
    applyCameraSidecar(stage, doc, 0);
    assert.equal(stage.camera.x, 42);
    assert.equal(stage.camera.y, -18);
    assert.equal(stage.camera.zoom, 1.35);
    assert.equal(stage.camera.rotation, 0.12);

    // Re-apply and explicit restore
    doc.enabled = true;
    applyCameraSidecar(stage, doc, 0);
    assert.equal(stage.camera.x, 300);
    assert.equal(restoreStageCameraBase(stage), true);
    assert.equal(stage.camera.x, 42);
  });

  it('applies Wave 13 3D camera seam to real Camera3D/Viewport3D and falls back safely on pure 2D scenes', () => {
    // 1. Pure 2D scene fallback (must NOT throw)
    const stage2d = new Stage();
    stage2d.add(VectorPath.rect(-100, -60, 200, 120, { id: 'box' }));
    const doc3d = createDefaultCameraSidecar(1);
    doc3d.enabled = true;
    doc3d.cameras[0].projection = 'perspective3d';
    doc3d.cameras[0].camera3d = {
      controlMode: 'orbit',
      pos3d: [9, -9, 5],
      target3d: [1, 2, 0],
      up3d: [0, 0, 1],
      fovDeg: 38,
      near: 0.3,
      far: 400,
      orbit: { azimuthDeg: 60, elevationDeg: 30, distance: 12 },
    };
    const res2d = applyCameraSidecar(stage2d, doc3d, 0);
    assert.equal(res2d.active, true);
    assert.equal(res2d.applied3dCount, 0);
    assert.equal(res2d.fallback2d, true);

    // 2. Real Viewport3D / Camera3D instance
    const stage3d = new Stage();
    const cam3d = new Camera3D({ phi: 1.1, theta: -0.5, distance: 7, projection: 'perspective', target: [0, 0, 0] });
    cam3d.captureInitialState();
    const vp = new Viewport3D({ id: 'vp3d', camera3d: cam3d, width: 640, height: 480 });
    vp.captureInitialState();
    stage3d.add(vp);
    assert.equal(collectStageCamera3dNodes(stage3d).length, 1);

    const origTheta = cam3d.theta;
    const origDist = cam3d.distance;
    const res3d = applyCameraSidecar(stage3d, doc3d, 0);
    assert.equal(res3d.applied3dCount, 1);
    assert.equal(res3d.fallback2d, false);
    assert.ok(Math.abs(cam3d.theta - (60 * Math.PI) / 180) < 1e-6);
    assert.ok(Math.abs(cam3d.phi - (60 * Math.PI) / 180) < 1e-6);
    assert.ok(Math.abs(cam3d.distance - 12) < 1e-6);
    assert.deepEqual(cam3d.target, [1, 2, 0]);
    // Per-frame sidecar overrides MUST NOT mutate authored _initialState / _initialCamera3d snapshots (#6)
    assert.deepEqual(cam3d._initialState.target, [0, 0, 0]);
    assert.deepEqual(vp._initialCamera3d.target, [0, 0, 0]);

    // Orthographic + position mode (lookAt)
    doc3d.cameras[0].projection = 'orthographic3d';
    doc3d.cameras[0].camera3d.controlMode = 'position';
    doc3d.cameras[0].camera3d.pos3d = [0, -10, 0];
    doc3d.cameras[0].camera3d.target3d = [0, 0, 0];
    applyCameraSidecar(stage3d, doc3d, 0);
    assert.equal(cam3d.projection, 'orthographic');
    assert.ok(Math.abs(cam3d.distance - 10) < 1e-6);

    // Disabling restores original Camera3D state cleanly
    doc3d.enabled = false;
    applyCameraSidecar(stage3d, doc3d, 0);
    assert.equal(cam3d.projection, 'perspective');
    assert.ok(Math.abs(cam3d.theta - origTheta) < 1e-6);
    assert.ok(Math.abs(cam3d.distance - origDist) < 1e-6);

    // Switching from a 3D camera shot to a 2D camera shot restores Camera3D cleanly (never stays stuck!)
    const multiProjDoc = validateCameraSidecar({
      schema: CAMERA_SCHEMA,
      seq: 1,
      enabled: true,
      activeCameraId: 'cam_3d',
      cameras: [
        {
          id: 'cam_3d',
          name: '3D Shot',
          projection: 'perspective3d',
          camera3d: { controlMode: 'orbit', orbit: { azimuthDeg: 60, elevationDeg: 30, distance: 12 } },
        },
        {
          id: 'cam_2d',
          name: '2D Shot',
          projection: '2d',
        },
      ],
      shots: [
        { id: 'sh_3d', name: '3D', cameraId: 'cam_3d', startFrame: 0, endFrame: 29, transition: 'cut' },
        { id: 'sh_2d', name: '2D', cameraId: 'cam_2d', startFrame: 30, endFrame: 60, transition: 'cut' },
      ],
    });
    applyCameraSidecar(stage3d, multiProjDoc, 10);
    assert.ok(Math.abs(cam3d.distance - 12) < 1e-6);
    applyCameraSidecar(stage3d, multiProjDoc, 40);
    assert.equal(cam3d.projection, 'perspective');
    assert.ok(Math.abs(cam3d.theta - origTheta) < 1e-6);
    assert.ok(Math.abs(cam3d.distance - origDist) < 1e-6);
  });

  it('rejects invalid types in mergeCameraPatch instead of silently coercing or ignoring', () => {
    const doc = createDefaultCameraSidecar(1);
    for (const badPatch of [
      { enabled: 'false' },
      { cameras: 'not-array' },
      { shots: {} },
      { camera: 'bad' },
      { camera: { keyframes: 'bad' } },
      { camera: { transform: null } },
      { camera: { framing: null } },
      { camera: { framing: { safeZones: 'bad' } } },
      { camera: { tracking: null } },
      { camera: { camera3d: null } },
      { camera: { camera3d: { orbit: null } } },
    ]) {
      assert.throws(() => mergeCameraPatch(doc, badPatch), (err) => err.statusCode === 400);
    }
  });
});

describe('W12-M6: CameraSidecarStore Containment, Symlink/Hardlink, If-Match & Auth Matrix', () => {
  it('persists CRUD operations atomically and enforces If-Match 409 conflict detection', async () => {
    const root = await makeTempDir();
    const sceneDir = path.join(root, 'scene-a');
    await fs.mkdir(sceneDir, { recursive: true });
    const scenePath = path.join(sceneDir, 'scene.js');
    await fs.writeFile(scenePath, 'export default { id: "t", setup() {} };\n', 'utf8');

    const store = new CameraSidecarStore({ workspaceRoot: root });
    const initial = await store.load(scenePath);
    assert.equal(initial.camera.seq, 0);

    const patched = await store.patch(scenePath, { enabled: true, camera: { transform: { x: 80, y: -40, zoom: 1.4, rotation: 0.05 } } }, { expectedSeq: 0 });
    assert.equal(patched.camera.seq, 1);
    assert.equal(patched.camera.cameras[0].transform.x, 80);

    await assert.rejects(
      () => store.patch(scenePath, { enabled: false }, { expectedSeq: 0 }),
      (err) => err.statusCode === 409 && err.currentSeq === 1,
    );

    const created = await store.createCamera(scenePath, { name: 'Detail Cam', duplicateFromId: 'cam_main' });
    assert.equal(created.camera.cameras.length, 2);
    const cam2Id = created.extra.createdCamera.id;

    const kfAdded = await store.addKeyframe(scenePath, { cameraId: cam2Id, frame: 30, x: 100, y: 20, pathMode: 'bezier', outHandle: { dx: 40, dy: -30 } });
    const kfId = kfAdded.extra.keyframe.id;
    const kfUpdated = await store.updateKeyframe(scenePath, kfId, { cameraId: cam2Id, x: 155, y: 35 });
    assert.equal(kfUpdated.extra.keyframe.x, 155);

    const shotAdded = await store.addShot(scenePath, { name: 'Intro Cut', cameraId: cam2Id, startFrame: 0, endFrame: 90, transition: 'dolly', transitionFrames: 18 });
    assert.equal(shotAdded.camera.shots.length, 1);

    const presetApplied = await store.applyPreset(scenePath, { cameraId: cam2Id, presetId: 'dolly-track', startFrame: 0, endFrame: 120 });
    assert.equal(presetApplied.camera.cameras.find((c) => c.id === cam2Id).keyframes.length, 3);

    await store.deleteCamera(scenePath, cam2Id);
    const reloaded = await store.load(scenePath);
    assert.equal(reloaded.camera.cameras.length, 1);
    assert.equal(reloaded.camera.shots.length, 0);

    // Cannot delete last remaining camera
    await assert.rejects(() => store.deleteCamera(scenePath, 'cam_main'), (err) => err.statusCode === 400);

    // Explicit wrong cameraId must return 404 (never silently mutate/delete another camera!)
    const c2 = await store.createCamera(scenePath, { id: 'cam_alt', name: 'Alt', setActive: false });
    assert.equal(c2.camera.cameras.length, 2);
    await store.addKeyframe(scenePath, { id: 'kf_shared', cameraId: 'cam_main', frame: 10, x: 25, y: 15 });
    await assert.rejects(
      () => store.updateKeyframe(scenePath, 'kf_shared', { cameraId: 'cam_alt', x: 999 }),
      (err) => err.statusCode === 404,
    );
    await assert.rejects(
      () => store.deleteKeyframe(scenePath, 'kf_shared', { cameraId: 'cam_alt' }),
      (err) => err.statusCode === 404,
    );
    const afterScoped = await store.load(scenePath);
    assert.equal(afterScoped.camera.cameras.find((c) => c.id === 'cam_main').keyframes.find((k) => k.id === 'kf_shared').x, 25);

    // Direct store mutators reject prototype pollution keys
    await assert.rejects(
      () => store.addKeyframe(scenePath, JSON.parse('{"cameraId":"cam_main","frame":20,"__proto__":{"polluted":true}}')),
      (err) => err.statusCode === 400,
    );
    await assert.rejects(
      () => store.createCamera(scenePath, JSON.parse('{"name":"Bad","constructor":{}}')),
      (err) => err.statusCode === 400,
    );
    await assert.rejects(
      () => store.addShot(scenePath, JSON.parse('{"name":"Bad","cameraId":"cam_main","__proto__":{}}')),
      (err) => err.statusCode === 400,
    );
  });

  it('rejects traversal, Windows reserved names, protected segments, symlinks & hardlinks', async () => {
    const root = await makeTempDir();
    const sceneDir = path.join(root, 'valid');
    await fs.mkdir(sceneDir, { recursive: true });
    const scenePath = path.join(sceneDir, 'scene.js');
    await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

    assert.throws(() => resolveCameraSidecarPath(`${root}/../escape/scene.js`, root), /traversal/i);
    assert.throws(() => resolveCameraSidecarPath('C:relative\\scene.js', root), /drive-relative/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(sceneDir, 'scene.js\0bad'), root), /Invalid/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(root, 'CON', 'scene.js'), root), /reserved/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(root, 'COM0', 'scene.js'), root), /reserved/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(root, 'LPT9', 'scene.js'), root), /reserved/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(root, 'CONIN$', 'scene.js'), root), /reserved/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(root, 'CLOCK$', 'scene.js'), root), /reserved/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(root, '.FREMION', 'scene.js'), root), /protected/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(sceneDir, 'fremion.project.json'), root), /protected/i);
    assert.throws(() => resolveCameraSidecarPath(path.join(sceneDir, 'bad.'), root), /trailing dot/i);
    for (const reserved of ['COM0.camera.json', 'LPT0.camera.json', 'CONIN$.camera.json', 'CONOUT$.camera.json', 'CLOCK$.camera.json']) {
      assert.throws(() => resolveSidecarPath(scenePath, 'camera', reserved), /reserved/i);
    }

    // Hardlink rejection
    const sidecarPath = path.join(sceneDir, 'scene.camera.json');
    const otherFile = path.join(sceneDir, 'other.json');
    await fs.writeFile(sidecarPath, JSON.stringify(createDefaultCameraSidecar(0)), 'utf8');
    await fs.link(sidecarPath, otherFile);
    assert.throws(() => resolveCameraSidecarPath(scenePath, root), /Hardlinks/i);
    await fs.unlink(otherFile);
    await fs.unlink(sidecarPath);

    // Symlink rejection (when OS permits creating symlinks)
    const targetFile = path.join(root, 'target.camera.json');
    await fs.writeFile(targetFile, JSON.stringify(createDefaultCameraSidecar(0)), 'utf8');
    let symlinkCreated = false;
    try {
      fsSync.symlinkSync(targetFile, sidecarPath, 'file');
      symlinkCreated = true;
    } catch {
      // Windows unprivileged environments may disallow symlink creation
    }
    if (symlinkCreated) {
      assert.throws(() => resolveCameraSidecarPath(scenePath, root), /Symlinks/i);
      await assert.rejects(() => resolveSceneSidecars(scenePath), /sym(?:bolic)?\s*link/i);
      await fs.unlink(sidecarPath);
    }
  });

  it('enforces strict auth matrix (agent token 403 on PUT/DELETE) and invalid If-Match 400', async () => {
    const root = await makeTempDir();
    const sceneDir = path.join(root, 'auth-scene');
    await fs.mkdir(sceneDir, { recursive: true });
    const scenePath = path.join(sceneDir, 'scene.js');
    await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

    const cameraStore = new CameraSidecarStore({ workspaceRoot: root });
    const sseEvents = [];
    const responses = [];
    const handler = createCameraRoutes({
      cameraStore,
      sendJson: (_res, status, payload) => responses.push({ status, payload }),
      readRequestBody: async (req) => req.bodyText || '',
      verifyCollabRead: () => ({ ok: true, actorType: 'agent' }),
      verifyCreatorMutation: (req) => ({ ok: true, actorType: req.role || 'human' }),
      verifyHumanMutation: (req) => (req.role === 'agent' ? { ok: false, status: 403, error: 'Human only' } : { ok: true, actorType: 'human' }),
      getActiveScenePath: () => scenePath,
      broadcastSse: (event, data) => sseEvents.push({ event, data }),
    });

    // GET succeeds
    await handler({ method: 'GET', headers: {} }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 200);
    assert.equal(responses.at(-1).payload.presets.length, 6);

    // Invalid If-Match header -> 400
    await handler({ method: 'PATCH', role: 'agent', headers: { 'if-match': 'not-a-number' }, bodyText: JSON.stringify({ enabled: true }) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 400);

    // Agent PATCH succeeds & emits SSE camera-updated
    await handler({ method: 'PATCH', role: 'agent', headers: { 'if-match': '0' }, bodyText: JSON.stringify({ enabled: true }) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 200);
    assert.equal(sseEvents.at(-1).event, 'camera-updated');

    // Agent PUT (full replace) -> 403
    await handler({ method: 'PUT', role: 'agent', headers: {}, bodyText: JSON.stringify(createDefaultCameraSidecar(1)) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);

    // Agent DELETE (reset) -> 403
    await handler({ method: 'DELETE', role: 'agent', headers: {} }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);

    // Agent POST create camera -> 201, Agent DELETE camera -> 403
    await handler({ method: 'POST', role: 'agent', headers: {}, bodyText: JSON.stringify({ name: 'B Cam' }) }, {}, '/api/camera/cameras');
    assert.equal(responses.at(-1).status, 201);
    const createdId = responses.at(-1).payload.createdCamera.id;
    await handler({ method: 'DELETE', role: 'agent', headers: {} }, {}, `/api/camera/cameras/${createdId}`);
    assert.equal(responses.at(-1).status, 403);

    // Human DELETE camera -> 200
    await handler({ method: 'DELETE', role: 'human', headers: {} }, {}, `/api/camera/cameras/${createdId}`);
    assert.equal(responses.at(-1).status, 200);

    // Human DELETE keyframe scoped by ?cameraId=...
    await handler({ method: 'POST', role: 'agent', headers: {}, bodyText: JSON.stringify({ id: 'kf_route_1', cameraId: 'cam_main', frame: 5, x: 10, y: 10 }) }, {}, '/api/camera/keyframes');
    assert.equal(responses.at(-1).status, 201);
    await handler({ method: 'DELETE', role: 'human', headers: {}, url: '/api/camera/keyframes/kf_route_1?cameraId=cam_missing' }, {}, '/api/camera/keyframes/kf_route_1');
    assert.equal(responses.at(-1).status, 404);
    await handler({ method: 'DELETE', role: 'human', headers: {}, url: '/api/camera/keyframes/kf_route_1?cameraId=cam_main' }, {}, '/api/camera/keyframes/kf_route_1');
    assert.equal(responses.at(-1).status, 200);

    // Human DELETE reset -> 200
    await handler({ method: 'DELETE', role: 'human', headers: {} }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 200);
    assert.equal(responses.at(-1).payload.camera.enabled, false);
  });
});

describe('W12-M6: Headless Renderer Sidecar Resolution & Cache Key Invalidation', () => {
  it('resolves camera sidecar via server.js & headless-renderer.js and invalidates cache key on change', async () => {
    const root = await makeTempDir();
    const sceneDir = path.join(root, 'cache-scene');
    await fs.mkdir(sceneDir, { recursive: true });
    const scenePath = path.join(sceneDir, 'scene.js');
    const source = `
      export default {
        id: 'w12m6-cache-test',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 120,
        setup() {},
        evaluate() {},
      };
    `;
    await fs.writeFile(scenePath, source, 'utf8');

    const resolvedServerPath = resolveSidecarPath(scenePath, 'camera');
    assert.ok(resolvedServerPath.endsWith('scene.camera.json'));

    const sceneDef = { scenePath, id: 'w12m6-cache-test', width: 1920, height: 1080, fps: 60, durationInFrames: 120, rawSource: source };
    const keyBase = await computeSceneCacheKey(sceneDef, {}, { crf: 20, preset: 'veryfast', imageFormat: 'jpeg', jpegQuality: 85, dedupStaticFrames: true });

    const doc1 = createDefaultCameraSidecar(1);
    doc1.enabled = true;
    doc1.cameras[0].transform.zoom = 1.5;
    await fs.writeFile(resolvedServerPath, JSON.stringify(doc1, null, 2), 'utf8');

    const keyCam1 = await computeSceneCacheKey(sceneDef, {}, { crf: 20, preset: 'veryfast', imageFormat: 'jpeg', jpegQuality: 85, dedupStaticFrames: true });
    assert.notEqual(keyBase, keyCam1, 'Adding .camera.json must invalidate render cache key');

    const doc2 = structuredClone(doc1);
    doc2.cameras[0].transform.zoom = 2.2;
    await fs.writeFile(resolvedServerPath, JSON.stringify(doc2, null, 2), 'utf8');
    const keyCam2 = await computeSceneCacheKey(sceneDef, {}, { crf: 20, preset: 'veryfast', imageFormat: 'jpeg', jpegQuality: 85, dedupStaticFrames: true });
    assert.notEqual(keyCam1, keyCam2, 'Modifying .camera.json must invalidate render cache key');

    // Verify applySidecarsToScene applies camera deterministically
    const stage = new Stage();
    const res = await resolveSceneSidecars(scenePath);
    assert.equal(res.cameraSource, 'auto');
    assert.ok(res.cameraSha256);
    const applied = applySidecarsToScene(stage, null, { camera: res.camera, frame: 0 });
    assert.ok(applied.camera);
    assert.equal(stage.camera.zoom, 2.2);
  });
});

describe('W12-M6 Hostile QA Remediation Regressions (#1–#20)', () => {
  it('#6 preserves authored _initialState across tween + sidecar enable/disable/seek f0', () => {
    const stage = new Stage({ camera: new Camera({ x: 0, y: 0, zoom: 1, rotation: 0 }) });
    stage.camera.captureInitialState();
    const tl = new Timeline({ fps: 60 });
    tl.to(stage.camera, { x: 250 }, { start: 0, duration: 1, ease: 'linear' });
    tl.bake();

    const comp = {
      evaluate(frame) {
        tl.evaluate(frame);
      },
    };

    const doc = createDefaultCameraSidecar(1);
    doc.enabled = true;
    doc.cameras[0].transform = { x: 999, y: 0, zoom: 1, rotation: 0 };

    // Apply on frame 60 while tween has live camera at x=250
    comp.evaluate(60);
    assert.equal(stage.camera.x, 250);
    applyCameraSidecar(stage, doc, 60);
    assert.equal(stage.camera.x, 999);
    assert.equal(stage.camera._initialState.x, 0);

    // Disable sidecar, restore only when transitioning active -> inactive BEFORE evaluate, seek f0
    doc.enabled = false;
    restoreStageCameraBaseIfActive(stage);
    comp.evaluate(0);
    assert.equal(stage.camera.x, 0);
    assert.equal(stage.camera._initialState.x, 0);

    // Subsequent inactive evaluate at f60 MUST NOT be clobbered back to f0 snapshot!
    comp.evaluate(60);
    assert.equal(stage.camera.x, 250);
    applyCameraSidecar(stage, doc, 60);
    assert.equal(stage.camera.x, 250);
  });

  it('#8 enforces gimbal-pole theta=0 determinism, near-clip reset, and smooth 3D->2D transitions', () => {
    const stage3d = new Stage();
    const cam3d = new Camera3D({ phi: 1.0, theta: 1.23, distance: 8, projection: 'perspective', target: [0, 0, 0] });
    cam3d.captureInitialState();
    const vp = new Viewport3D({ id: 'vp3d', camera3d: cam3d, width: 640, height: 480 });
    stage3d.add(vp);

    // Gimbal pole (directly overhead) resets theta = 0 identically forward & backward
    const poleDoc = createDefaultCameraSidecar(1);
    poleDoc.enabled = true;
    poleDoc.cameras[0].projection = 'perspective3d';
    poleDoc.cameras[0].camera3d = {
      controlMode: 'position',
      pos3d: [0, 0, 10],
      target3d: [0, 0, 0],
      up3d: [0, 0, 1],
      fovDeg: 40,
      near: 0.25,
      far: 500,
      orbit: { azimuthDeg: 0, elevationDeg: 89, distance: 10 },
    };
    cam3d.theta = 2.1;
    applyCameraSidecar(stage3d, poleDoc, 0);
    const thetaA = cam3d.theta;
    const gammaA = cam3d.gamma;
    cam3d.theta = -1.7;
    applyCameraSidecar(stage3d, poleDoc, 0);
    assert.equal(thetaA, 0);
    assert.equal(cam3d.theta, 0);
    assert.equal(cam3d.gamma, gammaA);

    // Degenerate dist <= nearClip + 0.01 resets cleanly instead of keeping stale orientation
    const closeDoc = structuredClone(poleDoc);
    closeDoc.cameras[0].camera3d.pos3d = [0, 0, 0.1];
    closeDoc.cameras[0].camera3d.near = 0.25;
    cam3d.theta = 2.5;
    cam3d.phi = 0.3;
    applyCameraSidecar(stage3d, closeDoc, 0);
    assert.equal(cam3d.theta, 0);
    assert.ok(Math.abs(cam3d.phi - Math.PI * 0.5) < 1e-6);
    assert.ok(cam3d.distance >= 0.75);

    // Mixed 3D -> 2D non-cut transition keeps 3D seam smoothly interpolated across (0, 1)
    const mixDoc = validateCameraSidecar({
      schema: CAMERA_SCHEMA,
      seq: 1,
      enabled: true,
      activeCameraId: 'cam_3d',
      cameras: [
        {
          id: 'cam_3d',
          name: '3D',
          projection: 'perspective3d',
          camera3d: { controlMode: 'orbit', orbit: { azimuthDeg: 60, elevationDeg: 30, distance: 12 } },
        },
        {
          id: 'cam_2d',
          name: '2D',
          projection: '2d',
          camera3d: { controlMode: 'orbit', orbit: { azimuthDeg: 0, elevationDeg: 10, distance: 6 } },
        },
      ],
      shots: [
        { id: 's1', name: '3D', cameraId: 'cam_3d', startFrame: 0, endFrame: 29, transition: 'cut' },
        { id: 's2', name: 'To2D', cameraId: 'cam_2d', startFrame: 30, endFrame: 80, transition: 'ease', transitionFrames: 20, easing: 'linear' },
      ],
    });
    const evMid = evaluateCameraSidecarAtFrame(stage3d, mixDoc, 40);
    assert.equal(evMid.projection, '2d');
    assert.equal(evMid.effectiveProjection, 'perspective3d');
    assert.ok(Math.abs(evMid.camera3d.orbit.distance - 9) < 1e-6);
    // On a real stage with authored cam3d.distance=8, applyCameraSidecar interpolates 12 -> 8 (midpoint 10)
    applyCameraSidecar(stage3d, mixDoc, 40);
    assert.ok(Math.abs(cam3d.distance - 10) < 1e-6);
    // At f49 (u=0.95) smoothly approaches 8 (distance=8.2) with no end snap at f50 (distance=8)
    applyCameraSidecar(stage3d, mixDoc, 49);
    assert.ok(Math.abs(cam3d.distance - 8.2) < 1e-6);
    applyCameraSidecar(stage3d, mixDoc, 55);
    assert.equal(cam3d.distance, 8);

    // Mixed 2D -> 3D non-cut transition starts at stage's authored base cam3d (no frame-0 snap!)
    const mix2to3Doc = validateCameraSidecar({
      schema: CAMERA_SCHEMA,
      seq: 1,
      enabled: true,
      activeCameraId: 'cam_2d',
      cameras: [
        { id: 'cam_2d', name: '2D', projection: '2d' },
        { id: 'cam_3d', name: '3D', projection: 'perspective3d', camera3d: { controlMode: 'orbit', orbit: { azimuthDeg: 60, elevationDeg: 30, distance: 12 } } },
      ],
      shots: [
        { id: 's1', name: '2D', cameraId: 'cam_2d', startFrame: 0, endFrame: 29, transition: 'cut' },
        { id: 's2', name: 'To3D', cameraId: 'cam_3d', startFrame: 30, endFrame: 80, transition: 'ease', transitionFrames: 20, easing: 'linear' },
      ],
    });
    applyCameraSidecar(stage3d, mix2to3Doc, 29);
    assert.equal(cam3d.distance, 8);
    applyCameraSidecar(stage3d, mix2to3Doc, 30);
    assert.ok(Math.abs(cam3d.distance - 8) < 1e-6, `2D->3D startFrame must not snap, got ${cam3d.distance}`);
    applyCameraSidecar(stage3d, mix2to3Doc, 40);
    assert.ok(Math.abs(cam3d.distance - 10) < 1e-6);
    applyCameraSidecar(stage3d, mix2to3Doc, 50);
    assert.ok(Math.abs(cam3d.distance - 12) < 1e-6);

    // position -> orbit shot cut resets gamma=0 deterministically (no stale roll leak!)
    const posToOrbitDoc = validateCameraSidecar({
      schema: CAMERA_SCHEMA,
      seq: 1,
      enabled: true,
      activeCameraId: 'cam_pos',
      cameras: [
        { id: 'cam_pos', name: 'Pos', projection: 'perspective3d', camera3d: { controlMode: 'position', pos3d: [0, -8, 2], target3d: [0, 0, 0], up3d: [0.6, 0, 0.8] } },
        { id: 'cam_orb', name: 'Orb', projection: 'perspective3d', camera3d: { controlMode: 'orbit', orbit: { azimuthDeg: 45, elevationDeg: 20, distance: 10 } } },
      ],
      shots: [
        { id: 's1', name: 'Pos', cameraId: 'cam_pos', startFrame: 0, endFrame: 29, transition: 'cut' },
        { id: 's2', name: 'Orb', cameraId: 'cam_orb', startFrame: 30, endFrame: 60, transition: 'cut' },
      ],
    });
    applyCameraSidecar(stage3d, posToOrbitDoc, 10);
    assert.notEqual(cam3d.gamma, 0);
    applyCameraSidecar(stage3d, posToOrbitDoc, 40);
    assert.equal(cam3d.gamma, 0);
  });

  it('#9 wires true windowed follow EMA via applyCameraSidecarWithSampling with forward/backward parity', () => {
    const stage = new Stage();
    const box = VectorPath.rect(-20, -20, 40, 40, { id: 'runner' });
    box.x = 0;
    box.y = 0;
    stage.add(box);
    const tl = new Timeline({ fps: 60 });
    tl.to(box, { x: 600, y: 120 }, { start: 0, duration: 1, ease: 'linear' });
    tl.bake();
    const compCtx = { stage, timeline: tl };
    const comp = {
      evaluate(f) {
        tl.evaluate(f);
      },
    };
    const doc = createDefaultCameraSidecar(1);
    doc.enabled = true;
    doc.cameras[0].tracking = { enabled: true, targetNodeId: 'runner', mode: 'follow', offsetX: 0, offsetY: 0, damping: 0.75, pivotX: 0, pivotY: 0 };

    comp.evaluate(30);
    const rFwd = applyCameraSidecarWithSampling(stage, doc, 30, comp, compCtx);
    assert.equal(rFwd.tracked, true);
    assert.ok(rFwd.x > 0 && rFwd.x < box.x, `EMA follow x (${rFwd.x}) should trail moving target (${box.x})`);

    // Move to f5 then back to f30 — must be bit-identical
    comp.evaluate(5);
    applyCameraSidecarWithSampling(stage, doc, 5, comp, compCtx);
    comp.evaluate(30);
    const rBack = applyCameraSidecarWithSampling(stage, doc, 30, comp, compCtx);
    assert.equal(rFwd.x, rBack.x);
    assert.equal(rFwd.y, rBack.y);
    assert.equal(box.x, 300); // Stage target restored to frame 30

    // Shot transition mixing lock (fromCamera) + follow EMA (primaryCamera) must NOT read stale frame!
    const stageTrans = new Stage();
    const runnerA = VectorPath.rect(-10, -10, 20, 20, { id: 'runnerA' });
    const runnerB = VectorPath.rect(-10, -10, 20, 20, { id: 'runnerB' });
    stageTrans.add(runnerA);
    stageTrans.add(runnerB);
    const tlTrans = new Timeline({ fps: 60 });
    tlTrans.to(runnerA, { x: 600 }, { start: 0, duration: 1, ease: 'linear' });
    tlTrans.to(runnerB, { x: 300 }, { start: 0, duration: 1, ease: 'linear' });
    tlTrans.bake();
    const compTrans = { evaluate(f) { tlTrans.evaluate(f); } };
    const transDoc = validateCameraSidecar({
      schema: CAMERA_SCHEMA,
      seq: 1,
      enabled: true,
      activeCameraId: 'cam_a',
      cameras: [
        { id: 'cam_a', name: 'A', tracking: { enabled: true, targetNodeId: 'runnerA', mode: 'lock', damping: 0 } },
        { id: 'cam_b', name: 'B', tracking: { enabled: true, targetNodeId: 'runnerB', mode: 'follow', damping: 0.75 } },
      ],
      shots: [
        { id: 's1', name: 'S1', cameraId: 'cam_a', startFrame: 0, endFrame: 29, transition: 'cut' },
        { id: 's2', name: 'S2', cameraId: 'cam_b', startFrame: 30, endFrame: 60, transition: 'ease', transitionFrames: 20, easing: 'linear' },
      ],
    });
    compTrans.evaluate(40);
    const soloA = applyCameraSidecarWithSampling(stageTrans, { ...transDoc, shots: [], activeCameraId: 'cam_a' }, 40, compTrans, { stage: stageTrans });
    compTrans.evaluate(40);
    const soloB = applyCameraSidecarWithSampling(stageTrans, { ...transDoc, shots: [], activeCameraId: 'cam_b' }, 40, compTrans, { stage: stageTrans });
    compTrans.evaluate(40);
    const transRes = applyCameraSidecarWithSampling(stageTrans, transDoc, 40, compTrans, { stage: stageTrans });
    assert.ok(Math.abs(transRes.x - (soloA.x + soloB.x) * 0.5) < 1e-6, `Expected transition midpoint ${(soloA.x + soloB.x) * 0.5}, got ${transRes.x}`);
    assert.equal(runnerA.x, 400);
  });

  it('#10 enforces distinct dolly/ease/pan/zoom transitions, gap hold, no duplicates/overlaps, and consistent overshoot', () => {
    const camA = createDefaultCameraEntry('cam_a', 'A');
    camA.transform = { x: 0, y: 0, zoom: 1, rotation: 0 };
    const camB = createDefaultCameraEntry('cam_b', 'B');
    camB.transform = { x: 400, y: 200, zoom: 4, rotation: 0.4 };

    const makeShotDoc = (transition) => validateCameraSidecar({
      schema: CAMERA_SCHEMA,
      seq: 1,
      enabled: true,
      activeCameraId: 'cam_a',
      cameras: [camA, camB],
      shots: [
        { id: 's1', name: 'S1', cameraId: 'cam_a', startFrame: 10, endFrame: 29, transition: 'cut', transitionFrames: 0 },
        { id: 's2', name: 'S2', cameraId: 'cam_b', startFrame: 40, endFrame: 80, transition, transitionFrames: 20, easing: 'linear' },
      ],
    });

    const easeAt45 = evaluateCameraSidecarAtFrame(null, makeShotDoc('ease'), 45);
    const dollyAt45 = evaluateCameraSidecarAtFrame(null, makeShotDoc('dolly'), 45);
    const panAt40 = evaluateCameraSidecarAtFrame(null, makeShotDoc('pan'), 40);
    const panAt50 = evaluateCameraSidecarAtFrame(null, makeShotDoc('pan'), 50);
    const zoomAt40 = evaluateCameraSidecarAtFrame(null, makeShotDoc('zoom'), 40);
    const zoomAt50 = evaluateCameraSidecarAtFrame(null, makeShotDoc('zoom'), 50);

    assert.notEqual(easeAt45.x, dollyAt45.x, 'dolly must differ from ease on x');
    assert.notEqual(easeAt45.zoom, dollyAt45.zoom, 'dolly must differ from ease on zoom');
    assert.equal(panAt40.zoom, 1, 'pan must not jump zoom on frame 0');
    assert.equal(panAt50.zoom, 1, 'pan holds zoom smoothly until tail');
    assert.equal(zoomAt40.x, 0, 'zoom must not jump x on frame 0');
    assert.equal(zoomAt50.x, 0, 'zoom holds x smoothly until tail');

    // Gap hold: before first shot -> activeCameraId (cam_a); in gap 30..39 -> previous shot (cam_a); after last shot -> cam_b
    const gapDoc = makeShotDoc('cut');
    assert.equal(resolveActiveCameraAtFrame(gapDoc, 5).primaryCamera.id, 'cam_a');
    assert.equal(resolveActiveCameraAtFrame(gapDoc, 35).primaryCamera.id, 'cam_a');
    assert.equal(resolveActiveCameraAtFrame(gapDoc, 100).primaryCamera.id, 'cam_b');

    // Duplicate keyframe frame -> 400
    const dupKfDoc = createDefaultCameraSidecar(0);
    dupKfDoc.cameras[0].keyframes = [
      { id: 'k1', frame: 10, x: 0, y: 0, zoom: 1, rotation: 0 },
      { id: 'k2', frame: 10, x: 50, y: 0, zoom: 1, rotation: 0 },
    ];
    assert.throws(() => validateCameraSidecar(dupKfDoc), (err) => err.statusCode === 400 && /Duplicate keyframe frame/i.test(err.message));

    // Overlapping shots -> 400
    const ovDoc = createDefaultCameraSidecar(0);
    ovDoc.shots = [
      { id: 's1', name: 'A', cameraId: 'cam_main', startFrame: 0, endFrame: 60, transition: 'cut' },
      { id: 's2', name: 'B', cameraId: 'cam_main', startFrame: 60, endFrame: 120, transition: 'cut' },
    ];
    assert.throws(() => validateCameraSidecar(ovDoc), (err) => err.statusCode === 400 && /Overlapping shots/i.test(err.message));

    // Consistent overshoot on back.out (x, y, rotation, and zoom all overshoot together!)
    const overCam = createDefaultCameraEntry('cam_over', 'Overshoot');
    overCam.keyframes = [
      { id: 'k1', frame: 0, x: 0, y: 0, zoom: 1, rotation: 0, easing: 'back.out', pathMode: 'linear', inHandle: { dx: 0, dy: 0 }, outHandle: { dx: 0, dy: 0 }, hold: false },
      { id: 'k2', frame: 100, x: 100, y: 100, zoom: 2, rotation: 0.5, easing: 'back.out', pathMode: 'linear', inHandle: { dx: 0, dy: 0 }, outHandle: { dx: 0, dy: 0 }, hold: false },
    ];
    const overPt = evaluateCameraPathAtFrame(overCam, 50);
    assert.ok(overPt.x > 100, `expected x overshoot > 100, got ${overPt.x}`);
    assert.ok(overPt.y > 100, `expected y overshoot > 100, got ${overPt.y}`);
    assert.ok(overPt.zoom > 2, `expected zoom overshoot > 2, got ${overPt.zoom}`);
    assert.ok(overPt.rotation > 0.5, `expected rotation overshoot > 0.5, got ${overPt.rotation}`);
    assert.equal(focalMmToHorizontalFovDeg(35), 54.4);
  });

  it('#13 returns honest skippedReason: multi-camera on MultiCamera rigs', () => {
    const stage = new Stage();
    stage.camera = { isMultiCamera: true, x: 7, y: 8, zoom: 1, rotation: 0 };
    const doc = createDefaultCameraSidecar(1);
    doc.enabled = true;
    const res = applyCameraSidecar(stage, doc, 0);
    assert.equal(res.active, false);
    assert.equal(res.skippedReason, 'multi-camera');
    assert.equal(stage.camera.x, 7);
  });

  it('#1, #11, #16, #17, #19 enforce agent auth, PUT validation, DELETE expectedSeq, single-decode cameraId, and preset bounds', async () => {
    const root = await makeTempDir();
    const sceneDir = path.join(root, 'sec-scene');
    await fs.mkdir(sceneDir, { recursive: true });
    const scenePath = path.join(sceneDir, 'scene.js');
    await fs.writeFile(scenePath, 'export default {};\n', 'utf8');

    const cameraStore = new CameraSidecarStore({ workspaceRoot: root });
    // #11: save() rejects non-object, wrong schema, empty cameras[]
    await assert.rejects(() => cameraStore.save(scenePath, null), (err) => err.statusCode === 400);
    await assert.rejects(() => cameraStore.save(scenePath, []), (err) => err.statusCode === 400);
    await assert.rejects(() => cameraStore.save(scenePath, { enabled: false, cameras: [createDefaultCameraEntry()] }), (err) => err.statusCode === 400);
    await assert.rejects(() => cameraStore.save(scenePath, { schema: CAMERA_SCHEMA, cameras: [] }), (err) => err.statusCode === 400);

    // #19: strict createCamera & preset validation
    await assert.rejects(() => cameraStore.createCamera(scenePath, { id: '' }), (err) => err.statusCode === 400);
    await assert.rejects(() => cameraStore.createCamera(scenePath, { transform: 'bad' }), (err) => err.statusCode === 400);
    assert.throws(() => buildCameraPresetKeyframes('editorial-push', { startFrame: Number.NaN }), (err) => err.statusCode === 400);
    assert.throws(() => buildCameraPresetKeyframes('editorial-push', { baseZoom: 'bad' }), (err) => err.statusCode === 400);
    const clampedPreset = await cameraStore.applyPreset(scenePath, { presetId: 'editorial-push', startFrame: 10, durationInFrames: 50 });
    assert.equal(clampedPreset.camera.cameras[0].keyframes.at(-1).frame, 49);

    const responses = [];
    const handler = createCameraRoutes({
      cameraStore,
      sendJson: (_res, status, payload) => responses.push({ status, payload }),
      readRequestBody: async (req) => req.bodyText || '',
      verifyCollabRead: () => ({ ok: true, actorType: 'agent' }),
      verifyCreatorMutation: (req) => ({ ok: true, actorType: req.role || 'human' }),
      verifyHumanMutation: (req) => (req.role === 'agent' ? { ok: false, status: 403, error: 'Human only' } : { ok: true, actorType: 'human' }),
      getActiveScenePath: () => scenePath,
      broadcastSse: () => {},
    });

    // Seed second camera + shot + keyframe as human
    await handler({ method: 'POST', role: 'human', headers: {}, bodyText: JSON.stringify({ id: 'cam_2', name: 'Cam 2' }) }, {}, '/api/camera/cameras');
    await handler({ method: 'POST', role: 'human', headers: {}, bodyText: JSON.stringify({ id: 'sh_1', cameraId: 'cam_2', startFrame: 0, endFrame: 30 }) }, {}, '/api/camera/shots');

    // #1: Agent PATCH cannot disable active sidecar, disable authored camera, omit keyframes to wipe them, remove camera, remove keyframe, or remove shot
    await handler({ method: 'PATCH', role: 'agent', headers: {}, bodyText: JSON.stringify({ enabled: false }) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);
    await handler({ method: 'PATCH', role: 'agent', headers: {}, bodyText: JSON.stringify({ camera: { id: 'cam_main', enabled: false } }) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);
    await handler({ method: 'PATCH', role: 'agent', headers: {}, bodyText: JSON.stringify({ cameras: [createDefaultCameraEntry('cam_main', 'Main')] }) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);
    await handler({ method: 'PATCH', role: 'agent', headers: {}, bodyText: JSON.stringify({ shots: [] }) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);
    await handler({ method: 'PATCH', role: 'agent', headers: {}, bodyText: JSON.stringify({ camera: { id: 'cam_main', keyframes: [] } }) }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);
    // Agent PATCH omitting `keyframes` on `cameras[]` MUST NOT wipe existing keyframes!
    await handler({
      method: 'PATCH',
      role: 'agent',
      headers: {},
      bodyText: JSON.stringify({
        cameras: [
          { id: 'cam_main', name: 'Renamed Without Keyframes' },
          { id: 'cam_2', name: 'Cam 2' },
        ],
      }),
    }, {}, '/api/camera');
    assert.equal(responses.at(-1).status, 403);

    // #1: Agent preset apply with replace:true -> 403; omitted replace -> defaults to false (appends!)
    await handler({ method: 'POST', role: 'agent', headers: {}, bodyText: JSON.stringify({ presetId: 'reveal-pan', cameraId: 'cam_2', replace: true }) }, {}, '/api/camera/presets/apply');
    assert.equal(responses.at(-1).status, 403);
    await handler({ method: 'POST', role: 'agent', headers: {}, bodyText: JSON.stringify({ presetId: 'reveal-pan', cameraId: 'cam_2', startFrame: 0, endFrame: 40 }) }, {}, '/api/camera/presets/apply');
    assert.equal(responses.at(-1).status, 200);
    assert.equal(responses.at(-1).payload.camera.cameras.find((c) => c.id === 'cam_2').keyframes.length, 2);

    // #16: DELETE honors JSON body expectedSeq -> 409 mismatch
    await handler({ method: 'DELETE', role: 'human', headers: {}, bodyText: JSON.stringify({ expectedSeq: 0 }) }, {}, '/api/camera/shots/sh_1');
    assert.equal(responses.at(-1).status, 409);

    // #17: ?cameraId= is NOT double-decoded (%2520 decodes once to '%20', never to ' ') and rejects whitespace-only
    await handler({ method: 'DELETE', role: 'human', headers: {}, url: '/api/camera/keyframes/kf_missing?cameraId=cam%2520two' }, {}, '/api/camera/keyframes/kf_missing');
    assert.equal(responses.at(-1).status, 404);
    assert.match(responses.at(-1).payload.error, /cam%20two/);
    await handler({ method: 'DELETE', role: 'human', headers: {}, url: '/api/camera/keyframes/kf_missing?cameraId=%20%20' }, {}, '/api/camera/keyframes/kf_missing');
    assert.equal(responses.at(-1).status, 400);
  });

  it('#3, #5, #12 enforce aliasRoot, evil-link, dot-link (.fremion), null-root symlink, extended prefixes, and illegal chars', async () => {
    const outer = await makeTempDir('fremion-w12m6-alias-');
    const realWs = path.join(outer, 'real-ws');
    const realSceneDir = path.join(realWs, 'scene-real', 'nested');
    const dotDir = path.join(realWs, '.fremion', 'nested');
    const outsideDir = path.join(outer, 'outside', 'nested');
    await fs.mkdir(realSceneDir, { recursive: true });
    await fs.mkdir(dotDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    const realScenePath = path.join(realSceneDir, 'scene.js');
    await fs.writeFile(realScenePath, 'export default {};\n', 'utf8');
    await fs.writeFile(path.join(dotDir, 'scene.js'), 'export default {};\n', 'utf8');
    await fs.writeFile(path.join(outsideDir, 'scene.js'), 'export default {};\n', 'utf8');
    await fs.writeFile(path.join(outsideDir, 'custom.camera.json'), JSON.stringify(createDefaultCameraSidecar(0)), 'utf8');

    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    const aliasRoot = path.join(outer, 'alias-ws');
    await fs.symlink(realWs, aliasRoot, linkType);

    let evilCreated = false;
    let dotLinkCreated = false;
    try {
      await fs.symlink(path.join(outer, 'outside'), path.join(realWs, 'evil-link'), linkType);
      evilCreated = true;
    } catch { /* OS may forbid */ }
    try {
      await fs.symlink(path.join(realWs, '.fremion'), path.join(realWs, 'dot-link'), linkType);
      dotLinkCreated = true;
    } catch { /* OS may forbid */ }

    // Valid scene via aliasRoot MUST PASS
    const validAliasScene = path.join(aliasRoot, 'scene-real', 'nested', 'scene.js');
    const resolvedAlias = resolveCameraSidecarPath(validAliasScene, realWs);
    assert.ok(resolvedAlias.endsWith('scene.camera.json'));

    // Extended/device prefixes rejected 403
    assert.throws(() => resolveCameraSidecarPath(`\\\\?\\${validAliasScene}`, realWs), (err) => err.statusCode === 403);
    assert.throws(() => resolveCameraSidecarPath(`\\\\.\\${validAliasScene}`, realWs), (err) => err.statusCode === 403);

    // #12: resolveSidecarPath rejects illegal chars (including a:b, multi-char stem before `:`, and `<`) with illegal character message
    assert.throws(() => resolveSidecarPath(realScenePath, 'camera', 'a:b.camera.json'), (err) => err.statusCode === 403 && /illegal character/i.test(err.message) && /drive-relative/i.test(err.message));
    assert.throws(() => resolveSidecarPath(realScenePath, 'camera', 'foo:bar.camera.json'), /illegal character/i);
    assert.throws(() => resolveSidecarPath(realScenePath, 'camera', 'a<b.camera.json'), /illegal character/i);

    if (evilCreated) {
      const evilAliasScene = path.join(aliasRoot, 'evil-link', 'nested', 'scene.js');
      assert.throws(() => resolveCameraSidecarPath(evilAliasScene, realWs), (err) => err.statusCode === 403);
      // null root MUST also reject evil-link!
      assert.throws(() => resolveCameraSidecarPath(path.join(realWs, 'evil-link', 'nested', 'scene.js'), null), (err) => err.statusCode === 403);
      // #5: resolveSceneSidecars explicit cameraPath through intermediate symlink MUST reject!
      const evilExplicitCam = path.join(realWs, 'evil-link', 'nested', 'custom.camera.json');
      await assert.rejects(() => resolveSceneSidecars(realScenePath, { cameraPath: evilExplicitCam }), /symlink/i);
    }
    if (dotLinkCreated) {
      const dotAliasScene = path.join(aliasRoot, 'dot-link', 'nested', 'scene.js');
      assert.throws(() => resolveCameraSidecarPath(dotAliasScene, realWs), (err) => err.statusCode === 403);
    }
  });
});

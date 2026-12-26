/**
 * Fremion Studio — Wave 12 System 3: Camera Director Sidecar (`W12-M6`, `ADR-060`)
 *
 * Schema: `'fremion.camera/v1'` (`<stem>.camera.json`)
 *
 * 100% browser-safe pure JS ESM (ZERO `node:*` imports).
 * Shared identically by Browser Studio AND Headless Chrome/FFmpeg renderer
 * for bit-identical integer-frame camera evaluation and Wave 13 3D camera seam support.
 */

import { LAYOUT } from '../../../core/palette.js';
import { resolveEasing, lerp, clamp } from '../../../core/easing.js';

export const CAMERA_SCHEMA = 'fremion.camera/v1';

export const ALLOWED_PROJECTIONS = Object.freeze(['2d', 'perspective3d', 'orthographic3d']);
export const ALLOWED_ASPECT_RATIOS = Object.freeze(['16:9', '9:16', '1:1', '4:5', '2.39:1']);
export const ALLOWED_TRACKING_MODES = Object.freeze(['lock', 'follow', 'lookAt']);
export const ALLOWED_PATH_MODES = Object.freeze(['linear', 'bezier']);
export const ALLOWED_SHOT_TRANSITIONS = Object.freeze(['cut', 'ease', 'dolly', 'pan', 'zoom']);
export const ALLOWED_3D_CONTROL_MODES = Object.freeze(['orbit', 'position']);

export const ASPECT_RATIO_VALUES = Object.freeze({
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '1:1': 1,
  '4:5': 4 / 5,
  '2.39:1': 2.39,
});

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 20;
export const FOCAL_MIN_MM = 12;
export const FOCAL_MAX_MM = 300;
export const FOV_MIN_DEG = 5;
export const FOV_MAX_DEG = 160;
export const NEAR_MIN = 0.01;
export const NEAR_MAX = 1000;
export const FAR_MAX = 100000;
export const MAX_CAMERAS = 32;
export const MAX_KEYFRAMES_PER_CAMERA = 512;
export const MAX_SHOTS = 512;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

const TOP_KEYS = new Set(['schema', 'seq', 'enabled', 'activeCameraId', 'cameras', 'shots']);
const CAMERA_KEYS = new Set(['id', 'name', 'enabled', 'projection', 'transform', 'framing', 'tracking', 'keyframes', 'camera3d']);
const TRANSFORM_KEYS = new Set(['x', 'y', 'zoom', 'rotation']);
const FRAMING_KEYS = new Set(['focalMm', 'aspectRatio', 'safeZones']);
const SAFE_ZONE_KEYS = new Set(['actionSafe', 'titleSafe', 'ruleOfThirds', 'centerCross']);
const TRACKING_KEYS = new Set(['enabled', 'targetNodeId', 'mode', 'offsetX', 'offsetY', 'damping', 'pivotX', 'pivotY']);
const KEYFRAME_KEYS = new Set(['id', 'frame', 'x', 'y', 'zoom', 'rotation', 'easing', 'pathMode', 'inHandle', 'outHandle', 'hold']);
const HANDLE_KEYS = new Set(['dx', 'dy']);
const SHOT_KEYS = new Set(['id', 'name', 'cameraId', 'startFrame', 'endFrame', 'transition', 'transitionFrames', 'easing']);
const CAMERA3D_KEYS = new Set(['controlMode', 'pos3d', 'target3d', 'up3d', 'fovDeg', 'near', 'far', 'orbit']);
const ORBIT_KEYS = new Set(['azimuthDeg', 'elevationDeg', 'distance']);

const PROJECTION_SET = new Set(ALLOWED_PROJECTIONS);
const ASPECT_SET = new Set(ALLOWED_ASPECT_RATIOS);
const TRACKING_MODE_SET = new Set(ALLOWED_TRACKING_MODES);
const PATH_MODE_SET = new Set(ALLOWED_PATH_MODES);
const TRANSITION_SET = new Set(ALLOWED_SHOT_TRANSITIONS);
const CONTROL_MODE_SET = new Set(ALLOWED_3D_CONTROL_MODES);

export const CAMERA_PRESETS = Object.freeze([
  Object.freeze({
    id: 'editorial-push',
    labelKey: 'w12.cam.presetEditorialPush',
    descKey: 'w12.cam.presetEditorialPushDesc',
    projection: '2d',
    defaultDurationFrames: 180,
  }),
  Object.freeze({
    id: 'reveal-pan',
    labelKey: 'w12.cam.presetRevealPan',
    descKey: 'w12.cam.presetRevealPanDesc',
    projection: '2d',
    defaultDurationFrames: 150,
  }),
  Object.freeze({
    id: 'equation-zoom',
    labelKey: 'w12.cam.presetEquationZoom',
    descKey: 'w12.cam.presetEquationZoomDesc',
    projection: '2d',
    defaultDurationFrames: 120,
  }),
  Object.freeze({
    id: 'overview-pullback',
    labelKey: 'w12.cam.presetOverviewPullback',
    descKey: 'w12.cam.presetOverviewPullbackDesc',
    projection: '2d',
    defaultDurationFrames: 150,
  }),
  Object.freeze({
    id: 'dolly-track',
    labelKey: 'w12.cam.presetDollyTrack',
    descKey: 'w12.cam.presetDollyTrackDesc',
    projection: '2d',
    defaultDurationFrames: 180,
  }),
  Object.freeze({
    id: 'orbit-3d-preview',
    labelKey: 'w12.cam.presetOrbit3dPreview',
    descKey: 'w12.cam.presetOrbit3dPreviewDesc',
    projection: 'perspective3d',
    defaultDurationFrames: 240,
  }),
]);

const PRESET_MAP = new Map(CAMERA_PRESETS.map((p) => [p.id, p]));

const BASE_CAMERA_SNAPSHOTS = new WeakMap();
const BASE_CAM3D_SNAPSHOTS = new WeakMap();
const SIDECAR_ACTIVE_STAGES = new WeakMap();

/**
 * Convert full-frame 36mm equivalent focal length (mm) to horizontal FOV (degrees).
 */
export function focalMmToHorizontalFovDeg(focalMm) {
  const f = clamp(Number.isFinite(focalMm) ? focalMm : 35, FOCAL_MIN_MM, FOCAL_MAX_MM);
  return roundNum((2 * Math.atan(36 / (2 * f)) * 180) / Math.PI, 1);
}

function nfc(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function normZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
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
  // Delegate strictly to core resolveEasing() so unknown easing names throw loudly!
  resolveEasing(clean);
  return clean;
}

function assertVec3(raw, label) {
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw makeError(400, `${label} must be a 3-element numeric array [x, y, z]`);
  }
  return [
    assertFiniteNumber(raw[0], `${label}[0]`, { min: -100000, max: 100000 }),
    assertFiniteNumber(raw[1], `${label}[1]`, { min: -100000, max: 100000 }),
    assertFiniteNumber(raw[2], `${label}[2]`, { min: -100000, max: 100000 }),
  ];
}

function shortestAngleDelta(a, b) {
  const twoPi = Math.PI * 2;
  let d = ((b - a + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
  if (d === -Math.PI && b > a) d = Math.PI;
  return normZero(d);
}

function roundNum(val, digits = 4) {
  const f = 10 ** digits;
  const r = Math.round(val * f) / f;
  return normZero(r);
}

export function assertSafeKeysDeep(val, label, depth = 0) {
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

export function createDefaultCamera3d() {
  return {
    controlMode: 'orbit',
    pos3d: [5.315, -5.315, 2.736],
    target3d: [0, 0, 0],
    up3d: [0, 0, 1],
    fovDeg: 42,
    near: 0.25,
    far: 500,
    orbit: {
      azimuthDeg: -45,
      elevationDeg: 20,
      distance: 8,
    },
  };
}

export function createDefaultCameraEntry(id = 'cam_main', name = 'Main Camera') {
  return {
    id: assertSafeId(id, 'camera.id'),
    name: nfc(name).trim().slice(0, 80) || id,
    enabled: true,
    projection: '2d',
    transform: {
      x: 0,
      y: 0,
      zoom: 1,
      rotation: 0,
    },
    framing: {
      focalMm: 35,
      aspectRatio: '16:9',
      safeZones: {
        actionSafe: true,
        titleSafe: true,
        ruleOfThirds: false,
        centerCross: false,
      },
    },
    tracking: {
      enabled: false,
      targetNodeId: '',
      mode: 'follow',
      offsetX: 0,
      offsetY: 0,
      damping: 0.25,
      pivotX: 0,
      pivotY: 0,
    },
    keyframes: [],
    camera3d: createDefaultCamera3d(),
  };
}

export function createDefaultCameraSidecar(seq = 0) {
  return {
    schema: CAMERA_SCHEMA,
    seq: Number.isInteger(seq) && seq >= 0 ? seq : 0,
    enabled: false,
    activeCameraId: 'cam_main',
    cameras: [createDefaultCameraEntry('cam_main', 'Main Camera')],
    shots: [],
  };
}

export function cloneCameraSidecar(doc) {
  const safe = validateCameraSidecar(doc);
  return {
    schema: safe.schema,
    seq: safe.seq,
    enabled: safe.enabled,
    activeCameraId: safe.activeCameraId,
    cameras: safe.cameras.map((cam) => ({
      id: cam.id,
      name: cam.name,
      enabled: cam.enabled,
      projection: cam.projection,
      transform: { ...cam.transform },
      framing: {
        focalMm: cam.framing.focalMm,
        aspectRatio: cam.framing.aspectRatio,
        safeZones: { ...cam.framing.safeZones },
      },
      tracking: { ...cam.tracking },
      keyframes: cam.keyframes.map((kf) => ({
        ...kf,
        inHandle: { ...kf.inHandle },
        outHandle: { ...kf.outHandle },
      })),
      camera3d: {
        controlMode: cam.camera3d.controlMode,
        pos3d: [...cam.camera3d.pos3d],
        target3d: [...cam.camera3d.target3d],
        up3d: [...cam.camera3d.up3d],
        fovDeg: cam.camera3d.fovDeg,
        near: cam.camera3d.near,
        far: cam.camera3d.far,
        orbit: { ...cam.camera3d.orbit },
      },
    })),
    shots: safe.shots.map((sh) => ({ ...sh })),
  };
}

function validateHandle(raw, label) {
  if (raw === undefined || raw === null) return { dx: 0, dy: 0 };
  assertObjectWithAllowedKeys(raw, HANDLE_KEYS, label);
  return {
    dx: raw.dx !== undefined ? assertFiniteNumber(raw.dx, `${label}.dx`, { min: -20000, max: 20000 }) : 0,
    dy: raw.dy !== undefined ? assertFiniteNumber(raw.dy, `${label}.dy`, { min: -20000, max: 20000 }) : 0,
  };
}

export function validateCameraKeyframe(raw, label = 'keyframe') {
  assertObjectWithAllowedKeys(raw, KEYFRAME_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const frame = assertNonNegInt(raw.frame, `${label}.frame`);
  const x = raw.x !== undefined ? assertFiniteNumber(raw.x, `${label}.x`, { min: -50000, max: 50000 }) : 0;
  const y = raw.y !== undefined ? assertFiniteNumber(raw.y, `${label}.y`, { min: -50000, max: 50000 }) : 0;
  const zoom = raw.zoom !== undefined ? assertFiniteNumber(raw.zoom, `${label}.zoom`, { min: ZOOM_MIN, max: ZOOM_MAX }) : 1;
  const rotation = raw.rotation !== undefined ? assertFiniteNumber(raw.rotation, `${label}.rotation`, { min: -Math.PI * 16, max: Math.PI * 16 }) : 0;
  const easing = raw.easing !== undefined ? assertEasingName(raw.easing, `${label}.easing`) : 'power3.inOut';
  const pathMode = raw.pathMode !== undefined ? nfc(raw.pathMode).trim() : 'linear';
  if (!PATH_MODE_SET.has(pathMode)) {
    throw makeError(400, `${label}.pathMode must be 'linear' or 'bezier', got "${pathMode}"`);
  }
  const hold = raw.hold !== undefined ? assertBoolean(raw.hold, `${label}.hold`) : false;
  return {
    id,
    frame,
    x,
    y,
    zoom,
    rotation,
    easing,
    pathMode,
    inHandle: validateHandle(raw.inHandle, `${label}.inHandle`),
    outHandle: validateHandle(raw.outHandle, `${label}.outHandle`),
    hold,
  };
}

export function validateCamera3d(raw, label = 'camera3d') {
  if (raw === undefined || raw === null) return createDefaultCamera3d();
  assertObjectWithAllowedKeys(raw, CAMERA3D_KEYS, label);
  const def = createDefaultCamera3d();
  const controlMode = raw.controlMode !== undefined ? nfc(raw.controlMode).trim() : def.controlMode;
  if (!CONTROL_MODE_SET.has(controlMode)) {
    throw makeError(400, `${label}.controlMode must be 'orbit' or 'position', got "${controlMode}"`);
  }
  const pos3d = raw.pos3d !== undefined ? assertVec3(raw.pos3d, `${label}.pos3d`) : [...def.pos3d];
  const target3d = raw.target3d !== undefined ? assertVec3(raw.target3d, `${label}.target3d`) : [...def.target3d];
  const up3d = raw.up3d !== undefined ? assertVec3(raw.up3d, `${label}.up3d`) : [...def.up3d];
  const upLen = Math.hypot(up3d[0], up3d[1], up3d[2]);
  if (upLen < 1e-6) {
    throw makeError(400, `${label}.up3d must be a non-zero vector`);
  }
  const fovDeg = raw.fovDeg !== undefined ? assertFiniteNumber(raw.fovDeg, `${label}.fovDeg`, { min: FOV_MIN_DEG, max: FOV_MAX_DEG }) : def.fovDeg;
  const near = raw.near !== undefined ? assertFiniteNumber(raw.near, `${label}.near`, { min: NEAR_MIN, max: NEAR_MAX }) : def.near;
  const far = raw.far !== undefined ? assertFiniteNumber(raw.far, `${label}.far`, { min: near + 0.01, max: FAR_MAX }) : Math.max(def.far, near + 1);
  if (far <= near) {
    throw makeError(400, `${label}.far (${far}) must be > near (${near})`);
  }
  let orbit = { ...def.orbit };
  if (raw.orbit !== undefined && raw.orbit !== null) {
    assertObjectWithAllowedKeys(raw.orbit, ORBIT_KEYS, `${label}.orbit`);
    const azimuthDeg = raw.orbit.azimuthDeg !== undefined
      ? assertFiniteNumber(raw.orbit.azimuthDeg, `${label}.orbit.azimuthDeg`, { min: -3600, max: 3600 })
      : def.orbit.azimuthDeg;
    const elevationDeg = raw.orbit.elevationDeg !== undefined
      ? assertFiniteNumber(raw.orbit.elevationDeg, `${label}.orbit.elevationDeg`, { min: -89.5, max: 89.5 })
      : def.orbit.elevationDeg;
    const distance = raw.orbit.distance !== undefined
      ? assertFiniteNumber(raw.orbit.distance, `${label}.orbit.distance`, { min: near + 0.05, max: FAR_MAX })
      : Math.max(def.orbit.distance, near + 0.5);
    orbit = { azimuthDeg, elevationDeg, distance };
  } else if (orbit.distance <= near) {
    orbit.distance = near + 1;
  }
  return { controlMode, pos3d, target3d, up3d, fovDeg, near, far, orbit };
}

export function validateCameraEntry(raw, label = 'camera') {
  assertObjectWithAllowedKeys(raw, CAMERA_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const name = raw.name !== undefined ? nfc(raw.name).trim().slice(0, 80) : id;
  if (!name) {
    throw makeError(400, `${label}.name must be a non-empty string`);
  }
  const enabled = raw.enabled !== undefined ? assertBoolean(raw.enabled, `${label}.enabled`) : true;
  const projection = raw.projection !== undefined ? nfc(raw.projection).trim() : '2d';
  if (!PROJECTION_SET.has(projection)) {
    throw makeError(400, `${label}.projection must be one of ${ALLOWED_PROJECTIONS.join(', ')}`);
  }

  let transform = { x: 0, y: 0, zoom: 1, rotation: 0 };
  if (raw.transform !== undefined && raw.transform !== null) {
    assertObjectWithAllowedKeys(raw.transform, TRANSFORM_KEYS, `${label}.transform`);
    transform = {
      x: raw.transform.x !== undefined ? assertFiniteNumber(raw.transform.x, `${label}.transform.x`, { min: -50000, max: 50000 }) : 0,
      y: raw.transform.y !== undefined ? assertFiniteNumber(raw.transform.y, `${label}.transform.y`, { min: -50000, max: 50000 }) : 0,
      zoom: raw.transform.zoom !== undefined ? assertFiniteNumber(raw.transform.zoom, `${label}.transform.zoom`, { min: ZOOM_MIN, max: ZOOM_MAX }) : 1,
      rotation: raw.transform.rotation !== undefined ? assertFiniteNumber(raw.transform.rotation, `${label}.transform.rotation`, { min: -Math.PI * 16, max: Math.PI * 16 }) : 0,
    };
  }

  let framing = {
    focalMm: 35,
    aspectRatio: '16:9',
    safeZones: { actionSafe: true, titleSafe: true, ruleOfThirds: false, centerCross: false },
  };
  if (raw.framing !== undefined && raw.framing !== null) {
    assertObjectWithAllowedKeys(raw.framing, FRAMING_KEYS, `${label}.framing`);
    const focalMm = raw.framing.focalMm !== undefined
      ? assertFiniteNumber(raw.framing.focalMm, `${label}.framing.focalMm`, { min: FOCAL_MIN_MM, max: FOCAL_MAX_MM })
      : 35;
    const aspectRatio = raw.framing.aspectRatio !== undefined ? nfc(raw.framing.aspectRatio).trim() : '16:9';
    if (!ASPECT_SET.has(aspectRatio)) {
      throw makeError(400, `${label}.framing.aspectRatio must be one of ${ALLOWED_ASPECT_RATIOS.join(', ')}`);
    }
    let safeZones = { actionSafe: true, titleSafe: true, ruleOfThirds: false, centerCross: false };
    if (raw.framing.safeZones !== undefined && raw.framing.safeZones !== null) {
      assertObjectWithAllowedKeys(raw.framing.safeZones, SAFE_ZONE_KEYS, `${label}.framing.safeZones`);
      safeZones = {
        actionSafe: raw.framing.safeZones.actionSafe !== undefined ? assertBoolean(raw.framing.safeZones.actionSafe, `${label}.framing.safeZones.actionSafe`) : true,
        titleSafe: raw.framing.safeZones.titleSafe !== undefined ? assertBoolean(raw.framing.safeZones.titleSafe, `${label}.framing.safeZones.titleSafe`) : true,
        ruleOfThirds: raw.framing.safeZones.ruleOfThirds !== undefined ? assertBoolean(raw.framing.safeZones.ruleOfThirds, `${label}.framing.safeZones.ruleOfThirds`) : false,
        centerCross: raw.framing.safeZones.centerCross !== undefined ? assertBoolean(raw.framing.safeZones.centerCross, `${label}.framing.safeZones.centerCross`) : false,
      };
    }
    framing = { focalMm, aspectRatio, safeZones };
  }

  let tracking = { enabled: false, targetNodeId: '', mode: 'follow', offsetX: 0, offsetY: 0, damping: 0.25, pivotX: 0, pivotY: 0 };
  if (raw.tracking !== undefined && raw.tracking !== null) {
    assertObjectWithAllowedKeys(raw.tracking, TRACKING_KEYS, `${label}.tracking`);
    const mode = raw.tracking.mode !== undefined ? nfc(raw.tracking.mode).trim() : 'follow';
    if (!TRACKING_MODE_SET.has(mode)) {
      throw makeError(400, `${label}.tracking.mode must be one of ${ALLOWED_TRACKING_MODES.join(', ')}`);
    }
    const targetNodeId = raw.tracking.targetNodeId !== undefined ? nfc(raw.tracking.targetNodeId).trim().slice(0, 160) : '';
    if (FORBIDDEN_KEYS.has(targetNodeId)) {
      throw makeError(400, `Forbidden key "${targetNodeId}" in ${label}.tracking.targetNodeId`);
    }
    tracking = {
      enabled: raw.tracking.enabled !== undefined ? assertBoolean(raw.tracking.enabled, `${label}.tracking.enabled`) : false,
      targetNodeId,
      mode,
      offsetX: raw.tracking.offsetX !== undefined ? assertFiniteNumber(raw.tracking.offsetX, `${label}.tracking.offsetX`, { min: -20000, max: 20000 }) : 0,
      offsetY: raw.tracking.offsetY !== undefined ? assertFiniteNumber(raw.tracking.offsetY, `${label}.tracking.offsetY`, { min: -20000, max: 20000 }) : 0,
      damping: raw.tracking.damping !== undefined ? assertFiniteNumber(raw.tracking.damping, `${label}.tracking.damping`, { min: 0, max: 1 }) : 0.25,
      pivotX: raw.tracking.pivotX !== undefined ? assertFiniteNumber(raw.tracking.pivotX, `${label}.tracking.pivotX`, { min: -20000, max: 20000 }) : 0,
      pivotY: raw.tracking.pivotY !== undefined ? assertFiniteNumber(raw.tracking.pivotY, `${label}.tracking.pivotY`, { min: -20000, max: 20000 }) : 0,
    };
  }

  const keyframes = [];
  if (raw.keyframes !== undefined && raw.keyframes !== null) {
    if (!Array.isArray(raw.keyframes)) {
      throw makeError(400, `${label}.keyframes must be an array`);
    }
    if (raw.keyframes.length > MAX_KEYFRAMES_PER_CAMERA) {
      throw makeError(400, `${label}.keyframes exceeds max count (${MAX_KEYFRAMES_PER_CAMERA})`);
    }
    const seenKfIds = new Set();
    const seenKfFrames = new Set();
    for (let i = 0; i < raw.keyframes.length; i += 1) {
      const kf = validateCameraKeyframe(raw.keyframes[i], `${label}.keyframes[${i}]`);
      if (seenKfIds.has(kf.id)) {
        throw makeError(400, `Duplicate keyframe id "${kf.id}" in ${label}`);
      }
      if (seenKfFrames.has(kf.frame)) {
        throw makeError(400, `Duplicate keyframe frame ${kf.frame} in ${label}`);
      }
      seenKfIds.add(kf.id);
      seenKfFrames.add(kf.frame);
      keyframes.push(kf);
    }
    keyframes.sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
  }

  const camera3d = validateCamera3d(raw.camera3d, `${label}.camera3d`);

  return { id, name, enabled, projection, transform, framing, tracking, keyframes, camera3d };
}

export function validateCameraShot(raw, cameraIds, label = 'shot') {
  assertObjectWithAllowedKeys(raw, SHOT_KEYS, label);
  const id = assertSafeId(raw.id, `${label}.id`);
  const name = raw.name !== undefined ? nfc(raw.name).trim().slice(0, 80) : id;
  if (!name) {
    throw makeError(400, `${label}.name must be a non-empty string`);
  }
  const cameraId = assertSafeId(raw.cameraId, `${label}.cameraId`);
  if (cameraIds && !cameraIds.has(cameraId)) {
    throw makeError(400, `${label}.cameraId "${cameraId}" does not reference an existing camera`);
  }
  const startFrame = assertNonNegInt(raw.startFrame, `${label}.startFrame`);
  const endFrame = assertNonNegInt(raw.endFrame, `${label}.endFrame`);
  if (endFrame < startFrame) {
    throw makeError(400, `${label}.endFrame (${endFrame}) must be >= startFrame (${startFrame})`);
  }
  const transition = raw.transition !== undefined ? nfc(raw.transition).trim() : 'cut';
  if (!TRANSITION_SET.has(transition)) {
    throw makeError(400, `${label}.transition must be one of ${ALLOWED_SHOT_TRANSITIONS.join(', ')}`);
  }
  const transitionFrames = raw.transitionFrames !== undefined
    ? assertNonNegInt(raw.transitionFrames, `${label}.transitionFrames`, 3600)
    : (transition === 'cut' ? 0 : 24);
  const easing = raw.easing !== undefined ? assertEasingName(raw.easing, `${label}.easing`) : 'power3.inOut';
  return { id, name, cameraId, startFrame, endFrame, transition, transitionFrames, easing };
}

export function validateCameraSidecar(raw) {
  assertSafeKeysDeep(raw, 'camera sidecar');
  assertObjectWithAllowedKeys(raw, TOP_KEYS, 'camera sidecar');
  if (raw.schema !== undefined && raw.schema !== CAMERA_SCHEMA) {
    throw makeError(400, `Unsupported camera sidecar schema "${raw.schema}"; expected "${CAMERA_SCHEMA}"`);
  }
  const seq = raw.seq === undefined ? 0 : assertNonNegInt(raw.seq, 'camera.seq', Number.MAX_SAFE_INTEGER);
  const enabled = raw.enabled === undefined ? false : assertBoolean(raw.enabled, 'camera.enabled');

  const rawCameras = raw.cameras === undefined ? [] : raw.cameras;
  if (!Array.isArray(rawCameras)) {
    throw makeError(400, 'camera.cameras must be an array');
  }
  if (rawCameras.length > MAX_CAMERAS) {
    throw makeError(400, `camera.cameras exceeds max count (${MAX_CAMERAS})`);
  }
  const cameras = [];
  const camIds = new Set();
  for (let i = 0; i < rawCameras.length; i += 1) {
    const cam = validateCameraEntry(rawCameras[i], `cameras[${i}]`);
    if (camIds.has(cam.id)) {
      throw makeError(400, `Duplicate camera id "${cam.id}"`);
    }
    camIds.add(cam.id);
    cameras.push(cam);
  }

  let activeCameraId = null;
  if (cameras.length > 0) {
    if (raw.activeCameraId !== undefined && raw.activeCameraId !== null && raw.activeCameraId !== '') {
      const requested = assertSafeId(raw.activeCameraId, 'camera.activeCameraId');
      if (!camIds.has(requested)) {
        throw makeError(400, `camera.activeCameraId "${requested}" does not exist in cameras[]`);
      }
      activeCameraId = requested;
    } else {
      activeCameraId = cameras[0].id;
    }
  } else if (raw.activeCameraId !== undefined && raw.activeCameraId !== null && raw.activeCameraId !== '') {
    throw makeError(400, 'camera.activeCameraId must be null when cameras[] is empty');
  }

  const rawShots = raw.shots === undefined ? [] : raw.shots;
  if (!Array.isArray(rawShots)) {
    throw makeError(400, 'camera.shots must be an array');
  }
  if (rawShots.length > MAX_SHOTS) {
    throw makeError(400, `camera.shots exceeds max count (${MAX_SHOTS})`);
  }
  const shots = [];
  const shotIds = new Set();
  for (let i = 0; i < rawShots.length; i += 1) {
    const sh = validateCameraShot(rawShots[i], camIds, `shots[${i}]`);
    if (shotIds.has(sh.id)) {
      throw makeError(400, `Duplicate shot id "${sh.id}"`);
    }
    shotIds.add(sh.id);
    shots.push(sh);
  }
  shots.sort((a, b) => (a.startFrame - b.startFrame) || (a.endFrame - b.endFrame) || a.id.localeCompare(b.id));
  for (let i = 1; i < shots.length; i += 1) {
    if (shots[i].startFrame <= shots[i - 1].endFrame) {
      throw makeError(400, `Overlapping shots "${shots[i - 1].id}" (${shots[i - 1].startFrame}..${shots[i - 1].endFrame}) and "${shots[i].id}" (${shots[i].startFrame}..${shots[i].endFrame})`);
    }
  }

  return {
    schema: CAMERA_SCHEMA,
    seq,
    enabled,
    activeCameraId,
    cameras,
    shots,
  };
}

/**
 * Evaluate cubic Bézier curve point at parameter t (optionally clamped to [0, 1]).
 */
export function evalCubicBezier2D(p0, p1, p2, p3, t, opts = {}) {
  const u = opts.clampT === false ? t : clamp(t, 0, 1);
  const inv = 1 - u;
  const inv2 = inv * inv;
  const inv3 = inv2 * inv;
  const u2 = u * u;
  const u3 = u2 * u;
  return {
    x: normZero(inv3 * p0.x + 3 * inv2 * u * p1.x + 3 * inv * u2 * p2.x + u3 * p3.x),
    y: normZero(inv3 * p0.y + 3 * inv2 * u * p1.y + 3 * inv * u2 * p2.y + u3 * p3.y),
  };
}

/**
 * Pure deterministic keyframe path evaluator at integer/fractional frame.
 * Log-interpolates zoom, shortest-angle interpolates rotation, and evaluates cubic Bézier or linear (x, y).
 */
export function evaluateCameraPathAtFrame(camera, frame) {
  const baseTransform = camera?.transform || { x: 0, y: 0, zoom: 1, rotation: 0 };
  const kfs = Array.isArray(camera?.keyframes) ? camera.keyframes : [];
  if (kfs.length === 0) {
    return {
      x: normZero(baseTransform.x ?? 0),
      y: normZero(baseTransform.y ?? 0),
      zoom: clamp(baseTransform.zoom ?? 1, ZOOM_MIN, ZOOM_MAX),
      rotation: normZero(baseTransform.rotation ?? 0),
    };
  }

  // Always sort defensively so out-of-order callers stay deterministic
  const sorted = kfs.length === 1
    ? kfs
    : kfs.slice().sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));

  const f = Number.isFinite(frame) ? frame : 0;
  if (f <= sorted[0].frame) {
    return {
      x: normZero(sorted[0].x),
      y: normZero(sorted[0].y),
      zoom: clamp(sorted[0].zoom, ZOOM_MIN, ZOOM_MAX),
      rotation: normZero(sorted[0].rotation),
    };
  }
  const last = sorted[sorted.length - 1];
  if (f >= last.frame) {
    return {
      x: normZero(last.x),
      y: normZero(last.y),
      zoom: clamp(last.zoom, ZOOM_MIN, ZOOM_MAX),
      rotation: normZero(last.rotation),
    };
  }

  let k0 = sorted[0];
  let k1 = sorted[1];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (f >= sorted[i].frame && f <= sorted[i + 1].frame) {
      k0 = sorted[i];
      k1 = sorted[i + 1];
      break;
    }
  }

  if (k0.hold || k1.frame <= k0.frame) {
    return {
      x: normZero(k0.x),
      y: normZero(k0.y),
      zoom: clamp(k0.zoom, ZOOM_MIN, ZOOM_MAX),
      rotation: normZero(k0.rotation),
    };
  }

  const rawU = clamp((f - k0.frame) / (k1.frame - k0.frame), 0, 1);
  const easeFn = resolveEasing(k1.easing || k0.easing || 'power3.inOut');
  // Keep overshoot consistent across x, y, rotation, and zoom (only zoom clamps to [ZOOM_MIN, ZOOM_MAX]).
  const u = easeFn(rawU);

  let x;
  let y;
  if (k0.pathMode === 'bezier' || k1.pathMode === 'bezier') {
    const p0 = { x: k0.x, y: k0.y };
    const p1 = { x: k0.x + (k0.outHandle?.dx ?? 0), y: k0.y + (k0.outHandle?.dy ?? 0) };
    const p2 = { x: k1.x + (k1.inHandle?.dx ?? 0), y: k1.y + (k1.inHandle?.dy ?? 0) };
    const p3 = { x: k1.x, y: k1.y };
    const pt = evalCubicBezier2D(p0, p1, p2, p3, u, { clampT: false });
    x = pt.x;
    y = pt.y;
  } else {
    x = normZero(lerp(k0.x, k1.x, u));
    y = normZero(lerp(k0.y, k1.y, u));
  }

  const logZ0 = Math.log(Math.max(ZOOM_MIN, k0.zoom));
  const logZ1 = Math.log(Math.max(ZOOM_MIN, k1.zoom));
  const zoom = clamp(Math.exp(lerp(logZ0, logZ1, u)), ZOOM_MIN, ZOOM_MAX);
  const rotDelta = shortestAngleDelta(k0.rotation, k1.rotation);
  const rotation = normZero(k0.rotation + rotDelta * u);

  return { x, y, zoom, rotation };
}

/**
 * Sample deterministic trajectory polyline across a camera's keyframes for Stage overlay rendering.
 */
export function sampleCameraPathPolyline(camera, samplesPerSegment = 24) {
  const kfs = Array.isArray(camera?.keyframes) ? camera.keyframes : [];
  if (kfs.length === 0) return [];
  const sorted = kfs.slice().sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
  if (sorted.length === 1) {
    return [{
      frame: sorted[0].frame,
      x: sorted[0].x,
      y: sorted[0].y,
      zoom: sorted[0].zoom,
      rotation: sorted[0].rotation,
      segmentIndex: 0,
      isWaypoint: true,
      keyframeId: sorted[0].id,
    }];
  }
  const steps = Math.max(4, Math.min(128, Math.round(samplesPerSegment)));
  const out = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    const count = i === sorted.length - 2 ? steps : steps - 1;
    for (let s = 0; s <= count; s += 1) {
      const segU = s / steps;
      const frame = lerp(k0.frame, k1.frame, segU);
      if (k0.hold && s > 0 && s < steps) {
        out.push({
          frame,
          x: k0.x,
          y: k0.y,
          zoom: k0.zoom,
          rotation: k0.rotation,
          segmentIndex: i,
          isWaypoint: false,
          keyframeId: null,
        });
        continue;
      }
      const pt = evaluateCameraPathAtFrame(
        { transform: camera.transform, keyframes: [k0, k1] },
        frame,
      );
      const isStart = s === 0;
      const isEnd = s === steps;
      out.push({
        frame,
        x: pt.x,
        y: pt.y,
        zoom: pt.zoom,
        rotation: pt.rotation,
        segmentIndex: i,
        isWaypoint: isStart || isEnd,
        keyframeId: isStart ? k0.id : (isEnd ? k1.id : null),
      });
    }
  }
  return out;
}

/**
 * Built-in reusable camera movement preset generator.
 */
export function buildCameraPresetKeyframes(presetId, opts = {}) {
  const cleanId = nfc(presetId).trim();
  if (!PRESET_MAP.has(cleanId)) {
    throw makeError(400, `Unknown camera preset "${cleanId}". Valid presets: ${CAMERA_PRESETS.map((p) => p.id).join(', ')}`);
  }
  if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
    throw makeError(400, 'Preset options must be a plain object');
  }
  const safeOpts = opts || {};
  const startFrame = safeOpts.startFrame === undefined
    ? 0
    : assertNonNegInt(safeOpts.startFrame, 'preset.startFrame');
  const defDur = PRESET_MAP.get(cleanId).defaultDurationFrames;
  let endFrame;
  if (safeOpts.endFrame === undefined) {
    endFrame = startFrame + defDur;
    if (safeOpts.maxEndFrame !== undefined) {
      const maxEnd = assertNonNegInt(safeOpts.maxEndFrame, 'preset.maxEndFrame');
      endFrame = Math.min(endFrame, Math.max(startFrame + 1, maxEnd));
    }
  } else {
    endFrame = assertNonNegInt(safeOpts.endFrame, 'preset.endFrame');
    if (endFrame <= startFrame) {
      throw makeError(400, `preset.endFrame (${endFrame}) must be > preset.startFrame (${startFrame})`);
    }
  }
  const anchorX = safeOpts.anchorX === undefined
    ? 0
    : assertFiniteNumber(safeOpts.anchorX, 'preset.anchorX', { min: -50000, max: 50000 });
  const anchorY = safeOpts.anchorY === undefined
    ? 0
    : assertFiniteNumber(safeOpts.anchorY, 'preset.anchorY', { min: -50000, max: 50000 });
  const baseZoom = safeOpts.baseZoom === undefined
    ? 1
    : assertFiniteNumber(safeOpts.baseZoom, 'preset.baseZoom', { min: ZOOM_MIN, max: ZOOM_MAX });
  const midFrame = Math.round((startFrame + endFrame) * 0.5);
  const idPrefix = safeOpts.idPrefix ? assertSafeId(safeOpts.idPrefix, 'preset.idPrefix') : `kf_${cleanId.replace(/[^a-zA-Z0-9]/g, '_')}`;

  switch (cleanId) {
    case 'editorial-push':
      return {
        projection: '2d',
        keyframes: [
          validateCameraKeyframe({
            id: `${idPrefix}_1`,
            frame: startFrame,
            x: roundNum(anchorX),
            y: roundNum(anchorY),
            zoom: roundNum(baseZoom),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'linear',
          }),
          validateCameraKeyframe({
            id: `${idPrefix}_2`,
            frame: endFrame,
            x: roundNum(anchorX),
            y: roundNum(anchorY - 12),
            zoom: roundNum(clamp(baseZoom * 1.18, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'linear',
          }),
        ],
      };

    case 'reveal-pan':
      return {
        projection: '2d',
        keyframes: [
          validateCameraKeyframe({
            id: `${idPrefix}_1`,
            frame: startFrame,
            x: roundNum(anchorX - 240),
            y: roundNum(anchorY),
            zoom: roundNum(clamp(baseZoom * 1.12, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'linear',
          }),
          validateCameraKeyframe({
            id: `${idPrefix}_2`,
            frame: endFrame,
            x: roundNum(anchorX + 240),
            y: roundNum(anchorY),
            zoom: roundNum(clamp(baseZoom * 1.12, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'linear',
          }),
        ],
      };

    case 'equation-zoom':
      return {
        projection: '2d',
        keyframes: [
          validateCameraKeyframe({
            id: `${idPrefix}_1`,
            frame: startFrame,
            x: roundNum(anchorX),
            y: roundNum(anchorY),
            zoom: roundNum(baseZoom),
            rotation: 0,
            easing: 'power3.out',
            pathMode: 'linear',
          }),
          validateCameraKeyframe({
            id: `${idPrefix}_2`,
            frame: endFrame,
            x: roundNum(anchorX),
            y: roundNum(anchorY - 36),
            zoom: roundNum(clamp(baseZoom * 1.65, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.out',
            pathMode: 'linear',
          }),
        ],
      };

    case 'overview-pullback':
      return {
        projection: '2d',
        keyframes: [
          validateCameraKeyframe({
            id: `${idPrefix}_1`,
            frame: startFrame,
            x: roundNum(anchorX),
            y: roundNum(anchorY - 24),
            zoom: roundNum(clamp(baseZoom * 1.48, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'linear',
          }),
          validateCameraKeyframe({
            id: `${idPrefix}_2`,
            frame: endFrame,
            x: roundNum(anchorX),
            y: roundNum(anchorY),
            zoom: roundNum(clamp(baseZoom * 0.92, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'linear',
          }),
        ],
      };

    case 'dolly-track':
      return {
        projection: '2d',
        keyframes: [
          validateCameraKeyframe({
            id: `${idPrefix}_1`,
            frame: startFrame,
            x: roundNum(anchorX - 280),
            y: roundNum(anchorY + 80),
            zoom: roundNum(baseZoom),
            rotation: -0.02,
            easing: 'power3.inOut',
            pathMode: 'bezier',
            outHandle: { dx: 110, dy: -160 },
          }),
          validateCameraKeyframe({
            id: `${idPrefix}_2`,
            frame: midFrame,
            x: roundNum(anchorX),
            y: roundNum(anchorY - 60),
            zoom: roundNum(clamp(baseZoom * 1.24, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'bezier',
            inHandle: { dx: -110, dy: -30 },
            outHandle: { dx: 110, dy: -30 },
          }),
          validateCameraKeyframe({
            id: `${idPrefix}_3`,
            frame: endFrame,
            x: roundNum(anchorX + 280),
            y: roundNum(anchorY + 80),
            zoom: roundNum(baseZoom),
            rotation: 0.02,
            easing: 'power3.inOut',
            pathMode: 'bezier',
            inHandle: { dx: -110, dy: -160 },
          }),
        ],
      };

    case 'orbit-3d-preview':
      return {
        projection: 'perspective3d',
        keyframes: [
          validateCameraKeyframe({
            id: `${idPrefix}_1`,
            frame: startFrame,
            x: roundNum(anchorX - 180),
            y: roundNum(anchorY),
            zoom: roundNum(baseZoom),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'bezier',
            outHandle: { dx: 90, dy: -120 },
          }),
          validateCameraKeyframe({
            id: `${idPrefix}_2`,
            frame: endFrame,
            x: roundNum(anchorX + 180),
            y: roundNum(anchorY),
            zoom: roundNum(clamp(baseZoom * 1.1, ZOOM_MIN, ZOOM_MAX)),
            rotation: 0,
            easing: 'power3.inOut',
            pathMode: 'bezier',
            inHandle: { dx: -90, dy: -120 },
          }),
        ],
        camera3d: validateCamera3d({
          controlMode: 'orbit',
          pos3d: [6.8, -6.8, 3.6],
          target3d: [0, 0, 0],
          up3d: [0, 0, 1],
          fovDeg: 40,
          near: 0.25,
          far: 500,
          orbit: {
            azimuthDeg: -35,
            elevationDeg: 24,
            distance: 9.5,
          },
        }),
      };

    default:
      throw makeError(400, `Unknown camera preset "${cleanId}"`);
  }
}

export function findStageNodeById(stage, targetNodeId) {
  const cleanId = nfc(targetNodeId).trim();
  if (!stage || !cleanId) return null;
  const seen = new WeakSet();
  const walk = (node) => {
    if (!node || seen.has(node)) return null;
    seen.add(node);
    const id1 = nfc(node.id).trim();
    const id2 = nfc(node.meta?.fremion?.nodeId).trim();
    if (id1 === cleanId || id2 === cleanId) return node;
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

export function collectStageCamera3dNodes(stage) {
  const out = [];
  if (!stage) return out;
  const seen = new WeakSet();
  const walk = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (node.camera3d && typeof node.camera3d === 'object' && typeof node.camera3d.setCameraOrientation === 'function') {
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

export function collectStageTargetNodes(stage) {
  const out = [];
  if (!stage) return out;
  const seen = new WeakSet();
  const walk = (node, groupName) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    const id = nfc(node.id).trim();
    if (id && id !== 'stage_root' && id !== 'stage_hud') {
      out.push({
        id,
        label: nfc(node.meta?.label || node.text || node.constructor?.name || id).trim().slice(0, 60),
        type: node.constructor?.name || 'Node',
        group: groupName,
      });
    }
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) walk(pn, groupName);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch, groupName);
    }
  };
  walk(stage.root, 'root');
  walk(stage.hud, 'hud');
  return out;
}

function getNodeWorldCenter(node) {
  if (!node || typeof node !== 'object') return null;
  if (typeof node.getWorldBounds === 'function') {
    const wb = node.getWorldBounds();
    if (wb && Number.isFinite(wb.x) && Number.isFinite(wb.y)) {
      return {
        x: normZero(wb.x + (Number.isFinite(wb.width) ? wb.width * 0.5 : 0)),
        y: normZero(wb.y + (Number.isFinite(wb.height) ? wb.height * 0.5 : 0)),
      };
    }
  }
  if (typeof node.getWorldPosition === 'function') {
    const wp = node.getWorldPosition();
    if (wp && Number.isFinite(wp.x) && Number.isFinite(wp.y)) {
      return { x: normZero(wp.x), y: normZero(wp.y) };
    }
  }
  if (Number.isFinite(node.x) && Number.isFinite(node.y)) {
    return { x: normZero(node.x), y: normZero(node.y) };
  }
  return null;
}

/**
 * Deterministic target tracking evaluator.
 * Zero mutable state / zero frame-order accumulators: seeking forward or backward to any integer `frame`
 * always yields bit-identical coordinates!
 */
export function evaluateTargetTracking(stage, tracking, baseState, frame, opts = {}) {
  if (!tracking || !tracking.enabled || !tracking.targetNodeId) {
    return { ...baseState, tracked: false };
  }
  const sampleAt = typeof opts.sampleTargetPosAtFrame === 'function' ? opts.sampleTargetPosAtFrame : null;
  const resolveCurrentPos = () => {
    if (sampleAt) {
      const p = sampleAt(tracking.targetNodeId, frame);
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
    }
    const node = findStageNodeById(stage, tracking.targetNodeId);
    return getNodeWorldCenter(node);
  };

  const currPos = resolveCurrentPos();
  if (!currPos) {
    return { ...baseState, tracked: false };
  }

  const desiredX = normZero(currPos.x + (tracking.offsetX ?? 0));
  const desiredY = normZero(currPos.y + (tracking.offsetY ?? 0));
  const damping = clamp(Number.isFinite(tracking.damping) ? tracking.damping : 0, 0, 1);

  if (tracking.mode === 'lock') {
    return {
      ...baseState,
      x: desiredX,
      y: desiredY,
      tracked: true,
    };
  }

  if (tracking.mode === 'lookAt') {
    const dx = desiredX - (baseState.x + (tracking.pivotX ?? 0));
    const dy = desiredY - (baseState.y + (tracking.pivotY ?? 0));
    if (Math.hypot(dx, dy) < 1e-6) {
      return { ...baseState, tracked: true };
    }
    const lookAngle = Math.atan2(dy, dx);
    const blend = clamp(1 - damping * 0.85, 0.05, 1);
    const nextRot = normZero(baseState.rotation + shortestAngleDelta(baseState.rotation, lookAngle) * blend);
    return {
      ...baseState,
      rotation: nextRot,
      tracked: true,
    };
  }

  // 'follow' mode: deterministic windowed EMA when sampleAt callback exists and damping > 0
  if (sampleAt && damping > 0) {
    const windowSize = Math.max(1, Math.min(24, Math.round(damping * 20)));
    const alpha = 1 - clamp(damping * 0.9, 0, 0.92);
    let weightSum = 0;
    let sumX = 0;
    let sumY = 0;
    const startF = Math.max(0, Math.round(frame) - windowSize);
    const endF = Math.max(0, Math.round(frame));
    for (let f = endF; f >= startF; f -= 1) {
      const p = sampleAt(tracking.targetNodeId, f);
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const age = endF - f;
      const w = Math.pow(1 - alpha, age);
      sumX += (p.x + (tracking.offsetX ?? 0)) * w;
      sumY += (p.y + (tracking.offsetY ?? 0)) * w;
      weightSum += w;
    }
    if (weightSum > 0) {
      return {
        ...baseState,
        x: normZero(sumX / weightSum),
        y: normZero(sumY / weightSum),
        tracked: true,
      };
    }
  }

  if (damping <= 0) {
    return {
      ...baseState,
      x: desiredX,
      y: desiredY,
      tracked: true,
    };
  }

  const followBlend = clamp(1 - damping * 0.85, 0.05, 1);
  return {
    ...baseState,
    x: normZero(lerp(baseState.x, desiredX, followBlend)),
    y: normZero(lerp(baseState.y, desiredY, followBlend)),
    tracked: true,
  };
}

/**
 * Determine which camera and shot transition are active at integer `frame`.
 * Gap hold behavior:
 * - Before the first shot: falls back to `doc.activeCameraId`
 * - In a gap between shots or after the last shot: holds the previous shot's camera
 */
export function resolveActiveCameraAtFrame(doc, frame) {
  const cameras = Array.isArray(doc?.cameras) ? doc.cameras : [];
  if (cameras.length === 0) {
    return { primaryCamera: null, fromCamera: null, activeShot: null, transitionProgress: 1 };
  }
  const byId = new Map(cameras.map((c) => [c.id, c]));
  const fallbackCam = byId.get(doc.activeCameraId) || cameras.find((c) => c.enabled) || cameras[0];
  const shots = Array.isArray(doc?.shots) ? doc.shots : [];
  const f = Number.isFinite(frame) ? frame : 0;

  let activeIdx = -1;
  let lastPriorIdx = -1;
  for (let i = 0; i < shots.length; i += 1) {
    const sh = shots[i];
    if (f >= sh.startFrame && f <= sh.endFrame) {
      activeIdx = i;
      break;
    }
    if (sh.endFrame < f) {
      lastPriorIdx = i;
    }
  }

  if (activeIdx === -1) {
    const holdShot = lastPriorIdx >= 0 ? shots[lastPriorIdx] : null;
    const holdCam = holdShot ? (byId.get(holdShot.cameraId) || fallbackCam) : fallbackCam;
    return { primaryCamera: holdCam, fromCamera: null, activeShot: null, transitionProgress: 1 };
  }

  const activeShot = shots[activeIdx];
  const primaryCamera = byId.get(activeShot.cameraId) || fallbackCam;
  const prevShot = activeIdx > 0 ? shots[activeIdx - 1] : null;
  const fromCamera = prevShot ? (byId.get(prevShot.cameraId) || null) : null;

  if (
    activeShot.transition !== 'cut'
    && activeShot.transitionFrames > 0
    && fromCamera
    && fromCamera.id !== primaryCamera.id
  ) {
    const elapsed = f - activeShot.startFrame;
    if (elapsed < activeShot.transitionFrames) {
      const rawU = clamp(elapsed / activeShot.transitionFrames, 0, 1);
      const easeFn = resolveEasing(activeShot.easing || 'power3.inOut');
      const progress = clamp(easeFn(rawU), 0, 1);
      return { primaryCamera, fromCamera, activeShot, transitionProgress: progress };
    }
  }

  return { primaryCamera, fromCamera: null, activeShot, transitionProgress: 1 };
}

function interpolateCamera3d(a, b, u, controlModeOverride = null) {
  if (!a && !b) return createDefaultCamera3d();
  if (!a) return b;
  if (!b) return a;
  return {
    controlMode: controlModeOverride || b.controlMode,
    pos3d: [
      normZero(lerp(a.pos3d[0], b.pos3d[0], u)),
      normZero(lerp(a.pos3d[1], b.pos3d[1], u)),
      normZero(lerp(a.pos3d[2], b.pos3d[2], u)),
    ],
    target3d: [
      normZero(lerp(a.target3d[0], b.target3d[0], u)),
      normZero(lerp(a.target3d[1], b.target3d[1], u)),
      normZero(lerp(a.target3d[2], b.target3d[2], u)),
    ],
    up3d: [
      normZero(lerp(a.up3d[0], b.up3d[0], u)),
      normZero(lerp(a.up3d[1], b.up3d[1], u)),
      normZero(lerp(a.up3d[2], b.up3d[2], u)),
    ],
    fovDeg: clamp(lerp(a.fovDeg, b.fovDeg, u), FOV_MIN_DEG, FOV_MAX_DEG),
    near: clamp(lerp(a.near, b.near, u), NEAR_MIN, NEAR_MAX),
    far: Math.max(lerp(a.far, b.far, u), lerp(a.near, b.near, u) + 0.05),
    orbit: {
      azimuthDeg: normZero(lerp(a.orbit.azimuthDeg, b.orbit.azimuthDeg, u)),
      elevationDeg: clamp(lerp(a.orbit.elevationDeg, b.orbit.elevationDeg, u), -89.5, 89.5),
      distance: Math.max(0.1, lerp(a.orbit.distance, b.orbit.distance, u)),
    },
  };
}

/**
 * Full deterministic evaluation of a validated camera sidecar at integer `frame`.
 */
export function evaluateCameraSidecarAtFrame(stage, doc, frame, opts = {}) {
  if (!doc || typeof doc !== 'object') {
    return { active: false };
  }
  const safeDoc = doc.schema === CAMERA_SCHEMA && Array.isArray(doc.cameras)
    ? doc
    : validateCameraSidecar(doc);

  if (!safeDoc.enabled || safeDoc.cameras.length === 0) {
    return { active: false };
  }

  const f = Number.isFinite(frame) ? frame : 0;
  const { primaryCamera, fromCamera, activeShot, transitionProgress } = resolveActiveCameraAtFrame(safeDoc, f);
  if (!primaryCamera || !primaryCamera.enabled) {
    return { active: false };
  }

  const evalSingle = (cam) => {
    const pathPose = evaluateCameraPathAtFrame(cam, f);
    const tracked = evaluateTargetTracking(stage, cam.tracking, pathPose, f, opts);
    return {
      x: tracked.x,
      y: tracked.y,
      zoom: tracked.zoom,
      rotation: tracked.rotation,
      tracked: tracked.tracked,
    };
  };

  let pose = evalSingle(primaryCamera);
  let cam3d = primaryCamera.camera3d;
  let effectiveProjection = primaryCamera.projection;

  if (fromCamera && fromCamera.enabled && transitionProgress < 1 && activeShot) {
    const prevPose = evalSingle(fromCamera);
    const u = transitionProgress;
    const mode = activeShot.transition;
    const smoothTail = (val) => {
      const s = clamp((val - 0.75) / 0.25, 0, 1);
      return s * s * (3 - 2 * s);
    };
    const smoothStep = (val) => {
      const s = clamp(val, 0, 1);
      return s * s * (3 - 2 * s);
    };

    let posU = u;
    let zoomU = u;
    let rotU = u;
    if (mode === 'dolly') {
      // Distinct dolly curve: smooth S-curve lateral travel while zoom leads smoothly forward
      posU = smoothStep(u);
      zoomU = Math.pow(clamp(u, 0, 1), 0.65);
      rotU = smoothStep(u);
    } else if (mode === 'pan') {
      // Pan smoothly settles zoom over the final quarter (no frame-0 jump)
      zoomU = smoothTail(u);
    } else if (mode === 'zoom') {
      // Zoom smoothly settles x/y/rotation over the final quarter (no frame-0 jump)
      posU = smoothTail(u);
      rotU = smoothTail(u);
    }

    const nextX = normZero(lerp(prevPose.x, pose.x, posU));
    const nextY = normZero(lerp(prevPose.y, pose.y, posU));
    const logZ0 = Math.log(Math.max(ZOOM_MIN, prevPose.zoom));
    const logZ1 = Math.log(Math.max(ZOOM_MIN, pose.zoom));
    const nextZoom = clamp(Math.exp(lerp(logZ0, logZ1, zoomU)), ZOOM_MIN, ZOOM_MAX);
    const nextRot = normZero(prevPose.rotation + shortestAngleDelta(prevPose.rotation, pose.rotation) * rotU);
    pose = { x: nextX, y: nextY, zoom: nextZoom, rotation: nextRot, tracked: pose.tracked };

    // On mixed 3D <-> 2D non-cut transitions, keep the 3D seam smoothly interpolated across (0, 1)
    // using the stage's snapshotted base camera3d (when provided) for the 2D side so neither end snaps.
    const fromIs2d = fromCamera.projection === '2d';
    const toIs2d = primaryCamera.projection === '2d';
    const fromC3 = fromIs2d && !toIs2d && opts.baseCamera3d ? opts.baseCamera3d : fromCamera.camera3d;
    const toC3 = toIs2d && !fromIs2d && opts.baseCamera3d ? opts.baseCamera3d : primaryCamera.camera3d;
    if (!fromIs2d && toIs2d) {
      effectiveProjection = fromCamera.projection;
    }
    const modeOverride = (!fromIs2d && toIs2d)
      ? fromCamera.camera3d.controlMode
      : ((fromIs2d && !toIs2d) ? primaryCamera.camera3d.controlMode : null);
    cam3d = interpolateCamera3d(fromC3, toC3, u, modeOverride);
  }

  return {
    active: true,
    cameraId: primaryCamera.id,
    cameraName: primaryCamera.name,
    shotId: activeShot?.id ?? null,
    shotName: activeShot?.name ?? null,
    transitionProgress,
    projection: primaryCamera.projection,
    effectiveProjection,
    x: pose.x,
    y: pose.y,
    zoom: pose.zoom,
    rotation: pose.rotation,
    tracked: pose.tracked,
    focalMm: primaryCamera.framing.focalMm,
    aspectRatio: primaryCamera.framing.aspectRatio,
    safeZones: { ...primaryCamera.framing.safeZones },
    camera3d: {
      controlMode: cam3d.controlMode,
      pos3d: [...cam3d.pos3d],
      target3d: [...cam3d.target3d],
      up3d: [...cam3d.up3d],
      fovDeg: cam3d.fovDeg,
      near: cam3d.near,
      far: cam3d.far,
      orbit: { ...cam3d.orbit },
    },
  };
}

/**
 * Snapshot baseline `stage.camera` and any `Viewport3D.camera3d` states before first sidecar mutation.
 * Prefers `_initialState` when present so live tweened poses never corrupt the base snapshot.
 */
export function snapshotStageCameraBase(stage) {
  if (!stage) return null;
  if (stage.camera && !BASE_CAMERA_SNAPSHOTS.has(stage.camera)) {
    const cam = stage.camera;
    const src = cam._initialState && typeof cam._initialState === 'object' ? cam._initialState : cam;
    const snap = {
      x: src.x,
      y: src.y,
      zoom: src.zoom,
      rotation: src.rotation,
      hasLockedPose: Boolean(cam._lockedPose),
      lockedPose: cam._lockedPose ? { ...cam._lockedPose } : null,
    };
    BASE_CAMERA_SNAPSHOTS.set(cam, snap);
  }
  const nodes3d = collectStageCamera3dNodes(stage);
  for (const node of nodes3d) {
    const cam3d = node.camera3d;
    if (!BASE_CAM3D_SNAPSHOTS.has(cam3d)) {
      const src = cam3d._initialState && typeof cam3d._initialState === 'object' ? cam3d._initialState : cam3d;
      BASE_CAM3D_SNAPSHOTS.set(cam3d, {
        projection: src.projection,
        phi: src.phi,
        theta: src.theta,
        gamma: src.gamma,
        distance: src.distance,
        nearClip: src.nearClip,
        focalLength: src.focalLength,
        zoom: src.zoom,
        target: Array.isArray(src.target) ? [...src.target] : [0, 0, 0],
      });
    }
  }
  return BASE_CAMERA_SNAPSHOTS.get(stage.camera) ?? null;
}

function restoreStageCamera3dBase(stage) {
  if (!stage) return false;
  let restored = false;
  const nodes3d = collectStageCamera3dNodes(stage);
  for (const node of nodes3d) {
    const cam3d = node.camera3d;
    if (!BASE_CAM3D_SNAPSHOTS.has(cam3d)) continue;
    const snap = BASE_CAM3D_SNAPSHOTS.get(cam3d);
    cam3d.projection = snap.projection;
    cam3d.phi = snap.phi;
    cam3d.theta = snap.theta;
    cam3d.gamma = snap.gamma;
    cam3d.nearClip = snap.nearClip;
    cam3d.distance = Math.max(snap.distance, snap.nearClip + 0.05);
    cam3d.focalLength = snap.focalLength;
    cam3d.zoom = snap.zoom;
    cam3d.target = [...snap.target];
    if (typeof node.invalidateBounds === 'function') {
      node.invalidateBounds();
    }
    BASE_CAM3D_SNAPSHOTS.delete(cam3d);
    restored = true;
  }
  return restored;
}

/**
 * Restore original `stage.camera` and any `Viewport3D.camera3d` states snapshotted prior to sidecar override.
 * Does NOT mutate `_initialState` snapshots.
 */
export function restoreStageCameraBase(stage) {
  if (!stage) return false;
  let restored = false;
  const cam = stage.camera;
  if (cam && BASE_CAMERA_SNAPSHOTS.has(cam)) {
    const snap = BASE_CAMERA_SNAPSHOTS.get(cam);
    cam.x = snap.x;
    cam.y = snap.y;
    cam.zoom = snap.zoom;
    cam.rotation = snap.rotation;
    if (snap.hasLockedPose && cam._lockedPose && snap.lockedPose) {
      Object.assign(cam._lockedPose, snap.lockedPose);
    }
    BASE_CAMERA_SNAPSHOTS.delete(cam);
    restored = true;
  }
  if (restoreStageCamera3dBase(stage)) {
    restored = true;
  }
  SIDECAR_ACTIVE_STAGES.delete(stage);
  return restored;
}

/**
 * Restore base camera state ONLY if the sidecar was active on the previous frame.
 * Safe to call before `comp.evaluate(frame)` so inactive frames never clobber tweens.
 */
export function restoreStageCameraBaseIfActive(stage) {
  if (!stage || !SIDECAR_ACTIVE_STAGES.get(stage)) return false;
  return restoreStageCameraBase(stage);
}

function snapshotToCamera3dSpec(snap, refHalfHeightPx = LAYOUT.height * 0.5, scalePx = 85) {
  const phi = Number.isFinite(snap.phi) ? snap.phi : Math.PI * 0.5;
  const theta = Number.isFinite(snap.theta) ? snap.theta : 0;
  const dist = Math.max(NEAR_MIN + 0.05, Number.isFinite(snap.distance) ? snap.distance : 8);
  const target = Array.isArray(snap.target) && snap.target.length === 3 ? [...snap.target] : [0, 0, 0];
  const sinPhi = Math.sin(phi);
  const pos3d = [
    normZero(target[0] + dist * sinPhi * Math.cos(theta)),
    normZero(target[1] + dist * sinPhi * Math.sin(theta)),
    normZero(target[2] + dist * Math.cos(phi)),
  ];
  const focalLength = Number.isFinite(snap.focalLength) && snap.focalLength > 0 ? snap.focalLength : 8;
  const tanHalf = clamp((refHalfHeightPx / Math.max(1, scalePx)) / focalLength, 0.04, 10);
  const fovDeg = clamp((2 * Math.atan(tanHalf) * 180) / Math.PI, FOV_MIN_DEG, FOV_MAX_DEG);
  const near = clamp(Number.isFinite(snap.nearClip) ? snap.nearClip : 0.25, NEAR_MIN, NEAR_MAX);
  return {
    controlMode: 'orbit',
    pos3d,
    target3d: target,
    up3d: [0, 0, 1],
    fovDeg,
    near,
    far: Math.max(500, near + 1),
    orbit: {
      azimuthDeg: normZero((theta * 180) / Math.PI),
      elevationDeg: clamp(90 - (phi * 180) / Math.PI, -89.5, 89.5),
      distance: dist,
    },
  };
}

function applyCamera3dSeam(stage, evaluated) {
  const nodes3d = collectStageCamera3dNodes(stage);
  if (nodes3d.length === 0) return { applied3dCount: 0, fallback2d: true };

  const c3 = evaluated.camera3d;
  const seamProj = evaluated.effectiveProjection || evaluated.projection;
  const targetProjection = seamProj === 'orthographic3d' ? 'orthographic' : 'perspective';
  const refHalfHeightPx = (stage.height || LAYOUT.height) * 0.5;
  const fovRad = (clamp(c3.fovDeg, FOV_MIN_DEG, FOV_MAX_DEG) * Math.PI) / 180;
  const tanHalf = Math.max(0.05, Math.tan(fovRad * 0.5));

  for (const node of nodes3d) {
    const cam3d = node.camera3d;
    const scalePx = Number.isFinite(cam3d.scalePx) && cam3d.scalePx > 0 ? cam3d.scalePx : 85;
    const focalLength = Math.max(0.5, (refHalfHeightPx / scalePx) / tanHalf);
    const nearClip = Math.max(NEAR_MIN, c3.near);

    cam3d.projection = targetProjection;
    cam3d.nearClip = nearClip;
    cam3d.focalLength = focalLength;

    if (c3.controlMode === 'position') {
      const dx = c3.pos3d[0] - c3.target3d[0];
      const dy = c3.pos3d[1] - c3.target3d[1];
      const dz = c3.pos3d[2] - c3.target3d[2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= nearClip + 0.01) {
        // Degenerate eye==target / inside near clip: reset deterministically to canonical pose
        cam3d.setCameraOrientation({
          phi: Math.PI * 0.5,
          theta: 0,
          gamma: 0,
          distance: Math.max(nearClip + 0.5, 1),
          focalLength,
          target: c3.target3d,
        });
      } else {
        const horiz = Math.hypot(dx / dist, dy / dist);
        if (horiz <= 1e-12) {
          // Gimbal pole singularity: seed theta = 0 BEFORE lookAt so theta & gamma stay bit-identical
          cam3d.theta = 0;
        }
        cam3d.lookAt(c3.target3d, { eye: c3.pos3d, up: c3.up3d });
        if (horiz <= 1e-12) {
          cam3d.theta = 0;
        }
      }
    } else {
      const phi = normZero(((90 - c3.orbit.elevationDeg) * Math.PI) / 180);
      const theta = normZero((c3.orbit.azimuthDeg * Math.PI) / 180);
      const distance = Math.max(nearClip + 0.05, c3.orbit.distance);
      cam3d.setCameraOrientation({
        phi,
        theta,
        gamma: 0,
        distance,
        focalLength,
        target: c3.target3d,
      });
    }

    if (typeof node.invalidateBounds === 'function') {
      node.invalidateBounds();
    }
  }
  return { applied3dCount: nodes3d.length, fallback2d: false };
}

/**
 * Apply validated camera sidecar deterministically to `stage.camera` (and `Viewport3D.camera3d` if present).
 * Never mutates `_initialState` snapshots. Returns honest `skippedReason: 'multi-camera'` on MultiCamera rigs.
 */
export function applyCameraSidecar(stage, doc, frame = 0, opts = {}) {
  if (!stage) return { active: false, applied3dCount: 0, fallback2d: true };
  if (!doc || typeof doc !== 'object') {
    restoreStageCameraBaseIfActive(stage);
    return { active: false, applied3dCount: 0, fallback2d: true };
  }

  if (stage.camera?.isMultiCamera === true) {
    restoreStageCameraBaseIfActive(stage);
    return { active: false, skippedReason: 'multi-camera', applied3dCount: 0, fallback2d: true };
  }

  const nodes3d = doc.enabled ? collectStageCamera3dNodes(stage) : [];
  let baseCamera3d = opts.baseCamera3d || null;
  if (!baseCamera3d && nodes3d.length > 0) {
    const cam3d = nodes3d[0].camera3d;
    const snap = BASE_CAM3D_SNAPSHOTS.get(cam3d)
      || (cam3d._initialState && typeof cam3d._initialState === 'object' ? cam3d._initialState : cam3d);
    const scalePx = Number.isFinite(cam3d.scalePx) && cam3d.scalePx > 0 ? cam3d.scalePx : 85;
    baseCamera3d = snapshotToCamera3dSpec(snap, (stage.height || LAYOUT.height) * 0.5, scalePx);
  }

  let sampledPast = false;
  const wrappedOpts = typeof opts.sampleTargetPosAtFrame === 'function'
    ? {
        ...opts,
        ...(baseCamera3d ? { baseCamera3d } : {}),
        sampleTargetPosAtFrame: (nodeId, f) => {
          if (f !== frame) sampledPast = true;
          return opts.sampleTargetPosAtFrame(nodeId, f);
        },
      }
    : (baseCamera3d ? { ...opts, baseCamera3d } : opts);

  let evaluated;
  try {
    evaluated = evaluateCameraSidecarAtFrame(stage, doc, frame, wrappedOpts);
  } finally {
    if (sampledPast && typeof opts.afterSample === 'function') {
      opts.afterSample();
    }
  }

  if (!evaluated.active) {
    restoreStageCameraBaseIfActive(stage);
    return { active: false, applied3dCount: 0, fallback2d: true };
  }

  snapshotStageCameraBase(stage);
  SIDECAR_ACTIVE_STAGES.set(stage, true);

  const cam = stage.camera;
  if (cam && !cam.isMultiCamera && typeof cam.getTransformMatrix === 'function') {
    cam.x = evaluated.x;
    cam.y = evaluated.y;
    cam.zoom = evaluated.zoom;
    cam.rotation = evaluated.rotation;
    if (cam._lockedPose && typeof cam._lockedPose === 'object') {
      cam._lockedPose.x = evaluated.x;
      cam._lockedPose.y = evaluated.y;
      cam._lockedPose.zoom = evaluated.zoom;
      cam._lockedPose.rotation = evaluated.rotation;
    }
  }

  let seamResult = { applied3dCount: 0, fallback2d: true };
  if ((evaluated.effectiveProjection || evaluated.projection) !== '2d') {
    seamResult = applyCamera3dSeam(stage, evaluated);
  } else {
    restoreStageCamera3dBase(stage);
  }

  return { ...evaluated, ...seamResult };
}

/**
 * Deterministic helper shared by Studio & Headless Renderer to evaluate a camera sidecar
 * with true windowed `follow` EMA sampling on `comp.evaluate(f, compCtx)`.
 * Restores `comp.evaluate(frame, compCtx)` strictly once if any historical frame was sampled.
 */
export function applyCameraSidecarWithSampling(stage, doc, frame, comp, compCtx, opts = {}) {
  if (!comp || typeof comp.evaluate !== 'function' || !compCtx) {
    return applyCameraSidecar(stage, doc, frame, opts);
  }
  const cache = new Map();
  let currentEvalFrame = frame;
  let sampledOtherFrame = false;
  const sampleTargetPosAtFrame = (nodeId, f) => {
    const key = `${nodeId}@${f}`;
    if (cache.has(key)) return cache.get(key);
    if (f !== currentEvalFrame) {
      comp.evaluate(f, compCtx);
      currentEvalFrame = f;
      if (f !== frame) sampledOtherFrame = true;
    }
    const node = findStageNodeById(stage, nodeId);
    const pos = getNodeWorldCenter(node);
    cache.set(key, pos);
    return pos;
  };
  return applyCameraSidecar(stage, doc, frame, {
    ...opts,
    sampleTargetPosAtFrame,
    afterSample: () => {
      if (sampledOtherFrame || currentEvalFrame !== frame) {
        comp.evaluate(frame, compCtx);
        currentEvalFrame = frame;
        if (typeof opts.afterRestore === 'function') opts.afterRestore();
      }
    },
  });
}

/**
 * Merge partial camera sidecar patch cleanly into current doc (returns validated doc with seq + 1).
 */
export function mergeCameraPatch(currentDoc, patch) {
  const base = cloneCameraSidecar(currentDoc || createDefaultCameraSidecar(0));
  if (!isPlainObject(patch)) {
    throw makeError(400, 'Camera patch must be a plain object');
  }
  assertSafeKeysDeep(patch, 'camera patch');
  const allowedPatchTop = new Set(['enabled', 'activeCameraId', 'cameras', 'shots', 'camera']);
  for (const k of Object.keys(patch)) {
    if (!allowedPatchTop.has(k)) {
      throw makeError(400, `Unknown patch key "${k}"`);
    }
  }

  if (patch.enabled !== undefined) base.enabled = assertBoolean(patch.enabled, 'patch.enabled');
  if (patch.cameras !== undefined) {
    if (!Array.isArray(patch.cameras)) throw makeError(400, 'patch.cameras must be an array');
    base.cameras = patch.cameras;
  }
  if (patch.activeCameraId !== undefined) base.activeCameraId = patch.activeCameraId;
  if (patch.shots !== undefined) {
    if (!Array.isArray(patch.shots)) throw makeError(400, 'patch.shots must be an array');
    base.shots = patch.shots;
  }

  // Convenience patch for active/specified single camera object
  if (patch.camera !== undefined) {
    if (!isPlainObject(patch.camera)) {
      throw makeError(400, 'patch.camera must be a plain object');
    }
    const targetId = patch.camera.id !== undefined ? assertSafeId(patch.camera.id, 'patch.camera.id') : base.activeCameraId;
    const idx = base.cameras.findIndex((c) => c.id === targetId);
    if (idx === -1) {
      throw makeError(404, `Camera "${targetId}" not found`);
    }
    const existing = base.cameras[idx];
    const cp = patch.camera;
    const allowedCamPatch = new Set(['id', 'name', 'enabled', 'projection', 'transform', 'framing', 'tracking', 'keyframes', 'camera3d']);
    for (const ck of Object.keys(cp)) {
      if (!allowedCamPatch.has(ck)) {
        throw makeError(400, `Unknown camera patch key "${ck}"`);
      }
    }
    if (cp.transform !== undefined && !isPlainObject(cp.transform)) {
      throw makeError(400, 'patch.camera.transform must be a plain object');
    }
    if (cp.framing !== undefined && !isPlainObject(cp.framing)) {
      throw makeError(400, 'patch.camera.framing must be a plain object');
    }
    if (cp.framing?.safeZones !== undefined && !isPlainObject(cp.framing.safeZones)) {
      throw makeError(400, 'patch.camera.framing.safeZones must be a plain object');
    }
    if (cp.tracking !== undefined && !isPlainObject(cp.tracking)) {
      throw makeError(400, 'patch.camera.tracking must be a plain object');
    }
    if (cp.keyframes !== undefined && !Array.isArray(cp.keyframes)) {
      throw makeError(400, 'patch.camera.keyframes must be an array');
    }
    if (cp.camera3d !== undefined && !isPlainObject(cp.camera3d)) {
      throw makeError(400, 'patch.camera.camera3d must be a plain object');
    }
    if (cp.camera3d?.orbit !== undefined && !isPlainObject(cp.camera3d.orbit)) {
      throw makeError(400, 'patch.camera.camera3d.orbit must be a plain object');
    }
    const merged = {
      ...existing,
      ...(cp.name !== undefined ? { name: cp.name } : {}),
      ...(cp.enabled !== undefined ? { enabled: cp.enabled } : {}),
      ...(cp.projection !== undefined ? { projection: cp.projection } : {}),
      ...(cp.transform !== undefined ? { transform: { ...existing.transform, ...cp.transform } } : {}),
      ...(cp.framing !== undefined ? {
        framing: {
          ...existing.framing,
          ...cp.framing,
          safeZones: cp.framing.safeZones !== undefined
            ? { ...existing.framing.safeZones, ...cp.framing.safeZones }
            : existing.framing.safeZones,
        },
      } : {}),
      ...(cp.tracking !== undefined ? { tracking: { ...existing.tracking, ...cp.tracking } } : {}),
      ...(cp.keyframes !== undefined ? { keyframes: cp.keyframes } : {}),
      ...(cp.camera3d !== undefined ? {
        camera3d: {
          ...existing.camera3d,
          ...cp.camera3d,
          orbit: cp.camera3d.orbit !== undefined
            ? { ...existing.camera3d.orbit, ...cp.camera3d.orbit }
            : existing.camera3d.orbit,
        },
      } : {}),
    };
    base.cameras[idx] = merged;
  }

  base.seq = (currentDoc?.seq ?? 0) + 1;
  return validateCameraSidecar(base);
}

export default {
  CAMERA_SCHEMA,
  CAMERA_PRESETS,
  createDefaultCamera3d,
  createDefaultCameraEntry,
  createDefaultCameraSidecar,
  cloneCameraSidecar,
  validateCameraKeyframe,
  validateCamera3d,
  validateCameraEntry,
  validateCameraShot,
  validateCameraSidecar,
  evalCubicBezier2D,
  evaluateCameraPathAtFrame,
  sampleCameraPathPolyline,
  buildCameraPresetKeyframes,
  evaluateTargetTracking,
  resolveActiveCameraAtFrame,
  evaluateCameraSidecarAtFrame,
  snapshotStageCameraBase,
  restoreStageCameraBase,
  restoreStageCameraBaseIfActive,
  applyCameraSidecar,
  applyCameraSidecarWithSampling,
  focalMmToHorizontalFovDeg,
  mergeCameraPatch,
  findStageNodeById,
  collectStageCamera3dNodes,
  collectStageTargetNodes,
};

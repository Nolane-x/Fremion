/**
 * Fremion Studio — Wave 12 System 3: Camera Sidecar Store (`W12-M6`, `ADR-060`)
 *
 * Persists `<stem>.camera.json` (`schema: 'fremion.camera/v1'`) strictly beside
 * the active scene file without touching `scene.js` or `<stem>.layout.json`.
 *
 * Security:
 * - Reuses `canonicalizePath()` from `board-store.js` and `parseSafeJson()` from `project-store.js`
 * - Rejects raw `..`, NUL bytes, drive-relative paths, NTFS ADS, `<>:"|?*`, trailing dots/spaces
 * - Rejects Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM0..9`, `LPT0..9`, `CONIN$`, `CONOUT$`, `CLOCK$`)
 * - Rejects case-insensitive `.fremion`, `fremion.project.json`, `sequence.json`
 * - Rejects symlinks (intermediate or final) and hardlinks (`nlink > 1`) BEFORE canonicalization
 * - Lowercase path keys on both `win32` and `darwin` (case-insensitive filesystems)
 * - Atomic temp-file write + rename serialized on shared `queues` Map
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

import { parseSafeJson } from './project-store.js';
import {
  ILLEGAL_SEGMENT_CHARS_RE,
  WINDOWS_RESERVED_BASENAME_RE,
  normalizePathKey as normalizeKey,
  isUnderDir,
  assertNoSymlinkOrHardlink as _assertNoSymlinkOrHardlink,
  resolveAuthorizedSceneDir,
} from './path-guard.js';
import {
  CAMERA_SCHEMA,
  createDefaultCameraSidecar,
  createDefaultCameraEntry,
  cloneCameraSidecar,
  validateCameraSidecar,
  validateCameraEntry,
  validateCameraKeyframe,
  validateCameraShot,
  buildCameraPresetKeyframes,
  mergeCameraPatch,
  assertSafeKeysDeep,
} from './sidecars/camera-sidecar.js';

export { CAMERA_SCHEMA };

const FORBIDDEN_CASE_SEGMENTS = new Set(['.fremion', 'fremion.project.json', 'sequence.json']);
const EXTRA_FORBIDDEN_SEGMENTS = Object.freeze(['sequence.json']);
const MAX_CAMERA_BYTES = 4_000_000;

function makeError(statusCode, message) {
  const err = new Error(String(message ?? 'Camera store error').normalize('NFC'));
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertNoSymlinkOrHardlink(absPath, stopDir = null) {
  return _assertNoSymlinkOrHardlink(absPath, stopDir, 'camera sidecar path');
}

export function resolveCameraSidecarPath(scenePath, customRootOrRoots = null) {
  const { absScenePath, realSceneDir } = resolveAuthorizedSceneDir(scenePath, customRootOrRoots, {
    label: 'scenePath',
    extraForbiddenSegments: EXTRA_FORBIDDEN_SEGMENTS,
    requireDirExists: true,
  });

  const ext = path.extname(absScenePath);
  const stem = path.basename(absScenePath, ext);
  if (
    !stem
    || stem === '.'
    || stem === '..'
    || ILLEGAL_SEGMENT_CHARS_RE.test(stem)
    || WINDOWS_RESERVED_BASENAME_RE.test(stem)
    || FORBIDDEN_CASE_SEGMENTS.has(stem.toLowerCase())
    || stem.endsWith('.')
    || stem.endsWith(' ')
  ) {
    throw makeError(400, `Invalid scene stem "${stem}" for camera sidecar`);
  }

  const sidecarPath = path.join(realSceneDir, `${stem}.camera.json`);
  if (!isUnderDir(sidecarPath, realSceneDir)) {
    throw makeError(403, 'Resolved camera sidecar escapes scene directory');
  }
  assertNoSymlinkOrHardlink(sidecarPath, realSceneDir);
  return sidecarPath;
}

function allocateUniqueId(existingSet, prefix) {
  let idx = 1;
  while (existingSet.has(`${prefix}_${idx}`)) idx += 1;
  return `${prefix}_${idx}`;
}

export class CameraSidecarStore {
  constructor(opts = {}) {
    this.workspaceRoot = opts.workspaceRoot ? path.resolve(opts.workspaceRoot) : null;
    this.allowedRoots = Array.isArray(opts.allowedRoots) ? opts.allowedRoots.map((r) => path.resolve(r)) : null;
    this.getAllowedRoots = typeof opts.getAllowedRoots === 'function' ? opts.getAllowedRoots : null;
    this.withSuppressedSidecarWrite = typeof opts.withSuppressedSidecarWrite === 'function' ? opts.withSuppressedSidecarWrite : null;
    this.queues = opts.queues instanceof Map ? opts.queues : new Map();
    this._tempCounter = 0;
  }

  _enqueue(key, task) {
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.queues.set(key, next);
    return next.finally(() => {
      if (this.queues.get(key) === next) {
        this.queues.delete(key);
      }
    });
  }

  _resolve(scenePath) {
    if (this.getAllowedRoots) {
      const roots = this.getAllowedRoots();
      if (Array.isArray(roots) && roots.length > 0) {
        return resolveCameraSidecarPath(scenePath, roots);
      }
    }
    if (this.allowedRoots && this.allowedRoots.length > 0) {
      return resolveCameraSidecarPath(scenePath, this.allowedRoots);
    }
    return resolveCameraSidecarPath(scenePath, this.workspaceRoot);
  }

  async _readUnlocked(sidecarPath) {
    assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
    let raw;
    try {
      const stat = await fs.lstat(sidecarPath);
      if (stat.isSymbolicLink()) {
        throw makeError(403, 'Camera sidecar must not be a symlink');
      }
      if (!stat.isFile()) {
        throw makeError(400, 'Camera sidecar must be a regular file');
      }
      if (stat.nlink > 1) {
        throw makeError(403, 'Camera sidecar must not be a hardlink');
      }
      if (stat.size > MAX_CAMERA_BYTES) {
        throw makeError(413, 'Camera sidecar exceeds maximum size');
      }
      raw = await fs.readFile(sidecarPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return createDefaultCameraSidecar(0);
      }
      throw err;
    }
    const parsed = parseSafeJson(raw, 'camera sidecar');
    return validateCameraSidecar(parsed);
  }

  async _writeAtomic(sidecarPath, data) {
    const runWrite = async () => {
      assertNoSymlinkOrHardlink(sidecarPath, path.dirname(sidecarPath));
      const dir = path.dirname(sidecarPath);
      const base = path.basename(sidecarPath);
      this._tempCounter += 1;
      const tmpPath = path.join(dir, `.${base}.${process.pid}.${this._tempCounter}.tmp`);
      const json = `${JSON.stringify(data, null, 2)}\n`;
      if (Buffer.byteLength(json, 'utf8') > MAX_CAMERA_BYTES) {
        throw makeError(413, 'Serialized camera sidecar exceeds maximum size');
      }
      const fh = await fs.open(tmpPath, 'wx', 0o600);
      try {
        await fh.writeFile(json, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }
      try {
        let lastErr = null;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          assertNoSymlinkOrHardlink(sidecarPath, dir);
          try {
            await fs.rename(tmpPath, sidecarPath);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && attempt < 5) {
              await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
              continue;
            }
            throw err;
          }
        }
        if (lastErr) throw lastErr;
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }
    };
    if (this.withSuppressedSidecarWrite) {
      await this.withSuppressedSidecarWrite(sidecarPath, runWrite);
    } else {
      await runWrite();
    }
  }

  _checkSeq(current, expectedSeq) {
    if (expectedSeq !== undefined && expectedSeq !== null && current.seq !== expectedSeq) {
      const err = makeError(409, `Camera conflict: expected seq ${expectedSeq}, current seq is ${current.seq}`);
      err.currentSeq = current.seq;
      throw err;
    }
  }

  async _mutate(scenePath, expectedSeq, mutator) {
    const sidecarPath = this._resolve(scenePath);
    const key = `camera:${normalizeKey(sidecarPath)}`;
    return this._enqueue(key, async () => {
      const current = await this._readUnlocked(sidecarPath);
      this._checkSeq(current, expectedSeq);
      const outcome = await mutator(current);
      const next = cloneCameraSidecar(outcome.doc);
      next.seq = current.seq + 1;
      await this._writeAtomic(sidecarPath, next);
      return { sidecarPath, camera: next, extra: outcome.extra || null };
    });
  }

  async load(scenePath) {
    const sidecarPath = this._resolve(scenePath);
    const data = await this._readUnlocked(sidecarPath);
    return { sidecarPath, camera: cloneCameraSidecar(data) };
  }

  async save(scenePath, payload, { expectedSeq } = {}) {
    if (!isPlainObject(payload)) {
      throw makeError(400, 'Camera save payload must be a plain JSON object');
    }
    if (payload.schema !== CAMERA_SCHEMA) {
      throw makeError(400, `Camera save payload must explicitly specify schema "${CAMERA_SCHEMA}"`);
    }
    if (!Array.isArray(payload.cameras) || payload.cameras.length === 0) {
      throw makeError(400, 'Camera save payload must include a non-empty cameras[] array (use reset/DELETE to clear)');
    }
    return this._mutate(scenePath, expectedSeq, (current) => ({
      doc: validateCameraSidecar({ ...payload, seq: current.seq }),
    }));
  }

  async patch(scenePath, patchPayload, { expectedSeq, actorType = 'human' } = {}) {
    return this._mutate(scenePath, expectedSeq, (current) => {
      if (actorType === 'agent' && isPlainObject(patchPayload)) {
        const normId = (v) => (typeof v === 'string' ? v.normalize('NFC').trim() : null);
        if (current.enabled && Object.hasOwn(patchPayload, 'enabled') && patchPayload.enabled !== undefined && patchPayload.enabled !== true) {
          throw makeError(403, 'Disabling an active camera sidecar requires human Studio authorization');
        }
        if (current.seq > 0 && !current.enabled && Object.hasOwn(patchPayload, 'enabled') && patchPayload.enabled !== undefined && patchPayload.enabled !== false) {
          throw makeError(403, 'Enabling a human-disabled camera sidecar requires human Studio authorization');
        }
        if (Array.isArray(patchPayload.cameras)) {
          const nextCamIds = new Set(patchPayload.cameras.map((c) => (isPlainObject(c) ? normId(c.id) : null)));
          for (const oldCam of current.cameras) {
            if (!nextCamIds.has(oldCam.id)) {
              throw makeError(403, `Removing camera "${oldCam.id}" requires human Studio authorization`);
            }
            const nextCam = patchPayload.cameras.find((c) => isPlainObject(c) && normId(c.id) === oldCam.id);
            if (nextCam) {
              if (oldCam.enabled && nextCam.enabled === false) {
                throw makeError(403, `Disabling authored camera "${oldCam.id}" requires human Studio authorization`);
              }
              if (oldCam.keyframes.length > 0 && !Array.isArray(nextCam.keyframes)) {
                throw makeError(403, `Removing keyframes on camera "${oldCam.id}" requires human Studio authorization`);
              }
              if (Array.isArray(nextCam.keyframes)) {
                const nextKfIds = new Set(nextCam.keyframes.map((k) => (isPlainObject(k) ? normId(k.id) : null)));
                for (const oldKf of oldCam.keyframes) {
                  if (!nextKfIds.has(oldKf.id)) {
                    throw makeError(403, `Removing keyframe "${oldKf.id}" on camera "${oldCam.id}" requires human Studio authorization`);
                  }
                }
              }
            }
          }
        }
        if (Array.isArray(patchPayload.shots)) {
          const nextShotIds = new Set(patchPayload.shots.map((s) => (isPlainObject(s) ? normId(s.id) : null)));
          for (const oldShot of current.shots) {
            if (!nextShotIds.has(oldShot.id)) {
              throw makeError(403, `Removing shot "${oldShot.id}" requires human Studio authorization`);
            }
          }
        }
        if (isPlainObject(patchPayload.camera)) {
          const targetCamId = patchPayload.camera.id !== undefined ? normId(patchPayload.camera.id) : current.activeCameraId;
          const oldCam = current.cameras.find((c) => c.id === targetCamId);
          if (oldCam) {
            if (oldCam.enabled && patchPayload.camera.enabled === false) {
              throw makeError(403, `Disabling authored camera "${oldCam.id}" requires human Studio authorization`);
            }
            if (Array.isArray(patchPayload.camera.keyframes)) {
              const nextKfIds = new Set(patchPayload.camera.keyframes.map((k) => (isPlainObject(k) ? normId(k.id) : null)));
              for (const oldKf of oldCam.keyframes) {
                if (!nextKfIds.has(oldKf.id)) {
                  throw makeError(403, `Removing keyframe "${oldKf.id}" on camera "${oldCam.id}" requires human Studio authorization`);
                }
              }
            }
          }
        }
      }
      const next = mergeCameraPatch(current, patchPayload);
      return { doc: next };
    });
  }

  async reset(scenePath, { expectedSeq } = {}) {
    return this._mutate(scenePath, expectedSeq, (current) => ({
      doc: createDefaultCameraSidecar(current.seq),
    }));
  }

  async createCamera(scenePath, body = {}, { expectedSeq } = {}) {
    if (!isPlainObject(body)) {
      throw makeError(400, 'Camera body must be a plain object');
    }
    assertSafeKeysDeep(body, 'createCamera');
    if (body.id !== undefined && (typeof body.id !== 'string' || !body.id.trim())) {
      throw makeError(400, 'Camera id must be a non-empty string');
    }
    if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
      throw makeError(400, 'Camera name must be a non-empty string');
    }
    for (const objKey of ['transform', 'framing', 'tracking', 'camera3d']) {
      if (body[objKey] !== undefined && !isPlainObject(body[objKey])) {
        throw makeError(400, `Camera ${objKey} must be a plain object`);
      }
    }
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const existingIds = new Set(doc.cameras.map((c) => c.id));
      let newCam;
      if (body.duplicateFromId !== undefined) {
        if (typeof body.duplicateFromId !== 'string' || !body.duplicateFromId.trim()) {
          throw makeError(400, 'duplicateFromId must be a non-empty string');
        }
        const src = doc.cameras.find((c) => c.id === body.duplicateFromId);
        if (!src) throw makeError(404, `Source camera "${body.duplicateFromId}" not found`);
        const nextId = body.id !== undefined ? body.id : allocateUniqueId(existingIds, 'cam');
        newCam = validateCameraEntry({
          ...src,
          id: nextId,
          name: body.name !== undefined ? body.name : `${src.name} Copy`,
        });
      } else {
        const nextId = body.id !== undefined ? body.id : allocateUniqueId(existingIds, 'cam');
        const base = createDefaultCameraEntry(nextId, body.name !== undefined ? body.name : `Camera ${doc.cameras.length + 1}`);
        newCam = validateCameraEntry({
          ...base,
          ...(body.projection !== undefined ? { projection: body.projection } : {}),
          ...(body.transform !== undefined ? { transform: { ...base.transform, ...body.transform } } : {}),
          ...(body.framing !== undefined ? { framing: { ...base.framing, ...body.framing } } : {}),
          ...(body.tracking !== undefined ? { tracking: { ...base.tracking, ...body.tracking } } : {}),
          ...(body.camera3d !== undefined ? { camera3d: { ...base.camera3d, ...body.camera3d } } : {}),
        });
      }
      doc.cameras.push(newCam);
      if (body.setActive !== false) {
        doc.activeCameraId = newCam.id;
      }
      if (body.enable === true) {
        doc.enabled = true;
      }
      return { doc, extra: { createdCamera: newCam } };
    });
  }

  async deleteCamera(scenePath, cameraId, { expectedSeq } = {}) {
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const idx = doc.cameras.findIndex((c) => c.id === cameraId);
      if (idx === -1) throw makeError(404, `Camera "${cameraId}" not found`);
      if (doc.cameras.length <= 1) {
        throw makeError(400, 'Cannot delete the last remaining camera');
      }
      doc.cameras.splice(idx, 1);
      doc.shots = doc.shots.filter((sh) => sh.cameraId !== cameraId);
      if (doc.activeCameraId === cameraId) {
        doc.activeCameraId = doc.cameras[0].id;
      }
      return { doc, extra: { deletedCameraId: cameraId } };
    });
  }

  async addKeyframe(scenePath, body = {}, { expectedSeq } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw makeError(400, 'Keyframe body must be a plain object');
    }
    assertSafeKeysDeep(body, 'addKeyframe');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const targetCamId = body.cameraId || doc.activeCameraId;
      const cam = doc.cameras.find((c) => c.id === targetCamId);
      if (!cam) throw makeError(404, `Camera "${targetCamId}" not found`);
      const existingKfIds = new Set(cam.keyframes.map((k) => k.id));
      const id = body.id || allocateUniqueId(existingKfIds, 'kf');
      const kf = validateCameraKeyframe({
        id,
        frame: body.frame ?? 0,
        x: body.x ?? cam.transform.x,
        y: body.y ?? cam.transform.y,
        zoom: body.zoom ?? cam.transform.zoom,
        rotation: body.rotation ?? cam.transform.rotation,
        easing: body.easing ?? 'power3.inOut',
        pathMode: body.pathMode ?? 'linear',
        inHandle: body.inHandle ?? { dx: 0, dy: 0 },
        outHandle: body.outHandle ?? { dx: 0, dy: 0 },
        hold: body.hold ?? false,
      });
      cam.keyframes.push(kf);
      cam.keyframes.sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
      if (body.enable !== false) doc.enabled = true;
      return { doc, extra: { keyframe: kf, cameraId: cam.id } };
    });
  }

  async updateKeyframe(scenePath, keyframeId, patch = {}, { expectedSeq } = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeError(400, 'Keyframe patch must be a plain object');
    }
    assertSafeKeysDeep(patch, 'updateKeyframe');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const explicitCamId = patch.cameraId !== undefined && patch.cameraId !== null && patch.cameraId !== ''
        ? String(patch.cameraId)
        : null;
      let cam = explicitCamId
        ? doc.cameras.find((c) => c.id === explicitCamId)
        : doc.cameras.find((c) => c.id === doc.activeCameraId);
      if (explicitCamId && !cam) {
        throw makeError(404, `Camera "${explicitCamId}" not found`);
      }
      let idx = cam ? cam.keyframes.findIndex((k) => k.id === keyframeId) : -1;
      if (idx === -1 && !explicitCamId) {
        // Search across all cameras only when caller did not constrain cameraId
        for (const c of doc.cameras) {
          const found = c.keyframes.findIndex((k) => k.id === keyframeId);
          if (found !== -1) {
            cam = c;
            idx = found;
            break;
          }
        }
      }
      if (!cam || idx === -1) throw makeError(404, `Keyframe "${keyframeId}" not found`);
      const prev = cam.keyframes[idx];
      const next = validateCameraKeyframe({
        ...prev,
        ...(patch.frame !== undefined ? { frame: patch.frame } : {}),
        ...(patch.x !== undefined ? { x: patch.x } : {}),
        ...(patch.y !== undefined ? { y: patch.y } : {}),
        ...(patch.zoom !== undefined ? { zoom: patch.zoom } : {}),
        ...(patch.rotation !== undefined ? { rotation: patch.rotation } : {}),
        ...(patch.easing !== undefined ? { easing: patch.easing } : {}),
        ...(patch.pathMode !== undefined ? { pathMode: patch.pathMode } : {}),
        ...(patch.inHandle !== undefined ? { inHandle: patch.inHandle } : {}),
        ...(patch.outHandle !== undefined ? { outHandle: patch.outHandle } : {}),
        ...(patch.hold !== undefined ? { hold: patch.hold } : {}),
      });
      cam.keyframes[idx] = next;
      cam.keyframes.sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
      return { doc, extra: { keyframe: next, cameraId: cam.id } };
    });
  }

  async deleteKeyframe(scenePath, keyframeId, { cameraId, expectedSeq } = {}) {
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const explicitCamId = cameraId !== undefined && cameraId !== null && cameraId !== ''
        ? String(cameraId)
        : null;
      let cam = explicitCamId ? doc.cameras.find((c) => c.id === explicitCamId) : null;
      if (explicitCamId && !cam) {
        throw makeError(404, `Camera "${explicitCamId}" not found`);
      }
      let idx = cam ? cam.keyframes.findIndex((k) => k.id === keyframeId) : -1;
      if (idx === -1 && !explicitCamId) {
        for (const c of doc.cameras) {
          const found = c.keyframes.findIndex((k) => k.id === keyframeId);
          if (found !== -1) {
            cam = c;
            idx = found;
            break;
          }
        }
      }
      if (!cam || idx === -1) throw makeError(404, `Keyframe "${keyframeId}" not found`);
      cam.keyframes.splice(idx, 1);
      return { doc, extra: { deletedKeyframeId: keyframeId, cameraId: cam.id } };
    });
  }

  async addShot(scenePath, body = {}, { expectedSeq } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw makeError(400, 'Shot body must be a plain object');
    }
    assertSafeKeysDeep(body, 'addShot');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const camIds = new Set(doc.cameras.map((c) => c.id));
      const existingShotIds = new Set(doc.shots.map((s) => s.id));
      const id = body.id || allocateUniqueId(existingShotIds, 'shot');
      const shot = validateCameraShot({
        id,
        name: body.name || `Shot ${doc.shots.length + 1}`,
        cameraId: body.cameraId || doc.activeCameraId,
        startFrame: body.startFrame ?? 0,
        endFrame: body.endFrame ?? ((body.startFrame ?? 0) + 120),
        transition: body.transition ?? 'cut',
        transitionFrames: body.transitionFrames,
        easing: body.easing ?? 'power3.inOut',
      }, camIds);
      doc.shots.push(shot);
      doc.shots.sort((a, b) => (a.startFrame - b.startFrame) || (a.endFrame - b.endFrame) || a.id.localeCompare(b.id));
      if (body.enable !== false) doc.enabled = true;
      return { doc, extra: { shot } };
    });
  }

  async updateShot(scenePath, shotId, patch = {}, { expectedSeq } = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeError(400, 'Shot patch must be a plain object');
    }
    assertSafeKeysDeep(patch, 'updateShot');
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const idx = doc.shots.findIndex((s) => s.id === shotId);
      if (idx === -1) throw makeError(404, `Shot "${shotId}" not found`);
      const prev = doc.shots[idx];
      const camIds = new Set(doc.cameras.map((c) => c.id));
      const next = validateCameraShot({
        ...prev,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.cameraId !== undefined ? { cameraId: patch.cameraId } : {}),
        ...(patch.startFrame !== undefined ? { startFrame: patch.startFrame } : {}),
        ...(patch.endFrame !== undefined ? { endFrame: patch.endFrame } : {}),
        ...(patch.transition !== undefined ? { transition: patch.transition } : {}),
        ...(patch.transitionFrames !== undefined ? { transitionFrames: patch.transitionFrames } : {}),
        ...(patch.easing !== undefined ? { easing: patch.easing } : {}),
      }, camIds);
      doc.shots[idx] = next;
      doc.shots.sort((a, b) => (a.startFrame - b.startFrame) || (a.endFrame - b.endFrame) || a.id.localeCompare(b.id));
      return { doc, extra: { shot: next } };
    });
  }

  async deleteShot(scenePath, shotId, { expectedSeq } = {}) {
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const idx = doc.shots.findIndex((s) => s.id === shotId);
      if (idx === -1) throw makeError(404, `Shot "${shotId}" not found`);
      doc.shots.splice(idx, 1);
      return { doc, extra: { deletedShotId: shotId } };
    });
  }

  async applyPreset(scenePath, body = {}, { expectedSeq, actorType = 'human' } = {}) {
    if (!isPlainObject(body)) {
      throw makeError(400, 'Preset body must be a plain object');
    }
    assertSafeKeysDeep(body, 'applyPreset');
    if (body.replace !== undefined && typeof body.replace !== 'boolean') {
      throw makeError(400, 'Preset replace must be a boolean');
    }
    if (actorType === 'agent' && body.replace === true) {
      throw makeError(403, 'Replacing existing camera keyframes via preset requires human Studio authorization');
    }
    const effectiveReplace = actorType === 'agent' ? false : (body.replace !== false);
    if (body.durationInFrames !== undefined && (!Number.isInteger(body.durationInFrames) || body.durationInFrames < 2)) {
      throw makeError(400, 'Preset durationInFrames must be an integer >= 2');
    }
    return this._mutate(scenePath, expectedSeq, (current) => {
      const doc = cloneCameraSidecar(current);
      const targetCamId = body.cameraId || doc.activeCameraId;
      const cam = doc.cameras.find((c) => c.id === targetCamId);
      if (!cam) throw makeError(404, `Camera "${targetCamId}" not found`);
      const presetOpts = {
        anchorX: body.anchorX !== undefined ? body.anchorX : cam.transform.x,
        anchorY: body.anchorY !== undefined ? body.anchorY : cam.transform.y,
        baseZoom: body.baseZoom !== undefined ? body.baseZoom : cam.transform.zoom,
      };
      if (body.startFrame !== undefined) presetOpts.startFrame = body.startFrame;
      if (body.endFrame !== undefined) presetOpts.endFrame = body.endFrame;
      if (body.durationInFrames !== undefined) {
        const startF = presetOpts.startFrame !== undefined ? presetOpts.startFrame : 0;
        const maxEnd = Math.max((Number.isInteger(startF) ? startF : 0) + 1, body.durationInFrames - 1);
        if (presetOpts.endFrame !== undefined && Number.isFinite(presetOpts.endFrame)) {
          presetOpts.endFrame = Math.min(presetOpts.endFrame, maxEnd);
        } else if (presetOpts.endFrame === undefined) {
          presetOpts.maxEndFrame = maxEnd;
        }
      }
      const presetResult = buildCameraPresetKeyframes(body.presetId, presetOpts);
      if (effectiveReplace) {
        cam.keyframes = presetResult.keyframes;
      } else {
        const usedIds = new Set(cam.keyframes.map((k) => k.id));
        for (const kf of presetResult.keyframes) {
          let nextId = kf.id;
          let counter = 1;
          while (usedIds.has(nextId)) {
            nextId = `${kf.id}_${counter}`;
            counter += 1;
          }
          usedIds.add(nextId);
          cam.keyframes.push({ ...kf, id: nextId });
        }
        cam.keyframes.sort((a, b) => (a.frame - b.frame) || a.id.localeCompare(b.id));
      }
      if (presetResult.projection && presetResult.projection !== '2d') {
        cam.projection = presetResult.projection;
      }
      if (presetResult.camera3d) {
        cam.camera3d = presetResult.camera3d;
      }
      doc.enabled = true;
      return { doc, extra: { presetId: body.presetId, cameraId: cam.id, replaced: effectiveReplace } };
    });
  }
}

export default CameraSidecarStore;

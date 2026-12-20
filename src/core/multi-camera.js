/**
 * Multi-Camera System & Reactive Camera Tracking (W9-M3 / ADR-039)
 *
 * - MovingCamera: reactive updaters, saveState/restore, frameWidth/frameHeight,
 *   deterministic trackNode(), computeFit(), fitNodes(), and autoZoom().
 * - StaticCamera: locked framing camera immune to shake/drift.
 * - CameraViewport: pixel or normalized sub-viewport with clipping, borders, labels, and nodeFilter.
 * - MultiCamera: multi-viewport compositor with splitHorizontal, splitVertical,
 *   pictureInPicture, and quadGrid presets plus single-camera proxy parity.
 *
 * 100% browser-safe pure JS ESM, integer-frame deterministic, zero circular core imports.
 */

import { LAYOUT } from './palette.js';
import { Camera } from './camera.js';
import { Node, transformPoint } from './node.js';

const VALID_UNITS = new Set(['px', 'normalized']);
const VALID_PIP_CORNERS = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function assertPlainObject(val, label) {
  if (val !== undefined && val !== null && (typeof val !== 'object' || Array.isArray(val))) {
    throw new TypeError(`${label} must be a plain object, got ${Array.isArray(val) ? 'array' : typeof val}`);
  }
  return val && typeof val === 'object' ? val : {};
}

function assertFiniteNumber(val, label) {
  if (typeof val !== 'number') {
    throw new TypeError(`${label} must be a number, got ${val === null ? 'null' : typeof val}`);
  }
  if (!Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, label) {
  const n = assertFiniteNumber(val, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return n;
}

function assertNonNegativeFinite(val, label) {
  const n = assertFiniteNumber(val, label);
  if (n < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return n;
}

function assertBoolean(val, label) {
  if (typeof val !== 'boolean') {
    throw new TypeError(`${label} must be a boolean, got ${val === null ? 'null' : typeof val}`);
  }
  return val;
}

function assertOptionalColorString(val, label) {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty color string or null`);
  }
  return val;
}

function parseOffset2D(offset, label) {
  if (offset === undefined || offset === null) {
    return { x: 0, y: 0 };
  }
  if (Array.isArray(offset)) {
    if (offset.length < 2) {
      throw new RangeError(`${label} array must have at least 2 components`);
    }
    return {
      x: assertFiniteNumber(offset[0], `${label}[0]`),
      y: assertFiniteNumber(offset[1], `${label}[1]`),
    };
  }
  if (typeof offset === 'object') {
    return {
      x: assertFiniteNumber(offset.x ?? 0, `${label}.x`),
      y: assertFiniteNumber(offset.y ?? 0, `${label}.y`),
    };
  }
  throw new TypeError(`${label} must be [ox, oy] or { x, y }`);
}

function parseClampBounds(bounds, label) {
  if (bounds === undefined || bounds === null) return null;
  if (typeof bounds !== 'object' || Array.isArray(bounds)) {
    throw new TypeError(`${label} must be an object { minX, maxX, minY, maxY }`);
  }
  const minX = bounds.minX !== undefined && bounds.minX !== null
    ? assertFiniteNumber(bounds.minX, `${label}.minX`)
    : -Infinity;
  const maxX = bounds.maxX !== undefined && bounds.maxX !== null
    ? assertFiniteNumber(bounds.maxX, `${label}.maxX`)
    : Infinity;
  const minY = bounds.minY !== undefined && bounds.minY !== null
    ? assertFiniteNumber(bounds.minY, `${label}.minY`)
    : -Infinity;
  const maxY = bounds.maxY !== undefined && bounds.maxY !== null
    ? assertFiniteNumber(bounds.maxY, `${label}.maxY`)
    : Infinity;
  if (minX > maxX) {
    throw new RangeError(`${label}.minX (${minX}) must be <= maxX (${maxX})`);
  }
  if (minY > maxY) {
    throw new RangeError(`${label}.minY (${minY}) must be <= maxY (${maxY})`);
  }
  return { minX, maxX, minY, maxY };
}

function applyClampBounds(x, y, bounds) {
  if (!bounds) return { x: normZero(x), y: normZero(y) };
  return {
    x: normZero(Math.max(bounds.minX, Math.min(bounds.maxX, x))),
    y: normZero(Math.max(bounds.minY, Math.min(bounds.maxY, y))),
  };
}

function isSingleCameraInstance(cam) {
  if (!cam || typeof cam !== 'object' || Array.isArray(cam)) return false;
  if (isMultiCamera(cam)) return false;
  return (
    cam instanceof Camera
    || (typeof cam.getTransformMatrix === 'function' && typeof cam.applyTransform === 'function')
  );
}

function normalizeFitInputList(nodesOrBounds, label) {
  if (nodesOrBounds === null || nodesOrBounds === undefined) {
    throw new TypeError(`${label} requires a Node, bounds object, or non-empty array of Nodes/bounds`);
  }
  let items;
  if (Array.isArray(nodesOrBounds)) {
    items = nodesOrBounds;
  } else if (
    typeof nodesOrBounds === 'object'
    && typeof nodesOrBounds[Symbol.iterator] === 'function'
    && !(nodesOrBounds instanceof Node)
  ) {
    items = Array.from(nodesOrBounds);
  } else {
    items = [nodesOrBounds];
  }
  if (items.length === 0) {
    throw new RangeError(`${label} requires at least one Node or bounds object`);
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object') {
      throw new TypeError(`${label}[${i}] must be a Node or valid bounds object { x, y, width, height }`);
    }
    const isBounds = (
      typeof item.getWorldBounds !== 'function'
      && typeof item.getWorldPosition !== 'function'
    );
    if (isBounds) {
      assertFiniteNumber(item.x, `${label}[${i}].x`);
      assertFiniteNumber(item.y, `${label}[${i}].y`);
      assertNonNegativeFinite(item.width ?? 0, `${label}[${i}].width`);
      assertNonNegativeFinite(item.height ?? 0, `${label}[${i}].height`);
    }
  }
  return items;
}

function computeUnionWorldBounds(items, label) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let b;
    if (typeof item.getWorldBounds === 'function') {
      b = item.getWorldBounds();
    } else if (typeof item.getWorldPosition === 'function') {
      const p = item.getWorldPosition();
      b = { x: p.x, y: p.y, width: 0, height: 0 };
    } else {
      b = item;
    }
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
      throw new RangeError(`${label}[${i}] produced non-finite bounds`);
    }
    const bw = b.width ?? 0;
    const bh = b.height ?? 0;
    if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw < 0 || bh < 0) {
      throw new RangeError(`${label}[${i}] produced invalid bounds dimensions (${bw}x${bh})`);
    }
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + bw > maxX) maxX = b.x + bw;
    if (b.y + bh > maxY) maxY = b.y + bh;
  }

  return {
    x: normZero(minX),
    y: normZero(minY),
    width: normZero(Math.max(0, maxX - minX)),
    height: normZero(Math.max(0, maxY - minY)),
  };
}

function parseFitOptions(opts, defaultWidth, defaultHeight, label) {
  const safeOpts = assertPlainObject(opts, label);
  const width = safeOpts.width !== undefined
    ? assertPositiveFinite(safeOpts.width, `${label}.width`)
    : defaultWidth;
  const height = safeOpts.height !== undefined
    ? assertPositiveFinite(safeOpts.height, `${label}.height`)
    : defaultHeight;
  const padding = safeOpts.padding !== undefined
    ? assertNonNegativeFinite(safeOpts.padding, `${label}.padding`)
    : 120;
  const paddingX = safeOpts.paddingX !== undefined
    ? assertNonNegativeFinite(safeOpts.paddingX, `${label}.paddingX`)
    : padding;
  const paddingY = safeOpts.paddingY !== undefined
    ? assertNonNegativeFinite(safeOpts.paddingY, `${label}.paddingY`)
    : padding;
  const minZoom = safeOpts.minZoom !== undefined
    ? assertPositiveFinite(safeOpts.minZoom, `${label}.minZoom`)
    : 0.05;
  const maxZoom = safeOpts.maxZoom !== undefined
    ? assertPositiveFinite(safeOpts.maxZoom, `${label}.maxZoom`)
    : 3.0;
  if (minZoom > maxZoom) {
    throw new RangeError(`${label}.minZoom (${minZoom}) must be <= maxZoom (${maxZoom})`);
  }
  const apply = safeOpts.apply !== undefined
    ? assertBoolean(safeOpts.apply, `${label}.apply`)
    : true;
  const bounds = parseClampBounds(safeOpts.bounds, `${label}.bounds`);
  return { width, height, padding, paddingX, paddingY, minZoom, maxZoom, apply, bounds };
}

function cloneCameraInstance(cam) {
  if (typeof cam.copy === 'function') {
    return cam.copy();
  }
  return new Camera({
    x: cam.x,
    y: cam.y,
    zoom: cam.zoom,
    rotation: cam.rotation,
    seed: cam.seed,
    shakeTrauma: cam.shakeTrauma,
    shakeFreq: cam.shakeFreq,
    shakeMaxOffset: cam.shakeMaxOffset,
    shakeMaxRot: cam.shakeMaxRot,
    driftAmp: cam.driftAmp,
    driftSpeed: cam.driftSpeed,
  });
}

// ============================================================================
// MovingCamera
// ============================================================================

export class MovingCamera extends Camera {
  constructor(opts = {}) {
    const o = assertPlainObject(opts, 'MovingCamera');
    if (o.x !== undefined) assertFiniteNumber(o.x, 'MovingCamera.x');
    if (o.y !== undefined) assertFiniteNumber(o.y, 'MovingCamera.y');
    if (o.zoom !== undefined) assertPositiveFinite(o.zoom, 'MovingCamera.zoom');
    if (o.rotation !== undefined) assertFiniteNumber(o.rotation, 'MovingCamera.rotation');
    if (o.shakeTrauma !== undefined) assertNonNegativeFinite(o.shakeTrauma, 'MovingCamera.shakeTrauma');
    if (o.driftAmp !== undefined) assertNonNegativeFinite(o.driftAmp, 'MovingCamera.driftAmp');
    if (o.driftSpeed !== undefined) assertFiniteNumber(o.driftSpeed, 'MovingCamera.driftSpeed');

    const width = o.width !== undefined ? assertPositiveFinite(o.width, 'MovingCamera.width') : LAYOUT.width;
    const height = o.height !== undefined ? assertPositiveFinite(o.height, 'MovingCamera.height') : LAYOUT.height;

    let resolvedZoom = o.zoom;
    const validatedFrameWidth = o.frameWidth !== undefined
      ? assertPositiveFinite(o.frameWidth, 'MovingCamera.frameWidth')
      : null;
    const validatedFrameHeight = o.frameHeight !== undefined
      ? assertPositiveFinite(o.frameHeight, 'MovingCamera.frameHeight')
      : null;
    if (validatedFrameWidth !== null) {
      resolvedZoom = width / validatedFrameWidth;
    } else if (validatedFrameHeight !== null) {
      resolvedZoom = height / validatedFrameHeight;
    }

    super({
      ...o,
      ...(resolvedZoom !== undefined ? { zoom: resolvedZoom } : {}),
    });

    this.width = width;
    this.height = height;
    this._stage = o.stage ?? null;
    this._updaters = [];
    this._updaterLocalSeq = 0;
    this._updatersSuspended = false;
    this._animUpdatersSuspended = false;
    this._savedState = null;
    this._trackingHandles = new Set();
  }

  get frameWidth() {
    const z = assertPositiveFinite(this.zoom, 'MovingCamera.zoom');
    return normZero(this.width / z);
  }

  set frameWidth(w) {
    const fw = assertPositiveFinite(w, 'MovingCamera.frameWidth');
    this.zoom = normZero(this.width / fw);
  }

  get frameHeight() {
    const z = assertPositiveFinite(this.zoom, 'MovingCamera.zoom');
    return normZero(this.height / z);
  }

  set frameHeight(h) {
    const fh = assertPositiveFinite(h, 'MovingCamera.frameHeight');
    this.zoom = normZero(this.height / fh);
  }

  _attachStage(stage) {
    if (!stage) return;
    this._stage = stage;
    if (typeof stage.allocateUpdaterOrder === 'function') {
      for (const u of this._updaters) {
        if (u.regOrder === null) {
          u.regOrder = stage.allocateUpdaterOrder();
        }
      }
    }
  }

  saveState() {
    this._savedState = {
      x: this.x,
      y: this.y,
      zoom: this.zoom,
      rotation: this.rotation,
      shakeTrauma: this.shakeTrauma,
      shakeFreq: this.shakeFreq,
      shakeMaxOffset: this.shakeMaxOffset,
      shakeMaxRot: this.shakeMaxRot,
      driftAmp: this.driftAmp,
      driftSpeed: this.driftSpeed,
      width: this.width,
      height: this.height,
    };
    return this;
  }

  getSavedState() {
    return this._savedState ? { ...this._savedState } : null;
  }

  restore() {
    if (!this._savedState) {
      throw new Error('MovingCamera has no saved state; call saveState() first');
    }
    Object.assign(this, this._savedState);
    return this;
  }

  restoreState() {
    return this.restore();
  }

  addUpdater(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError(`MovingCamera.addUpdater requires a function, got ${fn === null ? 'null' : typeof fn}`);
    }
    const safeOpts = assertPlainObject(opts, 'MovingCamera.addUpdater');
    const priority = safeOpts.priority !== undefined
      ? assertFiniteNumber(safeOpts.priority, 'MovingCamera.addUpdater.priority')
      : 100;
    const name = safeOpts.name !== undefined && safeOpts.name !== null
      ? String(safeOpts.name).normalize('NFC')
      : '';
    const id = safeOpts.id !== undefined && safeOpts.id !== null
      ? String(safeOpts.id).normalize('NFC')
      : null;

    const isTracking = Boolean(safeOpts.isTracking ?? false);

    if (id !== null) {
      const removedFns = new Set();
      this._updaters = this._updaters.filter((u) => {
        if (u.id === id) {
          removedFns.add(u.fn);
          return false;
        }
        return true;
      });
      if (removedFns.size > 0 && this._trackingHandles.size > 0) {
        for (const h of [...this._trackingHandles]) {
          if (removedFns.has(h.updater)) {
            this._trackingHandles.delete(h);
          }
        }
      }
    }
    const regOrder = this._stage && typeof this._stage.allocateUpdaterOrder === 'function'
      ? this._stage.allocateUpdaterOrder()
      : null;

    this._updaters.push({
      fn,
      priority,
      id,
      name,
      isTracking,
      regOrder,
      localOrder: this._updaterLocalSeq++,
    });
    return this;
  }

  removeUpdater(fnOrId) {
    const removedFns = new Set();
    if (typeof fnOrId === 'function') {
      this._updaters = this._updaters.filter((u) => {
        if (u.fn === fnOrId) {
          removedFns.add(u.fn);
          return false;
        }
        return true;
      });
    } else if (fnOrId !== undefined && fnOrId !== null) {
      const target = String(fnOrId).normalize('NFC');
      this._updaters = this._updaters.filter((u) => {
        if (u.id === target || u.name === target) {
          removedFns.add(u.fn);
          return false;
        }
        return true;
      });
    }
    if (removedFns.size > 0 && this._trackingHandles.size > 0) {
      for (const h of [...this._trackingHandles]) {
        if (removedFns.has(h.updater)) {
          this._trackingHandles.delete(h);
        }
      }
    }
    return this;
  }

  clearUpdaters() {
    this._updaters = [];
    this._trackingHandles.clear();
    return this;
  }

  suspendUpdaters() {
    this._updatersSuspended = true;
    return this;
  }

  resumeUpdaters() {
    this._updatersSuspended = false;
    return this;
  }

  hasUpdaters(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    if (safeOpts.activeOnly) {
      return !this._updatersSuspended && !this._animUpdatersSuspended && this._updaters.length > 0;
    }
    return this._updaters.length > 0;
  }

  _runUpdaters(t = 0, frame = Math.round(t * LAYOUT.fps), timeline = null) {
    if (this._updatersSuspended || this._animUpdatersSuspended || this._updaters.length === 0) {
      return this;
    }
    const ordered = this._updaters.slice().sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const ra = a.regOrder ?? Infinity;
      const rb = b.regOrder ?? Infinity;
      if (ra !== rb) return ra - rb;
      return a.localOrder - b.localOrder;
    });
    for (const u of ordered) {
      if (this._updatersSuspended || this._animUpdatersSuspended || !this._updaters.includes(u)) continue;
      u.fn(this, t, frame, timeline);
    }
    return this;
  }

  evaluateUpdaters(t = 0, frame = Math.round(t * LAYOUT.fps), timeline = null) {
    return this._runUpdaters(t, frame, timeline);
  }

  computeFit(nodes, opts = {}) {
    const items = normalizeFitInputList(nodes, 'MovingCamera.computeFit');
    const cfg = parseFitOptions(opts, this.width, this.height, 'MovingCamera.computeFit');
    const bounds = computeUnionWorldBounds(items, 'MovingCamera.computeFit');

    let cx = bounds.x + bounds.width * 0.5;
    let cy = bounds.y + bounds.height * 0.5;
    if (cfg.bounds) {
      const clamped = applyClampBounds(cx, cy, cfg.bounds);
      cx = clamped.x;
      cy = clamped.y;
    }

    let zoom;
    if (bounds.width > 0 || bounds.height > 0) {
      const availW = Math.max(1, cfg.width - cfg.paddingX * 2);
      const availH = Math.max(1, cfg.height - cfg.paddingY * 2);
      const zoomW = bounds.width > 0 ? availW / bounds.width : Infinity;
      const zoomH = bounds.height > 0 ? availH / bounds.height : Infinity;
      const fitZoom = Math.min(zoomW, zoomH);
      zoom = Math.max(cfg.minZoom, Math.min(cfg.maxZoom, fitZoom));
    } else {
      zoom = Math.max(cfg.minZoom, Math.min(cfg.maxZoom, this.zoom));
    }

    return {
      x: normZero(cx),
      y: normZero(cy),
      zoom: normZero(zoom),
      bounds,
    };
  }

  fitNodes(nodes, opts = {}) {
    const cfg = parseFitOptions(opts, this.width, this.height, 'MovingCamera.fitNodes');
    const fit = this.computeFit(nodes, opts);
    if (cfg.apply) {
      this.x = fit.x;
      this.y = fit.y;
      this.zoom = fit.zoom;
    }
    return this;
  }

  trackNode(node, opts = {}) {
    if (
      !node
      || typeof node !== 'object'
      || (typeof node.getWorldPosition !== 'function' && typeof node.getWorldBounds !== 'function')
    ) {
      throw new TypeError('MovingCamera.trackNode requires a Node implementing getWorldPosition() or getWorldBounds()');
    }
    const safeOpts = assertPlainObject(opts, 'MovingCamera.trackNode');
    const offset = parseOffset2D(safeOpts.offset, 'MovingCamera.trackNode.offset');
    const priority = safeOpts.priority !== undefined
      ? assertFiniteNumber(safeOpts.priority, 'MovingCamera.trackNode.priority')
      : 100;
    const bounds = parseClampBounds(safeOpts.bounds, 'MovingCamera.trackNode.bounds');
    const followRotation = safeOpts.followRotation !== undefined
      ? assertBoolean(safeOpts.followRotation, 'MovingCamera.trackNode.followRotation')
      : false;
    const autoZoomEnabled = safeOpts.autoZoom !== undefined
      ? assertBoolean(safeOpts.autoZoom, 'MovingCamera.trackNode.autoZoom')
      : false;
    const useCenter = safeOpts.useCenter !== undefined
      ? assertBoolean(safeOpts.useCenter, 'MovingCamera.trackNode.useCenter')
      : true;
    const fitCfg = autoZoomEnabled
      ? parseFitOptions(safeOpts, this.width, this.height, 'MovingCamera.trackNode')
      : null;

    const updater = (cam) => {
      let cx;
      let cy;
      if (useCenter && typeof node.getWorldBounds === 'function') {
        const wb = node.getWorldBounds();
        if (wb && Number.isFinite(wb.x) && Number.isFinite(wb.y)) {
          cx = wb.x + (wb.width ?? 0) * 0.5;
          cy = wb.y + (wb.height ?? 0) * 0.5;
        }
      }
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        const wp = typeof node.getWorldPosition === 'function' ? node.getWorldPosition() : { x: 0, y: 0 };
        cx = wp.x;
        cy = wp.y;
      }

      const targetPos = applyClampBounds(cx + offset.x, cy + offset.y, bounds);
      cam.x = targetPos.x;
      cam.y = targetPos.y;

      if (autoZoomEnabled && fitCfg) {
        const fit = cam.computeFit(node, safeOpts);
        cam.zoom = fit.zoom;
      }

      if (followRotation) {
        const chain = [];
        let curr = node;
        while (curr && typeof curr === 'object') {
          chain.push(curr);
          curr = curr.parent;
        }
        let worldRot = 0;
        let hasNodeRotation = false;
        let parity = 1;
        for (let i = chain.length - 1; i >= 0; i--) {
          const item = chain[i];
          if (typeof item.rotation === 'number' && Number.isFinite(item.rotation)) {
            worldRot += parity * item.rotation;
            hasNodeRotation = true;
          }
          const sx = typeof item.scaleX === 'number' && Number.isFinite(item.scaleX) ? item.scaleX : 1;
          const sy = typeof item.scaleY === 'number' && Number.isFinite(item.scaleY) ? item.scaleY : 1;
          if (sx * sy < 0) parity = -parity;
        }
        if (!hasNodeRotation && typeof node.getWorldMatrix === 'function') {
          const wm = node.getWorldMatrix();
          if (
            Array.isArray(wm)
            && wm.length >= 4
            && Number.isFinite(wm[0])
            && Number.isFinite(wm[1])
            && Number.isFinite(wm[2])
            && Number.isFinite(wm[3])
          ) {
            const det = wm[0] * wm[3] - wm[1] * wm[2];
            const a = det < 0 ? -wm[0] : wm[0];
            const b = det < 0 ? -wm[1] : wm[1];
            worldRot = Math.atan2(b, a);
          }
        }
        cam.rotation = normZero(-worldRot);
      }
    };

    this.addUpdater(updater, {
      priority,
      name: safeOpts.name ?? 'trackNode',
      id: safeOpts.id ?? null,
      isTracking: true,
    });

    const handle = {
      updater,
      stop: () => {
        this.removeUpdater(updater);
        this._trackingHandles.delete(handle);
      },
    };
    this._trackingHandles.add(handle);

    if (safeOpts.immediate === true) {
      updater(this);
    }
    return handle;
  }

  autoZoom(nodes, opts = {}) {
    const items = normalizeFitInputList(nodes, 'MovingCamera.autoZoom');
    const safeOpts = assertPlainObject(opts, 'MovingCamera.autoZoom');
    parseFitOptions(safeOpts, this.width, this.height, 'MovingCamera.autoZoom');
    const priority = safeOpts.priority !== undefined
      ? assertFiniteNumber(safeOpts.priority, 'MovingCamera.autoZoom.priority')
      : 100;

    const updater = (cam) => {
      cam.fitNodes(items, { ...safeOpts, apply: true });
    };

    this.addUpdater(updater, {
      priority,
      name: safeOpts.name ?? 'autoZoom',
      id: safeOpts.id ?? null,
      isTracking: true,
    });

    const handle = {
      updater,
      stop: () => {
        this.removeUpdater(updater);
        this._trackingHandles.delete(handle);
      },
    };
    this._trackingHandles.add(handle);

    if (safeOpts.immediate === true) {
      updater(this);
    }
    return handle;
  }

  stopTracking() {
    for (const handle of [...this._trackingHandles]) {
      handle.stop();
    }
    this._trackingHandles.clear();
    this._updaters = this._updaters.filter((u) => !u.isTracking);
    return this;
  }

  captureInitialState() {
    super.captureInitialState();
    this._initialState.width = this.width;
    this._initialState.height = this.height;
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._animUpdatersSuspended = false;
  }

  copy(opts = {}) {
    const safeOpts = assertPlainObject(opts, 'MovingCamera.copy');
    const copyUpdaters = Boolean(safeOpts.copyUpdaters ?? false);
    const clone = new MovingCamera({
      x: this.x,
      y: this.y,
      zoom: this.zoom,
      rotation: this.rotation,
      seed: this.seed,
      shakeTrauma: this.shakeTrauma,
      shakeFreq: this.shakeFreq,
      shakeMaxOffset: this.shakeMaxOffset,
      shakeMaxRot: this.shakeMaxRot,
      driftAmp: this.driftAmp,
      driftSpeed: this.driftSpeed,
      width: this.width,
      height: this.height,
    });
    clone._updatersSuspended = Boolean(this._updatersSuspended);
    if (copyUpdaters) {
      for (const u of this._updaters) {
        const isTracking = Boolean(u.isTracking);
        clone._updaters.push({
          fn: u.fn,
          priority: u.priority,
          id: u.id,
          name: u.name,
          isTracking,
          regOrder: null,
          localOrder: clone._updaterLocalSeq++,
        });
        if (isTracking) {
          const handle = {
            updater: u.fn,
            stop: () => {
              clone.removeUpdater(u.fn);
              clone._trackingHandles.delete(handle);
            },
          };
          clone._trackingHandles.add(handle);
        }
      }
    }
    return clone;
  }
}

// ============================================================================
// StaticCamera
// ============================================================================

export class StaticCamera extends Camera {
  constructor(opts = {}) {
    const o = assertPlainObject(opts, 'StaticCamera');
    if (o.x !== undefined) assertFiniteNumber(o.x, 'StaticCamera.x');
    if (o.y !== undefined) assertFiniteNumber(o.y, 'StaticCamera.y');
    if (o.zoom !== undefined) assertPositiveFinite(o.zoom, 'StaticCamera.zoom');
    if (o.rotation !== undefined) assertFiniteNumber(o.rotation, 'StaticCamera.rotation');
    const locked = o.locked !== undefined ? assertBoolean(o.locked, 'StaticCamera.locked') : true;

    super({
      ...o,
      shakeTrauma: 0,
      driftAmp: 0,
    });
    this.isStaticCamera = true;
    this.locked = locked;
    this._lockedPose = {
      x: this.x,
      y: this.y,
      zoom: this.zoom,
      rotation: this.rotation,
    };
  }

  getEffectivePose() {
    const pose = this.locked ? this._lockedPose : this;
    return {
      x: pose.x,
      y: pose.y,
      zoom: pose.zoom,
      rotation: pose.rotation,
      shakeTrauma: 0,
      driftAmp: 0,
      driftSpeed: 0,
    };
  }

  setLocked(locked) {
    const nextLocked = assertBoolean(locked, 'StaticCamera.setLocked');
    if (nextLocked && !this.locked) {
      const x = assertFiniteNumber(this.x, 'StaticCamera.x');
      const y = assertFiniteNumber(this.y, 'StaticCamera.y');
      const zoom = assertPositiveFinite(this.zoom, 'StaticCamera.zoom');
      const rotation = assertFiniteNumber(this.rotation, 'StaticCamera.rotation');
      this._lockedPose = { x, y, zoom, rotation };
    }
    this.locked = nextLocked;
    return this;
  }

  focusOn(targetOrBounds, opts = {}) {
    if (this.locked) {
      throw new Error('StaticCamera is locked; call setLocked(false) before focusOn()');
    }
    super.focusOn(targetOrBounds, opts);
    this._lockedPose = {
      x: this.x,
      y: this.y,
      zoom: this.zoom,
      rotation: this.rotation,
    };
    return this;
  }

  getTransformMatrix(width = LAYOUT.width, height = LAYOUT.height, _t = 0, parallax = 1) {
    if (parallax === 0) {
      return [1, 0, 0, 1, width * 0.5, height * 0.5];
    }
    const pose = this.locked ? this._lockedPose : this;
    const z = Math.pow(Math.max(0.05, pose.zoom), parallax);
    const theta = pose.rotation * parallax;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    const a = z * cos;
    const b = z * sin;
    const c = -z * sin;
    const d = z * cos;
    const tx = -pose.x * parallax;
    const ty = -pose.y * parallax;
    const e = width * 0.5 + a * tx + c * ty;
    const f = height * 0.5 + b * tx + d * ty;
    return [a, b, c, d, e, f];
  }

  captureInitialState() {
    super.captureInitialState();
    this._initialState.shakeTrauma = 0;
    this._initialState.driftAmp = 0;
    this._initialState.locked = this.locked;
    this._initialLockedPose = { ...this._lockedPose };
    return this;
  }

  resetToInitialState() {
    super.resetToInitialState();
    if (this._initialLockedPose) {
      this._lockedPose = { ...this._initialLockedPose };
    }
    this.shakeTrauma = 0;
    this.driftAmp = 0;
  }

  copy() {
    const pose = this.locked ? this._lockedPose : this;
    return new StaticCamera({
      x: pose.x,
      y: pose.y,
      zoom: pose.zoom,
      rotation: pose.rotation,
      seed: this.seed,
      locked: this.locked,
    });
  }
}

// ============================================================================
// CameraViewport
// ============================================================================

export class CameraViewport {
  constructor(opts = {}) {
    const o = assertPlainObject(opts, 'CameraViewport');
    const rawId = o.id !== undefined && o.id !== null ? o.id : 'vp_0';
    if (typeof rawId !== 'string' || rawId.trim().length === 0) {
      throw new TypeError('CameraViewport.id must be a non-empty string');
    }
    this.id = rawId.trim().normalize('NFC');

    const unit = o.unit ?? 'px';
    if (typeof unit !== 'string' || !VALID_UNITS.has(unit)) {
      throw new RangeError(`CameraViewport.unit must be 'px' or 'normalized', got "${unit}"`);
    }
    this.unit = unit;

    const defaultW = unit === 'normalized' ? 1 : LAYOUT.width;
    const defaultH = unit === 'normalized' ? 1 : LAYOUT.height;

    this.x = assertFiniteNumber(o.x ?? 0, 'CameraViewport.x');
    this.y = assertFiniteNumber(o.y ?? 0, 'CameraViewport.y');
    this.width = assertPositiveFinite(o.width ?? defaultW, 'CameraViewport.width');
    this.height = assertPositiveFinite(o.height ?? defaultH, 'CameraViewport.height');

    if (unit === 'normalized') {
      if (this.width > 1 || this.height > 1) {
        throw new RangeError(
          `CameraViewport normalized dimensions must be in (0, 1], got ${this.width}x${this.height}`,
        );
      }
    }

    if (o.camera !== undefined && o.camera !== null) {
      if (!isSingleCameraInstance(o.camera)) {
        throw new TypeError('CameraViewport.camera must be a Camera, MovingCamera, or StaticCamera instance');
      }
      this.camera = o.camera;
    } else {
      const camW = unit === 'px' ? this.width : LAYOUT.width * this.width;
      const camH = unit === 'px' ? this.height : LAYOUT.height * this.height;
      this.camera = new MovingCamera({ width: camW, height: camH });
    }

    this.visible = o.visible !== undefined ? assertBoolean(o.visible, 'CameraViewport.visible') : true;
    this.zIndex = assertFiniteNumber(o.zIndex ?? 0, 'CameraViewport.zIndex');
    this.bg = assertOptionalColorString(o.bg, 'CameraViewport.bg');
    this.borderColor = assertOptionalColorString(o.borderColor, 'CameraViewport.borderColor');
    this.borderWidth = assertNonNegativeFinite(o.borderWidth ?? 0, 'CameraViewport.borderWidth');
    this.borderRadius = assertNonNegativeFinite(o.borderRadius ?? 0, 'CameraViewport.borderRadius');
    this.label = o.label !== undefined && o.label !== null ? String(o.label).normalize('NFC') : '';
    this.labelColor = assertOptionalColorString(o.labelColor ?? '#A1A1AA', 'CameraViewport.labelColor') ?? '#A1A1AA';
    this.labelFontSize = assertPositiveFinite(o.labelFontSize ?? 14, 'CameraViewport.labelFontSize');
    this.includeHud = o.includeHud !== undefined ? assertBoolean(o.includeHud, 'CameraViewport.includeHud') : false;

    if (o.nodeFilter !== undefined && o.nodeFilter !== null && typeof o.nodeFilter !== 'function') {
      throw new TypeError(`CameraViewport.nodeFilter must be a function or null, got ${typeof o.nodeFilter}`);
    }
    this.nodeFilter = o.nodeFilter ?? null;

    this._initialState = null;
  }

  resolveRect(stageWidth = LAYOUT.width, stageHeight = LAYOUT.height) {
    const sw = assertPositiveFinite(stageWidth, 'CameraViewport.resolveRect.stageWidth');
    const sh = assertPositiveFinite(stageHeight, 'CameraViewport.resolveRect.stageHeight');
    if (this.unit === 'normalized') {
      return {
        x: normZero(this.x * sw),
        y: normZero(this.y * sh),
        width: normZero(this.width * sw),
        height: normZero(this.height * sh),
      };
    }
    return {
      x: normZero(this.x),
      y: normZero(this.y),
      width: normZero(this.width),
      height: normZero(this.height),
    };
  }

  captureInitialState() {
    this._initialState = {
      camera: this.camera,
      nodeFilter: this.nodeFilter,
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
      unit: this.unit,
      visible: this.visible,
      zIndex: this.zIndex,
      bg: this.bg,
      borderColor: this.borderColor,
      borderWidth: this.borderWidth,
      borderRadius: this.borderRadius,
      label: this.label,
      labelColor: this.labelColor,
      labelFontSize: this.labelFontSize,
      includeHud: this.includeHud,
    };
    if (typeof this.camera.captureInitialState === 'function') {
      this.camera.captureInitialState();
    }
    return this;
  }

  resetToInitialState() {
    if (this._initialState) {
      Object.assign(this, this._initialState);
    }
    if (typeof this.camera.resetToInitialState === 'function') {
      this.camera.resetToInitialState();
    }
    return this;
  }

  copy() {
    return new CameraViewport({
      id: this.id,
      camera: cloneCameraInstance(this.camera),
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
      unit: this.unit,
      visible: this.visible,
      zIndex: this.zIndex,
      bg: this.bg,
      borderColor: this.borderColor,
      borderWidth: this.borderWidth,
      borderRadius: this.borderRadius,
      label: this.label,
      labelColor: this.labelColor,
      labelFontSize: this.labelFontSize,
      includeHud: this.includeHud,
      nodeFilter: this.nodeFilter,
    });
  }
}

// ============================================================================
// MultiCamera
// ============================================================================

export function isMultiCamera(obj) {
  return Boolean(
    obj
    && typeof obj === 'object'
    && obj.isMultiCamera === true
    && typeof obj.getOrderedViewports === 'function',
  );
}

export class MultiCamera {
  constructor(viewports = [], opts = {}) {
    if (!Array.isArray(viewports)) {
      throw new TypeError(`MultiCamera viewports must be an array, got ${viewports === null ? 'null' : typeof viewports}`);
    }
    const safeOpts = assertPlainObject(opts, 'MultiCamera');

    this.isMultiCamera = true;
    this._viewports = [];
    this._viewportMap = new Map();
    this._vpAutoSeq = 0;
    this._activeViewportId = null;
    this._initialActiveViewportId = null;
    this._initialViewports = null;
    this._stage = safeOpts.stage ?? null;

    for (let i = 0; i < viewports.length; i++) {
      this.addViewport(viewports[i]);
    }

    if (safeOpts.activeViewportId !== undefined && safeOpts.activeViewportId !== null) {
      this.setActiveViewport(safeOpts.activeViewportId);
    } else if (this._viewports.length > 0) {
      this._activeViewportId = this._viewports[0].id;
    }
  }

  _attachStage(stage) {
    if (!stage) return;
    this._stage = stage;
    for (const vp of this._viewports) {
      if (vp.camera && typeof vp.camera._attachStage === 'function') {
        vp.camera._attachStage(stage);
      }
    }
  }

  addViewport(vpOrOpts) {
    let vp;
    if (vpOrOpts instanceof CameraViewport) {
      vp = vpOrOpts;
    } else if (vpOrOpts && typeof vpOrOpts === 'object' && !Array.isArray(vpOrOpts)) {
      let withId = vpOrOpts;
      if (vpOrOpts.id == null) {
        let autoId = `vp_${this._vpAutoSeq++}`;
        while (this._viewportMap.has(autoId)) {
          autoId = `vp_${this._vpAutoSeq++}`;
        }
        withId = { ...vpOrOpts, id: autoId };
      }
      vp = new CameraViewport(withId);
    } else {
      throw new TypeError('MultiCamera.addViewport requires a CameraViewport instance or options object');
    }

    if (this._viewportMap.has(vp.id)) {
      throw new RangeError(`MultiCamera duplicate viewport id "${vp.id}"`);
    }
    this._viewports.push(vp);
    this._viewportMap.set(vp.id, vp);
    if (this._stage && vp.camera && typeof vp.camera._attachStage === 'function') {
      vp.camera._attachStage(this._stage);
    }
    if (this._activeViewportId === null) {
      this._activeViewportId = vp.id;
    }
    return this;
  }

  removeViewport(idOrVp) {
    let id;
    if (idOrVp instanceof CameraViewport) {
      id = idOrVp.id;
    } else if (typeof idOrVp === 'string') {
      id = idOrVp.trim().normalize('NFC');
    } else {
      return this;
    }
    const existing = this._viewportMap.get(id);
    if (!existing) return this;
    this._viewportMap.delete(id);
    const idx = this._viewports.indexOf(existing);
    if (idx !== -1) this._viewports.splice(idx, 1);
    if (this._activeViewportId === id) {
      this._activeViewportId = this._viewports.length > 0 ? this._viewports[0].id : null;
    }
    return this;
  }

  getViewport(id) {
    if (typeof id !== 'string') return null;
    return this._viewportMap.get(id.trim().normalize('NFC')) ?? null;
  }

  getViewports() {
    return [...this._viewports];
  }

  getOrderedViewports() {
    return this._viewports
      .map((vp, idx) => ({ vp, idx }))
      .sort((a, b) => (a.vp.zIndex - b.vp.zIndex) || (a.idx - b.idx))
      .map((entry) => entry.vp);
  }

  setActiveViewport(id) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new TypeError('MultiCamera.setActiveViewport requires a non-empty viewport id string');
    }
    const normId = id.trim().normalize('NFC');
    if (!this._viewportMap.has(normId)) {
      throw new RangeError(`MultiCamera unknown viewport id "${normId}"`);
    }
    this._activeViewportId = normId;
    return this;
  }

  getActiveViewport() {
    if (this._activeViewportId !== null && this._viewportMap.has(this._activeViewportId)) {
      return this._viewportMap.get(this._activeViewportId);
    }
    return this._viewports[0] ?? null;
  }

  getActiveCamera() {
    return this.getActiveViewport()?.camera ?? null;
  }

  // ---- Single-camera proxy getters/setters & methods (delegated to active camera) ----

  _getActiveEffectivePose() {
    const c = this.getActiveCamera();
    if (!c) return null;
    return typeof c.getEffectivePose === 'function' ? c.getEffectivePose() : c;
  }

  get x() { return this._getActiveEffectivePose()?.x ?? 0; }
  set x(v) { const c = this.getActiveCamera(); if (c) c.x = v; }

  get y() { return this._getActiveEffectivePose()?.y ?? 0; }
  set y(v) { const c = this.getActiveCamera(); if (c) c.y = v; }

  get zoom() { return this._getActiveEffectivePose()?.zoom ?? 1; }
  set zoom(v) { const c = this.getActiveCamera(); if (c) c.zoom = v; }

  get rotation() { return this._getActiveEffectivePose()?.rotation ?? 0; }
  set rotation(v) { const c = this.getActiveCamera(); if (c) c.rotation = v; }

  get shakeTrauma() { return this._getActiveEffectivePose()?.shakeTrauma ?? 0; }
  set shakeTrauma(v) { const c = this.getActiveCamera(); if (c) c.shakeTrauma = v; }

  get driftAmp() { return this._getActiveEffectivePose()?.driftAmp ?? 0; }
  set driftAmp(v) { const c = this.getActiveCamera(); if (c) c.driftAmp = v; }

  get driftSpeed() { return this._getActiveEffectivePose()?.driftSpeed ?? 0; }
  set driftSpeed(v) { const c = this.getActiveCamera(); if (c) c.driftSpeed = v; }

  getTransformMatrix(width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    const cam = this.getActiveCamera();
    if (!cam) return [1, 0, 0, 1, width * 0.5, height * 0.5];
    return cam.getTransformMatrix(width, height, t, parallax);
  }

  applyTransform(ctx, width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    const cam = this.getActiveCamera();
    if (!cam) {
      ctx.transform(1, 0, 0, 1, width * 0.5, height * 0.5);
      return;
    }
    cam.applyTransform(ctx, width, height, t, parallax);
  }

  worldToScreen(wx, wy, width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    const cam = this.getActiveCamera();
    if (!cam) return transformPoint([1, 0, 0, 1, width * 0.5, height * 0.5], wx, wy);
    return cam.worldToScreen(wx, wy, width, height, t, parallax);
  }

  screenToWorld(sx, sy, width = LAYOUT.width, height = LAYOUT.height, t = 0, parallax = 1) {
    const cam = this.getActiveCamera();
    if (!cam) return { x: sx - width * 0.5, y: sy - height * 0.5 };
    return cam.screenToWorld(sx, sy, width, height, t, parallax);
  }

  focusOn(targetOrBounds, opts = {}) {
    const cam = this.getActiveCamera();
    if (!cam) {
      throw new Error('MultiCamera.focusOn requires at least one viewport camera');
    }
    cam.focusOn(targetOrBounds, opts);
    return this;
  }

  hasUpdaters(opts = {}) {
    return this._viewports.some(
      (vp) => vp.visible !== false && typeof vp.camera?.hasUpdaters === 'function' && vp.camera.hasUpdaters(opts),
    );
  }

  captureInitialState() {
    this._initialActiveViewportId = this._activeViewportId;
    this._initialViewports = [...this._viewports];
    for (const vp of this._viewports) {
      vp.captureInitialState();
    }
    return this;
  }

  resetToInitialState() {
    if (Array.isArray(this._initialViewports)) {
      this._viewports = [...this._initialViewports];
      this._viewportMap.clear();
      for (const vp of this._viewports) {
        this._viewportMap.set(vp.id, vp);
      }
    }
    if (this._initialActiveViewportId !== null && this._viewportMap.has(this._initialActiveViewportId)) {
      this._activeViewportId = this._initialActiveViewportId;
    } else {
      this._activeViewportId = this._viewports.length > 0 ? this._viewports[0].id : null;
    }
    for (const vp of this._viewports) {
      vp.resetToInitialState();
    }
    return this;
  }

  copy() {
    return new MultiCamera(
      this._viewports.map((vp) => vp.copy()),
      { activeViewportId: this._activeViewportId },
    );
  }

  // ---- Preset Factories ----

  static splitHorizontal(camLeft, camRight, opts = {}) {
    const o = assertPlainObject(opts, 'MultiCamera.splitHorizontal');
    const splitRatio = assertFiniteNumber(o.splitRatio ?? 0.5, 'MultiCamera.splitHorizontal.splitRatio');
    if (splitRatio <= 0 || splitRatio >= 1) {
      throw new RangeError(`MultiCamera.splitHorizontal splitRatio must be strictly in (0, 1), got ${splitRatio}`);
    }
    const width = assertPositiveFinite(o.width ?? LAYOUT.width, 'MultiCamera.splitHorizontal.width');
    const height = assertPositiveFinite(o.height ?? LAYOUT.height, 'MultiCamera.splitHorizontal.height');
    const gap = assertNonNegativeFinite(o.gap ?? 0, 'MultiCamera.splitHorizontal.gap');
    if (gap >= width - 2) {
      throw new RangeError(`MultiCamera.splitHorizontal gap (${gap}) must be < width - 2 (${width - 2})`);
    }
    const dividerWidth = assertNonNegativeFinite(o.dividerWidth ?? 2, 'MultiCamera.splitHorizontal.dividerWidth');
    const dividerColor = assertOptionalColorString(o.dividerColor ?? '#27272A', 'MultiCamera.splitHorizontal.dividerColor');
    const labels = Array.isArray(o.labels) ? o.labels : null;

    const availW = width - gap;
    const leftW = availW * splitRatio;
    const rightW = availW - leftW;

    const leftCam = camLeft ?? new MovingCamera({ width: leftW, height });
    const rightCam = camRight ?? new MovingCamera({ width: rightW, height });

    return new MultiCamera([
      new CameraViewport({
        id: 'left',
        camera: leftCam,
        x: 0,
        y: 0,
        width: leftW,
        height,
        borderColor: dividerWidth > 0 ? dividerColor : null,
        borderWidth: dividerWidth,
        label: labels?.[0] ?? '',
      }),
      new CameraViewport({
        id: 'right',
        camera: rightCam,
        x: leftW + gap,
        y: 0,
        width: rightW,
        height,
        borderColor: dividerWidth > 0 ? dividerColor : null,
        borderWidth: dividerWidth,
        label: labels?.[1] ?? '',
      }),
    ], { activeViewportId: 'left' });
  }

  static splitVertical(camTop, camBottom, opts = {}) {
    const o = assertPlainObject(opts, 'MultiCamera.splitVertical');
    const splitRatio = assertFiniteNumber(o.splitRatio ?? 0.5, 'MultiCamera.splitVertical.splitRatio');
    if (splitRatio <= 0 || splitRatio >= 1) {
      throw new RangeError(`MultiCamera.splitVertical splitRatio must be strictly in (0, 1), got ${splitRatio}`);
    }
    const width = assertPositiveFinite(o.width ?? LAYOUT.width, 'MultiCamera.splitVertical.width');
    const height = assertPositiveFinite(o.height ?? LAYOUT.height, 'MultiCamera.splitVertical.height');
    const gap = assertNonNegativeFinite(o.gap ?? 0, 'MultiCamera.splitVertical.gap');
    if (gap >= height - 2) {
      throw new RangeError(`MultiCamera.splitVertical gap (${gap}) must be < height - 2 (${height - 2})`);
    }
    const dividerWidth = assertNonNegativeFinite(o.dividerWidth ?? 2, 'MultiCamera.splitVertical.dividerWidth');
    const dividerColor = assertOptionalColorString(o.dividerColor ?? '#27272A', 'MultiCamera.splitVertical.dividerColor');
    const labels = Array.isArray(o.labels) ? o.labels : null;

    const availH = height - gap;
    const topH = availH * splitRatio;
    const bottomH = availH - topH;

    const topCam = camTop ?? new MovingCamera({ width, height: topH });
    const bottomCam = camBottom ?? new MovingCamera({ width, height: bottomH });

    return new MultiCamera([
      new CameraViewport({
        id: 'top',
        camera: topCam,
        x: 0,
        y: 0,
        width,
        height: topH,
        borderColor: dividerWidth > 0 ? dividerColor : null,
        borderWidth: dividerWidth,
        label: labels?.[0] ?? '',
      }),
      new CameraViewport({
        id: 'bottom',
        camera: bottomCam,
        x: 0,
        y: topH + gap,
        width,
        height: bottomH,
        borderColor: dividerWidth > 0 ? dividerColor : null,
        borderWidth: dividerWidth,
        label: labels?.[1] ?? '',
      }),
    ], { activeViewportId: 'top' });
  }

  static pictureInPicture(mainCam, pipCam, opts = {}) {
    const o = assertPlainObject(opts, 'MultiCamera.pictureInPicture');
    const corner = o.corner ?? 'top-right';
    if (typeof corner !== 'string' || !VALID_PIP_CORNERS.has(corner)) {
      throw new RangeError(
        `MultiCamera.pictureInPicture corner must be 'top-left', 'top-right', 'bottom-left', or 'bottom-right', got "${corner}"`,
      );
    }
    const width = assertPositiveFinite(o.width ?? LAYOUT.width, 'MultiCamera.pictureInPicture.width');
    const height = assertPositiveFinite(o.height ?? LAYOUT.height, 'MultiCamera.pictureInPicture.height');
    const pipWidth = assertPositiveFinite(o.pipWidth ?? 480, 'MultiCamera.pictureInPicture.pipWidth');
    const pipHeight = assertPositiveFinite(o.pipHeight ?? 270, 'MultiCamera.pictureInPicture.pipHeight');
    const margin = assertNonNegativeFinite(o.margin ?? 36, 'MultiCamera.pictureInPicture.margin');
    if (pipWidth > width || pipHeight > height) {
      throw new RangeError(
        `MultiCamera.pictureInPicture pip size (${pipWidth}x${pipHeight}) exceeds stage (${width}x${height})`,
      );
    }
    if (margin > width - pipWidth || margin > height - pipHeight) {
      throw new RangeError(
        `MultiCamera.pictureInPicture margin (${margin}) places PiP (${pipWidth}x${pipHeight}) off-stage (${width}x${height})`,
      );
    }
    const borderColor = assertOptionalColorString(o.borderColor ?? '#52525B', 'MultiCamera.pictureInPicture.borderColor');
    const borderWidth = assertNonNegativeFinite(o.borderWidth ?? 2, 'MultiCamera.pictureInPicture.borderWidth');
    const borderRadius = assertNonNegativeFinite(o.borderRadius ?? 12, 'MultiCamera.pictureInPicture.borderRadius');
    const bg = assertOptionalColorString(o.bg ?? '#060608', 'MultiCamera.pictureInPicture.bg');
    const label = o.label !== undefined && o.label !== null ? String(o.label).normalize('NFC') : '';
    const mainLabel = o.mainLabel !== undefined && o.mainLabel !== null ? String(o.mainLabel).normalize('NFC') : '';

    let px;
    let py;
    if (corner === 'top-left') {
      px = margin;
      py = margin;
    } else if (corner === 'top-right') {
      px = width - pipWidth - margin;
      py = margin;
    } else if (corner === 'bottom-left') {
      px = margin;
      py = height - pipHeight - margin;
    } else {
      px = width - pipWidth - margin;
      py = height - pipHeight - margin;
    }

    return new MultiCamera([
      new CameraViewport({
        id: 'main',
        camera: mainCam ?? new MovingCamera({ width, height }),
        x: 0,
        y: 0,
        width,
        height,
        zIndex: 0,
        label: mainLabel,
      }),
      new CameraViewport({
        id: 'pip',
        camera: pipCam ?? new MovingCamera({ width: pipWidth, height: pipHeight }),
        x: px,
        y: py,
        width: pipWidth,
        height: pipHeight,
        zIndex: 10,
        bg,
        borderColor,
        borderWidth,
        borderRadius,
        label,
      }),
    ], { activeViewportId: 'main' });
  }

  static quadGrid(cams = [], opts = {}) {
    if (!Array.isArray(cams)) {
      throw new TypeError(`MultiCamera.quadGrid cams must be an array, got ${cams === null ? 'null' : typeof cams}`);
    }
    if (cams.length > 4) {
      throw new RangeError(`MultiCamera.quadGrid accepts at most 4 cameras, got ${cams.length}`);
    }
    const o = assertPlainObject(opts, 'MultiCamera.quadGrid');
    const width = assertPositiveFinite(o.width ?? LAYOUT.width, 'MultiCamera.quadGrid.width');
    const height = assertPositiveFinite(o.height ?? LAYOUT.height, 'MultiCamera.quadGrid.height');
    const gap = assertNonNegativeFinite(o.gap ?? 0, 'MultiCamera.quadGrid.gap');
    if (gap >= width - 2 || gap >= height - 2) {
      throw new RangeError(`MultiCamera.quadGrid gap (${gap}) exceeds available stage dimensions`);
    }
    const borderColor = assertOptionalColorString(o.borderColor ?? '#27272A', 'MultiCamera.quadGrid.borderColor');
    const borderWidth = assertNonNegativeFinite(o.borderWidth ?? 2, 'MultiCamera.quadGrid.borderWidth');
    const labels = Array.isArray(o.labels) ? o.labels : null;

    const cellW = (width - gap) * 0.5;
    const cellH = (height - gap) * 0.5;
    const slots = [
      { id: 'top-left', x: 0, y: 0 },
      { id: 'top-right', x: cellW + gap, y: 0 },
      { id: 'bottom-left', x: 0, y: cellH + gap },
      { id: 'bottom-right', x: cellW + gap, y: cellH + gap },
    ];

    const vps = slots.map((slot, i) => {
      const cam = cams[i] ?? new MovingCamera({ width: cellW, height: cellH });
      return new CameraViewport({
        id: slot.id,
        camera: cam,
        x: slot.x,
        y: slot.y,
        width: cellW,
        height: cellH,
        borderColor: borderWidth > 0 ? borderColor : null,
        borderWidth,
        label: labels?.[i] ?? '',
      });
    });

    return new MultiCamera(vps, { activeViewportId: 'top-left' });
  }
}

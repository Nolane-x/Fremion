/**
 * Scene Graph Node Base Class
 * Deterministic scene-scoped IDs, deep initial state snapshotting,
 * full 2D homogeneous affine transforms & bounds, and render state isolation.
 */

import { LAYOUT } from './palette.js';

export function quantizeFrame(frame, compositionFps = 60, fpsStep = null, phaseFrames = 0) {
  if (!Number.isFinite(frame)) {
    throw new TypeError(`quantizeFrame expects finite frame, got ${frame}`);
  }
  const baseFrame = Math.round(frame);
  if (!fpsStep || !Number.isFinite(fpsStep) || fpsStep <= 0 || fpsStep >= compositionFps) {
    return baseFrame === 0 ? 0 : baseFrame;
  }
  const phase = Math.round(phaseFrames || 0);
  const shifted = Math.max(0, baseFrame - phase);
  const bucket = Math.floor((shifted * fpsStep) / compositionFps + 1e-9);
  const res = bucket === 0 ? phase : Math.ceil((bucket * compositionFps) / fpsStep - 1e-9) + phase;
  return res === 0 ? 0 : res;
}

export function quantizeTime(t, compositionFps = 60, fpsStep = null, phaseFrames = 0) {
  if (!Number.isFinite(t)) {
    throw new TypeError(`quantizeTime expects finite t, got ${t}`);
  }
  if (!fpsStep || !Number.isFinite(fpsStep) || fpsStep <= 0 || fpsStep >= compositionFps) {
    return t;
  }
  const frame = Math.round(t * compositionFps);
  return quantizeFrame(frame, compositionFps, fpsStep, phaseFrames) / compositionFps;
}

export function mulMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function transformPoint(m, x, y) {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

export function invertMatrix(m) {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return null;
  const invDet = 1 / det;
  return [
    d * invDet,
    -b * invDet,
    -c * invDet,
    a * invDet,
    (c * f - d * e) * invDet,
    (b * e - a * f) * invDet,
  ];
}

function isDomNode(val) {
  if (!val || typeof val !== 'object') return false;
  if (typeof Element !== 'undefined' && val instanceof Element) return true;
  return typeof val.nodeType === 'number' && typeof val.nodeName === 'string';
}

export function isPlainObject(val) {
  if (!val || typeof val !== 'object') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function deepClone(val, seen = new WeakMap()) {
  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t === 'number' || t === 'boolean' || t === 'string' || t === 'bigint' || t === 'symbol') {
    return val;
  }
  if (t === 'function' || isDomNode(val)) return undefined;
  if (ArrayBuffer.isView(val) && !(val instanceof DataView)) {
    return new val.constructor(val);
  }
  if (val instanceof Date) {
    return new Date(val.getTime());
  }
  if (seen.has(val)) return seen.get(val);
  if (Array.isArray(val)) {
    const out = new Array(val.length);
    seen.set(val, out);
    for (let i = 0; i < val.length; i++) {
      const cloned = deepClone(val[i], seen);
      out[i] = cloned === undefined && val[i] !== undefined ? null : cloned;
    }
    return out;
  }
  if (isPlainObject(val)) {
    const out = {};
    seen.set(val, out);
    for (const [k, v] of Object.entries(val)) {
      if (typeof v === 'function' || isDomNode(v)) continue;
      const cloned = deepClone(v, seen);
      if (cloned !== undefined || v === undefined) {
        out[k] = cloned;
      }
    }
    return out;
  }
  // Non-plain class instances are not cloned into state snapshots
  return undefined;
}

export function normalizeClipRect(cr) {
  if (!cr || typeof cr !== 'object') return null;
  return {
    x: cr.x ?? 0,
    y: cr.y ?? 0,
    width: cr.width ?? cr.w ?? 0,
    height: cr.height ?? cr.h ?? 0,
  };
}

function assertFiniteClipNumber(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`clipShape ${label} must be a finite number, got ${val}`);
  }
  return val === 0 ? 0 : val;
}

function assertNonNegClipNumber(val, label) {
  const n = assertFiniteClipNumber(val, label);
  if (n < 0) {
    throw new RangeError(`clipShape ${label} must be >= 0, got ${val}`);
  }
  return n;
}

/**
 * Validate and normalize a non-rectangular `Node.clipShape` descriptor:
 * - `{ type: 'circle', cx, cy, r }`
 * - `{ type: 'roundedRect', x, y, width, height, radius }`
 * - `{ type: 'polygon', points: [[x, y], ...] }`
 */
export function normalizeClipShape(cs) {
  if (cs === null || cs === undefined) return null;
  if (typeof cs !== 'object' || Array.isArray(cs)) {
    throw new TypeError(`Node clipShape must be a plain object or null, got ${Array.isArray(cs) ? 'array' : typeof cs}`);
  }
  const type = cs.type;
  if (typeof type !== 'string') {
    throw new TypeError(`Node clipShape.type must be a string, got ${typeof type}`);
  }

  if (type === 'circle') {
    const cx = assertFiniteClipNumber(cs.cx ?? 0, 'circle.cx');
    const cy = assertFiniteClipNumber(cs.cy ?? 0, 'circle.cy');
    const rawR = cs.r !== undefined ? cs.r : cs.radius;
    const r = assertNonNegClipNumber(rawR, 'circle.r');
    return { type: 'circle', cx, cy, r };
  }

  if (type === 'roundedRect') {
    const x = assertFiniteClipNumber(cs.x ?? 0, 'roundedRect.x');
    const y = assertFiniteClipNumber(cs.y ?? 0, 'roundedRect.y');
    const rawW = cs.width !== undefined ? cs.width : cs.w;
    const rawH = cs.height !== undefined ? cs.height : cs.h;
    const width = assertNonNegClipNumber(rawW, 'roundedRect.width');
    const height = assertNonNegClipNumber(rawH, 'roundedRect.height');
    const rawRad = cs.radius !== undefined ? cs.radius : (cs.r ?? 0);
    const radius = assertNonNegClipNumber(rawRad, 'roundedRect.radius');
    return { type: 'roundedRect', x, y, width, height, radius };
  }

  if (type === 'polygon') {
    if (!Array.isArray(cs.points)) {
      throw new TypeError('clipShape polygon.points must be an array of [x, y] points');
    }
    if (cs.points.length < 3) {
      throw new RangeError(`clipShape polygon requires at least 3 points, got ${cs.points.length}`);
    }
    const points = cs.points.map((pt, idx) => {
      let px;
      let py;
      if (Array.isArray(pt)) {
        if (pt.length < 2) {
          throw new TypeError(`clipShape polygon.points[${idx}] must have at least 2 coordinates`);
        }
        px = pt[0];
        py = pt[1];
      } else if (pt && typeof pt === 'object') {
        px = pt.x;
        py = pt.y;
      } else {
        throw new TypeError(`clipShape polygon.points[${idx}] must be [x, y] or { x, y }`);
      }
      return [
        assertFiniteClipNumber(px, `polygon.points[${idx}][0]`),
        assertFiniteClipNumber(py, `polygon.points[${idx}][1]`),
      ];
    });
    return { type: 'polygon', points };
  }

  throw new RangeError(`Unsupported clipShape type "${type}". Expected 'circle', 'roundedRect', or 'polygon'`);
}

export class Node {
  constructor(opts = {}) {
    this._explicitId = opts.id != null;
    this._stage = opts.stage ?? null;
    this._idPrefix = opts.idPrefix || 'node';
    this._localChildSeq = 0;

    if (this._explicitId) {
      this.id = String(opts.id);
    } else if (this._stage && typeof this._stage.allocateId === 'function') {
      this.id = this._stage.allocateId(this._idPrefix);
    } else {
      this.id = opts.fallbackId ? String(opts.fallbackId) : this._idPrefix;
    }

    this.type = this.constructor.name;
    this.x = opts.x ?? 0;
    this.y = opts.y ?? 0;
    this.scaleX = opts.scaleX ?? opts.scale ?? 1;
    this.scaleY = opts.scaleY ?? opts.scale ?? 1;
    this.rotation = opts.rotation ?? 0; // radians
    this.opacity = opts.opacity ?? 1;
    this.visible = opts.visible ?? true;

    // Parallax factor: 1.0 = world plane, < 1 = distant background, 0 = screen-locked HUD
    this.parallax = opts.parallax ?? 1;
    this.zIndex = opts.zIndex ?? 0;

    // Determinism & render-pass metadata
    this.isTimeDependent = Boolean(opts.isTimeDependent ?? false);
    this.overlay = Boolean(opts.overlay ?? false);

    // Optional stepped-framerate cadence (e.g. 12fps inside a 60fps composition)
    const rawFpsStep = opts.fpsStep ?? null;
    if (rawFpsStep !== null && (typeof rawFpsStep !== 'number' || !Number.isFinite(rawFpsStep) || rawFpsStep <= 0)) {
      throw new RangeError(`Node fpsStep must be null or a finite number > 0, got ${rawFpsStep}`);
    }
    this.fpsStep = rawFpsStep;
    const rawFpsPhase = opts.fpsPhase ?? 0;
    if (typeof rawFpsPhase !== 'number' || !Number.isFinite(rawFpsPhase)) {
      throw new RangeError(`Node fpsPhase must be a finite number, got ${rawFpsPhase}`);
    }
    this.fpsPhase = rawFpsPhase;

    // Visual styling hooks
    this.glowColor = opts.glowColor ?? null;
    this.glowBlur = opts.glowBlur ?? 0;
    this.blendMode = opts.blendMode ?? 'source-over';

    // Clipping masks (optional local rect and/or non-rectangular shape)
    this.clipRect = opts.clipRect ? normalizeClipRect(opts.clipRect) : null;
    this.clipShape = opts.clipShape !== undefined && opts.clipShape !== null
      ? normalizeClipShape(opts.clipShape)
      : null;

    // Hierarchy
    this.parent = null;
    this.children = [];

    // Metadata for VisualAuditor
    this.meta = opts.meta ? { ...opts.meta } : {};

    // Snapshot of initial animatable props for deterministic reset on seek
    this._initialState = null;

    // Frame-pure reactive updaters & Manim saveState()/restoreState() snapshot
    this._updaters = [];
    this._updaterLocalSeq = 0;
    this._updatersSuspended = false;
    this._savedState = null;
  }

  get scale() {
    return (this.scaleX + this.scaleY) * 0.5;
  }

  set scale(v) {
    this.scaleX = v;
    this.scaleY = v;
  }

  _attachStage(stage) {
    if (!stage) return;
    if (this._stage !== stage) {
      this._stage = stage;
      if (!this._explicitId && typeof stage.allocateId === 'function') {
        this.id = stage.allocateId(this._idPrefix);
      }
      if (Array.isArray(this._updaters) && this._updaters.length > 0 && typeof stage.allocateUpdaterOrder === 'function') {
        for (const u of this._updaters) {
          if (u.regOrder === null) {
            u.regOrder = stage.allocateUpdaterOrder();
          }
        }
      }
    }
    for (const child of this.children) {
      child._attachStage(stage);
    }
  }

  add(...nodes) {
    for (const child of nodes) {
      if (!child) continue;
      if (child.parent) child.parent.remove(child);
      child.parent = this;
      this.children.push(child);
      if (this._stage) {
        child._attachStage(this._stage);
      } else if (!child._explicitId && !child._stage) {
        child.id = `${this.id}_c${++this._localChildSeq}`;
      }
    }
    return this;
  }

  remove(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parent = null;
    }
    return this;
  }

  /**
   * Register a deterministic frame-pure updater `fn(node, t, frame, timeline)`.
   * Executed globally in ascending `(priority, regOrder)` order before `onTimelineEvaluate()`.
   */
  addUpdater(fn, opts = {}) {
    if (typeof fn !== 'function') {
      throw new TypeError(`Node.addUpdater requires a function, got ${fn === null ? 'null' : typeof fn}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const priority = safeOpts.priority ?? 0;
    if (typeof priority !== 'number' || !Number.isFinite(priority)) {
      throw new RangeError(`Node.addUpdater priority must be a finite number, got ${priority}`);
    }
    const id = safeOpts.id !== undefined && safeOpts.id !== null ? String(safeOpts.id) : null;
    if (id !== null) {
      this._updaters = this._updaters.filter((u) => u.id !== id);
    }
    const regOrder = this._stage && typeof this._stage.allocateUpdaterOrder === 'function'
      ? this._stage.allocateUpdaterOrder()
      : null;
    this._updaters.push({
      fn,
      priority,
      id,
      regOrder,
      localOrder: this._updaterLocalSeq++,
    });
    return this;
  }

  removeUpdater(fnOrId) {
    if (typeof fnOrId === 'function') {
      this._updaters = this._updaters.filter((u) => u.fn !== fnOrId);
    } else if (fnOrId !== undefined && fnOrId !== null) {
      const targetId = String(fnOrId);
      this._updaters = this._updaters.filter((u) => u.id !== targetId);
    }
    return this;
  }

  clearUpdaters() {
    this._updaters = [];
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

  _capturePropSnapshot() {
    const snap = {};
    for (const [k, v] of Object.entries(this)) {
      if (k.startsWith('_') || k === 'parent' || k === 'children' || k === 'meta' || k === 'id' || k === 'type') continue;
      if (k === 'value' && this._valueSignal != null) continue;
      if (typeof v === 'function' || isDomNode(v)) continue;
      if (v === null || v === undefined || typeof v !== 'object') {
        snap[k] = v;
      } else {
        const cloned = deepClone(v);
        if (cloned !== undefined) {
          snap[k] = cloned;
        }
      }
    }
    return snap;
  }

  _applyPropSnapshot(snap) {
    if (!snap) return;
    for (const [k, v] of Object.entries(snap)) {
      if (k === 'id' || k === 'type') continue;
      if (k === 'value' && this._valueSignal != null) continue;
      if (v === null || v === undefined || typeof v !== 'object') {
        this[k] = v;
      } else {
        this[k] = deepClone(v);
      }
    }
  }

  /**
   * Save a Manim-style target snapshot of this node's current properties (and children by default)
   * for later `restoreState()` or `restore(timeline, node)` animation.
   */
  saveState(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    this._savedState = this._capturePropSnapshot();
    if (safeOpts.recursive !== false) {
      for (const c of this.children) {
        if (typeof c.saveState === 'function') c.saveState(safeOpts);
      }
    }
    return this;
  }

  getSavedState() {
    return this._savedState ? deepClone(this._savedState) : null;
  }

  /**
   * Immediately restore this node's properties to the snapshot captured by `saveState()`.
   * Throws loudly if `saveState()` was never called.
   */
  restoreState(opts = {}) {
    if (!this._savedState) {
      throw new Error(`Node "${this.id}" has no saved state; call saveState() first`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    this._applyPropSnapshot(this._savedState);
    if (safeOpts.recursive !== false) {
      for (const c of this.children) {
        if (c && c._savedState && typeof c.restoreState === 'function') {
          c.restoreState(safeOpts);
        }
      }
    }
    return this;
  }

  /**
   * Deep-snapshot initial properties (primitives, arrays, typed arrays, plain objects)
   * so timeline can deterministically reset state before evaluating any frame.
   */
  captureInitialState() {
    this._initialState = this._capturePropSnapshot();
    for (const c of this.children) c.captureInitialState();
    return this;
  }

  resetToInitialState() {
    if (this._initialState) {
      this._applyPropSnapshot(this._initialState);
    }
    for (const c of this.children) c.resetToInitialState();
  }

  /**
   * Local bounding box { x, y, width, height } centered on node origin.
   * Subclasses override this for accurate camera focus & visual layout audits.
   */
  getLocalBounds() {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  getAnalyticalBounds() {
    return this.getLocalBounds();
  }

  getEffectiveFpsStep() {
    let curr = this;
    while (curr) {
      if (curr.fpsStep != null) {
        return curr.fpsStep;
      }
      curr = curr.parent;
    }
    return null;
  }

  getEffectiveFpsPhase() {
    let curr = this;
    while (curr) {
      if (curr.fpsStep != null) {
        return curr.fpsPhase ?? 0;
      }
      curr = curr.parent;
    }
    return this.fpsPhase ?? 0;
  }

  /**
   * Local 2D homogeneous affine matrix T(x, y) * R(rotation) * S(scaleX, scaleY)
   * stored in Canvas2D order [a, b, c, d, e, f].
   */
  getLocalMatrix() {
    const cos = Math.cos(this.rotation);
    const sin = Math.sin(this.rotation);
    return [
      this.scaleX * cos,
      this.scaleX * sin,
      -this.scaleY * sin,
      this.scaleY * cos,
      this.x,
      this.y,
    ];
  }

  getWorldMatrix() {
    const local = this.getLocalMatrix();
    if (!this.parent) return local;
    return mulMatrix(this.parent.getWorldMatrix(), local);
  }

  getWorldPosition() {
    const m = this.getWorldMatrix();
    return { x: m[4], y: m[5] };
  }

  getWorldBounds() {
    const lb = this.getLocalBounds();
    const m = this.getWorldMatrix();
    const lx = lb.x ?? 0;
    const ly = lb.y ?? 0;
    const lw = lb.width ?? 0;
    const lh = lb.height ?? 0;

    const p1 = transformPoint(m, lx, ly);
    const p2 = transformPoint(m, lx + lw, ly);
    const p3 = transformPoint(m, lx + lw, ly + lh);
    const p4 = transformPoint(m, lx, ly + lh);

    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  getEffectiveParallax() {
    let curr = this;
    let topWorldNode = this;
    while (curr) {
      if (curr === this._stage?.hud || curr.id === 'stage_hud' || curr.parent?.id === 'stage_hud') {
        return 0;
      }
      if (curr.parent && curr.parent.id === 'stage_root') {
        topWorldNode = curr;
        break;
      }
      if (!curr.parent) {
        topWorldNode = curr;
      }
      curr = curr.parent;
    }
    return topWorldNode.parallax ?? 1;
  }

  getScreenBounds(camera, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    const effectiveParallax = this.getEffectiveParallax();
    const camMat = camera
      ? camera.getTransformMatrix(width, height, t, effectiveParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const screenMat = mulMatrix(camMat, this.getWorldMatrix());

    const lb = this.getLocalBounds();
    const lx = lb.x ?? 0;
    const ly = lb.y ?? 0;
    const lw = lb.width ?? 0;
    const lh = lb.height ?? 0;

    const p1 = transformPoint(screenMat, lx, ly);
    const p2 = transformPoint(screenMat, lx + lw, ly);
    const p3 = transformPoint(screenMat, lx + lw, ly + lh);
    const p4 = transformPoint(screenMat, lx, ly + lh);

    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);

    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  /**
   * Render node and its sorted children onto Canvas2D context.
   * Isolates blendMode and glowColor/glowBlur to this.draw() via an inner save/restore.
   */
  render(ctx, t, stage) {
    if (!this.visible || this.opacity <= 0.001) return;

    ctx.save();
    ctx.globalAlpha *= Math.max(0, Math.min(1, this.opacity));

    ctx.translate(this.x, this.y);
    if (this.rotation !== 0) ctx.rotate(this.rotation);
    if (this.scaleX !== 1 || this.scaleY !== 1) ctx.scale(this.scaleX, this.scaleY);

    if (this.clipRect) {
      const cr = normalizeClipRect(this.clipRect);
      ctx.beginPath();
      ctx.rect(cr.x, cr.y, cr.width, cr.height);
      ctx.clip();
    }

    if (this.clipShape) {
      const cs = normalizeClipShape(this.clipShape);
      ctx.beginPath();
      if (cs.type === 'circle') {
        ctx.arc(cs.cx, cs.cy, cs.r, 0, Math.PI * 2);
      } else if (cs.type === 'roundedRect') {
        const rr = Math.min(cs.radius, cs.width * 0.5, cs.height * 0.5);
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(cs.x, cs.y, cs.width, cs.height, rr);
        } else {
          const { x, y, width: w, height: h } = cs;
          ctx.moveTo(x + rr, y);
          ctx.arcTo(x + w, y, x + w, y + h, rr);
          ctx.arcTo(x + w, y + h, x, y + h, rr);
          ctx.arcTo(x, y + h, x, y, rr);
          ctx.arcTo(x, y, x + w, y, rr);
          ctx.closePath();
        }
      } else if (cs.type === 'polygon') {
        ctx.moveTo(cs.points[0][0], cs.points[0][1]);
        for (let i = 1; i < cs.points.length; i++) {
          ctx.lineTo(cs.points[i][0], cs.points[i][1]);
        }
        ctx.closePath();
      }
      ctx.clip();
    }

    // Isolate node-own blendMode & shadow glow from children
    const compFps = stage?.fps ?? LAYOUT.fps;
    const effFpsStep = this.getEffectiveFpsStep();
    const effFpsPhase = this.getEffectiveFpsPhase();
    const tEff = (typeof t === 'number' && Number.isFinite(t))
      ? quantizeTime(t, compFps, effFpsStep, effFpsPhase)
      : t;

    ctx.save();
    if (this.blendMode && this.blendMode !== 'source-over') {
      ctx.globalCompositeOperation = this.blendMode;
    }
    if (this.glowColor && this.glowBlur > 0) {
      ctx.shadowColor = this.glowColor;
      ctx.shadowBlur = this.glowBlur;
    }
    this.draw(ctx, tEff, stage);
    ctx.restore();

    if (this.children.length > 0) {
      const sorted = this.children.slice().sort((a, b) => a.zIndex - b.zIndex);
      for (const child of sorted) {
        child.render(ctx, t, stage);
      }
    }

    ctx.restore();
  }

  /** Override in subclasses */
  draw(_ctx, _t, _stage) {}
}

export class Group extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'group', ...opts });
  }

  getLocalBounds() {
    if (!this.children || this.children.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const child of this.children) {
      if (!child || child.visible === false || typeof child.getLocalBounds !== 'function') {
        continue;
      }
      const lb = child.getLocalBounds();
      if (!lb) continue;
      const lx = lb.x ?? 0;
      const ly = lb.y ?? 0;
      const lw = lb.width ?? 0;
      const lh = lb.height ?? 0;
      if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lw) || !Number.isFinite(lh)) {
        continue;
      }
      if (lw <= 0 && lh <= 0) {
        continue;
      }

      const m = child.getLocalMatrix();
      const corners = [
        transformPoint(m, lx, ly),
        transformPoint(m, lx + lw, ly),
        transformPoint(m, lx + lw, ly + lh),
        transformPoint(m, lx, ly + lh),
      ];
      for (const p of corners) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const norm = (v) => (Object.is(v, -0) ? 0 : v);
    return {
      x: norm(minX),
      y: norm(minY),
      width: norm(Math.max(0, maxX - minX)),
      height: norm(Math.max(0, maxY - minY)),
    };
  }
}

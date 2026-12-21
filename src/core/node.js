/**
 * Scene Graph Node Base Class
 * Deterministic scene-scoped IDs, deep initial state snapshotting,
 * full 2D homogeneous affine transforms & bounds, and render state isolation.
 */

import { LAYOUT } from './palette.js';
import { Signal, ValueTracker } from './signal.js';

const CARDINAL_DIR_ALIASES = Object.freeze({
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  top: [0, -1],
  down: [0, 1],
  bottom: [0, 1],
});

const CORNER_DIR_ALIASES = Object.freeze({
  tl: [-1, -1],
  ul: [-1, -1],
  topleft: [-1, -1],
  'top-left': [-1, -1],
  top_left: [-1, -1],
  upleft: [-1, -1],
  'up-left': [-1, -1],
  tr: [1, -1],
  ur: [1, -1],
  topright: [1, -1],
  'top-right': [1, -1],
  top_right: [1, -1],
  upright: [1, -1],
  'up-right': [1, -1],
  bl: [-1, 1],
  dl: [-1, 1],
  bottomleft: [-1, 1],
  'bottom-left': [-1, 1],
  bottom_left: [-1, 1],
  downleft: [-1, 1],
  'down-left': [-1, 1],
  br: [1, 1],
  dr: [1, 1],
  bottomright: [1, 1],
  'bottom-right': [1, 1],
  bottom_right: [1, 1],
  downright: [1, 1],
  'down-right': [1, 1],
});

const HORIZ_ALIGNS = new Set(['center', 'top', 'bottom', 'start', 'end']);
const VERT_ALIGNS = new Set(['center', 'left', 'right', 'start', 'end']);
const GRID_ALIGNS_X = new Set(['left', 'center', 'right', 'start', 'end']);
const GRID_ALIGNS_Y = new Set(['top', 'center', 'bottom', 'start', 'end']);
const VALID_LINE_CAPS = new Set(['butt', 'round', 'square']);
const VALID_LINE_JOINS = new Set(['miter', 'round', 'bevel']);

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function safeZIndex(node) {
  const z = node?.zIndex;
  return typeof z === 'number' && Number.isFinite(z) ? z : 0;
}

function assertFiniteNum(val, fnName, argName) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${fnName} "${argName}" must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function parsePoint2D(pt, fnName, argName = 'point') {
  if (pt instanceof Node) {
    return { x: normZero(pt.x), y: normZero(pt.y) };
  }
  if (Array.isArray(pt) && pt.length >= 2) {
    return {
      x: assertFiniteNum(pt[0], fnName, `${argName}[0]`),
      y: assertFiniteNum(pt[1], fnName, `${argName}[1]`),
    };
  }
  if (pt && typeof pt === 'object') {
    return {
      x: assertFiniteNum(pt.x, fnName, `${argName}.x`),
      y: assertFiniteNum(pt.y, fnName, `${argName}.y`),
    };
  }
  throw new TypeError(`${fnName} expects { x, y }, [x, y], or Node for "${argName}"`);
}

function parseVector2D(vec, fnName, argName = 'direction') {
  if (Array.isArray(vec)) {
    if (vec.length < 2) {
      throw new RangeError(`${fnName} "${argName}" vector must have at least 2 numeric components`);
    }
    return {
      dx: assertFiniteNum(vec[0], fnName, `${argName}[0]`),
      dy: assertFiniteNum(vec[1], fnName, `${argName}[1]`),
    };
  }
  if (vec && typeof vec === 'object') {
    return {
      dx: assertFiniteNum(vec.x, fnName, `${argName}.x`),
      dy: assertFiniteNum(vec.y, fnName, `${argName}.y`),
    };
  }
  return null;
}

function parseDirection2D(input, fnName, { allowZero = false, allowCenter = false, mode = 'any' } = {}) {
  if (typeof input === 'string') {
    const key = input.trim().toLowerCase();
    if (allowCenter && (key === 'center' || key === 'origin')) {
      return { dx: 0, dy: 0, isVector: false, raw: input };
    }
    if (mode !== 'corner' && Object.hasOwn(CARDINAL_DIR_ALIASES, key)) {
      const [dx, dy] = CARDINAL_DIR_ALIASES[key];
      return { dx, dy, isVector: false, raw: input };
    }
    if (mode !== 'cardinal' && Object.hasOwn(CORNER_DIR_ALIASES, key)) {
      const [dx, dy] = CORNER_DIR_ALIASES[key];
      return { dx, dy, isVector: false, raw: input };
    }
    throw new RangeError(`${fnName} invalid direction "${input}"`);
  }
  const v = parseVector2D(input, fnName, 'direction');
  if (!v) {
    throw new TypeError(`${fnName} direction must be a string or 2D vector [dx, dy] / { x, y }, got ${input === null ? 'null' : typeof input}`);
  }
  if (!allowZero && Math.abs(v.dx) < 1e-12 && Math.abs(v.dy) < 1e-12) {
    throw new RangeError(`${fnName} direction vector must be non-zero`);
  }
  if (mode === 'corner' && (Math.abs(v.dx) < 1e-12 || Math.abs(v.dy) < 1e-12)) {
    throw new RangeError(`${fnName} corner vector must have non-zero x and y components, got [${v.dx}, ${v.dy}]`);
  }
  if (mode === 'cardinal' && Math.abs(v.dx) >= 1e-12 && Math.abs(v.dy) >= 1e-12) {
    throw new RangeError(`${fnName} cardinal direction vector must be axis-aligned (one component 0), got [${v.dx}, ${v.dy}]`);
  }
  return { dx: v.dx, dy: v.dy, isVector: true, raw: input };
}

function resolveReflectionSpec(pointOrLineA, maybeB, fnName = 'reflectPoint2D') {
  if (typeof pointOrLineA === 'string') {
    if (maybeB !== undefined && maybeB !== null) {
      throw new RangeError(`${fnName} axis string "${pointOrLineA}" does not accept a second point argument`);
    }
    const axis = pointOrLineA.trim().toLowerCase();
    if (axis === 'x') {
      return { kind: 'line', ax: 0, ay: 0, ux: 1, uy: 0, theta: 0 };
    }
    if (axis === 'y') {
      return { kind: 'line', ax: 0, ay: 0, ux: 0, uy: 1, theta: Math.PI * 0.5 };
    }
    throw new RangeError(`${fnName} axis must be 'x' or 'y', got "${pointOrLineA}"`);
  }

  if (maybeB !== undefined && maybeB !== null) {
    const a = parsePoint2D(pointOrLineA, fnName, 'lineA');
    const b = parsePoint2D(maybeB, fnName, 'lineB');
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (!Number.isFinite(len) || len < 1e-12) {
      throw new RangeError(`${fnName} reflection line requires two distinct points`);
    }
    return {
      kind: 'line',
      ax: a.x,
      ay: a.y,
      ux: dx / len,
      uy: dy / len,
      theta: Math.atan2(dy, dx),
    };
  }

  const center = pointOrLineA === undefined
    ? { x: 0, y: 0 }
    : parsePoint2D(pointOrLineA, fnName, 'point');
  return { kind: 'point', cx: center.x, cy: center.y };
}

/**
 * Pure 2D reflection of `pt` (`{ x, y }` or `[x, y]`) across:
 * - axis `'x'` (y = 0) or `'y'` (x = 0),
 * - a line through two distinct points `(lineA, lineB)`, or
 * - a center point `point` (180° point inversion).
 */
export function reflectPoint2D(pt, pointOrLineA = { x: 0, y: 0 }, maybeB = undefined) {
  const p = parsePoint2D(pt, 'reflectPoint2D', 'pt');
  const spec = resolveReflectionSpec(pointOrLineA, maybeB, 'reflectPoint2D');
  if (spec.kind === 'point') {
    return {
      x: normZero(2 * spec.cx - p.x),
      y: normZero(2 * spec.cy - p.y),
    };
  }
  const vx = p.x - spec.ax;
  const vy = p.y - spec.ay;
  const proj = vx * spec.ux + vy * spec.uy;
  const qx = spec.ax + proj * spec.ux;
  const qy = spec.ay + proj * spec.uy;
  return {
    x: normZero(2 * qx - p.x),
    y: normZero(2 * qy - p.y),
  };
}

function transformRectBounds(lb, mat) {
  const lx = lb?.x ?? 0;
  const ly = lb?.y ?? 0;
  const lw = lb?.width ?? 0;
  const lh = lb?.height ?? 0;
  const p1 = transformPoint(mat, lx, ly);
  const p2 = transformPoint(mat, lx + lw, ly);
  const p3 = transformPoint(mat, lx + lw, ly + lh);
  const p4 = transformPoint(mat, lx, ly + lh);
  const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
  const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
  const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
  const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
  return {
    x: normZero(minX),
    y: normZero(minY),
    width: normZero(Math.max(0, maxX - minX)),
    height: normZero(Math.max(0, maxY - minY)),
  };
}

function getLayoutLocalBounds(node, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  if (safeOpts.analytical === true && typeof node.getAnalyticalBounds === 'function') {
    return node.getAnalyticalBounds();
  }
  return node.getLocalBounds();
}

function getBoundsInParent(node, opts = {}) {
  return transformRectBounds(getLayoutLocalBounds(node, opts), node.getLocalMatrix());
}

function getBoundsInWorld(node, opts = {}) {
  if (opts?.analytical === true && typeof node.getAnalyticalBounds === 'function') {
    return transformRectBounds(node.getAnalyticalBounds(), node.getWorldMatrix());
  }
  return node.getWorldBounds();
}

function applyDeltaToNode(node, dx, dy, space = 'parent') {
  if (dx === 0 && dy === 0) return;
  if (space === 'world' && node.parent) {
    const pm = node.parent.getWorldMatrix();
    const inv = invertMatrix([pm[0], pm[1], pm[2], pm[3], 0, 0]);
    if (inv) {
      node.x = normZero(node.x + inv[0] * dx + inv[2] * dy);
      node.y = normZero(node.y + inv[1] * dx + inv[3] * dy);
      return;
    }
  }
  node.x = normZero(node.x + dx);
  node.y = normZero(node.y + dy);
}

function applyScreenDeltaToNode(node, screenDx, screenDy, camera, width, height) {
  if (Math.abs(screenDx) <= 1e-9 && Math.abs(screenDy) <= 1e-9) return;
  const parallax = node.getEffectiveParallax();
  const camMat = camera
    ? camera.getTransformMatrix(width, height, 0, parallax)
    : [1, 0, 0, 1, width * 0.5, height * 0.5];
  const parentWorld = node.parent ? node.parent.getWorldMatrix() : [1, 0, 0, 1, 0, 0];
  const parentToScreen = mulMatrix(camMat, parentWorld);
  const inv = invertMatrix([parentToScreen[0], parentToScreen[1], parentToScreen[2], parentToScreen[3], 0, 0]);
  if (inv) {
    node.x = normZero(node.x + inv[0] * screenDx + inv[2] * screenDy);
    node.y = normZero(node.y + inv[1] * screenDx + inv[3] * screenDy);
  } else {
    node.x = normZero(node.x + screenDx);
    node.y = normZero(node.y + screenDy);
  }
}

function resolvePivotInNodeParent(node, point, fnName) {
  if (point instanceof Node && point.parent !== node.parent) {
    const wp = point.getWorldPosition();
    if (node.parent && typeof node.parent.getWorldMatrix === 'function') {
      const inv = invertMatrix(node.parent.getWorldMatrix());
      if (inv) {
        return transformPoint(inv, wp.x, wp.y);
      }
    }
    return { x: wp.x, y: wp.y };
  }
  return parsePoint2D(point, fnName, 'point');
}

function nodeHasPoints(n) {
  if (!n || typeof n !== 'object') return false;
  if (Array.isArray(n.segments)) {
    return n.segments.length > 0;
  }
  if (typeof n.getPointAt === 'function') {
    return true;
  }
  if (Array.isArray(n.points) && n.points.length > 0) {
    return true;
  }
  return false;
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isGradientPaint(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const kind = val.__fmGradient;
  if (kind !== 'linear' && kind !== 'radial') return false;
  if (val.units !== undefined && val.units !== 'objectBoundingBox' && val.units !== 'userSpaceOnUse') {
    return false;
  }
  if (!isFiniteNum(val.x0) || !isFiniteNum(val.y0) || !isFiniteNum(val.x1) || !isFiniteNum(val.y1)) {
    return false;
  }
  if (kind === 'radial') {
    if (!isFiniteNum(val.r0) || val.r0 < 0 || !isFiniteNum(val.r1) || val.r1 <= 0) {
      return false;
    }
  }
  if (!Array.isArray(val.stops) || val.stops.length < 2) return false;
  for (let i = 0; i < val.stops.length; i++) {
    const s = val.stops[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
    if (!isFiniteNum(s.offset) || s.offset < 0 || s.offset > 1) return false;
    if (typeof s.color !== 'string' || s.color.trim().length === 0) return false;
  }
  return true;
}

function assertValidPaint(val, fnName, argName, { allowNull = true, allowGradient = true } = {}) {
  if (val === null) {
    if (allowNull) return;
    throw new TypeError(`${fnName} "${argName}" must be a non-empty color string${allowGradient ? ' or gradient descriptor' : ''}, got null`);
  }
  if (typeof val === 'string') {
    if (val.trim().length > 0) return;
    throw new TypeError(`${fnName} "${argName}" color string must be non-empty`);
  }
  if (allowGradient && isGradientPaint(val)) {
    return;
  }
  throw new TypeError(
    `${fnName} "${argName}" must be a CSS color string${allowGradient ? ', gradient descriptor' : ''}${allowNull ? ', or null' : ''}, got ${val === null ? 'null' : (Array.isArray(val) ? 'array' : typeof val)}`,
  );
}

function clonePaintValue(val) {
  if (val && typeof val === 'object') {
    return deepClone(val);
  }
  return val;
}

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

let _animateBuilderFactory = null;

export class Node {
  static _registerAnimateFactory(fn) {
    if (fn !== null && typeof fn !== 'function') {
      throw new TypeError('Node._registerAnimateFactory expects a function or null');
    }
    _animateBuilderFactory = fn;
  }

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
    this._animUpdatersSuspended = false;
    this._suspendedAtTime = null;
    this._animWarpedTime = null;
    this._savedState = null;

    // Manim MoveToTarget target mobject (created via generateTarget())
    this.target = null;
  }

  get scale() {
    return (this.scaleX + this.scaleY) * 0.5;
  }

  set scale(v) {
    this.scaleX = v;
    this.scaleY = v;
  }

  get animate() {
    if (typeof _animateBuilderFactory !== 'function') {
      throw new Error('Node.animate requires importing src/core/animation.js or src/index.js');
    }
    return _animateBuilderFactory(this);
  }

  generateTarget(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError(`Node.generateTarget options must be an object, got ${Array.isArray(opts) ? 'array' : typeof opts}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const useCopy = safeOpts.copy !== undefined ? Boolean(safeOpts.copy) : true;
    const copyOpts = { ...safeOpts, deep: safeOpts.deep ?? useCopy };
    delete copyOpts.copy;
    this.target = this.copy(copyOpts);
    return this.target;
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

  get submobjects() {
    return [...this.children];
  }

  getSubmobjects() {
    return [...this.children];
  }

  getFamily(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const includeSelf = safeOpts.includeSelf !== false;
    const withPointsOnly = Boolean(safeOpts.withPointsOnly ?? false);
    const out = [];
    const visited = new Set();

    const walk = (n, isRoot) => {
      if (!n || typeof n !== 'object' || visited.has(n)) return;
      visited.add(n);
      if ((!isRoot || includeSelf) && (!withPointsOnly || nodeHasPoints(n))) {
        out.push(n);
      }
      if (Array.isArray(n.children)) {
        for (const ch of n.children) {
          walk(ch, false);
        }
      }
    };

    walk(this, true);
    return out;
  }

  _assertNoCycle(child, methodName) {
    if (child === this) {
      throw new RangeError(`Node.${methodName} cannot add a node to itself ("${this.id}")`);
    }
    let curr = this.parent;
    const seen = new Set([this]);
    while (curr && !seen.has(curr)) {
      if (curr === child) {
        throw new RangeError(`Node.${methodName} cannot create a hierarchy cycle with ancestor "${child.id}"`);
      }
      seen.add(curr);
      curr = curr.parent;
    }
  }

  _detachStage() {
    this._stage = null;
    if (Array.isArray(this.children)) {
      for (const child of this.children) {
        if (child && typeof child._detachStage === 'function') {
          child._detachStage();
        } else if (child && typeof child === 'object') {
          child._stage = null;
        }
      }
    }
  }

  _removeChildInternal(child, { detachStage = true } = {}) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parent = null;
      if (detachStage) {
        if (typeof child._detachStage === 'function') {
          child._detachStage();
        } else {
          child._stage = null;
        }
      }
      return true;
    }
    return false;
  }

  add(...nodes) {
    for (const child of nodes) {
      if (!child) continue;
      this._assertNoCycle(child, 'add');
      if (child.parent === this) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        this.children.push(child);
        if (this._stage && child._stage !== this._stage) {
          child._attachStage(this._stage);
        }
        continue;
      }
      const sameStage = Boolean(this._stage && child._stage === this._stage);
      if (child.parent) {
        if (typeof child.parent._removeChildInternal === 'function') {
          child.parent._removeChildInternal(child, { detachStage: !sameStage });
        } else {
          child.parent.remove(child);
        }
      }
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

  addToBack(...nodes) {
    const valid = [];
    const seen = new Set();
    for (const child of nodes) {
      if (!child) continue;
      if (!(child instanceof Node)) {
        throw new TypeError(`Node.addToBack expects Node instances, got ${typeof child}`);
      }
      this._assertNoCycle(child, 'addToBack');
      if (seen.has(child)) continue;
      seen.add(child);
      valid.push(child);
    }
    if (valid.length === 0) return this;

    const childMeta = valid.map((child) => {
      const wasDirectChild = child.parent === this;
      const sameStage = Boolean(this._stage && child._stage === this._stage);
      if (wasDirectChild) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
      } else if (child.parent) {
        if (typeof child.parent._removeChildInternal === 'function') {
          child.parent._removeChildInternal(child, { detachStage: !sameStage });
        } else {
          child.parent.remove(child);
        }
      }
      child.parent = this;
      return { child, wasDirectChild };
    });
    this.children.unshift(...valid);
    for (const { child, wasDirectChild } of childMeta) {
      if (this._stage) {
        child._attachStage(this._stage);
      } else if (!wasDirectChild && !child._explicitId && !child._stage) {
        child.id = `${this.id}_c${++this._localChildSeq}`;
      }
    }
    return this;
  }

  remove(...nodes) {
    for (const child of nodes) {
      if (!child) continue;
      this._removeChildInternal(child, { detachStage: true });
    }
    return this;
  }

  clear() {
    if (this.children.length === 0) return this;
    const oldChildren = this.children.splice(0, this.children.length);
    for (const child of oldChildren) {
      if (!child) continue;
      child.parent = null;
      if (typeof child._detachStage === 'function') {
        child._detachStage();
      } else {
        child._stage = null;
      }
    }
    return this;
  }

  setZIndex(z, opts = {}) {
    const safeZ = assertFiniteNum(z, 'Node.setZIndex', 'z');
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const family = safeOpts.family !== false;
    if (!family) {
      this.zIndex = safeZ;
      return this;
    }
    for (const n of this.getFamily({ includeSelf: true })) {
      n.zIndex = safeZ;
    }
    return this;
  }

  setStyle(style, opts = {}) {
    if (!isPlainObject(style)) {
      throw new TypeError(`Node.setStyle requires a plain style object, got ${style === null ? 'null' : (Array.isArray(style) ? 'array' : typeof style)}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const family = safeOpts.family !== false;

    if (style.fill !== undefined) {
      assertValidPaint(style.fill, 'Node.setStyle', 'fill', { allowNull: true, allowGradient: true });
    }
    if (style.stroke !== undefined) {
      assertValidPaint(style.stroke, 'Node.setStyle', 'stroke', { allowNull: true, allowGradient: true });
    }
    if (style.color !== undefined) {
      assertValidPaint(style.color, 'Node.setStyle', 'color', { allowNull: true, allowGradient: true });
    }
    if (style.glowColor !== undefined) {
      assertValidPaint(style.glowColor, 'Node.setStyle', 'glowColor', { allowNull: true, allowGradient: false });
    }
    if (style.opacity !== undefined) {
      const v = assertFiniteNum(style.opacity, 'Node.setStyle', 'opacity');
      if (v < 0 || v > 1) throw new RangeError(`Node.setStyle "opacity" must be in [0, 1], got ${style.opacity}`);
    }
    if (style.fillOpacity !== undefined) {
      const v = assertFiniteNum(style.fillOpacity, 'Node.setStyle', 'fillOpacity');
      if (v < 0 || v > 1) throw new RangeError(`Node.setStyle "fillOpacity" must be in [0, 1], got ${style.fillOpacity}`);
    }
    if (style.strokeOpacity !== undefined) {
      const v = assertFiniteNum(style.strokeOpacity, 'Node.setStyle', 'strokeOpacity');
      if (v < 0 || v > 1) throw new RangeError(`Node.setStyle "strokeOpacity" must be in [0, 1], got ${style.strokeOpacity}`);
    }
    if (style.strokeWidth !== undefined) {
      const v = assertFiniteNum(style.strokeWidth, 'Node.setStyle', 'strokeWidth');
      if (v < 0) throw new RangeError(`Node.setStyle "strokeWidth" must be >= 0, got ${style.strokeWidth}`);
    }
    if (style.glowBlur !== undefined) {
      const v = assertFiniteNum(style.glowBlur, 'Node.setStyle', 'glowBlur');
      if (v < 0) throw new RangeError(`Node.setStyle "glowBlur" must be >= 0, got ${style.glowBlur}`);
    }
    if (style.lineDash !== undefined && style.lineDash !== null) {
      if (!Array.isArray(style.lineDash)) {
        throw new TypeError('Node.setStyle "lineDash" must be an array of non-negative finite numbers');
      }
      for (let i = 0; i < style.lineDash.length; i++) {
        const d = assertFiniteNum(style.lineDash[i], 'Node.setStyle', `lineDash[${i}]`);
        if (d < 0) throw new RangeError(`Node.setStyle "lineDash[${i}]" must be >= 0, got ${d}`);
      }
    }
    if (style.lineCap !== undefined && !VALID_LINE_CAPS.has(style.lineCap)) {
      throw new RangeError(`Node.setStyle "lineCap" must be 'butt', 'round', or 'square', got "${style.lineCap}"`);
    }
    if (style.lineJoin !== undefined && !VALID_LINE_JOINS.has(style.lineJoin)) {
      throw new RangeError(`Node.setStyle "lineJoin" must be 'miter', 'round', or 'bevel', got "${style.lineJoin}"`);
    }

    const targets = family ? this.getFamily({ includeSelf: true }) : [this];
    for (const n of targets) {
      if (style.fill !== undefined) n.fill = clonePaintValue(style.fill);
      if (style.stroke !== undefined) {
        n.stroke = clonePaintValue(style.stroke);
        if ('strokeColor' in n) {
          n.strokeColor = clonePaintValue(style.stroke);
        }
      }
      if (style.strokeWidth !== undefined) n.strokeWidth = normZero(style.strokeWidth);
      if (style.opacity !== undefined) n.opacity = normZero(style.opacity);
      if (style.fillOpacity !== undefined) n.fillOpacity = normZero(style.fillOpacity);
      if (style.strokeOpacity !== undefined) n.strokeOpacity = normZero(style.strokeOpacity);
      if (style.color !== undefined) {
        n.color = clonePaintValue(style.color);
        if (style.fill === undefined && (n.type === 'TextNode' || n.constructor?.name === 'TextNode') && 'fill' in n && n.fill != null) {
          n.fill = null;
        }
      }
      if (style.lineDash !== undefined) {
        n.lineDash = style.lineDash === null ? [] : [...style.lineDash];
      }
      if (style.lineCap !== undefined) n.lineCap = style.lineCap;
      if (style.lineJoin !== undefined) n.lineJoin = style.lineJoin;
      if (style.glowBlur !== undefined) n.glowBlur = normZero(style.glowBlur);
      if (style.glowColor !== undefined) n.glowColor = style.glowColor;
      if (typeof n._syncDynamicDomStyles === 'function' && n._domElement) {
        n._syncDynamicDomStyles();
      }
    }
    return this;
  }

  setColor(color, opts = {}) {
    assertValidPaint(color, 'Node.setColor', 'color', { allowNull: false, allowGradient: true });
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const family = safeOpts.family !== false;
    const targets = family ? this.getFamily({ includeSelf: true }) : [this];
    for (const n of targets) {
      n.color = clonePaintValue(color);
      if ('stroke' in n) {
        n.stroke = clonePaintValue(color);
      }
      if ('strokeColor' in n && n.strokeColor != null) {
        n.strokeColor = clonePaintValue(color);
      }
      if ('fill' in n && n.fill != null) {
        n.fill = clonePaintValue(color);
      }
      if (typeof n._syncDynamicDomStyles === 'function' && n._domElement) {
        n._syncDynamicDomStyles();
      }
    }
    return this;
  }

  setFill(fill, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const style = { fill };
    if (safeOpts.opacity !== undefined) {
      style.fillOpacity = safeOpts.opacity;
    }
    return this.setStyle(style, { family: safeOpts.family !== false });
  }

  setStroke(stroke, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const style = { stroke };
    if (safeOpts.width !== undefined) {
      style.strokeWidth = safeOpts.width;
    }
    if (safeOpts.opacity !== undefined) {
      style.strokeOpacity = safeOpts.opacity;
    }
    return this.setStyle(style, { family: safeOpts.family !== false });
  }

  setOpacity(opacity, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    return this.setStyle({ opacity }, { family: safeOpts.family !== false });
  }

  getCenter(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const b = safeOpts.world === false ? this.getLocalBounds() : this.getWorldBounds();
    return {
      x: normZero((b.x ?? 0) + (b.width ?? 0) * 0.5),
      y: normZero((b.y ?? 0) + (b.height ?? 0) * 0.5),
    };
  }

  getCriticalPoint(dir = [0, 0], opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { dx, dy } = parseDirection2D(dir, 'Node.getCriticalPoint', {
      allowZero: true,
      allowCenter: true,
      mode: 'any',
    });
    const b = safeOpts.world === false ? this.getLocalBounds() : this.getWorldBounds();
    const bx = b.x ?? 0;
    const by = b.y ?? 0;
    const bw = b.width ?? 0;
    const bh = b.height ?? 0;
    const x = dx < -1e-12 ? bx : (dx > 1e-12 ? bx + bw : bx + bw * 0.5);
    const y = dy < -1e-12 ? by : (dy > 1e-12 ? by + bh : by + bh * 0.5);
    return { x: normZero(x), y: normZero(y) };
  }

  getEdgeCenter(edgeOrDir, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { dx, dy } = parseDirection2D(edgeOrDir, 'Node.getEdgeCenter', {
      allowZero: false,
      allowCenter: false,
      mode: 'cardinal',
    });
    return this.getCriticalPoint([dx, dy], safeOpts);
  }

  getCorner(cornerOrDir, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { dx, dy } = parseDirection2D(cornerOrDir, 'Node.getCorner', {
      allowZero: false,
      allowCenter: false,
      mode: 'corner',
    });
    return this.getCriticalPoint([dx, dy], safeOpts);
  }

  moveTo(target, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const alignedEdge = safeOpts.alignedEdge ?? 'center';
    const validAligned = new Set(['center', 'left', 'right', 'top', 'bottom', 'up', 'down']);
    let alignDx = 0;
    let alignDy = 0;
    if (typeof alignedEdge === 'string') {
      const low = alignedEdge.toLowerCase();
      if (!validAligned.has(low) && !Object.hasOwn(CORNER_DIR_ALIASES, low)) {
        throw new RangeError(`moveTo alignedEdge invalid: "${alignedEdge}"`);
      }
      const parsed = parseDirection2D(alignedEdge, 'moveTo', { allowZero: true, allowCenter: true, mode: 'any' });
      alignDx = parsed.dx;
      alignDy = parsed.dy;
    } else {
      const parsed = parseDirection2D(alignedEdge, 'moveTo', { allowZero: true, allowCenter: true, mode: 'any' });
      alignDx = parsed.dx;
      alignDy = parsed.dy;
    }

    let targetX;
    let targetY;
    let space = 'parent';

    if (target instanceof Node) {
      const sameParent = this.parent === target.parent;
      space = sameParent ? 'parent' : 'world';
      const tb = sameParent ? getBoundsInParent(target, safeOpts) : getBoundsInWorld(target, safeOpts);
      targetX = tb.x + tb.width * 0.5;
      targetY = tb.y + tb.height * 0.5;
    } else {
      const pt = parsePoint2D(target, 'moveTo', 'target');
      targetX = pt.x;
      targetY = pt.y;
      space = safeOpts.space === 'world' ? 'world' : 'parent';
    }

    const nb = space === 'world' ? getBoundsInWorld(this, safeOpts) : getBoundsInParent(this, safeOpts);
    const anchorX = alignDx < -1e-12 ? nb.x : (alignDx > 1e-12 ? nb.x + nb.width : nb.x + nb.width * 0.5);
    const anchorY = alignDy < -1e-12 ? nb.y : (alignDy > 1e-12 ? nb.y + nb.height : nb.y + nb.height * 0.5);

    applyDeltaToNode(this, targetX - anchorX, targetY - anchorY, space);
    return this;
  }

  shift(dxOrVec = 0, dyArg = 0) {
    let dx;
    let dy;
    if (dxOrVec && typeof dxOrVec === 'object') {
      const pt = parsePoint2D(dxOrVec, 'shift', 'delta');
      dx = pt.x;
      dy = pt.y;
    } else {
      dx = assertFiniteNum(dxOrVec, 'shift', 'dx');
      dy = assertFiniteNum(dyArg, 'shift', 'dy');
    }
    this.x = normZero(this.x + dx);
    this.y = normZero(this.y + dy);
    return this;
  }

  nextTo(target, direction = 'right', opts = {}) {
    if (!(target instanceof Node)) {
      throw new TypeError(`nextTo expects a Node instance for "target", got ${target === null ? 'null' : typeof target}`);
    }
    const { dx: dirX, dy: dirY } = parseDirection2D(direction, 'nextTo', {
      allowZero: false,
      allowCenter: false,
      mode: 'any',
    });

    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const buff = assertFiniteNum(safeOpts.buff ?? 24, 'nextTo', 'buff');
    const align = safeOpts.align ?? 'center';

    const isHorizontal = Math.abs(dirY) < 1e-12 && Math.abs(dirX) >= 1e-12;
    const isVertical = Math.abs(dirX) < 1e-12 && Math.abs(dirY) >= 1e-12;

    if (isHorizontal && !HORIZ_ALIGNS.has(align)) {
      throw new RangeError(`nextTo align for "${String(direction)}" must be 'center', 'top', 'bottom', 'start', or 'end', got "${align}"`);
    }
    if (isVertical && !VERT_ALIGNS.has(align)) {
      throw new RangeError(`nextTo align for "${String(direction)}" must be 'center', 'left', 'right', 'start', or 'end', got "${align}"`);
    }

    const sameParent = this.parent === target.parent;
    const nb = sameParent ? getBoundsInParent(this, safeOpts) : getBoundsInWorld(this, safeOpts);
    const tb = sameParent ? getBoundsInParent(target, safeOpts) : getBoundsInWorld(target, safeOpts);

    let deltaX = 0;
    let deltaY = 0;

    if (isHorizontal) {
      if (dirX > 0) {
        deltaX = (tb.x + tb.width + buff) - nb.x;
      } else {
        deltaX = (tb.x - buff) - (nb.x + nb.width);
      }
      if (align === 'top' || align === 'start') {
        deltaY = tb.y - nb.y;
      } else if (align === 'bottom' || align === 'end') {
        deltaY = (tb.y + tb.height) - (nb.y + nb.height);
      } else {
        deltaY = (tb.y + tb.height * 0.5) - (nb.y + nb.height * 0.5);
      }
    } else if (isVertical) {
      if (dirY > 0) {
        deltaY = (tb.y + tb.height + buff) - nb.y;
      } else {
        deltaY = (tb.y - buff) - (nb.y + nb.height);
      }
      if (align === 'left' || align === 'start') {
        deltaX = tb.x - nb.x;
      } else if (align === 'right' || align === 'end') {
        deltaX = (tb.x + tb.width) - (nb.x + nb.width);
      } else {
        deltaX = (tb.x + tb.width * 0.5) - (nb.x + nb.width * 0.5);
      }
    } else {
      const len = Math.hypot(dirX, dirY);
      const ux = dirX / len;
      const uy = dirY / len;
      const tx = dirX < 0 ? tb.x : tb.x + tb.width;
      const ty = dirY < 0 ? tb.y : tb.y + tb.height;
      const nx = dirX < 0 ? nb.x + nb.width : nb.x;
      const ny = dirY < 0 ? nb.y + nb.height : nb.y;
      deltaX = (tx + ux * buff) - nx;
      deltaY = (ty + uy * buff) - ny;
    }

    applyDeltaToNode(this, deltaX, deltaY, sameParent ? 'parent' : 'world');
    return this;
  }

  alignTo(target, edge = 'left', opts = {}) {
    if (!(target instanceof Node)) {
      throw new TypeError(`alignTo expects a Node instance for "target", got ${target === null ? 'null' : typeof target}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const sameParent = this.parent === target.parent;
    const nb = sameParent ? getBoundsInParent(this, safeOpts) : getBoundsInWorld(this, safeOpts);
    const tb = sameParent ? getBoundsInParent(target, safeOpts) : getBoundsInWorld(target, safeOpts);

    let dx = 0;
    let dy = 0;

    if (edge === 'centerX') {
      dx = (tb.x + tb.width * 0.5) - (nb.x + nb.width * 0.5);
    } else if (edge === 'centerY') {
      dy = (tb.y + tb.height * 0.5) - (nb.y + nb.height * 0.5);
    } else {
      const { dx: dirX, dy: dirY } = parseDirection2D(edge, 'alignTo', {
        allowZero: false,
        allowCenter: false,
        mode: 'any',
      });
      if (dirX < -1e-12) dx = tb.x - nb.x;
      else if (dirX > 1e-12) dx = (tb.x + tb.width) - (nb.x + nb.width);
      if (dirY < -1e-12) dy = tb.y - nb.y;
      else if (dirY > 1e-12) dy = (tb.y + tb.height) - (nb.y + nb.height);
    }

    applyDeltaToNode(this, dx, dy, sameParent ? 'parent' : 'world');
    return this;
  }

  toEdge(edge = 'top', opts = {}) {
    const { dx: dirX, dy: dirY } = parseDirection2D(edge, 'toEdge', {
      allowZero: false,
      allowCenter: false,
      mode: 'any',
    });

    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const buff = assertFiniteNum(safeOpts.buff ?? 0, 'toEdge', 'buff');
    const width = assertFiniteNum(safeOpts.width ?? LAYOUT.width, 'toEdge', 'width');
    const height = assertFiniteNum(safeOpts.height ?? LAYOUT.height, 'toEdge', 'height');
    const safeX = assertFiniteNum(safeOpts.safeX ?? LAYOUT.safeX, 'toEdge', 'safeX');
    const safeY = assertFiniteNum(safeOpts.safeY ?? LAYOUT.safeY, 'toEdge', 'safeY');
    const rulerHeight = assertFiniteNum(safeOpts.rulerHeight ?? LAYOUT.rulerHeight, 'toEdge', 'rulerHeight');
    const hasTimelineRuler = safeOpts.hasTimelineRuler ?? true;
    const respectSafeArea = safeOpts.respectSafeArea ?? true;
    const camera = safeOpts.camera ?? null;

    const bottomReserve = hasTimelineRuler ? Math.max(safeY, rulerHeight) : safeY;
    const minX = (respectSafeArea ? safeX : 0) + buff;
    const maxX = width - (respectSafeArea ? safeX : 0) - buff;
    const minY = (respectSafeArea ? safeY : 0) + buff;
    const maxY = height - (respectSafeArea ? bottomReserve : 0) - buff;

    const sb = this.getScreenBounds(camera, width, height, 0);
    let screenDx = 0;
    let screenDy = 0;
    if (dirX < -1e-12) screenDx = minX - sb.x;
    else if (dirX > 1e-12) screenDx = maxX - (sb.x + sb.width);
    if (dirY < -1e-12) screenDy = minY - sb.y;
    else if (dirY > 1e-12) screenDy = maxY - (sb.y + sb.height);

    applyScreenDeltaToNode(this, screenDx, screenDy, camera, width, height);
    return this;
  }

  toCorner(corner = 'topLeft', opts = {}) {
    const { dx, dy } = parseDirection2D(corner, 'toCorner', {
      allowZero: false,
      allowCenter: false,
      mode: 'corner',
    });
    this.toEdge(dy < 0 ? 'top' : 'bottom', opts);
    this.toEdge(dx < 0 ? 'left' : 'right', opts);
    return this;
  }

  scaleAboutPoint(factor, point = { x: 0, y: 0 }) {
    let fx;
    let fy;
    if (typeof factor === 'number') {
      fx = assertFiniteNum(factor, 'scaleAboutPoint', 'factor');
      fy = fx;
    } else if (Array.isArray(factor) && factor.length >= 2) {
      fx = assertFiniteNum(factor[0], 'scaleAboutPoint', 'factor[0]');
      fy = assertFiniteNum(factor[1], 'scaleAboutPoint', 'factor[1]');
    } else if (factor && typeof factor === 'object') {
      fx = assertFiniteNum(factor.x, 'scaleAboutPoint', 'factor.x');
      fy = assertFiniteNum(factor.y, 'scaleAboutPoint', 'factor.y');
    } else {
      throw new TypeError(`scaleAboutPoint factor must be a finite number or { x, y }, got ${typeof factor}`);
    }

    const p = resolvePivotInNodeParent(this, point, 'scaleAboutPoint');
    this.scaleX = normZero(this.scaleX * fx);
    this.scaleY = normZero(this.scaleY * fy);
    this.x = normZero(p.x + (this.x - p.x) * fx);
    this.y = normZero(p.y + (this.y - p.y) * fy);
    return this;
  }

  rotateAboutPoint(angleRad, point = { x: 0, y: 0 }) {
    const ang = assertFiniteNum(angleRad, 'rotateAboutPoint', 'angleRad');
    const p = resolvePivotInNodeParent(this, point, 'rotateAboutPoint');
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const vx = this.x - p.x;
    const vy = this.y - p.y;
    this.x = normZero(p.x + vx * cos - vy * sin);
    this.y = normZero(p.y + vx * sin + vy * cos);
    this.rotation = normZero(this.rotation + ang);
    return this;
  }

  reflect(pointOrLineA = { x: 0, y: 0 }, maybeB = undefined) {
    const spec = resolveReflectionSpec(pointOrLineA, maybeB, 'Node.reflect');
    const reflectedPos = reflectPoint2D({ x: this.x, y: this.y }, pointOrLineA, maybeB);
    this.x = reflectedPos.x;
    this.y = reflectedPos.y;
    if (spec.kind === 'point') {
      this.scaleX = normZero(-this.scaleX);
      this.scaleY = normZero(-this.scaleY);
    } else {
      // Exact affine reflection: F(theta) * R(phi) * S(sx, sy) = R(2*theta - phi) * S(sx, -sy)
      this.rotation = normZero(2 * spec.theta - this.rotation);
      this.scaleY = normZero(-this.scaleY);
    }
    return this;
  }

  _finalizeCopy(clone, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const deep = safeOpts.deep !== false;
    const preserveChildren = Boolean(safeOpts.preserveChildren ?? false);
    const copyUpdaters = Boolean(safeOpts.copyUpdaters ?? false);
    const cloneSignals = Boolean(safeOpts.cloneSignals ?? false);
    const hasExplicitId = safeOpts.id !== undefined && safeOpts.id !== null;

    clone._stage = null;
    clone.parent = null;
    clone._idPrefix = this._idPrefix || 'node';
    if (!preserveChildren) {
      clone._localChildSeq = 0;
    }
    clone._initialState = null;
    clone._savedState = null;
    clone._updaters = [];
    clone._updaterLocalSeq = 0;
    clone._updatersSuspended = Boolean(this._updatersSuspended);
    clone._animUpdatersSuspended = false;
    clone._suspendedAtTime = null;
    clone._animWarpedTime = null;
    delete clone._fmPreIntroProps;
    clone.target = null;

    if (hasExplicitId) {
      clone._explicitId = true;
      clone.id = String(safeOpts.id);
    } else {
      clone._explicitId = false;
      const basePrefix = clone._idPrefix;
      clone.id = this.id === basePrefix ? `${basePrefix}_copy` : basePrefix;
    }

    if (this._valueSignal != null) {
      if (cloneSignals) {
        if (this._valueSignal instanceof ValueTracker) {
          const vtOpts = { name: this._valueSignal.name };
          if (this._valueSignal.min !== undefined) vtOpts.min = this._valueSignal.min;
          if (this._valueSignal.max !== undefined) vtOpts.max = this._valueSignal.max;
          if (this._valueSignal.step !== undefined) vtOpts.step = this._valueSignal.step;
          if (this._valueSignal.meta !== undefined) vtOpts.meta = deepClone(this._valueSignal.meta);
          clone._valueSignal = new ValueTracker(this._valueSignal.peek(), vtOpts);
        } else if (this._valueSignal instanceof Signal) {
          clone._valueSignal = new Signal(deepClone(this._valueSignal.peek()), { name: this._valueSignal.name });
        } else if (typeof this._valueSignal.peek === 'function') {
          const val = this._valueSignal.peek();
          clone._valueSignal = typeof val === 'number' && Number.isFinite(val)
            ? new ValueTracker(val)
            : new Signal(deepClone(val));
        } else {
          clone._valueSignal = this._valueSignal;
        }
      } else {
        clone._valueSignal = this._valueSignal;
      }
      if ('_initialValueSignal' in clone) {
        clone._initialValueSignal = clone._valueSignal;
      }
    }

    if (copyUpdaters && Array.isArray(this._updaters)) {
      for (const u of this._updaters) {
        if (!u || typeof u.fn !== 'function') continue;
        clone._updaters.push({
          fn: u.fn,
          priority: u.priority ?? 0,
          id: u.id ?? null,
          regOrder: null,
          localOrder: clone._updaterLocalSeq++,
        });
      }
    }

    if (preserveChildren) {
      if (!Array.isArray(clone.children)) {
        clone.children = [];
      }
      for (const child of clone.children) {
        if (!child) continue;
        child.parent = clone;
        if (typeof child._detachStage === 'function') {
          child._detachStage();
        } else {
          child._stage = null;
        }
      }
    } else {
      clone.children = [];
      if (deep && Array.isArray(this.children) && this.children.length > 0) {
        const childOpts = {
          deep: true,
          copyUpdaters,
          cloneSignals,
        };
        for (const child of this.children) {
          if (!child) continue;
          const childCopy = typeof child.copy === 'function' ? child.copy(childOpts) : null;
          if (childCopy) {
            clone.add(childCopy);
          }
        }
      }
    }

    return clone;
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const Ctor = this.constructor;
    let clone;
    if (Ctor === Node || Ctor === Group) {
      clone = new Ctor({ idPrefix: this._idPrefix });
    } else {
      try {
        clone = new Ctor();
      } catch (err) {
        throw new TypeError(
          `Node.copy() cannot default-construct subclass "${Ctor.name}"; implement a copy() override on ${Ctor.name} (${err?.message ?? err})`,
        );
      }
    }

    for (const [k, v] of Object.entries(this)) {
      if (
        k.startsWith('_')
        || k === 'id'
        || k === 'type'
        || k === 'parent'
        || k === 'children'
        || k === 'meta'
        || k === 'target'
      ) {
        continue;
      }
      if (k === 'value' && this._valueSignal != null) continue;
      if (isDomNode(v)) continue;
      if (typeof v === 'function') {
        clone[k] = v;
        continue;
      }
      if (v === null || v === undefined || typeof v !== 'object') {
        clone[k] = v;
      } else {
        const cloned = deepClone(v);
        if (cloned !== undefined) {
          clone[k] = cloned;
        }
      }
    }

    clone.type = Ctor.name;
    clone.meta = this.meta ? deepClone(this.meta) : {};
    if ('_numericValue' in this && this._valueSignal == null) {
      clone._numericValue = this._numericValue;
    }
    return this._finalizeCopy(clone, safeOpts);
  }

  deepCopy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    return this.copy({ ...safeOpts, deep: true });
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
      if (k.startsWith('_') || k === 'parent' || k === 'children' || k === 'meta' || k === 'id' || k === 'type' || k === 'target') continue;
      if (k === 'visible' && this._degeneracyHiddenVisible) {
        snap[k] = true;
        continue;
      }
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
    this._animUpdatersSuspended = false;
    this._suspendedAtTime = null;
    this._animWarpedTime = null;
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
    const activeFilter = typeof stage?._activeNodeFilter === 'function' ? stage._activeNodeFilter : null;
    if (activeFilter && !activeFilter(this)) return;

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
      const sorted = this.children.slice().sort((a, b) => safeZIndex(a) - safeZIndex(b));
      for (const child of sorted) {
        if (activeFilter && !activeFilter(child)) continue;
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

  static _arrangeNodes(nodes, opts = {}) {
    if (!Array.isArray(nodes)) {
      throw new TypeError(`arrange expects an array of Nodes, got ${nodes === null ? 'null' : typeof nodes}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const direction = safeOpts.direction ?? 'right';
    const buff = assertFiniteNum(safeOpts.buff ?? 24, 'arrange', 'buff');
    const align = safeOpts.align ?? 'center';
    const center = safeOpts.center ?? true;

    const { dx: dirX, dy: dirY } = parseDirection2D(direction, 'arrange', {
      allowZero: false,
      allowCenter: false,
      mode: 'any',
    });
    const isHorizontal = Math.abs(dirY) < 1e-12 && Math.abs(dirX) >= 1e-12;
    const isVertical = Math.abs(dirX) < 1e-12 && Math.abs(dirY) >= 1e-12;
    if (isHorizontal && !HORIZ_ALIGNS.has(align)) {
      throw new RangeError(`arrange align for "${String(direction)}" must be 'center', 'top', 'bottom', 'start', or 'end', got "${align}"`);
    }
    if (isVertical && !VERT_ALIGNS.has(align)) {
      throw new RangeError(`arrange align for "${String(direction)}" must be 'center', 'left', 'right', 'start', or 'end', got "${align}"`);
    }

    for (let i = 0; i < nodes.length; i++) {
      if (!(nodes[i] instanceof Node)) {
        throw new TypeError(`arrange expects a Node instance for "nodes[${i}]", got ${nodes[i] === null ? 'null' : typeof nodes[i]}`);
      }
    }
    if (nodes.length === 0) return nodes;

    for (let i = 1; i < nodes.length; i++) {
      nodes[i].nextTo(nodes[i - 1], direction, { buff, align, analytical: safeOpts.analytical });
    }

    if (center) {
      const firstParent = nodes[0].parent;
      const allSameParent = nodes.every((n) => n.parent === firstParent);
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of nodes) {
        const b = allSameParent ? getBoundsInParent(n, safeOpts) : getBoundsInWorld(n, safeOpts);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      for (const n of nodes) {
        applyDeltaToNode(n, -cx, -cy, allSameParent ? 'parent' : 'world');
      }
    }

    return nodes;
  }

  static _arrangeNodesInGrid(nodes, opts = {}) {
    if (!Array.isArray(nodes)) {
      throw new TypeError(`arrangeInGrid expects an array of Nodes, got ${nodes === null ? 'null' : typeof nodes}`);
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const rawCols = safeOpts.cols === undefined ? 2 : safeOpts.cols;
    const rawRows = safeOpts.rows === undefined ? null : safeOpts.rows;
    const buffX = assertFiniteNum(safeOpts.buffX ?? 28, 'arrangeInGrid', 'buffX');
    const buffY = assertFiniteNum(safeOpts.buffY ?? 24, 'arrangeInGrid', 'buffY');
    const alignX = safeOpts.alignX ?? 'center';
    const alignY = safeOpts.alignY ?? 'center';
    const center = safeOpts.center ?? true;
    const flowOrder = safeOpts.flowOrder ?? 'row';
    const colAlignments = safeOpts.colAlignments ?? null;
    const rowAlignments = safeOpts.rowAlignments ?? null;

    if (rawCols !== null && (!Number.isInteger(rawCols) || rawCols < 1)) {
      throw new RangeError(`arrangeInGrid cols must be null or an integer >= 1, got ${rawCols}`);
    }
    if (rawRows !== null && (!Number.isInteger(rawRows) || rawRows < 1)) {
      throw new RangeError(`arrangeInGrid rows must be null or an integer >= 1, got ${rawRows}`);
    }
    if (!GRID_ALIGNS_X.has(alignX)) {
      throw new RangeError(`arrangeInGrid alignX must be 'left', 'center', 'right', 'start', or 'end', got "${alignX}"`);
    }
    if (!GRID_ALIGNS_Y.has(alignY)) {
      throw new RangeError(`arrangeInGrid alignY must be 'top', 'center', 'bottom', 'start', or 'end', got "${alignY}"`);
    }
    if (flowOrder !== 'row' && flowOrder !== 'col') {
      throw new RangeError(`arrangeInGrid flowOrder must be 'row' or 'col', got "${flowOrder}"`);
    }
    if (colAlignments !== null) {
      if (!Array.isArray(colAlignments)) {
        throw new TypeError('arrangeInGrid colAlignments must be an array of alignment strings');
      }
      for (let c = 0; c < colAlignments.length; c++) {
        if (!GRID_ALIGNS_X.has(colAlignments[c])) {
          throw new RangeError(`arrangeInGrid colAlignments[${c}] must be 'left', 'center', 'right', 'start', or 'end', got "${colAlignments[c]}"`);
        }
      }
    }
    if (rowAlignments !== null) {
      if (!Array.isArray(rowAlignments)) {
        throw new TypeError('arrangeInGrid rowAlignments must be an array of alignment strings');
      }
      for (let r = 0; r < rowAlignments.length; r++) {
        if (!GRID_ALIGNS_Y.has(rowAlignments[r])) {
          throw new RangeError(`arrangeInGrid rowAlignments[${r}] must be 'top', 'center', 'bottom', 'start', or 'end', got "${rowAlignments[r]}"`);
        }
      }
    }

    for (let i = 0; i < nodes.length; i++) {
      if (!(nodes[i] instanceof Node)) {
        throw new TypeError(`arrangeInGrid expects a Node instance for "nodes[${i}]", got ${nodes[i] === null ? 'null' : typeof nodes[i]}`);
      }
    }
    if (nodes.length === 0) return nodes;

    let numCols;
    let numRows;
    if (flowOrder === 'col') {
      if (rawRows !== null) {
        numRows = rawRows;
        numCols = Math.max(rawCols ?? 0, Math.ceil(nodes.length / numRows));
      } else {
        numCols = rawCols !== null ? rawCols : 2;
        numRows = Math.max(1, Math.ceil(nodes.length / numCols));
      }
    } else {
      numCols = rawCols !== null
        ? rawCols
        : rawRows !== null
          ? Math.max(1, Math.ceil(nodes.length / rawRows))
          : 2;
      numRows = Math.max(rawRows ?? 0, Math.ceil(nodes.length / numCols));
    }

    const firstParent = nodes[0].parent;
    const allSameParent = nodes.every((n) => n.parent === firstParent);

    const metrics = nodes.map((n) => {
      const b = allSameParent ? getBoundsInParent(n, safeOpts) : getBoundsInWorld(n, safeOpts);
      const pos = allSameParent ? { x: n.x, y: n.y } : n.getWorldPosition();
      return {
        node: n,
        width: b.width,
        height: b.height,
        offsetX: b.x - pos.x,
        offsetY: b.y - pos.y,
      };
    });

    const colWidths = new Array(numCols).fill(0);
    const rowHeights = new Array(numRows).fill(0);
    const cellCoords = new Array(metrics.length);
    for (let i = 0; i < metrics.length; i++) {
      const r = flowOrder === 'col' ? (i % numRows) : Math.floor(i / numCols);
      const c = flowOrder === 'col' ? Math.floor(i / numRows) : (i % numCols);
      cellCoords[i] = { r, c };
      colWidths[c] = Math.max(colWidths[c], metrics[i].width);
      rowHeights[r] = Math.max(rowHeights[r], metrics[i].height);
    }

    const colX = new Array(numCols).fill(0);
    for (let c = 1; c < numCols; c++) {
      colX[c] = colX[c - 1] + colWidths[c - 1] + buffX;
    }
    const rowY = new Array(numRows).fill(0);
    for (let r = 1; r < numRows; r++) {
      rowY[r] = rowY[r - 1] + rowHeights[r - 1] + buffY;
    }

    const totalW = colWidths.reduce((s, w) => s + w, 0) + Math.max(0, numCols - 1) * buffX;
    const totalH = rowHeights.reduce((s, h) => s + h, 0) + Math.max(0, numRows - 1) * buffY;
    const originX = center ? -totalW * 0.5 : 0;
    const originY = center ? -totalH * 0.5 : 0;

    for (let i = 0; i < metrics.length; i++) {
      const m = metrics[i];
      const { r, c } = cellCoords[i];
      const cellX = originX + colX[c];
      const cellY = originY + rowY[r];
      const cw = colWidths[c];
      const ch = rowHeights[r];
      const effAlignX = (colAlignments && colAlignments[c] !== undefined) ? colAlignments[c] : alignX;
      const effAlignY = (rowAlignments && rowAlignments[r] !== undefined) ? rowAlignments[r] : alignY;

      let targetLeft;
      if (effAlignX === 'left' || effAlignX === 'start') {
        targetLeft = cellX;
      } else if (effAlignX === 'right' || effAlignX === 'end') {
        targetLeft = cellX + cw - m.width;
      } else {
        targetLeft = cellX + (cw - m.width) * 0.5;
      }

      let targetTop;
      if (effAlignY === 'top' || effAlignY === 'start') {
        targetTop = cellY;
      } else if (effAlignY === 'bottom' || effAlignY === 'end') {
        targetTop = cellY + ch - m.height;
      } else {
        targetTop = cellY + (ch - m.height) * 0.5;
      }

      const desiredPosX = targetLeft - m.offsetX;
      const desiredPosY = targetTop - m.offsetY;
      if (allSameParent) {
        m.node.x = normZero(desiredPosX);
        m.node.y = normZero(desiredPosY);
      } else {
        const curPos = m.node.getWorldPosition();
        applyDeltaToNode(m.node, desiredPosX - curPos.x, desiredPosY - curPos.y, 'world');
      }
    }

    return nodes;
  }

  arrange(directionOrOpts = {}, maybeOpts = undefined) {
    let opts;
    if (
      typeof directionOrOpts === 'string'
      || Array.isArray(directionOrOpts)
      || (directionOrOpts && typeof directionOrOpts === 'object' && 'x' in directionOrOpts && 'y' in directionOrOpts && !('direction' in directionOrOpts))
    ) {
      const extra = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
      opts = { ...extra, direction: directionOrOpts };
    } else {
      opts = directionOrOpts && typeof directionOrOpts === 'object' ? directionOrOpts : {};
    }
    Group._arrangeNodes(this.children, opts);
    return this;
  }

  arrangeInGrid(opts = {}) {
    Group._arrangeNodesInGrid(this.children, opts);
    return this;
  }
}

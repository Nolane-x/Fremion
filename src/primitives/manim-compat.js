/**
 * Manim CE v0.22.1 Ergonomics, Constants, Mobjects & Rate Functions Layer
 * (Wave 9 Milestone 6 / ADR-042)
 *
 * 100% browser-safe ESM, Obsidian Editorial defaults, strict Vietnamese NFC,
 * subclass-preserving `copy()`, and zero hollow shells.
 */

import { Node, Group, deepClone, transformPoint } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import {
  clamp,
  EASINGS,
  thereAndBack,
  thereAndBackWithPause,
  rushInto,
  rushFrom,
  runningStart,
  doubleSmooth,
  wiggleRate,
  lingering,
  notQuiteThere,
  squishRateFunc,
} from '../core/easing.js';
import { VectorPath, isGradientDescriptor } from './vector-path.js';
import { MathExpr, scopeHtmlIdsInLatex } from './math-expr.js';
import { TextNode, normalizeNfc, resolveFontFamily } from './text-node.js';

// ============================================================================
// Direction & Mathematical Constants (Manim CE Conventions -> Fremion px)
// ============================================================================

export const MANIM_UNIT_PX = 100;

export const ORIGIN = Object.freeze([0, 0]);
export const UP = Object.freeze([0, -1]);
export const DOWN = Object.freeze([0, 1]);
export const LEFT = Object.freeze([-1, 0]);
export const RIGHT = Object.freeze([1, 0]);
export const UL = Object.freeze([-1, -1]);
export const UR = Object.freeze([1, -1]);
export const DL = Object.freeze([-1, 1]);
export const DR = Object.freeze([1, 1]);
export const IN = Object.freeze([0, 0, -1]);
export const OUT = Object.freeze([0, 0, 1]);

export const PI = Math.PI;
export const TAU = Math.PI * 2;
export const DEGREES = Math.PI / 180;

function normZero(v) {
  return Object.is(v, -0) || Math.abs(v) < 1e-12 ? 0 : v;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertFiniteNum(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveNum(val, label) {
  const n = assertFiniteNum(val, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be > 0, got ${val}`);
  }
  return n;
}

function assertNonNegativeNum(val, label) {
  const n = assertFiniteNum(val, label);
  if (n < 0) {
    throw new RangeError(`${label} must be >= 0, got ${val}`);
  }
  return n;
}

function parsePoint2D(val, label) {
  if (Array.isArray(val)) {
    if (val.length < 2) {
      throw new RangeError(`${label} array must have at least 2 finite coordinates`);
    }
    return {
      x: assertFiniteNum(val[0], `${label}[0]`),
      y: assertFiniteNum(val[1], `${label}[1]`),
    };
  }
  if (isPlainObject(val)) {
    return {
      x: assertFiniteNum(val.x, `${label}.x`),
      y: assertFiniteNum(val.y, `${label}.y`),
    };
  }
  throw new TypeError(`${label} must be [x, y] or { x, y }, got ${val === null ? 'null' : typeof val}`);
}

/**
 * Scale a 2D or 3D numeric vector `[x, y]` or `[x, y, z]` by finite scalar `s` (default `1`).
 * Use `scaleVec(UP, MANIM_UNIT_PX)` to convert unit direction vectors into Fremion pixel offsets.
 */
export function scaleVec(v, s = 1) {
  if (!Array.isArray(v) || (v.length !== 2 && v.length !== 3)) {
    throw new TypeError(`scaleVec expects a 2D or 3D numeric array, got ${Array.isArray(v) ? `length ${v.length}` : typeof v}`);
  }
  const factor = assertFiniteNum(s, 'scaleVec scalar');
  const x = assertFiniteNum(v[0], 'scaleVec v[0]');
  const y = assertFiniteNum(v[1], 'scaleVec v[1]');
  if (v.length === 3) {
    const z = assertFiniteNum(v[2], 'scaleVec v[2]');
    return [normZero(x * factor), normZero(y * factor), normZero(z * factor)];
  }
  return [normZero(x * factor), normZero(y * factor)];
}

// ============================================================================
// Shared VectorPath Subclass Helpers
// ============================================================================

function resolveManimVectorStyle(opts, defaults = {}) {
  const safe = isPlainObject(opts) ? opts : {};
  const color = safe.color !== undefined ? safe.color : (defaults.color ?? PALETTE.inkPure);
  const fillOpacity = safe.fillOpacity !== undefined ? safe.fillOpacity : (defaults.fillOpacity ?? 0);
  const strokeWidth = safe.strokeWidth !== undefined ? safe.strokeWidth : (defaults.strokeWidth ?? 3);
  const stroke = safe.stroke !== undefined
    ? safe.stroke
    : (defaults.stroke !== undefined ? defaults.stroke : (strokeWidth > 0 ? color : null));
  const fill = safe.fill !== undefined
    ? safe.fill
    : (defaults.fill !== undefined ? defaults.fill : (fillOpacity > 0 ? color : null));

  return {
    ...safe,
    color,
    stroke,
    fill,
    fillOpacity,
    strokeWidth,
  };
}

function lineSegment(a, b) {
  return [
    { x: a.x, y: a.y },
    { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 },
    { x: a.x + ((b.x - a.x) * 2) / 3, y: a.y + ((b.y - a.y) * 2) / 3 },
    { x: b.x, y: b.y },
  ];
}

function cloneSegments(segs) {
  return segs.map(([p0, c1, c2, p1]) => [
    { x: p0.x, y: p0.y },
    { x: c1.x, y: c1.y },
    { x: c2.x, y: c2.y },
    { x: p1.x, y: p1.y },
  ]);
}

function baseNodeCopyProps(src) {
  return {
    idPrefix: src._idPrefix,
    x: src.x,
    y: src.y,
    scaleX: src.scaleX,
    scaleY: src.scaleY,
    rotation: src.rotation,
    opacity: src.opacity,
    visible: src.visible,
    parallax: src.parallax,
    zIndex: src.zIndex,
    overlay: src.overlay,
    fpsStep: src.fpsStep,
    fpsPhase: src.fpsPhase,
    glowColor: src.glowColor,
    glowBlur: src.glowBlur,
    blendMode: src.blendMode,
    clipRect: src.clipRect ? deepClone(src.clipRect) : null,
    clipShape: src.clipShape ? deepClone(src.clipShape) : null,
    meta: src.meta ? deepClone(src.meta) : {},
  };
}

function childIdOpts(parent, suffix) {
  if (parent._explicitId) {
    return { id: `${parent.id}_${suffix}` };
  }
  return { idPrefix: `${parent._idPrefix}_${suffix}` };
}

function copyVectorPathState(src, dst, copyOpts = {}) {
  dst.x = src.x;
  dst.y = src.y;
  dst.scaleX = src.scaleX;
  dst.scaleY = src.scaleY;
  dst.rotation = src.rotation;
  dst.opacity = src.opacity;
  dst.visible = src.visible;
  dst.parallax = src.parallax;
  dst.zIndex = src.zIndex;
  dst.overlay = src.overlay;
  dst.fpsStep = src.fpsStep;
  dst.fpsPhase = src.fpsPhase;
  dst.glowColor = src.glowColor;
  dst.glowBlur = src.glowBlur;
  dst.blendMode = src.blendMode;
  dst.clipRect = src.clipRect ? deepClone(src.clipRect) : null;
  dst.clipShape = src.clipShape ? deepClone(src.clipShape) : null;
  dst.meta = src.meta ? deepClone(src.meta) : {};
  dst.stroke = src.stroke && typeof src.stroke === 'object' ? deepClone(src.stroke) : src.stroke;
  dst.fill = src.fill && typeof src.fill === 'object' ? deepClone(src.fill) : src.fill;
  dst.fillRule = src.fillRule;
  dst.fillOpacity = src.fillOpacity;
  dst.strokeOpacity = src.strokeOpacity;
  dst.fillDuringDraw = src.fillDuringDraw;
  dst.strokeWidth = src.strokeWidth;
  dst.lineCap = src.lineCap;
  dst.lineJoin = src.lineJoin;
  dst.lineDash = [...src.lineDash];
  dst.lineDashOffset = src.lineDashOffset;
  dst.drawStart = src.drawStart;
  dst.drawEnd = src.drawEnd;
  dst.drawProgress = src.drawProgress;
  dst.byArcLength = src.byArcLength;
  dst.morphAlpha = src.morphAlpha;
  dst.segments = cloneSegments(src.segments);
  dst.subpathBreaks = [...src.subpathBreaks];
  dst.closedSubpaths = [...src.closedSubpaths];
  if ('color' in src) {
    dst.color = src.color && typeof src.color === 'object' ? deepClone(src.color) : src.color;
  }
  if (src._morphAlignedA) dst._morphAlignedA = deepClone(src._morphAlignedA);
  if (src._morphAlignedB) dst._morphAlignedB = deepClone(src._morphAlignedB);
  return src._finalizeCopy(dst, copyOpts);
}

// ============================================================================
// Manim CE Mobject Ergonomic Classes
// ============================================================================

export class VMobject extends VectorPath {
  constructor(opts = {}) {
    const styled = resolveManimVectorStyle(opts, {
      color: PALETTE.inkPure,
      fillOpacity: 0,
      strokeWidth: 3,
    });
    super({ idPrefix: 'vmobject', ...styled });
    this.color = styled.color;
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new VMobject({
      idPrefix: this._idPrefix,
      stroke: this.stroke,
      fill: this.fill,
      fillOpacity: this.fillOpacity,
      strokeWidth: this.strokeWidth,
    });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

export class VGroup extends Group {
  constructor(...args) {
    let items = [];
    let opts = {};

    if (args.length === 1) {
      const first = args[0];
      if (Array.isArray(first)) {
        items = first;
      } else if (first instanceof Node) {
        items = [first];
      } else if (isPlainObject(first)) {
        opts = first;
        if (Array.isArray(first.mobjects)) {
          items = first.mobjects;
        }
      } else if (first !== undefined && first !== null) {
        throw new TypeError(`VGroup expects Node instances, an array of Nodes, or options, got ${typeof first}`);
      }
    } else if (args.length === 2 && Array.isArray(args[0]) && isPlainObject(args[1])) {
      items = args[0];
      opts = args[1];
    } else if (args.length > 0) {
      const last = args[args.length - 1];
      if (isPlainObject(last) && !(last instanceof Node)) {
        opts = last;
        items = args.slice(0, -1);
      } else {
        items = args;
      }
    }

    const { mobjects: _ignoredMobjects, ...groupOpts } = opts;
    super({ idPrefix: 'vgroup', ...groupOpts });

    for (const item of items) {
      if (item === null || item === undefined) continue;
      if (!(item instanceof Node)) {
        throw new TypeError(`VGroup children must be Node instances, got ${typeof item}`);
      }
      this.add(item);
    }
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new VGroup(baseNodeCopyProps(this));
    return this._finalizeCopy(cloned, safeOpts);
  }
}

export class Circle extends VectorPath {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError(`Circle options must be a plain object, got ${typeof opts}`);
    }
    const safe = opts ?? {};
    const radius = assertPositiveNum(safe.radius ?? 80, 'Circle.radius');
    const styled = resolveManimVectorStyle(safe, {
      color: PALETTE.accentSlate,
      fillOpacity: 0,
      strokeWidth: 3,
    });
    const base = VectorPath.circle(radius);
    super({
      idPrefix: 'circle',
      ...styled,
      segments: base.segments,
      subpathBreaks: base.subpathBreaks,
      closedSubpaths: base.closedSubpaths,
    });
    this.radius = radius;
    this.color = styled.color;
  }

  pointAtAngle(angle) {
    const a = assertFiniteNum(angle, 'Circle.pointAtAngle angle');
    const lx = Math.cos(a) * this.radius;
    const ly = Math.sin(a) * this.radius;
    const p = transformPoint(this.getWorldMatrix(), lx, ly);
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new Circle({ radius: this.radius, idPrefix: this._idPrefix });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

export class Square extends VectorPath {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError(`Square options must be a plain object, got ${typeof opts}`);
    }
    const safe = opts ?? {};
    const sideLength = assertPositiveNum(safe.sideLength ?? 140, 'Square.sideLength');
    const styled = resolveManimVectorStyle(safe, {
      color: PALETTE.ink,
      fillOpacity: 0,
      strokeWidth: 3,
    });
    const half = sideLength * 0.5;
    const base = VectorPath.rect(-half, -half, sideLength, sideLength);
    super({
      idPrefix: 'square',
      ...styled,
      segments: base.segments,
      subpathBreaks: base.subpathBreaks,
      closedSubpaths: base.closedSubpaths,
    });
    this.sideLength = sideLength;
    this.color = styled.color;
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new Square({ sideLength: this.sideLength, idPrefix: this._idPrefix });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

export class Rectangle extends VectorPath {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError(`Rectangle options must be a plain object, got ${typeof opts}`);
    }
    const safe = opts ?? {};
    const width = assertPositiveNum(safe.width ?? 240, 'Rectangle.width');
    const height = assertPositiveNum(safe.height ?? 140, 'Rectangle.height');
    const styled = resolveManimVectorStyle(safe, {
      color: PALETTE.ink,
      fillOpacity: 0,
      strokeWidth: 3,
    });
    const base = VectorPath.rect(-width * 0.5, -height * 0.5, width, height);
    super({
      idPrefix: 'rectangle',
      ...styled,
      segments: base.segments,
      subpathBreaks: base.subpathBreaks,
      closedSubpaths: base.closedSubpaths,
    });
    this.width = width;
    this.height = height;
    this.color = styled.color;
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new Rectangle({ width: this.width, height: this.height, idPrefix: this._idPrefix });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

export class RoundedRectangle extends VectorPath {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError(`RoundedRectangle options must be a plain object, got ${typeof opts}`);
    }
    const safe = opts ?? {};
    const width = assertPositiveNum(safe.width ?? 240, 'RoundedRectangle.width');
    const height = assertPositiveNum(safe.height ?? 140, 'RoundedRectangle.height');
    const rawCornerRadius = assertNonNegativeNum(safe.cornerRadius ?? 20, 'RoundedRectangle.cornerRadius');
    const cornerRadius = normZero(Math.min(rawCornerRadius, Math.min(width, height) * 0.5));
    const styled = resolveManimVectorStyle(safe, {
      color: PALETTE.ink,
      fillOpacity: 0,
      strokeWidth: 3,
    });
    const base = VectorPath.rect(-width * 0.5, -height * 0.5, width, height, { rx: cornerRadius });
    super({
      idPrefix: 'rounded_rectangle',
      ...styled,
      segments: base.segments,
      subpathBreaks: base.subpathBreaks,
      closedSubpaths: base.closedSubpaths,
    });
    this.width = width;
    this.height = height;
    this.cornerRadius = cornerRadius;
    this.color = styled.color;
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new RoundedRectangle({
      width: this.width,
      height: this.height,
      cornerRadius: this.cornerRadius,
      idPrefix: this._idPrefix,
    });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

export class Dot extends VectorPath {
  constructor(opts = {}, extraOpts = {}) {
    let safe;
    if (Array.isArray(opts)) {
      safe = { ...(isPlainObject(extraOpts) ? extraOpts : {}), point: opts };
    } else if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError(`Dot options must be a plain object or [x, y] point, got ${typeof opts}`);
    } else {
      safe = opts ?? {};
    }
    const point = safe.point !== undefined ? parsePoint2D(safe.point, 'Dot.point') : { x: 0, y: 0 };
    const radius = assertPositiveNum(safe.radius ?? 8, 'Dot.radius');
    const x = safe.x !== undefined ? assertFiniteNum(safe.x, 'Dot.x') : point.x;
    const y = safe.y !== undefined ? assertFiniteNum(safe.y, 'Dot.y') : point.y;
    const styled = resolveManimVectorStyle(safe, {
      color: PALETTE.ink,
      fillOpacity: 1,
      strokeWidth: 0,
    });
    const base = VectorPath.circle(radius);
    super({
      idPrefix: 'dot',
      ...styled,
      x,
      y,
      segments: base.segments,
      subpathBreaks: base.subpathBreaks,
      closedSubpaths: base.closedSubpaths,
    });
    this.radius = radius;
    this.color = styled.color;
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new Dot({ radius: this.radius, idPrefix: this._idPrefix });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

function parseLineArgs(startOrOpts, end, opts, className) {
  let startPt;
  let endPt;
  let restOpts;

  if (startOrOpts === undefined || startOrOpts === null) {
    startPt = { x: -100, y: 0 };
    endPt = { x: 100, y: 0 };
    restOpts = isPlainObject(opts) ? opts : {};
  } else if (isPlainObject(startOrOpts) && ('start' in startOrOpts || 'end' in startOrOpts || end === undefined)) {
    if ('x' in startOrOpts && 'y' in startOrOpts && end !== undefined) {
      startPt = parsePoint2D(startOrOpts, `${className}.start`);
      endPt = parsePoint2D(end, `${className}.end`);
      restOpts = isPlainObject(opts) ? opts : {};
    } else {
      startPt = startOrOpts.start !== undefined
        ? parsePoint2D(startOrOpts.start, `${className}.start`)
        : { x: -100, y: 0 };
      endPt = startOrOpts.end !== undefined
        ? parsePoint2D(startOrOpts.end, `${className}.end`)
        : { x: 100, y: 0 };
      const { start: _s, end: _e, ...rest } = startOrOpts;
      restOpts = rest;
    }
  } else {
    startPt = parsePoint2D(startOrOpts, `${className}.start`);
    endPt = parsePoint2D(end, `${className}.end`);
    restOpts = isPlainObject(opts) ? opts : {};
  }

  return { start: startPt, end: endPt, opts: restOpts };
}

export class Line extends VectorPath {
  constructor(startOrOpts, end, opts) {
    const parsed = parseLineArgs(startOrOpts, end, opts, 'Line');
    const styled = resolveManimVectorStyle(parsed.opts, {
      color: PALETTE.ink,
      fillOpacity: 0,
      strokeWidth: 3,
    });
    super({
      idPrefix: 'line',
      ...styled,
      segments: [lineSegment(parsed.start, parsed.end)],
      subpathBreaks: [0],
      closedSubpaths: [false],
    });
    this.start = { x: parsed.start.x, y: parsed.start.y };
    this.end = { x: parsed.end.x, y: parsed.end.y };
    this.color = styled.color;
  }

  getStart() {
    const p = transformPoint(this.getWorldMatrix(), this.start.x, this.start.y);
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  getEnd() {
    const p = transformPoint(this.getWorldMatrix(), this.end.x, this.end.y);
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  getLength() {
    const a = this.getStart();
    const b = this.getEnd();
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  getAngle() {
    const a = this.getStart();
    const b = this.getEnd();
    return normZero(Math.atan2(b.y - a.y, b.x - a.x));
  }

  getUnitVector() {
    const a = this.getStart();
    const b = this.getEnd();
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-12) return [0, 0];
    return [normZero((b.x - a.x) / len), normZero((b.y - a.y) / len)];
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new Line(this.start, this.end, { idPrefix: this._idPrefix });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

function buildArrowGeometry(start, end, tipLength, tipWidth, doubleEnded = false) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) {
    return {
      segments: [lineSegment(start, end)],
      subpathBreaks: [0],
      closedSubpaths: [false],
    };
  }
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const maxTip = doubleEnded ? len * 0.42 : len * 0.7;
  const tLen = Math.min(tipLength, maxTip);
  const tipScale = tipLength > 0 ? (tLen / tipLength) : 1;
  const halfW = tipWidth * 0.5 * tipScale;

  const shaftStart = doubleEnded
    ? { x: start.x + ux * (tLen * 0.85), y: start.y + uy * (tLen * 0.85) }
    : start;
  const shaftEnd = { x: end.x - ux * (tLen * 0.85), y: end.y - uy * (tLen * 0.85) };

  const segments = [lineSegment(shaftStart, shaftEnd)];
  const subpathBreaks = [0];
  const closedSubpaths = [false];

  // End arrowhead triangle
  const eBase = { x: end.x - ux * tLen, y: end.y - uy * tLen };
  const eLeft = { x: eBase.x + px * halfW, y: eBase.y + py * halfW };
  const eRight = { x: eBase.x - px * halfW, y: eBase.y - py * halfW };
  subpathBreaks.push(segments.length);
  closedSubpaths.push(true);
  segments.push(
    lineSegment(end, eLeft),
    lineSegment(eLeft, eRight),
    lineSegment(eRight, end),
  );

  if (doubleEnded) {
    const sBase = { x: start.x + ux * tLen, y: start.y + uy * tLen };
    const sLeft = { x: sBase.x + px * halfW, y: sBase.y + py * halfW };
    const sRight = { x: sBase.x - px * halfW, y: sBase.y - py * halfW };
    subpathBreaks.push(segments.length);
    closedSubpaths.push(true);
    segments.push(
      lineSegment(start, sLeft),
      lineSegment(sLeft, sRight),
      lineSegment(sRight, start),
    );
  }

  return { segments, subpathBreaks, closedSubpaths };
}

export class Arrow extends VectorPath {
  constructor(startOrOpts, end, opts) {
    const parsed = parseLineArgs(startOrOpts, end, opts, 'Arrow');
    const tipLength = assertPositiveNum(parsed.opts.tipLength ?? 18, 'Arrow.tipLength');
    const tipWidth = assertPositiveNum(parsed.opts.tipWidth ?? 12, 'Arrow.tipWidth');
    const styled = resolveManimVectorStyle(parsed.opts, {
      color: PALETTE.ink,
      fillOpacity: 1,
      strokeWidth: 3,
    });
    const geom = buildArrowGeometry(parsed.start, parsed.end, tipLength, tipWidth, false);
    super({
      idPrefix: 'arrow',
      ...styled,
      segments: geom.segments,
      subpathBreaks: geom.subpathBreaks,
      closedSubpaths: geom.closedSubpaths,
    });
    this.start = { x: parsed.start.x, y: parsed.start.y };
    this.end = { x: parsed.end.x, y: parsed.end.y };
    this.tipLength = tipLength;
    this.tipWidth = tipWidth;
    this.color = styled.color;
  }

  getStart() {
    const p = transformPoint(this.getWorldMatrix(), this.start.x, this.start.y);
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  getEnd() {
    const p = transformPoint(this.getWorldMatrix(), this.end.x, this.end.y);
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  getTip() {
    return this.getEnd();
  }

  getLength() {
    const a = this.getStart();
    const b = this.getEnd();
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  getAngle() {
    const a = this.getStart();
    const b = this.getEnd();
    return normZero(Math.atan2(b.y - a.y, b.x - a.x));
  }

  getUnitVector() {
    const a = this.getStart();
    const b = this.getEnd();
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-12) return [0, 0];
    return [normZero((b.x - a.x) / len), normZero((b.y - a.y) / len)];
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new Arrow(this.start, this.end, {
      idPrefix: this._idPrefix,
      tipLength: this.tipLength,
      tipWidth: this.tipWidth,
    });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

export class DoubleArrow extends VectorPath {
  constructor(startOrOpts, end, opts) {
    const parsed = parseLineArgs(startOrOpts, end, opts, 'DoubleArrow');
    const tipLength = assertPositiveNum(parsed.opts.tipLength ?? 18, 'DoubleArrow.tipLength');
    const tipWidth = assertPositiveNum(parsed.opts.tipWidth ?? 12, 'DoubleArrow.tipWidth');
    const styled = resolveManimVectorStyle(parsed.opts, {
      color: PALETTE.ink,
      fillOpacity: 1,
      strokeWidth: 3,
    });
    const geom = buildArrowGeometry(parsed.start, parsed.end, tipLength, tipWidth, true);
    super({
      idPrefix: 'double_arrow',
      ...styled,
      segments: geom.segments,
      subpathBreaks: geom.subpathBreaks,
      closedSubpaths: geom.closedSubpaths,
    });
    this.start = { x: parsed.start.x, y: parsed.start.y };
    this.end = { x: parsed.end.x, y: parsed.end.y };
    this.tipLength = tipLength;
    this.tipWidth = tipWidth;
    this.color = styled.color;
  }

  getStart() {
    const p = transformPoint(this.getWorldMatrix(), this.start.x, this.start.y);
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  getEnd() {
    const p = transformPoint(this.getWorldMatrix(), this.end.x, this.end.y);
    return { x: normZero(p.x), y: normZero(p.y) };
  }

  getTip() {
    return this.getEnd();
  }

  getStartTip() {
    return this.getStart();
  }

  getLength() {
    const a = this.getStart();
    const b = this.getEnd();
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  getAngle() {
    const a = this.getStart();
    const b = this.getEnd();
    return normZero(Math.atan2(b.y - a.y, b.x - a.x));
  }

  getUnitVector() {
    const a = this.getStart();
    const b = this.getEnd();
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-12) return [0, 0];
    return [normZero((b.x - a.x) / len), normZero((b.y - a.y) / len)];
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new DoubleArrow(this.start, this.end, {
      idPrefix: this._idPrefix,
      tipLength: this.tipLength,
      tipWidth: this.tipWidth,
    });
    return copyVectorPathState(this, cloned, safeOpts);
  }
}

// ============================================================================
// Tex / MathTex (Extends MathExpr with Auto-\htmlId Multi-Part Support)
// ============================================================================

function fnv1aHex(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function buildInstrumentedPartsLatex(parts, nodeId) {
  const seenCounts = new Map();
  const rendered = [];
  const partKeys = [];

  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    if (typeof raw !== 'string') {
      throw new TypeError(`MathTex/Tex array part[${i}] must be a string, got ${typeof raw}`);
    }
    const nfc = raw.normalize('NFC');
    const trimmed = nfc.trim();
    if (!trimmed) {
      rendered.push(nfc);
      continue;
    }
    const occ = seenCounts.get(trimmed) ?? 0;
    seenCounts.set(trimmed, occ + 1);
    const hash = fnv1aHex(trimmed);
    const logicalKey = occ === 0 ? `p_${hash}` : `p_${hash}_${occ}`;
    const scopedId = `fm_tok_${nodeId}_${logicalKey}`;
    partKeys.push({ index: i, key: logicalKey, scopedId, tex: trimmed });
    rendered.push(`\\htmlId{${scopedId}}{${trimmed}}`);
  }

  return {
    latex: rendered.join(' '),
    partKeys,
  };
}

function parseTexCtorArgs(latexOrOpts, opts, className, defaultDisplayMode) {
  let rawLatex = '';
  let texParts = null;
  let mergedOpts = {};

  if (typeof latexOrOpts === 'string') {
    rawLatex = latexOrOpts.normalize('NFC');
    mergedOpts = isPlainObject(opts) ? { ...opts } : {};
  } else if (Array.isArray(latexOrOpts)) {
    texParts = latexOrOpts.map((p, idx) => {
      if (typeof p !== 'string') {
        throw new TypeError(`${className} part[${idx}] must be a string, got ${typeof p}`);
      }
      return p.normalize('NFC');
    });
    mergedOpts = isPlainObject(opts) ? { ...opts } : {};
  } else if (isPlainObject(latexOrOpts)) {
    mergedOpts = { ...latexOrOpts };
    if (Array.isArray(mergedOpts.latex)) {
      texParts = mergedOpts.latex.map((p, idx) => {
        if (typeof p !== 'string') {
          throw new TypeError(`${className} latex[${idx}] must be a string, got ${typeof p}`);
        }
        return p.normalize('NFC');
      });
      delete mergedOpts.latex;
    } else if (Array.isArray(mergedOpts.texParts)) {
      texParts = mergedOpts.texParts.map((p, idx) => {
        if (typeof p !== 'string') {
          throw new TypeError(`${className} texParts[${idx}] must be a string, got ${typeof p}`);
        }
        return p.normalize('NFC');
      });
    } else if (mergedOpts.latex !== undefined && mergedOpts.latex !== null) {
      if (typeof mergedOpts.latex !== 'string') {
        throw new TypeError(`${className} "latex" must be a string or string array, got ${typeof mergedOpts.latex}`);
      }
      rawLatex = mergedOpts.latex.normalize('NFC');
    }
  } else if (latexOrOpts !== undefined && latexOrOpts !== null) {
    throw new TypeError(`${className} expects a LaTeX string, string array, or options object`);
  }

  return {
    rawLatex,
    texParts,
    opts: {
      displayMode: defaultDisplayMode,
      ...mergedOpts,
    },
  };
}

function registerTexPartAliases(node) {
  if (!Array.isArray(node._partMeta) || node._partMeta.length === 0) return;
  if (!(node._partRegistry instanceof Map)) return;
  for (const meta of node._partMeta) {
    const canonicalId = `fm_tok_${node.id}_${meta.key}`;
    const target = node._partRegistry.get(canonicalId);
    if (!target) continue;
    const aliases = [String(meta.index), `part_${meta.index}`, meta.tex];
    for (const alias of aliases) {
      if (!alias) continue;
      if (!node._partRegistry.has(alias)) {
        node._partRegistry.set(alias, target);
      }
      if (node._partAliasLists instanceof Map) {
        let list = node._partAliasLists.get(alias);
        if (!list) {
          list = [];
          node._partAliasLists.set(alias, list);
        }
        if (!list.includes(canonicalId)) {
          list.push(canonicalId);
        }
      }
    }
  }
}

function copyMathSubclass(src, Ctor, copyOpts = {}) {
  const safeOpts = isPlainObject(copyOpts) ? copyOpts : {};
  const cloned = new Ctor({
    idPrefix: src._idPrefix,
    x: src.x,
    y: src.y,
    scaleX: src.scaleX,
    scaleY: src.scaleY,
    rotation: src.rotation,
    opacity: src.opacity,
    visible: src.visible,
    parallax: src.parallax,
    zIndex: src.zIndex,
    overlay: src.overlay,
    fpsStep: src.fpsStep,
    fpsPhase: src.fpsPhase,
    glowColor: src.glowColor,
    glowBlur: src.glowBlur,
    blendMode: src.blendMode,
    clipRect: src.clipRect ? deepClone(src.clipRect) : null,
    clipShape: src.clipShape ? deepClone(src.clipShape) : null,
    meta: src.meta ? deepClone(src.meta) : {},
    latex: src.latex,
    displayMode: src.displayMode,
    fontSize: src.fontSize,
    color: src.color && typeof src.color === 'object' ? deepClone(src.color) : src.color,
    revealProgress: src.revealProgress,
    revealMode: src.revealMode,
    throwOnError: src.throwOnError,
    macros: src.macros ? deepClone(src.macros) : {},
    parts: src.parts ? deepClone(src.parts) : null,
    substringsToIsolate: Array.isArray(src.substringsToIsolate) ? [...src.substringsToIsolate] : null,
    partColors: src.partColors ? deepClone(src.partColors) : {},
    partStyles: src.partStyles ? deepClone(src.partStyles) : {},
    katex: src._katex,
    _deferDom: true,
  });

  src._finalizeCopy(cloned, safeOpts);

  // Re-scope ALL \htmlId tags (both auto-generated fm_tok_* and explicit user \htmlId{lhs}{...})
  // to fm_tok_${cloned.id}_<logicalId> so zero duplicate DOM IDs exist while preserving getPart(logicalId)
  const prevOwner = src._scopedHtmlIdOwner ?? src.id;
  const scoped = scopeHtmlIdsInLatex(cloned.latex, prevOwner, cloned.id);
  if (scoped.changed) {
    cloned.latex = scoped.latex;
    cloned._scopedHtmlIdOwner = cloned.id;
  }

  cloned.texParts = Array.isArray(src.texParts) ? [...src.texParts] : null;
  cloned._partMeta = Array.isArray(src._partMeta)
    ? src._partMeta.map((m) => ({ ...m, scopedId: `fm_tok_${cloned.id}_${m.key}` }))
    : null;
  cloned._domElement = null;
  cloned._contentElement = null;
  cloned._partElements = new Map();
  cloned._styledPartEls = new Set();
  cloned._gradBorderEls = new Set();
  cloned._gradSvgEls = new Map();
  cloned._writeLeafEls = [];
  cloned._fmClipWrappers = null;
  cloned._domSignature = '';
  cloned._renderedSignature = '';
  cloned._fontReadyAttached = false;
  cloned._localBounds = null;
  cloned._partLocalBounds = new Map();
  cloned._nodeMetrics = null;
  cloned._renderGate = null;

  cloned._ensurePrepared();
  if (typeof document === 'undefined') {
    cloned._ensureNodeMetrics();
  }
  return cloned;
}

export class Tex extends MathExpr {
  constructor(latexOrOpts, opts) {
    const parsed = parseTexCtorArgs(latexOrOpts, opts, 'Tex', false);
    super({
      idPrefix: 'tex',
      ...parsed.opts,
      latex: parsed.texParts ? '' : parsed.rawLatex,
      _deferDom: parsed.texParts ? true : parsed.opts._deferDom,
    });
    this.texParts = parsed.texParts ? [...parsed.texParts] : null;
    this._partMeta = null;
    this._scopedHtmlIdOwner = this.id;
    if (parsed.texParts) {
      const built = buildInstrumentedPartsLatex(parsed.texParts, this.id);
      this.latex = built.latex;
      this._partMeta = built.partKeys;
      this._ensurePrepared();
      if (typeof document === 'undefined') {
        this._ensureNodeMetrics();
      }
    }
  }

  _attachStage(stage) {
    const prevId = this.id;
    super._attachStage(stage);
    if (this.id !== prevId && Array.isArray(this._partMeta)) {
      this._partMeta = this._partMeta.map((m) => ({ ...m, scopedId: `fm_tok_${this.id}_${m.key}` }));
    }
  }

  _ensurePrepared() {
    const sig = super._ensurePrepared();
    registerTexPartAliases(this);
    return sig;
  }

  copy(opts = {}) {
    return copyMathSubclass(this, Tex, opts);
  }
}

export class MathTex extends MathExpr {
  constructor(latexOrOpts, opts) {
    const parsed = parseTexCtorArgs(latexOrOpts, opts, 'MathTex', true);
    super({
      idPrefix: 'mathtex',
      ...parsed.opts,
      latex: parsed.texParts ? '' : parsed.rawLatex,
      _deferDom: parsed.texParts ? true : parsed.opts._deferDom,
    });
    this.texParts = parsed.texParts ? [...parsed.texParts] : null;
    this._partMeta = null;
    this._scopedHtmlIdOwner = this.id;
    if (parsed.texParts) {
      const built = buildInstrumentedPartsLatex(parsed.texParts, this.id);
      this.latex = built.latex;
      this._partMeta = built.partKeys;
      this._ensurePrepared();
      if (typeof document === 'undefined') {
        this._ensureNodeMetrics();
      }
    }
  }

  _attachStage(stage) {
    const prevId = this.id;
    super._attachStage(stage);
    if (this.id !== prevId && Array.isArray(this._partMeta)) {
      this._partMeta = this._partMeta.map((m) => ({ ...m, scopedId: `fm_tok_${this.id}_${m.key}` }));
    }
  }

  _ensurePrepared() {
    const sig = super._ensurePrepared();
    registerTexPartAliases(this);
    return sig;
  }

  copy(opts = {}) {
    return copyMathSubclass(this, MathTex, opts);
  }
}

// ============================================================================
// Text, MarkupText, BulletedList, Title, Paragraph
// ============================================================================

export class Text extends TextNode {
  constructor(textOrOpts, opts) {
    let text = '';
    let rest = {};
    if (typeof textOrOpts === 'string') {
      text = normalizeNfc(textOrOpts);
      rest = isPlainObject(opts) ? opts : {};
    } else if (isPlainObject(textOrOpts)) {
      text = normalizeNfc(textOrOpts.text ?? '');
      rest = textOrOpts;
    } else if (textOrOpts !== undefined && textOrOpts !== null) {
      throw new TypeError(`Text expects a string or options object, got ${typeof textOrOpts}`);
    }
    super({
      idPrefix: 'text',
      fontFamily: 'sans',
      fontSize: 36,
      color: PALETTE.inkPure,
      ...rest,
      text,
    });
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const cloned = new Text({
      idPrefix: this._idPrefix,
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      text: this.text,
      richText: this.richText,
      spans: Array.isArray(this.spans) ? deepClone(this.spans) : null,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      fontWeight: this.fontWeight,
      fontStyle: this.fontStyle,
      color: this.color && typeof this.color === 'object' ? deepClone(this.color) : this.color,
      fill: this.fill && typeof this.fill === 'object' ? deepClone(this.fill) : this.fill,
      strokeColor: this.strokeColor && typeof this.strokeColor === 'object' ? deepClone(this.strokeColor) : this.strokeColor,
      strokeWidth: this.strokeWidth,
      align: this.align,
      verticalAlign: this.verticalAlign,
      lineHeight: this.lineHeight,
      tracking: this.tracking,
      letterSpacing: this.letterSpacing,
      maxWidth: this.maxWidth,
      uppercase: this.uppercase,
      padding: this.padding,
      wordReveal: this.wordReveal,
      charReveal: this.charReveal,
      revealProgress: this.revealProgress,
      revealMode: this.revealMode,
    });
    return this._finalizeCopy(cloned, safeOpts);
  }
}

const SAFE_CSS_COLOR_RE = /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:1(?:\.0+)?|0(?:\.\d+)?|\.\d+))?\s*\)|[a-zA-Z]{3,20})$/;

function decodeSafeEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseMarkupAttributes(rawAttrStr) {
  const attrs = {};
  const attrRe = /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = attrRe.exec(rawAttrStr)) !== null) {
    const key = m[1].toLowerCase();
    const val = decodeSafeEntities(m[2] ?? m[3] ?? m[4] ?? '').trim();
    attrs[key] = val;
  }
  return attrs;
}

/**
 * Pure-JS safe inline markup parser for `MarkupText`.
 * Supports `<b>`, `<strong>`, `<i>`, `<em>`, `<u>`, `<span color="..." foreground="..." weight="..." font_family="...">`.
 * Strips `<script>`/`<style>` blocks (closed and unclosed) and ignores unknown/unsafe tags — zero HTML/DOM injection.
 */
function parseSafeMarkupToLines(rawMarkup, baseStyle = {}) {
  const nfc = normalizeNfc(rawMarkup ?? '');
  // Completely strip dangerous blocks (both closed and unclosed) including their inner text
  const cleaned = nfc
    .replace(/<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\s\S]*?(?:<\/script\s*>|$)/gi, '')
    .replace(/<style\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\s\S]*?(?:<\/style\s*>|$)/gi, '');

  const rootStyle = {
    weight: baseStyle.fontWeight ?? 400,
    italic: baseStyle.fontStyle === 'italic',
    underline: false,
    color: baseStyle.color ?? PALETTE.inkPure,
    fontFamily: baseStyle.fontFamily ?? 'sans',
  };

  const lines = [[]];
  // Each frame stores only its own tag & delta patch so misnested closing tags never leak styles
  const styleStack = [{ tag: null, patch: rootStyle }];

  const resolveCurrentStyle = () => {
    const cur = { ...rootStyle };
    for (let i = 1; i < styleStack.length; i++) {
      Object.assign(cur, styleStack[i].patch);
    }
    return cur;
  };

  const pushText = (rawText) => {
    if (!rawText) return;
    const decoded = normalizeNfc(decodeSafeEntities(rawText));
    const cur = resolveCurrentStyle();
    const parts = decoded.split('\n');
    for (let p = 0; p < parts.length; p++) {
      if (p > 0) lines.push([]);
      const seg = parts[p];
      if (!seg) continue;
      const span = { text: seg };
      if (cur.weight !== rootStyle.weight) span.weight = cur.weight;
      if (cur.italic) span.italic = true;
      if (cur.underline) span.underline = true;
      if (cur.color !== rootStyle.color) span.color = cur.color;
      if (cur.fontFamily !== rootStyle.fontFamily) span.fontFamily = cur.fontFamily;
      lines[lines.length - 1].push(span);
    }
  };

  // Disallow whitespace immediately after `<` so math inequalities like `a < b > c` stay plain text;
  // match quoted attributes so `>` inside quotes never truncates a tag or leaks raw payload text
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?:\s+((?:"[^"]*"|'[^']*'|[^>"'])*)|(\s*))(\/?)>/g;
  let lastIdx = 0;
  let match;

  while ((match = tagRe.exec(cleaned)) !== null) {
    if (match.index > lastIdx) {
      pushText(cleaned.slice(lastIdx, match.index));
    }
    lastIdx = tagRe.lastIndex;

    const isClose = match[1] === '/';
    const rawTag = match[2].toLowerCase();
    const rawAttrs = match[3] || '';
    const isSelfClosing = match[5] === '/' || /\/\s*$/.test(rawAttrs);

    if (rawTag === 'br') {
      lines.push([]);
      continue;
    }

    const canonicalTag = rawTag === 'strong' ? 'b' : (rawTag === 'em' ? 'i' : rawTag);
    const supportedTag = canonicalTag === 'b' || canonicalTag === 'i' || canonicalTag === 'u' || canonicalTag === 'span';
    if (!supportedTag) {
      // Ignore unsupported tags safely (no injection, no crash)
      continue;
    }

    if (isClose) {
      // Pop matching tag from stack (never pop root)
      for (let s = styleStack.length - 1; s >= 1; s--) {
        if (styleStack[s].tag === canonicalTag) {
          styleStack.splice(s, 1);
          break;
        }
      }
      continue;
    }

    // Self-closing styling tags (e.g. `<span color="#EAB308" />`) have no body and must not leak style
    if (isSelfClosing) {
      continue;
    }

    const patch = {};
    if (canonicalTag === 'b') {
      patch.weight = 700;
    } else if (canonicalTag === 'i') {
      patch.italic = true;
    } else if (canonicalTag === 'u') {
      patch.underline = true;
    } else if (canonicalTag === 'span') {
      const attrs = parseMarkupAttributes(rawAttrs);
      const rawColor = attrs.color ?? attrs.foreground ?? attrs.fgcolor;
      if (rawColor && SAFE_CSS_COLOR_RE.test(rawColor)) {
        patch.color = rawColor;
      }
      if (attrs.weight) {
        const w = attrs.weight.toLowerCase();
        if (w === 'bold') patch.weight = 700;
        else if (w === 'normal') patch.weight = 400;
        else if (/^\d{3}$/.test(w)) patch.weight = Number(w);
      }
      if (attrs.font_family || attrs.fontfamily) {
        const fam = attrs.font_family ?? attrs.fontfamily;
        if (/^[a-zA-Z0-9\s,'_-]+$/.test(fam)) {
          patch.fontFamily = resolveFontFamily(fam);
        }
      }
      if (attrs.underline === 'single' || attrs.underline === 'true') {
        patch.underline = true;
      }
      if (attrs.style === 'italic') {
        patch.italic = true;
      }
    }

    styleStack.push({ tag: canonicalTag, patch });
  }

  if (lastIdx < cleaned.length) {
    pushText(cleaned.slice(lastIdx));
  }

  return lines;
}

/**
 * Inline rich-markup text block (Manim CE `MarkupText` equivalent).
 * `opts.lineSpacing` specifies extra vertical pixel gap between lines (`>= 0`, throws `RangeError` if `< 0`).
 */
export class MarkupText extends Group {
  constructor(markupOrOpts, opts) {
    let markup = '';
    let safeOpts = {};
    if (typeof markupOrOpts === 'string') {
      markup = normalizeNfc(markupOrOpts);
      safeOpts = isPlainObject(opts) ? { ...opts } : {};
    } else if (isPlainObject(markupOrOpts)) {
      markup = normalizeNfc(markupOrOpts.markup ?? markupOrOpts.text ?? '');
      safeOpts = { ...markupOrOpts };
    } else if (markupOrOpts !== undefined && markupOrOpts !== null) {
      throw new TypeError(`MarkupText expects a markup string or options object, got ${typeof markupOrOpts}`);
    }

    const fontSize = assertPositiveNum(safeOpts.fontSize ?? 36, 'MarkupText.fontSize');
    const fontFamily = safeOpts.fontFamily ?? 'sans';
    const fontWeight = safeOpts.fontWeight ?? 400;
    const fontStyle = safeOpts.fontStyle ?? 'normal';
    const color = safeOpts.color ?? PALETTE.inkPure;
    const align = safeOpts.align ?? 'center';
    const lineSpacing = assertNonNegativeNum(safeOpts.lineSpacing ?? Math.round(fontSize * 0.35), 'MarkupText.lineSpacing');
    const maxWidth = safeOpts.maxWidth ?? null;

    const {
      markup: _m,
      text: _t,
      fontSize: _fs,
      fontFamily: _ff,
      fontWeight: _fw,
      fontStyle: _fst,
      color: _c,
      align: _al,
      lineSpacing: _ls,
      maxWidth: _mw,
      ...groupOpts
    } = safeOpts;

    super({ idPrefix: 'markup_text', ...groupOpts });

    this.markup = markup;
    this.fontSize = fontSize;
    this.fontFamily = fontFamily;
    this.fontWeight = fontWeight;
    this.fontStyle = fontStyle;
    this.color = color;
    this.align = align;
    this.lineSpacing = lineSpacing;
    this.maxWidth = maxWidth;

    const parsedLines = parseSafeMarkupToLines(markup, {
      fontWeight,
      fontStyle,
      color,
      fontFamily,
    });
    this.parsedSpans = parsedLines.flat();
    this.lineNodes = [];

    const nonEmptyLines = parsedLines.length > 0 ? parsedLines : [[]];
    const lineHeights = [];
    for (let i = 0; i < nonEmptyLines.length; i++) {
      const spans = nonEmptyLines[i];
      const plainText = spans.map((s) => s.text).join('');
      const lineNode = new TextNode({
        ...childIdOpts(this, `line_${i}`),
        text: plainText,
        spans: spans.length > 0 ? spans : [{ text: '' }],
        fontSize,
        fontFamily,
        fontWeight,
        fontStyle,
        color,
        align,
        maxWidth,
      });
      this.lineNodes.push(lineNode);
      const b = lineNode.getLocalBounds();
      lineHeights.push(Math.max(fontSize * 1.2, b.height || fontSize * 1.2));
    }

    const totalHeight = lineHeights.reduce((acc, h) => acc + h, 0)
      + Math.max(0, lineHeights.length - 1) * lineSpacing;
    let cursorY = -totalHeight * 0.5;
    for (let i = 0; i < this.lineNodes.length; i++) {
      const h = lineHeights[i];
      this.lineNodes[i].x = 0;
      this.lineNodes[i].y = normZero(cursorY + h * 0.5);
      this.add(this.lineNodes[i]);
      cursorY += h + lineSpacing;
    }
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const idOverride = safeOpts.id !== undefined && safeOpts.id !== null ? { id: String(safeOpts.id) } : {};
    const cloned = new MarkupText({
      ...baseNodeCopyProps(this),
      ...idOverride,
      markup: this.markup,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      fontWeight: this.fontWeight,
      fontStyle: this.fontStyle,
      color: this.color,
      align: this.align,
      lineSpacing: this.lineSpacing,
      maxWidth: this.maxWidth,
    });
    return this._finalizeCopy(cloned, { ...safeOpts, deep: false, preserveChildren: true });
  }
}

/**
 * Split a string containing inline `$latex$` segments into ordered `{ kind: 'text' | 'math', value }` runs.
 * Returns `null` if no non-empty `$...$` math segments are present (e.g. plain text, `"$$"`, or unmatched `"$"`).
 */
function parseInlineMathSegments(str) {
  if (typeof str !== 'string' || !str.includes('$')) return null;
  const segments = [];
  let i = 0;
  let textStart = 0;
  let foundMath = false;

  while (i < str.length) {
    if (str[i] === '$' && (i === 0 || str[i - 1] !== '\\')) {
      let close = i + 1;
      while (close < str.length) {
        if (str[close] === '$' && str[close - 1] !== '\\') break;
        close++;
      }
      if (close < str.length && str[close] === '$') {
        const inner = str.slice(i + 1, close);
        if (inner.trim().length > 0) {
          if (i > textStart) {
            segments.push({ kind: 'text', value: str.slice(textStart, i) });
          }
          segments.push({ kind: 'math', value: inner });
          foundMath = true;
          i = close + 1;
          textStart = i;
          continue;
        }
        // Empty `$$` or whitespace-only `$  $` — keep as plain text
        i = close + 1;
        continue;
      }
      // Unmatched `$` — keep remainder as plain text
      break;
    }
    i++;
  }

  if (!foundMath) return null;
  if (textStart < str.length) {
    segments.push({ kind: 'text', value: str.slice(textStart) });
  }
  return segments;
}

export class BulletedList extends Group {
  constructor(itemsOrOpts, opts) {
    let rawItems = [];
    let safeOpts = {};

    if (itemsOrOpts === undefined || itemsOrOpts === null) {
      rawItems = [];
      safeOpts = isPlainObject(opts) ? { ...opts } : {};
    } else if (Array.isArray(itemsOrOpts)) {
      rawItems = itemsOrOpts;
      safeOpts = isPlainObject(opts) ? { ...opts } : {};
    } else if (isPlainObject(itemsOrOpts)) {
      if (itemsOrOpts.items !== undefined && !Array.isArray(itemsOrOpts.items)) {
        throw new TypeError('BulletedList options "items" must be an array');
      }
      rawItems = itemsOrOpts.items ?? [];
      safeOpts = { ...itemsOrOpts };
    } else if (typeof itemsOrOpts === 'string') {
      // Variadic string form: new BulletedList('A', 'B', 'C')
      rawItems = [itemsOrOpts];
      for (let i = 1; i < arguments.length; i++) {
        const arg = arguments[i];
        if (i === arguments.length - 1 && isPlainObject(arg)) {
          safeOpts = { ...arg };
        } else {
          rawItems.push(arg);
        }
      }
    } else {
      throw new TypeError('BulletedList expects an array of items, strings, or { items } options');
    }

    const fontSize = assertPositiveNum(safeOpts.fontSize ?? 30, 'BulletedList.fontSize');
    const color = safeOpts.color ?? PALETTE.ink;
    const bullet = normalizeNfc(safeOpts.bullet ?? '•');
    const bulletColor = safeOpts.bulletColor ?? PALETTE.accentSlate;
    const buff = assertNonNegativeNum(safeOpts.buff ?? 18, 'BulletedList.buff');
    const fontFamily = safeOpts.fontFamily ?? 'sans';
    const math = Boolean(safeOpts.math ?? false);
    const maxWidth = safeOpts.maxWidth ?? null;

    const {
      items: _it,
      fontSize: _fs,
      color: _c,
      bullet: _b,
      bulletColor: _bc,
      buff: _bf,
      fontFamily: _ff,
      math: _ma,
      maxWidth: _mw,
      ...groupOpts
    } = safeOpts;

    super({ idPrefix: 'bulleted_list', ...groupOpts });

    this.fontSize = fontSize;
    this.color = color;
    this.bullet = bullet;
    this.bulletColor = bulletColor;
    this.buff = buff;
    this.fontFamily = fontFamily;
    this.math = math;
    this.maxWidth = maxWidth;
    this._rawItems = rawItems.map((it) => (typeof it === 'string' ? normalizeNfc(it) : it));
    this._itemNodes = [];

    const heights = [];
    for (let i = 0; i < rawItems.length; i++) {
      const entry = rawItems[i];
      let itemNode;
      if (entry instanceof Node) {
        itemNode = entry;
      } else if (isPlainObject(entry) && typeof entry.latex === 'string') {
        const row = new Group(childIdOpts(this, `item_${i}`));
        const bNode = new TextNode({
          ...childIdOpts(this, `bullet_${i}`),
          text: bullet,
          fontSize,
          fontFamily,
          color: bulletColor,
          align: 'left',
        });
        const mNode = new MathExpr({
          ...childIdOpts(this, `math_${i}`),
          latex: normalizeNfc(entry.latex),
          displayMode: false,
          fontSize,
          color: entry.color ?? color,
        });
        const bb = bNode.getLocalBounds();
        const mb = mNode.getLocalBounds();
        bNode.x = 0;
        bNode.y = 0;
        mNode.x = normZero(Math.max(28, fontSize * 0.9, (bb.x + bb.width) + Math.round(fontSize * 0.4)) + mb.width * 0.5);
        mNode.y = 0;
        row.add(bNode, mNode);
        itemNode = row;
      } else if (typeof entry === 'string') {
        const nfc = normalizeNfc(entry);
        const inlineSegs = math ? [{ kind: 'math', value: nfc }] : parseInlineMathSegments(nfc);
        if (inlineSegs) {
          const row = new Group(childIdOpts(this, `item_${i}`));
          const bNode = new TextNode({
            ...childIdOpts(this, `bullet_${i}`),
            text: bullet,
            fontSize,
            fontFamily,
            color: bulletColor,
            align: 'left',
          });
          const bb = bNode.getLocalBounds();
          bNode.x = 0;
          bNode.y = 0;
          row.add(bNode);

          const spaceW = Math.max(6, Math.round(fontSize * 0.28));
          const mathPad = Math.max(4, Math.round(fontSize * 0.16));
          let cursorX = Math.max(28, fontSize * 0.9, (bb.x + bb.width) + Math.round(fontSize * 0.4));
          let prevWasMath = false;

          for (let s = 0; s < inlineSegs.length; s++) {
            const seg = inlineSegs[s];
            if (seg.kind === 'math') {
              if (prevWasMath) cursorX += mathPad;
              const mNode = new MathExpr({
                ...childIdOpts(this, inlineSegs.length === 1 ? `math_${i}` : `math_${i}_${s}`),
                latex: seg.value,
                displayMode: false,
                fontSize,
                color,
              });
              const mb = mNode.getLocalBounds();
              mNode.x = normZero(cursorX + mb.width * 0.5);
              mNode.y = 0;
              row.add(mNode);
              cursorX += mb.width;
              prevWasMath = true;
            } else {
              if (/^\s+$/.test(seg.value)) {
                cursorX += spaceW;
                prevWasMath = false;
                continue;
              }
              const leadSpace = /^\s/.test(seg.value);
              const trailSpace = /\s$/.test(seg.value);
              const trimmed = seg.value.trim();
              if (leadSpace) {
                cursorX += spaceW;
              } else if (prevWasMath) {
                cursorX += mathPad;
              }
              const tNode = new TextNode({
                ...childIdOpts(this, `text_${i}_${s}`),
                text: trimmed,
                fontSize,
                fontFamily,
                color,
                align: 'left',
              });
              const tb = tNode.getLocalBounds();
              tNode.x = normZero(cursorX);
              tNode.y = 0;
              row.add(tNode);
              cursorX += tb.width + (trailSpace ? spaceW : mathPad);
              prevWasMath = false;
            }
          }
          itemNode = row;
        } else {
          itemNode = new TextNode({
            ...childIdOpts(this, `item_${i}`),
            text: `${bullet}  ${nfc}`,
            spans: [
              { text: `${bullet}  `, color: bulletColor, weight: 700 },
              { text: nfc, color },
            ],
            fontSize,
            fontFamily,
            color,
            align: 'left',
            maxWidth,
          });
        }
      } else {
        throw new TypeError(`BulletedList item[${i}] must be a string, { latex }, or Node`);
      }

      this._itemNodes.push(itemNode);
      const ib = itemNode.getLocalBounds();
      heights.push(Math.max(fontSize * 1.25, ib.height || fontSize * 1.25));
    }

    const totalHeight = heights.reduce((acc, h) => acc + h, 0)
      + Math.max(0, heights.length - 1) * buff;
    let cursorY = -totalHeight * 0.5;
    for (let i = 0; i < this._itemNodes.length; i++) {
      const item = this._itemNodes[i];
      const h = heights[i];
      item.x = 0;
      item.y = normZero(cursorY + h * 0.5);
      this.add(item);
      cursorY += h + buff;
    }
  }

  getItem(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this._itemNodes.length) {
      throw new RangeError(`BulletedList.getItem(${index}) out of bounds [0, ${this._itemNodes.length - 1}]`);
    }
    return this._itemNodes[index];
  }

  fadeAllBut(index, opacity = 0.25) {
    if (!Number.isInteger(index) || index < 0 || index >= this._itemNodes.length) {
      throw new RangeError(`BulletedList.fadeAllBut(${index}) out of bounds [0, ${this._itemNodes.length - 1}]`);
    }
    const dimOpacity = assertFiniteNum(opacity, 'BulletedList.fadeAllBut opacity');
    if (dimOpacity < 0 || dimOpacity > 1) {
      throw new RangeError(`BulletedList.fadeAllBut opacity must be in [0, 1], got ${opacity}`);
    }
    for (let i = 0; i < this._itemNodes.length; i++) {
      this._itemNodes[i].opacity = i === index ? 1 : dimOpacity;
    }
    return this;
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const idOverride = safeOpts.id !== undefined && safeOpts.id !== null ? { id: String(safeOpts.id) } : {};
    const itemCopyOpts = {
      deep: true,
      copyUpdaters: Boolean(safeOpts.copyUpdaters ?? false),
      cloneSignals: Boolean(safeOpts.cloneSignals ?? false),
    };
    const clonedItems = this._itemNodes.map((n) => n.copy(itemCopyOpts));
    const cloned = new BulletedList(clonedItems, {
      ...baseNodeCopyProps(this),
      ...idOverride,
      fontSize: this.fontSize,
      color: this.color,
      bullet: this.bullet,
      bulletColor: this.bulletColor,
      buff: this.buff,
      fontFamily: this.fontFamily,
      math: this.math,
      maxWidth: this.maxWidth,
    });
    return this._finalizeCopy(cloned, { ...safeOpts, deep: false, preserveChildren: true });
  }
}

export class Title extends Group {
  constructor(textOrOpts, opts) {
    let text = '';
    let safeOpts = {};
    if (typeof textOrOpts === 'string') {
      text = normalizeNfc(textOrOpts);
      safeOpts = isPlainObject(opts) ? { ...opts } : {};
    } else if (isPlainObject(textOrOpts)) {
      text = normalizeNfc(textOrOpts.text ?? '');
      safeOpts = { ...textOrOpts };
    } else if (textOrOpts !== undefined && textOrOpts !== null) {
      throw new TypeError(`Title expects a string or options object, got ${typeof textOrOpts}`);
    }

    const fontSize = assertPositiveNum(safeOpts.fontSize ?? 42, 'Title.fontSize');
    const fontWeight = safeOpts.fontWeight ?? 700;
    const fontFamily = safeOpts.fontFamily ?? 'sans';
    const color = safeOpts.color ?? PALETTE.inkPure;
    const includeUnderline = safeOpts.includeUnderline !== false;
    const underlineColor = safeOpts.underlineColor ?? '#52525B';
    const underlineWidth = assertPositiveNum(safeOpts.underlineWidth ?? 2, 'Title.underlineWidth');
    const underlineBuff = assertNonNegativeNum(safeOpts.underlineBuff ?? 14, 'Title.underlineBuff');
    const minUnderlineWidth = assertNonNegativeNum(safeOpts.minUnderlineWidth ?? 320, 'Title.minUnderlineWidth');

    const {
      text: _t,
      fontSize: _fs,
      fontWeight: _fw,
      fontFamily: _ff,
      color: _c,
      includeUnderline: _iu,
      underlineColor: _uc,
      underlineWidth: _uw,
      underlineBuff: _ub,
      minUnderlineWidth: _muw,
      ...groupOpts
    } = safeOpts;

    super({
      idPrefix: 'title',
      x: 0,
      y: -405,
      ...groupOpts,
    });

    this.text = text;
    this.fontSize = fontSize;
    this.fontWeight = fontWeight;
    this.fontFamily = fontFamily;
    this.color = color;
    this.includeUnderline = includeUnderline;
    this.underlineColor = underlineColor;
    this.underlineWidth = underlineWidth;
    this.underlineBuff = underlineBuff;
    this.minUnderlineWidth = minUnderlineWidth;

    this.textNode = new TextNode({
      ...childIdOpts(this, 'text'),
      text,
      fontSize,
      fontWeight,
      fontFamily,
      color,
      align: 'center',
      x: 0,
      y: 0,
    });
    this.add(this.textNode);

    this.underline = null;
    if (includeUnderline) {
      const tb = this.textNode.getLocalBounds();
      const halfLineW = Math.min(
        (LAYOUT.width - LAYOUT.safeX * 2) * 0.5,
        Math.max(minUnderlineWidth, (tb.width || 240) + 48) * 0.5,
      );
      const lineY = normZero((tb.y + tb.height) + underlineBuff);
      this.underline = VectorPath.line(-halfLineW, lineY, halfLineW, lineY, {
        ...childIdOpts(this, 'rule'),
        stroke: underlineColor,
        strokeWidth: underlineWidth,
      });
      this.add(this.underline);
    }
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const idOverride = safeOpts.id !== undefined && safeOpts.id !== null ? { id: String(safeOpts.id) } : {};
    const cloned = new Title({
      ...baseNodeCopyProps(this),
      ...idOverride,
      text: this.text,
      fontSize: this.fontSize,
      fontWeight: this.fontWeight,
      fontFamily: this.fontFamily,
      color: this.color,
      includeUnderline: this.includeUnderline,
      underlineColor: this.underlineColor,
      underlineWidth: this.underlineWidth,
      underlineBuff: this.underlineBuff,
      minUnderlineWidth: this.minUnderlineWidth,
    });
    return this._finalizeCopy(cloned, { ...safeOpts, deep: false, preserveChildren: true });
  }
}

/**
 * Multi-line aligned text block (Manim CE `Paragraph` equivalent).
 * `opts.lineSpacing` specifies extra vertical pixel gap between lines (`>= 0`, throws `RangeError` if `< 0`).
 */
export class Paragraph extends Group {
  constructor(linesOrOpts, opts) {
    let lines = [];
    let safeOpts = {};
    if (linesOrOpts === undefined || linesOrOpts === null) {
      lines = [];
      safeOpts = isPlainObject(opts) ? { ...opts } : {};
    } else if (Array.isArray(linesOrOpts)) {
      lines = linesOrOpts.map((l, i) => {
        if (typeof l !== 'string') {
          throw new TypeError(`Paragraph line[${i}] must be a string, got ${typeof l}`);
        }
        return normalizeNfc(l);
      });
      safeOpts = isPlainObject(opts) ? { ...opts } : {};
    } else if (typeof linesOrOpts === 'string') {
      lines = normalizeNfc(linesOrOpts).split('\n');
      safeOpts = isPlainObject(opts) ? { ...opts } : {};
    } else if (isPlainObject(linesOrOpts)) {
      safeOpts = { ...linesOrOpts };
      if (safeOpts.lines !== undefined) {
        if (!Array.isArray(safeOpts.lines)) {
          throw new TypeError('Paragraph options "lines" must be an array of strings');
        }
        lines = safeOpts.lines.map((l, i) => {
          if (typeof l !== 'string') {
            throw new TypeError(`Paragraph lines[${i}] must be a string, got ${typeof l}`);
          }
          return normalizeNfc(l);
        });
      } else if (safeOpts.text !== undefined) {
        if (typeof safeOpts.text !== 'string') {
          throw new TypeError('Paragraph options "text" must be a string');
        }
        lines = normalizeNfc(safeOpts.text).split('\n');
      } else {
        lines = [];
      }
    } else {
      throw new TypeError('Paragraph expects a string, array of strings, or options object');
    }

    const fontSize = assertPositiveNum(safeOpts.fontSize ?? 28, 'Paragraph.fontSize');
    const fontFamily = safeOpts.fontFamily ?? 'sans';
    const fontWeight = safeOpts.fontWeight ?? 400;
    const color = safeOpts.color ?? PALETTE.ink;
    const alignment = safeOpts.alignment ?? safeOpts.align ?? 'left';
    if (alignment !== 'left' && alignment !== 'center' && alignment !== 'right') {
      throw new RangeError(`Paragraph.alignment must be 'left', 'center', or 'right', got "${alignment}"`);
    }
    const lineSpacing = assertNonNegativeNum(safeOpts.lineSpacing ?? 12, 'Paragraph.lineSpacing');
    const maxWidth = safeOpts.maxWidth ?? null;

    const {
      lines: _l,
      text: _t,
      fontSize: _fs,
      fontFamily: _ff,
      fontWeight: _fw,
      color: _c,
      alignment: _al,
      align: _a2,
      lineSpacing: _ls,
      maxWidth: _mw,
      ...groupOpts
    } = safeOpts;

    super({ idPrefix: 'paragraph', ...groupOpts });

    this.lines = [...lines];
    this.fontSize = fontSize;
    this.fontFamily = fontFamily;
    this.fontWeight = fontWeight;
    this.color = color;
    this.alignment = alignment;
    this.lineSpacing = lineSpacing;
    this.maxWidth = maxWidth;
    this.lineNodes = [];

    const heights = [];
    for (let i = 0; i < lines.length; i++) {
      const node = new TextNode({
        ...childIdOpts(this, `line_${i}`),
        text: lines[i],
        fontSize,
        fontFamily,
        fontWeight,
        color,
        align: alignment,
        maxWidth,
      });
      this.lineNodes.push(node);
      const b = node.getLocalBounds();
      heights.push(Math.max(fontSize * 1.25, b.height || fontSize * 1.25));
    }

    const totalHeight = heights.reduce((acc, h) => acc + h, 0)
      + Math.max(0, heights.length - 1) * lineSpacing;
    let cursorY = -totalHeight * 0.5;
    for (let i = 0; i < this.lineNodes.length; i++) {
      const h = heights[i];
      this.lineNodes[i].x = 0;
      this.lineNodes[i].y = normZero(cursorY + h * 0.5);
      this.add(this.lineNodes[i]);
      cursorY += h + lineSpacing;
    }
  }

  getLine(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.lineNodes.length) {
      throw new RangeError(`Paragraph.getLine(${index}) out of bounds [0, ${this.lineNodes.length - 1}]`);
    }
    return this.lineNodes[index];
  }

  copy(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const idOverride = safeOpts.id !== undefined && safeOpts.id !== null ? { id: String(safeOpts.id) } : {};
    const cloned = new Paragraph({
      ...baseNodeCopyProps(this),
      ...idOverride,
      lines: [...this.lines],
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      fontWeight: this.fontWeight,
      color: this.color,
      alignment: this.alignment,
      lineSpacing: this.lineSpacing,
      maxWidth: this.maxWidth,
    });
    return this._finalizeCopy(cloned, { ...safeOpts, deep: false, preserveChildren: true });
  }
}

// ============================================================================
// Manim CE `rateFuncs` Namespace Object (camelCase + snake_case)
// ============================================================================

function slowInto(t) {
  const x = clamp(assertFiniteNum(t, 'rateFuncs.slowInto t'), 0, 1);
  return Math.sqrt(1 - (1 - x) * (1 - x));
}

function exponentialDecay(t, halfLife = 0.1) {
  const x = clamp(assertFiniteNum(t, 'rateFuncs.exponentialDecay t'), 0, 1);
  const hl = assertPositiveNum(halfLife, 'rateFuncs.exponentialDecay halfLife');
  if (x <= 0) return 0;
  return 1 - Math.pow(2, -x / hl);
}

export const rateFuncs = Object.freeze({
  linear: EASINGS.linear,
  smooth: EASINGS.smooth,
  rushInto,
  rush_into: rushInto,
  rushFrom,
  rush_from: rushFrom,
  slowInto,
  slow_into: slowInto,
  doubleSmooth,
  double_smooth: doubleSmooth,
  thereAndBack,
  there_and_back: thereAndBack,
  thereAndBackWithPause,
  there_and_back_with_pause: thereAndBackWithPause,
  runningStart,
  running_start: runningStart,
  wiggle: wiggleRate,
  lingering,
  exponentialDecay,
  exponential_decay: exponentialDecay,
  notQuiteThere,
  not_quite_there: notQuiteThere,
  squishRateFunc,
  squish_rate_func: squishRateFunc,
});

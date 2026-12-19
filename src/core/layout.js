/**
 * Pure-JS Declarative Layout Engine
 * - Manim-style spatial combinators: nextTo, alignTo, arrange, arrangeInGrid, fitIntoSafeArea, fitText
 * - Flexbox-style layout containers: Stack, FlexRow, FlexCol with bottom-up relayout(stage)
 * - 100% browser-safe ESM, deterministic, zero non-deterministic globals
 */

import { Node, Group, mulMatrix, invertMatrix, transformPoint } from './node.js';
import { LAYOUT } from './palette.js';

const STACK_DIRECTIONS = new Set(['row', 'column']);
const STACK_ALIGNS = new Set(['center', 'start', 'end', 'stretch']);
const STACK_JUSTIFIES = new Set(['center', 'start', 'end', 'space-between']);

function normZero(v) {
  return Object.is(v, -0) ? 0 : v;
}

function assertNode(val, fnName, argName = 'node') {
  if (!(val instanceof Node)) {
    throw new TypeError(`${fnName} expects a Node instance for "${argName}", got ${val === null ? 'null' : typeof val}`);
  }
}

function assertFiniteNumber(val, fnName, argName) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${fnName} "${argName}" must be a finite number, got ${val}`);
  }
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

export function getNodeLayoutBounds(node, opts = {}) {
  assertNode(node, 'getNodeLayoutBounds', 'node');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  if (safeOpts.analytical === true && typeof node.getAnalyticalBounds === 'function') {
    return node.getAnalyticalBounds();
  }
  return node.getLocalBounds();
}

function getLinearMatrixAtOrigin(node) {
  const cos = Math.cos(node.rotation);
  const sin = Math.sin(node.rotation);
  return [
    node.scaleX * cos,
    node.scaleX * sin,
    -node.scaleY * sin,
    node.scaleY * cos,
    0,
    0,
  ];
}

/**
 * Position `node` adjacent to `target` along `direction` (string or 2D vector `[dx, dy]` / `{ x, y }`).
 */
export function nextTo(node, target, direction = 'right', opts = {}) {
  assertNode(node, 'nextTo', 'node');
  return node.nextTo(target, direction, opts);
}

/**
 * Align `node`'s bounding edge/corner/center to `target`'s matching anchor
 * (string or 2D vector `[dx, dy]` / `{ x, y }`).
 */
export function alignTo(node, target, edge = 'left', opts = {}) {
  assertNode(node, 'alignTo', 'node');
  return node.alignTo(target, edge, opts);
}

/**
 * Arrange `nodes` linearly along `direction` (string or 2D vector) with spacing `buff` and optional origin centering.
 */
export function arrange(nodes, opts = {}) {
  return Group._arrangeNodes(nodes, opts);
}

/**
 * Arrange `nodes` into a deterministic 2D grid with per-column widths, per-row heights,
 * optional `colAlignments`, `rowAlignments`, and `flowOrder` ('row' | 'col').
 */
export function arrangeInGrid(nodes, opts = {}) {
  return Group._arrangeNodesInGrid(nodes, opts);
}

/**
 * Uniformly scale (never enlarge) and clamp `node` into the stage safe area
 * `[safeX + padding, width - safeX - padding] x [safeY + padding, maxBottom - padding]`.
 */
export function fitIntoSafeArea(node, opts = {}) {
  assertNode(node, 'fitIntoSafeArea', 'node');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const width = safeOpts.width ?? LAYOUT.width;
  const height = safeOpts.height ?? LAYOUT.height;
  const safeX = safeOpts.safeX ?? LAYOUT.safeX;
  const safeY = safeOpts.safeY ?? LAYOUT.safeY;
  const rulerHeight = safeOpts.rulerHeight ?? LAYOUT.rulerHeight;
  const hasTimelineRuler = safeOpts.hasTimelineRuler ?? true;
  const padding = safeOpts.padding ?? 0;
  const camera = safeOpts.camera ?? null;
  const center = safeOpts.center ?? false;

  assertFiniteNumber(width, 'fitIntoSafeArea', 'width');
  assertFiniteNumber(height, 'fitIntoSafeArea', 'height');
  assertFiniteNumber(safeX, 'fitIntoSafeArea', 'safeX');
  assertFiniteNumber(safeY, 'fitIntoSafeArea', 'safeY');
  assertFiniteNumber(rulerHeight, 'fitIntoSafeArea', 'rulerHeight');
  assertFiniteNumber(padding, 'fitIntoSafeArea', 'padding');
  if (width <= 0 || height <= 0) {
    throw new RangeError(`fitIntoSafeArea dimensions must be > 0, got ${width}x${height}`);
  }
  if (safeX < 0 || safeY < 0 || rulerHeight < 0 || padding < 0) {
    throw new RangeError('fitIntoSafeArea margins and padding must be >= 0');
  }

  const bottomReserve = hasTimelineRuler ? Math.max(safeY, rulerHeight) : safeY;
  const minX = safeX + padding;
  const maxX = width - safeX - padding;
  const minY = safeY + padding;
  const maxY = height - bottomReserve - padding;
  const availW = maxX - minX;
  const availH = maxY - minY;
  if (availW <= 0 || availH <= 0) {
    throw new RangeError(`fitIntoSafeArea available safe area must be positive, got ${availW}x${availH}`);
  }

  let sb = node.getScreenBounds(camera, width, height, 0);
  if (sb.width > availW || sb.height > availH) {
    const sx = sb.width > 0 ? availW / sb.width : 1;
    const sy = sb.height > 0 ? availH / sb.height : 1;
    const factor = Math.min(1, sx, sy);
    node.scaleX *= factor;
    node.scaleY *= factor;
    sb = node.getScreenBounds(camera, width, height, 0);
  }

  let screenDx = 0;
  let screenDy = 0;
  if (center) {
    screenDx = (minX + maxX) * 0.5 - (sb.x + sb.width * 0.5);
    screenDy = (minY + maxY) * 0.5 - (sb.y + sb.height * 0.5);
  } else {
    if (sb.width >= availW - 1e-6) {
      screenDx = (minX + maxX) * 0.5 - (sb.x + sb.width * 0.5);
    } else if (sb.x < minX) {
      screenDx = minX - sb.x;
    } else if (sb.x + sb.width > maxX) {
      screenDx = maxX - (sb.x + sb.width);
    }

    if (sb.height >= availH - 1e-6) {
      screenDy = (minY + maxY) * 0.5 - (sb.y + sb.height * 0.5);
    } else if (sb.y < minY) {
      screenDy = minY - sb.y;
    } else if (sb.y + sb.height > maxY) {
      screenDy = maxY - (sb.y + sb.height);
    }
  }

  if (Math.abs(screenDx) > 1e-9 || Math.abs(screenDy) > 1e-9) {
    const parallax = node.getEffectiveParallax();
    const camMat = camera
      ? camera.getTransformMatrix(width, height, 0, parallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const parentWorld = node.parent ? node.parent.getWorldMatrix() : [1, 0, 0, 1, 0, 0];
    const parentToScreen = mulMatrix(camMat, parentWorld);
    const inv = invertMatrix([parentToScreen[0], parentToScreen[1], parentToScreen[2], parentToScreen[3], 0, 0]);
    if (inv) {
      node.x += inv[0] * screenDx + inv[2] * screenDy;
      node.y += inv[1] * screenDx + inv[3] * screenDy;
    } else {
      node.x += screenDx;
      node.y += screenDy;
    }
  }

  return node;
}

function measureNodeFontBounds(textNode, fontSize, opts = {}) {
  textNode.fontSize = fontSize;
  if (textNode._domElement?.style && typeof document !== 'undefined') {
    textNode._domElement.style.fontSize = `${fontSize}px`;
  }
  if (typeof textNode.invalidateBounds === 'function') {
    textNode.invalidateBounds();
  }
  return getNodeLayoutBounds(textNode, opts);
}

/**
 * Deterministic 12-iteration binary search adjusting `textNode.fontSize`
 * so `textNode.getLocalBounds()` fits inside `(maxWidth, maxHeight)`.
 */
export function fitText(textNode, opts = {}) {
  assertNode(textNode, 'fitText', 'textNode');
  if (typeof textNode.fontSize !== 'number' || !Number.isFinite(textNode.fontSize)) {
    throw new TypeError('fitText requires a text/math node with a finite numeric "fontSize" property');
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const maxWidth = safeOpts.maxWidth;
  const maxHeight = safeOpts.maxHeight === undefined ? Infinity : safeOpts.maxHeight;
  const minFontSize = safeOpts.minFontSize ?? 14;
  const maxFontSize = safeOpts.maxFontSize ?? null;

  assertFiniteNumber(maxWidth, 'fitText', 'maxWidth');
  if (maxWidth <= 0) {
    throw new RangeError(`fitText maxWidth must be > 0, got ${maxWidth}`);
  }
  if (typeof maxHeight !== 'number' || Number.isNaN(maxHeight) || maxHeight <= 0) {
    throw new RangeError(`fitText maxHeight must be > 0 (or Infinity), got ${maxHeight}`);
  }
  assertFiniteNumber(minFontSize, 'fitText', 'minFontSize');
  if (minFontSize <= 0) {
    throw new RangeError(`fitText minFontSize must be > 0, got ${minFontSize}`);
  }
  if (maxFontSize !== null) {
    assertFiniteNumber(maxFontSize, 'fitText', 'maxFontSize');
    if (maxFontSize <= 0) {
      throw new RangeError(`fitText maxFontSize must be > 0, got ${maxFontSize}`);
    }
    if (maxFontSize < minFontSize) {
      throw new RangeError(`fitText maxFontSize (${maxFontSize}) must be >= minFontSize (${minFontSize})`);
    }
  }

  const hiInit = Math.max(minFontSize, maxFontSize ?? textNode.fontSize);
  let lo = minFontSize;
  let hi = hiInit;

  const fits = (b) => b.width <= maxWidth + 1e-6 && b.height <= maxHeight + 1e-6;

  const bHi = measureNodeFontBounds(textNode, hi, safeOpts);
  if (fits(bHi)) {
    return textNode;
  }

  const bLo = measureNodeFontBounds(textNode, lo, safeOpts);
  if (!fits(bLo)) {
    measureNodeFontBounds(textNode, lo, safeOpts);
    return textNode;
  }

  let best = lo;
  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) * 0.5;
    const b = measureNodeFontBounds(textNode, mid, safeOpts);
    if (fits(b)) {
      best = mid;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  measureNodeFontBounds(textNode, best, safeOpts);
  return textNode;
}

function normalizeStackPadding(padding = 0) {
  if (typeof padding === 'number') {
    if (!Number.isFinite(padding) || padding < 0) {
      throw new RangeError(`Stack padding must be a finite number >= 0, got ${padding}`);
    }
    return { top: padding, right: padding, bottom: padding, left: padding };
  }
  if (!padding || typeof padding !== 'object') {
    throw new TypeError(`Stack padding must be a number or object, got ${padding === null ? 'null' : typeof padding}`);
  }
  const top = padding.top ?? padding.y ?? 0;
  const bottom = padding.bottom ?? padding.y ?? 0;
  const left = padding.left ?? padding.x ?? 0;
  const right = padding.right ?? padding.x ?? 0;
  for (const [k, v] of [['top', top], ['right', right], ['bottom', bottom], ['left', left]]) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new RangeError(`Stack padding.${k} must be a finite number >= 0, got ${v}`);
    }
  }
  return { top, right, bottom, left };
}

/**
 * Flexbox-style declarative layout container extending Group.
 */
export class Stack extends Group {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'stack', ...safeOpts });

    const direction = safeOpts.direction ?? 'column';
    if (!STACK_DIRECTIONS.has(direction)) {
      throw new RangeError(`Stack direction must be 'row' or 'column', got "${direction}"`);
    }
    this.direction = direction;

    const gap = safeOpts.gap ?? 24;
    if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) {
      throw new RangeError(`Stack gap must be a finite number >= 0, got ${gap}`);
    }
    this.gap = gap;

    this._padding = normalizeStackPadding(safeOpts.padding ?? 0);
    this.padding = safeOpts.padding ?? 0;

    const align = safeOpts.align ?? 'center';
    if (!STACK_ALIGNS.has(align)) {
      throw new RangeError(`Stack align must be 'center', 'start', 'end', or 'stretch', got "${align}"`);
    }
    this.align = align;

    const justify = safeOpts.justify ?? 'center';
    if (!STACK_JUSTIFIES.has(justify)) {
      throw new RangeError(`Stack justify must be 'center', 'start', 'end', or 'space-between', got "${justify}"`);
    }
    this.justify = justify;

    const width = safeOpts.width ?? null;
    if (width !== null && (typeof width !== 'number' || !Number.isFinite(width) || width < 0)) {
      throw new RangeError(`Stack width must be null or a finite number >= 0, got ${width}`);
    }
    this.width = width;

    const height = safeOpts.height ?? null;
    if (height !== null && (typeof height !== 'number' || !Number.isFinite(height) || height < 0)) {
      throw new RangeError(`Stack height must be null or a finite number >= 0, got ${height}`);
    }
    this.height = height;

    this._layoutBounds = null;
    this._stretchBaselines = new WeakMap();
    this.relayout(this._stage);
  }

  _restoreStretchBaseline(child) {
    if (child && this._stretchBaselines && this._stretchBaselines.has(child)) {
      const rec = this._stretchBaselines.get(child);
      if (rec.axis === 'y' && Math.abs(child.scaleY - rec.appliedScale) < 1e-12) {
        child.scaleY = rec.origScale;
      } else if (rec.axis === 'x' && Math.abs(child.scaleX - rec.appliedScale) < 1e-12) {
        child.scaleX = rec.origScale;
      }
      this._stretchBaselines.delete(child);
    }
  }

  add(...nodes) {
    super.add(...nodes);
    this.relayout(this._stage);
    return this;
  }

  addToBack(...nodes) {
    super.addToBack(...nodes);
    this.relayout(this._stage);
    return this;
  }

  _removeChildInternal(child, opts = {}) {
    this._restoreStretchBaseline(child);
    const removed = super._removeChildInternal(child, opts);
    if (removed && opts?.relayout !== false) {
      this.relayout(this._stage);
    }
    return removed;
  }

  remove(...nodes) {
    for (const child of nodes) {
      if (!child) continue;
      this._removeChildInternal(child, { detachStage: true, relayout: false });
    }
    this.relayout(this._stage);
    return this;
  }

  clear() {
    for (const child of this.children) {
      this._restoreStretchBaseline(child);
    }
    super.clear();
    this.relayout(this._stage);
    return this;
  }

  relayout(stage = this._stage) {
    const pad = normalizeStackPadding(this.padding ?? 0);
    this._padding = pad;
    const isRow = this.direction === 'row';

    const visibleChildren = [];
    for (const child of this.children) {
      if (!child) continue;
      if (this._stretchBaselines && this._stretchBaselines.has(child)) {
        const rec = this._stretchBaselines.get(child);
        if (rec.axis === 'y' && Math.abs(child.scaleY - rec.appliedScale) < 1e-12) {
          child.scaleY = rec.origScale;
        } else if (rec.axis === 'x' && Math.abs(child.scaleX - rec.appliedScale) < 1e-12) {
          child.scaleX = rec.origScale;
        }
        this._stretchBaselines.delete(child);
      }
      if (child.visible === false) continue;
      if (typeof child.relayout === 'function') {
        child.relayout(stage);
      }
      visibleChildren.push(child);
    }

    const measureItem = (child) => {
      const lb = typeof child.getLocalBounds === 'function'
        ? child.getLocalBounds()
        : { x: 0, y: 0, width: 0, height: 0 };
      const b = transformRectBounds(lb, getLinearMatrixAtOrigin(child));
      return {
        child,
        lb,
        minX: b.x,
        minY: b.y,
        w: b.width,
        h: b.height,
      };
    };

    let items = visibleChildren.map(measureItem);

    // Handle 'stretch' along cross-axis deterministically from unstretched local bounds
    if (this.align === 'stretch' && items.length > 0) {
      const naturalCross = items.reduce((m, it) => Math.max(m, isRow ? it.h : it.w), 0);
      const fixedCross = isRow
        ? (this.height != null ? Math.max(0, this.height - pad.top - pad.bottom) : null)
        : (this.width != null ? Math.max(0, this.width - pad.left - pad.right) : null);
      const targetCross = fixedCross ?? naturalCross;

      if (targetCross > 0) {
        let stretchedAny = false;
        for (const it of items) {
          if (Math.abs(it.child.rotation) > 1e-9) continue;
          if (isRow && it.lb.height > 0) {
            const origScale = it.child.scaleY;
            const appliedScale = targetCross / it.lb.height;
            this._stretchBaselines.set(it.child, { axis: 'y', origScale, appliedScale });
            it.child.scaleY = appliedScale;
            stretchedAny = true;
          } else if (!isRow && it.lb.width > 0) {
            const origScale = it.child.scaleX;
            const appliedScale = targetCross / it.lb.width;
            this._stretchBaselines.set(it.child, { axis: 'x', origScale, appliedScale });
            it.child.scaleX = appliedScale;
            stretchedAny = true;
          }
        }
        if (stretchedAny) {
          items = visibleChildren.map(measureItem);
        }
      }
    }

    const contentMain = items.reduce((sum, it) => sum + (isRow ? it.w : it.h), 0);
    const totalGap = items.length > 1 ? this.gap * (items.length - 1) : 0;
    const contentCross = items.reduce((m, it) => Math.max(m, isRow ? it.h : it.w), 0);

    const naturalW = isRow
      ? pad.left + contentMain + totalGap + pad.right
      : pad.left + contentCross + pad.right;
    const naturalH = isRow
      ? pad.top + contentCross + pad.bottom
      : pad.top + contentMain + totalGap + pad.bottom;

    const boxW = this.width != null ? Math.max(0, this.width) : naturalW;
    const boxH = this.height != null ? Math.max(0, this.height) : naturalH;

    const innerW = Math.max(0, boxW - pad.left - pad.right);
    const innerH = Math.max(0, boxH - pad.top - pad.bottom);
    const innerMain = isRow ? innerW : innerH;
    const innerCross = isRow ? innerH : innerW;

    const boxLeft = -boxW * 0.5;
    const boxTop = -boxH * 0.5;
    const innerLeft = boxLeft + pad.left;
    const innerTop = boxTop + pad.top;

    let cursor = 0;
    let stepGap = this.gap;
    if (this.justify === 'end') {
      cursor = innerMain - (contentMain + totalGap);
    } else if (this.justify === 'center') {
      cursor = (innerMain - (contentMain + totalGap)) * 0.5;
    } else if (this.justify === 'space-between') {
      cursor = 0;
      stepGap = items.length > 1 ? (innerMain - contentMain) / (items.length - 1) : 0;
    }

    for (const it of items) {
      const mainSize = isRow ? it.w : it.h;
      const crossSize = isRow ? it.h : it.w;

      let crossOffset;
      if (this.align === 'start') {
        crossOffset = 0;
      } else if (this.align === 'end') {
        crossOffset = innerCross - crossSize;
      } else {
        crossOffset = (innerCross - crossSize) * 0.5;
      }

      const targetLeft = isRow ? innerLeft + cursor : innerLeft + crossOffset;
      const targetTop = isRow ? innerTop + crossOffset : innerTop + cursor;

      it.child.x = normZero(targetLeft - it.minX);
      it.child.y = normZero(targetTop - it.minY);

      cursor += mainSize + stepGap;
    }

    this._layoutBounds = {
      x: normZero(boxLeft),
      y: normZero(boxTop),
      width: normZero(boxW),
      height: normZero(boxH),
    };
    return this;
  }

  getLocalBounds() {
    if (!this._layoutBounds) {
      this.relayout(this._stage);
    }
    return {
      x: this._layoutBounds.x,
      y: this._layoutBounds.y,
      width: this._layoutBounds.width,
      height: this._layoutBounds.height,
    };
  }

  copy(opts = {}) {
    const cloned = super.copy(opts);
    if (this._stretchBaselines && cloned.children.length === this.children.length) {
      for (let i = 0; i < this.children.length; i++) {
        const origChild = this.children[i];
        const clonedChild = cloned.children[i];
        if (!origChild || !clonedChild) continue;
        if (this._stretchBaselines.has(origChild)) {
          const rec = this._stretchBaselines.get(origChild);
          if (rec.axis === 'y') {
            clonedChild.scaleY = rec.origScale;
          } else if (rec.axis === 'x') {
            clonedChild.scaleX = rec.origScale;
          }
        }
      }
    }
    cloned._stretchBaselines = new WeakMap();
    cloned.relayout(cloned._stage);
    return cloned;
  }
}

export class FlexRow extends Stack {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'flex_row', direction: 'row', ...safeOpts });
  }
}

export class FlexCol extends Stack {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'flex_col', direction: 'column', ...safeOpts });
  }
}

// --- Manim Spatial Ergonomics (W8-M1 + W9-M1 Vector Directions & Reflection) ---

/**
 * Position `node` flush against a stage edge (string or 2D vector `[dx, dy]` / `{ x, y }`),
 * respecting safe margins and TimelineRuler clearance by default.
 */
export function toEdge(node, edge = 'top', opts = {}) {
  assertNode(node, 'toEdge', 'node');
  return node.toEdge(edge, opts);
}

/**
 * Position `node` into a stage corner (string or 2D vector `[-1, -1]`, `[1, -1]`, `[-1, 1]`, `[1, 1]`).
 */
export function toCorner(node, corner = 'topLeft', opts = {}) {
  assertNode(node, 'toCorner', 'node');
  return node.toCorner(corner, opts);
}

/**
 * Move `node` so its center (or `opts.alignedEdge`) coincides with `target` (Node, `{ x, y }`, or `[x, y]`).
 */
export function moveTo(node, target, opts = {}) {
  assertNode(node, 'moveTo', 'node');
  return node.moveTo(target, opts);
}

/**
 * Translate `node` by `(dx, dy)` (also accepts `{ x, y }` or `[dx, dy]`).
 */
export function shift(node, dxOrVec = 0, dyArg = 0) {
  assertNode(node, 'shift', 'node');
  return node.shift(dxOrVec, dyArg);
}

/**
 * Scale `node` by `factor` (scalar or `{ x, y }` / `[fx, fy]`) around `point` (`{ x, y }`, `[x, y]`, or `Node`).
 * When `point` is a `Node` in a different parent, its world position is converted into `node.parent`'s local space.
 * Note: non-uniform `{ x, y }` scaling on a rotated node applies `fx`/`fy` along the node's own local axes
 * (without introducing affine shear) while scaling the node's center offset from `point` along parent axes.
 */
export function scaleAboutPoint(node, factor, point = { x: 0, y: 0 }) {
  assertNode(node, 'scaleAboutPoint', 'node');
  return node.scaleAboutPoint(factor, point);
}

/**
 * Rotate `node` by `angleRad` radians around `point` (`{ x, y }`, `[x, y]`, or `Node`).
 */
export function rotateAboutPoint(node, angleRad, point = { x: 0, y: 0 }) {
  assertNode(node, 'rotateAboutPoint', 'node');
  return node.rotateAboutPoint(angleRad, point);
}

/**
 * Reflect `node` across axis `'x' | 'y'`, a line through `(pointOrLineA, maybeB)`, or a center point `pointOrLineA`.
 */
export function reflectNode(node, pointOrLineA = { x: 0, y: 0 }, maybeB = undefined) {
  assertNode(node, 'reflectNode', 'node');
  return node.reflect(pointOrLineA, maybeB);
}

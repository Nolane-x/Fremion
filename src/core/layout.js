/**
 * Pure-JS Declarative Layout Engine
 * - Manim-style spatial combinators: nextTo, alignTo, arrange, arrangeInGrid, fitIntoSafeArea, fitText
 * - Flexbox-style layout containers: Stack, FlexRow, FlexCol with bottom-up relayout(stage)
 * - 100% browser-safe ESM, deterministic, zero non-deterministic globals
 */

import { Node, Group, mulMatrix, invertMatrix, transformPoint } from './node.js';
import { LAYOUT } from './palette.js';

const DIRECTIONS = new Set(['left', 'right', 'up', 'down']);
const EDGES = new Set(['left', 'right', 'top', 'bottom', 'centerX', 'centerY']);
const HORIZ_ALIGNS = new Set(['center', 'top', 'bottom', 'start', 'end']);
const VERT_ALIGNS = new Set(['center', 'left', 'right', 'start', 'end']);
const GRID_ALIGNS_X = new Set(['left', 'center', 'right', 'start', 'end']);
const GRID_ALIGNS_Y = new Set(['top', 'center', 'bottom', 'start', 'end']);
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

function getBoundsInParent(node, opts = {}) {
  return transformRectBounds(getNodeLayoutBounds(node, opts), node.getLocalMatrix());
}

function getBoundsInWorld(node, opts = {}) {
  if (opts?.analytical === true && typeof node.getAnalyticalBounds === 'function') {
    return transformRectBounds(node.getAnalyticalBounds(), node.getWorldMatrix());
  }
  return node.getWorldBounds();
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

/**
 * Position `node` adjacent to `target` along `direction` ('left' | 'right' | 'up' | 'down').
 */
export function nextTo(node, target, direction = 'right', opts = {}) {
  assertNode(node, 'nextTo', 'node');
  assertNode(target, 'nextTo', 'target');
  if (!DIRECTIONS.has(direction)) {
    throw new RangeError(`nextTo direction must be 'left', 'right', 'up', or 'down', got "${direction}"`);
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const buff = safeOpts.buff ?? 24;
  const align = safeOpts.align ?? 'center';
  assertFiniteNumber(buff, 'nextTo', 'buff');

  const isHorizontal = direction === 'left' || direction === 'right';
  if (isHorizontal && !HORIZ_ALIGNS.has(align)) {
    throw new RangeError(`nextTo align for "${direction}" must be 'center', 'top', 'bottom', 'start', or 'end', got "${align}"`);
  }
  if (!isHorizontal && !VERT_ALIGNS.has(align)) {
    throw new RangeError(`nextTo align for "${direction}" must be 'center', 'left', 'right', 'start', or 'end', got "${align}"`);
  }

  const sameParent = node.parent === target.parent;
  const nb = sameParent ? getBoundsInParent(node, safeOpts) : getBoundsInWorld(node, safeOpts);
  const tb = sameParent ? getBoundsInParent(target, safeOpts) : getBoundsInWorld(target, safeOpts);

  let dx = 0;
  let dy = 0;

  if (direction === 'right') {
    dx = (tb.x + tb.width + buff) - nb.x;
  } else if (direction === 'left') {
    dx = (tb.x - buff) - (nb.x + nb.width);
  } else if (direction === 'down') {
    dy = (tb.y + tb.height + buff) - nb.y;
  } else {
    dy = (tb.y - buff) - (nb.y + nb.height);
  }

  if (isHorizontal) {
    if (align === 'top' || align === 'start') {
      dy = tb.y - nb.y;
    } else if (align === 'bottom' || align === 'end') {
      dy = (tb.y + tb.height) - (nb.y + nb.height);
    } else {
      dy = (tb.y + tb.height * 0.5) - (nb.y + nb.height * 0.5);
    }
  } else {
    if (align === 'left' || align === 'start') {
      dx = tb.x - nb.x;
    } else if (align === 'right' || align === 'end') {
      dx = (tb.x + tb.width) - (nb.x + nb.width);
    } else {
      dx = (tb.x + tb.width * 0.5) - (nb.x + nb.width * 0.5);
    }
  }

  applyDeltaToNode(node, dx, dy, sameParent ? 'parent' : 'world');
  return node;
}

/**
 * Align `node`'s bounding edge/center to `target`'s edge/center
 * ('left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY').
 */
export function alignTo(node, target, edge = 'left', opts = {}) {
  assertNode(node, 'alignTo', 'node');
  assertNode(target, 'alignTo', 'target');
  if (!EDGES.has(edge)) {
    throw new RangeError(`alignTo edge must be 'left', 'right', 'top', 'bottom', 'centerX', or 'centerY', got "${edge}"`);
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const sameParent = node.parent === target.parent;
  const nb = sameParent ? getBoundsInParent(node, safeOpts) : getBoundsInWorld(node, safeOpts);
  const tb = sameParent ? getBoundsInParent(target, safeOpts) : getBoundsInWorld(target, safeOpts);

  let dx = 0;
  let dy = 0;

  if (edge === 'left') {
    dx = tb.x - nb.x;
  } else if (edge === 'right') {
    dx = (tb.x + tb.width) - (nb.x + nb.width);
  } else if (edge === 'top') {
    dy = tb.y - nb.y;
  } else if (edge === 'bottom') {
    dy = (tb.y + tb.height) - (nb.y + nb.height);
  } else if (edge === 'centerX') {
    dx = (tb.x + tb.width * 0.5) - (nb.x + nb.width * 0.5);
  } else if (edge === 'centerY') {
    dy = (tb.y + tb.height * 0.5) - (nb.y + nb.height * 0.5);
  }

  applyDeltaToNode(node, dx, dy, sameParent ? 'parent' : 'world');
  return node;
}

/**
 * Arrange `nodes` linearly along `direction` with spacing `buff` and optional origin centering.
 */
export function arrange(nodes, opts = {}) {
  if (!Array.isArray(nodes)) {
    throw new TypeError(`arrange expects an array of Nodes, got ${nodes === null ? 'null' : typeof nodes}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const direction = safeOpts.direction ?? 'right';
  const buff = safeOpts.buff ?? 24;
  const align = safeOpts.align ?? 'center';
  const center = safeOpts.center ?? true;

  if (!DIRECTIONS.has(direction)) {
    throw new RangeError(`arrange direction must be 'left', 'right', 'up', or 'down', got "${direction}"`);
  }
  assertFiniteNumber(buff, 'arrange', 'buff');
  const isHorizontal = direction === 'left' || direction === 'right';
  if (isHorizontal && !HORIZ_ALIGNS.has(align)) {
    throw new RangeError(`arrange align for "${direction}" must be 'center', 'top', 'bottom', 'start', or 'end', got "${align}"`);
  }
  if (!isHorizontal && !VERT_ALIGNS.has(align)) {
    throw new RangeError(`arrange align for "${direction}" must be 'center', 'left', 'right', 'start', or 'end', got "${align}"`);
  }

  for (let i = 0; i < nodes.length; i++) {
    assertNode(nodes[i], 'arrange', `nodes[${i}]`);
  }
  if (nodes.length === 0) return nodes;

  for (let i = 1; i < nodes.length; i++) {
    nextTo(nodes[i], nodes[i - 1], direction, { buff, align, analytical: safeOpts.analytical });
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

/**
 * Arrange `nodes` into a deterministic 2D grid with per-column widths and per-row heights.
 */
export function arrangeInGrid(nodes, opts = {}) {
  if (!Array.isArray(nodes)) {
    throw new TypeError(`arrangeInGrid expects an array of Nodes, got ${nodes === null ? 'null' : typeof nodes}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const rawCols = safeOpts.cols === undefined ? 2 : safeOpts.cols;
  const rawRows = safeOpts.rows === undefined ? null : safeOpts.rows;
  const buffX = safeOpts.buffX ?? 28;
  const buffY = safeOpts.buffY ?? 24;
  const alignX = safeOpts.alignX ?? 'center';
  const alignY = safeOpts.alignY ?? 'center';
  const center = safeOpts.center ?? true;

  if (rawCols !== null && (!Number.isInteger(rawCols) || rawCols < 1)) {
    throw new RangeError(`arrangeInGrid cols must be null or an integer >= 1, got ${rawCols}`);
  }
  if (rawRows !== null && (!Number.isInteger(rawRows) || rawRows < 1)) {
    throw new RangeError(`arrangeInGrid rows must be null or an integer >= 1, got ${rawRows}`);
  }
  assertFiniteNumber(buffX, 'arrangeInGrid', 'buffX');
  assertFiniteNumber(buffY, 'arrangeInGrid', 'buffY');
  if (!GRID_ALIGNS_X.has(alignX)) {
    throw new RangeError(`arrangeInGrid alignX must be 'left', 'center', 'right', 'start', or 'end', got "${alignX}"`);
  }
  if (!GRID_ALIGNS_Y.has(alignY)) {
    throw new RangeError(`arrangeInGrid alignY must be 'top', 'center', 'bottom', 'start', or 'end', got "${alignY}"`);
  }

  for (let i = 0; i < nodes.length; i++) {
    assertNode(nodes[i], 'arrangeInGrid', `nodes[${i}]`);
  }
  if (nodes.length === 0) return nodes;

  const numCols = rawCols !== null
    ? rawCols
    : rawRows !== null
      ? Math.max(1, Math.ceil(nodes.length / rawRows))
      : 2;
  const numRows = Math.max(rawRows ?? 0, Math.ceil(nodes.length / numCols));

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
  for (let i = 0; i < metrics.length; i++) {
    const r = Math.floor(i / numCols);
    const c = i % numCols;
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
    const r = Math.floor(i / numCols);
    const c = i % numCols;
    const cellX = originX + colX[c];
    const cellY = originY + rowY[r];
    const cw = colWidths[c];
    const ch = rowHeights[r];

    let targetLeft;
    if (alignX === 'left' || alignX === 'start') {
      targetLeft = cellX;
    } else if (alignX === 'right' || alignX === 'end') {
      targetLeft = cellX + cw - m.width;
    } else {
      targetLeft = cellX + (cw - m.width) * 0.5;
    }

    let targetTop;
    if (alignY === 'top' || alignY === 'start') {
      targetTop = cellY;
    } else if (alignY === 'bottom' || alignY === 'end') {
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

  add(...nodes) {
    super.add(...nodes);
    this.relayout(this._stage);
    return this;
  }

  remove(child) {
    if (child && this._stretchBaselines && this._stretchBaselines.has(child)) {
      const rec = this._stretchBaselines.get(child);
      if (rec.axis === 'y' && Math.abs(child.scaleY - rec.appliedScale) < 1e-12) {
        child.scaleY = rec.origScale;
      } else if (rec.axis === 'x' && Math.abs(child.scaleX - rec.appliedScale) < 1e-12) {
        child.scaleX = rec.origScale;
      }
      this._stretchBaselines.delete(child);
    }
    super.remove(child);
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

// --- Manim Spatial Ergonomics (W8-M1) ---

const EDGE_ALIASES = {
  left: 'left',
  right: 'right',
  top: 'top',
  up: 'top',
  bottom: 'bottom',
  down: 'bottom',
};

const CORNER_ALIASES = {
  topleft: ['top', 'left'],
  'top-left': ['top', 'left'],
  upleft: ['top', 'left'],
  ul: ['top', 'left'],
  topright: ['top', 'right'],
  'top-right': ['top', 'right'],
  upright: ['top', 'right'],
  ur: ['top', 'right'],
  bottomleft: ['bottom', 'left'],
  'bottom-left': ['bottom', 'left'],
  downleft: ['bottom', 'left'],
  dl: ['bottom', 'left'],
  bottomright: ['bottom', 'right'],
  'bottom-right': ['bottom', 'right'],
  downright: ['bottom', 'right'],
  dr: ['bottom', 'right'],
};

function parsePoint2D(pt, fnName, argName = 'point') {
  if (pt instanceof Node) {
    return { x: pt.x, y: pt.y };
  }
  if (Array.isArray(pt) && pt.length >= 2) {
    assertFiniteNumber(pt[0], fnName, `${argName}[0]`);
    assertFiniteNumber(pt[1], fnName, `${argName}[1]`);
    return { x: pt[0], y: pt[1] };
  }
  if (pt && typeof pt === 'object') {
    assertFiniteNumber(pt.x, fnName, `${argName}.x`);
    assertFiniteNumber(pt.y, fnName, `${argName}.y`);
    return { x: pt.x, y: pt.y };
  }
  throw new TypeError(`${fnName} expects { x, y }, [x, y], or Node for "${argName}"`);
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

/**
 * Position `node` flush against a stage edge ('left' | 'right' | 'top' | 'bottom' | 'up' | 'down'),
 * respecting safe margins and TimelineRuler clearance by default.
 */
export function toEdge(node, edge = 'top', opts = {}) {
  assertNode(node, 'toEdge', 'node');
  const normEdge = typeof edge === 'string' ? EDGE_ALIASES[edge.toLowerCase()] : null;
  if (!normEdge) {
    throw new RangeError(`toEdge edge must be 'left', 'right', 'top', 'bottom', 'up', or 'down', got "${edge}"`);
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const buff = safeOpts.buff ?? 0;
  const width = safeOpts.width ?? LAYOUT.width;
  const height = safeOpts.height ?? LAYOUT.height;
  const safeX = safeOpts.safeX ?? LAYOUT.safeX;
  const safeY = safeOpts.safeY ?? LAYOUT.safeY;
  const rulerHeight = safeOpts.rulerHeight ?? LAYOUT.rulerHeight;
  const hasTimelineRuler = safeOpts.hasTimelineRuler ?? true;
  const respectSafeArea = safeOpts.respectSafeArea ?? true;
  const camera = safeOpts.camera ?? null;

  assertFiniteNumber(buff, 'toEdge', 'buff');
  assertFiniteNumber(width, 'toEdge', 'width');
  assertFiniteNumber(height, 'toEdge', 'height');
  assertFiniteNumber(safeX, 'toEdge', 'safeX');
  assertFiniteNumber(safeY, 'toEdge', 'safeY');
  assertFiniteNumber(rulerHeight, 'toEdge', 'rulerHeight');

  const bottomReserve = hasTimelineRuler ? Math.max(safeY, rulerHeight) : safeY;
  const minX = (respectSafeArea ? safeX : 0) + buff;
  const maxX = width - (respectSafeArea ? safeX : 0) - buff;
  const minY = (respectSafeArea ? safeY : 0) + buff;
  const maxY = height - (respectSafeArea ? bottomReserve : 0) - buff;

  const sb = node.getScreenBounds(camera, width, height, 0);
  let screenDx = 0;
  let screenDy = 0;
  if (normEdge === 'left') {
    screenDx = minX - sb.x;
  } else if (normEdge === 'right') {
    screenDx = maxX - (sb.x + sb.width);
  } else if (normEdge === 'top') {
    screenDy = minY - sb.y;
  } else if (normEdge === 'bottom') {
    screenDy = maxY - (sb.y + sb.height);
  }

  applyScreenDeltaToNode(node, screenDx, screenDy, camera, width, height);
  return node;
}

/**
 * Position `node` into a stage corner ('topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'UL' | 'UR' | 'DL' | 'DR').
 */
export function toCorner(node, corner = 'topLeft', opts = {}) {
  assertNode(node, 'toCorner', 'node');
  const pair = typeof corner === 'string' ? CORNER_ALIASES[corner.toLowerCase()] : null;
  if (!pair) {
    throw new RangeError(
      `toCorner corner must be 'topLeft'/'UL', 'topRight'/'UR', 'bottomLeft'/'DL', or 'bottomRight'/'DR', got "${corner}"`
    );
  }
  toEdge(node, pair[0], opts);
  toEdge(node, pair[1], opts);
  return node;
}

/**
 * Move `node` so its center (or `opts.alignedEdge`) coincides with `target` (Node, `{ x, y }`, or `[x, y]`).
 */
export function moveTo(node, target, opts = {}) {
  assertNode(node, 'moveTo', 'node');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const alignedEdge = safeOpts.alignedEdge ?? 'center';
  const validAligned = new Set(['center', 'left', 'right', 'top', 'bottom', 'up', 'down']);
  if (!validAligned.has(alignedEdge)) {
    throw new RangeError(`moveTo alignedEdge invalid: "${alignedEdge}"`);
  }

  let targetX;
  let targetY;
  let space = 'parent';

  if (target instanceof Node) {
    const sameParent = node.parent === target.parent;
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

  const nb = space === 'world' ? getBoundsInWorld(node, safeOpts) : getBoundsInParent(node, safeOpts);
  let anchorX = nb.x + nb.width * 0.5;
  let anchorY = nb.y + nb.height * 0.5;
  if (alignedEdge === 'left') anchorX = nb.x;
  else if (alignedEdge === 'right') anchorX = nb.x + nb.width;
  else if (alignedEdge === 'top' || alignedEdge === 'up') anchorY = nb.y;
  else if (alignedEdge === 'bottom' || alignedEdge === 'down') anchorY = nb.y + nb.height;

  applyDeltaToNode(node, targetX - anchorX, targetY - anchorY, space);
  return node;
}

/**
 * Translate `node` by `(dx, dy)` (also accepts `{ x, y }` or `[dx, dy]`).
 */
export function shift(node, dxOrVec = 0, dyArg = 0) {
  assertNode(node, 'shift', 'node');
  let dx;
  let dy;
  if (dxOrVec && typeof dxOrVec === 'object') {
    const pt = parsePoint2D(dxOrVec, 'shift', 'delta');
    dx = pt.x;
    dy = pt.y;
  } else {
    dx = dxOrVec;
    dy = dyArg;
    assertFiniteNumber(dx, 'shift', 'dx');
    assertFiniteNumber(dy, 'shift', 'dy');
  }
  node.x = normZero(node.x + dx);
  node.y = normZero(node.y + dy);
  return node;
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

/**
 * Scale `node` by `factor` (scalar or `{ x, y }` / `[fx, fy]`) around `point` (`{ x, y }`, `[x, y]`, or `Node`).
 * When `point` is a `Node` in a different parent, its world position is converted into `node.parent`'s local space.
 * Note: non-uniform `{ x, y }` scaling on a rotated node applies `fx`/`fy` along the node's own local axes
 * (without introducing affine shear) while scaling the node's center offset from `point` along parent axes.
 */
export function scaleAboutPoint(node, factor, point = { x: 0, y: 0 }) {
  assertNode(node, 'scaleAboutPoint', 'node');
  let fx;
  let fy;
  if (typeof factor === 'number') {
    assertFiniteNumber(factor, 'scaleAboutPoint', 'factor');
    fx = factor;
    fy = factor;
  } else if (Array.isArray(factor) && factor.length >= 2) {
    assertFiniteNumber(factor[0], 'scaleAboutPoint', 'factor[0]');
    assertFiniteNumber(factor[1], 'scaleAboutPoint', 'factor[1]');
    fx = factor[0];
    fy = factor[1];
  } else if (factor && typeof factor === 'object') {
    assertFiniteNumber(factor.x, 'scaleAboutPoint', 'factor.x');
    assertFiniteNumber(factor.y, 'scaleAboutPoint', 'factor.y');
    fx = factor.x;
    fy = factor.y;
  } else {
    throw new TypeError(`scaleAboutPoint factor must be a finite number or { x, y }, got ${typeof factor}`);
  }

  const p = resolvePivotInNodeParent(node, point, 'scaleAboutPoint');
  node.scaleX = normZero(node.scaleX * fx);
  node.scaleY = normZero(node.scaleY * fy);
  node.x = normZero(p.x + (node.x - p.x) * fx);
  node.y = normZero(p.y + (node.y - p.y) * fy);
  return node;
}

/**
 * Rotate `node` by `angleRad` radians around `point` (`{ x, y }`, `[x, y]`, or `Node`).
 * When `point` is a `Node` in a different parent, its world position is converted into `node.parent`'s local space.
 */
export function rotateAboutPoint(node, angleRad, point = { x: 0, y: 0 }) {
  assertNode(node, 'rotateAboutPoint', 'node');
  assertFiniteNumber(angleRad, 'rotateAboutPoint', 'angleRad');
  const p = resolvePivotInNodeParent(node, point, 'rotateAboutPoint');
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const vx = node.x - p.x;
  const vy = node.y - p.y;
  node.x = normZero(p.x + vx * cos - vy * sin);
  node.y = normZero(p.y + vx * sin + vy * cos);
  node.rotation = normZero(node.rotation + angleRad);
  return node;
}

/**
 * 3Blue1Brown-Style SampleSpace Conditional Probability & Bayes Partitioning Primitive (ADR-034 / W8-M4)
 * - Unit probability square with hierarchical X/Y subdivisions (`divideVertically`, `divideHorizontally`, `subdivide`)
 * - Live animatable weights (`setDivisionWeights`, `animateWeights`) & reveal (`divisionProgress`), 100% seek-invariant
 * - Exact probability area invariant (`getTotalArea() === 1.0`), `getParts()`, `getPart()`, `getPartBounds()`, `getPartArea()`
 * - Obsidian 2-hue palette (`#EAB308` amber, `#60A5FA` slate, monochrome `#17171D`/`#27272A`), NFC labels with < 38x24 auto-hide
 */

import { Node } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import { resolveFontFamily } from './text-node.js';

const DEFAULT_MONO_SHADES = ['#17171D', '#22222A', '#1C1C23', '#27272A'];
const MIN_LABEL_W = 38;
const MIN_LABEL_H = 24;

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function validateAndNormalizeWeights(weights, caller) {
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new RangeError(`${caller} requires a non-empty array of positive weights`);
  }
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i];
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) {
      throw new RangeError(`${caller} weight[${i}] must be a positive finite number, got ${w}`);
    }
    sum += w;
  }
  return weights.map((w) => w / sum);
}

function makeChildNodes(normWeights, axis, opts, parentPrefix) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const ids = Array.isArray(safeOpts.ids) ? safeOpts.ids : null;
  const labels = Array.isArray(safeOpts.labels) ? safeOpts.labels : null;
  const colors = Array.isArray(safeOpts.colors) ? safeOpts.colors : null;
  const fillOpacities = Array.isArray(safeOpts.fillOpacities) ? safeOpts.fillOpacities : null;
  const defaultFillOpacity = safeOpts.fillOpacity !== undefined ? clamp(safeOpts.fillOpacity, 0, 1) : 0.32;
  const textColors = Array.isArray(safeOpts.textColors) ? safeOpts.textColors : null;

  if (ids && ids.length !== normWeights.length) {
    throw new RangeError(`SampleSpace ids length (${ids.length}) must match weights length (${normWeights.length})`);
  }
  if (labels && labels.length !== normWeights.length) {
    throw new RangeError(`SampleSpace labels length (${labels.length}) must match weights length (${normWeights.length})`);
  }
  if (colors && colors.length !== normWeights.length) {
    throw new RangeError(`SampleSpace colors length (${colors.length}) must match weights length (${normWeights.length})`);
  }
  if (fillOpacities && fillOpacities.length !== normWeights.length) {
    throw new RangeError(`SampleSpace fillOpacities length (${fillOpacities.length}) must match weights length (${normWeights.length})`);
  }
  if (textColors && textColors.length !== normWeights.length) {
    throw new RangeError(`SampleSpace textColors length (${textColors.length}) must match weights length (${normWeights.length})`);
  }

  return normWeights.map((_, idx) => {
    const rawId = ids ? String(ids[idx]).normalize('NFC') : `${parentPrefix}${axis}${idx}`;
    if (!rawId) {
      throw new RangeError(`SampleSpace child id[${idx}] must be non-empty`);
    }
    const label = labels && labels[idx] != null ? String(labels[idx]).normalize('NFC') : '';
    const color = colors && colors[idx] !== undefined
      ? colors[idx]
      : DEFAULT_MONO_SHADES[idx % DEFAULT_MONO_SHADES.length];
    const fillOpacity = fillOpacities && Number.isFinite(fillOpacities[idx])
      ? clamp(fillOpacities[idx], 0, 1)
      : (color && DEFAULT_MONO_SHADES.includes(color) ? 1 : defaultFillOpacity);
    const textColor = textColors && textColors[idx] != null ? String(textColors[idx]) : null;

    return {
      id: rawId,
      label,
      color,
      fillOpacity,
      textColor,
      axis: null,
      weights: null,
      children: null,
    };
  });
}

export class SampleSpace extends Node {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('SampleSpace options must be a plain object');
    }
    const safeOpts = opts ?? {};

    const width = safeOpts.width ?? 420;
    const height = safeOpts.height ?? 420;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(`SampleSpace dimensions must be positive finite, got ${width}x${height}`);
    }

    const strokeWidth = safeOpts.strokeWidth ?? 1.5;
    if (typeof strokeWidth !== 'number' || !Number.isFinite(strokeWidth) || strokeWidth < 0) {
      throw new RangeError(`SampleSpace strokeWidth must be finite >= 0, got ${strokeWidth}`);
    }

    const fontSize = safeOpts.fontSize ?? 18;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`SampleSpace fontSize must be positive finite, got ${fontSize}`);
    }

    const divisionProgress = safeOpts.divisionProgress ?? 1;
    if (typeof divisionProgress !== 'number' || !Number.isFinite(divisionProgress)) {
      throw new RangeError(`SampleSpace divisionProgress must be finite, got ${divisionProgress}`);
    }

    super({ idPrefix: 'sample_space', ...safeOpts });

    this.width = width;
    this.height = height;
    this.fill = safeOpts.fill ?? '#121216';
    this.stroke = safeOpts.stroke ?? PALETTE.inkMuted;
    this.strokeWidth = strokeWidth;
    this.strokeInner = safeOpts.strokeInner ?? '#3F3F46';
    this.innerStrokeWidth = safeOpts.innerStrokeWidth ?? 1.5;
    this.labelColor = safeOpts.labelColor ?? PALETTE.inkPure;
    this.mutedLabelColor = safeOpts.mutedLabelColor ?? PALETTE.inkMuted;
    this.fontSize = fontSize;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.sans);
    this.monoFontFamily = resolveFontFamily(safeOpts.monoFontFamily, TYPOGRAPHY.mono);

    this.title = safeOpts.title != null ? String(safeOpts.title).normalize('NFC') : '';
    this.showTitle = Boolean(safeOpts.showTitle ?? (this.title.length > 0));
    this.topLabels = Array.isArray(safeOpts.topLabels)
      ? safeOpts.topLabels.map((s) => (s != null ? String(s).normalize('NFC') : ''))
      : null;
    this.leftLabels = Array.isArray(safeOpts.leftLabels)
      ? safeOpts.leftLabels.map((s) => (s != null ? String(s).normalize('NFC') : ''))
      : null;
    this.showPercentages = Boolean(safeOpts.showPercentages ?? false);
    this.percentPrecision = Number.isInteger(safeOpts.percentPrecision) ? clamp(safeOpts.percentPrecision, 0, 4) : 1;

    this.divisionProgress = clamp(divisionProgress, 0, 1);
    this.progress = 0;

    // Plain JSON-cloneable hierarchical probability partition tree
    this.tree = {
      id: 'root',
      label: safeOpts.rootLabel != null ? String(safeOpts.rootLabel).normalize('NFC') : '',
      color: null,
      fillOpacity: 1,
      textColor: null,
      axis: null,
      weights: null,
      children: null,
    };

    // Tracks chained animateWeights() scheduled endpoints without mutating this.tree until evaluation
    this._scheduledWeights = new Map();
    this._scheduledBaseWeights = new Map();
  }

  _collectAllIds(node = this.tree, set = new Set()) {
    set.add(node.id);
    if (Array.isArray(node.children)) {
      for (const ch of node.children) this._collectAllIds(ch, set);
    }
    return set;
  }

  _assertNoDuplicateIds(newChildren, excludeNode = null) {
    const existing = this._collectAllIds(this.tree);
    if (excludeNode) {
      // If replacing children of root, don't collide with old children being discarded
      const drop = new Set();
      if (Array.isArray(excludeNode.children)) {
        for (const ch of excludeNode.children) this._collectAllIds(ch, drop);
      }
      for (const id of drop) existing.delete(id);
    }
    const seenNew = new Set();
    for (const ch of newChildren) {
      if (seenNew.has(ch.id) || existing.has(ch.id)) {
        throw new RangeError(`SampleSpace duplicate partition ID "${ch.id}"`);
      }
      seenNew.add(ch.id);
    }
  }

  /**
   * Divide the unit sample space vertically (left-to-right columns along X).
   */
  divideVertically(weights, opts = {}) {
    const normW = validateAndNormalizeWeights(weights, 'SampleSpace.divideVertically');
    const children = makeChildNodes(normW, 'x', opts, '');
    this._assertNoDuplicateIds(children, this.tree);
    this.tree.axis = 'x';
    this.tree.weights = normW;
    this.tree.children = children;
    this._scheduledWeights.clear();
    this._scheduledBaseWeights.clear();
    return this;
  }

  /**
   * Divide the unit sample space horizontally (top-to-bottom rows along Y).
   */
  divideHorizontally(weights, opts = {}) {
    const normW = validateAndNormalizeWeights(weights, 'SampleSpace.divideHorizontally');
    const children = makeChildNodes(normW, 'y', opts, '');
    this._assertNoDuplicateIds(children, this.tree);
    this.tree.axis = 'y';
    this.tree.weights = normW;
    this.tree.children = children;
    this._scheduledWeights.clear();
    this._scheduledBaseWeights.clear();
    return this;
  }

  _findTreeNode(idOrPath) {
    if (idOrPath === null || idOrPath === undefined || idOrPath === 'root') {
      return this.tree;
    }
    if (Array.isArray(idOrPath)) {
      let curr = this.tree;
      for (const idx of idOrPath) {
        if (!Number.isInteger(idx) || !Array.isArray(curr.children) || idx < 0 || idx >= curr.children.length) {
          throw new RangeError(`SampleSpace invalid path index ${idx}`);
        }
        curr = curr.children[idx];
      }
      return curr;
    }
    if (typeof idOrPath === 'number' && Number.isInteger(idOrPath)) {
      const leaves = this._collectLeavesWithNodes();
      if (idOrPath < 0 || idOrPath >= leaves.length) {
        throw new RangeError(`SampleSpace leaf index out of bounds: ${idOrPath} (leaves=${leaves.length})`);
      }
      return leaves[idOrPath].node;
    }
    const targetId = String(idOrPath).normalize('NFC');
    const search = (node) => {
      if (node.id === targetId) return node;
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          const hit = search(ch);
          if (hit) return hit;
        }
      }
      return null;
    };
    const found = search(this.tree);
    if (!found) {
      throw new RangeError(`SampleSpace partition "${targetId}" not found`);
    }
    return found;
  }

  /**
   * Subdivide an existing leaf partition by ID or leaf index along axis `'x' | 'y'`.
   */
  subdivide(partIdOrIndex, axis, weights, opts = {}) {
    if (axis !== 'x' && axis !== 'y') {
      throw new RangeError(`SampleSpace.subdivide axis must be 'x' or 'y', got "${axis}"`);
    }
    const target = this._findTreeNode(partIdOrIndex);
    if (Array.isArray(target.children) && target.children.length > 0) {
      throw new RangeError(`SampleSpace.subdivide target "${target.id}" is already subdivided`);
    }
    const normW = validateAndNormalizeWeights(weights, 'SampleSpace.subdivide');
    const children = makeChildNodes(normW, axis, opts, `${target.id}_`);
    this._assertNoDuplicateIds(children, null);
    target.axis = axis;
    target.weights = normW;
    target.children = children;
    this._scheduledWeights.delete(target.id);
    this._scheduledBaseWeights.delete(target.id);
    return this;
  }

  /**
   * Live-update the division weights on `'root'`, a named internal node ID, or an index path array.
   */
  setDivisionWeights(pathOrNode, weights) {
    const node = this._findTreeNode(pathOrNode);
    if (!Array.isArray(node.children) || node.children.length === 0) {
      throw new RangeError(`SampleSpace.setDivisionWeights target "${node.id}" has no child divisions`);
    }
    const normW = validateAndNormalizeWeights(weights, 'SampleSpace.setDivisionWeights');
    if (normW.length !== node.children.length) {
      throw new RangeError(
        `SampleSpace.setDivisionWeights expected ${node.children.length} weights for "${node.id}", got ${normW.length}`,
      );
    }
    node.weights = normW;
    this._scheduledWeights.delete(node.id);
    this._scheduledBaseWeights.delete(node.id);
    return this;
  }

  /**
   * Seek-invariant Timeline animation smoothly interpolating partition weights.
   * `targetUpdates`: `{ [nodeId]: number[] }` (e.g. `{ root: [0.35, 0.65], H: [0.9, 0.1] }`) or `number[]` for root.
   */
  animateWeights(timeline, targetUpdates, opts = {}) {
    if (!timeline || typeof timeline.action !== 'function') {
      throw new TypeError('SampleSpace.animateWeights requires a valid Timeline instance');
    }
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const updateEntries = Array.isArray(targetUpdates)
      ? [['root', targetUpdates]]
      : (targetUpdates && typeof targetUpdates === 'object' ? Object.entries(targetUpdates) : null);
    if (!updateEntries || updateEntries.length === 0) {
      throw new TypeError('SampleSpace.animateWeights requires a non-empty targetUpdates map or root weights array');
    }

    const specs = updateEntries.map(([key, rawTarget]) => {
      const node = this._findTreeNode(key);
      if (!Array.isArray(node.children) || node.children.length === 0) {
        throw new RangeError(`SampleSpace.animateWeights target "${key}" has no child divisions`);
      }
      const toW = validateAndNormalizeWeights(rawTarget, `animateWeights["${key}"]`);
      if (toW.length !== node.children.length) {
        throw new RangeError(
          `SampleSpace.animateWeights["${key}"] expected ${node.children.length} weights, got ${toW.length}`,
        );
      }
      const scheduled = this._scheduledWeights.get(node.id);
      const baseSnap = this._scheduledBaseWeights.get(node.id);
      const baseUnchanged = Array.isArray(baseSnap)
        && baseSnap.length === node.weights.length
        && baseSnap.every((v, idx) => Math.abs(v - node.weights[idx]) <= 1e-12);
      const fromW = (scheduled && scheduled.length === node.children.length && baseUnchanged)
        ? scheduled.slice()
        : node.weights.slice();
      return { key: node.id, fromW, toW, baseW: node.weights.slice() };
    });

    for (const sp of specs) {
      this._scheduledWeights.set(sp.key, sp.toW.slice());
      this._scheduledBaseWeights.set(sp.key, sp.baseW);
    }

    const start = safeOpts.at ?? timeline.cursor ?? 0;
    const duration = safeOpts.duration ?? 1.0;
    const easeFn = resolveEasing(safeOpts.ease ?? 'power2.inOut');

    timeline.action(
      start,
      duration,
      (rawP) => {
        const e = easeFn(clamp(rawP, 0, 1));
        this.progress = clamp(rawP, 0, 1);
        for (const sp of specs) {
          const targetNode = this._findTreeNode(sp.key);
          const interp = sp.fromW.map((w0, idx) => Math.max(1e-6, lerp(w0, sp.toW[idx], e)));
          let sum = 0;
          for (const v of interp) sum += v;
          targetNode.weights = interp.map((v) => v / sum);
        }
      },
      {
        target: this,
        ease: 'linear',
        sfx: safeOpts.sfx,
        label: safeOpts.label ?? 'sample_space_weights',
      },
    );

    return this;
  }

  _layoutTree() {
    const W = this.width;
    const H = this.height;
    const rootBounds = { x: -W * 0.5, y: -H * 0.5, width: W, height: H };
    const entries = [];
    const leaves = [];
    const dividers = [];

    const walk = (node, bounds, area, depth) => {
      const entry = {
        node,
        id: node.id,
        label: node.label,
        area: normZero(area),
        bounds: {
          x: normZero(bounds.x),
          y: normZero(bounds.y),
          width: normZero(bounds.width),
          height: normZero(bounds.height),
        },
        color: node.color,
        fillOpacity: node.fillOpacity,
        textColor: node.textColor,
        depth,
      };
      entries.push(entry);

      if (!Array.isArray(node.children) || node.children.length === 0) {
        leaves.push(entry);
        return;
      }

      const weights = node.weights;
      let cursor = node.axis === 'x' ? bounds.x : bounds.y;
      for (let i = 0; i < node.children.length; i++) {
        const w = weights[i];
        let childBounds;
        if (node.axis === 'x') {
          const cw = bounds.width * w;
          childBounds = { x: cursor, y: bounds.y, width: cw, height: bounds.height };
          cursor += cw;
          if (i < node.children.length - 1) {
            dividers.push({
              axis: 'x',
              x1: cursor,
              y1: bounds.y,
              x2: cursor,
              y2: bounds.y + bounds.height,
              depth,
            });
          }
        } else {
          const ch = bounds.height * w;
          childBounds = { x: bounds.x, y: cursor, width: bounds.width, height: ch };
          cursor += ch;
          if (i < node.children.length - 1) {
            dividers.push({
              axis: 'y',
              x1: bounds.x,
              y1: cursor,
              x2: bounds.x + bounds.width,
              y2: cursor,
              depth,
            });
          }
        }
        walk(node.children[i], childBounds, area * w, depth + 1);
      }
    };

    walk(this.tree, rootBounds, 1.0, 0);
    return { entries, leaves, dividers };
  }

  _collectLeavesWithNodes() {
    return this._layoutTree().leaves;
  }

  getParts() {
    return this._layoutTree().leaves.map((l) => ({
      id: l.id,
      label: l.label,
      area: l.area,
      bounds: { ...l.bounds },
      color: l.color,
      fillOpacity: l.fillOpacity,
      textColor: l.textColor,
    }));
  }

  getPart(idOrIndex) {
    const { leaves, entries } = this._layoutTree();
    if (typeof idOrIndex === 'number' && Number.isInteger(idOrIndex)) {
      if (idOrIndex < 0 || idOrIndex >= leaves.length) {
        throw new RangeError(`SampleSpace.getPart index out of bounds: ${idOrIndex}`);
      }
      const l = leaves[idOrIndex];
      return {
        id: l.id,
        label: l.label,
        area: l.area,
        bounds: { ...l.bounds },
        color: l.color,
        fillOpacity: l.fillOpacity,
        textColor: l.textColor,
      };
    }
    const targetId = String(idOrIndex).normalize('NFC');
    const hit = entries.find((e) => e.id === targetId);
    if (!hit) {
      throw new RangeError(`SampleSpace.getPart partition "${targetId}" not found`);
    }
    return {
      id: hit.id,
      label: hit.label,
      area: hit.area,
      bounds: { ...hit.bounds },
      color: hit.color,
      fillOpacity: hit.fillOpacity,
      textColor: hit.textColor,
    };
  }

  getPartBounds(idOrIndex) {
    return { ...this.getPart(idOrIndex).bounds };
  }

  getPartArea(idOrIndex) {
    return this.getPart(idOrIndex).area;
  }

  getTotalArea() {
    const leaves = this._layoutTree().leaves;
    let sum = 0;
    for (const l of leaves) sum += l.area;
    return normZero(sum);
  }

  getLocalBounds() {
    let minX = -this.width * 0.5 - this.strokeWidth * 0.5;
    let minY = -this.height * 0.5 - this.strokeWidth * 0.5;
    let maxX = this.width * 0.5 + this.strokeWidth * 0.5;
    let maxY = this.height * 0.5 + this.strokeWidth * 0.5;

    const topLabelGap = 28;
    const titleGap = 32;

    if (Array.isArray(this.topLabels) && this.topLabels.some((s) => s.length > 0)) {
      minY -= topLabelGap + this.fontSize * 0.6;
      const topFontSize = Math.round(this.fontSize * 0.88);
      const x0 = -this.width * 0.5;
      if (this.tree.axis === 'x' && Array.isArray(this.tree.weights) && this.tree.weights.length === this.topLabels.length) {
        let cx = x0;
        for (let i = 0; i < this.topLabels.length; i++) {
          const cw = this.width * this.tree.weights[i];
          const lbl = this.topLabels[i];
          if (lbl && lbl.length > 0) {
            const halfW = lbl.length * topFontSize * 0.62 * 0.5;
            const mid = cx + cw * 0.5;
            if (mid - halfW < minX) minX = mid - halfW;
            if (mid + halfW > maxX) maxX = mid + halfW;
          }
          cx += cw;
        }
      } else {
        const segW = this.width / this.topLabels.length;
        for (let i = 0; i < this.topLabels.length; i++) {
          const lbl = this.topLabels[i];
          if (lbl && lbl.length > 0) {
            const halfW = lbl.length * topFontSize * 0.62 * 0.5;
            const mid = x0 + (i + 0.5) * segW;
            if (mid - halfW < minX) minX = mid - halfW;
            if (mid + halfW > maxX) maxX = mid + halfW;
          }
        }
      }
    }
    if (this.showTitle && this.title.length > 0) {
      minY -= titleGap + this.fontSize * 0.8;
      const titleFontSize = Math.round(this.fontSize * 1.05);
      const halfTitleW = this.title.length * titleFontSize * 0.62 * 0.5;
      if (-halfTitleW < minX) minX = -halfTitleW;
      if (halfTitleW > maxX) maxX = halfTitleW;
    }
    if (Array.isArray(this.leftLabels) && this.leftLabels.some((s) => s.length > 0)) {
      let maxChars = 1;
      for (const s of this.leftLabels) {
        if (s.length > maxChars) maxChars = s.length;
      }
      const leftMargin = Math.ceil(maxChars * this.fontSize * 0.62) + 18;
      const leftEdge = -this.width * 0.5 - leftMargin;
      if (leftEdge < minX) minX = leftEdge;
    }

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  draw(ctx) {
    if (!ctx) return;
    const { leaves, dividers } = this._layoutTree();
    const divP = clamp(Number.isFinite(this.divisionProgress) ? this.divisionProgress : 1, 0, 1);
    const x0 = -this.width * 0.5;
    const y0 = -this.height * 0.5;

    ctx.save();

    // 1. Base unit square background
    ctx.fillStyle = this.fill;
    ctx.fillRect(x0, y0, this.width, this.height);

    // 2. Leaf partition fills
    for (const leaf of leaves) {
      if (!leaf.color || leaf.fillOpacity <= 0.001) continue;
      const b = leaf.bounds;
      if (b.width <= 0.25 || b.height <= 0.25) continue;
      ctx.save();
      ctx.globalAlpha *= leaf.fillOpacity * divP;
      ctx.fillStyle = leaf.color;
      ctx.fillRect(b.x, b.y, b.width, b.height);
      ctx.restore();
    }

    // 3. Internal divider lines (animated by divisionProgress)
    if (divP > 0.001 && dividers.length > 0 && this.innerStrokeWidth > 0) {
      ctx.strokeStyle = this.strokeInner;
      ctx.lineWidth = this.innerStrokeWidth;
      ctx.beginPath();
      for (const d of dividers) {
        const dx = d.x2 - d.x1;
        const dy = d.y2 - d.y1;
        ctx.moveTo(d.x1, d.y1);
        ctx.lineTo(d.x1 + dx * divP, d.y1 + dy * divP);
      }
      ctx.stroke();
    }

    // 4. Outer unit square border
    if (this.stroke && this.strokeWidth > 0) {
      ctx.strokeStyle = this.stroke;
      ctx.lineWidth = this.strokeWidth;
      ctx.strokeRect(x0, y0, this.width, this.height);
    }

    // 5. Leaf labels + optional percentages (auto-sized & hidden cleanly if box < 38x24 px)
    if (divP > 0.25) {
      const labelAlpha = clamp((divP - 0.25) / 0.5, 0, 1);
      ctx.save();
      ctx.globalAlpha *= labelAlpha;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const leaf of leaves) {
        const b = leaf.bounds;
        if (b.width < MIN_LABEL_W || b.height < MIN_LABEL_H) continue;

        const hasMain = leaf.label && leaf.label.length > 0;
        const pctStr = this.showPercentages ? `${(leaf.area * 100).toFixed(this.percentPrecision)}%` : '';
        if (!hasMain && !pctStr) continue;

        const cx = b.x + b.width * 0.5;
        const cy = b.y + b.height * 0.5;
        const maxTextW = b.width - 10;
        const maxTextH = b.height - 6;

        const primaryText = hasMain ? leaf.label : pctStr;
        const secondaryText = hasMain && pctStr ? pctStr : '';
        const showSecondary = secondaryText.length > 0 && maxTextH >= 36;

        let fSize = this.fontSize;
        const estW = primaryText.length * fSize * 0.58;
        if (estW > maxTextW) {
          fSize = Math.max(11, Math.floor((maxTextW / Math.max(1, primaryText.length * 0.58))));
        }
        if (fSize > maxTextH * (showSecondary ? 0.42 : 0.72)) {
          fSize = Math.max(11, Math.floor(maxTextH * (showSecondary ? 0.42 : 0.72)));
        }

        ctx.fillStyle = leaf.textColor ?? this.labelColor;
        ctx.font = `600 ${fSize}px ${this.fontFamily}`;

        if (showSecondary) {
          const subSize = Math.max(11, Math.round(fSize * 0.8));
          ctx.fillText(primaryText, cx, cy - subSize * 0.58);
          ctx.fillStyle = leaf.textColor ?? PALETTE.ink;
          ctx.font = `500 ${subSize}px ${this.monoFontFamily}`;
          ctx.fillText(secondaryText, cx, cy + fSize * 0.62);
        } else {
          ctx.fillText(primaryText, cx, cy);
        }
      }
      ctx.restore();
    }

    // 6. Optional external topLabels (aligned to top-level X columns or evenly spaced)
    let topCursorY = y0;
    if (Array.isArray(this.topLabels) && this.topLabels.length > 0) {
      ctx.fillStyle = this.mutedLabelColor;
      ctx.font = `500 ${Math.round(this.fontSize * 0.88)}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const ly = y0 - 18;
      topCursorY = y0 - 30;

      if (this.tree.axis === 'x' && Array.isArray(this.tree.weights) && this.tree.weights.length === this.topLabels.length) {
        let cx = x0;
        for (let i = 0; i < this.topLabels.length; i++) {
          const cw = this.width * this.tree.weights[i];
          if (this.topLabels[i]) {
            ctx.fillText(this.topLabels[i], cx + cw * 0.5, ly);
          }
          cx += cw;
        }
      } else {
        const segW = this.width / this.topLabels.length;
        for (let i = 0; i < this.topLabels.length; i++) {
          if (this.topLabels[i]) {
            ctx.fillText(this.topLabels[i], x0 + (i + 0.5) * segW, ly);
          }
        }
      }
    }

    // 7. Optional external leftLabels (aligned to top-level Y rows or evenly spaced)
    if (Array.isArray(this.leftLabels) && this.leftLabels.length > 0) {
      ctx.fillStyle = this.mutedLabelColor;
      ctx.font = `500 ${Math.round(this.fontSize * 0.88)}px ${this.fontFamily}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const lx = x0 - 14;

      if (this.tree.axis === 'y' && Array.isArray(this.tree.weights) && this.tree.weights.length === this.leftLabels.length) {
        let cy = y0;
        for (let i = 0; i < this.leftLabels.length; i++) {
          const ch = this.height * this.tree.weights[i];
          if (this.leftLabels[i]) {
            ctx.fillText(this.leftLabels[i], lx, cy + ch * 0.5);
          }
          cy += ch;
        }
      } else {
        const segH = this.height / this.leftLabels.length;
        for (let i = 0; i < this.leftLabels.length; i++) {
          if (this.leftLabels[i]) {
            ctx.fillText(this.leftLabels[i], lx, y0 + (i + 0.5) * segH);
          }
        }
      }
    }

    // 8. Optional title above top edge
    if (this.showTitle && this.title.length > 0) {
      ctx.fillStyle = this.labelColor;
      ctx.font = `600 ${Math.round(this.fontSize * 1.05)}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.title, 0, topCursorY - 22);
    }

    ctx.restore();
  }
}

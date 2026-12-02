/**
 * Median-Lab Annotation Primitives
 * - HighlightBox: #EAB308 1px/1.5px focus frame + subtle glow, target/partId tracking, meta.allowOverlap: true
 * - Underbrace: symmetric curly brace (down/up) + NFC Vietnamese/English label + progressive drawProgress
 * - VectorArrow: straight or curved cubic Bézier arrow with progressive shaft + arrowhead, zero-length safe
 * - CrossOut: #F87171 animated two-stroke X overlay, target/partId tracking, meta.allowOverlap: true
 * - Callout: anchor dot + elbow/straight leader line + NFC label
 */

import { Node, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import {
  VectorPath,
  cubicBounds,
  cubicPointAt,
  cubicTangentAt,
  splitCubicAt,
} from './vector-path.js';
import { normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';

const EPS = 1e-6;
const ZERO_WIDTH_RE = /^[\u200B-\u200D\uFEFF]+$/;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normZero(v) {
  return v === 0 ? 0 : v;
}

function normPt(p, fallback = { x: 0, y: 0 }) {
  if (Array.isArray(p)) {
    return { x: num(p[0], fallback.x), y: num(p[1], fallback.y) };
  }
  if (p && typeof p === 'object') {
    return { x: num(p.x, fallback.x), y: num(p.y, fallback.y) };
  }
  return { x: fallback.x, y: fallback.y };
}

function isMonoFont(fontFamily) {
  return /JetBrains Mono|Cascadia Code|Consolas|Courier New|\bmonospace\b/i.test(fontFamily);
}

function estimateTextWidth(str, fontSize, fontFamily, fontWeight) {
  const graphemes = segmentGraphemes(str);
  if (graphemes.length === 0) return 0;
  const weightScale = (typeof fontWeight === 'number' ? fontWeight >= 600 : /bold|[6-9]00/i.test(String(fontWeight)))
    ? 1.04
    : 1.0;

  if (isMonoFont(fontFamily)) {
    let visible = 0;
    for (const g of graphemes) {
      if (!ZERO_WIDTH_RE.test(g)) visible++;
    }
    return visible * fontSize * 0.6 * weightScale;
  }

  let total = 0;
  for (const g of graphemes) {
    if (!g || ZERO_WIDTH_RE.test(g)) continue;
    const base = g.normalize('NFD')[0] || g[0];
    let factor;
    if (g === ' ') factor = 0.28;
    else if (g === '\t') factor = 1.12;
    else if ("ilIjtfr.,;:'\"!|()[]".includes(base)) factor = 0.31;
    else if ('mwMW@#%&QOGĐ'.includes(base)) factor = 0.82;
    else if (
      (base >= 'A' && base <= 'Z')
      || base === 'Đ' || base === 'Ă' || base === 'Â'
      || base === 'Ê' || base === 'Ô' || base === 'Ơ' || base === 'Ư'
    ) {
      factor = 0.64;
    } else if (base >= '0' && base <= '9') {
      factor = 0.56;
    } else {
      factor = 0.54;
    }
    total += fontSize * factor * weightScale;
  }
  return total;
}

function getFallbackMeasureCtx() {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    const g = c?.getContext?.('2d');
    if (g && typeof g.measureText === 'function') return g;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const c = new OffscreenCanvas(1, 1);
      const g = c?.getContext?.('2d');
      if (g && typeof g.measureText === 'function') return g;
    } catch {
      // Ignore OffscreenCanvas unavailability
    }
  }
  return null;
}

function measureTextBox(text, fontSize, fontFamily, fontWeight = 400, ctx = null) {
  const nfc = normalizeNfc(text);
  if (!nfc) return { width: 0, height: 0 };

  const safeFamily = resolveFontFamily(fontFamily);
  const measureCtx = (ctx && typeof ctx.measureText === 'function') ? ctx : getFallbackMeasureCtx();
  const height = Math.max(fontSize, fontSize * 1.15);

  if (measureCtx) {
    measureCtx.font = `normal ${fontWeight} ${fontSize}px ${safeFamily}`;
    const m = measureCtx.measureText(nfc);
    const width = Number.isFinite(m?.width) ? m.width : estimateTextWidth(nfc, fontSize, safeFamily, fontWeight);
    const ascent = Number.isFinite(m?.actualBoundingBoxAscent) ? m.actualBoundingBoxAscent : fontSize * 0.8;
    const descent = Number.isFinite(m?.actualBoundingBoxDescent) ? m.actualBoundingBoxDescent : fontSize * 0.22;
    return {
      width: Math.max(0, width),
      height: Math.max(height, ascent + descent),
    };
  }

  return {
    width: estimateTextWidth(nfc, fontSize, safeFamily, fontWeight),
    height,
  };
}

function resolveTargetWorldRect(target, partId) {
  if (!target || typeof target !== 'object') return null;

  if (partId != null && typeof target.getPart === 'function') {
    const part = target.getPart(partId);
    const wb = part?.worldBounds ?? part;
    if (
      wb
      && Number.isFinite(wb.x)
      && Number.isFinite(wb.y)
      && Number.isFinite(wb.width)
      && Number.isFinite(wb.height)
      && (wb.width > 0 || wb.height > 0)
    ) {
      return wb;
    }
    return null;
  }

  if (typeof target.getWorldBounds === 'function') {
    const wb = target.getWorldBounds();
    if (
      wb
      && Number.isFinite(wb.x)
      && Number.isFinite(wb.y)
      && Number.isFinite(wb.width)
      && Number.isFinite(wb.height)
    ) {
      return wb;
    }
    return null;
  }

  const rect = target.worldBounds ?? target;
  if (
    rect
    && Number.isFinite(rect.x)
    && Number.isFinite(rect.y)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
  ) {
    return rect;
  }
  return null;
}

function worldRectToParentLocal(rect, parent) {
  const worldCx = rect.x + rect.width * 0.5;
  const worldCy = rect.y + rect.height * 0.5;
  if (!parent || typeof parent.getWorldMatrix !== 'function') {
    return {
      cx: worldCx,
      cy: worldCy,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  }

  const pm = parent.getWorldMatrix();
  const inv = invertMatrix(pm);
  if (!inv) {
    return {
      cx: worldCx,
      cy: worldCy,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  }
  const center = transformPoint(inv, worldCx, worldCy);
  const sx = Math.hypot(pm[0], pm[1]) || 1;
  const sy = Math.hypot(pm[2], pm[3]) || 1;
  const w = rect.width / sx;
  const h = rect.height / sy;
  return {
    cx: center.x,
    cy: center.y,
    x: center.x - w * 0.5,
    y: center.y - h * 0.5,
    width: w,
    height: h,
  };
}

export class HighlightBox extends Node {
  constructor(opts = {}) {
    const initialColor = opts.strokeColor ?? opts.color ?? PALETTE.accentAmber;
    super({
      idPrefix: 'highlight',
      glowColor: opts.glowColor ?? initialColor,
      glowBlur: opts.glowBlur ?? 10,
      ...opts,
    });

    this.meta = {
      ...(opts.meta || {}),
      allowOverlap: opts.meta?.allowOverlap ?? true,
    };

    this.color = initialColor;
    this.strokeWidth = Math.max(0, num(opts.strokeWidth, 1.5));
    this.fill = opts.fill ?? null;
    this.fillOpacity = clamp(num(opts.fillOpacity, 0.12), 0, 1);
    this.radius = Math.max(0, num(opts.radius ?? opts.rx ?? opts.borderRadius, 4));
    this.padding = Math.max(0, num(opts.padding, opts.target ? 8 : 0));
    this.drawProgress = clamp(num(opts.drawProgress, 1), 0, 1);
    this.lineDash = Array.isArray(opts.lineDash) ? [...opts.lineDash] : [];

    this.width = Math.max(0, num(opts.width, 160));
    this.height = Math.max(0, num(opts.height, 60));

    this._target = opts.target ?? null;
    this.partId = opts.partId ?? null;
    this.followTarget = Boolean(opts.followTarget ?? false);
    this._hasExplicitPos = opts.x !== undefined || opts.y !== undefined;
    this._hasExplicitSize = opts.width !== undefined && opts.height !== undefined;
    this._syncing = false;

    this._syncTarget();
  }

  get strokeColor() {
    return this.color;
  }

  set strokeColor(v) {
    this.color = v;
  }

  _syncTarget() {
    if (this._syncing || !this._target || this._target === this) return;
    const trackPos = this.partId != null || !this._hasExplicitPos || this.followTarget;
    const trackSize = this.partId != null || !this._hasExplicitSize || this.followTarget;
    if (!trackPos && !trackSize) return;

    this._syncing = true;
    try {
      const worldRect = resolveTargetWorldRect(this._target, this.partId);
      if (!worldRect) return;
      const local = worldRectToParentLocal(worldRect, this.parent);
      if (trackPos) {
        this.x = local.cx;
        this.y = local.cy;
      }
      if (trackSize) {
        this.width = Math.max(0, local.width + this.padding * 2);
        this.height = Math.max(0, local.height + this.padding * 2);
      }
    } finally {
      this._syncing = false;
    }
  }

  getLocalMatrix() {
    this._syncTarget();
    return super.getLocalMatrix();
  }

  getLocalBounds() {
    this._syncTarget();
    const w = Math.max(0, num(this.width, 0));
    const h = Math.max(0, num(this.height, 0));
    return {
      x: normZero(-w * 0.5),
      y: normZero(-h * 0.5),
      width: normZero(w),
      height: normZero(h),
    };
  }

  render(ctx, t, stage) {
    this._syncTarget();
    return super.render(ctx, t, stage);
  }

  draw(ctx) {
    this._syncTarget();
    const w = Math.max(0, num(this.width, 0));
    const h = Math.max(0, num(this.height, 0));
    const p = clamp(num(this.drawProgress, 1), 0, 1);
    if (!ctx || w <= EPS || h <= EPS || p <= EPS) return;

    const r = Math.min(Math.max(0, num(this.radius, 0)), Math.min(w, h) * 0.5);
    const basePath = VectorPath.rect(-w * 0.5, -h * 0.5, w, h, {
      rx: r,
      stroke: this.color,
      strokeWidth: this.strokeWidth,
      lineCap: 'round',
      lineJoin: 'round',
      lineDash: this.lineDash,
      fill: null,
    });

    if (this.fill && this.fillOpacity > 0.001) {
      ctx.save();
      ctx.globalAlpha *= this.fillOpacity * p;
      ctx.fillStyle = this.fill;
      ctx.beginPath();
      const fillPath = new VectorPath({
        segments: basePath.segments,
        subpathBreaks: basePath.subpathBreaks,
        closedSubpaths: basePath.closedSubpaths,
        fill: this.fill,
        fillOpacity: 1,
        stroke: null,
      });
      fillPath.draw(ctx);
      ctx.restore();
    }

    if (p >= 1 - EPS) {
      basePath.draw(ctx);
    } else {
      const sub = basePath.subcurve(0, p, { byArcLength: true });
      sub.stroke = this.color;
      sub.strokeWidth = this.strokeWidth;
      sub.lineCap = 'round';
      sub.lineJoin = 'round';
      sub.lineDash = this.lineDash;
      sub.fill = null;
      sub.draw(ctx);
    }
  }
}

export class Underbrace extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'underbrace', ...opts });

    this.width = Math.max(0, num(opts.width, 160));
    this.braceHeight = Math.max(0, num(opts.braceHeight ?? opts.height, 14));
    const dirRaw = opts.direction ?? opts.position ?? 'down';
    this.direction = dirRaw === 'up' || dirRaw === 'above' ? 'up' : 'down';

    this.label = normalizeNfc(opts.label ?? opts.text ?? '');
    this.fontSize = Math.max(1, num(opts.fontSize, 18));
    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'sans');
    this.fontWeight = opts.fontWeight ?? 400;

    this.color = opts.strokeColor ?? opts.color ?? PALETTE.inkMuted;
    this.labelColor = opts.labelColor ?? null;
    this.strokeWidth = Math.max(0, num(opts.strokeWidth, 1.5));
    this.gap = Math.max(0, num(opts.gap, 4));
    this.drawProgress = clamp(num(opts.drawProgress, 1), 0, 1);

    this._target = opts.target ?? null;
    this.partId = opts.partId ?? null;
    this.followTarget = Boolean(opts.followTarget ?? false);
    this._hasExplicitPos = opts.x !== undefined || opts.y !== undefined;
    this._hasExplicitSize = opts.width !== undefined;
    this._syncing = false;

    this._syncTarget();
  }

  get strokeColor() {
    return this.color;
  }

  set strokeColor(v) {
    this.color = v;
  }

  _measureLabel(ctx = null) {
    this.label = normalizeNfc(this.label);
    this.fontFamily = resolveFontFamily(this.fontFamily);
    if (!this.label) return { width: 0, height: 0 };
    return measureTextBox(this.label, this.fontSize, this.fontFamily, this.fontWeight, ctx);
  }

  _computeTotalHeight(ctx = null) {
    const lm = this._measureLabel(ctx);
    return this.braceHeight + (lm.height > 0 ? this.gap + lm.height : 0);
  }

  _syncTarget() {
    if (this._syncing || !this._target || this._target === this) return;
    const trackPos = this.partId != null || !this._hasExplicitPos || this.followTarget;
    const trackSize = this.partId != null || !this._hasExplicitSize || this.followTarget;
    if (!trackPos && !trackSize) return;

    this._syncing = true;
    try {
      const worldRect = resolveTargetWorldRect(this._target, this.partId);
      if (!worldRect) return;
      const local = worldRectToParentLocal(worldRect, this.parent);
      if (trackSize) {
        this.width = Math.max(0, local.width);
      }
      if (trackPos) {
        const totalH = this._computeTotalHeight();
        this.x = local.cx;
        this.y = this.direction === 'up'
          ? local.y - this.gap - totalH * 0.5
          : local.y + local.height + this.gap + totalH * 0.5;
      }
    } finally {
      this._syncing = false;
    }
  }

  getLocalMatrix() {
    this._syncTarget();
    return super.getLocalMatrix();
  }

  getLocalBounds() {
    this._syncTarget();
    const lm = this._measureLabel();
    const totalW = Math.max(0, num(this.width, 0), lm.width);
    const totalH = Math.max(0, this.braceHeight + (lm.height > 0 ? this.gap + lm.height : 0));
    return {
      x: normZero(-totalW * 0.5),
      y: normZero(-totalH * 0.5),
      width: normZero(totalW),
      height: normZero(totalH),
    };
  }

  render(ctx, t, stage) {
    this._syncTarget();
    return super.render(ctx, t, stage);
  }

  _drawHalfBrace(ctx, halfSegs, p) {
    if (p <= EPS) return;
    const count = halfSegs.length;
    const scaled = p * count;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < count; i++) {
      const localU = clamp(scaled - i, 0, 1);
      if (localU <= EPS) break;
      const seg = localU >= 1 - EPS ? halfSegs[i] : splitCubicAt(halfSegs[i], localU)[0];
      if (!started) {
        ctx.moveTo(seg[0].x, seg[0].y);
        started = true;
      }
      ctx.bezierCurveTo(seg[1].x, seg[1].y, seg[2].x, seg[2].y, seg[3].x, seg[3].y);
    }
    if (started) {
      ctx.stroke();
    }
  }

  draw(ctx) {
    this._syncTarget();
    const p = clamp(num(this.drawProgress, 1), 0, 1);
    if (!ctx || p <= EPS) return;

    const lm = this._measureLabel(ctx);
    const w = Math.max(0, num(this.width, 0));
    const bh = Math.max(0, num(this.braceHeight, 0));
    const totalH = bh + (lm.height > 0 ? this.gap + lm.height : 0);

    let yTip;
    let yCusp;
    let yLabel;
    if (this.direction === 'up') {
      yLabel = -totalH * 0.5 + lm.height * 0.5;
      yCusp = -totalH * 0.5 + (lm.height > 0 ? lm.height + this.gap : 0);
      yTip = yCusp + bh;
    } else {
      yTip = -totalH * 0.5;
      yCusp = yTip + bh;
      yLabel = yCusp + this.gap + lm.height * 0.5;
    }

    if (w > EPS && bh >= 0 && this.strokeWidth > 0) {
      const hw = w * 0.5;
      const yMid = (yTip + yCusp) * 0.5;
      const shoulder = Math.min(hw * 0.35, Math.max(4, bh * 0.75));
      const rightSegs = [
        [{ x: 0, y: yCusp }, { x: 0, y: yMid }, { x: shoulder * 0.5, y: yMid }, { x: hw * 0.5, y: yMid }],
        [{ x: hw * 0.5, y: yMid }, { x: hw - shoulder * 0.5, y: yMid }, { x: hw, y: yMid }, { x: hw, y: yTip }],
      ];
      const leftSegs = [
        [{ x: 0, y: yCusp }, { x: 0, y: yMid }, { x: -shoulder * 0.5, y: yMid }, { x: -hw * 0.5, y: yMid }],
        [{ x: -hw * 0.5, y: yMid }, { x: -hw + shoulder * 0.5, y: yMid }, { x: -hw, y: yMid }, { x: -hw, y: yTip }],
      ];

      ctx.save();
      ctx.strokeStyle = this.color;
      ctx.lineWidth = this.strokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      this._drawHalfBrace(ctx, rightSegs, p);
      this._drawHalfBrace(ctx, leftSegs, p);
      ctx.restore();
    }

    if (this.label) {
      const labelAlpha = clamp((p - 0.35) / 0.65, 0, 1);
      if (labelAlpha > 0.001) {
        ctx.save();
        ctx.globalAlpha *= labelAlpha;
        ctx.font = `normal ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
        ctx.fillStyle = this.labelColor ?? this.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(this.label, 0, yLabel);
        ctx.restore();
      }
    }
  }
}

export class VectorArrow extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'arrow', ...opts });

    this.from = normPt(opts.from, { x: -60, y: 0 });
    this.to = normPt(opts.to, { x: 60, y: 0 });
    this.curvature = num(opts.curvature ?? opts.curve ?? opts.arcHeight ?? opts.bend, 0);
    this.controlPoint = opts.controlPoint ? normPt(opts.controlPoint) : null;

    this.color = opts.strokeColor ?? opts.color ?? opts.stroke ?? PALETTE.ink;
    this.strokeWidth = Math.max(0, num(opts.strokeWidth, 2));
    this.headSize = Math.max(0, num(opts.headSize ?? opts.headLength, 12));
    this.headAngle = clamp(num(opts.headAngle, Math.PI / 6), 0.05, Math.PI * 0.45);
    this.doubleHeaded = Boolean(opts.doubleHeaded ?? false);
    this.lineDash = Array.isArray(opts.lineDash) ? [...opts.lineDash] : [];
    this.drawProgress = clamp(num(opts.drawProgress, 1), 0, 1);

    this.label = normalizeNfc(opts.label ?? opts.text ?? '');
    this.fontSize = Math.max(1, num(opts.fontSize, 18));
    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'sans');
    this.fontWeight = opts.fontWeight ?? 400;
    this.labelColor = opts.labelColor ?? null;
    this.labelOffset = num(opts.labelOffset, 14);
  }

  get strokeColor() {
    return this.color;
  }

  set strokeColor(v) {
    this.color = v;
  }

  get stroke() {
    return this.color;
  }

  set stroke(v) {
    this.color = v;
  }

  _buildGeometry() {
    const p0 = normPt(this.from);
    const p1 = normPt(this.to);
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < EPS) {
      return { degenerate: true, p0, p1, len: 0, seg: null, nx: 0, ny: -1 };
    }

    const nx = -dy / len;
    const ny = dx / len;
    const q = this.controlPoint
      ? normPt(this.controlPoint)
      : {
          x: (p0.x + p1.x) * 0.5 + 2 * this.curvature * nx,
          y: (p0.y + p1.y) * 0.5 + 2 * this.curvature * ny,
        };

    const seg = [
      p0,
      { x: lerp(p0.x, q.x, 2 / 3), y: lerp(p0.y, q.y, 2 / 3) },
      { x: lerp(p1.x, q.x, 2 / 3), y: lerp(p1.y, q.y, 2 / 3) },
      p1,
    ];
    return { degenerate: false, p0, p1, dx, dy, len, seg, nx, ny };
  }

  _computeHeadWings(tip, angle, size) {
    const a1 = angle - this.headAngle;
    const a2 = angle + this.headAngle;
    return [
      { x: tip.x - size * Math.cos(a1), y: tip.y - size * Math.sin(a1) },
      { x: tip.x - size * Math.cos(a2), y: tip.y - size * Math.sin(a2) },
    ];
  }

  getLocalBounds() {
    const g = this._buildGeometry();
    if (g.degenerate) {
      return { x: g.p0.x, y: g.p0.y, width: 0, height: 0 };
    }

    const cb = cubicBounds(g.seg);
    let minX = cb.minX;
    let minY = cb.minY;
    let maxX = cb.maxX;
    let maxY = cb.maxY;

    const endTan = cubicTangentAt(g.seg, 1);
    const endAng = Math.hypot(endTan.x, endTan.y) > 1e-9
      ? Math.atan2(endTan.y, endTan.x)
      : Math.atan2(g.dy, g.dx);
    const headLen = Math.min(this.headSize, g.len * 0.45);
    for (const w of this._computeHeadWings(g.p1, endAng, headLen)) {
      if (w.x < minX) minX = w.x;
      if (w.y < minY) minY = w.y;
      if (w.x > maxX) maxX = w.x;
      if (w.y > maxY) maxY = w.y;
    }

    if (this.doubleHeaded) {
      const startTan = cubicTangentAt(g.seg, 0);
      const startAng = (Math.hypot(startTan.x, startTan.y) > 1e-9
        ? Math.atan2(startTan.y, startTan.x)
        : Math.atan2(g.dy, g.dx)) + Math.PI;
      for (const w of this._computeHeadWings(g.p0, startAng, headLen)) {
        if (w.x < minX) minX = w.x;
        if (w.y < minY) minY = w.y;
        if (w.x > maxX) maxX = w.x;
        if (w.y > maxY) maxY = w.y;
      }
    }

    this.label = normalizeNfc(this.label);
    if (this.label) {
      const lm = measureTextBox(this.label, this.fontSize, this.fontFamily, this.fontWeight);
      const mid = cubicPointAt(g.seg, 0.5);
      const lx = mid.x + g.nx * this.labelOffset;
      const ly = mid.y + g.ny * this.labelOffset;
      minX = Math.min(minX, lx - lm.width * 0.5);
      maxX = Math.max(maxX, lx + lm.width * 0.5);
      minY = Math.min(minY, ly - lm.height * 0.5);
      maxY = Math.max(maxY, ly + lm.height * 0.5);
    }

    return {
      x: minX,
      y: minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
  }

  draw(ctx) {
    const p = clamp(num(this.drawProgress, 1), 0, 1);
    const g = this._buildGeometry();
    if (!ctx || g.degenerate || p <= EPS) return;

    const activeSeg = p >= 1 - EPS ? g.seg : splitCubicAt(g.seg, p)[0];
    const tip = activeSeg[3];
    const tan = cubicTangentAt(g.seg, p);
    const tipAng = Math.hypot(tan.x, tan.y) > 1e-9
      ? Math.atan2(tan.y, tan.x)
      : Math.atan2(g.dy, g.dx);

    const headLen = Math.min(this.headSize, g.len * p * 0.45);
    const shaftTrim = headLen * Math.cos(this.headAngle) * 0.55;
    const shaftEnd = {
      x: tip.x - shaftTrim * Math.cos(tipAng),
      y: tip.y - shaftTrim * Math.sin(tipAng),
    };

    ctx.save();
    ctx.strokeStyle = this.color;
    ctx.fillStyle = this.color;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (this.lineDash.length > 0 && typeof ctx.setLineDash === 'function') {
      ctx.setLineDash(this.lineDash);
    }

    ctx.beginPath();
    ctx.moveTo(activeSeg[0].x, activeSeg[0].y);
    ctx.bezierCurveTo(
      activeSeg[1].x,
      activeSeg[1].y,
      activeSeg[2].x,
      activeSeg[2].y,
      shaftEnd.x,
      shaftEnd.y,
    );
    ctx.stroke();

    if (headLen > 0.5) {
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
      const [w1, w2] = this._computeHeadWings(tip, tipAng, headLen);
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(w1.x, w1.y);
      ctx.lineTo(w2.x, w2.y);
      ctx.closePath();
      ctx.fill();

      if (this.doubleHeaded) {
        const startTan = cubicTangentAt(g.seg, 0);
        const startAng = (Math.hypot(startTan.x, startTan.y) > 1e-9
          ? Math.atan2(startTan.y, startTan.x)
          : Math.atan2(g.dy, g.dx)) + Math.PI;
        const [sw1, sw2] = this._computeHeadWings(g.p0, startAng, headLen);
        ctx.beginPath();
        ctx.moveTo(g.p0.x, g.p0.y);
        ctx.lineTo(sw1.x, sw1.y);
        ctx.lineTo(sw2.x, sw2.y);
        ctx.closePath();
        ctx.fill();
      }
    }

    this.label = normalizeNfc(this.label);
    if (this.label) {
      const labelAlpha = clamp((p - 0.3) / 0.7, 0, 1);
      if (labelAlpha > 0.001) {
        this.fontFamily = resolveFontFamily(this.fontFamily);
        const mid = cubicPointAt(g.seg, 0.5);
        ctx.globalAlpha *= labelAlpha;
        ctx.font = `normal ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
        ctx.fillStyle = this.labelColor ?? this.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(this.label, mid.x + g.nx * this.labelOffset, mid.y + g.ny * this.labelOffset);
      }
    }

    ctx.restore();
  }
}

export class CrossOut extends Node {
  constructor(opts = {}) {
    const initialColor = opts.strokeColor ?? opts.color ?? opts.stroke ?? PALETTE.accentCoral;
    super({ idPrefix: 'crossout', ...opts });

    this.meta = {
      ...(opts.meta || {}),
      allowOverlap: opts.meta?.allowOverlap ?? true,
    };

    this.width = Math.max(0, num(opts.width, 100));
    this.height = Math.max(0, num(opts.height, 60));
    this.color = initialColor;
    this.strokeWidth = Math.max(0, num(opts.strokeWidth, 3));
    this.lineCap = opts.lineCap ?? 'round';
    this.padding = Math.max(0, num(opts.padding, 0));
    this.drawProgress = clamp(num(opts.drawProgress, 1), 0, 1);

    this._target = opts.target ?? null;
    this.partId = opts.partId ?? null;
    this.followTarget = Boolean(opts.followTarget ?? false);
    this._hasExplicitPos = opts.x !== undefined || opts.y !== undefined;
    this._hasExplicitSize = opts.width !== undefined && opts.height !== undefined;
    this._syncing = false;

    this._syncTarget();
  }

  get strokeColor() {
    return this.color;
  }

  set strokeColor(v) {
    this.color = v;
  }

  _syncTarget() {
    if (this._syncing || !this._target || this._target === this) return;
    const trackPos = this.partId != null || !this._hasExplicitPos || this.followTarget;
    const trackSize = this.partId != null || !this._hasExplicitSize || this.followTarget;
    if (!trackPos && !trackSize) return;

    this._syncing = true;
    try {
      const worldRect = resolveTargetWorldRect(this._target, this.partId);
      if (!worldRect) return;
      const local = worldRectToParentLocal(worldRect, this.parent);
      if (trackPos) {
        this.x = local.cx;
        this.y = local.cy;
      }
      if (trackSize) {
        this.width = Math.max(0, local.width + this.padding * 2);
        this.height = Math.max(0, local.height + this.padding * 2);
      }
    } finally {
      this._syncing = false;
    }
  }

  getLocalMatrix() {
    this._syncTarget();
    return super.getLocalMatrix();
  }

  getLocalBounds() {
    this._syncTarget();
    const w = Math.max(0, num(this.width, 0));
    const h = Math.max(0, num(this.height, 0));
    return {
      x: normZero(-w * 0.5),
      y: normZero(-h * 0.5),
      width: normZero(w),
      height: normZero(h),
    };
  }

  render(ctx, t, stage) {
    this._syncTarget();
    return super.render(ctx, t, stage);
  }

  draw(ctx) {
    this._syncTarget();
    const w = Math.max(0, num(this.width, 0));
    const h = Math.max(0, num(this.height, 0));
    const p = clamp(num(this.drawProgress, 1), 0, 1);
    if (!ctx || w <= EPS || h <= EPS || p <= EPS || this.strokeWidth <= 0) return;

    const hw = w * 0.5;
    const hh = h * 0.5;
    const p1 = clamp(p * 2, 0, 1);
    const p2 = clamp((p - 0.5) * 2, 0, 1);

    ctx.save();
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.strokeWidth;
    ctx.lineCap = this.lineCap;
    ctx.lineJoin = 'round';

    if (p1 > EPS) {
      ctx.beginPath();
      ctx.moveTo(-hw, -hh);
      ctx.lineTo(lerp(-hw, hw, p1), lerp(-hh, hh, p1));
      ctx.stroke();
    }

    if (p2 > EPS) {
      ctx.beginPath();
      ctx.moveTo(hw, -hh);
      ctx.lineTo(lerp(hw, -hw, p2), lerp(-hh, hh, p2));
      ctx.stroke();
    }

    ctx.restore();
  }
}

export class Callout extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'callout', ...opts });

    this.anchor = normPt(opts.anchor, { x: 0, y: 0 });
    this.offset = normPt(opts.offset ?? opts.labelOffset, { x: 90, y: -60 });
    this.elbow = opts.elbow ? normPt(opts.elbow) : null;

    this.text = normalizeNfc(opts.text ?? opts.label ?? '');
    this.fontSize = Math.max(1, num(opts.fontSize, 22));
    this.fontFamily = resolveFontFamily(opts.fontFamily ?? 'sans');
    this.fontWeight = opts.fontWeight ?? 500;

    this.color = opts.textColor ?? opts.color ?? PALETTE.inkPure;
    this.lineColor = opts.strokeColor ?? opts.lineColor ?? PALETTE.inkMuted;
    this.dotColor = opts.dotColor ?? PALETTE.accentAmber;
    this.dotRadius = Math.max(0, num(opts.dotRadius, 3.5));
    this.strokeWidth = Math.max(0, num(opts.strokeWidth, 1.5));
    this.padding = Math.max(0, num(opts.padding, 8));
    this.drawProgress = clamp(num(opts.drawProgress, 1), 0, 1);
  }

  _computeLayout(ctx = null) {
    this.text = normalizeNfc(this.text);
    this.fontFamily = resolveFontFamily(this.fontFamily);

    const a = normPt(this.anchor);
    const off = normPt(this.offset);
    const k = this.elbow ? normPt(this.elbow) : { x: a.x + off.x, y: a.y + off.y };
    const dir = k.x >= a.x ? 1 : -1;

    const tm = measureTextBox(this.text, this.fontSize, this.fontFamily, this.fontWeight, ctx);
    const shelfLen = Math.max(24, tm.width + this.padding * 2);
    const s = { x: k.x + dir * shelfLen, y: k.y };

    return { a, k, s, dir, tm, shelfLen };
  }

  getLocalBounds() {
    const { a, k, s, tm, shelfLen } = this._computeLayout();
    const r = Math.max(1, this.dotRadius);

    let minX = Math.min(a.x - r, k.x, s.x);
    let maxX = Math.max(a.x + r, k.x, s.x);
    let minY = Math.min(a.y - r, k.y, s.y);
    let maxY = Math.max(a.y + r, k.y, s.y);

    if (tm.height > 0) {
      const shelfMinX = Math.min(k.x, s.x);
      minX = Math.min(minX, shelfMinX);
      maxX = Math.max(maxX, shelfMinX + shelfLen);
      minY = Math.min(minY, k.y - tm.height - 6);
    }

    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }

  draw(ctx) {
    const p = clamp(num(this.drawProgress, 1), 0, 1);
    if (!ctx || p <= EPS) return;

    const { a, k, s, dir } = this._computeLayout(ctx);

    ctx.save();
    if (this.dotRadius > 0) {
      const dotScale = clamp(p / 0.2, 0, 1);
      if (dotScale > EPS) {
        ctx.fillStyle = this.dotColor;
        ctx.beginPath();
        ctx.arc(a.x, a.y, this.dotRadius * dotScale, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const lineP = clamp(p / 0.85, 0, 1);
    if (lineP > EPS && this.strokeWidth > 0) {
      const d1 = Math.hypot(k.x - a.x, k.y - a.y);
      const d2 = Math.hypot(s.x - k.x, s.y - k.y);
      const total = d1 + d2;
      if (total > EPS) {
        const targetDist = total * lineP;
        ctx.strokeStyle = this.lineColor;
        ctx.lineWidth = this.strokeWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        if (targetDist <= d1) {
          const u = d1 > EPS ? targetDist / d1 : 1;
          ctx.lineTo(lerp(a.x, k.x, u), lerp(a.y, k.y, u));
        } else {
          ctx.lineTo(k.x, k.y);
          const u = d2 > EPS ? (targetDist - d1) / d2 : 1;
          ctx.lineTo(lerp(k.x, s.x, u), lerp(k.y, s.y, u));
        }
        ctx.stroke();
      }
    }

    if (this.text) {
      const textAlpha = clamp((p - 0.35) / 0.65, 0, 1);
      if (textAlpha > 0.001) {
        ctx.globalAlpha *= textAlpha;
        ctx.font = `normal ${this.fontWeight} ${this.fontSize}px ${this.fontFamily}`;
        ctx.fillStyle = this.color;
        ctx.textAlign = dir >= 0 ? 'left' : 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(this.text, k.x + dir * this.padding, k.y - 6);
      }
    }

    ctx.restore();
  }
}
